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
//! load pulling away presses nothing, and the tangential part `T = F − (F·n) n`, kept whole.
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
//! **Erosion** (phase 30.2). Beside `p`, each vertex sums the scour stress of its loads' tangential
//! parts, `t = Σ |T| / (k A_v)`, and the tangential stress vector `τ = Σ T / (k A_v)`, both in whole
//! millipascals as `p`. After the compaction move, a vertex whose material has loose depth left
//! loses `Δe = min(k_e · max(0, s − s_c) · Δt, MAX_ERODE_PER_STEP, loose − removed)` with the scour
//! `s = t + κ p` of its material ([`Erosion`]). `removed += Δe` and the vertex drops by `Δe`. Every
//! eroded vertex goes into one row of the step's table per 1 m tile (4 by 4 vertices of the
//! lattice) and material ([`ErosionRow`]), rows in ascending tile `j`, tile `i` and material, each
//! row's vertices in ascending index, so the table does not depend on the loads' order either.
//!
//! **Height from depths.** Once a world has [`SurfaceLoads::ever`] set, the patch keeps two depths
//! per vertex, `compaction` and `removed`, and every height it writes is exactly
//! `(base − removed) − compaction`. A host that reads both arrays and writes them back onto a fresh
//! patch with `CMD_PATCH_COMPACTION` and `CMD_PATCH_REMOVED` (phase 30.3) gets the same heights bit
//! for bit. The first command that sets `ever` adopts the ground as it is ([`begin`]): each
//! vertex's compaction is how far it lies below its base. A world that never sets it keeps its
//! heights exactly as before.
//!
//! Only `+ − × ÷`, `sqrt`, `floor` and `ceil`, every loop in ascending order.

// `!(x > 0.0)` is meant: it is also true for NaN, so a bad number never presses the ground.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

use crate::real::{Real, Vec3};

/// Largest footprint radius, millimetres (1 km).
pub const MAX_LOAD_RADIUS_MM: u32 = 1_000_000;
/// Why a parked island woke: the ground under one of its nodes was pressed by a surface load.
pub const WAKE_GROUND: u32 = 13;
/// A stamp that lowers a vertex by less than this, m, wakes nothing. A piece beside another that is
/// still easing into soft ground would otherwise be woken by every last micrometre of it.
pub(crate) const WAKE_SINK: Real = 1e-5;
/// [`SurfaceLoads::changed`] when no vertex moved.
pub const NO_CHANGE: [u32; 4] = [u32::MAX, u32::MAX, 0, 0];
/// Deepest one vertex may erode in a step, metres (60 cm/s). **[assumption]** as the sink limit:
/// one bad load cannot dig a well in a step (plan 030; checked in 30.5).
pub const MAX_ERODE_PER_STEP: Real = 0.01;
/// Patch vertices along a side of an erosion tile (4 × 0.25 m = 1 m on the flat grid).
pub const TILE_VERTICES: usize = 4;
/// Bytes per [`ErosionRow`].
pub const EROSION_ROW_BYTES: usize = 80;

/// The erosion columns of the material table (phase 30.2, `CMD_SET_EROSION`), one array per field,
/// [`crate::terrain::MAX_MATERIALS`] rows. Row 0 (rock) and a row never written stay zero and never
/// erode. One table for the world's ground, flat or planet, as a world has one.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Erosion {
    /// How deep the loose layer is, metres; 0 never erodes.
    pub loose: [Real; crate::terrain::MAX_MATERIALS],
    /// Its bulk density as it lies, kg/m³.
    pub density: [Real; crate::terrain::MAX_MATERIALS],
    /// The scour threshold `s_c`, Pa.
    pub scour: [Real; crate::terrain::MAX_MATERIALS],
    /// The rate `k_e`, metres per second per pascal over the threshold.
    pub rate: [Real; crate::terrain::MAX_MATERIALS],
    /// `κ`, the share of normal pressure that scours (0 to 1).
    pub kappa: [Real; crate::terrain::MAX_MATERIALS],
}

