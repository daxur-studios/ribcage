//! Terrain: a grid of heights, `y = h(x, z)`, split into fixed triangles (plan 003, phase 3.1).
//!
//! The grid has `nx` by `nz` points, `cell` metres apart, from the corner `(x0, z0)`. Point
//! `(i, j)` sits at `x = x0 + i * cell`, `z = z0 + j * cell`, and its height is `heights[i + j * nx]`.
//! Every cell is two flat triangles, split along the diagonal from `(i, j)` to `(i + 1, j + 1)`:
//! the one with `u >= v` (where `u`, `v` are the position in the cell, 0 to 1) is
//! `(i, j) (i+1, j) (i+1, j+1)`, the other is `(i, j) (i+1, j+1) (i, j+1)`. Each triangle has an
//! exact plane, so the surface is continuous, the contact code can hold a plane for a whole step,
//! and the renderer draws the very same triangles.
//!
//! Outside the grid the edge heights continue flat: a point past an edge reads the height of the
//! nearest edge point, and its plane has no slope in the direction it is past. A node that leaves
//! the map therefore still has ground.
//!
//! Only `+ - * /`, `sqrt` and `floor` (all exactly specified by IEEE 754), so the same bits come
//! out natively and in WebAssembly. A non-finite coordinate reads as the grid's first corner (the
//! comparisons below are false for NaN); callers that care reject such positions earlier.
//!
//! The terrain is read-only data in [`crate::world::World`]; it changes only through commands
//! ([`crate::command`]), so a recording holds its terrain.
//!
//! **Surface types (plan 007, phase 7.1).** Each cell has a material id (`cell_material`, one
//! `u8` per cell, row after row along `x`: cell `(i, j)` at `i + j * (nx - 1)`), indexing a table
//! of [`MAX_MATERIALS`] rows stored one array per field (`surf_*`). Row 0 is rock and cannot be
//! written: hard contact (stiffness zero means compliance zero) and the terrain's own friction. A
//! row never written reads as rock too. A terrain that never had a surface command is all rock
//! and hashes as before (`surface_ever`).

use crate::maths::PI;
pub use crate::planet_ground::PlanetGround;
use crate::real::{Real, Vec3};
use crate::surface_load::{self, SurfaceLoads};
use crate::STEP_SECONDS;

/// Most grid points along one side. **[assumption]** 257 gives a 256-cell side (a power of two
/// plus one, the usual height-map size) and bounds one terrain at 66,049 heights, 528 KB.
pub const MAX_GRID: u32 = 257;

/// Rows in the surface table (plan 007): index 0 is rock.
pub const MAX_MATERIALS: usize = 8;
/// The rock row: hard contact with the terrain's friction.
pub const ROCK: u8 = 0;
/// Smallest footprint radius a soft contact uses, in metres: a node's area is
/// `π · max(r, MIN_FOOTPRINT_RADIUS)²` (plan 007, "Settled").
pub const MIN_FOOTPRINT_RADIUS: Real = 0.05;

/// Vertices along one side of the deformable grid (plan 007, phase 7.2). **[assumption]**
pub const GRID_N: usize = 128;
/// Spacing of the deformable grid's vertices, metres: 32 m square for 128 vertices. A power of two
/// fraction, so every position the grid works out is exact. **[assumption]**
pub const GRID_CELL: Real = 0.25;
/// Each part of a `CMD_SHIFT_GROUND` shift must be below this in size, metres (plan 015, 15.9):
/// 1e9 m keeps a whole number of `GRID_CELL` exact in f64 with a wide margin.
pub const MAX_GROUND_SHIFT: Real = 1.0e9;
/// Most one grid vertex may be lowered in one step, metres: stops a single bad impulse from
/// digging a well (plan 007, "Settled"). **[assumption]**
pub const MAX_SINK_PER_STEP: Real = 0.05;
const NO_STAMP: Real = Real::INFINITY;

/// A plane with an upward unit normal: the signed distance of `p` from it is
/// `normal . p - offset`, positive above the ground.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Plane {
    pub normal: Vec3,
    pub offset: Real,
}

