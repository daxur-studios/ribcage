//! Characters: the capsule and its balance assist (plan 028, phase 28.0).
//!
//! A character's torso is one rigid body (a segment of at least six nodes that never goes live,
//! made rigid): a hip ring, a head node and a foot node, never coplanar. The assist is a solver
//! term, not a host force: jointed bodies never rigid-sleep, so a force from outside would fight
//! parking. It runs once per substep, after the joints and before the ground, so the contact
//! solve sees the pose the assist wants and takes the load from it.
//!
//! **Three terms**, each capped, each scaled by the character's `dial` (zero: no assist at all,
//! the body falls like any other):
//!
//! - *Twist.* The tilt `θ` of the torso's up axis from the local up (the planet's, or `+y`) about
//!   `n = (a × u) / |a × u|`, and the yaw `ψ` of its forward axis from the heading about `u`. The
//!   error `e = n θ + u ψ` is driven as a critically damped spring at [`NATURAL_HZ`]:
//!   `Δθ = (ω² e − 2 ζ ω Ω) h²`, applied as a rotation of the body. The torque it stands for,
//!   `T = I Δθ / h²`, is capped at `dial · cap_twist` (the correction scaled down when over).
//!   A support that is a rigid body takes the opposite torque.
//! - *Hover.* A force along the local up at the centre, `F = M (ω² e − 2 ζ ω v)`, where `e` is how
//!   far the centre is below the hip height above the lowest foot. Never pulls down. Capped at
//!   `dial · cap_hover`.
//! - *Push.* A force along the ground, `F = M |Δv| / τ`, taking the centre's speed across the
//!   support to the heading times the speed. Capped at `dial · min(cap_push, μ N)`, `N` the
//!   normal force the feet gave in the last substep. Equal and opposite on the support, so a
//!   character on a box moves the box the other way and momentum is conserved.
//!
//! **Support.** The first foot node with a ground contact this step is the ground (`Fixed`); with
//! none, the other side of the first craft contact a foot node is in. No support, no assist: a
//! character lifted off the ground or thrown falls as a plain body.
//!
//! **Work.** What the assist adds to the system is counted per substep as
//! `F · (v h + Δx / 2)` (force, speed along it, displacement it makes) and for a torque
//! `T · (Ω h + Δθ / 2)`, and summed into [`World::assist_work`], so a test can check
//! `KE + PE − assist_work` against the energy the character stood up with.
//!
//! **Knock-down.** A term at its cap for every substep of twelve steps in a row, or a tilt past
//! the character's limit, makes the character fall: `state` becomes 1, the terms stop and one
//! [`crate::event::EVENT_CHARACTER_FELL`] is raised (`index` the character, `value` the tilt).
//!
//! **Get-up (28.1).** A down character waits `DOWN_STEPS`, then `state` 2 (rising) ramps the hover
//! then the twist with raised caps and no push. Upright within 5° and nearly still it stands again
//! and raises [`crate::event::EVENT_CHARACTER_STOOD`]; past the tilt limit after `RISE_FAIL_STEPS`
//! it goes back to down and waits again. `timer` counts the steps in the current state.
//!
//! Only `+ − × ÷` and `sqrt`, own `atan2`, ascending order throughout.

use crate::body::NO_BODY;
use crate::maths::{atan2, Quat, Sym3};
use crate::planet::{gravity_at, up_at, Planet};
use crate::real::{Real, Vec3};
use crate::solver::{apply_correction, Endpoint, Mass, Pose, Vel};
use crate::world::World;

/// The assist's spring: natural frequency in hertz and damping ratio **[guess]**.
pub const NATURAL_HZ: Real = 2.0;
pub const DAMPING_RATIO: Real = 1.0;
/// Time constant in seconds with which the push takes the speed error out **[guess]**.
pub const PUSH_TAU: Real = 0.2;
/// Dead bands: below these the term does nothing, so a character at rest is left alone.
pub const TILT_DEAD: Real = 0.008_726_646_259_971_648; // 0.5 degrees
pub const HOVER_DEAD: Real = 0.001;
pub const SPEED_DEAD: Real = 0.01;
/// Whole steps with a term at its cap that knock a character down.
pub const CAP_STEPS_FALL: u32 = 12;

