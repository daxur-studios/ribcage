//! Thrusters (plan 004, phase 4.6): a push along the line from a tail node to a head node.
//!
//! A thruster is two node indices, a maximum thrust in newtons and a throttle from 0 to 1, kept in
//! flat arrays on the world (one per field, layout rule 3) and addressed by a stable `u32` index.
//! Each step, before the islands are built, [`apply_thrust`] adds `throttle * maximum` along the
//! unit vector from tail to head to the two nodes, half on each, through [`World::add_force`] (the
//! one force door, rule 7), using the positions the step starts with. So thrust is plain external
//! force: the solver neither knows nor cares where it came from.
//!
//! A thruster whose tail or head has been deleted (even if the slot was reused since: the node
//! generation is kept) gives nothing, and so does one whose two nodes are on top of each other.
//! **Gimbal** (plan 023, phase 23.1). A thruster given a gimbal by `CMD_SET_GIMBAL` turns its push
//! away from the tail-to-head line by two angles in the engine's own frame: `z` the tail-to-head
//! unit, `x` the part of (reference node − tail) square to `z`, `y = z × x`. The push runs along
//! `sin(q) cos(p) x − sin(p) y + cos(p) cos(q) z` (a unit), `p` the angle about `x` and `q` about
//! `y`. Each step, before the push, each angle moves toward its target (held within ±limit) by at
//! most rate × step. No node or beam is added: the push still goes half on the tail and half on the
//! head, so the engine stays rigid with its mount. A gimbal whose reference node has been deleted,
//! or lies on the thrust line, pushes straight. Fuel flow (plan 021) is `crate::fuel`: it drains tanks and scales the throttle
//! before this runs, so a fed thruster's throttle here is already the share its feed got.

use crate::island::NO_NODE;
use crate::maths::sin_cos;
use crate::real::{Real, Vec3};
use crate::world::World;

/// Moves every gimballed thruster's angles toward their targets by at most rate × `dt`.
fn slew(world: &mut World, dt: Real) {
    for t in 0..world.thr_tail.len() {
        if world.thr_gim_ref[t] == NO_NODE {
            continue;
        }
        let lim = world.thr_gim_limit[t];
        let step = world.thr_gim_rate[t] * dt;
        for k in 0..2 {
            let goal = world.thr_gim_target[t][k].clamp(-lim, lim);
            let now = world.thr_gim_angle[t][k];
            world.thr_gim_angle[t][k] = now + (goal - now).clamp(-step, step);
        }
    }
}

/// The push direction of thruster `t`, given its tail-to-head unit `z`.
fn gimballed(world: &World, t: usize, z: Vec3) -> Vec3 {
    let r = world.thr_gim_ref[t];
    if r == NO_NODE || !world.node_alive(r) || world.node_gen[r as usize] != world.thr_gim_ref_gen[t] {
        return z;
    }
    let [p, q] = world.thr_gim_angle[t];
    if p == 0.0 && q == 0.0 {
        return z;
    }
    let d = world.pos[r as usize] - world.pos[world.thr_tail[t] as usize];
    let side = d - z * d.dot(z);
    let len = side.length();
    if !(len > 1e-9) || !len.is_finite() {
        return z;
    }
    let x = side * (1.0 / len);
    let y = z.cross(x);
    let (sp, cp) = sin_cos(p);
    let (sq, cq) = sin_cos(q);
    x * (sq * cp) - y * sp + z * (cp * cq)
}

impl World {
    /// The whole push of thruster `t` as it stands, newtons, with its tail and head; `None` when it
    /// gives none. The direction and size [`apply_thrust`] uses.
    pub(crate) fn thruster_push(&self, t: usize) -> Option<(u32, u32, Vec3)> {
        let throttle = self.thr_throttle[t];
        if !(throttle > 0.0) || !self.thruster_nodes_live(t) {
            return None;
        }
        let (tail, head) = (self.thr_tail[t], self.thr_head[t]);
        let d = self.pos[head as usize] - self.pos[tail as usize];
        let len = d.length();
        if !(len > 0.0) || !len.is_finite() {
            return None;
        }
        let z = d * (1.0 / len);
        let along = if self.gimbals_used { gimballed(self, t, z) } else { z };
        Some((tail, head, along * (throttle * self.thr_max[t])))
    }
}

/// Adds the force of every thruster with a throttle above zero, in ascending thruster order.
pub fn apply_thrust(world: &mut World) {
    if world.gimbals_used {
        slew(world, crate::STEP_SECONDS);
    }
    for t in 0..world.thr_tail.len() {
        let throttle = world.thr_throttle[t];
        if throttle <= 0.0 {
            continue;
        }
        let (tail, head) = (world.thr_tail[t], world.thr_head[t]);
        if !world.thruster_nodes_live(t) {
            continue;
        }
        let d = world.pos[head as usize] - world.pos[tail as usize];
        let len = d.length();
        if !(len > 0.0) || !len.is_finite() {
            continue;
        }
        let half: Real = 0.5 * throttle * world.thr_max[t];
        // Without gimbals the push is the one from before ABI 48, bit for bit.
        let push = if world.gimbals_used { gimballed(world, t, d * (1.0 / len)) * half } else { d * (half / len) };
        world.add_force(tail, push);
        world.add_force(head, push);
        if let Some(row) = world.engine_burns.as_mut().and_then(|rows| rows.get_mut(t)) {
            let p = world.pos[tail as usize];
            let f = push * -2.0;
            row[..6].copy_from_slice(&[p.x, p.y, p.z, f.x, f.y, f.z]);
        }
    }
}
