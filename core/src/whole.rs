//! Pieces kept whole until something could hurt them (plan 038, phase 38.10). A crate or a rock that
//! wakes is usually only pushed about, and its beams then cost their full price to say nothing
//! happened. With `CMD_SET_SLEEPING`'s third setting on, a sleeping loose piece
//! ([`World::is_loose`]) that a wake reaches stays one rigid body, awake: it falls, slides, tips and
//! is hit like any body, and wakes what it touches as a live craft does.
//!
//! **Hurt.** It goes live, and can bend and break, before the solve of the step in which
//!
//! - a node of it closes on the ground, a craft or a solid faster than its *safe speed*;
//! - the outside forces on its nodes (a blast's, a command's) differ from those of a rigid piece by
//!   more than its *safe force* at any node; or
//! - heat reaches it, it stops being a loose piece, it is cut, or the setting goes off.
//!
//! After a step it also goes live when the stress estimate, with its margin, reads its *safe load*.
//!
//! The safe load is [`HURT_LEVEL`] of yield less what the piece carried when it fell asleep. The
//! safe force is that share of its weakest beam's yield force. The safe speed takes the worst case:
//! the piece's whole mass `M` stopped through one beam of compliance `c`, which takes
//! `v·M / max(√(M·c), Δt)`. Real pieces share a hit over several beams, so this errs towards live.
//!
//! **Rest.** A kept piece rests again by the usual rule, once it is also slow ([`SLOW`]). While kept
//! it is a body of its own, never joined to a stack; asleep it may be. A loose piece may also park
//! before it has been quiet long enough to sleep; with the setting on it then falls asleep where it
//! is parked, if it was carrying little enough to, so that it too wakes whole. Off in the core, and then
//! nothing here runs and no hash changes. Every loop runs in ascending index order.

use crate::body::NO_BODY;
use crate::event::{Event, EVENT_WAKE};
use crate::real::{Real, Vec3};
use crate::segment::{NO_SEGMENT, SEG_NEVER_LIVE};
use crate::sleep::*;
use crate::world::{World, BEAM_BROKEN, NODE_ALIVE};
use crate::STEP_SECONDS;

/// The share of yield a kept piece may be loaded to: half, so that a peak twice the reading (a hit
/// on an undamped spring) still bends nothing.
pub const HURT_LEVEL: Real = 0.5;
/// A kept piece falls asleep only while every node is slower than this, m/s.
pub const SLOW: Real = 0.05;

/// The setting and the kept pieces. In the state hash while it is on or keeps anything.
#[derive(Clone, Debug, Default)]
pub struct Whole {
    pub on: bool,
    /// Per segment: 1 while it is awake and kept whole.
    pub kept: Vec<u32>,
    /// Per segment, while kept: its piece's safe speed (m/s), force (N) and load (share of yield).
    pub speed: Vec<Real>,
    pub force: Vec<Real>,
    pub load: Vec<Real>,
    /// Per segment: the fastest a node of it closes on the ground at the step's start. Worked out
    /// every step, so neither hashed nor saved.
    pub closing: Vec<Real>,
}

impl Whole {
    pub(crate) fn is_kept(&self, s: u32) -> bool {
        self.kept.get(s as usize).is_some_and(|&k| k != 0)
    }

    pub(crate) fn any(&self) -> bool {
        self.kept.iter().any(|&k| k != 0)
    }
}

impl World {
    /// Room for `segs` segments, once the setting has been on.
    pub(crate) fn whole_begin(&mut self, segs: usize) {
        let w = &mut self.whole;
        if !w.on && w.kept.is_empty() {
            return;
        }
        w.kept.resize(segs, 0);
        w.speed.resize(segs, 0.0);
        w.force.resize(segs, 0.0);
        w.load.resize(segs, 0.0);
        w.closing.clear();
        w.closing.resize(segs, 0.0);
    }

