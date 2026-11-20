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

use crate::real::{Real, Vec3};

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
}

/// What a contact keeps for its step: its plane and the material under it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Surface {
    pub plane: Plane,
    pub material: u8,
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

impl Terrain {
    /// A flat terrain at height zero. The caller has checked the sizes (`2..=MAX_GRID` each).
    pub fn flat(nx: u32, nz: u32, x0: Real, z0: Real, cell: Real, friction: Real) -> Terrain {
        Terrain {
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

    fn h(&self, i: usize, j: usize) -> Real {
        self.heights[i + j * self.nx as usize]
    }

    /// Height and the two slopes (`dh/dx`, `dh/dz`) of the triangle under `(x, z)`, with the
    /// slope zero along an axis the point is past, and the cell's index.
    fn locate(&self, x: Real, z: Real) -> (Real, Real, Real, usize) {
        let ax = axis(x, self.x0, self.cell, self.nx);
        let az = axis(z, self.z0, self.cell, self.nz);
        let (i, j) = (ax.cell, az.cell);
        let cell = i + j * (self.nx as usize - 1);
        let (h00, h10, h01, h11) = (self.h(i, j), self.h(i + 1, j), self.h(i, j + 1), self.h(i + 1, j + 1));
        // The two edge differences of the triangle, along x and along z.
        let (dx, dz) = if ax.frac >= az.frac { (h10 - h00, h11 - h10) } else { (h11 - h01, h01 - h00) };
        let h = h00 + ax.frac * dx + az.frac * dz;
        let sx = if ax.outside { 0.0 } else { dx / self.cell };
        let sz = if az.outside { 0.0 } else { dz / self.cell };
        (h, sx, sz, cell)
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
    /// one [`Terrain::plane_at`] always had.
    pub fn surface_at(&self, x: Real, z: Real) -> Surface {
        let (h, sx, sz, cell) = self.locate(x, z);
        let len = (1.0 + sx * sx + sz * sz).sqrt();
        let normal = Vec3::new(-sx / len, 1.0 / len, -sz / len);
        Surface {
            plane: Plane { normal, offset: normal.dot(Vec3::new(x, h, z)) },
            material: self.cell_material[cell],
        }
    }
}