impl Plane {
    /// Signed distance of `p` above the plane.
    pub fn distance(&self, p: Vec3) -> Real {
        self.normal.dot(p) - self.offset
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Terrain {
    pub(crate) volume: Option<Box<crate::static_mesh::Volume>>,
    pub nx: u32,
    pub nz: u32,
    pub x0: Real,
    pub z0: Real,
    pub cell: Real,
    /// One Coulomb coefficient for the whole terrain (static equals kinetic).
    pub friction: Real,
    /// `nx * nz` heights, row after row along `x` (index `i + j * nx`).
    pub heights: Vec<Real>,
    /// `(nx - 1) * (nz - 1)` material ids, one per cell, row after row along `x`
    /// (index `i + j * (nx - 1)`). All rock until `CMD_SURFACE_CELLS` writes them.
    pub cell_material: Vec<u8>,
    /// Surface table, one array per field (layout rule 3), [`MAX_MATERIALS`] rows. `surf_stiffness`
    /// is `k_p` in Pa/m; zero means hard (rock, or a row never written).
    pub surf_stiffness: [Real; MAX_MATERIALS],
    /// `c_p`, Pa·s/m.
    pub surf_damping: [Real; MAX_MATERIALS],
    /// Coulomb coefficient (static equals kinetic). Unused for a hard row, which takes `friction`.
    pub surf_friction: [Real; MAX_MATERIALS],
    /// Bearing strength in pascals (read by the deform stamp, phase 7.2).
    pub surf_bearing: [Real; MAX_MATERIALS],
    /// Deepest the ground may be pressed below its base height, metres (phase 7.2).
    pub surf_max_depth: [Real; MAX_MATERIALS],
    /// A surface command has run on this terrain: the table and the cells are in the hash.
    pub surface_ever: bool,
    /// The deformable height grid (phase 7.2), once `CMD_SET_DEFORM_GRID` has placed it.
    pub grid: Option<DeformGrid>,
}

/// A square grid of absolute heights near the action, `GRID_N` by `GRID_N` vertices `GRID_CELL`
/// apart from the corner `(x0, z0)`, split into triangles exactly as the base terrain is. Ground
/// only ever goes down in it (the stamp), so it keeps ruts and craters.
#[derive(Clone, Debug, PartialEq)]
pub struct DeformGrid {
    pub x0: Real,
    pub z0: Real,
    /// `GRID_N * GRID_N` heights, row after row along `x` (index `i + j * GRID_N`).
    pub heights: Vec<Real>,
    /// Per vertex, metres eroded below the base so far (plan 030, phase 30.2), and metres pressed
    /// below that (compaction), both 0 until the world first sends a surface load, erosion or
    /// restore command; from then on every height is `(base − removed) − compaction`
    /// ([`crate::surface_load`]).
    pub removed: Vec<Real>,
    pub compaction: Vec<Real>,
    /// Scratch for the stamp: the lowest target asked of each vertex this step, `NO_STAMP` between
    /// steps (so it is always the same when the state is hashed or compared).
    pub(crate) pending: Vec<Real>,
}

/// One contact's request to the grid: lower every vertex within `radius` of `(x, z)` (the nearest
/// vertex at least) to `target`, but never below `max_depth` under the base ground there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stamp {
    pub x: Real,
    pub z: Real,
    pub radius: Real,
    pub target: Real,
    pub max_depth: Real,
}

/// What a contact keeps for its step: its plane and the material under it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Surface {
    pub plane: Plane,
    pub material: u8,
}

/// Plan 020, phase 20.3 (brief D5, option A): the planet's ground as an exact sphere of the
/// planet's radius, all rock, one friction coefficient. The plane under a point is the tangent
/// plane at the point's foot on the sphere, so its signed distance is `|p − c| − R`. Only
/// `+ − × ÷` and `sqrt`. At the centre itself the normal is `+y`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SphereGround {
    pub centre: Vec3,
    pub radius: Real,
    pub friction: Real,
}

impl SphereGround {
    pub fn surface_at(&self, p: Vec3) -> Surface {
        let d = p - self.centre;
        let r = d.length();
        let normal = if r > 0.0 { d / r } else { Vec3::new(0.0, 1.0, 0.0) };
        Surface { plane: Plane { normal, offset: normal.dot(self.centre) + self.radius }, material: ROCK }
    }
}

/// [`crate::world::World::ground`] from the world's fields, so a caller can hold it while it
/// borrows other fields mutably.
pub fn ground_of<'a>(terrain: &'a Option<Terrain>, planet: &Option<crate::planet::Planet>, ground: &'a Option<PlanetGround>) -> Option<Ground<'a>> {
    if let Some(t) = terrain {
        return Some(Ground::Flat(t));
    }
    match (planet, ground) {
        // A bare sphere keeps phase 20.3's lookup, bit for bit.
        (Some(p), Some(g)) if g.is_bare() => Some(Ground::Sphere(SphereGround { centre: p.centre, radius: p.radius, friction: g.friction })),
        (Some(p), Some(g)) => Some(Ground::Planet(PlanetView { centre: p.centre, radius: p.radius, ground: g })),
        _ => None,
    }
}

/// The planet's ground with height (phase 20.4) as the contacts read it: the grids and the
/// planet's centre and radius.
#[derive(Clone, Copy, Debug)]
pub struct PlanetView<'a> {
    pub centre: Vec3,
    pub radius: Real,
    pub ground: &'a PlanetGround,
}

