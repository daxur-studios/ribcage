//! Retiring a piece (plan 038, phase 38.3): one command takes a whole vessel out of the world.
//!
//! `CMD_RETIRE_VESSEL` names any live node of it. The vessel is the piece as it stands now, with
//! the breaks made by earlier commands of the batch counted, as [`crate::pack`] does. Craft held
//! together by a live joint are one vessel and go together. Its beams (broken ones too), nodes,
//! bodies and joints go; contacts are found again each step, so they go with them.
//!
//! **Refused, and nothing removed,** for a dead node, a packed vessel, a vessel holding a
//! character (standing, or in a seat), one a character is about to sit in, and one with a rigid
//! segment that lies partly in another vessel.
//!
//! **Piles.** Sleeping pieces that touch are one rigid body ([`crate::sleep`]). When one of them goes,
//! that body is divided into one for each piece, as a break divides it, so nothing is left hanging
//! from what has gone.
//!
//! **Slots are used again.** A new piece takes the freed node and beam slots. Everything that keeps
//! a generation beside an index (thrusters, joints, wheels, hulls, aero elements, tanks) sees that by
//! itself. What keeps a bare index is cleared here: throttles, coarse shapes and chute beams. A tank
//! with no node left is emptied, and its leak, fire and waiting rupture end with no event.
//!
//! **Wakes.** Only what may have leaned on it: parked nodes, and the ends of parked beams, whose
//! box comes within [`WAKE_REACH`] (and their radii) of the vessel's. The rest of a resting field
//! stays asleep. The box is read from the state, so a loaded save wakes the same pieces.
//!
//! **Several at once.** Consecutive records are one pass over the world ([`World::retire_vessels`]),
//! so ten cost about what one does. The answers and the world are those of one record at a time.
//!
//! The coming step reports it with [`crate::event::EVENT_VESSEL_RETIRED`].

use crate::body::NO_BODY;
use crate::event::{Event, EVENT_VESSEL_RETIRED};
use crate::fire::NO_LEAK;
use crate::park::WAKE_COMMAND;
use crate::real::{Real, Vec3};
use crate::segment::NO_SEGMENT;
use crate::world::{World, BEAM_ALIVE, NODE_ALIVE};

/// How far past touching a parked piece still wakes when its neighbour goes, metres.
pub const WAKE_REACH: Real = 0.1;

/// A box around points with a radius.
#[derive(Clone, Copy)]
struct Reach {
    lo: Vec3,
    hi: Vec3,
}

impl Reach {
    const EMPTY: Reach = Reach {
        lo: Vec3 { x: Real::INFINITY, y: Real::INFINITY, z: Real::INFINITY },
        hi: Vec3 { x: Real::NEG_INFINITY, y: Real::NEG_INFINITY, z: Real::NEG_INFINITY },
    };

    fn add(self, p: Vec3, r: Real) -> Reach {
        Reach {
            lo: Vec3::new(self.lo.x.min(p.x - r), self.lo.y.min(p.y - r), self.lo.z.min(p.z - r)),
            hi: Vec3::new(self.hi.x.max(p.x + r), self.hi.y.max(p.y + r), self.hi.z.max(p.z + r)),
        }
    }

    fn meets(&self, o: &Reach) -> bool {
        self.lo.x <= o.hi.x
            && o.lo.x <= self.hi.x
            && self.lo.y <= o.hi.y
            && o.lo.y <= self.hi.y
            && self.lo.z <= o.hi.z
            && o.lo.z <= self.hi.z
    }
}

impl World {
    /// One `CMD_RETIRE_VESSEL` (module docs). `false` and nothing removed when refused.
    pub fn retire_vessel(&mut self, node: u32) -> bool {
        self.retire_vessels(&[node])[0]
    }

