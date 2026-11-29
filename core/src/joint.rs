//! Hinges, joint limits, servos and rotors (plan 005, phase 5.5).
//!
//! A joint is six nodes, three per side: two on the hinge axis and one reference node off it.
//! Side A is `[a0, a1, ra]`, side B is `[b0, b1, rb]`, stored in that order. Each node is whatever
//! it is at the start of the step: a loose node, a pinned node, or a node riding a rigid body, so
//! one joint type connects two bodies, a body and live nodes, or two live lattices, all through
//! the one kernel ([`crate::solver::Endpoint`], layout rule 6). The arrays are flat, one per field,
//! on the world (rule 3), addressed by a stable `u32` index (joints are only ever added).
//!
//! **Hinge.** Two zero-length point constraints, `a0` with `b0` and `a1` with `b1`, each a
//! [`crate::solver::solve_distance`] with rest length zero and zero compliance. They leave one
//! freedom: the turn about the axis.
//!
//! **Angle.** The axis is `u = (a1 − a0) / |a1 − a0|`. Each side's reference arm is its reference
//! node's offset from its first axis node with the part along `u` removed:
//! `p_A = (ra − a0)⊥`, `p_B = (rb − b0)⊥`. The raw angle is `atan2(u · (p_A × p_B), p_A · p_B)`, the
//! turn from A's arm to B's about `u` (the core's own [`crate::maths::atan2`]); the joint angle
//! `φ` is that minus the raw angle when the joint was added, wrapped to `(−π, π]`. So the build
//! pose is angle zero.
//!
//! **Angular correction (limits and drives).** `φ` depends only on the two arms, so its gradient
//! is a couple on each side: `+t_B / L_B` at `rb` and `−t_B / L_B` at `b0`, `−t_A / L_A` at `ra` and
//! `+t_A / L_A` at `a0`, with `t = u × p / |p|` and `L = |p|`. An XPBD step on `C` is
//! `Δλ = −C / ((w_ra + w_a0) / L_A² + (w_rb + w_b0) / L_B²)` (each `w` the kernel's weight of that
//! end along its tangent), applied as two calls of the kernel. The pushes on each side sum to zero
//! force, and the two sides' torques about the axis are equal and opposite, so a drive inside a
//! free assembly keeps its linear and angular momentum. `Δλ / h²` is the torque in newton-metres.
//!
//! **Limit.** One-sided and hard: only when `φ < min` (correct to `min`) or `φ > max` (to `max`),
//! uncapped, after the drive, so the limit wins. `−π ≤ min ≤ 0 ≤ max ≤ π`; `min = −π` and
//! `max = π` together mean no limit.
//!
//! **Servo.** Each substep it aims at `φ₀ + clamp(wrap(target − φ₀), ±rate · h)`, `φ₀` being the
//! angle at the substep's start, so the angle moves toward the target at no more than `rate` and
//! there is no wound-up error when it is held back. **Rotor**: the same on speed, aiming at
//! `φ₀ + speed · h`. Both corrections are capped: `|Δλ| ≤ τ_max · h²`, so the drive torque never
//! exceeds `τ_max` in any substep. A drive is a constraint with a force cap, not a spring, so it
//! stores nothing; stalled against a larger load it gives exactly `τ_max`, a constant torque about
//! a fixed axis, which does work only while the angle moves.
//!
//! **Lock (plan 014, phase 14.1).** A locked joint is held at its lock angle (the angle when it was
//! locked) by the same angular correction, two-sided and with zero compliance, in place of the
//! drive (a locked joint's drive does nothing). Its corrections over a substep's passes are summed
//! and clamped to `±τ_break · h²`, as a drive's are to its cap, so the lock never gives more than
//! its break torque. A substep in which the clamp binds is one whose load needs more than
//! `τ_break`: the lock breaks there, holds no more for the rest of the step, and the step reports
//! it (an [`crate::event::EVENT_JOINT_BROKEN`] in the island's events), then the joint goes free:
//! unlocked, mode [`JOINT_FREE`], its limits kept. An infinite break torque never breaks. The lock
//! is a constraint, not a spring, so it stores nothing and does work only while the angle moves,
//! which it does not while it holds.
//!
//! **Trigger.** A joint whose angle changes by more than [`JOINT_MOVE_EPS`] over a step marks the
//! segments of `a0` and `b0` as triggered (`World::seg_triggered`), cleared at the start of each
//! step. Phase 5.8 reads it to wake sleeping segments; nothing here reads it.
//!
//! Only add, subtract, multiply, divide and square root on `Real`, plus the core's own `atan2`,
//! in ascending joint order (determinism list).

