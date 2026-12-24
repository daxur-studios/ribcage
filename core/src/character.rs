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
//! The push counts only while the body moves faster than it was told to: that is a shove. At its cap
//! to get up to speed or to turn back on itself, it is walking (ER 014, 2026-12-24).
//!
//! **Get-up (28.1).** A down character waits `DOWN_STEPS`, then `state` 2 (rising) ramps the hover
//! then the twist with raised caps and no push. Upright within 5° and nearly still it stands again
//! and raises [`crate::event::EVENT_CHARACTER_STOOD`]; past the tilt limit after `RISE_FAIL_STEPS`
//! it goes back to down and waits again. `timer` counts the steps in the current state (standing, it counts a landing's grace down).
//!
//! **Gait (28.2).** A standing character with legs (`add_character_leg`: a hip and a knee joint
//! and a phase offset each) and a set speed runs a phase clock, `phase += speed · dt / stride`.
//! Each leg's stance (first half of its cycle) sweeps the hip from `+hip` to `−hip` with the knee
//! nearly straight; its swing brings the hip forward and the knee through a parabola. The hip
//! target also carries the lean that rotates the torso upright, so a thigh holds its gait angle
//! in the world rather than leaning with the torso. The servos are the joints' own (rate and cap
//! from the gait); the push term moves the body, the legs carry it. A touch-down (the leg's phase
//! crossing the start of its stance) raises [`crate::event::EVENT_FOOTSTEP`], from the clock, so
//! it is deterministic. No progress for [`STUCK_STEPS`] steps below [`STUCK_SHARE`] of the set
//! distance raises [`crate::event::EVENT_CHARACTER_STUCK`] once until the character moves again.
//!
//! **Balance (28.3, the cat).** `set_character_balance` turns on two things. *Level with the
//! ground:* the twist aims the torso's up axis at the normal of the ground under its feet, the
//! hover measures the height along that normal, and the hips do not lean back to the world's up.
//! *Air righting:* while nothing touches the torso or the feet, a twist of at most `air_cap` turns
//! the torso feet-down and takes out its spin. This is the one declared cheat: nothing takes the
//! opposite torque. Airborne, the character counts as standing, so it lands with its legs set.
//!
//! Only `+ − × ÷` and `sqrt`, own `atan2`, ascending order throughout.

use crate::body::NO_BODY;
use crate::island::Island;
use crate::maths::{atan2, Quat, Sym3};
use crate::planet::{gravity_at, up_at, Planet};
use crate::real::{Real, Vec3};
use crate::solver::{apply_correction, Endpoint, Mass, Pose, Vel};
use crate::terrain::Ground;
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
/// Steps after a character with an air twist was last airborne during which it cannot fall (1.5 s):
/// a landing holds the assist at its caps far longer than `CAP_STEPS_FALL`.
pub const LAND_STEPS: u32 = 90;
/// A ground-levelling character's twist: stiffness in N·m per radian per N·m of its twist cap, and
/// damping as a share of the stiffness, seconds.
const LEVEL_STIFF: Real = 4.0;
const LEVEL_DAMP: Real = 0.05;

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
    /// The gait (phase 28.2): legs added so far, each one's hip and knee joint (world joint
    /// numbers; the island's copy holds packed numbers, [`NO_LEG`] for one not in the island) and
    /// its offset in the cycle, `[0, 1)`.
    pub leg_count: u32,
    pub leg_hip: [u32; MAX_LEGS],
    pub leg_knee: [u32; MAX_LEGS],
    /// The ankle hinge of each leg, [`NO_LEG`] for a leg whose foot is fixed to the shin.
    pub leg_ankle: [u32; MAX_LEGS],
    pub leg_offset: [Real; MAX_LEGS],
    /// Hip and knee swing in radians, the distance one whole cycle carries the body in metres
    /// (zero: no gait), the hip and knee servo cap in N·m and the servo rate in rad/s.
    pub gait_hip: Real,
    pub gait_knee: Real,
    pub gait_stride: Real,
    pub gait_cap: Real,
    pub gait_rate: Real,
    /// The clock, `[0, 1)` of a cycle.
    pub phase: Real,
    /// No-progress watch: steps in the window, where it began, and whether the event is sent.
    pub stuck_t: u32,
    pub stuck_x: Vec3,
    pub stuck_on: u32,
    /// Phase 28.3: 1 levels the body with the ground under it rather than the local up.
    pub level_ground: u32,
    /// Phase 28.3: the most torque, N·m, that turns the body feet-down in mid-air (0: none).
    pub air_cap: Real,
    /// Phase 28.5: the downward speed, m/s, that makes a landing hard (0: none watched), the speed
    /// that also hurts the legs (infinite: never) and the fastest downward speed of the fall so far.
    pub landing_speed: Real,
    pub hurt_speed: Real,
    pub fall_peak: Real,
    /// Steps left in which no further landing counts: a limp body folding after the landing is
    /// not a second fall.
    pub landing_hold: u32,
    /// Phase 28.6: [`SEAT_NONE`], [`SEAT_ASKED`] (a seat command waits for the next step),
    /// [`SEAT_SEATED`] or [`SEAT_EJECT`] (an ejection command waits). The seat node and the two
    /// reference nodes it was tied to, the six holding beams, the seat-node speed change in one
    /// step that throws the character out (infinite: only by command) and the seat node's
    /// velocity at the last step before that.
    pub seat_state: u32,
    pub seat_node: u32,
    pub seat_ref: [u32; 2],
    pub seat_beam: [u32; 6],
    pub seat_limit: Real,
    pub seat_vel: Vec3,
}

