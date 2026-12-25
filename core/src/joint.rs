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
//! is a couple on each side: `+t_B / L_B` at `rb` and `−t_B / L_B` at its foot on B's axis,
//! `−t_A / L_A` at `ra` and `+t_A / L_A` at its foot on A's, with `t = u × p / |p|` and `L = |p|`. An XPBD step on `C` is
//! `Δλ = −C / ((w_ra + w_qa) / L_A² + (w_rb + w_qb) / L_B²)` (`qa` and `qb` the feet, each `w` the kernel's weight of that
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
//! **Slider (plan 014, phase 14.2).** The same six nodes and arrays, kind [`JOINT_SLIDER`]. A's
//! axis `a0 → a1` is the line of travel; B's two axis nodes `b0` and `b1` lie on it. Each pass:
//! 1. **On the line.** For `b0`, then `b1`: the foot of the node on A's line,
//!    `q = a0 + t (a1 − a0)` with `t = u · (b − a0) / |a1 − a0|`, as a kernel end
//!    ([`crate::solver::craft_end`]: the exact riding point when A is one body, else the
//!    [`crate::solver::Endpoint::Point`] between `a0` and `a1`), joined to the node by a
//!    zero-length point constraint. The push is perpendicular to the line, so travel is free.
//! 2. **No twist.** The hinge angle about the line held at zero by the angular correction above,
//!    two-sided and uncapped.
//! 3. **Along the line.** The slide position is `x = u · (b0 − a0) − x_build`, metres, zero at the
//!    build pose. Corrections along `u` between `b0`'s foot and `b0`, `Δλ = −C / (w_q + w_b0)`:
//!    the spring first (XPBD, `C = x − rest`, compliance `1 / k`, its `λ` carried over the passes
//!    of the substep, as a carried beam's), then the lock or the drive (summed `Δλ` clamped to
//!    `±F · h²` as a hinge's: a servo aims at `x₀ + clamp(target − x₀, ±rate · h)`, no wrap), then
//!    the hard one-sided limits, so the limit wins. `min ≤ 0 ≤ max`, infinite for no limit. A
//!    locked slider's spring is off (the lock holds the position by itself).
//!
//! Every push is a pair of equal and opposite pushes through the kernel, so a slider inside a free
//! assembly keeps its linear momentum, and its angular to the kernel's first order. The damper is
//! one more XPBD push along the line, after the spring: `C = x − x₀` (the travel since the
//! substep's start) with compliance `h / c`, its `λ` carried, so it gives `c · v` at convergence,
//! implicitly, and nothing while the slide is still. A spring solved this way also decays by
//! itself, at `ω² h / 2` (implicit Euler, as a beam does), so the measured decay is that plus
//! `c / 2m`. `Δλ / h²` is the drive's or lock's force in newtons. A slider's "angle" outputs
//! (`World::joint_angle`, `joint_torque`, the lock position and break value) are metres and
//! newtons.
//!
//! Only add, subtract, multiply, divide and square root on `Real`, plus the core's own `atan2`,
//! in ascending joint order (determinism list).

use crate::maths::{atan2, Quat, PI, TAU};
use crate::real::{Real, Vec3};
use crate::solver::{apply_correction, craft_end, solve_distance, Endpoint, Mass, Pose};
use crate::world::World;

/// Joint kind: a hinge (one turn about the axis).
pub const JOINT_HINGE: u32 = 0;
/// Joint kind: a slider (one travel along A's axis, phase 14.2).
pub const JOINT_SLIDER: u32 = 1;

/// Joint kind: a wheel unit (plan 014, phase 14.9): a wheel hung on a suspension line with a
/// steering servo, one body and one joint per corner.
pub const JOINT_UNIT: u32 = 2;

/// A slider's `b0` and `b1` must lie within this distance of A's line when it is added, metres.
pub const SLIDER_LINE_EPS: Real = 1.0e-6;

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
#[allow(clippy::too_many_arguments)]
fn turn_joint(
    s: &mut Pose,
    m: &Mass,
    packed: &[u32; 6],
    e: &[Endpoint; 6],
    g: &JointGeom,
    c: Real,
    lo: Real,
    hi: Real,
) -> (Real, bool) {
    let ends = twist_pivots(s, m, packed, e).unwrap_or([e[0], e[2], e[3], e[5]]);
    turn_pair(s, m, ends, g, c, lo, hi)
}

