//! Sleep for detached, independently moving city solids. A loose pile
//! alone cannot put a piece to sleep: its support might roll away.
use super::Scene;
use crate::island::Island;
use crate::real::{Real, Vec3};

const STILL_TICKS: u8 = 12;
const DRIFT: Real = 0.035;
const REST_SPEED: Real = 0.55;

#[derive(Clone, Default)]
pub(super) struct Rest {
    pub(super) ticks: u8,
    anchors: Vec<Vec3>,
    ground_only: bool,
}

impl Scene {
    // The same plot can rebuild its neighbour list every few ticks while
    // one shard flies across town. The terrain stays put. Only carry over
    // independent bodies still seated on it, never a load on a roof.
    pub fn retain_ground(&mut self, previous: &mut Scene) {
        self.scratch = std::mem::take(&mut previous.scratch);
        self.rest = std::mem::take(&mut previous.rest);
        for r in &mut self.rest {
            if !r.ground_only {
                r.ticks = 0;
            }
        }
    }

    pub fn sleeping(&self) -> usize {
        self.rest.iter().filter(|r| r.ticks == STILL_TICKS).count()
    }

    pub(super) fn asleep(&self, slot: usize) -> bool {
        self.rest.get(slot).is_some_and(|r| r.ticks == STILL_TICKS)
    }

    pub fn skip_resting(&mut self, isl: &Island) -> bool {
        let [slot] = isl.body_world[..] else {
            return false;
        };
        if !self.asleep(slot as usize) {
            return false;
        }
        if isl.body_force[0] != Vec3::ZERO
            || isl.body_torque[0] != Vec3::ZERO
            || isl.body_vel[0] != Vec3::ZERO
            || isl.body_omega[0] != Vec3::ZERO
            || !isl.joint_world.is_empty()
            || isl.node_body.iter().any(|&b| b != 0)
        {
            self.rest[slot as usize].ticks = 0;
            return false;
        }
        true
    }

    pub fn settle(&mut self, isl: &mut Island, ground_contacts: usize) {
        let [slot] = isl.body_world[..] else { return };
        let Some(r) = self.rest.get_mut(slot as usize) else {
            return;
        };
        // A hinge, a flying body at the top of its arc, and a piece merely
        // grazing a vertical facade must all continue to solve.
        let grounded = isl.contact_node[..ground_contacts]
            .iter()
            .enumerate()
            .any(|(c, &i)| {
                let i = i as usize;
                let n = isl.contact_normal[c];
                n.y > 0.5 && n.dot(isl.pos[i]) - isl.contact_offset[c] - isl.radius[i] <= 0.003
            });
        let supported = isl.contact_jn[ground_contacts..]
            .iter()
            .zip(&isl.contact_normal[ground_contacts..])
            .any(|(&j, n)| j > 0.0 && n.y > 0.5);
        if !isl.joint_world.is_empty()
            || isl.node_body.iter().any(|&b| b != 0)
            || !(grounded || supported)
        {
            r.ticks = 0;
            return;
        }
        r.ground_only = grounded && !supported;
        // An upward impulse along one edge is not enough to hold a
        // released span. When the other wall disappears the span must
        // still tip under gravity, even after a dozen quiet ticks.
        if supported && !grounded && !straddles_centre(isl, ground_contacts) {
            r.ticks = 0;
            return;
        }
        let speed2 = isl.vel.iter().fold(0.0, |s: Real, v| {
            let x = v.length_squared();
            if s < x {
                x
            } else {
                s
            }
        });
        if speed2 > 1.0 {
            r.ticks = 0;
            return;
        }
        // Dissipate low-speed rocking at a loaded face. Bound drift at
        // every corner over the whole interval, not just the last tick.
        if speed2 > REST_SPEED * REST_SPEED {
            r.ticks = 0;
        } else {
            if r.ticks == 0
                || isl
                    .pos
                    .iter()
                    .zip(&r.anchors)
                    .any(|(&p, &a)| (p - a).length_squared() > DRIFT * DRIFT)
            {
                r.ticks = 0;
                r.anchors.clone_from(&isl.pos);
            }
            r.ticks += 1;
        }
        let retain = if r.ticks == STILL_TICKS { 0.0 } else { 0.60 };
        isl.body_vel[0] = isl.body_vel[0] * retain;
        isl.body_omega[0] = isl.body_omega[0] * retain;
        for v in &mut isl.vel {
            *v = *v * retain;
        }
    }
}

// A necessary condition for balance on fixed supports. Project the loaded
// contacts along both horizontal axes and the two diagonals. This cheap
// bound rejects one-sided ledges without building a contact polygon.
fn straddles_centre(isl: &Island, ground_contacts: usize) -> bool {
    let mut sides = 0u8;
    for c in ground_contacts..isl.contact_node.len() {
        if isl.contact_jn[c] <= 0.0 || isl.contact_normal[c].y <= 0.5 {
            continue;
        }
        let p = isl.pos[isl.contact_node[c] as usize] - isl.body_centre[0];
        for (i, d) in [p.x, p.z, p.x + p.z, p.x - p.z].into_iter().enumerate() {
            if d <= 0.003 {
                sides |= 1 << (2 * i);
            }
            if d >= -0.003 {
                sides |= 2 << (2 * i);
            }
        }
        if sides == u8::MAX {
            return true;
        }
    }
    false
}
