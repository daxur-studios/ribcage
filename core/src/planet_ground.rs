//! The planet's ground with height (plan 020, phase 20.4; design brief D5): a cube sphere of
//! radial heights, and a fine patch near the action that keeps ruts.
//!
//! **Faces.** Face `f` (0 to 5, in the fixed order `+x, −x, +y, −y, +z, −z`) has its normal axis
//! `k = f / 2` with sign `s` (+ for even `f`), and two tangent axes `a = (k + 1) % 3` and
//! `b = (k + 2) % 3`, both taken positive. A point `d = p − c` belongs to the face of its largest
//! component; ties go to the earlier face. Its **gnomonic** face coordinates are
//! `u = d_a / (s d_k)` and `v = d_b / (s d_k)`, each −1 to 1 on the face. Only `÷`: the same bits
//! everywhere, no `atan`.
//!
//! **Heights.** Each face is a grid of `n` by `n` radial heights above the ground radius `R`
//! (`n − 1` a power of two, 2 to 129), vertex `(i, j)` at `u = −1 + i·s_c`, `v = −1 + j·s_c` with
//! `s_c = 2 / (n − 1)` (exact), index `f·n² + i + j·n`. `h(u, v)` is interpolated over each cell's
//! two triangles by [`crate::terrain`]'s diagonal rule.
//!
//! **The surface is curved:** `q(u, v) = c + (R + h) · dir(u, v)`, `dir = w / |w|` with
//! `w = s e_k + u e_a + v e_b`, normalised from the world components in one fixed order,
//! `(w_x² + w_y²) + w_z²`, so two faces sharing an edge get the same bits. With every height zero
//! it is the sphere at every size (no sag between vertices). The contact plane is the tangent
//! plane at the point's radial foot `q`, normal `∂q/∂u × ∂q/∂v`, outward.
//!
//! **Seams.** A vertex on a face edge belongs to every face it lies on; its height is the one
//! stored on its **canonical** face, the first in the fixed order (so the eight cube corners belong
//! to the `±x` faces). Writing a canonical vertex writes every copy; writing a copy is accepted and
//! ignored. Both faces then interpolate the same two heights along a shared edge, so the surface
//! has no step there (R4).
//!
//! **Materials.** One id per face cell, `f·(n − 1)² + i + j·(n − 1)`, into a table of
//! [`MAX_MATERIALS`] rows, row 0 rock, as the flat terrain's.
//!
//! **The fine patch.** [`PATCH_N`] by [`PATCH_N`] radial heights on one anchor face, from the
//! corner `(u0, v0)`, `du` apart in face coordinates (a power of two, so every vertex place is
//! exact). Its window may overhang the anchor face's edge, up to `|u|, |v| ≤` [`PATCH_REACH`]
//! (gnomonic coordinates are smooth there), and it is looked up before the face is chosen: inside
//! the window the patch is the ground, on the anchor face's coordinates. Its heights are sampled
//! from the faces when it is placed and only ever go down after (stamps). The host moves it, and
//! re-anchors it on the next face as a craft crosses a seam, carrying the dents it overlaps
//! ([`PlanetGround::reanchor_patch`], phase 20.6).
//!
//! Only `+ − × ÷`, `sqrt` and `floor`.

use crate::maths::PI;
use crate::real::{Real, Vec3};
use crate::surface_load::{self, SurfaceLoads};
use crate::terrain::{Plane, Stamp, Surface, MAX_MATERIALS, MIN_FOOTPRINT_RADIUS, ROCK};
use crate::STEP_SECONDS;

/// Most vertices along one face side: 128 cells, 16,641 heights a face, 800 KB for six.
pub const PLANET_GRID_MAX: u32 = 129;
/// Vertices along one side of the fine patch.
pub const PATCH_N: usize = 128;
/// The patch window may reach this far in face coordinates on its anchor face.
pub const PATCH_REACH: Real = 1.25;
const NO_STAMP: Real = Real::INFINITY;

#[inline(always)]
fn comp(d: Vec3, k: usize) -> Real {
    match k {
        0 => d.x,
        1 => d.y,
        _ => d.z,
    }
}

#[inline(always)]
fn unit(k: usize) -> Vec3 {
    match k {
        0 => Vec3::new(1.0, 0.0, 0.0),
        1 => Vec3::new(0.0, 1.0, 0.0),
        _ => Vec3::new(0.0, 0.0, 1.0),
    }
}

/// Face `f`'s normal axis, its sign and its two tangent axes.
#[inline(always)]
pub fn face_axes(f: usize) -> (usize, Real, usize, usize) {
    let k = f / 2;
    let s = if f % 2 == 0 { 1.0 } else { -1.0 };
    (k, s, (k + 1) % 3, (k + 2) % 3)
}

/// The face a direction `d` belongs to (module docs). A `d` that is not a number reads as `−z`.
#[inline]
pub fn face_of(d: Vec3) -> usize {
    let (ax, ay, az) = (d.x.abs(), d.y.abs(), d.z.abs());
    if ax >= ay && ax >= az {
        if d.x >= 0.0 { 0 } else { 1 }
    } else if ay >= az {
        if d.y >= 0.0 { 2 } else { 3 }
    } else if d.z >= 0.0 {
        4
    } else {
        5
    }
}

