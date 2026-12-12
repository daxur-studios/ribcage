//! Seats (plan 028, phase 28.6): a character takes a seat in a rover and is thrown out of it.
//!
//! **Seating.** All the character's rigid pieces (every segment reachable from its torso through
//! live joints) are made one rigid body, so its legs and arms stop moving on their own and its
//! joints are skipped, and six stiff beams tie that body to the rover: three from the seat node
//! to three torso corners, two from the first reference node, one from the second. The body
//! joins the rover's vessel and island, its mass adds to the rover's centre of mass and its
//! momentum to the rover's through the beams; the character's own logic (assist, gait) is off
//! while it is seated, because it is left out of the island's characters.
//!
//! **Ejection** by command, or when the seat node's velocity changes by more than the character's
//! limit in one step (an impact). The beams go, the body is released into nodes, and the pieces
//! become separate bodies again. The nodes get the seat's velocity (at the last step before an
//! impact, so a crash flings the character on at the speed it had; the seat's velocity at the
//! moment for a command) plus the spin the body had times each node's offset from the body's
//! centre. Momentum of the whole is kept: the body's momentum is its mass times that velocity.
//!
//! Both happen at the start of a step ([`World::seat_pass`], called from `begin_step`), so a
//! command in between takes effect in the next step and its event carries that step.

use crate::body::{BODY_ALIVE, NO_BODY};
use crate::character::{SEAT_ASKED, SEAT_EJECT, SEAT_NONE, SEAT_SEATED};
use crate::event::{Event, EVENT_EJECTED, EVENT_SEATED};
use crate::real::{Real, Vec3};
use crate::world::{BeamSpec, World};

/// Stiffness of the holding beams: none (a rigid constraint), damped a little.
const SEAT_DAMPING: Real = 0.0;
/// Strain the holding beams never reach.
const SEAT_STRAIN: Real = 1.0e9;

impl World {
    /// Asks for character `c` to sit at `seat`, tied to the rover through `ref0` and `ref1` too (three
    /// nodes of the rover's frame, not on a line). It is thrown out when the seat node's velocity
    /// changes by more than `limit` m/s in a step (`INFINITY`: only by command). Takes effect at the
    /// next step. False for an unknown or dead character, one already seated or asked, nodes that are
    /// not three different live nodes outside the character, or a limit not above zero.
    pub fn seat_character(&mut self, c: u32, seat: u32, ref0: u32, ref1: u32, limit: Real) -> bool {
        if c as usize >= self.chars.len() || !self.character_live(c as usize) || !(limit > 0.0) {
            return false;
        }
        if self.chars[c as usize].seat_state != SEAT_NONE {
            return false;
        }
        let nodes = [seat, ref0, ref1];
        let body = self.node_body[self.chars[c as usize].node as usize];
        let ok = nodes.iter().all(|&n| n < self.node_count() && self.node_alive(n) && self.node_body[n as usize] != body)
            && seat != ref0
            && seat != ref1
            && ref0 != ref1;
        if !ok {
            return false;
        }
        let s = &mut self.chars[c as usize];
        s.seat_state = SEAT_ASKED;
        s.seat_node = seat;
        s.seat_ref = [ref0, ref1];
        s.seat_limit = limit;
        self.seats_used = true;
        true
    }

    /// Asks for a seated character to be thrown out at the next step. False if it is not seated.
    pub fn eject_character(&mut self, c: u32) -> bool {
        if c as usize >= self.chars.len() || self.chars[c as usize].seat_state != SEAT_SEATED {
            return false;
        }
        self.chars[c as usize].seat_state = SEAT_EJECT;
        true
    }

    /// The character's segments: its torso's, and every segment a live joint ties to one of them.
    fn character_segments(&self, c: usize) -> Vec<u32> {
        let ns = self.seg_body.len();
        let mut inside = vec![false; ns];
        inside[self.node_segment[self.chars[c].node as usize] as usize] = true;
        loop {
            let mut grew = false;
            for j in 0..self.joint_count() as usize {
                if self.joint_dead[j] || !self.joint_nodes_live(j) {
                    continue;
                }
                let ns3 = self.joint_nodes[j];
                let (a, b) = (self.node_segment[ns3[0] as usize] as usize, self.node_segment[ns3[3] as usize] as usize);
                if a < ns && b < ns && inside[a] != inside[b] {
                    inside[a] = true;
                    inside[b] = true;
                    grew = true;
                }
            }
            if !grew {
                break;
            }
        }
        (0..ns as u32).filter(|&s| inside[s as usize]).collect()
    }