/// [`turn_joint`]'s couple with its pivots given: `ends = [pivot_a, ra, pivot_b, rb]`. A hinge and
/// a slider pivot on the reference nodes' feet on each axis, so each arm is square to the line and
/// the couple turns about the line alone. Pivoting on `a0` and `b0` left a torque across the line
/// wherever a reference node sits along it. The two sides' cancelled at angle zero only, so a
/// free craft with folded legs spun itself up (ER 014, 2026-12-24).
#[allow(clippy::too_many_arguments)]
#[inline(always)]
pub(crate) fn turn_pair(
    s: &mut Pose,
    m: &Mass,
    ends: [Endpoint; 4],
    g: &JointGeom,
    c: Real,
    lo: Real,
    hi: Real,
) -> (Real, bool) {
    let [pa, ra, pb, rb] = ends;
    let wa = ra.weight(m, s.rot, g.tan_a) + pa.weight(m, s.rot, g.tan_a);
    let wb = rb.weight(m, s.rot, g.tan_b) + pb.weight(m, s.rot, g.tan_b);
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
    // Side B: rb along +t_B, its pivot along −t_B. Side A: ra along −t_A, its pivot along +t_A.
    apply_correction(s, m, pb, rb, g.tan_b, dl / g.lever_b);
    apply_correction(s, m, ra, pa, g.tan_a, dl / g.lever_a);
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
    /// [`JOINT_HINGE`] or [`JOINT_SLIDER`]; the rest is the slider's (zero for a hinge): build
    /// offset along the line, spring rate N/m, damper N·s/m, spring rest position m.
    pub kind: u32,
    pub slide_zero: Real,
    pub stiffness: Real,
    pub damping: Real,
    pub spring_rest: Real,
    /// A wheel unit's (phase 14.9; default for the rest): suspension travel limits in metres, spin
    /// target in rad/s and torque cap in N·m, the hub load in newtons that breaks it, and whether
    /// it already has (a dead unit pushes nothing).
    pub slide_min: Real,
    pub slide_max: Real,
    pub spin_target: Real,
    pub spin_cap: Real,
    pub unit_break: Real,
    pub dead: bool,
    /// A hinge's pin-force threshold in newtons (plan 028, phase 28.4): a mean pin force over a
    /// step above it tears the joint apart. Infinite never does.
    pub pin_break: Real,
    /// Damage (plan 028, phase 28.5): whether the joint can be hurt, the mean pin force that hurts
    /// it, how far its limits widen when it is, the share of its servo cap it keeps, and whether
    /// it is hurt now.
    pub hurtable: bool,
    pub hurt_force: Real,
    pub hurt_widen: Real,
    pub hurt_weak: Real,
    pub hurt: bool,
}