/// `d`'s gnomonic coordinates on face `f`, or `None` when `d` is not in front of it.
#[inline]
pub fn face_uv(f: usize, d: Vec3) -> Option<(Real, Real)> {
    let (k, s, a, b) = face_axes(f);
    let n = s * comp(d, k);
    if n > 0.0 {
        Some((comp(d, a) / n, comp(d, b) / n))
    } else {
        None
    }
}

/// `w = s e_k + u e_a + v e_b` on face `f`, in world axes.
#[inline]
pub fn face_w(f: usize, u: Real, v: Real) -> Vec3 {
    let (k, s, a, b) = face_axes(f);
    let mut c = [0.0; 3];
    c[k] = s;
    c[a] = u;
    c[b] = v;
    Vec3::new(c[0], c[1], c[2])
}

/// `|w|`, from the world components in the fixed order.
#[inline(always)]
fn w_len(w: Vec3) -> Real {
    ((w.x * w.x + w.y * w.y) + w.z * w.z).sqrt()
}

/// The ground: the face grids (none for an exact sphere), their materials, the surface table and
/// the fine patch.
#[derive(Clone, Debug, PartialEq)]
pub struct PlanetGround {
    /// Coulomb coefficient of rock (and of every hard row).
    pub friction: Real,
    /// Vertices along a face side; 0 for no grid (every height zero: the exact sphere).
    pub n: u32,
    /// `6 n²` radial heights above the ground radius, metres (module docs).
    pub heights: Vec<Real>,
    /// `6 (n − 1)²` material ids.
    pub cell_material: Vec<u8>,
    pub surf_stiffness: [Real; MAX_MATERIALS],
    pub surf_damping: [Real; MAX_MATERIALS],
    pub surf_friction: [Real; MAX_MATERIALS],
    pub surf_bearing: [Real; MAX_MATERIALS],
    pub surf_max_depth: [Real; MAX_MATERIALS],
    /// A surface command has run: the table and the cells are in the hash.
    pub surface_ever: bool,
    pub patch: Option<PlanetPatch>,
    /// Highest revision first. The lowest id wins ties.
    pub meshes: Vec<crate::planet_mesh::PlanetMesh>,
    pub(crate) volume: Option<Box<crate::static_mesh::Volume>>,
}

/// The fine patch (module docs).
#[derive(Clone, Debug, PartialEq)]
pub struct PlanetPatch {
    pub face: u8,
    pub u0: Real,
    pub v0: Real,
    pub du: Real,
    /// `PATCH_N²` radial heights, row after row along `u`.
    pub heights: Vec<Real>,
    /// Per vertex, metres eroded and metres compacted, as the flat grid's
    /// ([`crate::terrain::DeformGrid::removed`]).
    pub removed: Vec<Real>,
    pub compaction: Vec<Real>,
    pub(crate) pending: Vec<Real>,
}

impl PlanetPatch {
    pub fn u1(&self) -> Real {
        self.u0 + (PATCH_N - 1) as Real * self.du
    }

    pub fn v1(&self) -> Real {
        self.v0 + (PATCH_N - 1) as Real * self.du
    }

    pub fn contains(&self, u: Real, v: Real) -> bool {
        u >= self.u0 && u <= self.u1() && v >= self.v0 && v <= self.v1()
    }

    /// `d` in the patch: its anchor-face coordinates.
    pub fn locate(&self, d: Vec3) -> Option<(Real, Real)> {
        let (u, v) = face_uv(self.face as usize, d)?;
        if self.contains(u, v) {
            Some((u, v))
        } else {
            None
        }
    }
}

/// Whether `n` is a face grid size [`PlanetGround::with_grid`] takes: 2 to 129 with `n − 1` a power
/// of two.
pub fn grid_size_ok(n: u32) -> bool {
    (2..=PLANET_GRID_MAX).contains(&n) && (n - 1).is_power_of_two()
}

/// Whether `du` is a patch spacing: a positive normal power of two, small enough for the patch to
/// fit its window.
pub fn patch_spacing_ok(du: Real) -> bool {
    du.is_finite() && du > 0.0 && du.is_normal() && du.to_bits() & ((1u64 << 52) - 1) == 0 && (PATCH_N - 1) as Real * du <= 2.0 * PATCH_REACH
}

impl PlanetGround {
    /// The exact sphere, all rock.
    pub fn sphere(friction: Real) -> PlanetGround {
        PlanetGround {
            friction,
            n: 0,
            heights: Vec::new(),
            cell_material: Vec::new(),
            surf_stiffness: [0.0; MAX_MATERIALS],
            surf_damping: [0.0; MAX_MATERIALS],
            surf_friction: [0.0; MAX_MATERIALS],
            surf_bearing: [0.0; MAX_MATERIALS],
            surf_max_depth: [0.0; MAX_MATERIALS],
            surface_ever: false,
            patch: None,
            meshes: Vec::new(),
            volume: None,
        }
    }

    /// Face grids of `n` by `n` heights, all zero, all rock. Caller has checked [`grid_size_ok`].
    pub fn with_grid(friction: Real, n: u32) -> PlanetGround {
        let mut g = PlanetGround::sphere(friction);
        let n_ = n as usize;
        g.n = n;
        g.heights = vec![0.0; 6 * n_ * n_];
        g.cell_material = vec![ROCK; 6 * (n_ - 1) * (n_ - 1)];
        g
    }

    /// Whether the ground is the exact sphere with nothing else: looked up by
    /// [`crate::terrain::SphereGround`], bit for bit as phase 20.3.
    pub fn is_bare(&self) -> bool {
        if self.volume.is_some() { return false; }
        self.n == 0 && self.patch.is_none() && !self.surface_ever && self.meshes.is_empty()
    }