/// The ground the contacts and the sleep pass read (phase 20.3): the flat height map, or the
/// planet's sphere. Never both: setting one clears the other.
#[derive(Clone, Copy, Debug)]
pub enum Ground<'a> {
    Flat(&'a Terrain),
    Sphere(SphereGround),
    Planet(PlanetView<'a>),
}

impl<'a> Ground<'a> {
    /// The plane and the material under `p`. On flat ground, the lookup at `(p.x, p.z)`, as always.
    pub fn surface_at(&self, p: Vec3) -> Surface {
        match self {
            Ground::Flat(t) => t.surface_at(p.x, p.z),
            Ground::Sphere(s) => s.surface_at(p),
            Ground::Planet(v) => v.ground.surface_at(v.centre, v.radius, p),
        }
    }

    pub fn plane_at(&self, p: Vec3) -> Plane {
        self.surface_at(p).plane
    }

    /// The surface table as contacts read it: stiffness, damping and friction per material.
    pub fn materials(&self) -> ([Real; MAX_MATERIALS], [Real; MAX_MATERIALS], [Real; MAX_MATERIALS]) {
        match self {
            Ground::Flat(t) => {
                let mut f = [0.0; MAX_MATERIALS];
                for (m, x) in f.iter_mut().enumerate() {
                    *x = t.material_friction(m as u8);
                }
                (t.surf_stiffness, t.surf_damping, f)
            }
            Ground::Sphere(s) => ([0.0; MAX_MATERIALS], [0.0; MAX_MATERIALS], [s.friction; MAX_MATERIALS]),
            Ground::Planet(v) => {
                let g = v.ground;
                let mut f = [0.0; MAX_MATERIALS];
                for (m, x) in f.iter_mut().enumerate() {
                    *x = g.material_friction(m as u8);
                }
                (g.surf_stiffness, g.surf_damping, f)
            }
        }
    }

    /// Whether this ground has a deformable part (a flat deform grid or a planet patch), so the
    /// step should ask for stamps.
    pub fn deforms(&self) -> bool {
        match self {
            Ground::Flat(t) => t.grid.is_some(),
            Ground::Sphere(_) => false,
            Ground::Planet(v) => v.ground.patch.is_some(),
        }
    }

    /// The stamp one soft contact asks: the sphere at `p`, radius `radius`, normal impulse `jn`.
    /// On flat ground [`Terrain::contact_stamp`] at `(p.x, p.y, p.z)`, as always.
    pub fn contact_stamp(&self, material: u8, p: Vec3, radius: Real, jn: Real) -> Option<Stamp> {
        match self {
            Ground::Flat(t) => t.contact_stamp(material, p.x, p.y, p.z, radius, jn),
            Ground::Sphere(_) => None,
            Ground::Planet(v) => v.ground.contact_stamp(v.centre, v.radius, material, p, radius, jn),
        }
    }

    /// The flat terrain, for what only it has (the deform grid and its stamps).
    pub fn terrain(&self) -> Option<&'a Terrain> {
        match self {
            Ground::Flat(t) => Some(t),
            Ground::Sphere(_) | Ground::Planet(_) => None,
        }
    }
}

/// One axis of a lookup: the cell index, the position in the cell (0 to 1) and whether the
/// point was past the grid on this axis.
struct Axis {
    cell: usize,
    frac: Real,
    outside: bool,
}

fn axis(coord: Real, origin: Real, cell: Real, points: u32) -> Axis {
    let last = (points - 1) as Real;
    let mut t = (coord - origin) / cell;
    let mut outside = false;
    // The negated form is on purpose: it is also true for NaN, which reads as the first point.
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    if !(t >= 0.0) {
        // Before the first point, or not a number.
        outside = t < 0.0;
        t = 0.0;
    } else if t > last {
        outside = true;
        t = last;
    }
    let mut i = t.floor();
    // The last point belongs to the last cell, at its far edge.
    if i > last - 1.0 {
        i = last - 1.0;
    }
    Axis { cell: i as usize, frac: t - i, outside }
}

/// [`Terrain::locate`] on any grid of heights (the base terrain's, the deformable grid's, a planet
/// face's or its patch's): height, the two slopes and the cell's index.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn locate_grid(heights: &[Real], nx: u32, nz: u32, x0: Real, z0: Real, cell: Real, x: Real, z: Real) -> (Real, Real, Real, usize) {
    locate_on(heights, nx, nz, x0, z0, cell, x, z)
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn locate_on(heights: &[Real], nx: u32, nz: u32, x0: Real, z0: Real, cell: Real, x: Real, z: Real) -> (Real, Real, Real, usize) {
    let ax = axis(x, x0, cell, nx);
    let az = axis(z, z0, cell, nz);
    let (i, j) = (ax.cell, az.cell);
    let stride = nx as usize;
    let c = i + j * (stride - 1);
    let h = |i: usize, j: usize| heights[i + j * stride];
    let (h00, h10, h01, h11) = (h(i, j), h(i + 1, j), h(i, j + 1), h(i + 1, j + 1));
    // The two edge differences of the triangle, along x and along z.
    let (dx, dz) = if ax.frac >= az.frac { (h10 - h00, h11 - h10) } else { (h11 - h01, h01 - h00) };
    let height = h00 + ax.frac * dx + az.frac * dz;
    let sx = if ax.outside { 0.0 } else { dx / cell };
    let sz = if az.outside { 0.0 } else { dz / cell };
    (height, sx, sz, c)
}

