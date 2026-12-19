//! Parachutes (plan 023, phase 23.4): a canopy whose plate opens over time from one command.
//!
//! A chute names parts the host has already built with ordinary commands: an aero **plate** (the
//! canopy's drag, [`crate::aero::AERO_PLATE`]), the canopy's **beams** (a ring and an apex, light
//! nodes) and, right after them, its **lines** (beams flagged rope, [`crate::world::BEAM_ROPE`]) to
//! the craft. It may also name a **tie group**, the break group that holds the packed canopy on the
//! craft; the first deploy breaks it.
//!
//! **Packed and open.** The canopy beams are built at their open lengths. While the plate's deploy
//! fraction `d` is below 1 their rest lengths are `open · s` with `s = packed + (1 − packed) · √d`,
//! so with `d = 0` the canopy sits packed at `packed` of its size, and it grows as it opens (the
//! area of the plate goes with `d`, its radius with `√d`). Lengths are set only while `d` moves; a
//! yielded canopy beam takes the scaled open length again.
//!
//! **Deploy.** `CMD_DEPLOY_CHUTE` sets a new target fraction above the last one and a time to reach
//! it. Each step, after the fuel drain and before thrust and air ([`ramp`]), `d` moves toward the
//! target by the same amount each step (straight from where it was when the command came), so a
//! reefed stage then a full stage are two commands, sent when the host decides. A deploy sends
//! [`EVENT_CHUTE_DEPLOYED`] with the coming step (`value` is the target).
//!
//! **A free canopy is capped.** The plate's drag is explicit; on a light canopy with every line
//! slack (or torn) it would overshoot the air speed in one step. So while no line of the chute is
//! taut, the plate's impulse in a step is held to `½ m_e |u|`, the momentum that stops half the
//! relative flow, with `m_e` the plate's reduced mass, as water drag is
//! ([`crate::aero::apply_water_drag`]). A taut line can carry steady drag into the craft, but
//! cannot make the entire payload follow a fast reversal of the canopy. See [`cap`].
//!
//! A world with no chute steps and hashes exactly as before.

use crate::event::{Event, EVENT_CHUTE_DEPLOYED};
use crate::real::Real;
use crate::world::{World, BEAM_ALIVE, BEAM_BROKEN, BEAM_ROPE, NO_GROUP};

/// The chutes of a world. Indices are stable: nothing is ever removed.
#[derive(Clone, Debug, Default)]
pub struct Chutes {
    /// Per chute: its aero plate.
    pub plate: Vec<u32>,
    /// Per chute: its first canopy beam; the canopy beams run on from it.
    pub first: Vec<u32>,
    /// Per chute: how many canopy beams.
    pub canopy: Vec<u32>,
    /// Per chute: how many lines, right after the canopy beams.
    pub lines: Vec<u32>,
    /// Per chute: the packed size as a share of the open size, `(0, 1]`.
    pub packed: Vec<Real>,
    /// Per chute: the break group holding it packed, or [`NO_GROUP`].
    pub tie: Vec<u32>,
    /// Per chute and canopy beam: its open rest length.
    pub open: Vec<Vec<Real>>,
    /// Per chute: the fraction it is opening to.
    pub target: Vec<Real>,
    /// Per chute: the change of the fraction per step while it opens.
    pub per_step: Vec<Real>,
    /// Per chute: deploy commands taken.
    pub deploys: Vec<u32>,
    /// Deploy events since the last step, handed to the coming step. Not hashed: the deploy's
    /// target is.
    pub pending: Vec<Event>,
}

impl Chutes {
    pub fn count(&self) -> u32 {
        self.plate.len() as u32
    }

    /// True once a chute exists: only then are chutes part of the hash and the step.
    pub fn any(&self) -> bool {
        !self.plate.is_empty()
    }
}

/// The canopy scale for deploy fraction `d`: `packed + (1 − packed) √d`.
pub fn scale(packed: Real, d: Real) -> Real {
    packed + (1.0 - packed) * d.max(0.0).sqrt()
}