    /// Which of the waking segments in `list` stay whole, with their limits worked out: those of a
    /// loose piece that wakes in full, for a reason that says nothing about its beams. Empty when
    /// the setting is off.
    pub(crate) fn whole_keep(&mut self, wake: &[u32], list: &[u32]) -> Vec<bool> {
        if !self.whole.on || !self.sleep.on || self.whole.kept.len() != wake.len() {
            return Vec::new();
        }
        let nv = self.vessel_ids() as usize;
        let mut waking = vec![false; wake.len()];
        let mut keep = vec![false; nv];
        for &s in list {
            waking[s as usize] = true;
            let v = self.segment_vessel(s);
            if (v as usize) < nv && self.is_loose(v) {
                keep[v as usize] = true;
            }
        }
        let mut mass = vec![0.0 as Real; nv];
        for i in 0..self.pos.len() {
            if self.node_flags[i] & NODE_ALIVE == 0 {
                continue;
            }
            let (v, s) = (self.node_vessel(i as u32) as usize, self.node_segment[i]);
            if v >= nv || !keep[v] {
                continue;
            }
            if s == NO_SEGMENT || self.inv_mass[i] == 0.0 || !(waking[s as usize] || self.whole.is_kept(s)) {
                keep[v] = false;
                continue;
            }
            mass[v] += 1.0 / self.inv_mass[i];
        }
        let mut load = vec![HURT_LEVEL; nv];
        for &s in list {
            let (u, v) = (s as usize, self.segment_vessel(s) as usize);
            if v >= nv {
                continue;
            }
            if matches!(wake[u], WAKE_JOINT | WAKE_OFF | crate::heat::WAKE_HEAT)
                || wake[u] == WAKE_ESTIMATE && self.sleep.ratio[u] >= HURT_LEVEL
                || self.segment_torn(s)
            {
                keep[v] = false;
            }
            let left = HURT_LEVEL - self.sleep.ref_measured[u];
            if left < load[v] {
                load[v] = if left > 0.0 { left } else { 0.0 };
            }
        }
        // The weakest beam's yield force, and the speed at which the piece's mass would reach it.
        let mut force = vec![Real::MAX; nv];
        let mut speed = vec![Real::MAX; nv];
        for k in 0..self.beam_count() {
            let u = k as usize;
            if !self.beam_alive(k) || self.beam_flags[u] & BEAM_BROKEN != 0 {
                continue;
            }
            let v = self.node_vessel(self.beam_a[u]) as usize;
            if v >= nv || !keep[v] {
                continue;
            }
            let strain = if self.yield_strain[u] > 0.0 { self.hot_yield(u) } else { self.hot_break(u) };
            let c = self.compliance[u];
            if !(strain > 0.0) || !(c > 0.0) {
                continue;
            }
            let f = strain * self.rest0[u] / c;
            let stop = (mass[v] * c).sqrt();
            let can = f * if stop > STEP_SECONDS { stop } else { STEP_SECONDS } / mass[v];
            if f < force[v] {
                force[v] = f;
            }
            if can < speed[v] {
                speed[v] = can;
            }
        }
        let mut out = vec![false; wake.len()];
        for &s in list {
            let (u, v) = (s as usize, self.segment_vessel(s) as usize);
            if v < nv && keep[v] {
                out[u] = true;
                self.whole.load[u] = load[v];
                self.whole.force[u] = force[v] * load[v];
                self.whole.speed[u] = speed[v] * load[v];
            }
        }
        out
    }

