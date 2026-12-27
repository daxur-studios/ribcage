//! Water inside a hull that lies level, runs and spills (plan 041, phase 41.16).
//!
//! Off by default: then a flooded compartment only loses that share of its lift ([`crate::hull`]).
//! It is on for the whole world once [`Hull::crack`] is set or a [`Passage`] exists. Then:
//!
//! - The water in a compartment has one level, square to gravity. The level is found from the
//!   share it holds and the compartment's shape now, so water gathers at whichever end is low. It
//!   presses on the walls from inside as the sea does from outside, so its weight lands where it
//!   lies, and a room filled to sea level feels no net force.
//! - A torn triangle leaks along its broken edges, as cracks [`Hull::crack`] wide, not over its whole
//!   area. A torn wall that two compartments share lets water through between them, not to the sea.
//! - A passage is an opening that was always there: a door, a hatch, the top of a bulkhead.
//! - Every opening runs from the higher water to the lower at `C_d · A · sqrt(2 g Δh)`, either way, so
//!   a room drains when it is lifted out.
//!
//! The water's weight is felt but not its inertia, and the air above it always finds a way out. A
//! compartment pulled apart (not closed, half its surface or more torn, or stretched past [`BURST`]
//! times its rest volume) is open sea.

use crate::hull::{pieces, Hull, CLOSED_TOLERANCE, DISCHARGE, NO_COMPARTMENT};
use crate::planet::{altitude, down_gravity, up_at};
use crate::real::{Real, Vec3};
use crate::world::World;

/// A compartment stretched past this many times its rest volume has been pulled apart.
pub const BURST: Real = 1.5;
/// Most of a level difference one step may even out through all of a room's openings together.
const EVEN: Real = 0.5;

/// An opening of `area` m² between compartment `from` and `to` ([`NO_COMPARTMENT`]: the sea or
/// open air), `along` of the way from node `a` to node `b`.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Passage {
    pub from: u32,
    pub to: u32,
    pub a: u32,
    pub b: u32,
    pub gen_a: u32,
    pub gen_b: u32,
    pub along: Real,
    pub area: Real,
}

/// A triangle's corners and how high each is.
type Corners = ([Vec3; 3], [Real; 3]);

/// One compartment's shape now.
#[derive(Default)]
pub(crate) struct Room {
    tris: Vec<Corners>,
    up: Vec3,
    low: Real,
    high: Real,
    /// What it encloses now, m³. Zero: pulled apart.
    volume: Real,
}

impl Room {
    fn new(tris: Vec<Corners>, up: Vec3, rest: Real, whole: bool) -> Room {
        let mut r = Room { tris, up, low: Real::INFINITY, high: Real::NEG_INFINITY, volume: 0.0 };
        let (mut sum, mut total) = (Vec3::ZERO, 0.0);
        for (p, h) in &r.tris {
            let s = (p[1] - p[0]).cross(p[2] - p[0]) * 0.5;
            sum = sum + s;
            total += s.length();
            for &h in h {
                r.low = r.low.min(h);
                r.high = r.high.max(h);
            }
        }
        if whole && total > 0.0 && sum.length() <= CLOSED_TOLERANCE * total {
            let v = r.below(r.high);
            if v > 0.0 && v <= BURST * rest {
                r.volume = v;
            }
        }
        r
    }

    /// The volume under height `level`: the buoyancy sum with unit density and gravity is just that.
    fn below(&self, level: Real) -> Real {
        let mut v = 0.0;
        for (p, h) in &self.tris {
            let (out, n) = pieces(*p, h.map(|h| level - h), 1.0, 1.0);
            for piece in &out[..n] {
                v += piece.force.dot(self.up);
            }
        }
        v
    }

    /// The level at which `share` of the room is under water: false position with the stale end
    /// halved (Illinois), which needs no slope and cannot leave the room.
    fn level(&self, share: Real) -> Real {
        if share <= 0.0 {
            return self.low;
        }
        if share >= 1.0 {
            return self.high;
        }
        let want = share * self.volume;
        let (mut a, mut b, mut fa, mut fb) = (self.low, self.high, -want, self.volume - want);
        let mut side = 0;
        let mut x = a;
        for _ in 0..40 {
            x = (a * fb - b * fa) / (fb - fa);
            let f = self.below(x) - want;
            if f.abs() <= 1e-10 * self.volume {
                break;
            }
            if f > 0.0 {
                (b, fb) = (x, f);
                if side == 1 {
                    fa *= 0.5;
                }
                side = 1;
            } else {
                (a, fa) = (x, f);
                if side == -1 {
                    fb *= 0.5;
                }
                side = -1;
            }
        }
        x
    }

    /// Its surface area if it were a box, m².
    fn spread(&self) -> Real {
        self.volume / (self.high - self.low).max(1e-9)
    }