impl DeformGrid {
    /// A grid with its corner at `(x0, z0)`, every height sampled from the base terrain.
    pub fn sampled(base: &Terrain, x0: Real, z0: Real) -> DeformGrid {
        let mut heights = Vec::with_capacity(GRID_N * GRID_N);
        for j in 0..GRID_N {
            for i in 0..GRID_N {
                heights.push(base.height_at(x0 + i as Real * GRID_CELL, z0 + j as Real * GRID_CELL));
            }
        }
        let n = GRID_N * GRID_N;
        DeformGrid { x0, z0, heights, removed: vec![0.0; n], compaction: vec![0.0; n], pending: vec![NO_STAMP; n] }
    }

    /// Far edge of the grid along each axis (the last vertex).
    pub fn x1(&self) -> Real {
        self.x0 + (GRID_N - 1) as Real * GRID_CELL
    }

    pub fn z1(&self) -> Real {
        self.z0 + (GRID_N - 1) as Real * GRID_CELL
    }

    /// Whether `(x, z)` is on the grid (its edge counts). False for a point that is not a number.
    pub fn contains(&self, x: Real, z: Real) -> bool {
        x >= self.x0 && x <= self.x1() && z >= self.z0 && z <= self.z1()
    }

    fn locate(&self, x: Real, z: Real) -> (Real, Real, Real, usize) {
        locate_on(&self.heights, GRID_N as u32, GRID_N as u32, self.x0, self.z0, GRID_CELL, x, z)
    }
}

impl Terrain {
    /// A flat terrain at height zero. The caller has checked the sizes (`2..=MAX_GRID` each).
    pub fn flat(nx: u32, nz: u32, x0: Real, z0: Real, cell: Real, friction: Real) -> Terrain {
        Terrain {
            volume: None,
            nx,
            nz,
            x0,
            z0,
            cell,
            friction,
            heights: vec![0.0; nx as usize * nz as usize],
            cell_material: vec![ROCK; (nx as usize - 1) * (nz as usize - 1)],
            surf_stiffness: [0.0; MAX_MATERIALS],
            surf_damping: [0.0; MAX_MATERIALS],
            surf_friction: [0.0; MAX_MATERIALS],
            surf_bearing: [0.0; MAX_MATERIALS],
            surf_max_depth: [0.0; MAX_MATERIALS],
            surface_ever: false,
            grid: None,
        }
    }

    pub fn cell_count(&self) -> usize {
        self.cell_material.len()
    }

    /// Writes material row `m` (1 to 7; row 0 is rock). The caller has checked the numbers.
    pub fn set_material(&mut self, m: usize, stiffness: Real, damping: Real, friction: Real, bearing: Real, max_depth: Real) {
        self.surf_stiffness[m] = stiffness;
        self.surf_damping[m] = damping;
        self.surf_friction[m] = friction;
        self.surf_bearing[m] = bearing;
        self.surf_max_depth[m] = max_depth;
        self.surface_ever = true;
    }

    /// The friction coefficient contact uses on material `m`: the terrain's own on a hard row.
    pub fn material_friction(&self, m: u8) -> Real {
        let m = m as usize;
        if self.surf_stiffness[m] == 0.0 {
            self.friction
        } else {
            self.surf_friction[m]
        }
    }

    pub fn height_count(&self) -> usize {
        self.heights.len()
    }

    /// Height and the two slopes (`dh/dx`, `dh/dz`) of the triangle under `(x, z)`, with the
    /// slope zero along an axis the point is past, and the cell's index.
    fn locate(&self, x: Real, z: Real) -> (Real, Real, Real, usize) {
        locate_on(&self.heights, self.nx, self.nz, self.x0, self.z0, self.cell, x, z)
    }

    /// Ground height at `(x, z)`.
    pub fn height_at(&self, x: Real, z: Real) -> Real {
        self.locate(x, z).0
    }

    /// The plane of the triangle under `(x, z)` (the surface itself, extended flat past the edges).
    pub fn plane_at(&self, x: Real, z: Real) -> Plane {
        self.surface_at(x, z).plane
    }

    /// The material of the cell under `(x, z)` (past an edge, the nearest edge cell's).
    pub fn material_at(&self, x: Real, z: Real) -> u8 {
        self.surface_at(x, z).material
    }