impl World {
    /// `CMD_ADD_CHUTE`: plate `plate`, canopy beams `first .. first + canopy`, lines the `lines`
    /// beams after them, packed share `packed`, tie group `tie` (or [`NO_GROUP`]). Sets the canopy
    /// to its packed size and the plate's fraction to 0. `None`, and nothing changed, for a plate
    /// that is not a plate, a beam out of range, dead or broken, a canopy beam that is a rope or a
    /// line that is not, no canopy beam or line, a beam already in a chute, a share outside
    /// `(0, 1]` or an unknown group.
    pub fn add_chute(&mut self, plate: u32, first: u32, canopy: u32, lines: u32, packed: Real, tie: u32) -> Option<u32> {
        if plate >= self.aero_element_count() || self.aero_el.kind[plate as usize] != crate::aero::AERO_PLATE {
            return None;
        }
        if self.chutes.plate.contains(&plate) {
            return None;
        }
        if canopy == 0 || lines == 0 || !(packed.is_finite() && packed > 0.0 && packed <= 1.0) {
            return None;
        }
        let end = first as u64 + canopy as u64 + lines as u64;
        if end > self.beam_count() as u64 {
            return None;
        }
        if tie != NO_GROUP && tie as usize >= self.group_share.len() {
            return None;
        }
        for k in first..first + canopy + lines {
            let flags = self.beam_flags[k as usize];
            let rope = flags & BEAM_ROPE != 0;
            if flags & BEAM_ALIVE == 0 || flags & BEAM_BROKEN != 0 || rope != (k >= first + canopy) {
                return None;
            }
            if self.chute_of_beam(k).is_some() {
                return None;
            }
        }
        let open: Vec<Real> = (first..first + canopy).map(|k| self.rest0[k as usize]).collect();
        let c = &mut self.chutes;
        c.plate.push(plate);
        c.first.push(first);
        c.canopy.push(canopy);
        c.lines.push(lines);
        c.packed.push(packed);
        c.tie.push(tie);
        c.open.push(open);
        c.target.push(0.0);
        c.per_step.push(0.0);
        c.deploys.push(0);
        let i = c.plate.len() - 1;
        self.aero_el.deflection[plate as usize] = 0.0;
        self.set_chute_size(i);
        Some(i as u32)
    }

    /// `CMD_DEPLOY_CHUTE`: chute `chute` opens to fraction `target` over `seconds` (0: at the coming
    /// step). The first deploy breaks the tie group. `false`, and nothing changed, for an unknown
    /// chute, a target not above the last one or above 1, or a time below zero or not finite.
    pub fn deploy_chute(&mut self, chute: u32, target: Real, seconds: Real) -> bool {
        let i = chute as usize;
        if i >= self.chutes.plate.len() || !target.is_finite() || !seconds.is_finite() || seconds < 0.0 {
            return false;
        }
        if !(target > self.chutes.target[i] && target <= 1.0) {
            return false;
        }
        let from = self.aero_el.deflection[self.chutes.plate[i] as usize];
        let steps = (seconds / crate::STEP_SECONDS).max(1.0);
        self.chutes.target[i] = target;
        self.chutes.per_step[i] = (target - from) / steps;
        if self.chutes.deploys[i] == 0 {
            let tie = self.chutes.tie[i];
            if tie != NO_GROUP {
                self.break_tie(tie);
            }
        }
        self.chutes.deploys[i] += 1;
        self.chutes.pending.push(Event { kind: EVENT_CHUTE_DEPLOYED, index: chute, step: self.step_count + 1, value: target });
        true
    }

    /// The chute whose canopy or lines hold beam `k`.
    pub fn chute_of_beam(&self, k: u32) -> Option<u32> {
        let c = &self.chutes;
        (0..c.plate.len()).find(|&i| k >= c.first[i] && k < c.first[i] + c.canopy[i] + c.lines[i]).map(|i| i as u32)
    }