pub const SEAT_NONE: u32 = 0;
pub const SEAT_ASKED: u32 = 1;
pub const SEAT_SEATED: u32 = 2;
pub const SEAT_EJECT: u32 = 3;

/// Steps after a hard landing in which none counts again: 2 s at 60 Hz **[guess]**.
pub const LANDING_HOLD_STEPS: u32 = 120;

/// Most legs a character can have (a cat's four).
pub const MAX_LEGS: usize = 4;
/// A leg whose joints are not in this island.
pub const NO_LEG: u32 = u32::MAX;
/// Steps in the no-progress window: 2 s at 60 Hz.
pub const STUCK_STEPS: u32 = 120;
/// A character that covered less than this share of the distance its speed asks for over the
/// window is stuck **[guess]**.
pub const STUCK_SHARE: Real = 0.25;
/// Below this speed command the legs stand and the clock stops, m/s.
pub const GAIT_MIN_SPEED: Real = 0.05;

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
        (s.foot_first..s.foot_first + s.foot_count).all(|i| i < n && self.node_alive(i))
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
        if !(foot_first..last).all(|i| self.node_alive(i)) {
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
            leg_count: 0,
            leg_hip: [NO_LEG; MAX_LEGS],
            leg_knee: [NO_LEG; MAX_LEGS],
            leg_ankle: [NO_LEG; MAX_LEGS],
            leg_offset: [0.0; MAX_LEGS],
            gait_hip: 0.0,
            gait_knee: 0.0,
            gait_stride: 0.0,
            gait_cap: 0.0,
            gait_rate: 0.0,
            phase: 0.0,
            stuck_t: 0,
            stuck_x: Vec3::ZERO,
            stuck_on: 0,
            level_ground: 0,
            air_cap: 0.0,
            landing_speed: 0.0,
            hurt_speed: Real::INFINITY,
            fall_peak: 0.0,
            landing_hold: 0,
            seat_state: SEAT_NONE,
            seat_node: 0,
            seat_ref: [0; 2],
            seat_beam: [0; 6],
            seat_limit: Real::INFINITY,
            seat_vel: Vec3::ZERO,
        });
        self.characters_used = true;
        Some(self.chars.len() as u32 - 1)
    }

    /// Sets a character's gait: the hip and knee swing (radians, not negative), the stride (metres
    /// a whole cycle carries the body, above zero), the servo cap (N·m, not negative) and rate
    /// (rad/s, above zero). `false` and nothing changed for an unknown character or a bad number.
    pub fn set_character_gait(&mut self, c: u32, hip: Real, knee: Real, stride: Real, cap: Real, rate: Real) -> bool {
        if c as usize >= self.chars.len() || ![hip, knee, stride, cap, rate].iter().all(|x| x.is_finite()) {
            return false;
        }
        if hip < 0.0 || knee < 0.0 || !(stride > 0.0) || cap < 0.0 || !(rate > 0.0) {
            return false;
        }
        let s = &mut self.chars[c as usize];
        s.gait_hip = hip;
        s.gait_knee = knee;
        s.gait_stride = stride;
        s.gait_cap = cap;
        s.gait_rate = rate;
        true
    }

    /// Sets how a character balances (phase 28.3): `level_ground` to stand level with the slope
    /// under it, and `air_cap` the torque (N·m, not negative, 0 for none) that rights it in mid-air.
    /// `false` and nothing changed for an unknown character or a bad number.
    pub fn set_character_balance(&mut self, c: u32, level_ground: bool, air_cap: Real) -> bool {
        if c as usize >= self.chars.len() || !air_cap.is_finite() || air_cap < 0.0 {
            return false;
        }
        let s = &mut self.chars[c as usize];
        s.level_ground = u32::from(level_ground);
        s.air_cap = air_cap;
        true
    }

    /// Sets what a hard landing does (phase 28.5): a fall that reaches `landing_speed` m/s (0: none
    /// watched) and then loses over half of it sends one `EVENT_HARD_LANDING`; one that reached
    /// `hurt_speed` (above zero, infinite never) also hurts every hurtable leg joint. `false` and
    /// nothing changed for an unknown character or a bad number.
    pub fn set_character_damage(&mut self, c: u32, landing_speed: Real, hurt_speed: Real) -> bool {
        if c as usize >= self.chars.len() || !landing_speed.is_finite() || landing_speed < 0.0 || !(hurt_speed > 0.0) {
            return false;
        }
        let s = &mut self.chars[c as usize];
        s.landing_speed = landing_speed;
        s.hurt_speed = hurt_speed;
        s.fall_peak = 0.0;
        s.landing_hold = 0;
        true
    }

    /// Adds a leg to a character's gait: its hip and knee hinges, an ankle hinge or none, and its offset in the cycle
    /// (`[0, 1)`; the other leg of a pair is at 0.5). `false` and nothing changed for an unknown
    /// character or joint, a joint that is not a hinge, the same joint twice, a bad offset, or a
    /// fifth leg.
    pub fn add_character_leg(&mut self, c: u32, hip: u32, knee: u32, ankle: Option<u32>, offset: Real) -> bool {
        if c as usize >= self.chars.len() || hip == knee || hip >= self.joint_count() || knee >= self.joint_count() {
            return false;
        }
        if self.joint_kind[hip as usize] != crate::joint::JOINT_HINGE || self.joint_kind[knee as usize] != crate::joint::JOINT_HINGE {
            return false;
        }
        if !(offset >= 0.0 && offset < 1.0) {
            return false;
        }
        if let Some(a) = ankle {
            if a == hip || a == knee || a >= self.joint_count() || self.joint_kind[a as usize] != crate::joint::JOINT_HINGE {
                return false;
            }
        }
        let s = &mut self.chars[c as usize];
        let k = s.leg_count as usize;
        if k >= MAX_LEGS {
            return false;
        }
        s.leg_hip[k] = hip;
        s.leg_knee[k] = knee;
        s.leg_ankle[k] = ankle.unwrap_or(NO_LEG);
        s.leg_offset[k] = offset;
        s.leg_count += 1;
        true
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
    /// The ground's unit normal under the feet, for torso levelling and slope walking; zero when
    /// not asked for or no foot is on the ground.
    pub normal: Vec3,
    /// Nothing touches the torso or the feet (only worked out for a character that rights itself).
    pub airborne: bool,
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
        if sup.airborne && ch.air_cap > 0.0 && ch.dial > 0.0 {
            work += right_in_air(s, m, v, ch, inertia, planet, h);
            continue;
        }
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
        // What the body levels with: the local up, or the ground under its feet.
        let level = if ch.level_ground != 0 && sup.normal.length() > 0.5 { sup.normal } else { up };
        let slope = if ch.leg_count > 0 && ch.gait_stride > 0.0 && ch.state == CHAR_STANDING && sup.normal.dot(up) >= 0.65 {
            slope_mix(up.cross(sup.normal).length())
        } else {
            0.0
        };

        // Twist.
        {
            let q = s.rot[bu];
            let a = q.rotate(ch.up_local);
            let cr = a.cross(level);
            let sin = cr.length();
            let theta = atan2(sin, a.dot(level));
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
                if ch.level_ground != 0 {
                    // The torso is a small part of the whole cat, so the plain law (scaled to the
                    // torso's inertia) cannot roll it off one side's paws. A stiffer spring-damper in
                    // newton metres, taken implicitly so the torso alone stays stable.
                    let stiff = LEVEL_STIFF * ch.cap_twist;
                    let damp = stiff * LEVEL_DAMP;
                    let want = e * stiff - om * damp;
                    let len = want.length();
                    if len > 0.0 {
                        let n = want / len;
                        let along = n.dot(turn_by_inertia(inertia, q, bu, n));
                        dth = want * (h2 / (along + damp * h + stiff * h2));
                    }
                }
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
            // The lowest foot: the one on the ground, not a swinging one (phase 28.2).
            // A character with no legs (the capsule) keeps its nearest foot, as before.
            let walker = ch.leg_count > 0;
            // Walking, only the legs in stance count, when the feet are an equal run per leg in
            // leg order: uphill the trailing foot is lower, and standing at its height would
            // leave the leading leg too long to plant.
            let per = if walker && ch.speed > GAIT_MIN_SPEED && ch.state == CHAR_STANDING && ch.foot_count % ch.leg_count == 0 {
                ch.foot_count / ch.leg_count
            } else {
                0
            };
            let mut low = if walker { Real::NEG_INFINITY } else { Real::INFINITY };
            let mut stance = Real::NEG_INFINITY;
            for i in ch.foot_first..ch.foot_first + ch.foot_count {
                let p = m.end(i).place(m, s.pos, s.centre, s.rot);
                let d = (centre - p).dot(level);
                if (walker && d > low) || (!walker && d < low) {
                    low = d;
                }
                if per > 0 && leg_phase(ch.phase, ch.leg_offset[((i - ch.foot_first) / per) as usize]) < 0.5 && d > stance {
                    stance = d;
                }
            }
            if stance > Real::NEG_INFINITY {
                low = stance;
            }
            // Leave room for the bent stance leg. Holding the full straight-leg height
            // while the foot is descending would kick the walker off the ramp.
            let crouch = if ch.level_ground == 0 { 0.08 * slope } else { 0.0 };
            let err = ch.hip * (1.0 - crouch) - low;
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
            let mut err = target - flat;
            if slope > 0.0 && ch.speed > GAIT_MIN_SPEED {
                // Resist sideways drift, letting the legs handle part of the load along
                // the stride (more uphill than downhill). Still subject to grip below.
                let n = sup.normal;
                let downhill = n - up * n.dot(up);
                let travel = target / ch.speed;
                let along = downhill.dot(travel);
                let bias = if along < 0.0 { 0.75 } else { 0.35 };
                let correction = downhill - travel * (along * bias);
                err = err - correction * (PUSH_TAU * gravity_at(planet, s.centre[bu]).length() * slope);
            }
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
                    // Only a shove knocks down (see the module notes).
                    capped[c] |= flat.length() > ch.speed;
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

/// One substep of the mid-air righting twist (phase 28.3): the up axis toward the local up and the
/// spin taken out, capped at `air_cap`, with no opposite torque anywhere (the declared cheat).
/// Returns the work it did, joules.
fn right_in_air(s: &mut Pose, m: &Mass, v: &Vel, ch: &CharSpec, inertia: &[Sym3], planet: &Option<Planet>, h: Real) -> Real {
    let b = m.node_body[ch.node as usize];
    if b == NO_BODY {
        return 0.0;
    }
    let bu = b as usize;
    let q = s.rot[bu];
    let up = up_at(planet, s.centre[bu]);
    let a = q.rotate(ch.up_local);
    let cr = a.cross(up);
    let sin = cr.length();
    let theta = atan2(sin, a.dot(up));
    // Exactly upside down there is no one way round: roll about the forward axis.
    let e = if sin > 1.0e-6 {
        cr * (theta / sin)
    } else if a.dot(up) < 0.0 {
        q.rotate(ch.fwd_local) * theta
    } else {
        Vec3::ZERO
    };
    let omega = 2.0 * crate::maths::PI * NATURAL_HZ;
    let h2 = h * h;
    let om = v.ang[bu];
    let mut dth = (e * (omega * omega) - om * (2.0 * DAMPING_RATIO * omega)) * h2;
    let mut t = turn_by_inertia(inertia, q, bu, dth) / h2;
    let tl = t.length();
    let cap = ch.dial * ch.air_cap;
    if tl > cap {
        let k = if tl > 0.0 { cap / tl } else { 0.0 };
        dth = dth * k;
        t = t * k;
    }
    s.rot[bu] = spin(q, dth);
    t.dot(om * h + dth * 0.5)
}

fn turn_by_inertia(inertia: &[Sym3], q: Quat, b: usize, x: Vec3) -> Vec3 {
    q.rotate(inertia[b].mul_vec(q.inv_rotate(x)))
}

/// The most a hip servo aims at, radians (the joint's own limits sit inside it).
pub const LEAN_MAX: Real = 1.4;

/// For every leg of every character, how far its torso leans about the leg's hip axis, radians,
/// the sign that makes `gait angle + lean` the hip target that holds the thigh at the gait angle
/// in the world. `ends` are the packed joints' six nodes, `pos` the packed node places.
#[allow(clippy::too_many_arguments)]
pub fn hip_leans(
    chars: &[CharSpec],
    ends: &[[u32; 6]],
    pos: &[Vec3],
    node_body: &[u32],
    body_rot: &[Quat],
    body_centre: &[Vec3],
    planet: &Option<Planet>,
) -> Vec<[Real; MAX_LEGS]> {
    chars
        .iter()
        .map(|ch| {
            let mut out = [0.0; MAX_LEGS];
            let b = node_body[ch.node as usize];
            if b == NO_BODY || ch.leg_count == 0 {
                return out;
            }
            if ch.level_ground != 0 {
                return out;
            }
            let bu = b as usize;
            let up = up_at(planet, body_centre[bu]);
            let a = body_rot[bu].rotate(ch.up_local);
            let cr = a.cross(up);
            let sin = cr.length();
            if !(sin > 1.0e-12) {
                return out;
            }
            let e = cr * (atan2(sin, a.dot(up)) / sin);
            for k in 0..ch.leg_count as usize {
                if ch.leg_hip[k] == NO_LEG {
                    continue;
                }
                let n = ends[ch.leg_hip[k] as usize];
                let ax = pos[n[1] as usize] - pos[n[0] as usize];
                let al = ax.length();
                if al > 0.0 {
                    out[k] = e.dot(ax / al);
                }
            }
            out
        })
        .collect()
}

/// Share of the knee swing a leg keeps bent while it stands on the ground.
pub const KNEE_STANCE: Real = 0.1;

/// Where a leg's hip and knee aim at cycle position `p` in `[0, 1)`: the first half is stance
/// (the hip runs from forward to back as the body passes over the foot, the knee nearly
/// straight), the second half swing (the thigh comes forward early, quickly at first, and the
/// knee lifts the foot clear: parabolas, no trigonometry). Positive hip is forward, positive knee
/// bends the shin back.
pub fn leg_angles(hip_amp: Real, knee_amp: Real, p: Real) -> (Real, Real) {
    if p < 0.5 {
        (hip_amp * (1.0 - 4.0 * p), knee_amp * KNEE_STANCE)
    } else {
        let s = (p - 0.5) * 2.0;
        let hip = hip_amp * (1.0 - 2.0 * (1.0 - s) * (1.0 - s));
        (hip, knee_amp * (KNEE_STANCE + (1.0 - KNEE_STANCE) * 4.0 * s * (1.0 - s)))
    }
}

/// A leg's position in the cycle: the clock plus its offset, wrapped.
pub fn leg_phase(phase: Real, offset: Real) -> Real {
    let p = phase + offset;
    if p >= 1.0 {
        p - 1.0
    } else {
        p
    }
}

/// An ankle's servo cap as a share of the hip and knee cap. Small, so the ground turns a standing
/// foot to lie flat on it **[guess]**.
pub const ANKLE_SHARE: Real = 0.05;
/// How far an ankle lifts the toe while its leg swings, radians **[guess]**.
pub const TOE_LIFT: Real = 0.3;
/// The most an ankle aims at, radians.
pub const ANKLE_MAX: Real = 1.2;

/// Where an ankle aims: the foot level in the world (the thigh holds `hip`, the shin is `knee`
/// behind it), the toe lifted through the swing. Positive points the toe down.
pub fn ankle_angle(hip: Real, knee: Real, p: Real) -> Real {
    let lift = if p < 0.5 {
        0.0
    } else {
        let s = (p - 0.5) * 2.0;
        TOE_LIFT * 4.0 * s * (1.0 - s)
    };
    (hip - knee - lift).clamp(-ANKLE_MAX, ANKLE_MAX)
}

/// Blend from the original gait to the shorter slope stroke by about ten degrees.
fn slope_mix(grade: Real) -> Real {
    ((grade - 0.01) / 0.17).clamp(0.0, 1.0)
}

/// A two-link leg in its hinge plane. Aim for a short, level stroke along the slope in
/// stance. In swing, bring the foot back over the same track with clearance in the middle.
/// The cat's front knees bend the other way, as given by the hinge axes.
fn slope_angles(isl: &Island, ground: Ground, ch: &CharSpec, k: usize, walking: bool, flat: (Real, Real, Real)) -> (Real, Real, Real) {
    let (h, j, a) = (ch.leg_hip[k], ch.leg_knee[k], ch.leg_ankle[k]);
    if h == NO_LEG || j == NO_LEG || ch.foot_count % ch.leg_count != 0 {
        return flat;
    }
    let axis = |joint: u32| {
        let ends = isl.joint_ends[joint as usize];
        let (l, r) = (isl.pos[ends[0] as usize], isl.pos[ends[1] as usize]);
        ((l + r) * 0.5, r - l)
    };
    let (hip, across) = axis(h);
    let (knee, bend) = axis(j);
    let per = (ch.foot_count / ch.leg_count) as usize;
    let first = ch.foot_first as usize + k * per;
    let foot = isl.pos[first..first + per].iter().fold(Vec3::ZERO, |s, &p| s + p) / per as Real;
    let end = if a == NO_LEG { foot } else { axis(a).0 };
    let thigh = (knee - hip).length();
    let shin = (end - knee).length();
    let reach = thigh + shin;
    let up = up_at(&isl.planet, hip);
    let plane = ground.plane_at(foot);
    let n = plane.normal;
    let forward = up.cross(across);
    let grade = up.cross(n).length();
    if grade < 0.01 || n.dot(up) < 0.65 || plane.distance(foot) > 0.65 * reach
        || forward.length() < 1.0e-6 || thigh.min(shin) < 1.0e-6 {
        return flat;
    }
    let f = forward / forward.length();
    let pitch = atan2(-n.dot(f), n.dot(up));
    // A levelling torso already pitches the legs to the slope. Upright walkers
    // need the knee on the uphill side to bend a little further.
    let body = isl.node_body[ch.node as usize] as usize;
    let side = up.cross(f);
    let dh = if ch.level_ground != 0 { 0.0 } else { (hip - isl.body_centre[body]).dot(side) * n.dot(side) };
    let p = leg_phase(ch.phase, ch.leg_offset[k]);
    let swing = ((p - 0.5) * 2.0).max(0.0);
    let arc = 4.0 * swing * (1.0 - swing);
    let lift = if !walking { 0.0 } else if a == NO_LEG { arc } else { arc * arc };
    let stroke = if !walking { 0.0 } else if p < 0.5 { 1.0 - 4.0 * p } else { 2.0 * swing - 1.0 };
    let span = if a == NO_LEG { 0.33 } else { 0.36 };
    let along = stroke * (0.25 * ch.gait_stride).min(span * reach)
        + if ch.level_ground != 0 { 0.0 } else { 0.4 * reach * n.dot(f) };
    // Keep some bend in the downhill knee even at full extension across the hill.
    let depth = (0.93 - 0.17 * lift) * reach + dh - 0.7 * dh.abs();
    let cos_k = ((depth * depth + along * along - thigh * thigh - shin * shin) / (2.0 * thigh * shin)).clamp(-1.0, 1.0);
    let sin_k = (1.0 - cos_k * cos_k).sqrt();
    let sign = if across.dot(bend) > 0.0 { -1.0 } else { 1.0 };
    let knee = atan2(sin_k, cos_k);
    let leg = atan2(along, depth) + sign * atan2(shin * sin_k, thigh + shin * cos_k);
    let hip = if ch.level_ground != 0 { leg } else { leg + pitch };
    // The walkers' neutral sole rises 2 cm over 21 cm from heel to toe.
    let sole = if per == 4 { 0.095 } else { 0.0 };
    let ankle = (leg - sign * knee + sole - 0.15 * lift).clamp(-ANKLE_MAX, ANKLE_MAX);
    let mix = slope_mix(grade);
    (flat.0 + mix * (hip - flat.0), flat.1 + mix * (knee - flat.1), flat.2 + mix * (ankle - flat.2))
}

/// Sets the servo of every leg joint of a standing or rising character, once per step, in the
/// island's joint specs (the world's own settings are untouched). A character that is down or at
/// dial zero leaves its leg joints as the world has them (free, unless the game drives them).
pub fn drive_legs(isl: &mut Island, ground: Option<Ground>) {
    let lean = hip_leans(&isl.chars, &isl.joint_ends, &isl.pos, &isl.node_body, &isl.body_rot, &isl.body_centre, &isl.planet);
    for (c, ch) in isl.chars.iter().enumerate() {
        if ch.leg_count == 0 || !(ch.gait_stride > 0.0) || ch.dial <= 0.0 {
            continue;
        }
        if ch.state != CHAR_STANDING && ch.state != CHAR_RISING {
            continue;
        }
        let walking = ch.state == CHAR_STANDING && ch.speed > GAIT_MIN_SPEED;
        for k in 0..ch.leg_count as usize {
            let flat = if walking {
                let p = leg_phase(ch.phase, ch.leg_offset[k]);
                let (hip, knee) = leg_angles(ch.gait_hip, ch.gait_knee, p);
                (hip, knee, ankle_angle(hip, knee, p))
            } else {
                (0.0, 0.0, 0.0)
            };
            let (hip, knee, ankle) = match ground {
                Some(g) if ch.state == CHAR_STANDING && isl.node_body[ch.node as usize] != NO_BODY => slope_angles(isl, g, ch, k, walking, flat),
                _ => flat,
            };
            // The hip aims in the world, not in the torso: a leaning torso swings the thigh back
            // by as much, so the legs stay under the body instead of leaning with it.
            let hip = (hip + lean[c][k]).clamp(-LEAN_MAX, LEAN_MAX);
            let cap = ch.gait_cap * ch.dial;
            for (j, target, cap) in [(ch.leg_hip[k], hip, cap), (ch.leg_knee[k], knee, cap), (ch.leg_ankle[k], ankle, cap * ANKLE_SHARE)] {
                if j == NO_LEG {
                    continue;
                }
                let sp = &mut isl.joint_spec[j as usize];
                sp.mode = crate::joint::JOINT_SERVO;
                sp.target = target;
                sp.rate = ch.gait_rate;
                // A hurt joint keeps only its share of the servo (phase 28.5): the leg limps.
                sp.cap = if sp.hurt { cap * sp.hurt_weak } else { cap };
            }
        }
    }
}

/// The clock after one step of `dt` seconds, and which legs touched down in it (their position
/// in the cycle wrapped past zero). The clock runs only while the character stands and is told to
/// move.
pub fn advance_clock(ch: &CharSpec, dt: Real) -> (Real, [bool; MAX_LEGS]) {
    let mut down = [false; MAX_LEGS];
    if ch.leg_count == 0 || !(ch.gait_stride > 0.0) || ch.state != CHAR_STANDING || ch.dial <= 0.0 || !(ch.speed > GAIT_MIN_SPEED) {
        return (ch.phase, down);
    }
    let mut next = ch.phase + ch.speed * dt / ch.gait_stride;
    while next >= 1.0 {
        next -= 1.0;
    }
    for k in 0..ch.leg_count as usize {
        let before = leg_phase(ch.phase, ch.leg_offset[k]);
        let after = leg_phase(next, ch.leg_offset[k]);
        down[k] = after < before;
    }
    (next, down)
}

/// Gravity at a point, for the standing load before any contact has reported one.
pub fn weight_at(planet: &Option<Planet>, pos: Vec3, mass: Real) -> Real {
    gravity_at(planet, pos).length() * mass
}