    /// The plane and the material under `(x, z)`, from one lookup. The plane's arithmetic is the
    /// one [`Terrain::plane_at`] always had. Inside the deformable grid the plane is the grid's own
    /// triangle (phase 7.2); the material is the base cell's there too (the grid never changes it).
    pub fn surface_at(&self, x: Real, z: Real) -> Surface {
        let (h, sx, sz, cell) = match &self.grid {
            Some(g) if g.contains(x, z) => {
                let (h, sx, sz, _) = g.locate(x, z);
                (h, sx, sz, self.locate(x, z).3)
            }
            _ => self.locate(x, z),
        };
        let len = (1.0 + sx * sx + sz * sz).sqrt();
        let normal = Vec3::new(-sx / len, 1.0 / len, -sz / len);
        Surface {
            plane: Plane { normal, offset: normal.dot(Vec3::new(x, h, z)) },
            material: self.cell_material[cell],
        }
    }

    /// Height of the base terrain at `(x, z)`, ignoring any dents in the grid.
    pub fn base_height_at(&self, x: Real, z: Real) -> Real {
        self.locate(x, z).0
    }

    /// Whether a grid corner `(x0, z0)` is allowed: both on the grid lattice (a whole number of
    /// `GRID_CELL` from the terrain's own corner) and the whole grid inside the terrain.
    pub fn grid_corner_ok(&self, x0: Real, z0: Real) -> bool {
        let on_lattice = |v: Real, origin: Real| {
            let q = (v - origin) / GRID_CELL;
            q == q.floor()
        };
        let span = (GRID_N - 1) as Real * GRID_CELL;
        let end_x = self.x0 + (self.nx - 1) as Real * self.cell;
        let end_z = self.z0 + (self.nz - 1) as Real * self.cell;
        x0.is_finite()
            && z0.is_finite()
            && on_lattice(x0, self.x0)
            && on_lattice(z0, self.z0)
            && x0 >= self.x0
            && z0 >= self.z0
            && x0 + span <= end_x
            && z0 + span <= end_z
    }

    /// Places a fresh grid with its corner at `(x0, z0)`, sampled from the base. Caller has checked
    /// [`Terrain::grid_corner_ok`].
    pub fn set_grid(&mut self, x0: Real, z0: Real) {
        self.grid = Some(DeformGrid::sampled(self, x0, z0));
    }

    /// Shifts the grid by `(di, dj)` whole cells: a vertex still covered keeps its height (dents
    /// stay at their world place), a new one is sampled from the base. Caller has checked there is
    /// a grid and that the new corner passes [`Terrain::grid_corner_ok`].
    pub fn move_grid(&mut self, di: i64, dj: i64) {
        let Some(old) = self.grid.take() else { return };
        let x0 = old.x0 + di as Real * GRID_CELL;
        let z0 = old.z0 + dj as Real * GRID_CELL;
        let mut grid = DeformGrid::sampled(self, x0, z0);
        let n = GRID_N as i64;
        for j in 0..n {
            for i in 0..n {
                let (oi, oj) = (i + di, j + dj);
                if (0..n).contains(&oi) && (0..n).contains(&oj) {
                    let (v, o) = ((i + j * n) as usize, (oi + oj * n) as usize);
                    grid.heights[v] = old.heights[o];
                    grid.removed[v] = old.removed[o];
                    grid.compaction[v] = old.compaction[o];
                }
            }
        }
        self.grid = Some(grid);
    }

    /// Whether `CMD_SHIFT_GROUND` takes the shift `(dx, dy, dz)`: every part finite and below
    /// [`MAX_GROUND_SHIFT`] in size, `dx` and `dz` whole multiples of `GRID_CELL` (plan 015, 15.9).
    pub fn ground_shift_ok(dx: Real, dy: Real, dz: Real) -> bool {
        let small = |v: Real| v.is_finite() && v.abs() < MAX_GROUND_SHIFT;
        let whole_cells = |v: Real| {
            let q = v / GRID_CELL;
            q == q.floor()
        };
        small(dx) && small(dy) && small(dz) && whole_cells(dx) && whole_cells(dz)
    }

    /// Shifts the whole ground by `(dx, dy, dz)` and keeps every stored height (plan 015, phase
    /// 15.9, the rebase): the terrain's and the deform grid's corners move by `(dx, dz)` and every
    /// height of both by `dy`. Grid vertex `(i, j)` keeps its height, so a dent moves with the
    /// ground. A zero part leaves its values untouched bit for bit (no `-0 + 0`). Material ids,
    /// the surface table and the stamp scratch are relative to the cells and do not change. Caller
    /// has checked [`Terrain::ground_shift_ok`].
    pub fn shift(&mut self, dx: Real, dy: Real, dz: Real) {
        let add = |v: &mut Real, d: Real| {
            if d != 0.0 {
                *v += d;
            }
        };
        if let Some(v) = &mut self.volume { v.anchor = v.anchor + Vec3::new(dx, dy, dz); }
        add(&mut self.x0, dx);
        add(&mut self.z0, dz);
        if dy != 0.0 {
            for h in &mut self.heights {
                *h += dy;
            }
        }
        if let Some(g) = self.grid.as_mut() {
            add(&mut g.x0, dx);
            add(&mut g.z0, dz);
            if dy != 0.0 {
                for h in &mut g.heights {
                    *h += dy;
                }
            }
        }
    }

