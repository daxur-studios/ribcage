//! Retiring a piece (plan 038, phase 38.3): one command takes a whole vessel out of the world.
//!
//! `CMD_RETIRE_VESSEL` names any live node of it. The vessel is the piece as it stands now, with
//! the breaks made by earlier commands of the batch counted, as [`crate::pack`] does. Craft held
//! together by a live joint are one vessel and go together. Its beams (broken ones too), nodes,
//! bodies and joints go; contacts are found again each step, so they go with them.
//!
//! **Refused, and nothing removed,** for a dead node, a packed vessel, a vessel holding a
//! character (standing, or in a seat), one a character is about to sit in, and a rigid body
//! shared with another vessel.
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
    /// `CMD_RETIRE_VESSEL` (module docs). `false` and nothing removed when refused.
    pub fn retire_vessel(&mut self, node: u32) -> bool {
        if node >= self.node_count() || !self.node_alive(node) || self.node_packed(node) {
            return false;
        }
        let n = self.pos.len();
        // Refused before the vessel check, which may hand out ids.
        let group = self.vessel_groups();
        let on = |i: u32| group.get(i as usize) == Some(&group[node as usize]);
        if (0..n as u32).any(|i| on(i) && self.node_packed(i)) {
            return false;
        }
        for c in 0..self.chars.len() {
            let s = &self.chars[c];
            let sits = s.seat_state != crate::character::SEAT_NONE && on(s.seat_node);
            if self.character_live(c) && (on(s.node) || sits) {
                return false;
            }
        }
        let (vessel, gone) = self.pack_members(node);
        let mut ridden = vec![false; self.body_slot_count() as usize];
        for i in 0..n {
            if gone[i] && self.node_body[i] != NO_BODY {
                ridden[self.node_body[i] as usize] = true;
            }
        }
        let shared = |i: usize| !gone[i] && self.node_alive(i as u32) && self.node_body[i] != NO_BODY && ridden[self.node_body[i] as usize];
        if (0..n).any(shared) {
            return false;
        }

        self.retire_wakes(&gone);
        self.retire_references(&gone);

        // The bodies come apart once, and each segment's mass is summed once, not once per node.
        let mut segments: Vec<u32> = (0..n).filter(|&i| gone[i]).map(|i| self.node_segment[i]).filter(|&s| s != NO_SEGMENT).collect();
        segments.sort_unstable();
        segments.dedup();
        self.release(&segments);
        for i in 0..n {
            if gone[i] {
                self.node_segment[i] = NO_SEGMENT;
            }
        }
        for &s in &segments {
            self.recompute_segment_mass(s);
        }
        for k in 0..self.beam_count() {
            if self.beam_on(k, &gone) {
                self.delete_beam(k);
            }
        }
        let mut count = 0u32;
        for i in 0..n {
            if gone[i] {
                self.free_node(i as u32);
                count += 1;
            }
        }
        self.retire_tanks();
        // Handed to the coming step, which clears the event list first; saved with the world.
        self.teleport.events.push(Event {
            kind: EVENT_VESSEL_RETIRED,
            index: vessel,
            step: self.step_count + 1,
            value: count as Real,
        });
        true
    }

    /// Whether beam slot `k` is in use, broken or not, with an end on a marked node.
    fn beam_on(&self, k: u32, gone: &[bool]) -> bool {
        let u = k as usize;
        self.beam_flags[u] & BEAM_ALIVE != 0 && (gone[self.beam_a[u] as usize] || gone[self.beam_b[u] as usize])
    }

    /// Wakes the parked pieces that may have leaned on the vessel (module docs).
    fn retire_wakes(&mut self, gone: &[bool]) {
        if !self.park.ever {
            return;
        }
        // Worked out from the parked positions, so it is found again.
        self.park.crossings = None;
        let mut mine = Reach::EMPTY;
        for i in 0..gone.len() {
            if gone[i] {
                mine = mine.add(self.pos[i], self.radius[i] + WAKE_REACH);
            }
        }
        let mut near: Vec<u32> = Vec::new();
        for i in 0..gone.len() {
            if !gone[i] && self.node_parked(i as u32) && mine.meets(&Reach::EMPTY.add(self.pos[i], self.radius[i])) {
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
            if mine.meets(&Reach::EMPTY.add(self.pos[i], self.radius[i]).add(self.pos[j], self.radius[j])) {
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