use crate::maths::{atan2, Quat, PI, TAU};
use crate::real::{Real, Vec3};
use crate::solver::{apply_correction, solve_distance, Endpoint, Mass, Pose};
use crate::world::World;

/// Joint drive mode: no drive (a free hinge, with its limit if it has one).
pub const JOINT_FREE: u32 = 0;
/// Joint drive mode: a servo, toward a target angle at a capped rate.
pub const JOINT_SERVO: u32 = 1;
/// Joint drive mode: a rotor, at a target angular speed.
pub const JOINT_ROTOR: u32 = 2;

/// A joint whose angle changes by more than this over one step, in radians, is moving and marks
/// its segments as triggered: 1e-4 rad per step is 0.006 rad/s at 60 Hz, a third of a degree a
/// second. **[assumption]** for phase 5.8 to tune.
pub const JOINT_MOVE_EPS: Real = 1.0e-4;

/// Wraps an angle in `(−3π, 3π)` to `(−π, π]`.
#[inline(always)]
pub fn wrap(x: Real) -> Real {
    if x > PI {
        x - TAU
    } else if x <= -PI {
        x + TAU
    } else {
        x
    }
}

/// What the angular correction needs: the angle and each side's tangent and arm length.
#[derive(Clone, Copy, Debug)]
pub struct JointGeom {
    /// `φ`, wrapped to `(−π, π]`, zero at the pose the joint was added in.
    pub angle: Real,
    pub tan_a: Vec3,
    pub tan_b: Vec3,
    pub lever_a: Real,
    pub lever_b: Real,
}

/// Raw angle and arms from six positions (`[a0, a1, ra, b0, b1, rb]`). `None` when the axis or an
/// arm has no length (a degenerate joint does nothing that step).
pub fn measure(p: [Vec3; 6], zero: Real) -> Option<JointGeom> {
    let axis = p[1] - p[0];
    let al = axis.length();
    if !(al > 0.0) {
        return None;
    }
    let u = axis / al;
    let da = p[2] - p[0];
    let pa = da - u * u.dot(da);
    let db = p[5] - p[3];
    let pb = db - u * u.dot(db);
    let (la, lb) = (pa.length(), pb.length());
    if !(la > 0.0 && lb > 0.0) {
        return None;
    }
    let raw = atan2(u.dot(pa.cross(pb)), pa.dot(pb));
    Some(JointGeom {
        angle: wrap(raw - zero),
        tan_a: u.cross(pa) / la,
        tan_b: u.cross(pb) / lb,
        lever_a: la,
        lever_b: lb,
    })
}

/// [`measure`] at the ends' current places.
#[inline(always)]
pub fn geometry(
    m: &Mass,
    pos: &[Vec3],
    centre: &[Vec3],
    rot: &[Quat],
    e: &[Endpoint; 6],
    zero: Real,
) -> Option<JointGeom> {
    measure(e.map(|x| x.place(m, pos, centre, rot)), zero)
}