/// A character's state: standing (the assist runs), down (it does not) or rising (a get-up).
pub const CHAR_STANDING: u32 = 0;
pub const CHAR_DOWN: u32 = 1;
pub const CHAR_RISING: u32 = 2;

/// The get-up (phase 28.1), in whole steps at 60 Hz **[guess]**. A down character waits
/// [`DOWN_STEPS`]; then the hover ramps up over [`HOVER_RAMP_STEPS`] (scaled by how upright the
/// torso is, so a body on its side is turned first) and the twist over [`TWIST_RAMP_STEPS`], the
/// twist with a cap [`RISE_CAP`] times the normal one. Upright within
/// [`STOOD_TILT`] ends it; still past the tilt limit after [`RISE_FAIL_STEPS`] sends the
/// character back to down.
pub const DOWN_STEPS: u32 = 60;
pub const HOVER_RAMP_STEPS: u32 = 30;
pub const TWIST_RAMP_STEPS: u32 = 20;
pub const RISE_FAIL_STEPS: u32 = 180;
pub const RISE_CAP: Real = 1.5;
/// The hover's cap while rising, as a fraction of the normal one: about the character's weight,
/// so the legs hold it up but do not throw it into the air (no support, no assist).
pub const RISE_HOVER_CAP: Real = 0.5;
pub const STOOD_TILT: Real = 0.087_266_462_599_716_48; // 5 degrees
/// The torso must also be nearly still (rad/s and m/s) or it would swing past upright.
pub const STOOD_SPIN: Real = 0.4;
pub const STOOD_SPEED: Real = 0.4;

fn ramp(t: u32, start: u32, len: u32) -> Real {
    if t <= start {
        0.0
    } else if t >= start + len {
        1.0
    } else {
        (t - start) as Real / len as Real
    }
}

/// A character, as the world stores it and as an island carries it (node numbers are then the
/// island's packed numbers).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CharSpec {
    /// The torso node, its generation when the character was made, the first foot node and the
    /// foot count (the feet are consecutive node numbers).
    pub node: u32,
    pub gen: u32,
    pub foot_first: u32,
    pub foot_count: u32,
    /// Hip height above the lowest foot, metres.
    pub hip: Real,
    /// Caps: twist torque N·m, hover force N, push force N.
    pub cap_twist: Real,
    pub cap_hover: Real,
    pub cap_push: Real,
    /// Tilt, radians, past which the character falls.
    pub tilt_limit: Real,
    /// Target heading (world, any length), speed in m/s and the assist dial in `[0, 1]`.
    pub heading: Vec3,
    pub speed: Real,
    pub dial: Real,
    /// The torso body's up and forward axes (body frame) as they were at the add.
    pub up_local: Vec3,
    pub fwd_local: Vec3,
    /// [`CHAR_STANDING`] or [`CHAR_DOWN`], and the whole steps in a row with a term at its cap.
    pub state: u32,
    pub cap_steps: u32,
    /// Whole steps spent in the current down or rising state (phase 28.1).
    pub timer: u32,
}

impl World {
    /// Number of characters (never removed, so an index is stable).
    pub fn character_count(&self) -> u32 {
        self.chars.len() as u32
    }

    /// The character's nodes are the live nodes it was made on, all on one rigid body.
    pub fn character_live(&self, c: usize) -> bool {
        let s = &self.chars[c];
        let n = self.node_count();
        if s.node >= n || !self.node_alive(s.node) || self.node_gen[s.node as usize] != s.gen {
            return false;
        }
        let body = self.node_body[s.node as usize];
        if body == NO_BODY {
            return false;
        }
        (s.foot_first..s.foot_first + s.foot_count)
            .all(|i| i < n && self.node_alive(i) && self.node_body[i as usize] == body)
    }