impl Erosion {
    fn erodes(&self, m: u8) -> bool {
        let m = m as usize;
        self.loose[m] > 0.0 && self.rate[m] > 0.0
    }

    fn any(&self) -> bool {
        (0..crate::terrain::MAX_MATERIALS).any(|m| self.erodes(m as u8))
    }
}

/// One row of the step's erosion table (80 bytes, read by the host through `rc_erosion_ptr`): the
/// material one 1 m tile of the patch lost this step.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ErosionRow {
    /// The tile in the patch as the step ended: vertices `4 tile_i ..= 4 tile_i + 3` along `i`.
    pub tile_i: u32,
    pub tile_j: u32,
    /// The material row.
    pub material: u32,
    /// How many vertices of the tile lost this material.
    pub vertices: u32,
    /// Kilograms removed this step, `volume · density`.
    pub mass: Real,
    /// Cubic metres removed this step: each vertex's depth times its ground area, summed.
    pub volume: Real,
    /// The volume-weighted place of the eroded vertices on the new surface, world frame.
    pub point: [Real; 3],
    /// The unit direction of the tile's summed tangential stress, world frame; zero when it
    /// cancels (still a row: throw it radially).
    pub throw: [Real; 3],
}

const _: () = assert!(core::mem::size_of::<ErosionRow>() == EROSION_ROW_BYTES);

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
    /// from loads, erosion and contact stamps alike; [`NO_CHANGE`] (`i0 > i1`) when none did. In
    /// no hash.
    pub changed: [u32; 4],
    /// Scratch (plan 038, phase 38.1): the vertices the step's stamps lowered by [`WAKE_SINK`] or
    /// more, for the parked pieces beside them. Emptied by the same step.
    pub(crate) sunk: Vec<u32>,
    /// The erosion columns (phase 30.2).
    pub erosion: Erosion,
    /// The crater columns (plan 022, phase 22.3b).
    pub craters: crate::crater::Craters,
    /// The last step's erosion table (module docs). In no hash: it follows from the state.
    pub rows: Vec<ErosionRow>,
    /// Scratch: per-vertex pressure in millipascals, pressure times radius (mPa·mm), the
    /// tangential stress's size (mPa) and its vector (mPa, world frame), as `i64` while
    /// [`SurfaceLoads::bound`] shows no sum can leave its range (exact, so the same as the `i128`
    /// saturating sums); past that the step widens to the `w_` sums (phase 30.6: wasm emulates
    /// `i128`, and no realistic step comes near the bound).
    pub(crate) sum_p: Vec<i64>,
    pub(crate) sum_pr: Vec<i64>,
    pub(crate) sum_t: Vec<i64>,
    pub(crate) tau: Vec<[i64; 3]>,
    /// The widened sums, saturating `i128`, used for the rest of a step once `wide` is set.
    pub(crate) w_p: Vec<i128>,
    pub(crate) w_pr: Vec<i128>,
    pub(crate) w_t: Vec<i128>,
    pub(crate) w_tau: Vec<[i128; 3]>,
    /// This step's sums are the `w_` ones.
    pub(crate) wide: bool,
    /// The sum of the step's loads' largest share magnitudes so far: no vertex sum exceeds it.
    pub(crate) bound: i128,
    pub(crate) touched: Vec<u32>,
    /// Scratch (phase 30.6): each touched vertex's material ([`NO_MATERIAL`] when hard) and base
    /// height, looked up once a step by the compaction targets and read again by erosion.
    pub(crate) mat: Vec<u8>,
    pub(crate) base: Vec<Real>,
    /// Scratch: one footprint's vertices, so a load walks its footprint once.
    pub(crate) foot: Vec<u32>,
    /// Scratch: the eroding vertices' sort keys (row key above, vertex below), empty between steps.
    pub(crate) cut: Vec<u64>,
}