    /// The material grid vertex `v` compacts and erodes as; `None` when hard or with no grid.
    pub(crate) fn grid_material(&self, v: usize) -> Option<u8> {
        let g = self.grid.as_ref()?;
        surface_load::Ground::material(&FlatView { t: self, x0: g.x0, z0: g.z0 }, v)
    }

    /// Writes grid vertex `v`'s eroded (`removed`) or compacted depth and its height from the two
    /// (`CMD_PATCH_REMOVED`, `CMD_PATCH_COMPACTION`).
    pub(crate) fn set_grid_depth(&mut self, v: usize, removed: bool, depth: Real) {
        let Some(mut g) = self.grid.take() else { return };
        if removed {
            g.removed[v] = depth;
        } else {
            g.compaction[v] = depth;
        }
        let base = surface_load::Ground::base(&FlatView { t: self, x0: g.x0, z0: g.z0 }, v);
        g.heights[v] = (base - g.removed[v]) - g.compaction[v];
        self.grid = Some(g);
    }

    /// The grid's erosion and compaction depths, per vertex, for the host (both empty with no grid).
    pub fn grid_depths(&self) -> Option<(&[Real], &[Real])> {
        self.grid.as_ref().map(|g| (&g.removed[..], &g.compaction[..]))
    }

    /// The stamp one soft contact asks for, or none (plan 007, phase 7.2). `jn` is the contact's
    /// normal impulse over the step (N·s), `(x, y, z)` the contact's place after the solve and
    /// `radius` its sphere. Pressure is `p = jn / (Δt · A)` on the footprint
    /// `A = π · max(r, 0.05)²`. The ground yields above its bearing strength, which rises with
    /// embedment like a footing's: `q = bearing · (1 + z / (2 r_f))` with `z` how far the sphere's
    /// bottom is below the base ground. The target is the bottom plus the elastic depth `q / k_p`,
    /// so the contact keeps the pressure `q` it yielded at. Rock (stiffness or depth zero) never
    /// asks. `None` also when there is no grid, the contact is off it or the pressure holds.
    pub fn contact_stamp(&self, material: u8, x: Real, y: Real, z: Real, radius: Real, jn: Real) -> Option<Stamp> {
        let grid = self.grid.as_ref()?;
        let m = material as usize;
        let k = self.surf_stiffness[m];
        let depth = self.surf_max_depth[m];
        if k == 0.0 || depth <= 0.0 || !(jn > 0.0) || !jn.is_finite() || !grid.contains(x, z) {
            return None;
        }
        let rf = if radius > MIN_FOOTPRINT_RADIUS { radius } else { MIN_FOOTPRINT_RADIUS };
        let p = jn / (STEP_SECONDS * PI * rf * rf);
        let bottom = y - radius;
        let embed = self.base_height_at(x, z) - bottom;
        let embed = if embed > 0.0 { embed } else { 0.0 };
        let q = self.surf_bearing[m] * (1.0 + embed / (2.0 * rf));
        if p <= q {
            return None;
        }
        Some(Stamp { x, z, radius: rf, target: bottom + q / k, max_depth: depth })
    }

    /// Applies every stamp of a step. Each vertex takes the lowest target asked of it (a commutative
    /// `min`, floored at `max_depth` under the base ground there), then moves down by at most
    /// [`MAX_SINK_PER_STEP`] toward it; so the result does not depend on the order of the stamps.
    pub fn apply_stamps(&mut self, stamps: &[Stamp]) {
        self.apply_ground(stamps, &mut SurfaceLoads::default());
    }

    /// Writes the grid's heights from its depths (see [`surface_load::canonical`]).
    pub(crate) fn canonical(&mut self, adopt: bool) {
        let Some(mut grid) = self.grid.take() else { return };
        let view = FlatView { t: self, x0: grid.x0, z0: grid.z0 };
        let DeformGrid { heights, removed, compaction, pending, .. } = &mut grid;
        surface_load::canonical(&view, surface_load::Cols { heights, removed, compaction, pending }, adopt);
        self.grid = Some(grid);
    }

