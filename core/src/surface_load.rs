//! Surface loads (plan 030, phase 30.1): a force spread over a disk of ground for one step, sent by
//! the host with `CMD_SURFACE_LOAD`, that presses the deformable patch (the flat deform grid or the
//! planet patch) by the footing law the contact stamp already uses. Ribcage knows nothing of what
//! made the load: a rocket's exhaust, a blast, a crate.
//!
//! **Order-free.** Every load's share at a vertex is rounded to whole millipascals and summed in
//! integers, so the loads of a step can arrive in any order and give the same bits. Two half loads
//! equal one full load up to one millipascal of rounding each.
//!
//! **The footprint** is measured in the ground's tangent plane at the load's centre, as the step
//! starts (the dented surface, so a crater wall tilts it). Its frame: the centre in lattice units
//! from the patch's corner vertex, and the two lattice steps `e_u`, `e_v` in metres on that plane.
//! A lattice point is in the footprint when its distance from the centre on the plane is at most
//! the radius. `k` counts the points of the **unbounded** lattice (the consuming game's edge rule, ER 030): a disk
//! that overhangs the patch puts only its own share on the vertices left on it. With no point
//! inside, the nearest vertex takes the whole load.
//!
//! **The split.** `n` is the ground normal at the centre; the normal force `N = max(0, −F·n)`, so a
//! load pulling away presses nothing. The tangential part matters from phase 30.2 (scour).
//!
//! **Compaction.** Per vertex, `p = Σ N / (k A_v)` with `A_v = |e_u × e_v|` (each load's own vertex
//! area), and a pressure-weighted radius `r_w = Σ p r / Σ p`. As the stamp's footing law: the
//! ground holds `q = bearing (1 + z / (2 r_w))` with `z` how far the vertex is below its base;
//! above it the vertex is pressed to `z* = 2 r_w (p / bearing − 1)` (to the floor for a bearing of
//! zero), never past `max_depth`. The target joins the stamps' `min` and shares their sink limit
//! of [`crate::terrain::MAX_SINK_PER_STEP`]. A vertex touching a hard cell (any of the four cells
//! around it, stiffness or max depth zero) never moves, and its share stays its own, so a pad edge
//! hands no load to the soil beside it.
//!
//! Only `+ − × ÷`, `sqrt`, `floor` and `ceil`, every loop in ascending order.

// `!(x > 0.0)` is meant: it is also true for NaN, so a bad number never presses the ground.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

use crate::real::{Real, Vec3};

/// Largest footprint radius, millimetres (1 km).
pub const MAX_LOAD_RADIUS_MM: u32 = 1_000_000;
/// Why a parked island woke: the ground under one of its nodes was pressed by a surface load.
pub const WAKE_GROUND: u32 = 13;
/// [`SurfaceLoads::changed`] when no vertex moved.
pub const NO_CHANGE: [u32; 4] = [u32::MAX, u32::MAX, 0, 0];

/// One load, as the command gave it (world frame).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SurfaceLoad {
    pub centre: Vec3,
    pub force: Vec3,
    pub radius_mm: u32,
}

/// The loads' state in the world.
#[derive(Clone, Debug, PartialEq)]
pub struct SurfaceLoads {
    /// A surface load command has run: the step sends `EVENT_GROUND_CHANGED` and the hash marks it.
    pub ever: bool,
    /// The loads for the coming step, in command order; emptied by the step.
    pub list: Vec<SurfaceLoad>,
    /// The rectangle of patch vertices that moved in the last step, `i0, j0, i1, j1` inclusive,
    /// from loads and contact stamps alike; [`NO_CHANGE`] (`i0 > i1`) when none did. In no hash.
    pub changed: [u32; 4],
    /// Scratch: per-vertex pressure in millipascals, and pressure times radius (mPa·mm).
    pub(crate) sum_p: Vec<i128>,
    pub(crate) sum_pr: Vec<i128>,
    pub(crate) touched: Vec<u32>,
}

impl Default for SurfaceLoads {
    fn default() -> Self {
        SurfaceLoads { ever: false, list: Vec::new(), changed: NO_CHANGE, sum_p: Vec::new(), sum_pr: Vec::new(), touched: Vec::new() }
    }
}

/// A load's footprint frame on a patch lattice (module docs).
#[derive(Clone, Copy, Debug)]
pub(crate) struct Frame {
    /// The centre in lattice units from the corner vertex.
    pub gi: Real,
    pub gj: Real,
    /// `e_u`, `e_v`: one lattice step along each axis, metres, on the tangent plane.
    pub eu: Vec3,
    pub ev: Vec3,
    /// The ground normal at the centre.
    pub normal: Vec3,
}

/// The material columns the law reads, per row.
pub(crate) struct Table<'a> {
    pub stiffness: &'a [Real],
    pub bearing: &'a [Real],
    pub max_depth: &'a [Real],
}

impl Table<'_> {
    pub fn hard(&self, m: u8) -> bool {
        let m = m as usize;
        self.stiffness[m] == 0.0 || !(self.max_depth[m] > 0.0)
    }
}