/// One angular correction of `C` (radians) with `Δλ` clamped to `[lo, hi]`, through the kernel.
/// Returns `Δλ` and whether the clamp bound (the unclamped `Δλ` lay outside `[lo, hi]`).
fn turn_joint(
    s: &mut Pose,
    m: &Mass,
    e: &[Endpoint; 6],
    g: &JointGeom,
    c: Real,
    lo: Real,
    hi: Real,
) -> (Real, bool) {
    let wa = e[2].weight(m, s.rot, g.tan_a) + e[0].weight(m, s.rot, g.tan_a);
    let wb = e[5].weight(m, s.rot, g.tan_b) + e[3].weight(m, s.rot, g.tan_b);
    let denom = wa / (g.lever_a * g.lever_a) + wb / (g.lever_b * g.lever_b);
    if !(denom > 0.0) {
        return (0.0, false);
    }
    let mut dl = -c / denom;
    let mut bound = false;
    if dl > hi {
        dl = hi;
        bound = true;
    } else if dl < lo {
        dl = lo;
        bound = true;
    }
    // Side B: rb along +t_B, b0 along −t_B. Side A: ra along −t_A, a0 along +t_A.
    apply_correction(s, m, e[3], e[5], g.tan_b, dl / g.lever_b);
    apply_correction(s, m, e[2], e[0], g.tan_a, dl / g.lever_a);
    (dl, bound)
}

/// One joint's settings, as packed into an island.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct JointSpec {
    pub mode: u32,
    pub min: Real,
    pub max: Real,
    pub target: Real,
    pub rate: Real,
    pub cap: Real,
    pub zero: Real,
    /// Locked (phase 14.1): held at `lock_angle` up to `lock_break` newton-metres.
    pub locked: bool,
    pub lock_angle: Real,
    pub lock_break: Real,
}

/// What [`solve_joint`] did in one substep.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct JointOut {
    /// The drive's torque, or the lock's while it holds, newton-metres (zero with neither).
    pub torque: Real,
    /// The lock reached its break torque in this substep.
    pub broke: bool,
}

/// Passes over one joint per substep. One pass leaves a body side short: the angular push turns a
/// body about its centre, which moves its axis nodes off the axis, and the hinge points then pull
/// part of the turn back (a lattice side does not do this, its nodes being independent). A few
/// local passes converge it: see ER 005, phase 5.5, for the measured effect of each count.
pub const JOINT_PASSES: u32 = 8;

/// Passes over a locked joint per substep (phase 14.1). The same shortfall as [`JOINT_PASSES`]
/// leaves a body side's lock short in proportion to its load, about 0.87 of the error kept per
/// pass on a 400 kg arm: at 8 passes 1.2° under 1.125 MN·m, at 16 0.27°, at 32 0.028°, at 64
/// 4e-4°. 32 holds J2's 0.5° with a wide margin and costs only locked joints. See ER 014.
pub const LOCK_PASSES: u32 = 32;

/// Solves one joint in a substep: [`JOINT_PASSES`] ([`LOCK_PASSES`] locked) passes of the two
/// hinge points, then the lock or the drive, then the limit. The lock's or drive's corrections over the passes are summed
/// and the sum is clamped to `±τ · h²` (`τ` the break torque or the cap), so its torque over the
/// substep never exceeds it. `phi0` is the angle at the substep's start (NaN if it could not be
/// measured: no drive). `locked` says whether the lock holds in this substep (it is off for the
/// rest of a step once it broke). Returns the lock's or drive's torque in newton-metres and
/// whether the lock's clamp bound (the lock breaks).
pub fn solve_joint(
    s: &mut Pose,
    m: &Mass,
    e: &[Endpoint; 6],
    j: &JointSpec,
    phi0: Real,
    locked: bool,
    h: Real,
) -> JointOut {
    let driven = !locked && j.mode != JOINT_FREE && j.cap > 0.0 && phi0.is_finite();
    let aim = if locked {
        j.lock_angle
    } else if j.mode == JOINT_SERVO {
        let step = j.rate * h;
        let mut d = wrap(j.target - phi0);
        if d > step {
            d = step;
        } else if d < -step {
            d = -step;
        }
        phi0 + d
    } else {
        phi0 + j.target * h
    };
    let limited = j.min > -PI || j.max < PI;
    let cap = if locked { j.lock_break } else { j.cap } * (h * h);
    let mut total: Real = 0.0;
    let mut broke = false;
    let passes = if locked { LOCK_PASSES } else { JOINT_PASSES };
    for _ in 0..passes {
        let mut rest: Real = 0.0;
        solve_distance(s, m, e[0], e[3], &mut rest, Real::INFINITY, 0.0, h);
        rest = 0.0;
        solve_distance(s, m, e[1], e[4], &mut rest, Real::INFINITY, 0.0, h);
        if (driven || locked) && !broke {
            if let Some(g) = geometry(m, s.pos, s.centre, s.rot, e, j.zero) {
                let (dl, bound) =
                    turn_joint(s, m, e, &g, wrap(g.angle - aim), -cap - total, cap - total);
                total += dl;
                // A lock whose clamp binds breaks at once: what it gave in this substep stays
                // (no more than its break torque), and it pushes no more.
                broke = locked && bound;
            }
        }
        if limited {
            if let Some(g) = geometry(m, s.pos, s.centre, s.rot, e, j.zero) {
                if g.angle < j.min {
                    turn_joint(
                        s,
                        m,
                        e,
                        &g,
                        g.angle - j.min,
                        Real::NEG_INFINITY,
                        Real::INFINITY,
                    );
                } else if g.angle > j.max {
                    turn_joint(
                        s,
                        m,
                        e,
                        &g,
                        g.angle - j.max,
                        Real::NEG_INFINITY,
                        Real::INFINITY,
                    );
                }
            }
        }
    }
    JointOut {
        torque: total / (h * h),
        broke,
    }
}