    /// Adds a character whose torso rides node `node`'s rigid body and whose feet are the
    /// `foot_count` consecutive nodes from `foot_first`. Returns its index, or `None` and
    /// changes nothing when a node is not live or not on one rigid body, there is no foot, a
    /// number is not finite, `hip` is not above zero, a cap is negative or `tilt_limit` is not
    /// in `(0, π)`. It starts standing, at full dial, heading where its forward axis points.
    #[allow(clippy::too_many_arguments)]
    pub fn add_character(
        &mut self,
        node: u32,
        foot_first: u32,
        foot_count: u32,
        hip: Real,
        cap_twist: Real,
        cap_hover: Real,
        cap_push: Real,
        tilt_limit: Real,
    ) -> Option<u32> {
        let n = self.node_count();
        if node >= n || !self.node_alive(node) || foot_count == 0 {
            return None;
        }
        let last = foot_first.checked_add(foot_count)?;
        if foot_first >= n || last > n {
            return None;
        }
        let body = self.node_body[node as usize];
        if body == NO_BODY {
            return None;
        }
        if !(foot_first..last).all(|i| self.node_alive(i) && self.node_body[i as usize] == body) {
            return None;
        }
        let nums = [hip, cap_twist, cap_hover, cap_push, tilt_limit];
        if !nums.iter().all(|x| x.is_finite()) {
            return None;
        }
        if !(hip > 0.0) || cap_twist < 0.0 || cap_hover < 0.0 || cap_push < 0.0 {
            return None;
        }
        if !(tilt_limit > 0.0 && tilt_limit < crate::maths::PI) {
            return None;
        }
        let q = self.body_rot[body as usize];
        let up = up_at(&self.planet, self.pos_of(node));
        let up_local = q.inv_rotate(up);
        let z = q.rotate(Vec3::new(0.0, 0.0, 1.0));
        let mut f = z - up * z.dot(up);
        if !(f.length() > 1.0e-6) {
            let x = q.rotate(Vec3::new(1.0, 0.0, 0.0));
            f = x - up * x.dot(up);
        }
        let f = f / f.length();
        self.chars.push(CharSpec {
            node,
            gen: self.node_gen[node as usize],
            foot_first,
            foot_count,
            hip,
            cap_twist,
            cap_hover,
            cap_push,
            tilt_limit,
            heading: f,
            speed: 0.0,
            dial: 1.0,
            up_local,
            fwd_local: q.inv_rotate(f),
            state: CHAR_STANDING,
            cap_steps: 0,
            timer: 0,
        });
        self.characters_used = true;
        Some(self.chars.len() as u32 - 1)
    }

    /// Sets a character's heading and speed. `false` (and nothing changed) for an unknown
    /// character, a non-finite number or a negative speed.
    pub fn set_character_move(&mut self, c: u32, heading: Vec3, speed: Real) -> bool {
        if c as usize >= self.chars.len() || !heading.is_finite() || !speed.is_finite() || speed < 0.0 {
            return false;
        }
        let s = &mut self.chars[c as usize];
        s.heading = heading;
        s.speed = speed;
        true
    }

    /// Sets a character's assist dial, clamped to `[0, 1]`. `false` for an unknown character or
    /// a non-finite number.
    pub fn set_character_assist(&mut self, c: u32, dial: Real) -> bool {
        if c as usize >= self.chars.len() || !dial.is_finite() {
            return false;
        }
        self.chars[c as usize].dial = if dial < 0.0 {
            0.0
        } else if dial > 1.0 {
            1.0
        } else {
            dial
        };
        true
    }

    fn pos_of(&self, i: u32) -> Vec3 {
        self.pos[i as usize]
    }
}