    pub fn height_count(&self) -> usize {
        self.heights.len()
    }

    pub fn cell_count(&self) -> usize {
        self.cell_material.len()
    }

    fn cell_step(&self) -> Real {
        2.0 / (self.n - 1) as Real
    }

    /// The canonical vertex of vertex `idx` and every face's copy of it (the canonical one first).
    fn copies(&self, idx: usize) -> ([usize; 3], usize) {
        let n = self.n as usize;
        let (f, rest) = (idx / (n * n), idx % (n * n));
        let (i, j) = (rest % n, rest / n);
        let last = n - 1;
        let mut out = [idx; 3];
        if i != 0 && i != last && j != 0 && j != last {
            return (out, 1);
        }
        let s = self.cell_step();
        let w = face_w(f, -1.0 + i as Real * s, -1.0 + j as Real * s);
        let mut count = 0;
        for g in 0..6 {
            let (k, sg, a, b) = face_axes(g);
            if sg * comp(w, k) == 1.0 {
                // Exact: every part of `w` is ±1 or a grid value.
                let ig = ((comp(w, a) + 1.0) / s + 0.5).floor() as usize;
                let jg = ((comp(w, b) + 1.0) / s + 0.5).floor() as usize;
                out[count] = g * n * n + ig + jg * n;
                count += 1;
            }
        }
        (out, count)
    }

    /// Writes height `h` at vertex `idx`: a canonical vertex sets every copy; a copy is left as its
    /// canonical vertex says.
    pub fn write_height(&mut self, idx: usize, h: Real) {
        let (copies, count) = self.copies(idx);
        if copies[0] != idx {
            return;
        }
        for &c in &copies[..count] {
            self.heights[c] = h;
        }
    }

    /// Writes material row `m` (1 to 7). Caller has checked the numbers.
    pub fn set_material(&mut self, m: usize, stiffness: Real, damping: Real, friction: Real, bearing: Real, max_depth: Real) {
        self.surf_stiffness[m] = stiffness;
        self.surf_damping[m] = damping;
        self.surf_friction[m] = friction;
        self.surf_bearing[m] = bearing;
        self.surf_max_depth[m] = max_depth;
        self.surface_ever = true;
    }

    pub fn material_friction(&self, m: u8) -> Real {
        let m = m as usize;
        if self.surf_stiffness[m] == 0.0 {
            self.friction
        } else {
            self.surf_friction[m]
        }
    }

    /// Height and slopes `(∂h/∂u, ∂h/∂v)` on face `f` at `(u, v)`, and the cell's index.
    fn face_locate(&self, f: usize, u: Real, v: Real) -> (Real, Real, Real, usize) {
        if self.n == 0 {
            return (0.0, 0.0, 0.0, 0);
        }
        let n = self.n as usize;
        let face = &self.heights[f * n * n..(f + 1) * n * n];
        let (h, hu, hv, cell) = crate::terrain::locate_grid(face, self.n, self.n, -1.0, -1.0, self.cell_step(), u, v);
        (h, hu, hv, f * (n - 1) * (n - 1) + cell)
    }

    /// The face grids' height along direction `d` (the patch ignored) and the cell's material.
    pub fn base_at(&self, d: Vec3) -> (Real, u8) {
        let f = face_of(d);
        let (u, v) = face_uv(f, d).unwrap_or((0.0, 0.0));
        let (h, _, _, cell) = self.face_locate(f, u, v);
        let m = if self.n == 0 { ROCK } else { self.cell_material[cell] };
        (h, m)
    }

    /// The patch vertex `(i, j)`'s base height, from the faces.
    fn patch_base(&self, face: usize, u: Real, v: Real) -> Real {
        self.base_at(face_w(face, u, v)).0
    }

    /// The surface under `p` for a planet centred at `centre` with radius `radius`.
    pub fn surface_at(&self, centre: Vec3, radius: Real, p: Vec3) -> Surface {
        let d = p - centre;
        for mesh in &self.meshes {
            if let Some(s) = mesh.surface(centre, d) {
                return s;
            }
        }
        let windows = !self.meshes.is_empty() || self.volume.is_some();
        if windows && self.n == 0 && self.patch.is_none() && !self.surface_ever {
            return crate::terrain::SphereGround { centre, radius, friction: self.friction }.surface_at(p);
        }
        if let Some(patch) = &self.patch {
            if let Some((u, v)) = patch.locate(d) {
                let (h, hu, hv, _) = crate::terrain::locate_grid(&patch.heights, PATCH_N as u32, PATCH_N as u32, patch.u0, patch.v0, patch.du, u, v);
                let material = self.base_at(d).1;
                return tangent(centre, radius, patch.face as usize, u, v, h, hu, hv, material);
            }
        }
        let f = face_of(d);
        let Some((u, v)) = face_uv(f, d) else {
            // The centre itself: the north pole's plane.
            let n = Vec3::new(0.0, 1.0, 0.0);
            return Surface { plane: Plane { normal: n, offset: n.dot(centre) + radius }, material: ROCK };
        };
        let (h, hu, hv, cell) = self.face_locate(f, u, v);
        let material = if self.n == 0 { ROCK } else { self.cell_material[cell] };
        tangent(centre, radius, f, u, v, h, hu, hv, material)
    }