    /// Whether it still holds water of its own.
    pub(crate) fn is_whole(&self) -> bool {
        self.volume > 0.0
    }

    /// How deep the corners of its `i`th live triangle are under `level`.
    pub(crate) fn depth(&self, i: usize, level: Real) -> [Real; 3] {
        self.tris[i].1.map(|h| level - h)
    }
}

/// One opening this step: the two rooms, its height, its area and the sea's level there.
struct Hole {
    from: u32,
    to: u32,
    at: Real,
    area: Real,
    sea: Real,
}

impl Hull {
    /// Whether water inside lies level and runs.
    pub fn pools(&self) -> bool {
        self.crack > 0.0 || !self.passages.is_empty()
    }
}

impl World {
    /// Sets how wide a broken edge gapes, m (finite, not negative). Zero: a torn triangle is open
    /// over its whole area.
    pub fn set_crack(&mut self, width: Real) -> bool {
        let ok = width.is_finite() && width >= 0.0;
        if ok {
            self.hull.crack = width;
        }
        ok
    }

    /// Adds an opening; its index. `None`, and nothing changed, for a bad room, node or size.
    pub fn add_passage(&mut self, from: u32, to: u32, a: u32, b: u32, along: Real, area: Real) -> Option<u32> {
        let node = |n: u32| n < self.node_count() && self.node_alive(n);
        let rooms = self.compartment_count();
        if from >= rooms || (to >= rooms && to != NO_COMPARTMENT) || from == to || !node(a) || !node(b)
            || !(0.0..=1.0).contains(&along) || !(area.is_finite() && area > 0.0)
        {
            return None;
        }
        let (gen_a, gen_b) = (self.node_gen[a as usize], self.node_gen[b as usize]);
        self.hull.passages.push(Passage { from, to, a, b, gen_a, gen_b, along, area });
        Some(self.hull.passages.len() as u32 - 1)
    }

    /// How high a point is, against gravity.
    fn height_of(&self, p: Vec3) -> Real {
        self.cylinder_sea.map_or_else(|| altitude(&self.planet, p), |s| -s.sample(p).0)
    }

    /// The compartments `wanted`, as their corners stand `lead` seconds from now.
    fn rooms(&self, lead: Real, wanted: impl Fn(usize) -> bool) -> Vec<Room> {
        let h = &self.hull;
        let comps = h.volume.len();
        let mut tris: Vec<Vec<Corners>> = (0..comps).map(|_| Vec::new()).collect();
        let mut whole = vec![true; comps];
        // Torn surface less sound surface.
        let mut torn = vec![0.0 as Real; comps];
        let at = |n: u32| {
            let n = n as usize;
            if lead == 0.0 { self.pos[n] } else { self.pos[n] + self.vel[n] * lead }
        };
        for t in 0..h.a.len() {
            let c = h.compartment[t] as usize;
            if c >= comps || !wanted(c) {
                continue;
            }
            if !self.hull_tri_live(t) {
                whole[c] = false;
                continue;
            }
            let p = [at(h.a[t]), at(h.b[t]), at(h.c[t])];
            let area = (p[1] - p[0]).cross(p[2] - p[0]).length();
            torn[c] += if self.hull_tri_breached(t) { area } else { -area };
            tris[c].push((p, p.map(|p| self.height_of(p))));
        }
        let shape = |(c, tris): (usize, Vec<Corners>)| {
            let Some(p) = tris.first().map(|t| t.0[0]) else { return Room::default() };
            let up = self.cylinder_sea.map_or_else(|| up_at(&self.planet, p), |s| s.sample(p).1);
            Room::new(tris, up, h.volume[c], whole[c] && torn[c] < 0.0)
        };
        tris.into_iter().enumerate().map(shape).collect()
    }