impl World {
    pub fn joint_count(&self) -> u32 {
        self.joint_mode.len() as u32
    }

    /// Whether all six of a joint's nodes are the live nodes it was made on.
    pub fn joint_nodes_live(&self, j: usize) -> bool {
        (0..6).all(|k| {
            let i = self.joint_nodes[j][k];
            self.node_alive(i) && self.node_gen[i as usize] == self.joint_gen[j][k]
        })
    }

    /// Adds a joint on `nodes = [a0, a1, ra, b0, b1, rb]` with limits `min` and `max` (radians from
    /// the current pose) and no drive. Returns its index, or `None` and changes nothing when a
    /// node is not live, a side repeats a node, the sides share a node, the limits are not
    /// `−π ≤ min ≤ 0 ≤ max ≤ π`, or the axis or a reference arm has no length now.
    pub fn add_joint(&mut self, nodes: [u32; 6], min: Real, max: Real) -> Option<u32> {
        let n = self.node_count();
        if nodes.iter().any(|&i| i >= n || !self.node_alive(i)) {
            return None;
        }
        for x in 0..6 {
            for y in (x + 1)..6 {
                if nodes[x] == nodes[y] {
                    return None;
                }
            }
        }
        if !(min >= -PI && min <= 0.0 && max >= 0.0 && max <= PI) {
            return None;
        }
        let body = self.node_body[nodes[0] as usize];
        if body != crate::body::NO_BODY && nodes.iter().all(|&i| self.node_body[i as usize] == body)
        {
            return None;
        }
        let zero = measure(nodes.map(|i| self.pos[i as usize]), 0.0)?.angle;
        self.joint_nodes.push(nodes);
        self.collide.ids_stale = true;
        self.joint_gen
            .push(nodes.map(|i| self.node_gen[i as usize]));
        self.joint_mode.push(JOINT_FREE);
        self.joint_min.push(min);
        self.joint_max.push(max);
        self.joint_target.push(0.0);
        self.joint_rate.push(0.0);
        self.joint_cap.push(0.0);
        self.joint_zero.push(zero);
        self.joint_angle.push(0.0);
        self.joint_torque.push(0.0);
        self.joint_peak.push(0.0);
        self.joint_locked.push(false);
        self.joint_lock_angle.push(0.0);
        self.joint_lock_break.push(0.0);
        self.joint_broken.push(false);
        Some(self.joint_count() - 1)
    }