/// What [`solve_joint`] did in one substep.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct JointOut {
    /// The drive's torque, or the lock's while it holds, newton-metres (zero with neither).
    pub torque: Real,
    /// The lock reached its break torque in this substep.
    pub broke: bool,
    /// The two pin points' corrections over the passes, summed as vectors: this over `h²` is the
    /// pin force in newtons. Zero for a hinge with no pin threshold, and for other kinds.
    pub push: Vec3,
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
    packed: &[u32; 6],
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
    let weighed = j.pin_break < Real::INFINITY || (j.hurtable && !j.hurt && j.hurt_force < Real::INFINITY);
    let mut push = Vec3::ZERO;
    for _ in 0..passes {
        for (a, b) in [(e[0], e[3]), (e[1], e[4])] {
            // The pin's direction, read before the correction closes the gap along it.
            let gap = if weighed {
                b.place(m, s.pos, s.centre, s.rot) - a.place(m, s.pos, s.centre, s.rot)
            } else {
                Vec3::ZERO
            };
            let mut rest: Real = 0.0;
            let (dl, _) = solve_distance(s, m, a, b, &mut rest, Real::INFINITY, 0.0, h);
            let len = gap.length();
            if len > 0.0 {
                push = push + gap / len * dl;
            }
        }
        if (driven || locked) && !broke {
            if let Some(g) = geometry(m, s.pos, s.centre, s.rot, e, j.zero) {
                let (dl, bound) =
                    turn_joint(s, m, packed, e, &g, wrap(g.angle - aim), -cap - total, cap - total);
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
                        packed,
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
                        packed,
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
        push,
    }
}

/// A slider's position from six positions: `u · (b0 − a0) − slide_zero`, `None` when A's axis has
/// no length.
pub fn slide_position(p: [Vec3; 6], slide_zero: Real) -> Option<Real> {
    let axis = p[1] - p[0];
    let al = axis.length();
    if !(al > 0.0) {
        return None;
    }
    Some((axis / al).dot(p[3] - p[0]) - slide_zero)
}

/// Where a slider's node `b` (packed) meets A's line now: its foot as a kernel end, the line's
/// unit direction, and the node's distance along it from `a0`. `None` when the axis has no length.
#[inline(always)]
fn foot(s: &Pose, m: &Mass, packed: &[u32; 6], e: &[Endpoint; 6], k: usize) -> Option<(Endpoint, Vec3, Real)> {
    let a0 = e[0].place(m, s.pos, s.centre, s.rot);
    let axis = e[1].place(m, s.pos, s.centre, s.rot) - a0;
    let al = axis.length();
    if !(al > 0.0) {
        return None;
    }
    let u = axis / al;
    let along = u.dot(e[k].place(m, s.pos, s.centre, s.rot) - a0);
    Some((craft_end(m, (packed[0], packed[1], along / al)), u, along))
}

/// A hinge's or slider's twist pivots: `ra`'s foot on A's line and `rb`'s on B's (`b0 → b1`), as kernel
/// ends, with `ra` and `rb`: `[pivot_a, ra, pivot_b, rb]`. `None` when an axis has no length.
#[inline(always)]
fn twist_pivots(s: &Pose, m: &Mass, packed: &[u32; 6], e: &[Endpoint; 6]) -> Option<[Endpoint; 4]> {
    let p = e.map(|x| x.place(m, s.pos, s.centre, s.rot));
    let (axa, axb) = (p[1] - p[0], p[4] - p[3]);
    let (la2, lb2) = (axa.length_squared(), axb.length_squared());
    if !(la2 > 0.0 && lb2 > 0.0) {
        return None;
    }
    let ta = axa.dot(p[2] - p[0]) / la2;
    let tb = axb.dot(p[5] - p[3]) / lb2;
    Some([
        craft_end(m, (packed[0], packed[1], ta)),
        e[2],
        craft_end(m, (packed[3], packed[4], tb)),
        e[5],
    ])
}

/// One push along the line between `b0`'s foot `q` and `b0`: `Δλ = −c / w` clamped to `[lo, hi]`
/// (or the XPBD spring's when `alpha` is above zero, `λ` carried). Returns `Δλ` and whether the
/// clamp bound.
#[allow(clippy::too_many_arguments)]
#[inline(always)]
pub(crate) fn slide_push(
    s: &mut Pose,
    m: &Mass,
    a0: Endpoint,
    a1: Endpoint,
    q: Endpoint,
    b: Endpoint,
    u: Vec3,
    c: Real,
    alpha: Real,
    lambda: Real,
    lo: Real,
    hi: Real,
) -> (Real, bool) {
    let w = q.weight(m, s.rot, u) + b.weight(m, s.rot, u);
    if !(w + alpha > 0.0) {
        return (0.0, false);
    }
    let mut dl = -(c + alpha * lambda) / (w + alpha);
    let mut bound = false;
    if dl > hi {
        dl = hi;
        bound = true;
    } else if dl < lo {
        dl = lo;
        bound = true;
    }
    // `b` sits off the line by the residual `d = b − q`, so the push along `u` would turn the pair
    // by `d × u · Δλ`. The slide's true gradient also pushes `a1` by `+d / |axis|` and `a0` by the
    // opposite, which turns it back: applied as one more correction between the axis ends.
    let d = b.place(m, s.pos, s.centre, s.rot) - q.place(m, s.pos, s.centre, s.rot);
    let dlen = d.length();
    apply_correction(s, m, q, b, u, dl);
    if dlen > 0.0 {
        let al = (a1.place(m, s.pos, s.centre, s.rot) - a0.place(m, s.pos, s.centre, s.rot)).length();
        if al > 0.0 {
            apply_correction(s, m, a0, a1, d / dlen, dl * dlen / al);
        }
    }
    (dl, bound)
}

/// Solves one slider in a substep (see the module notes): [`JOINT_PASSES`] ([`LOCK_PASSES`]
/// locked) passes of the line, the twist, the spring, the lock or drive, and the limits. `packed`
/// are the joint's packed node indices (for the feet), `x0` the slide position at the substep's
/// start (NaN: no drive). Returns the drive's or lock's force in newtons and whether the lock's
/// clamp bound (the lock breaks).
#[allow(clippy::too_many_arguments)]
pub fn solve_slider(
    s: &mut Pose,
    m: &Mass,
    packed: &[u32; 6],
    e: &[Endpoint; 6],
    j: &JointSpec,
    x0: Real,
    locked: bool,
    h: Real,
) -> JointOut {
    let driven = !locked && j.mode == JOINT_SERVO && j.cap > 0.0 && x0.is_finite();
    let aim = if locked {
        j.lock_angle
    } else {
        let step = j.rate * h;
        let mut d = j.target - x0;
        if d > step {
            d = step;
        } else if d < -step {
            d = -step;
        }
        x0 + d
    };
    let spring = !locked && j.stiffness > 0.0;
    let alpha = if spring { 1.0 / (j.stiffness * (h * h)) } else { 0.0 };
    // The damper as a constraint on the substep's travel: `C = x − x₀` with compliance `h / c`,
    // so its force is `c · (x − x₀) / h` at convergence, implicit, and zero when the slide is still.
    let damped = !locked && j.damping > 0.0 && x0.is_finite();
    let alpha_d = if damped { 1.0 / (j.damping * h) } else { 0.0 };
    let mut lambda_d: Real = 0.0;
    let cap = if locked { j.lock_break } else { j.cap } * (h * h);
    let (inf, ninf) = (Real::INFINITY, Real::NEG_INFINITY);
    let mut total: Real = 0.0;
    let mut lambda: Real = 0.0;
    let mut broke = false;
    let passes = if locked { LOCK_PASSES } else { JOINT_PASSES };
    for _ in 0..passes {
        for k in [3, 4] {
            if let Some((q, _, _)) = foot(s, m, packed, e, k) {
                let mut rest: Real = 0.0;
                solve_distance(s, m, q, e[k], &mut rest, inf, 0.0, h);
            }
        }
        if let Some(ends) = twist_pivots(s, m, packed, e) {
            if let Some(g) = geometry(m, s.pos, s.centre, s.rot, e, j.zero) {
                turn_pair(s, m, ends, &g, g.angle, ninf, inf);
            }
        }
        if spring {
            if let Some((q, u, along)) = foot(s, m, packed, e, 3) {
                let c = along - j.slide_zero - j.spring_rest;
                let (dl, _) = slide_push(s, m, e[0], e[1], q, e[3], u, c, alpha, lambda, ninf, inf);
                lambda += dl;
            }
        }
        if damped {
            if let Some((q, u, along)) = foot(s, m, packed, e, 3) {
                let c = along - j.slide_zero - x0;
                let (dl, _) = slide_push(s, m, e[0], e[1], q, e[3], u, c, alpha_d, lambda_d, ninf, inf);
                lambda_d += dl;
            }
        }
        if (driven || locked) && !broke {
            if let Some((q, u, along)) = foot(s, m, packed, e, 3) {
                let c = along - j.slide_zero - aim;
                let (dl, bound) =
                    slide_push(s, m, e[0], e[1], q, e[3], u, c, 0.0, 0.0, -cap - total, cap - total);
                total += dl;
                broke = locked && bound;
            }
        }
        if j.min > ninf || j.max < inf {
            if let Some((q, u, along)) = foot(s, m, packed, e, 3) {
                let x = along - j.slide_zero;
                if x < j.min {
                    slide_push(s, m, e[0], e[1], q, e[3], u, x - j.min, 0.0, 0.0, ninf, inf);
                } else if x > j.max {
                    slide_push(s, m, e[0], e[1], q, e[3], u, x - j.max, 0.0, 0.0, ninf, inf);
                }
            }
        }
    }
    JointOut {
        torque: total / (h * h),
        broke,
        push: Vec3::ZERO,
    }
}

/// Passes over a wheel unit per substep (phase 14.9). A unit is one body on one joint, so it
/// settles in fewer passes than a chain of three hinges and sliders did; the count is the cost
/// lever for J8 and is set from the measured step time (ER 014).
pub const UNIT_PASSES: u32 = 1;

/// A wheel unit's axle: the spin about `b0 → b1` of `rb` against `a0 → a1`, raw (no build zero).
/// `None` when the axle or an arm has no length.
fn spin_geometry(p: [Vec3; 6]) -> Option<JointGeom> {
    let axle = p[4] - p[3];
    let bl = axle.length();
    if !(bl > 0.0) {
        return None;
    }
    let w = axle / bl;
    let da = p[1] - p[0];
    let pa = da - w * w.dot(da);
    let db = p[5] - p[3];
    let pb = db - w * w.dot(db);
    let (la, lb) = (pa.length(), pb.length());
    if !(la > 0.0 && lb > 0.0) {
        return None;
    }
    Some(JointGeom {
        angle: atan2(w.dot(pa.cross(pb)), pa.dot(pb)),
        tan_a: w.cross(pa) / la,
        tan_b: w.cross(pb) / lb,
        lever_a: la,
        lever_b: lb,
    })
}

/// A wheel unit's three readings from six positions: steering angle (from the build pose), slide
/// position of the hub (the axle's midpoint) along the strut line, and spin angle. NaN for one that
/// cannot be measured.
pub fn unit_measure(p: [Vec3; 6], zero: Real, slide_zero: Real) -> [Real; 3] {
    let steer = measure([p[0], p[1], p[2], p[3], p[4], p[4]], zero).map_or(Real::NAN, |g| g.angle);
    let hub = (p[3] + p[4]) * 0.5;
    let slide = slide_position([p[0], p[1], p[2], hub, p[4], p[5]], slide_zero).unwrap_or(Real::NAN);
    let spin = spin_geometry(p).map_or(Real::NAN, |g| g.angle);
    [steer, slide, spin]
}

/// The hub's foot on the strut line as a kernel end, the line's direction, and the hub's distance
/// along it from `a0`. `None` when the strut has no length.
#[inline(always)]
fn hub_foot(s: &Pose, m: &Mass, packed: &[u32; 6], e: &[Endpoint; 6], hub: Endpoint) -> Option<(Endpoint, Vec3, Real)> {
    let a0 = e[0].place(m, s.pos, s.centre, s.rot);
    let axis = e[1].place(m, s.pos, s.centre, s.rot) - a0;
    let al = axis.length();
    if !(al > 0.0) {
        return None;
    }
    let u = axis / al;
    let along = u.dot(hub.place(m, s.pos, s.centre, s.rot) - a0);
    Some((craft_end(m, (packed[0], packed[1], along / al)), u, along))
}

/// Solves one wheel unit in a substep (phase 14.9). The wheel body hangs on the chassis' strut
/// line `a0 → a1` by its hub, the midpoint of the axle `b0 → b1`: the hub is held on the line, the
/// axle square to it, the hub's travel sprung, damped and limited, the steering angle (the axle
/// about the line against `ra`) driven by a servo, and the spin about the axle driven or braked.
/// `x0 = [steer, slide, spin]` at the substep's start (NaN: that drive is off). Returns the
/// steering torque, the push that held the hub on the line and at its stops, and whether that broke
/// the unit. `spent` is the step's push before this substep, and `budget` (`j.unit_break · h²` for
/// each of the step's substeps) is the most their sum may reach. So the unit breaks on its mean load
/// over the step, and a push one substep gives and the next takes back does not count.
pub fn solve_unit(
    s: &mut Pose,
    m: &Mass,
    packed: &[u32; 6],
    e: &[Endpoint; 6],
    j: &JointSpec,
    x0: [Real; 3],
    spent: Vec3,
    budget: Real,
    h: Real,
) -> JointOut {
    let (inf, ninf) = (Real::INFINITY, Real::NEG_INFINITY);
    let [steer0, slide0, spin0] = x0;
    let hub = craft_end(m, (packed[3], packed[4], 0.5));
    let steer_ends = [e[0], e[1], e[2], e[3], e[4], e[4]];
    let driven = j.mode != JOINT_FREE && j.cap > 0.0 && steer0.is_finite();
    let aim = if !driven {
        0.0
    } else {
        let step = j.rate * h;
        let mut d = wrap(j.target - steer0);
        if d > step {
            d = step;
        } else if d < -step {
            d = -step;
        }
        steer0 + d
    };
    let limited = j.min > -PI || j.max < PI;
    let cap = j.cap * (h * h);
    let spring = j.stiffness > 0.0;
    let alpha = if spring { 1.0 / (j.stiffness * (h * h)) } else { 0.0 };
    let damped = j.damping > 0.0 && slide0.is_finite();
    let alpha_d = if damped { 1.0 / (j.damping * h) } else { 0.0 };
    let stops = j.slide_min > ninf || j.slide_max < inf;
    let spinning = j.spin_cap > 0.0 && spin0.is_finite();
    let spin_aim = spin0 + j.spin_target * h;
    let spin_cap = j.spin_cap * (h * h);
    let (mut total, mut spin_total) = (0.0 as Real, 0.0 as Real);
    let mut load = spent;
    let mut broke = false;
    let (mut lambda, mut lambda_d) = (0.0 as Real, 0.0 as Real);
    for _ in 0..UNIT_PASSES {
        // The hub on the line.
        let Some((q, u, along)) = hub_foot(s, m, packed, e, hub) else {
            break;
        };
        // Pulled in no further than the budget allows: past it the unit lets go at once, having
        // given no more than its rating over the step.
        let d = hub.place(m, s.pos, s.centre, s.rot) - q.place(m, s.pos, s.centre, s.rot);
        let len = d.length();
        if len > 0.0 {
            let w = q.weight(m, s.rot, d / len) + hub.weight(m, s.rot, d / len);
            if w > 0.0 {
                let mut dl = -len / w;
                let n = d / len;
                if (load + n * dl).length() > budget {
                    // Where the push along `-n` meets the budget: |load - n·x| = budget, x >= 0.
                    let (b, c) = (load.dot(n), load.dot(load) - budget * budget);
                    let root = b * b - c;
                    let x = if root > 0.0 { b + root.sqrt() } else { 0.0 };
                    dl = if x <= 0.0 {
                        0.0
                    } else if x < -dl {
                        -x
                    } else {
                        dl
                    };
                    broke = true;
                }
                apply_correction(s, m, q, hub, n, dl);
                load = load + n * dl;
            }
        }
        if broke {
            break;
        }
        // The axle square to the line: a couple on the two axes' cosine.
        {
            let p = [e[0], e[1], e[3], e[4]].map(|x| x.place(m, s.pos, s.centre, s.rot));
            let (ua, wb) = (p[1] - p[0], p[3] - p[2]);
            let (al, bl) = (ua.length(), wb.length());
            if al > 0.0 && bl > 0.0 {
                let (ua, wb) = (ua / al, wb / bl);
                let c = ua.dot(wb);
                let na = wb - ua * c;
                let nb = ua - wb * c;
                let (nal, nbl) = (na.length(), nb.length());
                if nal > 0.0 && nbl > 0.0 {
                    let g = JointGeom {
                        angle: c,
                        tan_a: na / -nal,
                        tan_b: nb / nbl,
                        lever_a: al,
                        lever_b: bl,
                    };
                    turn_pair(s, m, [e[0], e[1], e[3], e[4]], &g, c, ninf, inf);
                }
            }
        }
        // The suspension.
        if spring {
            let c = along - j.slide_zero - j.spring_rest;
            let (dl, _) = slide_push(s, m, e[0], e[1], q, hub, u, c, alpha, lambda, ninf, inf);
            lambda += dl;
        }
        if damped {
            let c = along - j.slide_zero - slide0;
            let (dl, _) = slide_push(s, m, e[0], e[1], q, hub, u, c, alpha_d, lambda_d, ninf, inf);
            lambda_d += dl;
        }
        if stops {
            let x = along - j.slide_zero;
            let (lo, hi) = (j.slide_min, j.slide_max);
            if x < lo {
                let (dl, _) = slide_push(s, m, e[0], e[1], q, hub, u, x - lo, 0.0, 0.0, ninf, inf);
                load = load + u * dl;
            } else if x > hi {
                let (dl, _) = slide_push(s, m, e[0], e[1], q, hub, u, x - hi, 0.0, 0.0, ninf, inf);
                load = load + u * dl;
            }
        }
        // The steering servo and its limits.
        if driven || limited {
            if let Some(g) = geometry(m, s.pos, s.centre, s.rot, &steer_ends, j.zero) {
                let ends = [e[0], e[2], e[3], e[4]];
                if driven {
                    let (dl, _) = turn_pair(s, m, ends, &g, wrap(g.angle - aim), -cap - total, cap - total);
                    total += dl;
                }
                if limited {
                    if let Some(g) = geometry(m, s.pos, s.centre, s.rot, &steer_ends, j.zero) {
                        if g.angle < j.min {
                            turn_pair(s, m, ends, &g, g.angle - j.min, ninf, inf);
                        } else if g.angle > j.max {
                            turn_pair(s, m, ends, &g, g.angle - j.max, ninf, inf);
                        }
                    }
                }
            }
        }
        // The spin: a rotor or a brake.
        if spinning {
            let p = e.map(|x| x.place(m, s.pos, s.centre, s.rot));
            if let Some(g) = spin_geometry(p) {
                let (dl, _) = turn_pair(
                    s,
                    m,
                    [e[0], e[1], e[3], e[5]],
                    &g,
                    wrap(g.angle - spin_aim),
                    -spin_cap - spin_total,
                    spin_cap - spin_total,
                );
                spin_total += dl;
            }
        }
    }
    JointOut {
        torque: total / (h * h),
        broke: broke || load.length() > budget,
        push: load - spent,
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
        self.joint_kind.push(JOINT_HINGE);
        self.joint_slide_zero.push(0.0);
        self.joint_stiffness.push(0.0);
        self.joint_damping.push(0.0);
        self.joint_spring_rest.push(0.0);
        self.joint_slide_min.push(Real::NEG_INFINITY);
        self.joint_slide_max.push(Real::INFINITY);
        self.joint_spin_target.push(0.0);
        self.joint_spin_cap.push(0.0);
        self.joint_unit_break.push(Real::INFINITY);
        self.joint_dead.push(false);
        self.joint_pin_break.push(Real::INFINITY);
        self.joint_hurt_force.push(Real::INFINITY);
        self.joint_hurt_widen.push(0.0);
        self.joint_hurt_weak.push(0.0);
        self.joint_hurtable.push(false);
        self.joint_hurt.push(false);
        Some(self.joint_count() - 1)
    }

    /// Adds a slider (phase 14.2) on `nodes = [a0, a1, ra, b0, b1, rb]`: travel along A's line
    /// `a0 → a1`, limits `min` and `max` in metres from the current pose (`min ≤ 0 ≤ max`,
    /// infinite for none), no spring, damper or drive. Returns its index, or `None` and changes
    /// nothing when [`World::add_joint`] would refuse the nodes, a limit is NaN or on the wrong
    /// side of zero, `b0` and `b1` are the same place, or either lies further than
    /// [`SLIDER_LINE_EPS`] from A's line.
    pub fn add_slider(&mut self, nodes: [u32; 6], min: Real, max: Real) -> Option<u32> {
        if !(min <= 0.0 && max >= 0.0) {
            return None;
        }
        let n = self.node_count();
        if nodes.iter().any(|&i| i >= n || !self.node_alive(i)) {
            return None;
        }
        let p = nodes.map(|i| self.pos[i as usize]);
        let axis = p[1] - p[0];
        let al = axis.length();
        if !(al > 0.0) || !((p[4] - p[3]).length() > 0.0) {
            return None;
        }
        let u = axis / al;
        for k in [3, 4] {
            let d = p[k] - p[0];
            let off = d - u * u.dot(d);
            if !(off.length() <= SLIDER_LINE_EPS) {
                return None;
            }
        }
        let j = self.add_joint(nodes, -PI, PI)? as usize;
        self.joint_min[j] = min;
        self.joint_max[j] = max;
        self.joint_kind[j] = JOINT_SLIDER;
        self.joint_slide_zero[j] = u.dot(p[3] - p[0]);
        self.joint_sliders_used = true;
        Some(j as u32)
    }

    /// Sets a slider's spring rate `k` (N/m), damper `c` (N·s/m) and spring rest position `rest`
    /// (metres from the build pose). Returns `false` and changes nothing for an unknown joint, a
    /// hinge, a negative or non-finite number.
    pub fn set_slider_spring(&mut self, j: u32, k: Real, c: Real, rest: Real) -> bool {
        if j >= self.joint_count() || self.joint_kind[j as usize] != JOINT_SLIDER {
            return false;
        }
        if !(k.is_finite() && c.is_finite() && rest.is_finite()) || k < 0.0 || c < 0.0 {
            return false;
        }
        let u = j as usize;
        self.joint_stiffness[u] = k;
        self.joint_damping[u] = c;
        self.joint_spring_rest[u] = rest;
        true
    }

    /// Sets a joint's drive: `mode` [`JOINT_FREE`], [`JOINT_SERVO`] (target angle in `[−π, π]`
    /// from the build pose, `rate` in rad/s) or [`JOINT_ROTOR`] (target speed in rad/s), with a
    /// torque cap in newton-metres. A slider takes free or servo only, the target a position in
    /// metres from the build pose, the rate in m/s and the cap in newtons. Returns `false` and changes nothing for an unknown joint or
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
        let slider = self.joint_kind[j as usize] == JOINT_SLIDER;
        if (slider || self.joint_kind[j as usize] == JOINT_UNIT) && mode == JOINT_ROTOR {
            return false;
        }
        if !slider && mode == JOINT_SERVO && !(-PI..=PI).contains(&target) {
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
        // A hurt hinge's limits are wider and its servo weaker (plan 028, phase 28.5).
        let hurt = self.joint_hurt[j];
        let (lo, hi, weak) = if hurt {
            (self.joint_min[j] - self.joint_hurt_widen[j], self.joint_max[j] + self.joint_hurt_widen[j], self.joint_hurt_weak[j])
        } else {
            (self.joint_min[j], self.joint_max[j], 1.0)
        };
        JointSpec {
            mode: self.joint_mode[j],
            min: lo,
            max: hi,
            target: self.joint_target[j],
            rate: self.joint_rate[j],
            cap: self.joint_cap[j] * weak,
            zero: self.joint_zero[j],
            locked: self.joint_locked[j],
            lock_angle: self.joint_lock_angle[j],
            lock_break: self.joint_lock_break[j],
            kind: self.joint_kind[j],
            slide_zero: self.joint_slide_zero[j],
            stiffness: self.joint_stiffness[j],
            damping: self.joint_damping[j],
            spring_rest: self.joint_spring_rest[j],
            slide_min: self.joint_slide_min[j],
            slide_max: self.joint_slide_max[j],
            spin_target: self.joint_spin_target[j],
            spin_cap: self.joint_spin_cap[j],
            unit_break: self.joint_unit_break[j],
            dead: self.joint_dead[j],
            pin_break: self.joint_pin_break[j],
            hurtable: self.joint_hurtable[j],
            hurt_force: self.joint_hurt_force[j],
            hurt_widen: self.joint_hurt_widen[j],
            hurt_weak: self.joint_hurt_weak[j],
            hurt,
        }
    }

    /// Makes a hinge hurtable (plan 028, phase 28.5): a mean pin force over a step above `force`
    /// (above zero; infinite means only a hard landing hurts it), or a hard landing of its
    /// character, hurts it. A hurt hinge's limits widen by `widen` radians (not negative) and its
    /// servo keeps `weak` of its cap, `[0, 1]`. Returns `false` and changes nothing for an unknown
    /// joint, a slider or wheel unit, a dead joint, or a number out of range (NaN included).
    pub fn set_joint_hurt(&mut self, j: u32, force: Real, widen: Real, weak: Real) -> bool {
        if j >= self.joint_count() || !(force > 0.0) || !widen.is_finite() || widen < 0.0 || !(0.0..=1.0).contains(&weak) {
            return false;
        }
        let u = j as usize;
        if self.joint_kind[u] != JOINT_HINGE || self.joint_dead[u] {
            return false;
        }
        self.joint_hurts_used = true;
        self.joint_hurtable[u] = true;
        self.joint_hurt_force[u] = force;
        self.joint_hurt_widen[u] = widen;
        self.joint_hurt_weak[u] = weak;
        true
    }

    /// A hinge that was hurt in the last step.
    pub(crate) fn joint_hurt_now(&mut self, j: usize) {
        self.joint_hurt[j] = true;
    }

    /// Sets a hinge's pin-force threshold in newtons (above zero; infinite never breaks).
    /// Returns `false` and changes nothing for an unknown joint, a slider or wheel unit, a joint
    /// already dead, or a force that is not above zero (NaN included).
    pub fn set_joint_pin_break(&mut self, j: u32, force: Real) -> bool {
        if j >= self.joint_count() || !(force > 0.0) {
            return false;
        }
        let u = j as usize;
        if self.joint_kind[u] != JOINT_HINGE || self.joint_dead[u] {
            return false;
        }
        self.joint_pins_used = true;
        self.joint_pin_break[u] = force;
        true
    }

    /// A pin that passed its threshold in the last step: the joint is dead, as a broken wheel
    /// unit is, and the next split check sees its two sides apart.
    pub(crate) fn joint_pin_broke(&mut self, j: usize) {
        self.joint_dead[j] = true;
        self.joint_locked[j] = false;
        self.joint_mode[j] = JOINT_FREE;
        self.joint_cap[j] = 0.0;
        self.vessel_structure_changed();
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
        if self.joint_kind[u] == JOINT_UNIT {
            return false;
        }
        if !lock {
            self.joint_locks_used = true;
            self.joint_locked[u] = false;
            return true;
        }
        if !(break_torque > 0.0) || !self.joint_nodes_live(u) {
            return false;
        }
        let nodes = self.joint_nodes[u];
        let p = nodes.map(|i| self.pos[i as usize]);
        let at = if self.joint_kind[u] == JOINT_SLIDER {
            slide_position(p, self.joint_slide_zero[u])
        } else {
            measure(p, self.joint_zero[u]).map(|g| g.angle)
        };
        let Some(at) = at else {
            return false;
        };
        self.joint_locks_used = true;
        self.joint_locked[u] = true;
        self.joint_lock_angle[u] = at;
        self.joint_lock_break[u] = break_torque;
        self.joint_broken[u] = false;
        true
    }

    /// A lock that reached its break torque in the last step lets go: unlocked, drive free (limits
    /// kept), flagged broken.
    pub(crate) fn joint_lock_broke(&mut self, j: usize) {
        if self.joint_kind[j] == JOINT_UNIT {
            self.joint_dead[j] = true;
            self.vessel_structure_changed();
            return;
        }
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

    /// Adds a wheel unit (plan 014, phase 14.9) on `nodes = [a0, a1, ra, b0, b1, rb]`: `a0 → a1` is
    /// the strut line on the chassis, `ra` its steering reference, `b0 → b1` the wheel's axle and
    /// `rb` a rim node. The axle's midpoint (the hub) must lie on the strut line and the axle be
    /// square to it, both within [`SLIDER_LINE_EPS`]. Suspension travel limits `min ≤ 0 ≤ max` are
    /// metres from the current pose. Returns its index, or `None` and changes nothing when
    /// [`World::add_joint`] would refuse the nodes or a condition fails.
    pub fn add_wheel_unit(&mut self, nodes: [u32; 6], min: Real, max: Real) -> Option<u32> {
        if !(min <= 0.0 && max >= 0.0) {
            return None;
        }
        let n = self.node_count();
        if nodes.iter().any(|&i| i >= n || !self.node_alive(i)) {
            return None;
        }
        let p = nodes.map(|i| self.pos[i as usize]);
        let axis = p[1] - p[0];
        let al = axis.length();
        let axle = p[4] - p[3];
        let bl = axle.length();
        if !(al > 0.0) || !(bl > 0.0) {
            return None;
        }
        let u = axis / al;
        let hub = (p[3] + p[4]) * 0.5;
        let d = hub - p[0];
        if !((d - u * u.dot(d)).length() <= SLIDER_LINE_EPS) || !(u.dot(axle / bl).abs() <= SLIDER_LINE_EPS) {
            return None;
        }
        let zero = measure([p[0], p[1], p[2], p[3], p[4], p[4]], 0.0)?.angle;
        spin_geometry(p)?;
        let j = self.add_joint(nodes, -PI, PI)? as usize;
        self.joint_zero[j] = zero;
        self.joint_kind[j] = JOINT_UNIT;
        self.joint_slide_zero[j] = u.dot(d);
        self.joint_slide_min[j] = min;
        self.joint_slide_max[j] = max;
        self.joint_units_used = true;
        Some(j as u32)
    }

    /// Sets a wheel unit's suspension spring `k` (N/m), damper `c` (N·s/m) and rest position `rest`
    /// (metres from the build pose), its break load in newtons (above zero, infinite for none) and
    /// its steering limits (`−π ≤ steer_min ≤ 0 ≤ steer_max ≤ π`). Returns `false` and changes
    /// nothing for an unknown joint or one that is not a unit, or a bad number.
    #[allow(clippy::too_many_arguments)]
    pub fn set_unit(&mut self, j: u32, k: Real, c: Real, rest: Real, load: Real, steer_min: Real, steer_max: Real) -> bool {
        if j >= self.joint_count() || self.joint_kind[j as usize] != JOINT_UNIT {
            return false;
        }
        if !(k.is_finite() && c.is_finite() && rest.is_finite()) || k < 0.0 || c < 0.0 {
            return false;
        }
        if !(load > 0.0) || !(steer_min >= -PI && steer_min <= 0.0 && steer_max >= 0.0 && steer_max <= PI) {
            return false;
        }
        let u = j as usize;
        self.joint_stiffness[u] = k;
        self.joint_damping[u] = c;
        self.joint_spring_rest[u] = rest;
        self.joint_unit_break[u] = load;
        self.joint_min[u] = steer_min;
        self.joint_max[u] = steer_max;
        true
    }

    /// Sets a wheel unit's spin drive: target speed in rad/s about the axle against the strut, torque
    /// cap in newton-metres (zero: the wheel spins free). Returns `false` and changes nothing for an
    /// unknown joint, one that is not a unit, a non-finite speed or a negative or non-finite cap.
    pub fn set_unit_spin(&mut self, j: u32, speed: Real, cap: Real) -> bool {
        if j >= self.joint_count() || self.joint_kind[j as usize] != JOINT_UNIT {
            return false;
        }
        if !speed.is_finite() || !cap.is_finite() || cap < 0.0 {
            return false;
        }
        self.joint_spin_target[j as usize] = speed;
        self.joint_spin_cap[j as usize] = cap;
        true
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