    /// Where water can pass this step.
    fn holes(&self, step: u64) -> Vec<Hole> {
        let hl = &self.hull;
        let sea = |p: Vec3, at: Real| match self.curved_depth(p) {
            Some(d) => at + d,
            None => self.water.sample(p.x, p.z, 0.0, step).height,
        };
        let mut holes: Vec<Hole> = Vec::new();
        let mut hole = |from: u32, to: u32, p: Vec3, area: Real| {
            let at = self.height_of(p);
            holes.push(Hole { from, to, at, area, sea: if to == NO_COMPARTMENT { sea(p, at) } else { 0.0 } });
        };
        for w in &hl.passages {
            let live = |n: u32, g: u32| n < self.node_count() && self.node_alive(n) && self.node_gen[n as usize] == g;
            if live(w.a, w.gen_a) && live(w.b, w.gen_b) {
                let (a, b) = (self.pos[w.a as usize], self.pos[w.b as usize]);
                hole(w.from, w.to, a + (b - a) * w.along, w.area);
            }
        }
        let is_torn = |&t: &usize| {
            let c = hl.compartment[t];
            c != NO_COMPARTMENT && hl.opened[c as usize] != 0 && self.hull_tri_live(t) && self.hull_tri_breached(t)
        };
        let torn: Vec<usize> = (0..hl.a.len()).filter(is_torn).collect();
        if torn.is_empty() {
            return holes;
        }
        // The other side of a wall two compartments share is a triangle on the same three nodes.
        let key = |t: usize| {
            let mut k = [hl.a[t], hl.b[t], hl.c[t]];
            k.sort_unstable();
            k
        };
        let mut walls: Vec<([u32; 3], u32)> =
            (0..hl.a.len()).filter(|&t| hl.compartment[t] != NO_COMPARTMENT).map(|t| (key(t), hl.compartment[t])).collect();
        walls.sort_unstable();
        for t in torn {
            let (c, k) = (hl.compartment[t], key(t));
            let first = walls.partition_point(|w| w.0 < k);
            let other = walls[first..].iter().take_while(|w| w.0 == k).map(|w| w.1).find(|&o| o != c).unwrap_or(NO_COMPARTMENT);
            if other < c {
                continue; // Counted from the lower-numbered side.
            }
            let p = [hl.a[t], hl.b[t], hl.c[t]].map(|n| self.pos[n as usize]);
            if hl.crack > 0.0 {
                for e in (0..3).filter(|&e| self.hull_edge_breached(t, e)) {
                    let (a, b) = (p[e], p[(e + 1) % 3]);
                    // An edge has a triangle on each side: half the crack each, read at two points.
                    let area = (b - a).length() * hl.crack / 4.0;
                    hole(c, other, a + (b - a) * 0.25, area);
                    hole(c, other, a + (b - a) * 0.75, area);
                }
            } else {
                hole(c, other, (p[0] + p[1] + p[2]) / 3.0, (p[1] - p[0]).cross(p[2] - p[0]).length() * 0.5);
            }
        }
        holes
    }

    /// The flood update once water pools: every opening moves water from the higher side to the lower.
    pub(crate) fn pool_pass(&mut self, step: u64) {
        let holes = self.holes(step);
        if holes.is_empty() {
            return;
        }
        let comps = self.hull.volume.len();
        let size = &self.hull.volume;
        let mut count = vec![0u32; comps];
        for h in &holes {
            count[h.from as usize] += 1;
            if h.to != NO_COMPARTMENT {
                count[h.to as usize] += 1;
            }
        }
        let rooms = self.rooms(0.0, |c| count[c] > 0);
        let mut held = self.hull.flooded.clone();
        let mut level = vec![0.0; comps];
        for c in 0..comps {
            if rooms[c].is_whole() {
                level[c] = rooms[c].level(held[c]);
            } else if count[c] > 0 {
                held[c] = 1.0;
            }
        }
        for h in &holes {
            let (a, outside) = (h.from as usize, h.to == NO_COMPARTMENT);
            let b = if outside { a } else { h.to as usize };
            // A room pulled apart is sea already.
            if !rooms[a].is_whole() || !rooms[b].is_whole() {
                continue;
            }
            let (ha, hb) = (level[a].max(h.at), (if outside { h.sea } else { level[b] }).max(h.at));
            let fall = (ha - hb).abs();
            if !(fall > 0.0) {
                continue;
            }
            let g = self.cylinder_sea.map_or_else(|| down_gravity(&self.planet, rooms[a].tris[0].0[0]), |s| s.gravity);
            let share = rooms[a].spread().min(rooms[b].spread()) / count[a].max(count[b]) as Real;
            let q = (DISCHARGE * h.area * (2.0 * g * fall).sqrt() * crate::STEP_SECONDS).min(EVEN * fall * share);
            let (from, to) = if ha > hb { (Some(a), (!outside).then_some(b)) } else { ((!outside).then_some(b), Some(a)) };
            // Only what is there can leave, and only what fits can enter.
            let there = from.map_or(q, |c| q.min(held[c] * size[c]));
            let q = to.map_or(there, |c| there.min((1.0 - held[c]) * size[c]));
            if let Some(c) = from {
                held[c] = (held[c] - q / size[c]).max(0.0);
            }
            if let Some(c) = to {
                held[c] = (held[c] + q / size[c]).min(1.0);
            }
        }
        self.hull.flooded = held;
    }

    /// For buoyancy: each compartment that holds water, with its level; `None` for a dry one.
    pub(crate) fn pooled(&self, lead: Real) -> Vec<Option<(Room, Real)>> {
        let held = &self.hull.flooded;
        let wet = |(c, r): (usize, Room)| {
            let level = if r.is_whole() { r.level(held[c]) } else { 0.0 };
            (held[c] > 0.0).then_some((r, level))
        };
        self.rooms(lead, |c| held[c] > 0.0).into_iter().enumerate().map(wet).collect()
    }
}
