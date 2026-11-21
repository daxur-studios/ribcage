//! Collision surface flags and coarse shapes (plan 008, phase 8.3). Which nodes and beams are on the
//! outside of a part (`CMD_SET_COLLIDE`), and one coarse capsule per part (`CMD_ADD_COARSE_SHAPE`)
//! that holds every surface sphere of the part. Stored and hashed only; nothing searches for
//! contacts from them yet (phase 8.4). In the state hash only once a command has run, so a world
//! that never sent either hashes as before.

use crate::real::Real;
use crate::world::World;

/// Slots one `CMD_SET_COLLIDE` number carries: 24 bits, exact in any float.
pub const COLLIDE_BITS_PER_NUMBER: u32 = 24;
/// Slots one `CMD_SET_COLLIDE` record carries (six numbers).
pub const COLLIDE_SLOTS_PER_RECORD: u32 = 6 * COLLIDE_BITS_PER_NUMBER;

#[derive(Default)]
pub struct Collide {
    /// Set by the first `CMD_SET_COLLIDE` or `CMD_ADD_COARSE_SHAPE`.
    pub ever: bool,
    /// One bit per node slot and per beam slot, 64 to a word. A slot past the end is unflagged.
    pub node: Vec<u64>,
    pub beam: Vec<u64>,
    /// Per coarse shape: the two nodes carrying the capsule axis, its radius and the part id.
    pub shape_a: Vec<u32>,
    pub shape_b: Vec<u32>,
    pub shape_radius: Vec<Real>,
    pub shape_vessel: Vec<u32>,
}

fn get(words: &[u64], i: u32) -> bool {
    words.get((i / 64) as usize).map_or(false, |w| w >> (i % 64) & 1 != 0)
}

fn put(words: &mut Vec<u64>, i: u32, on: bool) {
    let w = (i / 64) as usize;
    if w >= words.len() {
        if !on {
            return;
        }
        words.resize(w + 1, 0);
    }
    if on {
        words[w] |= 1 << (i % 64);
    } else {
        words[w] &= !(1 << (i % 64));
    }
}

impl Collide {
    pub fn node_flag(&self, i: u32) -> bool {
        get(&self.node, i)
    }

    pub fn beam_flag(&self, i: u32) -> bool {
        get(&self.beam, i)
    }

    /// A deleted slot is unflagged, so a reused slot starts clean.
    pub fn clear_node(&mut self, i: u32) {
        put(&mut self.node, i, false);
    }

    pub fn clear_beam(&mut self, i: u32) {
        put(&mut self.beam, i, false);
    }

    pub fn shape_count(&self) -> u32 {
        self.shape_a.len() as u32
    }

    /// Words of the bit arrays, trailing zero words dropped, for the hash (so a flag set then
    /// cleared hashes like one never set).
    pub fn words(v: &[u64]) -> &[u64] {
        let mut n = v.len();
        while n > 0 && v[n - 1] == 0 {
            n -= 1;
        }
        &v[..n]
    }
}

impl World {
    /// Sets the flags of slots `start..` from `masks` (24 bits each, bit `k` of number `n` is slot
    /// `start + 24 n + k`), overwriting both set and clear. `false`, and nothing changed, for a
    /// slot to set that is past the end or dead.
    pub fn set_collide(&mut self, beams: bool, start: u32, masks: &[u32]) -> bool {
        let count = if beams { self.beam_count() } else { self.node_count() };
        for (n, &m) in masks.iter().enumerate() {
            for k in 0..COLLIDE_BITS_PER_NUMBER {
                if m >> k & 1 == 0 {
                    continue;
                }
                let i = start + n as u32 * COLLIDE_BITS_PER_NUMBER + k;
                let live = i < count && if beams { self.beam_alive(i) } else { self.node_alive(i) };
                if !live {
                    return false;
                }
            }
        }
        for (n, &m) in masks.iter().enumerate() {
            for k in 0..COLLIDE_BITS_PER_NUMBER {
                let i = start + n as u32 * COLLIDE_BITS_PER_NUMBER + k;
                let on = m >> k & 1 != 0;
                if beams {
                    put(&mut self.collide.beam, i, on);
                } else {
                    put(&mut self.collide.node, i, on);
                }
            }
        }
        self.collide.ever = true;
        true
    }

    /// Adds a coarse capsule between two live, distinct nodes. `None` for anything else, or a radius
    /// that is not finite and above zero.
    pub fn add_coarse_shape(&mut self, a: u32, b: u32, radius: Real, part: u32) -> Option<u32> {
        if a == b || a >= self.node_count() || b >= self.node_count() || !self.node_alive(a) || !self.node_alive(b) {
            return None;
        }
        if !(radius.is_finite() && radius > 0.0) {
            return None;
        }
        let c = &mut self.collide;
        c.shape_a.push(a);
        c.shape_b.push(b);
        c.shape_radius.push(radius);
        c.shape_vessel.push(part);
        c.ever = true;
        Some(c.shape_a.len() as u32 - 1)
    }
}