    /// Radial height including uploaded triangle windows.
    pub fn terrain_height(&self, d: Vec3, radius: Real) -> Real {
        for mesh in &self.meshes {
            if let Some((n, q, _)) = mesh.hit(d) {
                return n.dot(q) * (d.length() / n.dot(d)) - radius;
            }
        }
        self.height_along(d)
    }

    /// Radial height of the procedural ground alone (fine patch first).
    pub fn height_along(&self, d: Vec3) -> Real {
        if let Some(patch) = &self.patch {
            if let Some((u, v)) = patch.locate(d) {
                return crate::terrain::locate_grid(&patch.heights, PATCH_N as u32, PATCH_N as u32, patch.u0, patch.v0, patch.du, u, v).0;
            }
        }
        self.base_at(d).0
    }

    /// Whether `(face, u0, v0, du)` places a patch: spacing as [`patch_spacing_ok`], the corner a
    /// whole number of spacings, the window inside [`PATCH_REACH`], and a face grid to sample.
    pub fn patch_ok(&self, face: u32, u0: Real, v0: Real, du: Real) -> bool {
        let on = |x: Real| x.is_finite() && (x / du) == (x / du).floor();
        let span = (PATCH_N - 1) as Real * du;
        face < 6
            && patch_spacing_ok(du)
            && on(u0)
            && on(v0)
            && u0 >= -PATCH_REACH
            && v0 >= -PATCH_REACH
            && u0 + span <= PATCH_REACH
            && v0 + span <= PATCH_REACH
    }

    fn sampled_patch(&self, face: usize, u0: Real, v0: Real, du: Real) -> PlanetPatch {
        let mut heights = Vec::with_capacity(PATCH_N * PATCH_N);
        for j in 0..PATCH_N {
            for i in 0..PATCH_N {
                heights.push(self.patch_base(face, u0 + i as Real * du, v0 + j as Real * du));
            }
        }
        let n = PATCH_N * PATCH_N;
        PlanetPatch { face: face as u8, u0, v0, du, heights, removed: vec![0.0; n], compaction: vec![0.0; n], pending: vec![NO_STAMP; n] }
    }

    /// Places a fresh patch, sampled from the faces. Caller has checked [`PlanetGround::patch_ok`].
    pub fn set_patch(&mut self, face: u32, u0: Real, v0: Real, du: Real) {
        self.patch = Some(self.sampled_patch(face as usize, u0, v0, du));
    }

    /// Places a fresh patch as [`PlanetGround::set_patch`], then carries the old patch's dents
    /// (phase 20.6). A dent is how far an old vertex lies below its own base height. Each new
    /// vertex sinks below its base by the deepest dent among the vertices of every old cell that
    /// the new cells around it reach into. So all four corners of a new cell lie at least as deep
    /// as anything under it, and a dent is never made shallower, though it may widen by about two
    /// cells. Taking only the old cell the vertex lies in (until plan 038) let a narrow dent slip
    /// between the new vertices, and nine tenths of its depth could go; interpolating heights would
    /// halve a rut one cell wide, since the two grids do not line up. Carrying depths, not heights, adds no false dent on a slope. This re-anchors the
    /// patch on another face, or at another spacing, without losing the ruts it overlaps. With no
    /// old patch it is `set_patch`. With `depths` (a world that tracks them, plan 030) each new
    /// vertex also takes the deepest erosion of the same vertices, the rest of its dent as
    /// compaction, and its height from the two. Caller has checked [`PlanetGround::patch_ok`].
    pub fn reanchor_patch(&mut self, face: u32, u0: Real, v0: Real, du: Real, depths: bool) {
        let mut p = self.sampled_patch(face as usize, u0, v0, du);
        if let Some(old) = &self.patch {
            let n = PATCH_N;
            let mut dent = Vec::with_capacity(n * n);
            for j in 0..n {
                for i in 0..n {
                    let base = self.patch_base(old.face as usize, old.u0 + i as Real * old.du, old.v0 + j as Real * old.du);
                    let e = base - old.heights[i + j * n];
                    dent.push(if e > 0.0 { e } else { 0.0 });
                }
            }
            // Where the new vertices, and one more row all round, lie in steps of the old lattice.
            let mut place = Vec::with_capacity((n + 2) * (n + 2));
            for j in 0..n + 2 {
                for i in 0..n + 2 {
                    let d = face_w(face as usize, u0 + (i as Real - 1.0) * du, v0 + (j as Real - 1.0) * du);
                    place.push(face_uv(old.face as usize, d).map(|(u, v)| ((u - old.u0) / old.du, (v - old.v0) / old.du)));
                }
            }
            let last = (n - 1) as Real;
            for j in 0..n {
                for i in 0..n {
                    // The box, on the old lattice, of the new cells round this vertex. A face's
                    // straight lines are straight on another face too, so their corners bound them.
                    let (mut lo, mut hi) = ((Real::INFINITY, Real::INFINITY), (Real::NEG_INFINITY, Real::NEG_INFINITY));
                    for row in j..j + 3 {
                        for &(x, y) in place[row * (n + 2) + i..][..3].iter().flatten() {
                            lo = (lo.0.min(x), lo.1.min(y));
                            hi = (hi.0.max(x), hi.1.max(y));
                        }
                    }
                    if !(lo.0 <= last && lo.1 <= last && hi.0 >= 0.0 && hi.1 >= 0.0) {
                        continue;
                    }
                    let cols = lo.0.floor().max(0.0) as usize..=hi.0.ceil().min(last) as usize;
                    let (mut e, mut r): (Real, Real) = (0.0, 0.0);
                    for y in lo.1.floor().max(0.0) as usize..=hi.1.ceil().min(last) as usize {
                        for a in cols.clone().map(|x| x + y * n) {
                            e = e.max(dent[a]);
                            r = r.max(old.removed[a]);
                        }
                    }
                    if e > 0.0 {
                        p.heights[i + j * n] -= e;
                    }
                    if depths {
                        let c = e - r;
                        p.removed[i + j * n] = r;
                        p.compaction[i + j * n] = if c > 0.0 { c } else { 0.0 };
                    }
                }
            }
        }
        self.patch = Some(p);
        if depths {
            self.canonical(false);
        }
    }