/// Visits the patch vertices of a footprint of radius `r` metres on a lattice of `n` by `n`
/// vertices, rows (`j`) then columns (`i`) ascending, and returns `k`, the points of the unbounded
/// lattice inside it. 0 when the footprint misses the patch's box entirely (nothing visited).
pub(crate) fn footprint(fr: &Frame, r: Real, n: usize, mut visit: impl FnMut(usize, usize)) -> i64 {
    let a = fr.eu.dot(fr.eu);
    let b = fr.eu.dot(fr.ev);
    let c = fr.ev.dot(fr.ev);
    let det = a * c - b * b;
    if !(det > 0.0) || !(a > 0.0) {
        return 0;
    }
    let rr = r * r;
    let ymax = (a * rr / det).sqrt();
    let xmax = (c * rr / det).sqrt();
    let last = (n - 1) as Real;
    // The footprint's box against the patch's: a load far away visits and counts nothing (and the
    // row loop below stays short).
    if !(fr.gi + xmax >= 0.0 && fr.gi - xmax <= last && fr.gj + ymax >= 0.0 && fr.gj - ymax <= last) {
        return 0;
    }
    let mut k: i64 = 0;
    let mut j = (fr.gj - ymax).ceil();
    let j_hi = (fr.gj + ymax).floor();
    while j <= j_hi {
        let y = j - fr.gj;
        let d = a * rr - det * y * y;
        if d >= 0.0 {
            let s = d.sqrt();
            let lo = (fr.gi + (-b * y - s) / a).ceil();
            let hi = (fr.gi + (-b * y + s) / a).floor();
            if hi >= lo {
                k += (hi - lo) as i64 + 1;
                if j >= 0.0 && j <= last {
                    let lo = if lo < 0.0 { 0.0 } else { lo };
                    let hi = if hi > last { last } else { hi };
                    let mut i = lo;
                    while i <= hi {
                        visit(i as usize, j as usize);
                        i += 1.0;
                    }
                }
            }
        }
        j += 1.0;
    }
    k
}

/// The nearest lattice vertex to the centre, if it is on the patch.
fn nearest(fr: &Frame, n: usize) -> Option<(usize, usize)> {
    let i = (fr.gi + 0.5).floor();
    let j = (fr.gj + 0.5).floor();
    let last = (n - 1) as Real;
    if i >= 0.0 && i <= last && j >= 0.0 && j <= last {
        Some((i as usize, j as usize))
    } else {
        None
    }
}

/// How many patch vertices a load reaches (the command's result).
pub(crate) fn reach(fr: &Frame, radius_mm: u32, n: usize) -> u32 {
    let mut on = 0u32;
    let k = footprint(fr, radius_mm as Real / 1000.0, n, |_, _| on += 1);
    if k == 0 && nearest(fr, n).is_some() {
        return 1;
    }
    on
}

/// Adds one load's shares to the scratch sums. `fr` is its frame, `n` the lattice size.
pub(crate) fn accumulate(loads: &mut SurfaceLoads, load: &SurfaceLoad, fr: &Frame, n: usize) {
    let normal_force = -load.force.dot(fr.normal);
    if !(normal_force > 0.0) {
        return;
    }
    let area = fr.eu.cross(fr.ev).length();
    if !(area > 0.0) {
        return;
    }
    let r = load.radius_mm as Real / 1000.0;
    let k = footprint(fr, r, n, |_, _| {});
    let (k, nearest_only) = if k == 0 {
        match nearest(fr, n) {
            Some(_) => (1, true),
            None => return,
        }
    } else {
        (k, false)
    };
    let p = normal_force / (k as Real * area);
    let mpa = (p * 1000.0 + 0.5).floor();
    if !(mpa >= 1.0) {
        return;
    }
    // `as` saturates: a share past i64 is clamped, never wrapped.
    let mpa = mpa as i64 as i128;
    let pr = mpa * load.radius_mm as i128;
    let SurfaceLoads { sum_p, sum_pr, touched, .. } = loads;
    let mut add = |i: usize, j: usize| {
        let v = i + j * n;
        if sum_p[v] == 0 {
            touched.push(v as u32);
        }
        sum_p[v] = sum_p[v].saturating_add(mpa);
        sum_pr[v] = sum_pr[v].saturating_add(pr);
    };
    if nearest_only {
        if let Some((i, j)) = nearest(fr, n) {
            add(i, j);
        }
    } else {
        footprint(fr, r, n, add);
    }
}

/// The compaction target height of one vertex, or none: `p_mpa` and `pr` its sums, `base` its base
/// height, `cur` its height now, `m` its material.
pub(crate) fn target(table: &Table, m: u8, p_mpa: i128, pr: i128, base: Real, cur: Real) -> Option<Real> {
    if p_mpa <= 0 || table.hard(m) {
        return None;
    }
    let mi = m as usize;
    let p = p_mpa as Real / 1000.0;
    let rw = (pr as Real / p_mpa as Real) / 1000.0;
    let depth = table.max_depth[mi];
    let bearing = table.bearing[mi];
    let z = base - cur;
    let z = if z > 0.0 { z } else { 0.0 };
    let want = if bearing > 0.0 {
        if p <= bearing * (1.0 + z / (2.0 * rw)) {
            return None;
        }
        2.0 * rw * (p / bearing - 1.0)
    } else {
        depth
    };
    let want = if want < depth { want } else { depth };
    Some(base - want)
}