    /// A run of `CMD_RETIRE_VESSEL`, answered one by one as if each came alone, but walking the
    /// world once for all of them: a piece that goes changes no other piece's connections.
    pub fn retire_vessels(&mut self, nodes: &[u32]) -> Vec<bool> {
        let n = self.pos.len();
        let mut done = vec![false; nodes.len()];
        if !nodes.iter().any(|&i| i < self.node_count() && self.node_alive(i) && !self.node_packed(i)) {
            return done;
        }
        // Refused before the vessel check, which may hand out ids. `no[r]`: the piece whose
        // lowest node is `r` stays, or a record before has taken it.
        let group = self.vessel_groups();
        let mut no = vec![false; n];
        for i in 0..n {
            if !self.node_alive(i as u32) || self.node_packed(i as u32) {
                no[group[i] as usize] = true;
            }
        }
        for c in 0..self.chars.len() {
            if self.character_live(c) {
                let s = &self.chars[c];
                no[group[s.node as usize] as usize] = true;
                if s.seat_state != crate::character::SEAT_NONE {
                    if let Some(&g) = group.get(s.seat_node as usize) {
                        no[g as usize] = true;
                    }
                }
            }
        }
        if !nodes.iter().any(|&i| (i as usize) < n && !no[group[i as usize] as usize]) {
            return done;
        }
        self.vessel_check_now(&group);
        // A body ridden from two pieces is a sleeping pile, divided below. A segment that lies in
        // both cannot be: it keeps both.
        let mut rider = vec![u32::MAX; self.body_slot_count() as usize];
        let mut pile = vec![false; rider.len()];
        let mut torn = vec![false; rider.len()];
        for (s, &b) in self.seg_body.iter().enumerate() {
            if b != NO_BODY && self.vessel.torn.get(s).copied().unwrap_or(false) {
                torn[b as usize] = true;
            }
        }
        for i in 0..n {
            let b = self.node_body[i];
            if b == NO_BODY || !self.node_alive(i as u32) {
                continue;
            }
            let first = &mut rider[b as usize];
            if *first == u32::MAX {
                *first = group[i];
            } else if *first != group[i] {
                pile[b as usize] = true;
                if torn[b as usize] {
                    no[group[i] as usize] = true;
                    no[*first as usize] = true;
                }
            }
        }
        // `turn[r]`: which of the pieces to go the one with lowest node `r` is.
        let mut turn = vec![u32::MAX; n];
        let mut going: Vec<(u32, u32)> = Vec::new(); // (vessel id, nodes)
        for (k, &i) in nodes.iter().enumerate() {
            if i as usize >= n || no[group[i as usize] as usize] {
                continue;
            }
            let r = group[i as usize] as usize;
            no[r] = true;
            turn[r] = going.len() as u32;
            going.push((self.node_vessel(i), 0));
            done[k] = true;
        }
        if going.is_empty() {
            return done;
        }
        let turn: Vec<u32> = group.iter().map(|&r| turn[r as usize]).collect();
        let gone: Vec<bool> = turn.iter().map(|&t| t != u32::MAX).collect();

        if pile.contains(&true) {
            let mut leaves = vec![false; pile.len()];
            for i in 0..n {
                if gone[i] && self.node_body[i] != NO_BODY {
                    leaves[self.node_body[i] as usize] = true;
                }
            }
            for b in 0..pile.len() {
                if pile[b] && leaves[b] {
                    self.divide_body(b as u32, self.vessel.seg[b]);
                }
            }
        }

        self.retire_wakes(&gone, &turn, going.len());
        self.retire_references(&gone);

        // The bodies come apart once, and the segments' masses are summed in one pass.
        let mut segments: Vec<u32> = (0..n).filter(|&i| gone[i]).map(|i| self.node_segment[i]).filter(|&s| s != NO_SEGMENT).collect();
        segments.sort_unstable();
        segments.dedup();
        // A craft's shapes go with it (plan 031).
        self.blast_forget_shapes(|s| segments.binary_search(&s).is_ok());
        self.shapes.retain(|s| segments.binary_search(&s.segment).is_err());
        self.release(&segments);
        for i in 0..n {
            if gone[i] {
                self.node_segment[i] = NO_SEGMENT;
            }
        }
        self.recompute_segment_masses(&segments);
        let cut: Vec<bool> = (0..self.beam_count()).map(|k| self.beam_on(k, &gone)).collect();
        self.collide.rest_purge_all(&gone, &cut);
        for k in 0..cut.len() {
            if cut[k] {
                self.free_beam(k as u32);
            }
        }
        for i in 0..n {
            if gone[i] {
                self.free_node_slot(i as u32);
                going[turn[i] as usize].1 += 1;
            }
        }
        self.retire_tanks();
        // Handed to the coming step, which clears the event list first; saved with the world.
        let step = self.step_count + 1;
        self.teleport.events.extend(going.iter().map(|&(index, count)| Event {
            kind: EVENT_VESSEL_RETIRED,
            index,
            step,
            value: count as Real,
        }));
        done
    }