    /// Writes the patch's heights from its depths (see [`surface_load::canonical`]).
    pub(crate) fn canonical(&mut self, adopt: bool) {
        let Some(mut patch) = self.patch.take() else { return };
        let view = PatchView { g: self, face: patch.face as usize, u0: patch.u0, v0: patch.v0, du: patch.du, centre: Vec3::ZERO, radius: 0.0 };
        let PlanetPatch { heights, removed, compaction, pending, .. } = &mut patch;
        surface_load::canonical(&view, surface_load::Cols { heights, removed, compaction, pending }, adopt);
        self.patch = Some(patch);
    }

    /// The material patch vertex `v` compacts and erodes as; `None` when hard or with no patch.
    pub(crate) fn patch_material(&self, v: usize) -> Option<u8> {
        let p = self.patch.as_ref()?;
        let (u, w) = (p.u0 + (v % PATCH_N) as Real * p.du, p.v0 + (v / PATCH_N) as Real * p.du);
        self.vertex_material(p.face as usize, u, w, p.du)
    }

    /// As [`crate::terrain::Terrain`]'s `set_grid_depth`, on the patch.
    pub(crate) fn set_patch_depth(&mut self, v: usize, removed: bool, depth: Real) {
        let Some(p) = self.patch.as_ref() else { return };
        let (u, w) = (p.u0 + (v % PATCH_N) as Real * p.du, p.v0 + (v / PATCH_N) as Real * p.du);
        let base = self.patch_base(p.face as usize, u, w);
        let Some(p) = self.patch.as_mut() else { return };
        if removed {
            p.removed[v] = depth;
        } else {
            p.compaction[v] = depth;
        }
        p.heights[v] = (base - p.removed[v]) - p.compaction[v];
    }

    /// The patch's erosion and compaction depths, per vertex, for the host.
    pub fn patch_depths(&self) -> Option<(&[Real], &[Real])> {
        self.patch.as_ref().map(|p| (&p.removed[..], &p.compaction[..]))
    }

    /// Whether the patch moved by `(di, dj)` whole spacings still fits. False with no patch.
    pub fn patch_move_ok(&self, di: i64, dj: i64) -> bool {
        match &self.patch {
            Some(p) => self.patch_ok(p.face as u32, p.u0 + di as Real * p.du, p.v0 + dj as Real * p.du, p.du),
            None => false,
        }
    }

    /// Shifts the patch by whole spacings; covered vertices keep their heights. Caller has checked
    /// [`PlanetGround::patch_move_ok`].
    pub fn move_patch(&mut self, di: i64, dj: i64) {
        let Some(old) = self.patch.take() else { return };
        let mut p = self.sampled_patch(old.face as usize, old.u0 + di as Real * old.du, old.v0 + dj as Real * old.du, old.du);
        let n = PATCH_N as i64;
        for j in 0..n {
            for i in 0..n {
                let (oi, oj) = (i + di, j + dj);
                if (0..n).contains(&oi) && (0..n).contains(&oj) {
                    let (v, o) = ((i + j * n) as usize, (oi + oj * n) as usize);
                    p.heights[v] = old.heights[o];
                    p.removed[v] = old.removed[o];
                    p.compaction[v] = old.compaction[o];
                }
            }
        }
        self.patch = Some(p);
    }

    /// The stamp one soft contact asks of the patch (as [`crate::terrain::Terrain::contact_stamp`],
    /// radially): the sphere at `p`, radius `radius`, normal impulse `jn` over the step. The
    /// stamp's `x`, `z` are its anchor-face coordinates and its radius is in face units,
    /// `r_f · |w|² / R`, which covers at least `r_f` metres every way. Heights are radial.
    pub fn contact_stamp(&self, centre: Vec3, radius_r: Real, material: u8, p: Vec3, radius: Real, jn: Real) -> Option<Stamp> {
        let patch = self.patch.as_ref()?;
        let m = material as usize;
        let k = self.surf_stiffness[m];
        let depth = self.surf_max_depth[m];
        if k == 0.0 || depth <= 0.0 || !(jn > 0.0) || !jn.is_finite() {
            return None;
        }
        let d = p - centre;
        if self.meshes.iter().any(|m| m.hit(d).is_some()) {
            return None;
        }
        let (u, v) = patch.locate(d)?;
        let rf = if radius > MIN_FOOTPRINT_RADIUS { radius } else { MIN_FOOTPRINT_RADIUS };
        let pressure = jn / (STEP_SECONDS * PI * rf * rf);
        let bottom = d.length() - radius - radius_r;
        let embed = self.patch_base(patch.face as usize, u, v) - bottom;
        let embed = if embed > 0.0 { embed } else { 0.0 };
        let q = self.surf_bearing[m] * (1.0 + embed / (2.0 * rf));
        if pressure <= q {
            return None;
        }
        let ww = 1.0 + u * u + v * v;
        Some(Stamp { x: u, z: v, radius: rf * ww / radius_r, target: bottom + q / k, max_depth: depth })
    }

