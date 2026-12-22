//! Packing a vessel for rails (plan 025, phase 25.4): a whole vessel leaves the solve as one rigid
//! state the host carries, and comes back where the host puts it, with its shape as it left.
//!
//! **Who does what.** The core packs, holds and unpacks. The host (a consuming game's rails)
//! decides when a vessel may pack, moves the packed state along its path (Kepler, warp, whatever it
//! runs) and says where the vessel is when it unpacks. Nothing in the core moves a packed vessel,
//! so a packed vessel costs no recorded command per step: one to pack, two to unpack.
//!
//! **Pack** (`CMD_PACK_VESSEL`, `a` any live node of the vessel). The vessel check is forced
//! current (its events go to the coming step, as a teleport's do). The vessel's rigid state is
//! taken with the sleep switch's formulas ([`World::make_rigid`]): loose nodes in index order,
//! then bodies in slot order, `M`, centre `c`, `V = P / M`, `I` about `c` (world frame), `ω = I⁻¹ L`
//! (zero when `I` is degenerate: a lone node or a rod, whose spin is dropped). Every live node of
//! the vessel gets [`NODE_PACKED`]; node and body velocities become zero; positions, rotations
//! and everything stored relative to the parts stay bit for bit. The record (node, vessel, `M`,
//! `c`, `V`, `ω`, `I`) is what the host reads (`rc_pack_ptr`).
//!
//! **Refused** (result 0, nothing changed): node out of range or dead; a node of the vessel already
//! packed; a pinned node in it (a vessel tied to the world cannot ride rails); a thruster on it
//! with its throttle above zero; a body it rides that it shares with another vessel; no mass or a
//! value not finite.
//!
//! **While packed.** Islands holding a packed node are skipped (no solve, no gravity, no ground or
//! water contact), the contact search leaves the vessel out (another craft passes through it), and
//! the sleep pass, the park rule and the estimate leave its segments as they were. A throttle above
//! zero on one of its thrusters is refused. The host must unpack before anything reaches it.
//!
//! **Unpack** (`CMD_UNPACK_VESSEL`, `a` any node of the packed vessel, `f` the velocity and spin to
//! leave with). With a staged move (`CMD_SET_MOVE`) the vessel is first moved by it about its pack
//! centre, exactly as `CMD_MOVE_VESSEL` moves a vessel (`x' = R (x − c) + c + shift`), so the host
//! gives the shift from the pack centre and the rotation since the pack; with none it stays where
//! it packed. Then every node takes `V + ω × (x − c')` and every body `V + ω × (c_b − c')` and `ω`
//! (`c' = c + shift`): exact rigid motion, so the kinetic energy is the host's `½ M V² + ½ ωᵀ I' ω`
//! and the shape is the packed one turned by `R`. Refused for a node out of range or not packed, or
//! a value not finite.
//!
//! **Hash.** The packed flag is a node flag, hashed with the others; once a pack command has run,
//! the records too.
//!
//! Deterministic: ascending index order, `+ - * /`, the core's own maths.

use crate::body::{degenerate_or_inverse, NO_BODY};
use crate::event::Event;
use crate::maths::Sym3;
use crate::real::{Real, Vec3};
use crate::teleport::MOVE_ZERO;
use crate::world::{World, NODE_ALIVE};

/// Set on every live node of a packed vessel. Part of the state hash with the other flags.
pub const NODE_PACKED: u32 = 16;

/// Numbers per packed record: node, vessel, mass, centre (3), velocity (3), spin (3), inertia
/// about the centre in the world frame at pack (xx, yy, zz, xy, xz, yz).
pub const PACK_REALS: usize = 18;

/// The pack state. In the state hash once [`Pack::ever`] is set.
#[derive(Clone, Debug, Default)]
pub struct Pack {
    /// Set by the first pack that was not refused.
    pub ever: bool,
    /// One record per packed vessel, by its lowest node, ascending ([`PACK_REALS`] numbers).
    pub list: Vec<[Real; PACK_REALS]>,
}

