//! The debug energy monitor (spec: "in debug builds, an energy monitor flags any island whose
//! energy rises with no external input"; Plan 013, phase 13.7, done in Plan 025's 25.3).
//!
//! It only reads. Nothing here reaches the state, the hash, a save or any decision of the step:
//! it is on by default in debug builds and off in release, and a host or test may switch it with
//! [`EnergyMonitor::on`].
//!
//! What it measures. Per solved island, each step, the island's mechanical energy (kinetic plus
//! gravitational plus elastic, the terms of `sim::total_energy` over the island's own nodes and
//! beams) is read at the step's start, before the island's copy back, and at its end. Only that
//! change inside the step goes into the island's running sum, so a host command between steps
//! (a set velocity, a move) is never counted as a gain. Each island is tracked by its lowest node,
//! node count and beam count; when those change (a merge, a split, a break) the track starts over.
//!
//! What counts as external input, so the island is skipped that step and its track starts over:
//! any host, thrust, aero, buoyancy or water force on its nodes; a pinned node of it that moves
//! (a driven anchor); a node of a joint, a wheel or a character (motors, springs and drives keep
//! energy the sum does not count); a node riding a rigid body (its energy lives in the body); a
//! teleport staged this step.
//!
//! When it flags. The running sum is cut into windows of [`WINDOW`] steps. A window whose largest
//! value is above the previous window's largest by more than the tolerance is flagged: the
//! tolerance is [`REL_TOL`] of the island's largest kinetic plus elastic energy over the previous
//! window, plus a rounding term of `2^10 EPS` times the sum of the absolute energy terms (as in
//! `core/tests/energy.rs`). A ring-down, a free fall and a resting structure never flag; a slow
//! creep under 2% of the island's motion per second is not seen (stated limit).

use crate::real::{Real, Vec3};
use crate::world::World;
use std::collections::BTreeMap;

/// Steps per window (one second at 60 Hz).
pub const WINDOW: u32 = 60;
/// The relative tolerance on a window's rise, against the island's kinetic plus elastic energy.
pub const REL_TOL: Real = 0.02;
/// Flags kept at most; later ones only count.
pub const MAX_FLAGS: usize = 256;

/// One flagged window.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EnergyFlag {
    /// The step that closed the window.
    pub step: u64,
    /// The island's lowest world node.
    pub node: u32,
    /// The previous and this window's largest running sum (J, from the track's start).
    pub before: Real,
    pub after: Real,
    /// The tolerance it was judged against (J).
    pub tolerance: Real,
}

#[derive(Clone, Debug, Default)]
struct Track {
    nodes: u32,
    beams: u32,
    sum: Real,
    steps: u32,
    max: Real,
    active: Real,
    scale: Real,
    prev: Option<(Real, Real, Real)>,
    seen: u64,
}

/// The monitor's own data. Not state.
#[derive(Clone, Debug)]
pub struct EnergyMonitor {
    pub on: bool,
    /// Flags raised so far (at most [`MAX_FLAGS`]) and their full count.
    pub flags: Vec<EnergyFlag>,
    pub flag_count: u64,
    tracks: BTreeMap<u32, Track>,
    start: Vec<Option<Real>>,
    held: Vec<bool>,
}

impl Default for EnergyMonitor {
    fn default() -> Self {
        EnergyMonitor { on: cfg!(debug_assertions), flags: Vec::new(), flag_count: 0, tracks: BTreeMap::new(), start: Vec::new(), held: Vec::new() }
    }
}

/// Energy of a set of nodes and beams: (total, kinetic plus elastic, sum of absolute terms).
fn energy(w: &World, nodes: &[u32], beams: &[u32]) -> (Real, Real, Real) {
    let (mut e, mut active, mut scale) = (0.0, 0.0, 0.0);
    for &i in nodes {
        let u = i as usize;
        if !w.node_alive(i) || w.inv_mass[u] == 0.0 {
            continue;
        }
        let m = 1.0 / w.inv_mass[u];
        let pot = match &w.planet {
            None => -m * crate::sim::gravity_at(w.pos[u]).y * w.pos[u].y,
            Some(p) => m * p.potential(w.pos[u]),
        };
        let kin = 0.5 * m * w.vel[u].length_squared();
        e += kin + pot;
        active += kin;
        scale += kin + pot.abs();
    }
    for &b in beams {
        let u = b as usize;
        if !w.beam_alive(b) || w.compliance[u] == 0.0 {
            continue;
        }
        let c = (w.pos[w.beam_b[u] as usize] - w.pos[w.beam_a[u] as usize]).length() - w.rest[u];
        let el = 0.5 * c * c / w.compliance[u];
        e += el;
        active += el;
        scale += el;
    }
    (e, active, scale)
}