    /// Applies a step's stamps to the patch, as [`crate::terrain::Terrain::apply_stamps`]: each
    /// vertex takes the lowest target asked (floored at its material's depth under the base),
    /// then moves down at most [`crate::terrain::MAX_SINK_PER_STEP`]. Order-free.
    pub fn apply_stamps(&mut self, stamps: &[Stamp]) {
        self.apply_ground(stamps, &mut SurfaceLoads::default(), Vec3::ZERO, 0.0);
    }

    /// The step's ground pass on the patch (plan 030, phase 30.1), as
    /// [`crate::terrain::Terrain::apply_ground`]: stamps, then the surface loads of a planet
    /// centred at `centre` with radius `radius`, then one sink limited move per vertex, then
    /// erosion. Returns the mass eroded, kg.
    pub fn apply_ground(&mut self, stamps: &[Stamp], loads: &mut SurfaceLoads, centre: Vec3, radius: Real) -> Real {
        let Some(mut patch) = self.patch.take() else { return 0.0 };
        let mut touched: Vec<u32> = Vec::new();
        let last = (PATCH_N - 1) as Real;
        let range = |offset: Real, r: Real, du: Real| -> (usize, usize) {
            let lo = ((offset - r) / du).ceil();
            let hi = ((offset + r) / du).floor();
            let lo = if lo < 0.0 { 0.0 } else { lo };
            let hi = if hi > last { last } else { hi };
            if lo > hi {
                (1, 0)
            } else {
                (lo as usize, hi as usize)
            }
        };
        for st in stamps {
            let (lo_i, hi_i) = range(st.x - patch.u0, st.radius, patch.du);
            let (lo_j, hi_j) = range(st.z - patch.v0, st.radius, patch.du);
            let mut hit = false;
            for j in lo_j..=hi_j {
                for i in lo_i..=hi_i {
                    let (vu, vv) = (patch.u0 + i as Real * patch.du, patch.v0 + j as Real * patch.du);
                    let (a, b) = (vu - st.x, vv - st.z);
                    if a * a + b * b <= st.radius * st.radius {
                        hit = true;
                        self.stamp_vertex(&mut patch, &mut touched, i, j, st);
                    }
                }
            }
            if !hit {
                let ni = ((st.x - patch.u0) / patch.du + 0.5).floor();
                let nj = ((st.z - patch.v0) / patch.du + 0.5).floor();
                if ni >= 0.0 && ni <= last && nj >= 0.0 && nj <= last {
                    self.stamp_vertex(&mut patch, &mut touched, ni as usize, nj as usize, st);
                }
            }
        }
        if !loads.list.is_empty() {
            self.load_targets(&mut patch, &mut touched, loads, centre, radius);
        }
        let view = PatchView { g: self, face: patch.face as usize, u0: patch.u0, v0: patch.v0, du: patch.du, centre, radius };
        let PlanetPatch { heights, removed, compaction, pending, .. } = &mut patch;
        let mass = surface_load::settle(&view, surface_load::Cols { heights, removed, compaction, pending }, &touched, loads, PATCH_N, NO_STAMP);
        self.patch = Some(patch);
        mass
    }

    /// A surface load's footprint frame on the patch lattice, or `None` when its centre is under
    /// an uploaded mesh window (which the patch does not carry) or behind the patch's face. On the
    /// patch the plane is the dented surface's; past it, the face grids' height with no slope.
    fn load_frame(&self, patch: &PlanetPatch, centre: Vec3, radius: Real, c: Vec3) -> Option<surface_load::Frame> {
        let d = c - centre;
        if self.meshes.iter().any(|m| m.hit(d).is_some()) {
            return None;
        }
        let f = patch.face as usize;
        let (u, v) = face_uv(f, d)?;
        let (h, hu, hv) = if patch.contains(u, v) {
            let (h, hu, hv, _) = crate::terrain::locate_grid(&patch.heights, PATCH_N as u32, PATCH_N as u32, patch.u0, patch.v0, patch.du, u, v);
            (h, hu, hv)
        } else {
            (self.height_along(d), 0.0, 0.0)
        };
        let (n, qu, qv, _, _) = tangent_frame(radius, f, u, v, h, hu, hv);
        Some(surface_load::Frame { gi: (u - patch.u0) / patch.du, gj: (v - patch.v0) / patch.du, eu: qu * patch.du, ev: qv * patch.du, normal: n })
    }

    /// The crater a blast of `yield_kg` kg of TNT centred at `c` leaves in the patch of a planet
    /// centred at `centre` with radius `radius` (plan 022, phase 22.3b; see [`crate::crater`]),
    /// sized by the material and height of the ground under its centre; `None` with no patch,
    /// under a mesh window, on a hard cell, above the cut-off or on ground that does not crater.
    pub(crate) fn crater_plan(&self, centre: Vec3, radius: Real, c: Vec3, yield_kg: Real, craters: &crate::crater::Craters) -> Option<crate::crater::Plan> {
        let patch = self.patch.as_ref()?;
        let fr = self.load_frame(patch, centre, radius, c)?;
        let d = c - centre;
        let m = self.base_at(d).1;
        if self.table().hard(m) {
            return None;
        }
        let (r, depth) = crate::crater::size(craters, m, yield_kg, d.length() - (radius + self.height_along(d)))?;
        Some(crate::crater::Plan { fr, radius: r, depth })
    }

