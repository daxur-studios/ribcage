//! Broad phase for local air changes. Only fully parked loads have a
//! constant weighted point. Check mixed loads at their live pose each time.
use crate::{real::{Real, Vec3}, world::World};

#[derive(Clone, Copy, Debug)]
pub(crate) struct Bounds(Vec3, Vec3);

impl Bounds {
    pub(crate) fn touches(self, p: Vec3, radius2: Real) -> bool {
        let q = Vec3::new(
            p.x.clamp(self.0.x, self.1.x),
            p.y.clamp(self.0.y, self.1.y),
            p.z.clamp(self.0.z, self.1.z),
        );
        (p - q).length_squared() <= radius2
    }
}

// Preorder. A missed box skips its entire subtree. Only leaves own ids.
#[derive(Clone, Debug)]
struct Block {
    bounds: Bounds,
    end: usize,
    ids: std::ops::Range<usize>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Index {
    blocks: Vec<Block>,
    ids: Vec<usize>,
    mixed: Vec<usize>,
    pub(crate) multi: bool,
}

impl Index {
    fn build(w: &World) -> Self {
        let mut index = Self::default();
        let mut points = Vec::new();
        let el = &w.aero_el;
        for e in 0..el.kind.len() {
            let s = el.node_start[e] as usize;
            let nodes = &el.node[s..s + el.node_count[e] as usize];
            if !nodes.iter().any(|&n| w.node_parked(n)) { continue; }
            if nodes.iter().all(|&n| w.node_parked(n)) {
                if let Some(st) = w.element_state(e).filter(|st| st.pos.is_finite()) {
                    points.push((e, st.pos));
                    index.multi |= nodes.len() > 1;
                    continue;
                }
            }
            // Even an inert frame could become valid before the next rest.
            index.mixed.push(e);
        }
        if !points.is_empty() { index.split(&mut points); }
        index
    }

    fn split(&mut self, points: &mut [(usize, Vec3)]) {
        let (mut lo, mut hi) = (points[0].1, points[0].1);
        for &(_, p) in points.iter() {
            lo = Vec3::new(lo.x.min(p.x), lo.y.min(p.y), lo.z.min(p.z));
            hi = Vec3::new(hi.x.max(p.x), hi.y.max(p.y), hi.z.max(p.z));
        }
        let i = self.blocks.len();
        self.blocks.push(Block { bounds: Bounds(lo, hi), end: 0, ids: 0..0 });
        if points.len() <= 16 {
            let start = self.ids.len();
            self.ids.extend(points.iter().map(|&(e, _)| e));
            self.blocks[i].ids = start..self.ids.len();
        } else {
            let d = hi - lo;
            let axis = |p: Vec3| {
                if d.x >= d.y && d.x >= d.z { p.x } else if d.y >= d.z { p.y } else { p.z }
            };
            let mid = points.len() / 2;
            points.select_nth_unstable_by(mid, |a, b| {
                axis(a.1).total_cmp(&axis(b.1)).then(a.0.cmp(&b.0))
            });
            let (a, b) = points.split_at_mut(mid);
            self.split(a);
            self.split(b);
        }
        self.blocks[i].end = self.blocks.len();
    }

    fn query(&self, touches: impl Fn(Bounds) -> bool) -> Vec<usize> {
        let mut found = self.mixed.clone();
        let mut i = 0;
        while i < self.blocks.len() {
            let b = &self.blocks[i];
            if touches(b.bounds) {
                found.extend_from_slice(&self.ids[b.ids.clone()]);
                i += 1;
            } else {
                i = b.end;
            }
        }
        // Command order, including pending wakes in a mid-step save.
        found.sort_unstable();
        found
    }
}

impl World {
    /// May a moving regional sample skip this volume while the world is
    /// parked? Use the same weighted points as the actual wake pass.
    pub(crate) fn parked_air_clear(&mut self, centre: Vec3, radius: Real) -> bool {
        let r2 = radius * radius;
        if !centre.is_finite() || radius <= 0. || !r2.is_finite() || r2 == 0. { return false; }
        let mut candidates = self.air_candidates(true, |b| b.touches(centre, r2));
        !candidates.any(|e| self.element_state(e).is_some_and(|s| (s.pos - centre).length_squared() <= r2))
    }

    /// No tree for small or global edits. Return ids detached from the
    /// cache so the caller can queue wakes and check current node flags.
    pub(crate) fn air_candidates(&mut self, local: bool, touches: impl Fn(Bounds) -> bool)
        -> impl Iterator<Item = usize>
    {
        let n = self.aero_el.kind.len();
        if !local || n < 64 { return (0..n).chain(Vec::new()); }
        if self.park.air_index.is_none() {
            self.park.air_index = Some(Index::build(self));
        }
        (0..0).chain(self.park.air_index.as_ref().unwrap().query(touches))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{aero::AERO_DRAG, park::NODE_PARKED};

    #[test]
    fn small_queries_prune_and_keep_mixed_loads_live() {
        let mut w = World::new();
        for i in 0..1024 {
            let p = Vec3::new((i * 337 % 1024) as Real, 0., 0.);
            let n = w.add_node(p, 1., 1.).index;
            w.node_flags[n as usize] |= NODE_PARKED;
            let e = w.add_aero_element(AERO_DRAG, [1.; 6]).unwrap();
            assert!(w.add_aero_node(e, n, 1.));
        }
        // The last load now straddles both sides of its weighted point.
        let n = w.add_node(-w.pos[1023], 1., 1.).index;
        w.node_flags[n as usize] |= NODE_PARKED;
        assert!(w.add_aero_node(1023, n, 1.));
        let query = |w: &mut World, p| w.air_candidates(true, |b| b.touches(p, 0.)).collect::<Vec<_>>();
        let hits = query(&mut w, Vec3::ZERO);
        assert!(hits.len() <= 16 && hits.contains(&0) && hits.contains(&1023));
        assert!(query(&mut w, Vec3::new(-1., 0., 0.)).is_empty());
        let west = Vec3::new(-1., 0., 0.);
        assert!(w.parked_air_clear(west, 0.99));
        assert!(!w.parked_air_clear(west, 1.));
        w.park.still.resize(w.pos.len(), 0);
        w.unpark_node(n as usize);
        w.pos[n as usize] = w.pos[n as usize] - Vec3::new(2., 0., 0.);
        assert_eq!(query(&mut w, Vec3::new(-1., 0., 0.)), [1023]);
        assert!(!w.parked_air_clear(west, 0.01));
    }
}