/// What one character stands on this substep.
#[derive(Clone, Copy, Debug)]
pub struct Support {
    /// The far end: the ground, or the other side of a craft contact. `None`: nothing under it.
    pub end: Option<Endpoint>,
    /// Friction coefficient of that contact.
    pub mu: Real,
    /// Normal force the feet gave in the last substep, newtons.
    pub load: Real,
}

fn turn_by(m: &Mass, q: Quat, b: usize, x: Vec3) -> Vec3 {
    q.rotate(m.inertia[b].mul_vec(q.inv_rotate(x)))
}

fn spin(q: Quat, dt: Vec3) -> Quat {
    let d = Quat::new(0.0, dt.x, dt.y, dt.z).mul(q);
    Quat::new(q.w + 0.5 * d.w, q.x + 0.5 * d.x, q.y + 0.5 * d.y, q.z + 0.5 * d.z).normalize()
}

/// The tilt of a torso (angle from the local up, radians).
pub fn tilt_of(s: &CharSpec, q: Quat, up: Vec3) -> Real {
    let a = q.rotate(s.up_local);
    atan2(a.cross(up).length(), a.dot(up))
}

/// One substep of the assist for every standing character, in ascending order. `s` is the pose
/// after the beams and joints, `v` the velocities of the step's start of this substep, `inertia`
/// the bodies' inertia (body frame). Returns the work the assist did, joules, and sets
/// `capped[c]` when a term sat at its cap.
#[allow(clippy::too_many_arguments)]
pub fn assist_substep(
    s: &mut Pose,
    m: &Mass,
    v: &Vel,
    chars: &[CharSpec],
    inertia: &[Sym3],
    planet: &Option<Planet>,
    support: &[Support],
    h: Real,
    capped: &mut [bool],
) -> Real {
    let mut work: Real = 0.0;
    let omega = 2.0 * crate::maths::PI * NATURAL_HZ;
    let k_pos = omega * omega;
    let k_vel = 2.0 * DAMPING_RATIO * omega;
    for (c, ch) in chars.iter().enumerate() {
        let sup = &support[c];
        let end = match sup.end {
            Some(e) if (ch.state == CHAR_STANDING || ch.state == CHAR_RISING) && ch.dial > 0.0 => e,
            _ => continue,
        };
        // How much of each term runs and how big its cap is: all of it standing; ramped, with
        // bigger caps and no push, while rising.
        let (cap_k, hover_k, twist_k, push_on) = if ch.state == CHAR_RISING {
            (RISE_CAP, ramp(ch.timer, 0, HOVER_RAMP_STEPS), ramp(ch.timer, 0, TWIST_RAMP_STEPS), false)
        } else {
            (1.0, 1.0, 1.0, true)
        };
        let b = m.node_body[ch.node as usize];
        if b == NO_BODY {
            continue;
        }
        let bu = b as usize;
        let mass = 1.0 / m.body[bu];
        let centre_end = Endpoint::Riding(b, Vec3::ZERO);
        let up = up_at(planet, s.centre[bu]);
        let h2 = h * h;

        // Twist.
        {
            let q = s.rot[bu];
            let a = q.rotate(ch.up_local);
            let cr = a.cross(up);
            let sin = cr.length();
            let theta = atan2(sin, a.dot(up));
            let mut e = Vec3::ZERO;
            let mut active = false;
            if theta > TILT_DEAD && sin > 1.0e-12 {
                e = e + cr * (theta / sin);
                active = true;
            }
            // Yaw about the up, from the forward axis to the heading, both flattened.
            let f = q.rotate(ch.fwd_local);
            let fp = f - up * f.dot(up);
            let hd = ch.heading - up * ch.heading.dot(up);
            let (fl, hl) = (fp.length(), hd.length());
            if fl > 1.0e-9 && hl > 1.0e-9 {
                let psi = atan2(up.dot(fp.cross(hd)), fp.dot(hd));
                if psi > TILT_DEAD || psi < -TILT_DEAD {
                    e = e + up * psi;
                    active = true;
                }
            }
            if active && twist_k > 0.0 {
                let om = v.ang[bu];
                let mut dth = (e * k_pos - om * k_vel) * h2;
                let mut t = turn_by_inertia(inertia, q, bu, dth) / h2;
                let tl = t.length();
                let cap = ch.dial * ch.cap_twist * cap_k * twist_k;
                if tl > cap {
                    let k = if tl > 0.0 { cap / tl } else { 0.0 };
                    dth = dth * k;
                    t = t * k;
                    capped[c] = true;
                }
                s.rot[bu] = spin(q, dth);
                work += t.dot(om * h + dth * 0.5);
                if let Endpoint::Riding(sb, _) = end {
                    let sbu = sb as usize;
                    let sq = s.rot[sbu];
                    let back = turn_by(m, sq, sbu, t * -1.0) * h2;
                    s.rot[sbu] = spin(sq, back);
                }
            }
        }

        // Hover.
        {
            let centre = s.centre[bu];
            let mut low = Real::INFINITY;
            for i in ch.foot_first..ch.foot_first + ch.foot_count {
                let p = m.end(i).place(m, s.pos, s.centre, s.rot);
                let d = (centre - p).dot(up);
                if d < low {
                    low = d;
                }
            }
            let err = ch.hip - low;
            if err > HOVER_DEAD && hover_k > 0.0 {
                let vu = v.lin[bu].dot(up);
                let mut f = mass * (k_pos * err - k_vel * vu);
                if f < 0.0 {
                    f = 0.0;
                }
                // While rising the legs push only as far as the torso is upright over them: a
                // body on its side is turned first, not thrown up.
                let lean = if ch.state == CHAR_RISING {
                    let c = s.rot[bu].rotate(ch.up_local).dot(up);
                    if c > 0.0 {
                        c
                    } else {
                        0.0
                    }
                } else {
                    1.0
                };
                let cap = ch.dial * ch.cap_hover * hover_k * lean * if ch.state == CHAR_RISING { RISE_HOVER_CAP } else { 1.0 };
                if f > cap {
                    f = cap;
                    capped[c] = true;
                }
                if f > 0.0 {
                    let w_s = end.weight(m, s.rot, up);
                    let rel = v.lin[bu] - end.velocity(m, s.rot, v);
                    apply_correction(s, m, end, centre_end, up, f * h2);
                    work += f * (rel.dot(up) * h + 0.5 * (1.0 / mass + w_s) * f * h2);
                }
            }
        }

        // Push.
        {
            let hd = ch.heading - up * ch.heading.dot(up);
            let hl = hd.length();
            let target = if hl > 1.0e-9 { hd * (ch.speed / hl) } else { Vec3::ZERO };
            let rel = v.lin[bu] - end.velocity(m, s.rot, v);
            let flat = rel - up * rel.dot(up);
            let err = target - flat;
            let el = err.length();
            if push_on && el > SPEED_DEAD {
                let dir = err / el;
                let mut f = mass * el / PUSH_TAU;
                let mut cap = ch.cap_push;
                let grip = sup.mu * sup.load;
                if grip < cap {
                    cap = grip;
                }
                cap *= ch.dial;
                if f > cap {
                    f = cap;
                    capped[c] = true;
                }
                if f > 0.0 {
                    let w_s = end.weight(m, s.rot, dir);
                    apply_correction(s, m, end, centre_end, dir, f * h2);
                    work += f * (flat.dot(dir) * h + 0.5 * (1.0 / mass + w_s) * f * h2);
                }
            }
        }
    }
    work
}

fn turn_by_inertia(inertia: &[Sym3], q: Quat, b: usize, x: Vec3) -> Vec3 {
    q.rotate(inertia[b].mul_vec(q.inv_rotate(x)))
}

/// Gravity at a point, for the standing load before any contact has reported one.
pub fn weight_at(planet: &Option<Planet>, pos: Vec3, mass: Real) -> Real {
    gravity_at(planet, pos).length() * mass
}