    /// Sets a joint's drive: `mode` [`JOINT_FREE`], [`JOINT_SERVO`] (target angle in `[−π, π]`
    /// from the build pose, `rate` in rad/s) or [`JOINT_ROTOR`] (target speed in rad/s), with a
    /// torque cap in newton-metres. Returns `false` and changes nothing for an unknown joint or
    /// mode, a non-finite number, a negative rate or cap, or a servo target outside `[−π, π]`.
    pub fn set_joint_target(
        &mut self,
        j: u32,
        mode: u32,
        target: Real,
        rate: Real,
        cap: Real,
    ) -> bool {
        if j >= self.joint_count() || mode > JOINT_ROTOR {
            return false;
        }
        if !(target.is_finite() && rate.is_finite() && cap.is_finite()) || rate < 0.0 || cap < 0.0 {
            return false;
        }
        if mode == JOINT_SERVO && !(-PI..=PI).contains(&target) {
            return false;
        }
        let u = j as usize;
        self.joint_mode[u] = mode;
        self.joint_target[u] = target;
        self.joint_rate[u] = rate;
        self.joint_cap[u] = cap;
        true
    }

    /// A joint's settings.
    pub fn joint_spec(&self, j: usize) -> JointSpec {
        JointSpec {
            mode: self.joint_mode[j],
            min: self.joint_min[j],
            max: self.joint_max[j],
            target: self.joint_target[j],
            rate: self.joint_rate[j],
            cap: self.joint_cap[j],
            zero: self.joint_zero[j],
            locked: self.joint_locked[j],
            lock_angle: self.joint_lock_angle[j],
            lock_break: self.joint_lock_break[j],
        }
    }

    /// Locks a joint at its current angle with a break torque in newton-metres (above zero; an
    /// infinite one never breaks), or unlocks it (`lock` false, `break_torque` ignored). Locking
    /// clears the joint's broken flag; a relock takes the angle the joint has now. Returns `false`
    /// and changes nothing for an unknown joint, a break torque that is not above zero (NaN
    /// included), a joint whose nodes are not all the live nodes it was made on, or one whose
    /// angle cannot be measured now.
    pub fn set_joint_lock(&mut self, j: u32, lock: bool, break_torque: Real) -> bool {
        if j >= self.joint_count() {
            return false;
        }
        let u = j as usize;
        if !lock {
            self.joint_locks_used = true;
            self.joint_locked[u] = false;
            return true;
        }
        if !(break_torque > 0.0) || !self.joint_nodes_live(u) {
            return false;
        }
        let nodes = self.joint_nodes[u];
        let Some(g) = measure(nodes.map(|i| self.pos[i as usize]), self.joint_zero[u]) else {
            return false;
        };
        self.joint_locks_used = true;
        self.joint_locked[u] = true;
        self.joint_lock_angle[u] = g.angle;
        self.joint_lock_break[u] = break_torque;
        self.joint_broken[u] = false;
        true
    }

    /// A lock that reached its break torque in the last step lets go: unlocked, drive free (limits
    /// kept), flagged broken.
    pub(crate) fn joint_lock_broke(&mut self, j: usize) {
        self.joint_locked[j] = false;
        self.joint_broken[j] = true;
        self.joint_mode[j] = JOINT_FREE;
        self.joint_cap[j] = 0.0;
    }

    /// Start of a step with joints: no segment is triggered yet and no drive has pushed.
    pub(crate) fn joints_begin_step(&mut self) {
        let segs = self.segment_count() as usize;
        self.seg_triggered.clear();
        self.seg_triggered.resize(segs, false);
        for t in self.joint_torque.iter_mut() {
            *t = 0.0;
        }
        for t in self.joint_peak.iter_mut() {
            *t = 0.0;
        }
    }

    /// Marks the segments of a moving joint's two first axis nodes as triggered.
    pub(crate) fn joint_moved(&mut self, j: usize) {
        for k in [0, 3] {
            let s = self.node_segment[self.joint_nodes[j][k] as usize];
            if s != crate::segment::NO_SEGMENT && (s as usize) < self.seg_triggered.len() {
                self.seg_triggered[s as usize] = true;
            }
        }
    }
}