/// [`SurfaceLoads::mat`] for a vertex that is hard (or not looked up this step).
pub(crate) const NO_MATERIAL: u8 = u8::MAX;

impl Default for SurfaceLoads {
    fn default() -> Self {
        SurfaceLoads {
            ever: false,
            list: Vec::new(),
            changed: NO_CHANGE,
            sunk: Vec::new(),
            erosion: Erosion::default(),
            craters: crate::crater::Craters::default(),
            rows: Vec::new(),
            sum_p: Vec::new(),
            sum_pr: Vec::new(),
            sum_t: Vec::new(),
            tau: Vec::new(),
            w_p: Vec::new(),
            w_pr: Vec::new(),
            w_t: Vec::new(),
            w_tau: Vec::new(),
            wide: false,
            bound: 0,
            touched: Vec::new(),
            mat: Vec::new(),
            base: Vec::new(),
            foot: Vec::new(),
            cut: Vec::new(),
        }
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

/// A stress in pascals as whole millipascals, rounded half up; 0 for anything not a number. `as`
/// saturates: a share past i64 is clamped, never wrapped.
fn mpa(x: Real) -> i128 {
    let m = (x * 1000.0 + 0.5).floor();
    if m.is_nan() {
        0
    } else {
        m as i64 as i128
    }
}

/// Adds one load's shares to the scratch sums. `fr` is its frame, `n` the lattice size.
pub(crate) fn accumulate(loads: &mut SurfaceLoads, load: &SurfaceLoad, fr: &Frame, n: usize) {
    let along = load.force.dot(fr.normal);
    let normal_force = -along;
    let tangential = load.force - fr.normal * along;
    let area = fr.eu.cross(fr.ev).length();
    if !(area > 0.0) {
        return;
    }
    let r = load.radius_mm as Real / 1000.0;
    // One walk: the vertices on the patch go to `foot` and `k` counts the whole footprint.
    let mut foot = core::mem::take(&mut loads.foot);
    foot.clear();
    let k = footprint(fr, r, n, |i, j| foot.push((i + j * n) as u32));
    let k = if k == 0 {
        match nearest(fr, n) {
            Some((i, j)) => {
                foot.push((i + j * n) as u32);
                1
            }
            None => {
                loads.foot = foot;
                return;
            }
        }
    } else {
        k
    };
    let ka = k as Real * area;
    // The normal share as phase 30.1: nothing below one millipascal or for a load pulling away.
    let p = if normal_force > 0.0 { mpa(normal_force / ka) } else { 0 };
    let p = if p >= 1 { p } else { 0 };
    let t = mpa(tangential.length() / ka);
    let tau = if t >= 1 { [mpa(tangential.x / ka), mpa(tangential.y / ka), mpa(tangential.z / ka)] } else { [0; 3] };
    let t = if t >= 1 { t } else { 0 };
    if p == 0 && t == 0 {
        loads.foot = foot;
        return;
    }
    let pr = p * load.radius_mm as i128;
    let big = [p, pr, t, tau[0], tau[1], tau[2]].iter().map(|x| x.unsigned_abs()).max().unwrap_or(0);
    let big = if big > i128::MAX as u128 { i128::MAX } else { big as i128 };
    loads.bound = loads.bound.saturating_add(big);
    if !loads.wide && loads.bound > i64::MAX as i128 {
        widen(loads);
    }
    if loads.wide {
        let SurfaceLoads { w_p, w_pr, w_t, w_tau, touched, .. } = loads;
        for &v in &foot {
            let v = v as usize;
            // Every share added is at least one millipascal of `p` or `t`, and those only grow.
            if w_p[v] == 0 && w_t[v] == 0 {
                touched.push(v as u32);
            }
            w_p[v] = w_p[v].saturating_add(p);
            w_pr[v] = w_pr[v].saturating_add(pr);
            w_t[v] = w_t[v].saturating_add(t);
            for (s, t) in w_tau[v].iter_mut().zip(tau) {
                *s = s.saturating_add(t);
            }
        }
    } else {
        // Each share and every sum is within `bound`, so within `i64`: exact adds.
        let (p, pr, t, tau) = (p as i64, pr as i64, t as i64, tau.map(|x| x as i64));
        let SurfaceLoads { sum_p, sum_pr, sum_t, tau: sum_tau, touched, .. } = loads;
        for &v in &foot {
            let v = v as usize;
            if sum_p[v] == 0 && sum_t[v] == 0 {
                touched.push(v as u32);
            }
            sum_p[v] += p;
            sum_pr[v] += pr;
            sum_t[v] += t;
            for (s, t) in sum_tau[v].iter_mut().zip(tau) {
                *s += t;
            }
        }
    }
    loads.foot = foot;
}

/// Moves the step's sums so far to the `i128` ones (exact: none has left `i64`) for the rest of it.
fn widen(loads: &mut SurfaceLoads) {
    let nn = loads.sum_p.len();
    if loads.w_p.len() != nn {
        loads.w_p = vec![0; nn];
        loads.w_pr = vec![0; nn];
        loads.w_t = vec![0; nn];
        loads.w_tau = vec![[0; 3]; nn];
    }
    for &v in &loads.touched {
        let v = v as usize;
        loads.w_p[v] = loads.sum_p[v] as i128;
        loads.w_pr[v] = loads.sum_pr[v] as i128;
        loads.w_t[v] = loads.sum_t[v] as i128;
        loads.w_tau[v] = loads.tau[v].map(|x| x as i128);
    }
    loads.wide = true;
}

impl SurfaceLoads {
    /// Vertex `v`'s summed `p` and `p r` (mPa, mPa·mm) as reals: the integer sums rounded once,
    /// whichever width holds them.
    pub(crate) fn p_pr(&self, v: usize) -> (Real, Real) {
        if self.wide {
            (self.w_p[v] as Real, self.w_pr[v] as Real)
        } else {
            (self.sum_p[v] as Real, self.sum_pr[v] as Real)
        }
    }

    /// Vertex `v`'s summed `p` and `t` (mPa) as reals.
    fn p_t(&self, v: usize) -> (Real, Real) {
        if self.wide {
            (self.w_p[v] as Real, self.w_t[v] as Real)
        } else {
            (self.sum_p[v] as Real, self.sum_t[v] as Real)
        }
    }

    /// Vertex `v`'s summed tangential stress vector (mPa).
    fn tau_at(&self, v: usize) -> [i128; 3] {
        if self.wide {
            self.w_tau[v]
        } else {
            self.tau[v].map(|x| x as i128)
        }
    }
}

/// The compaction target height of one vertex, or none: `p_mpa` and `pr` its sums (as reals,
/// [`SurfaceLoads::p_pr`]), `base` its base height less what has eroded there, `cur` its height
/// now, `m` its material.
pub(crate) fn target(table: &Table, m: u8, p_mpa: Real, pr: Real, base: Real, cur: Real) -> Option<Real> {
    if !(p_mpa > 0.0) || table.hard(m) {
        return None;
    }
    let mi = m as usize;
    let p = p_mpa / 1000.0;
    let rw = (pr / p_mpa) / 1000.0;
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
    loads.wide = false;
    loads.bound = 0;
    if loads.sum_p.len() != n * n {
        loads.sum_p = vec![0; n * n];
        loads.sum_pr = vec![0; n * n];
        loads.sum_t = vec![0; n * n];
        loads.tau = vec![[0; 3]; n * n];
        loads.mat = vec![NO_MATERIAL; n * n];
        loads.base = vec![0.0; n * n];
    }
    loads.touched.clear();
}

/// Zeroes the scratch the last pass touched.
pub(crate) fn clear(loads: &mut SurfaceLoads) {
    for &v in &loads.touched {
        let v = v as usize;
        loads.sum_p[v] = 0;
        loads.sum_pr[v] = 0;
        loads.sum_t[v] = 0;
        loads.tau[v] = [0; 3];
        loads.mat[v] = NO_MATERIAL;
        loads.base[v] = 0.0;
        if loads.wide {
            loads.w_p[v] = 0;
            loads.w_pr[v] = 0;
            loads.w_t[v] = 0;
            loads.w_tau[v] = [0; 3];
        }
    }
    loads.touched.clear();
    loads.wide = false;
    loads.bound = 0;
}

/// A patch lattice as the ground pass sees it (the flat grid or the planet patch).
pub(crate) trait Ground {
    /// Vertex `v`'s base height (the ground before any dent).
    fn base(&self, v: usize) -> Real;
    /// The material vertex `v` compacts and erodes as, or `None` when a cell around it is hard.
    fn material(&self, v: usize) -> Option<u8>;
    /// Vertex `v`'s share of ground area, m², for the volume it loses.
    fn area(&self, v: usize) -> Real;
    /// Vertex `v` at height `h`, world frame.
    fn point(&self, v: usize, h: Real) -> Vec3;
}

/// A patch's per-vertex arrays.
pub(crate) struct Cols<'a> {
    pub heights: &'a mut [Real],
    pub removed: &'a mut [Real],
    pub compaction: &'a mut [Real],
    pub pending: &'a mut [Real],
}

/// The end of the ground pass on an `n` by `n` lattice: each vertex in `touched` moves toward the
/// lowest target asked of it by at most the sink limit, then the loads erode (module docs), then
/// the scratch is cleared. On a world with `loads.ever` every height written is
/// `(base − removed) − compaction`. `no_stamp` is the pending value that means nothing asked.
pub(crate) fn settle<G: Ground>(g: &G, c: Cols, touched: &[u32], loads: &mut SurfaceLoads, n: usize, no_stamp: Real) -> Real {
    let canon = loads.ever;
    for &v in touched {
        let v = v as usize;
        let want = c.pending[v];
        if want < no_stamp {
            c.pending[v] = no_stamp;
            let cur = c.heights[v];
            if want < cur {
                let floor = cur - crate::terrain::MAX_SINK_PER_STEP;
                let h = if want > floor { want } else { floor };
                if canon {
                    let x = g.base(v) - c.removed[v];
                    let depth = x - h;
                    c.compaction[v] = if depth > 0.0 { depth } else { 0.0 };
                    c.heights[v] = x - c.compaction[v];
                } else {
                    c.heights[v] = h;
                }
                grow(&mut loads.changed, v, n);
                if cur - c.heights[v] >= WAKE_SINK {
                    loads.sunk.push(v as u32);
                }
            }
        }
    }
    let mass = if canon && !loads.touched.is_empty() && loads.erosion.any() { erode(g, c, loads, n) } else { 0.0 };
    clear(loads);
    mass
}

/// How deep vertex material `m` erodes this step under the sums `p` and `t` (mPa) with `removed`
/// gone already (module docs); 0 when it does not.
fn erode_depth(e: &Erosion, m: u8, p: Real, t: Real, removed: Real) -> Real {
    let mi = m as usize;
    let left = e.loose[mi] - removed;
    if !(left > 0.0) || !(e.rate[mi] > 0.0) {
        return 0.0;
    }
    let s = (t + e.kappa[mi] * p) / 1000.0;
    let over = s - e.scour[mi];
    if !(over > 0.0) {
        return 0.0;
    }
    let d = e.rate[mi] * over * crate::STEP_SECONDS;
    let d = if d < MAX_ERODE_PER_STEP { d } else { MAX_ERODE_PER_STEP };
    if d < left {
        d
    } else {
        left
    }
}

/// Erodes the loaded vertices and writes the step's table; returns the mass removed (the rows'
/// masses summed in row order).
fn erode<G: Ground>(g: &G, c: Cols, loads: &mut SurfaceLoads, n: usize) -> Real {
    let tiles = n.div_ceil(TILE_VERTICES);
    let mm = crate::terrain::MAX_MATERIALS;
    // The row key (tile j, tile i, material) above the vertex: one integer sorts as the pair. The
    // depth is worked out again below from the same inputs (`removed` changes only after), so it
    // is the value this pass found.
    let mut cut = core::mem::take(&mut loads.cut);
    cut.clear();
    for t in 0..loads.touched.len() {
        let v = loads.touched[t] as usize;
        // The targets looked the material up this step (`mat`, `base`): the same value as
        // `g.material(v)` and `g.base(v)`, once.
        let m = loads.mat[v];
        if m == NO_MATERIAL {
            continue;
        }
        if !loads.erosion.erodes(m) {
            continue;
        }
        let (p, t) = loads.p_t(v);
        let de = erode_depth(&loads.erosion, m, p, t, c.removed[v]);
        if !(de > 0.0) {
            continue;
        }
        let (i, j) = (v % n, v / n);
        let key = ((j / TILE_VERTICES) * tiles + i / TILE_VERTICES) * mm + m as usize;
        cut.push(((key as u64) << 32) | v as u64);
    }
    cut.sort_unstable();
    let mut total = 0.0;
    let mut at = 0;
    while at < cut.len() {
        let key = (cut[at] >> 32) as usize;
        let mut row = ErosionRow { tile_i: ((key / mm) % tiles) as u32, tile_j: ((key / mm) / tiles) as u32, material: (key % mm) as u32, ..Default::default() };
        let mut place = Vec3::ZERO;
        let mut tau = [0i128; 3];
        while at < cut.len() && (cut[at] >> 32) as usize == key {
            let v = (cut[at] & 0xffff_ffff) as usize;
            let (p, t) = loads.p_t(v);
            let de = erode_depth(&loads.erosion, loads.mat[v], p, t, c.removed[v]);
            c.removed[v] += de;
            c.heights[v] = (loads.base[v] - c.removed[v]) - c.compaction[v];
            grow(&mut loads.changed, v, n);
            let dv = de * g.area(v);
            row.volume += dv;
            place = place + g.point(v, c.heights[v]) * dv;
            for (s, t) in tau.iter_mut().zip(loads.tau_at(v)) {
                *s = s.saturating_add(t);
            }
            row.vertices += 1;
            at += 1;
        }
        let w = place * (1.0 / row.volume);
        row.point = [w.x, w.y, w.z];
        let d = Vec3::new(tau[0] as Real, tau[1] as Real, tau[2] as Real);
        let len = d.length();
        if len > 0.0 {
            row.throw = [d.x / len, d.y / len, d.z / len];
        }
        row.mass = row.volume * loads.erosion.density[row.material as usize];
        total += row.mass;
        loads.rows.push(row);
    }
    cut.clear();
    loads.cut = cut;
    total
}

/// Writes every patch vertex's height from its depths, `(base − removed) − compaction`. With
/// `adopt`, first sets each vertex's compaction to how far it lies below `base − removed` (what a
/// world that never tracked the depths had, [`begin`]).
pub(crate) fn canonical<G: Ground>(g: &G, c: Cols, adopt: bool) {
    for v in 0..c.heights.len() {
        let x = g.base(v) - c.removed[v];
        if adopt {
            let depth = x - c.heights[v];
            c.compaction[v] = if depth > 0.0 { depth } else { 0.0 };
        }
        c.heights[v] = x - c.compaction[v];
    }
}

/// Writes the world's patch heights from their depths (after a move, a re-anchor or a rebase on a
/// world with [`SurfaceLoads::ever`]); with `adopt`, first takes the depths from the heights.
pub(crate) fn canonical_world(world: &mut crate::world::World, adopt: bool) {
    if let Some(t) = world.terrain.as_mut() {
        t.canonical(adopt);
    } else if let Some(g) = world.planet_ground.as_mut() {
        g.canonical(adopt);
    }
}

/// Marks the world as one that uses surface loads, erosion or site restore: the first time, the
/// patch's heights become its depths (module docs).
pub(crate) fn begin(world: &mut crate::world::World) {
    if !world.loads.ever {
        world.loads.ever = true;
        canonical_world(world, true);
    }
}

/// The step's ground pass, after the island events, the impacts and the splashes: the contact
/// stamps and the surface loads into the grid or the patch, erosion and its table, the step's
/// craters (plan 022, phase 22.3b, measured on the ground as the step began) and their rows, then
/// [`EVENT_GROUND_CHANGED`] (on a world that ever sent a load or cut a crater: `index` the table's
/// rows, `value` the mass removed, kg) and the parked islands' wakes. Empties the load list and
/// the step's craters.
///
/// [`EVENT_GROUND_CHANGED`]: crate::event::EVENT_GROUND_CHANGED
pub(crate) fn ground_pass(world: &mut crate::world::World, stamps: &[crate::terrain::Stamp], step: u64) {
    world.loads.changed = NO_CHANGE;
    world.loads.sunk.clear();
    world.loads.rows.clear();
    let any_loads = !world.loads.list.is_empty();
    let blasts = core::mem::take(&mut world.blast.craters);
    if stamps.is_empty() && !any_loads && blasts.is_empty() {
        return;
    }
    let plans = crater_plans(world, &blasts);
    if !plans.is_empty() {
        // The first crater: from here the patch keeps its depths, as after a surface load.
        begin(world);
    }
    let mut on_patch = None;
    let mut mass = 0.0;
    if let Some(t) = world.terrain.as_mut() {
        mass = t.apply_ground(stamps, &mut world.loads);
        for c in &plans {
            mass += t.crater_cut(c, &mut world.loads);
        }
    } else if let (Some(g), Some(p)) = (world.planet_ground.as_mut(), world.planet.as_ref()) {
        mass = g.apply_ground(stamps, &mut world.loads, p.centre, p.radius);
        for c in &plans {
            mass += g.crater_cut(c, &mut world.loads, p.centre, p.radius);
        }
        on_patch = Some((p.centre, p.radius));
    }
    world.loads.list.clear();
    let changed = world.loads.changed;
    if changed[0] > changed[2] {
        return;
    }
    if world.loads.ever {
        let rows = world.loads.rows.len() as u32;
        world.events.push(crate::event::Event { kind: crate::event::EVENT_GROUND_CHANGED, index: rows, step, value: mass });
    }
    if world.park.ever {
        if any_loads || !plans.is_empty() {
            wake_ground(world, changed, on_patch);
        } else if !world.loads.sunk.is_empty() {
            wake_sunk(world, on_patch);
        }
    }
}

/// Queues a [`WAKE_GROUND`] for every parked node with a vertex in [`SurfaceLoads::sunk`] under it:
/// within its radius and one lattice step. Vertex by vertex, not by their rectangle, because two
/// craft driving at opposite ends of the patch would wake everything between them.
fn wake_sunk(world: &mut crate::world::World, planet: Option<(Vec3, Real)>) {
    let sunk = core::mem::take(&mut world.loads.sunk);
    let n = if planet.is_some() { crate::planet_ground::PATCH_N } else { crate::terrain::GRID_N };
    let mut low = vec![false; n * n];
    for &v in &sunk {
        low[v as usize] = true;
    }
    let [i0, j0, i1, j1] = world.loads.changed.map(|x| x as Real);
    for k in 0..world.pos.len() {
        if world.node_flags[k] & crate::park::NODE_PARKED == 0 {
            continue;
        }
        let Some((x, z, m)) = lattice_place(world, k, 0.0, planet) else { continue };
        let (xa, xb, za, zb) = ((x - m).max(i0), (x + m).min(i1), (z - m).max(j0), (z + m).min(j1));
        if xa > xb || za > zb {
            continue;
        }
        let hit = (za.ceil() as usize..=zb.floor() as usize).any(|j| (xa.ceil() as usize..=xb.floor() as usize).any(|i| low[i + j * n]));
        if hit {
            world.park.pending.push((k as u32, WAKE_GROUND));
        }
    }
    world.loads.sunk = sunk;
}

/// Node `k`'s place on the grid's or the patch's lattice, in steps from its corner vertex, and how
/// many steps its radius, `extra` metres and one more step reach. `None` with no lattice, or for a
/// node behind the patch's face.
fn lattice_place(world: &crate::world::World, k: usize, extra: Real, planet: Option<(Vec3, Real)>) -> Option<(Real, Real, Real)> {
    let (p, r) = (world.pos[k], world.radius[k] + extra);
    if let Some(grid) = world.terrain.as_ref().and_then(|t| t.grid.as_ref()) {
        let cell = crate::terrain::GRID_CELL;
        return Some(((p.x - grid.x0) / cell, (p.z - grid.z0) / cell, r / cell + 1.0));
    }
    let (centre, radius) = planet?;
    let patch = world.planet_ground.as_ref()?.patch.as_ref()?;
    let (u, v) = crate::planet_ground::face_uv(patch.face as usize, p - centre)?;
    // Metres to lattice steps, generously: a face unit spans at most `R / |w|²` metres.
    Some(((u - patch.u0) / patch.du, (v - patch.v0) / patch.du, r * (1.0 + u * u + v * v) / (radius * patch.du) + 1.0))
}

/// After the grid or the patch moved by `di`, `dj` lattice steps (plan 038, phase 38.1): queues a
/// [`WAKE_GROUND`] for every parked node that is not wholly inside both windows or wholly outside
/// both. Inside both, each vertex kept its height; outside both, the ground there is another's.
pub(crate) fn wake_moved_window(world: &mut crate::world::World, di: Real, dj: Real) {
    if !world.park.ever {
        return;
    }
    let planet = world.planet.as_ref().map(|p| (p.centre, p.radius));
    let n = if world.terrain.is_some() { crate::terrain::GRID_N } else { crate::planet_ground::PATCH_N };
    let last = (n - 1) as Real;
    // 1 inside, -1 outside, 0 across the edge.
    let side = |x: Real, z: Real, m: Real| {
        if x - m >= 0.0 && x + m <= last && z - m >= 0.0 && z + m <= last {
            1
        } else if x + m < 0.0 || x - m > last || z + m < 0.0 || z - m > last {
            -1
        } else {
            0
        }
    };
    for k in 0..world.pos.len() {
        if world.node_flags[k] & crate::park::NODE_PARKED == 0 {
            continue;
        }
        let Some((x, z, m)) = lattice_place(world, k, 0.0, planet) else { continue };
        let (now, was) = (side(x, z, m), side(x + di, z + dj, m));
        if now == 0 || now != was {
            world.park.pending.push((k as u32, WAKE_GROUND));
        }
    }
}

/// The craters the step's blasts (centre, kg of TNT) leave, in blast order, measured on the
/// ground as the step began: none past the patch, above the cut-off or on ground that does not
/// crater.
fn crater_plans(world: &crate::world::World, blasts: &[(Vec3, Real)]) -> Vec<crate::crater::Plan> {
    let mut plans = Vec::new();
    for &(c, w) in blasts {
        let plan = if let Some(t) = world.terrain.as_ref() {
            t.crater_plan(c, w, &world.loads.craters)
        } else if let (Some(g), Some(p)) = (world.planet_ground.as_ref(), world.planet.as_ref()) {
            g.crater_plan(p.centre, p.radius, c, w, &world.loads.craters)
        } else {
            None
        };
        plans.extend(plan);
    }
    plans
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