/// Grows `rect` (`i0, j0, i1, j1`) to hold vertex `v` of an `n`-wide lattice.
pub(crate) fn grow(rect: &mut [u32; 4], v: usize, n: usize) {
    let (i, j) = ((v % n) as u32, (v / n) as u32);
    if rect[0] > rect[2] {
        *rect = [i, j, i, j];
        return;
    }
    rect[0] = rect[0].min(i);
    rect[1] = rect[1].min(j);
    rect[2] = rect[2].max(i);
    rect[3] = rect[3].max(j);
}

/// Sizes the scratch for an `n`-by-`n` lattice (all zero between uses).
pub(crate) fn ready(loads: &mut SurfaceLoads, n: usize) {
    if loads.sum_p.len() != n * n {
        loads.sum_p = vec![0; n * n];
        loads.sum_pr = vec![0; n * n];
    }
    loads.touched.clear();
}

/// Zeroes the scratch the last pass touched.
pub(crate) fn clear(loads: &mut SurfaceLoads) {
    for &v in &loads.touched {
        loads.sum_p[v as usize] = 0;
        loads.sum_pr[v as usize] = 0;
    }
    loads.touched.clear();
}

/// The step's ground pass, after the island events, the impacts and the splashes: the contact
/// stamps and the surface loads into the grid or the patch, then [`EVENT_GROUND_CHANGED`] (on a
/// world that ever sent a load) and the parked islands' wakes. Empties the load list.
///
/// [`EVENT_GROUND_CHANGED`]: crate::event::EVENT_GROUND_CHANGED
pub(crate) fn ground_pass(world: &mut crate::world::World, stamps: &[crate::terrain::Stamp], step: u64) {
    world.loads.changed = NO_CHANGE;
    let any_loads = !world.loads.list.is_empty();
    if stamps.is_empty() && !any_loads {
        return;
    }
    let mut on_patch = None;
    if let Some(t) = world.terrain.as_mut() {
        t.apply_ground(stamps, &mut world.loads);
    } else if let (Some(g), Some(p)) = (world.planet_ground.as_mut(), world.planet.as_ref()) {
        g.apply_ground(stamps, &mut world.loads, p.centre, p.radius);
        on_patch = Some((p.centre, p.radius));
    }
    world.loads.list.clear();
    let changed = world.loads.changed;
    if changed[0] > changed[2] {
        return;
    }
    if world.loads.ever {
        world.events.push(crate::event::Event { kind: crate::event::EVENT_GROUND_CHANGED, index: 0, step, value: 0.0 });
    }
    if any_loads && world.park.ever {
        wake_ground(world, changed, on_patch);
    }
}

/// Queues a [`WAKE_GROUND`] for every parked node over the changed rectangle, widened by the
/// node's radius, half a metre and one lattice step. Read at the start of the next step.
fn wake_ground(world: &mut crate::world::World, rect: [u32; 4], planet: Option<(Vec3, Real)>) {
    use crate::park::NODE_PARKED;
    let [i0, j0, i1, j1] = rect.map(|x| x as Real);
    if let Some(grid) = world.terrain.as_ref().and_then(|t| t.grid.as_ref()) {
        let cell = crate::terrain::GRID_CELL;
        for n in 0..world.pos.len() {
            if world.node_flags[n] & NODE_PARKED == 0 {
                continue;
            }
            let m = world.radius[n] + 0.5 + cell;
            let p = world.pos[n];
            let (x, z) = ((p.x - grid.x0) / cell, (p.z - grid.z0) / cell);
            let mc = m / cell;
            if x >= i0 - mc && x <= i1 + mc && z >= j0 - mc && z <= j1 + mc {
                world.park.pending.push((n as u32, WAKE_GROUND));
            }
        }
        return;
    }
    let (Some((centre, radius)), Some(patch)) = (planet, world.planet_ground.as_ref().and_then(|g| g.patch.as_ref())) else { return };
    let f = patch.face as usize;
    for n in 0..world.pos.len() {
        if world.node_flags[n] & NODE_PARKED == 0 {
            continue;
        }
        let Some((u, v)) = crate::planet_ground::face_uv(f, world.pos[n] - centre) else { continue };
        let (x, z) = ((u - patch.u0) / patch.du, (v - patch.v0) / patch.du);
        // Metres to lattice steps, generously: a face unit spans at most `R / |w|²` metres.
        let mc = (world.radius[n] + 0.5) * (1.0 + u * u + v * v) / (radius * patch.du) + 1.0;
        if x >= i0 - mc && x <= i1 + mc && z >= j0 - mc && z <= j1 + mc {
            world.park.pending.push((n as u32, WAKE_GROUND));
        }
    }
}