    /// Cuts crater `p` into the patch of a planet centred at `centre` with radius `radius`
    /// ([`crate::crater::cut`]); returns the mass cut, kg.
    pub(crate) fn crater_cut(&mut self, p: &crate::crater::Plan, loads: &mut SurfaceLoads, centre: Vec3, radius: Real) -> Real {
        let Some(mut patch) = self.patch.take() else { return 0.0 };
        let view = PatchView { g: self, face: patch.face as usize, u0: patch.u0, v0: patch.v0, du: patch.du, centre, radius };
        let PlanetPatch { heights, removed, compaction, pending, .. } = &mut patch;
        let mass = crate::crater::cut(&view, surface_load::Cols { heights, removed, compaction, pending }, p, loads, PATCH_N);
        self.patch = Some(patch);
        mass
    }

    /// How many patch vertices a surface load reaches now (the command's result); 0 with no patch.
    pub fn load_reach(&self, centre: Vec3, radius: Real, c: Vec3, radius_mm: u32) -> u32 {
        let Some(patch) = &self.patch else { return 0 };
        match self.load_frame(patch, centre, radius, c) {
            Some(fr) => surface_load::reach(&fr, radius_mm, PATCH_N),
            None => 0,
        }
    }

    fn table(&self) -> surface_load::Table<'_> {
        surface_load::Table { stiffness: &self.surf_stiffness, bearing: &self.surf_bearing, max_depth: &self.surf_max_depth }
    }

    /// The material a patch vertex compacts as, or `None` when a cell around it is hard.
    fn vertex_material(&self, face: usize, u: Real, v: Real, du: Real) -> Option<u8> {
        let table = self.table();
        let h = 0.5 * du;
        for (a, b) in [(-h, -h), (h, -h), (-h, h), (h, h)] {
            if table.hard(self.base_at(face_w(face, u + a, v + b)).1) {
                return None;
            }
        }
        Some(self.base_at(face_w(face, u, v)).1)
    }

    /// [`PlanetGround::vertex_material`] and the vertex's base height from one lookup (phase 30.6).
    fn vertex_ground(&self, face: usize, u: Real, v: Real, du: Real) -> Option<(u8, Real)> {
        let table = self.table();
        let h = 0.5 * du;
        for (a, b) in [(-h, -h), (h, -h), (-h, h), (h, h)] {
            if table.hard(self.base_at(face_w(face, u + a, v + b)).1) {
                return None;
            }
        }
        let (base, m) = self.base_at(face_w(face, u, v));
        Some((m, base))
    }

    /// As [`crate::terrain::Terrain`]'s: the summed shares, then each vertex's target into the `min`.
    fn load_targets(&self, patch: &mut PlanetPatch, touched: &mut Vec<u32>, loads: &mut SurfaceLoads, centre: Vec3, radius: Real) {
        surface_load::ready(loads, PATCH_N);
        for l in 0..loads.list.len() {
            let load = loads.list[l];
            if let Some(fr) = self.load_frame(patch, centre, radius, load.centre) {
                surface_load::accumulate(loads, &load, &fr, PATCH_N);
            }
        }
        let table = self.table();
        let f = patch.face as usize;
        for t in 0..loads.touched.len() {
            let v = loads.touched[t] as usize;
            let (u, w) = (patch.u0 + (v % PATCH_N) as Real * patch.du, patch.v0 + (v / PATCH_N) as Real * patch.du);
            let Some((m, base)) = self.vertex_ground(f, u, w, patch.du) else { continue };
            loads.mat[v] = m;
            loads.base[v] = base;
            let x = base - patch.removed[v];
            let (p, pr) = loads.p_pr(v);
            let Some(want) = surface_load::target(&table, m, p, pr, x, patch.heights[v]) else { continue };
            if patch.pending[v] == NO_STAMP {
                touched.push(v as u32);
            }
            if want < patch.pending[v] {
                patch.pending[v] = want;
            }
        }
    }

    fn stamp_vertex(&self, patch: &mut PlanetPatch, touched: &mut Vec<u32>, i: usize, j: usize, st: &Stamp) {
        let v = i + j * PATCH_N;
        let floor = self.patch_base(patch.face as usize, patch.u0 + i as Real * patch.du, patch.v0 + j as Real * patch.du) - patch.removed[v] - st.max_depth;
        let t = if st.target > floor { st.target } else { floor };
        if patch.pending[v] == NO_STAMP {
            touched.push(v as u32);
        }
        if t < patch.pending[v] {
            patch.pending[v] = t;
        }
    }
}

/// The patch as the ground pass sees it ([`surface_load::Ground`]); `centre` and `radius` are the
/// planet's (only area and point read them).
struct PatchView<'a> {
    g: &'a PlanetGround,
    face: usize,
    u0: Real,
    v0: Real,
    du: Real,
    centre: Vec3,
    radius: Real,
}

impl PatchView<'_> {
    fn at(&self, v: usize) -> (Real, Real) {
        (self.u0 + (v % PATCH_N) as Real * self.du, self.v0 + (v / PATCH_N) as Real * self.du)
    }
}