    /// The last of the wakes before the solve: the kept pieces the coming step could hurt go live.
    /// `blasted` and `heated` are the segments a blast and heat reached.
    pub(crate) fn whole_before_solve(&mut self, blasted: &[u32], heated: &[u32], step: u64) {
        if !self.whole.any() {
            return;
        }
        let segs = self.whole.kept.len();
        let nv = self.vessel_ids() as usize;
        let mut hurt = vec![0u32; segs];
        let mut kept = vec![false; nv];
        for s in 0..segs {
            if self.whole.kept[s] == 0 {
                continue;
            }
            // Released by a command, or its slot is another craft's now.
            if self.seg_body[s] == NO_BODY || self.seg_flags[s] & SEG_NEVER_LIVE != 0 {
                self.whole.kept[s] = 0;
                continue;
            }
            let v = self.segment_vessel(s as u32);
            if !self.whole.on || !self.sleep.on || !self.is_loose(v) || self.segment_torn(s as u32) {
                hurt[s] = WAKE_OFF;
            } else if self.whole.closing[s] > self.whole.speed[s] {
                hurt[s] = WAKE_IMPACT;
            }
            if (v as usize) < nv {
                kept[v as usize] = true;
            }
        }
        for &s in heated {
            if self.whole.is_kept(s) {
                hurt[s as usize] = crate::heat::WAKE_HEAT;
            }
        }
        // The forces so far are a blast's and the commands': the air's come later, and the estimate
        // reads them.
        let mut sum = vec![(Vec3::ZERO, 0.0 as Real); nv];
        let mut pushed = false;
        for i in 0..self.pos.len() {
            let v = self.node_vessel(i as u32) as usize;
            if v < nv && kept[v] && self.node_flags[i] & NODE_ALIVE != 0 && self.inv_mass[i] > 0.0 {
                sum[v].0 = sum[v].0 + self.force[i];
                sum[v].1 += 1.0 / self.inv_mass[i];
                pushed |= self.force[i] != Vec3::ZERO;
            }
        }
        if pushed {
            for i in 0..self.pos.len() {
                let (v, s) = (self.node_vessel(i as u32) as usize, self.node_segment[i]);
                if v >= nv || !kept[v] || !self.whole.is_kept(s) || self.node_flags[i] & NODE_ALIVE == 0 || !(self.inv_mass[i] > 0.0) {
                    continue;
                }
                let own = self.force[i] - sum[v].0 * (1.0 / (self.inv_mass[i] * sum[v].1));
                if own.length() > self.whole.force[s as usize] && hurt[s as usize] == 0 {
                    hurt[s as usize] = if blasted.contains(&s) { crate::blast::WAKE_BLAST } else { WAKE_FORCE };
                }
            }
        }
        self.whole_release(&hurt, step);
    }

    /// Wakes the parked loose pieces that something awake touches, and those they touch, before the
    /// touch wakes. The islands' own touch rule wakes them this step too, but after the bodies are
    /// settled, so a piece asleep where it is parked would meet its first hit rigid, however hard.
    /// No-op while the setting is off.
    pub(crate) fn whole_touched(&mut self, step: u64) {
        if !self.whole.on {
            return;
        }
        let none = crate::island::NO_NODE;
        let mut groups: Option<Vec<u32>> = None;
        loop {
            let mut woke = false;
            for p in 0..self.collide.pairs.len() {
                let pair = self.collide.pairs[p];
                let ns = crate::island::pair_nodes(self, pair.kind, pair.a, pair.b);
                let parked = ns.into_iter().find(|&i| i != none && self.node_parked(i) && self.is_loose(self.node_vessel(i)));
                let awake = ns.into_iter().any(|i| i != none && !self.node_parked(i) && !self.node_pinned(i) && !self.node_packed(i));
                if let (Some(i), true) = (parked, awake) {
                    let groups = groups.get_or_insert_with(|| self.park_groups());
                    self.wake_group(groups, i, step);
                    woke = true;
                }
            }
            if !woke {
                return;
            }
        }
    }

    /// The craft pairs of this step's search: a kept piece one of them closes on faster than its
    /// safe speed goes live. The speed is the pair's own, as in [`World::sleep_wake_crafts`].
    pub(crate) fn whole_crafts(&mut self, step: u64) {
        if !self.whole.any() {
            return;
        }
        let mut hits = Vec::new();
        for pair in &self.collide.pairs {
            let speed = (pair.margin - crate::contact::CONTACT_SKIN) / STEP_SECONDS;
            if speed > CONTACT_WAKE_SPEED {
                let ns = crate::island::pair_nodes(self, pair.kind, pair.a, pair.b);
                hits.extend(ns.iter().filter(|&&i| i != crate::island::NO_NODE).map(|&i| (self.node_segment[i as usize], speed)));
            }
        }
        self.whole_hits(&hits, step);
    }