impl World {
    pub fn node_packed(&self, i: u32) -> bool {
        (i as usize) < self.node_flags.len() && self.node_flags[i as usize] & NODE_PACKED != 0
    }

    /// Whether any node is packed (cheap gate for the passes that leave packed vessels out).
    pub fn any_packed(&self) -> bool {
        self.pack.ever && !self.pack.list.is_empty()
    }

    /// Per vessel id: it is packed. Empty when nothing is packed.
    pub(crate) fn packed_vessels(&self) -> Vec<bool> {
        if !self.any_packed() {
            return Vec::new();
        }
        let mut out = vec![false; self.vessel_ids() as usize];
        for i in 0..self.pos.len() as u32 {
            if self.node_flags[i as usize] & NODE_PACKED != 0 {
                let v = self.node_vessel(i) as usize;
                if v < out.len() {
                    out[v] = true;
                }
            }
        }
        out
    }

    /// Forces the vessel check current between steps, on pieces just worked out; its events are
    /// handed to the coming step.
    pub(crate) fn vessel_check_now(&mut self, group: &[u32]) {
        let before = self.events.len();
        self.vessel_check_on(self.step_count + 1, group);
        let raised: Vec<Event> = self.events.drain(before..).collect();
        self.teleport.events.extend(raised);
    }

    /// The live nodes of the vessel holding `node`, after forcing the vessel check current.
    fn pack_members(&mut self, node: u32) -> (u32, Vec<bool>) {
        let group = self.vessel_groups();
        self.vessel_check_now(&group);
        let v = self.node_vessel(node);
        let n = self.pos.len();
        let members = (0..n as u32).map(|i| self.node_flags[i as usize] & NODE_ALIVE != 0 && self.node_vessel(i) == v).collect();
        (v, members)
    }

    /// `CMD_PACK_VESSEL` (module docs). `false` and nothing changed when refused.
    pub fn pack_vessel(&mut self, node: u32) -> bool {
        if node >= self.node_count() || !self.node_alive(node) || self.node_packed(node) {
            return false;
        }
        let (v, members) = self.pack_members(node);
        let n = self.pos.len();
        for i in 0..n {
            if !members[i] {
                continue;
            }
            if self.node_flags[i] & NODE_PACKED != 0 || (self.inv_mass[i] == 0.0 && self.node_body[i] == NO_BODY) {
                return false;
            }
        }
        for t in 0..self.thr_throttle.len() {
            if self.thr_throttle[t] != 0.0 && (members[self.thr_tail[t] as usize] || members[self.thr_head[t] as usize]) {
                return false;
            }
        }
        // Bodies the vessel rides, ascending; none may be ridden from outside it.
        let mut bodies: Vec<u32> = (0..n).filter(|&i| members[i] && self.node_body[i] != NO_BODY).map(|i| self.node_body[i]).collect();
        bodies.sort_unstable();
        bodies.dedup();
        for i in 0..n {
            if !members[i] && self.node_flags[i] & NODE_ALIVE != 0 && self.node_body[i] != NO_BODY && bodies.binary_search(&self.node_body[i]).is_ok() {
                return false;
            }
        }
        // The rigid state: loose nodes in index order, then bodies in slot order.
        let loose = |w: &World, i: usize| members[i] && w.node_body[i] == NO_BODY && w.inv_mass[i] != 0.0;
        let (mut mass, mut moment, mut momentum) = (0.0 as Real, Vec3::ZERO, Vec3::ZERO);
        for i in 0..n {
            if loose(self, i) {
                let m = 1.0 / self.inv_mass[i];
                mass += m;
                moment = moment + self.pos[i] * m;
                momentum = momentum + self.vel[i] * m;
            }
        }
        for &b in &bodies {
            let (b, m) = (b as usize, self.body_mass[b as usize]);
            mass += m;
            moment = moment + self.body_centre[b] * m;
            momentum = momentum + self.body_vel[b] * m;
        }
        if !(mass > 0.0) {
            return false;
        }
        let centre = moment / mass;
        let (mut inertia, mut spin) = (Sym3::ZERO, Vec3::ZERO);
        for i in 0..n {
            if loose(self, i) {
                let m = 1.0 / self.inv_mass[i];
                let r = self.pos[i] - centre;
                inertia = inertia.add(Sym3::point(m, r));
                spin = spin + r.cross(self.vel[i] * m);
            }
        }
        for &b in &bodies {
            let (bs, m) = (b as usize, self.body_mass[b as usize]);
            let d = self.body_centre[bs] - centre;
            inertia = inertia.add(self.body_world_inertia(b)).add(Sym3::point(m, d));
            spin = spin + self.body_spin(b) + d.cross(self.body_vel[bs] * m);
        }
        let vel = momentum / mass;
        let omega = match degenerate_or_inverse(inertia) {
            Some(inv) => inv.mul_vec(spin),
            None => Vec3::ZERO,
        };
        if !(centre.is_finite() && vel.is_finite() && omega.is_finite() && inertia.is_finite()) {
            return false;
        }
        // Commit.
        let mut lowest = u32::MAX;
        for i in 0..n {
            if members[i] {
                if self.node_flags[i] & crate::park::NODE_PARKED != 0 {
                    self.unpark_node(i);
                }
                lowest = lowest.min(i as u32);
                self.node_flags[i] |= NODE_PACKED;
                self.vel[i] = Vec3::ZERO;
            }
        }
        for &b in &bodies {
            self.body_vel[b as usize] = Vec3::ZERO;
            self.body_omega[b as usize] = Vec3::ZERO;
        }
        let row = [
            lowest as Real,
            v as Real,
            mass,
            centre.x,
            centre.y,
            centre.z,
            vel.x,
            vel.y,
            vel.z,
            omega.x,
            omega.y,
            omega.z,
            inertia.xx,
            inertia.yy,
            inertia.zz,
            inertia.xy,
            inertia.xz,
            inertia.yz,
        ];
        let at = self.pack.list.partition_point(|r| r[0] < lowest as Real);
        self.pack.list.insert(at, row);
        self.pack.ever = true;
        true
    }