impl surface_load::Ground for PatchView<'_> {
    fn base(&self, v: usize) -> Real {
        let (u, w) = self.at(v);
        self.g.patch_base(self.face, u, w)
    }

    fn material(&self, v: usize) -> Option<u8> {
        let (u, w) = self.at(v);
        self.g.vertex_material(self.face, u, w, self.du)
    }

    fn area(&self, v: usize) -> Real {
        let (u, w) = self.at(v);
        let (_, qu, qv, _, _) = tangent_frame(self.radius, self.face, u, w, 0.0, 0.0, 0.0);
        qu.cross(qv).length() * self.du * self.du
    }

    fn point(&self, v: usize, h: Real) -> Vec3 {
        let (u, w) = self.at(v);
        let d = face_w(self.face, u, w);
        let l = w_len(d);
        self.centre + Vec3::new(d.x / l, d.y / l, d.z / l) * (self.radius + h)
    }
}

/// The tangent plane of the curved surface at `(u, v)` on face `f`, height `h` and slopes
/// `(hu, hv)`: `q = c + (R + h) dir`, normal `∂q/∂u × ∂q/∂v` outward, offset `n · c + (R + h)(n · dir)`.
#[allow(clippy::too_many_arguments)]
#[inline]
fn tangent(centre: Vec3, radius: Real, f: usize, u: Real, v: Real, h: Real, hu: Real, hv: Real, material: u8) -> Surface {
    let (n, _, _, rh, dir) = tangent_frame(radius, f, u, v, h, hu, hv);
    Surface { plane: Plane { normal: n, offset: n.dot(centre) + rh * n.dot(dir) }, material }
}

/// The curved surface's frame at `(u, v)` on face `f`: the outward unit normal, `∂q/∂u` and
/// `∂q/∂v` (metres per face unit), `R + h` and the radial direction.
#[allow(clippy::too_many_arguments)]
#[inline]
fn tangent_frame(radius: Real, f: usize, u: Real, v: Real, h: Real, hu: Real, hv: Real) -> (Vec3, Vec3, Vec3, Real, Vec3) {
    let (_, _, a, b) = face_axes(f);
    let w = face_w(f, u, v);
    let l = w_len(w);
    let dir = Vec3::new(w.x / l, w.y / l, w.z / l);
    let rh = radius + h;
    let l3 = l * l * l;
    // ∂dir/∂u = e_a / L − w u / L³.
    let ddu = unit(a) * (1.0 / l) - w * (u / l3);
    let ddv = unit(b) * (1.0 / l) - w * (v / l3);
    let qu = dir * hu + ddu * rh;
    let qv = dir * hv + ddv * rh;
    let mut n = qu.cross(qv);
    let len = n.length();
    n = if len > 0.0 { n / len } else { dir };
    if n.dot(dir) < 0.0 {
        n = n * -1.0;
    }
    (n, qu, qv, rh, dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn faces_and_their_coordinates() {
        assert_eq!(face_of(Vec3::new(1.0, 1.0, 1.0)), 0, "a tie goes to +x");
        assert_eq!(face_of(Vec3::new(-1.0, 1.0, 0.5)), 1);
        assert_eq!(face_of(Vec3::new(0.2, 1.0, -1.0)), 2, "y wins its tie with z");
        assert_eq!(face_of(Vec3::new(0.0, 0.0, -2.0)), 5);
        for f in 0..6 {
            let w = face_w(f, 0.25, -0.5);
            assert_eq!(face_of(w), f);
            assert_eq!(face_uv(f, w * 3.0), Some((0.25, -0.5)));
        }
    }

    #[test]
    fn every_edge_vertex_has_one_height() {
        let mut g = PlanetGround::with_grid(0.8, 5);
        for idx in 0..g.height_count() {
            g.write_height(idx, idx as Real);
        }
        // Every copy of a vertex reads its canonical face's value.
        let n = 5usize;
        let s = 0.5;
        for idx in 0..g.height_count() {
            let (f, r) = (idx / 25, idx % 25);
            let w = face_w(f, -1.0 + (r % n) as Real * s, -1.0 + (r / n) as Real * s);
            for idx2 in 0..g.height_count() {
                let (f2, r2) = (idx2 / 25, idx2 % 25);
                if face_w(f2, -1.0 + (r2 % n) as Real * s, -1.0 + (r2 / n) as Real * s) == w {
                    assert_eq!(g.heights[idx], g.heights[idx2], "vertex {idx} and {idx2}");
                }
            }
        }
        // A cube corner belongs to an x face.
        let corner = g.copies(2 * 25).0[0];
        assert!(corner / 25 <= 1, "corner owned by face {}", corner / 25);
    }

    #[test]
    fn zero_heights_are_the_sphere_between_vertices() {
        let g = PlanetGround::with_grid(0.8, 129);
        let c = Vec3::new(3.0, -250.0, 1.0);
        for f in 0..6 {
            for &(u, v) in &[(0.0039, 0.0039), (0.5 + 1.0 / 256.0, -0.3), (0.99, 0.99)] {
                let w = face_w(f, u, v);
                let p = c + w * (250.0 / w.length());
                let s = g.surface_at(c, 250.0, p);
                assert!(s.plane.distance(p).abs() < 1e-9, "face {f} ({u}, {v}): {}", s.plane.distance(p));
                assert!((s.plane.normal - w * (1.0 / w.length())).length() < 1e-12);
            }
        }
    }
}