    /// Hits on segments, each with its closing speed, found after the step began.
    pub(crate) fn whole_hits(&mut self, hits: &[(u32, Real)], step: u64) {
        let mut hurt = vec![0u32; self.whole.kept.len()];
        for &(s, speed) in hits {
            if self.whole.is_kept(s) && speed > self.whole.speed[s as usize] {
                hurt[s as usize] = WAKE_CRAFT;
            }
        }
        if self.whole_release(&hurt, step) {
            self.sleep_estimate_again();
        }
    }

    /// Lets every kept piece with a segment marked in `hurt` go live, whole. Says whether any did.
    pub(crate) fn whole_release(&mut self, hurt: &[u32], step: u64) -> bool {
        if hurt.iter().all(|&r| r == 0) {
            return false;
        }
        let mut why = vec![0u32; self.vessel_ids() as usize];
        for s in 0..hurt.len() {
            if let Some(w) = why.get_mut(self.segment_vessel(s as u32) as usize) {
                if *w == 0 && self.whole.kept[s] != 0 {
                    *w = hurt[s];
                }
            }
        }
        let reason = |w: &World, s: u32| why.get(w.segment_vessel(s) as usize).copied().unwrap_or(hurt[s as usize]);
        let list: Vec<u32> = (0..hurt.len() as u32).filter(|&s| self.whole.is_kept(s) && reason(self, s) != 0).collect();
        if list.is_empty() {
            return false;
        }
        let before = self.sleep_totals();
        self.release(&list);
        for &s in &list {
            let u = s as usize;
            self.whole.kept[u] = 0;
            self.sleep.live_steps[u] = 0;
            self.sleep.quiet_steps[u] = 0;
            self.sleep.damp_left[u] = WAKE_DAMP_STEPS;
            let value = reason(self, s) as Real;
            self.events.push(Event { kind: EVENT_WAKE, index: s, step, value });
        }
        let after = self.sleep_totals();
        self.sleep.checks.push(SwitchCheck {
            kind: 1.0,
            momentum_before: before.0,
            spin_before: before.1,
            energy_before: before.2,
            momentum_after: after.0,
            spin_after: after.1,
            energy_after: after.2,
        });
        true
    }

    /// Per segment: awake but parked, on a loose piece that is parked whole, and it carried little
    /// enough to sleep. Empty while the setting is off.
    pub(crate) fn whole_rests(&self) -> Vec<bool> {
        if !self.whole.on {
            return Vec::new();
        }
        let segs = self.seg_body.len();
        let low = |s: usize| self.sleep.asleep[s] == 0 && self.sleep.ratio[s] < SLEEP_LEVEL && self.is_loose(self.segment_vessel(s as u32));
        let mut out: Vec<bool> = (0..segs).map(low).collect();
        let mut some = vec![false; segs];
        for i in 0..self.pos.len() {
            let s = self.node_segment[i];
            if s == NO_SEGMENT || self.node_flags[i] & NODE_ALIVE == 0 {
                continue;
            }
            some[s as usize] = true;
            if !self.node_parked(i as u32) || self.node_packed(i as u32) {
                out[s as usize] = false;
            }
        }
        for s in 0..segs {
            out[s] = out[s] && some[s];
        }
        out
    }

    /// Per segment: kept, and a node of its piece moves faster than [`SLOW`], so it may not fall
    /// asleep. Empty with nothing kept.
    pub(crate) fn whole_moving(&self) -> Vec<bool> {
        if !self.whole.any() {
            return Vec::new();
        }
        let mut fast = vec![false; self.vessel_ids() as usize];
        for i in 0..self.pos.len() {
            let v = self.node_vessel(i as u32) as usize;
            if v < fast.len() && self.whole.is_kept(self.node_segment[i]) && self.sleep_node_vel(i).length() > SLOW {
                fast[v] = true;
            }
        }
        (0..self.whole.kept.len() as u32)
            .map(|s| self.whole.is_kept(s) && fast.get(self.segment_vessel(s) as usize).is_some_and(|&f| f))
            .collect()
    }
}
