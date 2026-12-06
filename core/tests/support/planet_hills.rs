//! The planet heights of `planetHills` in `src/terrain.ts` (plan 020, phase 20.4), repeated here
//! operation for operation so the Rust tests stand on the same ground the host builds: 24 smooth
//! hills from a seed, masked flat within 25 m of the six face centres (the six test places) and
//! full from 60 m. Declared by tests that also declare `mod parts`.
#![allow(dead_code)]

use beam_core::command::*;
use beam_core::planet_ground::face_w;
use beam_core::real::Real;

use crate::parts::cmd;

pub const FLAT_RADIUS: Real = 25.0;
pub const HILLS_FROM: Real = 60.0;
pub const SEED: u64 = 20204;

fn smoothstep(t: Real) -> Real {
    if t <= 0.0 {
        return 0.0;
    }
    if t >= 1.0 {
        return 1.0;
    }
    t * t * (3.0 - 2.0 * t)
}

/// The `6 n²` radial heights, face by face, `i + j n` within a face.
pub fn hills(n: usize, radius: Real, seed: u64) -> Vec<Real> {
    let mut s = seed;
    let mut next = || {
        s = (s * 1664525 + 1013904223) % 4294967296;
        s as Real / 4294967296.0
    };
    let amp = if 0.012 * radius < 40.0 { 0.012 * radius } else { 40.0 };
    let mut list: Vec<[Real; 5]> = Vec::new();
    while list.len() < 24 {
        let x = 2.0 * next() - 1.0;
        let y = 2.0 * next() - 1.0;
        let z = 2.0 * next() - 1.0;
        let l = (x * x + y * y + z * z).sqrt();
        let rho = radius * (0.15 + 0.2 * next());
        let h = amp * (2.0 * next() - 1.0);
        if l > 0.1 && l <= 1.0 {
            list.push([x / l, y / l, z / l, rho, h]);
        }
    }
    let centres: [[Real; 3]; 6] = [[1.0, 0.0, 0.0], [-1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, 1.0], [0.0, 0.0, -1.0]];
    let step = 2.0 / (n - 1) as Real;
    let mut out = vec![0.0; 6 * n * n];
    for f in 0..6 {
        for j in 0..n {
            for i in 0..n {
                let w = face_w(f, -1.0 + i as Real * step, -1.0 + j as Real * step);
                let l = (w.x * w.x + w.y * w.y + w.z * w.z).sqrt();
                let d = [w.x / l, w.y / l, w.z / l];
                let mut h = 0.0;
                for &[cx, cy, cz, rho, hh] in &list {
                    let dx = radius * (d[0] - cx);
                    let dy = radius * (d[1] - cy);
                    let dz = radius * (d[2] - cz);
                    let q = (dx * dx + dy * dy + dz * dz) / (rho * rho);
                    if q < 1.0 {
                        h += hh * (1.0 - q) * (1.0 - q);
                    }
                }
                let mut near = Real::INFINITY;
                for c in &centres {
                    let dx = radius * (d[0] - c[0]);
                    let dy = radius * (d[1] - c[1]);
                    let dz = radius * (d[2] - c[2]);
                    let dist = (dx * dx + dy * dy + dz * dz).sqrt();
                    if dist < near {
                        near = dist;
                    }
                }
                out[f * n * n + i + j * n] = h * smoothstep((near - FLAT_RADIUS) / (HILLS_FROM - FLAT_RADIUS));
            }
        }
    }
    out
}

/// The commands that set a planet of radius `r` centred at `(0, −r, 0)` with ground `heights` on
/// an `n` grid, friction `mu`: as `compilePlanetGround` sends them, six heights a record.
pub fn planet_with(r: Real, g0: Real, n: u32, heights: &[Real], mu: Real) -> Vec<Command> {
    let mut out = vec![cmd(CMD_SET_PLANET, 0, 0, &[0.0, -r, 0.0, r, g0, 0.0]), cmd(CMD_SET_PLANET_GROUND, 0, n, &[mu])];
    for (k, chunk) in heights.chunks(6).enumerate() {
        out.push(cmd(CMD_PLANET_HEIGHTS, (k * 6) as u32, chunk.len() as u32, chunk));
    }
    out
}