    /// The step's ground pass (plan 030, phase 30.1): the stamps, then the surface loads' compaction
    /// targets (see [`crate::surface_load`]) into the same per-vertex `min`, then one sink limited
    /// move, then erosion (phase 30.2) into `loads.rows`. `loads.changed` grows to hold every vertex
    /// that moved; the list is left for the caller. Returns the mass eroded, kg.
    pub fn apply_ground(&mut self, stamps: &[Stamp], loads: &mut SurfaceLoads) -> Real {
        let Some(mut grid) = self.grid.take() else { return 0.0 };
        let mut touched: Vec<u32> = Vec::new();
        for st in stamps {
            let (lo_i, hi_i) = vertex_range(st.x - grid.x0, st.radius);
            let (lo_j, hi_j) = vertex_range(st.z - grid.z0, st.radius);
            let mut hit = false;
            for j in lo_j..=hi_j {
                for i in lo_i..=hi_i {
                    let vx = grid.x0 + i as Real * GRID_CELL;
                    let vz = grid.z0 + j as Real * GRID_CELL;
                    let (dx, dz) = (vx - st.x, vz - st.z);
                    if dx * dx + dz * dz <= st.radius * st.radius {
                        hit = true;
                        self.stamp_vertex(&mut grid, &mut touched, i, j, st);
                    }
                }
            }
            if !hit {
                // A footprint between vertices still dents the nearest one.
                let ni = ((st.x - grid.x0) / GRID_CELL + 0.5).floor();
                let nj = ((st.z - grid.z0) / GRID_CELL + 0.5).floor();
                let last = (GRID_N - 1) as Real;
                if ni >= 0.0 && ni <= last && nj >= 0.0 && nj <= last {
                    self.stamp_vertex(&mut grid, &mut touched, ni as usize, nj as usize, st);
                }
            }
        }
        if !loads.list.is_empty() {
            self.load_targets(&mut grid, &mut touched, loads);
        }
        let view = FlatView { t: self, x0: grid.x0, z0: grid.z0 };
        let DeformGrid { heights, removed, compaction, pending, .. } = &mut grid;
        let mass = surface_load::settle(&view, surface_load::Cols { heights, removed, compaction, pending }, &touched, loads, GRID_N, NO_STAMP);
        self.grid = Some(grid);
        mass
    }

    /// A surface load's footprint frame on the grid lattice: the centre in grid steps from the
    /// corner, the two steps on the dented surface's plane at the centre and its normal (the plane
    /// [`Terrain::surface_at`] gives there).
    fn load_frame(&self, grid: &DeformGrid, c: Vec3) -> surface_load::Frame {
        let (_, sx, sz, _) = if grid.contains(c.x, c.z) { grid.locate(c.x, c.z) } else { self.locate(c.x, c.z) };
        let len = (1.0 + sx * sx + sz * sz).sqrt();
        surface_load::Frame {
            gi: (c.x - grid.x0) / GRID_CELL,
            gj: (c.z - grid.z0) / GRID_CELL,
            eu: Vec3::new(GRID_CELL, sx * GRID_CELL, 0.0),
            ev: Vec3::new(0.0, sz * GRID_CELL, GRID_CELL),
            normal: Vec3::new(-sx / len, 1.0 / len, -sz / len),
        }
    }

    /// How many grid vertices a surface load reaches now (the command's result); 0 with no grid.
    pub fn load_reach(&self, centre: Vec3, radius_mm: u32) -> u32 {
        match &self.grid {
            Some(g) => surface_load::reach(&self.load_frame(g, centre), radius_mm, GRID_N),
            None => 0,
        }
    }

    /// The crater a blast of `yield_kg` kg of TNT centred at `c` leaves in the grid (plan 022,
    /// phase 22.3b; see [`crate::crater`]), sized by the material and height of the ground under
    /// its centre; `None` with no grid, on a hard cell, above the cut-off or on ground that does
    /// not crater.
    pub(crate) fn crater_plan(&self, c: Vec3, yield_kg: Real, craters: &crate::crater::Craters) -> Option<crate::crater::Plan> {
        let grid = self.grid.as_ref()?;
        let m = self.material_at(c.x, c.z);
        if self.table().hard(m) {
            return None;
        }
        let (radius, depth) = crate::crater::size(craters, m, yield_kg, c.y - self.height_at(c.x, c.z))?;
        Some(crate::crater::Plan { fr: self.load_frame(grid, c), radius, depth })
    }

    /// Cuts crater `p` into the grid ([`crate::crater::cut`]); returns the mass cut, kg.
    pub(crate) fn crater_cut(&mut self, p: &crate::crater::Plan, loads: &mut SurfaceLoads) -> Real {
        let Some(mut grid) = self.grid.take() else { return 0.0 };
        let view = FlatView { t: self, x0: grid.x0, z0: grid.z0 };
        let DeformGrid { heights, removed, compaction, pending, .. } = &mut grid;
        let mass = crate::crater::cut(&view, surface_load::Cols { heights, removed, compaction, pending }, p, loads, GRID_N);
        self.grid = Some(grid);
        mass
    }

    /// The index of the cell under `(x, z)`, as [`Terrain::locate`] gives it, without the height.
    fn cell_index(&self, x: Real, z: Real) -> usize {
        let ax = axis(x, self.x0, self.cell, self.nx);
        let az = axis(z, self.z0, self.cell, self.nz);
        ax.cell + az.cell * (self.nx as usize - 1)
    }