/// Nodes whose energy the sum cannot see: joint, wheel and character nodes.
fn held_nodes(w: &World, held: &mut Vec<bool>) {
    held.clear();
    held.resize(w.node_count() as usize, false);
    let mut mark = |i: u32| {
        if let Some(h) = held.get_mut(i as usize) {
            *h = true;
        }
    };
    for j in &w.joint_nodes {
        j.iter().for_each(|&i| mark(i));
    }
    for wh in &w.wheel_nodes {
        wh.iter().for_each(|&i| mark(i));
    }
    for c in &w.chars {
        mark(c.node);
        (c.foot_first..c.foot_first + c.foot_count).for_each(&mut mark);
    }
}

fn external(w: &World, held: &[bool], nodes: &[u32]) -> bool {
    if w.teleport.staged.is_some() {
        return true;
    }
    nodes.iter().any(|&i| {
        let u = i as usize;
        held.get(u).copied().unwrap_or(false)
            || w.node_body[u] != crate::body::NO_BODY
            || w.force[u] != Vec3::ZERO
            || w.env_force[u] != Vec3::ZERO
            || (w.inv_mass[u] == 0.0 && w.vel[u] != Vec3::ZERO)
    })
}

/// Before the merge: each solved island's energy at the step's start (the world still holds it).
pub fn before_merge(w: &mut World, islands: &[crate::island::Island], solved: &[bool]) {
    if !w.energy_monitor.on {
        return;
    }
    let mut m = std::mem::take(&mut w.energy_monitor);
    held_nodes(w, &mut m.held);
    m.start.clear();
    for (isl, &ok) in islands.iter().zip(solved) {
        let read = ok && !external(w, &m.held, &isl.node_world);
        m.start.push(read.then(|| energy(w, &isl.node_world, &isl.beam_world).0));
    }
    w.energy_monitor = m;
}

/// After the step: each island's change inside the step into its track; windows judged.
pub fn after_step(w: &mut World, islands: &[crate::island::Island], step: u64) {
    if !w.energy_monitor.on {
        return;
    }
    let mut m = std::mem::take(&mut w.energy_monitor);
    for (isl, start) in islands.iter().zip(m.start.iter()) {
        let Some(&key) = isl.node_world.iter().min() else { continue };
        let Some(e0) = *start else {
            m.tracks.remove(&key);
            continue;
        };
        let (e1, active, scale) = energy(w, &isl.node_world, &isl.beam_world);
        let (n, b) = (isl.node_world.len() as u32, isl.beam_world.len() as u32);
        let t = m.tracks.entry(key).or_default();
        if t.nodes != n || t.beams != b || t.seen + 1 != step {
            *t = Track { nodes: n, beams: b, ..Track::default() };
        }
        t.seen = step;
        t.sum += e1 - e0;
        t.max = if t.steps == 0 { t.sum } else { t.max.max(t.sum) };
        t.active = t.active.max(active);
        t.scale = t.scale.max(scale);
        t.steps += 1;
        if t.steps == WINDOW {
            if let Some((before, act, sc)) = t.prev {
                let tolerance = REL_TOL * act + 1024.0 * Real::EPSILON * sc;
                if t.max > before + tolerance {
                    m.flag_count += 1;
                    if m.flags.len() < MAX_FLAGS {
                        m.flags.push(EnergyFlag { step, node: key, before, after: t.max, tolerance });
                    }
                }
            }
            t.prev = Some((t.max, t.active, t.scale));
            t.steps = 0;
            t.active = 0.0;
            t.scale = 0.0;
        }
    }
    // Islands not solved this step (asleep, parked) keep no track.
    let alive: std::collections::BTreeSet<u32> = islands.iter().filter_map(|i| i.node_world.iter().min().copied()).collect();
    m.tracks.retain(|k, t| alive.contains(k) && t.seen == step);
    w.energy_monitor = m;
}