    fn taut_lines(&self, i: usize) -> impl Iterator<Item = usize> + '_ {
        let c = &self.chutes;
        let start = c.first[i] + c.canopy[i];
        (start as usize..(start + c.lines[i]) as usize).filter(|&u| {
            let f = self.beam_flags[u];
            if f & BEAM_ALIVE == 0 || f & BEAM_BROKEN != 0 {
                return false;
            }
            let len = (self.pos[self.beam_b[u] as usize] - self.pos[self.beam_a[u] as usize]).length();
            len >= self.rest[u]
        })
    }

    /// Whether any line of chute `i` is alive and stretched to its rest length or past it.
    pub fn chute_line_taut(&self, i: usize) -> bool {
        self.taut_lines(i).next().is_some()
    }

    /// Breaks the beams of tie group `g` that still stand, as a decoupler would, with no push.
    fn break_tie(&mut self, g: u32) {
        let members: Vec<usize> = self.group_beams[g as usize].iter().map(|&k| k as usize).collect();
        let mut any = false;
        for k in members {
            if self.beam_group[k] == g && self.beam_flags[k] & BEAM_ALIVE != 0 && self.beam_flags[k] & BEAM_BROKEN == 0 {
                self.beam_flags[k] |= BEAM_BROKEN;
                self.last_lambda[k] = 0.0;
                self.act_beam_broke(k as u32);
                any = true;
            }
        }
        if any {
            self.vessel_structure_changed();
        }
    }

    /// Sets chute `i`'s canopy rest lengths for its plate's fraction now.
    fn set_chute_size(&mut self, i: usize) {
        let d = self.aero_el.deflection[self.chutes.plate[i] as usize];
        let s = scale(self.chutes.packed[i], d);
        let first = self.chutes.first[i] as usize;
        for (j, &open) in self.chutes.open[i].iter().enumerate() {
            let u = first + j;
            if self.beam_flags[u] & BEAM_ALIVE != 0 && self.beam_flags[u] & BEAM_BROKEN == 0 {
                self.rest[u] = open * s;
                self.rest0[u] = open * s;
            }
        }
    }
}

/// The step's opening: every chute whose fraction is below its target moves on by one step's share
/// (clamped at the target) and takes its new size; the pending deploy events join the step's
/// events. No-op with no chute.
pub fn ramp(world: &mut World) {
    if !world.chutes.any() {
        return;
    }
    world.events.append(&mut world.chutes.pending);
    for i in 0..world.chutes.plate.len() {
        let e = world.chutes.plate[i] as usize;
        let (d, target) = (world.aero_el.deflection[e], world.chutes.target[i]);
        if d >= target {
            continue;
        }
        let next = d + world.chutes.per_step[i];
        world.aero_el.deflection[e] = if next >= target { target } else { next };
        world.set_chute_size(i);
    }
}

/// Preserve the quadratic drag at the speed shared with the load. Limit only the extra
/// drag from the canopy outrunning its anchors to half the excess momentum per step.
/// Never reduce the allowance below the free canopy's. No change to other elements.
pub fn cap(world: &World, e: usize, f: crate::real::Vec3, u: crate::real::Vec3) -> (crate::real::Vec3, bool) {
    if !world.chutes.any() {
        return (f, false);
    }
    let Some(i) = world.chutes.plate.iter().position(|&p| p as usize == e) else { return (f, false) };
    let me = world.element_reduced_mass(e);
    let speed = u.length();
    let free = 0.5 * me * speed / crate::STEP_SECONDS;
    let fl = f.length();
    if !(fl > free && speed > 0.0) { return (f, false); }
    let el = &world.aero_el;
    let start = el.node_start[e] as usize;
    let canopy = &el.node[start..start + el.node_count[e] as usize];
    let mut anchors = crate::real::Vec3::ZERO;
    let mut count = 0;
    for k in world.taut_lines(i) {
        let (a, b) = (world.beam_a[k], world.beam_b[k]);
        let anchor = match (canopy.contains(&a), canopy.contains(&b)) {
            (true, false) => b,
            (false, true) => a,
            _ => continue,
        };
        anchors = anchors + world.vel[anchor as usize];
        count += 1;
    }
    let mut limit = free;
    if count > 0 {
        if let Some(st) = world.element_state(e) {
            // Same local air sample for both ends. Only motion along the canopy's
            // flow can support its drag. A sideways swing gets no extra allowance.
            let flow = u + (st.vel - anchors / count as Real);
            let share = (flow.dot(u) / u.length_squared()).clamp(0.0, 1.0);
            limit = free.max(fl * share * share + free * (1.0 - share));
        }
    }
    if fl > limit {
        (f * (limit / fl), true)
    } else {
        (f, false)
    }
}