    /// Whether beam slot `k` is in use, broken or not, with an end on a marked node.
    fn beam_on(&self, k: u32, gone: &[bool]) -> bool {
        let u = k as usize;
        self.beam_flags[u] & BEAM_ALIVE != 0 && (gone[self.beam_a[u] as usize] || gone[self.beam_b[u] as usize])
    }

    /// Wakes the parked pieces that may have leaned on one of the `count` vessels (module docs).
    /// `turn` is the vessel each node goes with.
    fn retire_wakes(&mut self, gone: &[bool], turn: &[u32], count: usize) {
        if !self.park.ever {
            return;
        }
        // Worked out from the parked positions, so it is found again.
        self.park.crossings = None;
        let mut boxes = vec![Reach::EMPTY; count];
        let mut all = Reach::EMPTY;
        for i in 0..gone.len() {
            if gone[i] {
                let b = &mut boxes[turn[i] as usize];
                *b = b.add(self.pos[i], self.radius[i] + WAKE_REACH);
                all = all.add(self.pos[i], self.radius[i] + WAKE_REACH);
            }
        }
        let near_one = |r: &Reach| all.meets(r) && boxes.iter().any(|b| b.meets(r));
        let mut near: Vec<u32> = Vec::new();
        for i in 0..gone.len() {
            if !gone[i] && self.node_parked(i as u32) && near_one(&Reach::EMPTY.add(self.pos[i], self.radius[i])) {
                near.push(i as u32);
            }
        }
        // A long beam can rest on it with both ends far away.
        for k in 0..self.beam_count() {
            if !self.beam_alive(k) {
                continue;
            }
            let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
            let (i, j) = (a as usize, b as usize);
            if gone[i] || gone[j] || !(self.node_parked(a) || self.node_parked(b)) {
                continue;
            }
            if near_one(&Reach::EMPTY.add(self.pos[i], self.radius[i]).add(self.pos[j], self.radius[j])) {
                near.push(if self.node_parked(a) { a } else { b });
            }
        }
        near.sort_unstable();
        near.dedup();
        self.park.pending.extend(near.into_iter().map(|i| (i, WAKE_COMMAND)));
    }

    /// Clears what holds a bare index into the vessel, before its slots are free.
    fn retire_references(&mut self, gone: &[bool]) {
        for t in 0..self.thr_throttle.len() {
            if self.thruster_nodes_live(t) && (gone[self.thr_tail[t] as usize] || gone[self.thr_head[t] as usize]) {
                self.thr_throttle[t] = 0.0;
            }
        }
        let c = &mut self.collide;
        for s in 0..c.shape_a.len() {
            let on = |i: u32| gone.get(i as usize) == Some(&true);
            if on(c.shape_a[s]) || on(c.shape_b[s]) {
                c.shape_a[s] = u32::MAX;
                c.shape_b[s] = u32::MAX;
            }
        }
        for i in 0..self.chutes.plate.len() {
            let (first, canopy, lines) = (self.chutes.first[i], self.chutes.canopy[i], self.chutes.lines[i]);
            // A torn canopy may fly on as its own piece when the craft goes: it only loses its lines.
            if (first..first + canopy).any(|k| self.beam_on(k, gone)) {
                self.chutes.canopy[i] = 0;
                self.chutes.lines[i] = 0;
                self.chutes.open[i].clear();
            } else if (first + canopy..first + canopy + lines).any(|k| self.beam_on(k, gone)) {
                self.chutes.lines[i] = 0;
            }
        }
    }

    /// Empties each tank that lost its last node, and drops what waited on it.
    fn retire_tanks(&mut self) {
        for t in 0..self.fuel.nodes.len() {
            let lost = self.fuel.nodes[t]
                .iter()
                .zip(&self.fuel.node_gen[t])
                .all(|(&i, &g)| self.node_flags[i as usize] & NODE_ALIVE == 0 || self.node_gen[i as usize] != g);
            if self.fuel.nodes[t].is_empty() || !lost {
                continue;
            }
            self.fuel.fuel[t] = 0.0;
            if t < self.fire.leak.len() {
                self.fire.leak[t] = NO_LEAK;
                self.fire.lit[t] = false;
                self.fire.sparked[t] = false;
            }
            self.explode.forget(t as u32);
        }
    }
}