    /// Seats and ejections asked for, and the impact test, at the start of step `step`.
    pub(crate) fn seat_pass(&mut self, step: u64) {
        if !self.seats_used {
            return;
        }
        for c in 0..self.chars.len() {
            match self.chars[c].seat_state {
                SEAT_ASKED => self.seat_now(c, step),
                SEAT_EJECT => {
                    let at = self.vel[self.chars[c].seat_node as usize];
                    self.eject_now(c, at, step);
                }
                SEAT_SEATED => {
                    let s = self.chars[c];
                    let v = self.vel[s.seat_node as usize];
                    if (v - s.seat_vel).length() > s.seat_limit {
                        self.eject_now(c, s.seat_vel, step);
                    } else {
                        self.chars[c].seat_vel = v;
                    }
                }
                _ => {}
            }
        }
    }

    fn seat_now(&mut self, c: usize, step: u64) {
        let s = self.chars[c];
        self.chars[c].seat_state = SEAT_NONE;
        let n = self.node_count();
        // The three torso corners the holding beams meet.
        let corners = [s.node, s.node + 1, s.node + 2];
        let ok = self.character_live(c)
            && corners.iter().all(|&k| k < n && self.node_alive(k) && self.node_body[k as usize] == self.node_body[s.node as usize])
            && [s.seat_node, s.seat_ref[0], s.seat_ref[1]].iter().all(|&k| k < n && self.node_alive(k));
        if !ok {
            return;
        }
        let segs = self.character_segments(c);
        if self.make_rigid(&segs).is_none() {
            return;
        }
        // Seat to corners 0, 1 and 2; reference 0 to corners 0 and 1; reference 1 to corner 2.
        let ends = [
            (s.seat_node, corners[0]),
            (s.seat_node, corners[1]),
            (s.seat_node, corners[2]),
            (s.seat_ref[0], corners[0]),
            (s.seat_ref[0], corners[1]),
            (s.seat_ref[1], corners[2]),
        ];
        let mut beams = [0u32; 6];
        for (k, &(a, b)) in ends.iter().enumerate() {
            let rest = (self.pos[a as usize] - self.pos[b as usize]).length();
            let spec = BeamSpec { rest, compliance: 0.0, damping: SEAT_DAMPING, yield_strain: SEAT_STRAIN, break_strain: SEAT_STRAIN };
            beams[k] = self.add_beam(a, b, spec).index;
        }
        let v = self.vel[s.seat_node as usize];
        let t = &mut self.chars[c];
        t.seat_state = SEAT_SEATED;
        t.seat_beam = beams;
        t.seat_vel = v;
        self.events.push(Event { kind: EVENT_SEATED, index: c as u32, step, value: s.seat_node as Real });
    }

    /// Throws character `c` out with velocity `at` for its centre (plus its spin times each offset).
    fn eject_now(&mut self, c: usize, at: Vec3, step: u64) {
        let s = self.chars[c];
        for k in s.seat_beam {
            self.delete_beam(k);
        }
        let segs = self.character_segments(c);
        let slot = self.seg_body[segs[0] as usize];
        // The body's own velocity: what to swap for `at`.
        let (body_v, alive) = if slot != NO_BODY && (slot as usize) < self.body_flags.len() {
            (self.body_vel[slot as usize], self.body_flags[slot as usize] & BODY_ALIVE != 0)
        } else {
            (Vec3::ZERO, false)
        };
        if alive {
            self.release(&segs);
        }
        let mut speed = Vec3::ZERO;
        let mut mass = 0.0;
        for i in 0..self.pos.len() {
            if self.node_flags[i] & crate::world::NODE_ALIVE != 0 && segs.contains(&self.node_segment[i]) {
                self.vel[i] = self.vel[i] - body_v + at;
                if self.inv_mass[i] > 0.0 {
                    mass += 1.0 / self.inv_mass[i];
                    speed = speed + self.vel[i] * (1.0 / self.inv_mass[i]);
                }
            }
        }
        for &g in &segs {
            self.make_rigid(&[g]);
        }
        let t = &mut self.chars[c];
        t.seat_state = SEAT_NONE;
        let out = if mass > 0.0 { (speed * (1.0 / mass)).length() } else { 0.0 };
        self.events.push(Event { kind: EVENT_EJECTED, index: c as u32, step, value: out });
    }
}