    /// Whether a cell around grid vertex `(vx, vz)` is hard (it holds).
    fn vertex_held(&self, vx: Real, vz: Real) -> bool {
        let table = self.table();
        let h = 0.5 * GRID_CELL;
        [(-h, -h), (h, -h), (-h, h), (h, h)].iter().any(|&(dx, dz)| table.hard(self.cell_material[self.cell_index(vx + dx, vz + dz)]))
    }

    /// The material a grid vertex compacts as, or `None` when a cell around it is hard (it holds).
    fn vertex_material(&self, vx: Real, vz: Real) -> Option<u8> {
        if self.vertex_held(vx, vz) {
            return None;
        }
        Some(self.cell_material[self.cell_index(vx, vz)])
    }

    /// [`Terrain::vertex_material`] and [`Terrain::base_height_at`] from one lookup (phase 30.6).
    fn vertex_ground(&self, vx: Real, vz: Real) -> Option<(u8, Real)> {
        if self.vertex_held(vx, vz) {
            return None;
        }
        let (h, _, _, cell) = self.locate(vx, vz);
        Some((self.cell_material[cell], h))
    }

    fn table(&self) -> surface_load::Table<'_> {
        surface_load::Table { stiffness: &self.surf_stiffness, bearing: &self.surf_bearing, max_depth: &self.surf_max_depth }
    }

    /// Every load's shares summed per vertex, then each loaded vertex's compaction target into the
    /// step's `min`. Each loaded vertex's material and base go into `loads.mat` and `loads.base`
    /// for erosion to read.
    fn load_targets(&self, grid: &mut DeformGrid, touched: &mut Vec<u32>, loads: &mut SurfaceLoads) {
        surface_load::ready(loads, GRID_N);
        for l in 0..loads.list.len() {
            let load = loads.list[l];
            let fr = self.load_frame(grid, load.centre);
            surface_load::accumulate(loads, &load, &fr, GRID_N);
        }
        let table = self.table();
        for t in 0..loads.touched.len() {
            let v = loads.touched[t] as usize;
            let (vx, vz) = (grid.x0 + (v % GRID_N) as Real * GRID_CELL, grid.z0 + (v / GRID_N) as Real * GRID_CELL);
            let Some((m, base)) = self.vertex_ground(vx, vz) else { continue };
            loads.mat[v] = m;
            loads.base[v] = base;
            let x = base - grid.removed[v];
            let (p, pr) = loads.p_pr(v);
            let Some(want) = surface_load::target(&table, m, p, pr, x, grid.heights[v]) else { continue };
            if grid.pending[v] == NO_STAMP {
                touched.push(v as u32);
            }
            if want < grid.pending[v] {
                grid.pending[v] = want;
            }
        }
    }

    fn stamp_vertex(&self, grid: &mut DeformGrid, touched: &mut Vec<u32>, i: usize, j: usize, st: &Stamp) {
        let v = i + j * GRID_N;
        let vx = grid.x0 + i as Real * GRID_CELL;
        let vz = grid.z0 + j as Real * GRID_CELL;
        let floor = self.base_height_at(vx, vz) - grid.removed[v] - st.max_depth;
        let t = if st.target > floor { st.target } else { floor };
        if grid.pending[v] == NO_STAMP {
            touched.push(v as u32);
        }
        if t < grid.pending[v] {
            grid.pending[v] = t;
        }
    }
}

/// The deform grid as the ground pass sees it ([`surface_load::Ground`]).
struct FlatView<'a> {
    t: &'a Terrain,
    x0: Real,
    z0: Real,
}

impl FlatView<'_> {
    fn at(&self, v: usize) -> (Real, Real) {
        (self.x0 + (v % GRID_N) as Real * GRID_CELL, self.z0 + (v / GRID_N) as Real * GRID_CELL)
    }
}

impl surface_load::Ground for FlatView<'_> {
    fn base(&self, v: usize) -> Real {
        let (x, z) = self.at(v);
        self.t.base_height_at(x, z)
    }

    fn material(&self, v: usize) -> Option<u8> {
        let (x, z) = self.at(v);
        self.t.vertex_material(x, z)
    }

    fn area(&self, _v: usize) -> Real {
        GRID_CELL * GRID_CELL
    }

    fn point(&self, v: usize, h: Real) -> Vec3 {
        let (x, z) = self.at(v);
        Vec3::new(x, h, z)
    }
}

/// Vertex indices (clipped to the grid) whose spacing-aligned position lies within `radius` of
/// `offset`, a position measured from the grid's corner.
fn vertex_range(offset: Real, radius: Real) -> (usize, usize) {
    let lo = ((offset - radius) / GRID_CELL).ceil();
    let hi = ((offset + radius) / GRID_CELL).floor();
    let last = (GRID_N - 1) as Real;
    let lo = if lo < 0.0 { 0.0 } else { lo };
    let hi = if hi > last { last } else { hi };
    if lo > hi {
        // Empty (past the grid on this side): an empty range, which `lo..=hi` of (1, 0) is.
        (1, 0)
    } else {
        (lo as usize, hi as usize)
    }
}