    /// The record of the packed vessel holding `node`: its index in [`Pack::list`].
    fn pack_record(&self, members: &[bool]) -> Option<usize> {
        self.pack.list.iter().position(|r| members[r[0] as usize])
    }

    /// `CMD_UNPACK_VESSEL` (module docs). `false` and nothing changed when refused.
    pub fn unpack_vessel(&mut self, node: u32, vel: Vec3, omega: Vec3) -> bool {
        if node >= self.node_count() || !self.node_packed(node) || !vel.is_finite() || !omega.is_finite() {
            return false;
        }
        let (_, members) = self.pack_members(node);
        let Some(k) = self.pack_record(&members) else {
            return false;
        };
        let row = self.pack.list[k];
        let c0 = Vec3::new(row[3], row[4], row[5]);
        // The staged move, about the pack centre, velocities set below.
        let mut centre = c0;
        if let Some(st) = self.teleport.staged {
            if !self.move_vessel(node, c0, MOVE_ZERO) {
                return false;
            }
            centre = c0 + st.shift;
        }
        let n = self.pos.len();
        let mut bodies: Vec<u32> = Vec::new();
        for i in 0..n {
            if members[i] {
                self.node_flags[i] &= !NODE_PACKED;
                self.vel[i] = vel + omega.cross(self.pos[i] - centre);
                if self.node_body[i] != NO_BODY {
                    bodies.push(self.node_body[i]);
                }
                let s = self.node_segment[i];
                if s != crate::segment::NO_SEGMENT && (s as usize) < self.sleep.asleep.len() {
                    if self.sleep.asleep[s as usize] != 0 {
                        self.sleep.settle_left[s as usize] = crate::sleep::SETTLE_STEPS;
                    } else {
                        self.sleep.quiet_steps[s as usize] = 0;
                    }
                }
            }
        }
        bodies.sort_unstable();
        bodies.dedup();
        for &b in &bodies {
            let b = b as usize;
            self.body_vel[b] = vel + omega.cross(self.body_centre[b] - centre);
            self.body_omega[b] = omega;
        }
        self.pack.list.remove(k);
        true
    }
}
