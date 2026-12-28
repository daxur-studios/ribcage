//! XPBD beam solve in the "small steps" form: one pass over the beams per substep, and many
//! substeps. A pure function of the packed island buffer (layout rule 5); it never reads the
//! world arrays. One distance function for every beam (rule 6). Only add, subtract, multiply,
//! divide and square root on `Real`, nodes and beams in ascending packed order, no fused
//! multiply-add (determinism list). Yield is a force cap on the spring inside the substeps
//! ([`solve_distance`]); damping is a separate velocity pass ([`damp_beam`]); break is checked
//! once after the last substep ([`crate::failure`]).
//! Broken beams are not in the island, so neither the solve nor the substep rule sees them.
//! Stability guards (phase 1.6) sit around the solver, not in it: after each substep's damping
//! pass a node faster than `max_speed`, measured from its island's mean velocity, is clamped
//! ([`solve_island`]), and a non-finite position
//! or velocity freezes the island ([`SolveOutput::frozen`]).

use crate::body::{degenerate_or_inverse, derive_body, predict_body, NO_BODY};
use crate::event::{Event, EVENT_FREEZE, EVENT_JOINT_BROKEN, EVENT_JOINT_HURT, EVENT_LIMB_LOST};
use crate::failure::check_failure;
use crate::island::{Island, NO_PIECE};
use crate::joint::{
    geometry, slide_position, solve_joint, solve_slider, solve_unit, unit_measure, wrap,
    JOINT_MOVE_EPS, JOINT_SLIDER, JOINT_UNIT,
};
use crate::maths::{Quat, Sym3, PI};
use crate::real::{Real, Vec3};
use crate::planet::gravity_at;
use crate::terrain::{MAX_MATERIALS, MIN_FOOTPRINT_RADIUS};
use crate::world::{BEAM_ROPE, BEAM_YIELDED};
use crate::STEP_SECONDS;

/// The island's [`Mass`], borrowed field by field so the solve can move positions beside it.
macro_rules! mass {
    ($isl:expr) => {
        Mass {
            node: &$isl.inv_mass,
            node_body: &$isl.node_body,
            offset: &$isl.offset,
            body: &$isl.body_inv_mass,
            inertia: &$isl.body_inv_inertia,
        }
    };
}

/// What an island's ends weigh.
pub fn mass_of(isl: &Island) -> Mass<'_> {
    mass!(isl)
}

/// Substep rule constant: the count is the smallest `n` with `ω_max · h ≤ SUBSTEP_C`.
/// Measured in phase 1.4: every scene measured stays bounded past `c = 2.5` (the test
/// truss even at `c = 20`), so `c` is a cost and accuracy dial, not a stability limit. A
/// settled structure reads softer than exact by about `0.4 · (ω_max · h)²`, so about 40%
/// at `c = 1`. Kept at 1 (ER 001, phase 1.4).
pub const SUBSTEP_C: Real = 1.0;
/// Fewest substeps any island gets.
pub const MIN_SUBSTEPS: u32 = 4;
/// Most substeps any island gets. Islands stiffer than this allows run mushier than their
/// beams say; the stiffness scale (spec) exists to keep common beams below this.
pub const MAX_SUBSTEPS: u32 = 32;

/// The rule-based substep count for one island (deterministic mode).
///
/// For each beam `ω² = stiffness · (weight a + weight b)`, with stiffness
/// `1 / compliance`. The count is the smallest `n` in `MIN..=MAX` with `ω_max · h ≤ c`,
/// where `h = STEP_SECONDS / n`. A beam with zero compliance (infinitely stiff) between
/// movable nodes asks for the maximum. A beam between two pinned nodes asks for nothing.
pub fn substep_count(isl: &Island) -> u32 {
    substep_count_with(isl, SubstepRule::DEFAULT)
}

/// The two numbers of the substep rule. [`SubstepRule::DEFAULT`] is the deterministic default
/// and the only one the game uses; other values exist so the benchmark and tests can price
/// and compare settings (ER 001, phase 1.7) without a second code path.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SubstepRule {
    /// The rule constant `c`: the count is the smallest `n` with `ω_max · h ≤ c`.
    pub c: Real,
    /// Most substeps an island may get (the minimum is always [`MIN_SUBSTEPS`]).
    pub max: u32,
}

impl SubstepRule {
    pub const DEFAULT: SubstepRule = SubstepRule {
        c: SUBSTEP_C,
        max: MAX_SUBSTEPS,
    };
}

/// [`substep_count`] with an explicit rule. Same arithmetic, so `DEFAULT` gives the same bits.
pub fn substep_count_with(isl: &Island, rule: SubstepRule) -> u32 {
    let max = rule.max.max(MIN_SUBSTEPS);
    let mut omega2_max: Real = isl.min_omega2;
    if !omega2_max.is_finite() {
        return max;
    }
    let m = mass!(isl);
    for k in 0..isl.beam_a.len() {
        let w = match (m.end(isl.beam_a[k]), m.end(isl.beam_b[k])) {
            (Endpoint::Node(a), Endpoint::Node(b)) => {
                isl.inv_mass[a as usize] + isl.inv_mass[b as usize]
            }
            // A riding end weighs by the beam's direction at the step's start (phase 5.3).
            (a, b) => {
                let d = b.place(&m, &isl.pos, &isl.body_centre, &isl.body_rot)
                    - a.place(&m, &isl.pos, &isl.body_centre, &isl.body_rot);
                let len = d.length();
                let dir = if len > 0.0 { d / len } else { Vec3::ZERO };
                a.weight(&m, &isl.body_rot, dir) + b.weight(&m, &isl.body_rot, dir)
            }
        };
        if w == 0.0 {
            continue;
        }
        let c = isl.compliance[k];
        if c == 0.0 {
            return max;
        }
        let o2 = w / c;
        if o2 > omega2_max {
            omega2_max = o2;
        }
    }
    let omega_max = omega2_max.sqrt();
    let mut n = MIN_SUBSTEPS;
    while n < max && omega_max * (STEP_SECONDS / n as Real) > rule.c {
        n += 1;
    }
    n
}

/// What the kernel reads to weigh an end: inverse masses of the packed nodes and bodies, and
/// which body each packed node rides (layout rule 6). A rider's own inverse mass is zero in
/// `node`: its mass is in its body. `node_body` may be empty (no bodies: every node is loose).
#[derive(Clone, Copy)]
pub struct Mass<'a> {
    /// Inverse mass per packed node (zero for pinned nodes and riders).
    pub node: &'a [Real],
    /// Packed body each node rides, or [`NO_BODY`]. Empty when nothing rides.
    pub node_body: &'a [u32],
    /// A rider's offset from its body's centre, body frame (per packed node).
    pub offset: &'a [Vec3],
    /// Inverse mass per packed body, `1 / M`.
    pub body: &'a [Real],
    /// Inverse inertia per packed body, body frame.
    pub inertia: &'a [Sym3],
}

impl<'a> Mass<'a> {
    /// Loose nodes only, no bodies.
    pub fn nodes(inv_mass: &'a [Real]) -> Mass<'a> {
        Mass {
            node: inv_mass,
            node_body: &[],
            offset: &[],
            body: &[],
            inertia: &[],
        }
    }

    /// The end packed node `i` is: a point of its body ([`Endpoint::Riding`]) or itself.
    #[inline(always)]
    pub fn end(&self, i: u32) -> Endpoint {
        match self.node_body.get(i as usize) {
            Some(&b) if b != NO_BODY => Endpoint::Riding(b, self.offset[i as usize]),
            _ => Endpoint::Node(i),
        }
    }
}

/// Positions the kernel moves: the packed nodes, and the bodies' centres and rotations.
pub struct Pose<'a> {
    pub pos: &'a mut [Vec3],
    pub centre: &'a mut [Vec3],
    pub rot: &'a mut [Quat],
}

impl<'a> Pose<'a> {
    /// Loose nodes only, no bodies.
    pub fn nodes(pos: &'a mut [Vec3]) -> Pose<'a> {
        Pose {
            pos,
            centre: &mut [],
            rot: &mut [],
        }
    }
}

/// Velocities the damping pass changes: the packed nodes', and the bodies' linear and angular.
pub struct Vel<'a> {
    pub node: &'a mut [Vec3],
    pub lin: &'a mut [Vec3],
    pub ang: &'a mut [Vec3],
}

/// One end of a correction (layout rule 6). A beam has two node or riding ends; a ground
/// contact has a `Fixed` end (the ground, which never moves) and a node, a riding point or,
/// from phase 3.3, a `Point` on a beam. A riding end (phase 5.3) only changes
/// [`Endpoint::weight`] and how the end moves, never the callers' maths.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Endpoint {
    /// A packed loose node: moves by its own inverse mass.
    Node(u32),
    /// Static ground: infinite mass, never moved.
    Fixed,
    /// The point `(1 - t) · p_a + t · p_b` on the beam between packed nodes `a` and `b`. With
    /// `b_a = 1 - t` and `b_b = t` it resists a push by `b_a² · w_a + b_b² · w_b`, and a push of
    /// `Δλ` moves node `i` by `b_i · w_i · Δλ`, so the point itself moves by `weight · Δλ`. A
    /// part that rides a body takes its share through the body, as [`Endpoint::Riding`].
    Point(u32, u32, Real),
    /// The point at `local` (body frame, from the centre) on packed body `b` (phase 5.3). With
    /// `r = R · local` and the push along unit `n` it resists by
    /// `w = 1/M + (r × n) · I⁻¹ (r × n)`, `I⁻¹ = R I_b⁻¹ Rᵀ`. A push `p = n · Δλ` moves the
    /// centre by `p / M` and turns the body by `Δθ = I⁻¹ (r × p)`, applied as
    /// `q ← normalize(q + ½ (0, Δθ) ⊗ q)`, so to first order the point moves by `w · Δλ` along
    /// `n`, as a node would.
    Riding(u32, Vec3),
}

/// World-frame `I⁻¹ v` of packed body `b` at rotation `q`: `R I_b⁻¹ Rᵀ v`, no matrix built.
#[inline(always)]
fn turn(m: &Mass, q: Quat, b: usize, v: Vec3) -> Vec3 {
    q.rotate(m.inertia[b].mul_vec(q.inv_rotate(v)))
}

impl Endpoint {
    /// The end's resistance to a push along unit `dir`: how far it moves per unit of `Δλ`.
    /// Only a riding end depends on `dir`.
    #[inline(always)]
    pub fn weight(self, m: &Mass, rot: &[Quat], dir: Vec3) -> Real {
        match self {
            Endpoint::Node(i) => m.node[i as usize],
            Endpoint::Fixed => 0.0,
            Endpoint::Point(a, b, t) => {
                let (ba, bb) = (1.0 - t, t);
                ba * ba * m.end(a).weight(m, rot, dir) + bb * bb * m.end(b).weight(m, rot, dir)
            }
            Endpoint::Riding(b, local) => {
                let b = b as usize;
                let q = rot[b];
                let u = q.inv_rotate(q.rotate(local).cross(dir));
                m.body[b] + u.dot(m.inertia[b].mul_vec(u))
            }
        }
    }

    /// The end is, or has a part, riding a body.
    #[inline(always)]
    pub fn touches_body(self, m: &Mass) -> bool {
        match self {
            Endpoint::Riding(..) => true,
            Endpoint::Point(a, b, _) => m.end(a).touches_body(m) || m.end(b).touches_body(m),
            _ => false,
        }
    }

    /// Where the end is (the ground has no place of its own: zero).
    #[inline(always)]
    pub fn place(self, m: &Mass, pos: &[Vec3], centre: &[Vec3], rot: &[Quat]) -> Vec3 {
        match self {
            Endpoint::Node(i) => pos[i as usize],
            Endpoint::Fixed => Vec3::ZERO,
            Endpoint::Point(a, b, t) => {
                m.end(a).place(m, pos, centre, rot) * (1.0 - t)
                    + m.end(b).place(m, pos, centre, rot) * t
            }
            Endpoint::Riding(b, local) => centre[b as usize] + rot[b as usize].rotate(local),
        }
    }

    /// Moves the end by a push of `dir · dl`, added when `plus` is set, else taken: a node by
    /// `dir · (b_i · w_i · dl)`, a body as [`Endpoint::Riding`] says. With `nodes` clear only
    /// bodies move (a contact's recovery shared into the bodies' predicted pose).
    #[inline(always)]
    fn shift(self, s: &mut Pose, m: &Mass, dir: Vec3, dl: Real, plus: bool, nodes: bool) {
        match self {
            Endpoint::Fixed => {}
            Endpoint::Node(i) => {
                if nodes {
                    let i = i as usize;
                    let d = dir * (m.node[i] * dl);
                    s.pos[i] = if plus { s.pos[i] + d } else { s.pos[i] - d };
                }
            }
            Endpoint::Point(a, b, t) => {
                for (i, share) in [(a, 1.0 - t), (b, t)] {
                    match m.end(i) {
                        Endpoint::Node(i) => {
                            if nodes {
                                let i = i as usize;
                                let d = dir * (share * m.node[i] * dl);
                                s.pos[i] = if plus { s.pos[i] + d } else { s.pos[i] - d };
                            }
                        }
                        ride => ride.shift(s, m, dir, share * dl, plus, nodes),
                    }
                }
            }
            Endpoint::Riding(b, local) => {
                let b = b as usize;
                let q = s.rot[b];
                let p = if plus { dir * dl } else { dir * -dl };
                let dt = turn(m, q, b, q.rotate(local).cross(p));
                s.centre[b] = s.centre[b] + p * m.body[b];
                let d = Quat::new(0.0, dt.x, dt.y, dt.z).mul(q);
                s.rot[b] = Quat::new(
                    q.w + 0.5 * d.w,
                    q.x + 0.5 * d.x,
                    q.y + 0.5 * d.y,
                    q.z + 0.5 * d.z,
                )
                .normalize();
            }
        }
    }

    /// The end's velocity (a riding point's is `V + ω × r`).
    #[inline(always)]
    pub(crate) fn velocity(self, m: &Mass, rot: &[Quat], v: &Vel) -> Vec3 {
        match self {
            Endpoint::Node(i) => v.node[i as usize],
            Endpoint::Fixed => Vec3::ZERO,
            Endpoint::Point(a, b, t) => {
                m.end(a).velocity(m, rot, v) * (1.0 - t) + m.end(b).velocity(m, rot, v) * t
            }
            Endpoint::Riding(b, local) => {
                let b = b as usize;
                v.lin[b] + v.ang[b].cross(rot[b].rotate(local))
            }
        }
    }

    /// Changes the end's velocity by an impulse `dir · j`, added when `plus` is set, else taken.
    #[inline(always)]
    fn kick(self, m: &Mass, rot: &[Quat], v: &mut Vel, dir: Vec3, j: Real, plus: bool) {
        match self {
            Endpoint::Fixed => {}
            Endpoint::Node(i) => {
                let i = i as usize;
                let d = dir * (m.node[i] * j);
                v.node[i] = if plus { v.node[i] + d } else { v.node[i] - d };
            }
            Endpoint::Point(a, b, t) => {
                m.end(a).kick(m, rot, v, dir, (1.0 - t) * j, plus);
                m.end(b).kick(m, rot, v, dir, t * j, plus);
            }
            Endpoint::Riding(b, local) => {
                let b = b as usize;
                let q = rot[b];
                let p = if plus { dir * j } else { dir * -j };
                v.lin[b] = v.lin[b] + p * m.body[b];
                v.ang[b] = v.ang[b] + turn(m, q, b, q.rotate(local).cross(p));
            }
        }
    }
}

/// The correction kernel (layout rule 6): moves `a` by `-dir · (w_a · Δλ)` and `b` by
/// `+dir · (w_b · Δλ)`, each end by its own weight. Every constraint in the solver (beams,
/// ground contacts, friction) moves endpoints only through here. For node ends the arithmetic
/// and its order are exactly those of the milestone 1 beam solve, so beams give the same bits
/// as before.
#[inline(always)]
pub fn apply_correction(s: &mut Pose, m: &Mass, a: Endpoint, b: Endpoint, dir: Vec3, dl: Real) {
    a.shift(s, m, dir, dl, false, true);
    b.shift(s, m, dir, dl, true, true);
}

/// The ground's compliance under one contact (plan 007, phase 7.1): pressure stiffness `k_p` in
/// Pa/m (zero: hard, the rock path) and pressure damping `c_p` in Pa·s/m.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Soil {
    pub stiffness: Real,
    pub damping: Real,
}

impl Soil {
    /// Hard ground: the contact takes the rigid branch with its split recovery.
    pub const HARD: Soil = Soil { stiffness: 0.0, damping: 0.0 };
}

/// Speed at which a ground contact may remove overlap that was already there when the substep
/// began, in metres per second (the collision brief's recovery cap). Overlap created by this
/// substep's own motion is removed in full.
pub const RECOVERY_SPEED: Real = 2.0;

/// A body's ground contacts on hard ground take one shared push first ([`patch_push`], the
/// cure for ER 008's 8.8 walk) when their normals agree: the summed overlap-weighted normal is
/// at least this long against the summed overlap, which holds while no normal strays more than
/// about 25 degrees from the mean. Otherwise each corner is pushed alone.
pub const PATCH_SPREAD: Real = 0.9;

/// The fewest corners with fresh overlap that make a body take the shared push. One corner's
/// shared push is its own push, and a wheel or a foot touching on one or two rim nodes keeps the
/// per-corner pushes: with the shared push on every body, the rover's driven chassis peak and
/// the hopper's late leg wakes moved past their bands (ER 008, the 8.8 walk cured).
pub const PATCH_CORNERS: u32 = 3;

/// Extra ground friction passes per substep with parking on (phase 20.3, [`Island::hold`]):
/// six left the legged hopper creeping, twelve park it.
pub const HOLD_PASSES: u32 = 12;

/// Rolling resistance with parking on (phase 20.3, [`Island::hold`]): the lever arm, in metres,
/// of the couple a rigid body's ground points may set against its turn about any axis along the
/// ground, `ROLL_ARM` times their summed push. Friction stops slip only, and a rigid tank's flat
/// base on the 250 m planet rests on the bulge at its centre and rolls on it without slipping,
/// with no beam left to damp it: the two-tank stack rocked its top 1 mm for 530 steps after its
/// sleep. A centimetre is a contact patch of a few centimetres, small against any part, and it
/// holds the stack still (decided against the stated goals, ER 020).
pub const ROLL_ARM: Real = 0.01;

/// One ground contact for one substep: the push, then friction (plan 003, phases 3.2 and 3.3).
///
/// The contact holds the plane `normal · p = offset` for the whole step. The contact point is
/// `end`: a node, a point riding a body, or a point on a beam. `p` is where it is now in `s`
/// (after the beams), `p0` where it was at the substep's start (`start` holds the nodes' and
/// bodies' start poses), `radius` its sphere. With `d = radius − (normal · p − offset)` the
/// overlap now and `d0` the same at `p0`:
///
/// - **Push.** The overlap allowed to remain is `max(0, d0 − RECOVERY_SPEED · h)`, so new
///   overlap goes at once and old overlap drains at no more than the cap. If the overlap is
///   larger, `Δλ_n = (d − allowed) / w` (rigid: no compliance, `w` the end's weight along the
///   normal), along the normal, push only.
/// - **Split recovery.** The part of the push that removes old overlap (at most
///   `d0 − allowed`) also moves the start pose as the push moved the end, so the velocities
///   derived from `(p − p0) / h` do not include it: a node dug out of the ground rises at up to
///   the cap but does not leave it with that speed and hop. A body's velocity is derived
///   against its predicted pose (`pred`), so that pose takes the same move (phase 5.3). Only
///   the part that stops the end's own motion into the ground changes its velocity.
/// - **Friction.** The end's sideways slip over the substep, `s` (the part of `p − p0` along
///   the plane, after the push), is cancelled by `Δλ_t = min(|s| / w_t, μ · Δλ_n)`, `w_t` the
///   end's weight along the slip: in full if that is within `μ` times the push (sticking),
///   otherwise by `μ` times the push (sliding). One coefficient, static equals kinetic.
///
/// **Soft ground (plan 007, phase 7.1).** With `soil.stiffness` (`k_p`, Pa/m) above zero the push
/// is compliant instead, in the XPBD form with Macklin's damping: the end's footprint is
/// `A = π · max(r, MIN_FOOTPRINT_RADIUS)²`, its spring `k = k_p · A` and damper `c = c_p · A`,
/// `α = 1 / (k · h²)`, `γ = c / (k · h)`, and with `d` and `d0` the overlaps now and at the
/// substep's start, `Δλ_n = (d + γ · (d − d0)) / ((1 + γ) · w + α)`, pushed only when it is above
/// zero. There is no recovery: a soft contact sinks to where its spring holds it, and a node at
/// rest sits `m g / k` below the surface. The push moves the end out by at most
/// `RECOVERY_SPEED · h` past its place at the substep's start (phase 15.13). With stiffness zero (rock) the hard branch above runs,
/// its arithmetic unchanged.
///
/// No push means no normal force and so no friction. Returns `Δλ_n` (zero when it did not push).
///
/// The island solve runs the two halves apart ([`push_ground_contact`], then
/// [`ground_friction`]) so that all of a body's pushes come before any of its friction; this
/// function is the two back to back, for one contact alone.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn solve_ground_contact(
    s: &mut Pose,
    start: &mut Pose,
    pred: &mut Pose,
    m: &Mass,
    end: Endpoint,
    radius: Real,
    normal: Vec3,
    offset: Real,
    soil: Soil,
    mu: Real,
    h: Real,
) -> Real {
    let (dl_n, p0) = push_ground_contact(s, start, pred, m, end, radius, normal, offset, soil, h);
    ground_friction(s, start, m, end, normal, dl_n, p0, mu);
    dl_n
}

/// The push and split recovery of [`solve_ground_contact`]. Returns `Δλ_n` (zero when it did
/// not push) and `p0`, the end's place in `start` before the recovery moved it.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn push_ground_contact(
    s: &mut Pose,
    start: &mut Pose,
    pred: &mut Pose,
    m: &Mass,
    end: Endpoint,
    radius: Real,
    normal: Vec3,
    offset: Real,
    soil: Soil,
    h: Real,
) -> (Real, Vec3) {
    let (dl_n, p0, _) = push_ground_contact_rec(s, start, pred, m, end, radius, normal, offset, soil, h);
    (dl_n, p0)
}

/// [`push_ground_contact`], also returning the part of `Δλ_n` that only removed old overlap
/// (the split recovery, which moves the start pose too and so changes no velocity). The contact's
/// impulse on the end in this substep is `normal · (Δλ_n − recovered) / h`. Same arithmetic, same
/// order: the third number is read off, never fed back (phase 5.7, the stress estimate).
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn push_ground_contact_rec(
    s: &mut Pose,
    start: &mut Pose,
    pred: &mut Pose,
    m: &Mass,
    end: Endpoint,
    radius: Real,
    normal: Vec3,
    offset: Real,
    soil: Soil,
    h: Real,
) -> (Real, Vec3, Real) {
    push_ground_contact_from(s, start, pred, m, end, radius, normal, offset, soil, h, None)
}

/// The overlap of a contact at the end's place in `start`: what [`push_ground_contact_from`]
/// takes as `base` when it is read before any contact of the substep has drained.
#[inline]
pub fn start_overlap(start: &Pose, m: &Mass, end: Endpoint, radius: Real, normal: Vec3, offset: Real) -> Real {
    radius - (normal.dot(end.place(m, start.pos, start.centre, start.rot)) - offset)
}

/// [`push_ground_contact_rec`] with the overlap the contact had at the substep's start, read
/// before any contact drained (phase 15.13). The cap then holds per end, not per contact: the
/// overlap allowed to remain is `max(0, base − RECOVERY_SPEED · h)`, so a node whose own contact
/// already drained it this substep is not drained again by the beam midpoints beside it (a tank
/// moved 0.05 m into rock, its 8 bottom nodes under 20 beam contacts, left at 5.2 m/s before).
/// The split between recovery and push still reads the start pose as it is now. `None`: the
/// overlap in `start` now, the arithmetic of [`push_ground_contact_rec`] exactly.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn push_ground_contact_from(
    s: &mut Pose,
    start: &mut Pose,
    pred: &mut Pose,
    m: &Mass,
    end: Endpoint,
    radius: Real,
    normal: Vec3,
    offset: Real,
    soil: Soil,
    h: Real,
    base: Option<Real>,
) -> (Real, Vec3, Real) {
    let ground = Endpoint::Fixed;
    let w = ground.weight(m, s.rot, normal) + end.weight(m, s.rot, normal);
    if w == 0.0 {
        return (0.0, Vec3::ZERO, 0.0);
    }
    let p0 = end.place(m, start.pos, start.centre, start.rot);
    let d = radius - (normal.dot(end.place(m, s.pos, s.centre, s.rot)) - offset);
    let d0 = radius - (normal.dot(p0) - offset);
    if soil.stiffness != 0.0 {
        // Compliant branch (plan 007, phase 7.1): soft ground resists with a spring and a
        // damper and never recovers, so nothing below touches the start or predicted pose.
        #[allow(clippy::neg_cmp_op_on_partial_ord)] // also true for NaN: a bad number is not pushed
        if !(d > 0.0) {
            return (0.0, p0, 0.0);
        }
        let r = if radius > MIN_FOOTPRINT_RADIUS { radius } else { MIN_FOOTPRINT_RADIUS };
        let area = PI * r * r;
        let alpha = 1.0 / (soil.stiffness * area * h * h);
        let gamma = soil.damping / (soil.stiffness * h);
        let mut dl_n = (d + gamma * (d - d0)) / ((1.0 + gamma) * w + alpha);
        // Phase 15.13: the spring may move the end out of the ground by at most
        // `RECOVERY_SPEED · h` this substep, counted from its place in `start` (`d0 − d` is how
        // far it is out already, so a node's own contact and the beam midpoints beside it share
        // one allowance). Mud is plastic, not a trampoline: a deep overlap made by a move comes
        // out at the cap instead of being thrown (a tank 0.3 m into mud left at 19 m/s before).
        let room = RECOVERY_SPEED * h - (d0 - d);
        if dl_n * w > room {
            dl_n = room / w;
        }
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        if !(dl_n > 0.0) {
            // Ground only pushes: a damper pulling on a rebounding end is dropped.
            return (0.0, p0, 0.0);
        }
        apply_correction(s, m, ground, end, normal, dl_n);
        return (dl_n, p0, 0.0);
    }
    let cap = RECOVERY_SPEED * h;
    let b = match base {
        Some(b) => b,
        None => d0,
    };
    let allowed = if b > cap { b - cap } else { 0.0 };
    #[allow(clippy::neg_cmp_op_on_partial_ord)] // also true for NaN: a bad number is not pushed
    if !(d > allowed) {
        return (0.0, p0, 0.0);
    }
    let push = d - allowed;
    let dl_n = push / w;
    apply_correction(s, m, ground, end, normal, dl_n);
    let old = d0 - allowed;
    let mut rec = 0.0;
    if old > 0.0 {
        let recovered = if push < old { push } else { old };
        rec = recovered / w;
        end.shift(start, m, normal, rec, true, true);
        end.shift(pred, m, normal, rec, true, false);
    }
    (dl_n, p0, rec)
}

/// [`push_ground_contact_from`] for a moving ground boundary (ground wave): `prev_offset` is the
/// plane offset at the substep's start while `offset` is its offset at the substep's end. Rising
/// ground (`offset > prev_offset`) creates fresh overlap without triggering split recovery, so the
/// endpoint acquires the ground's upward velocity strictly through the contact boundary.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn push_ground_contact_moving(
    s: &mut Pose,
    start: &mut Pose,
    pred: &mut Pose,
    m: &Mass,
    end: Endpoint,
    radius: Real,
    normal: Vec3,
    offset: Real,
    prev_offset: Real,
    soil: Soil,
    h: Real,
    base: Option<Real>,
) -> (Real, Vec3, Real) {
    let ground = Endpoint::Fixed;
    let w = ground.weight(m, s.rot, normal) + end.weight(m, s.rot, normal);
    if w == 0.0 {
        return (0.0, Vec3::ZERO, 0.0);
    }
    let p0 = end.place(m, start.pos, start.centre, start.rot);
    let d = radius - (normal.dot(end.place(m, s.pos, s.centre, s.rot)) - offset);
    let d0 = radius - (normal.dot(p0) - prev_offset);
    if soil.stiffness != 0.0 {
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        if !(d > 0.0) {
            return (0.0, p0, 0.0);
        }
        let r = if radius > MIN_FOOTPRINT_RADIUS { radius } else { MIN_FOOTPRINT_RADIUS };
        let area = PI * r * r;
        let alpha = 1.0 / (soil.stiffness * area * h * h);
        let gamma = soil.damping / (soil.stiffness * h);
        let mut dl_n = (d + gamma * (d - d0)) / ((1.0 + gamma) * w + alpha);
        let room = RECOVERY_SPEED * h - (d0 - d);
        if dl_n * w > room {
            dl_n = room / w;
        }
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        if !(dl_n > 0.0) {
            return (0.0, p0, 0.0);
        }
        apply_correction(s, m, ground, end, normal, dl_n);
        return (dl_n, p0, 0.0);
    }
    let cap = RECOVERY_SPEED * h;
    let b = match base {
        Some(b) => b,
        None => d0,
    };
    let allowed = if b > cap { b - cap } else { 0.0 };
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    if !(d > allowed) {
        return (0.0, p0, 0.0);
    }
    let push = d - allowed;
    let dl_n = push / w;
    apply_correction(s, m, ground, end, normal, dl_n);
    let old = d0 - allowed;
    let mut rec = 0.0;
    if old > 0.0 {
        let recovered = if push < old { push } else { old };
        rec = recovered / w;
        end.shift(start, m, normal, rec, true, true);
        end.shift(pred, m, normal, rec, true, false);
    }
    (dl_n, p0, rec)
}

/// A beam's midpoint as a contact end: [`Endpoint::Point`], or for two riders of one body (an
/// inner beam under a planet, phase 20.3) the body point between them. Split in halves over one
/// body, a push would move it by about twice what the point's weight says.
#[inline(always)]
fn midpoint(m: &Mass, a: u32, b: u32) -> Endpoint {
    match (m.end(a), m.end(b)) {
        (Endpoint::Riding(ba, oa), Endpoint::Riding(bb, ob)) if ba == bb => Endpoint::Riding(ba, (oa + ob) * 0.5),
        _ => Endpoint::Point(a, b, 0.5),
    }
}

/// An island's ground points, as [`patch_push`] reads them: each contact's end and radius.
struct Ground<'a> {
    end: &'a [Endpoint],
    normal: &'a [Vec3],
    offset: &'a [Real],
    prev_offset: &'a [Real],
    material: &'a [u8],
    stiffness: &'a [Real; MAX_MATERIALS],
    radius: &'a [Real],
}

/// One shared push per rigid body on hard ground (the cure for ER 008's 8.8 walk), before the
/// per-corner pushes. A corner's fresh overlap is its overlap now less what it had at the substep's start (that part
/// stays the per-corner recovery's, capped at [`RECOVERY_SPEED`]). The push acts at the
/// fresh-overlap-weighted mean of the touching corners, along their weighted mean normal, and is
/// the largest that takes no touching corner past its own fresh overlap, so it never overshoots
/// and the corners' order plays no part in it. Writes each corner's share of it, by fresh
/// overlap, into `pushes[c].0` (every other entry zero). Skips a body on soft ground (its pushes
/// are springs, not overlaps), one with fewer than [`PATCH_CORNERS`] corners taking fresh
/// overlap, and one whose normals spread wider than [`PATCH_SPREAD`] allows.
/// Bodies and contacts in ascending order, so the result is the same on every thread count.
#[allow(clippy::too_many_arguments, clippy::needless_range_loop)]
fn patch_push(
    s: &mut Pose,
    start: &Pose,
    m: &Mass,
    g: &Ground,
    patch: &mut [(Real, Vec3, Vec3, Real, u32)],
    fresh: &mut [Real],
    pushes: &mut [(Real, Vec3)],
) {
    // Per body: summed fresh overlap, overlap-weighted offset and normal, the push (or −1, no
    // shared push), and how many corners take fresh overlap.
    for q in patch.iter_mut() {
        *q = (0.0, Vec3::ZERO, Vec3::ZERO, Real::INFINITY, 0);
    }
    for c in 0..g.end.len() {
        fresh[c] = 0.0;
        pushes[c] = (0.0, Vec3::ZERO);
        let Endpoint::Riding(b, off) = g.end[c] else { continue };
        let b = b as usize;
        if g.stiffness[g.material[c] as usize] != 0.0 {
            patch[b].3 = -1.0;
            continue;
        }
        let end = Endpoint::Riding(b as u32, off);
        let n = g.normal[c];
        let r = g.radius[c];
        let d = r - (n.dot(end.place(m, s.pos, s.centre, s.rot)) - g.offset[c]);
        let d0 = r - (n.dot(end.place(m, start.pos, start.centre, start.rot)) - g.prev_offset[c]);
        let f = d - if d0 > 0.0 { d0 } else { 0.0 };
        #[allow(clippy::neg_cmp_op_on_partial_ord)] // also true for NaN
        if d > 0.0 && !(f > 0.0) {
            // Touching with no fresh overlap (rising out of old overlap): bounds the push below
            // at zero along its normal, so the shared push never takes old overlap with speed.
            fresh[c] = -1.0;
        } else if d > 0.0 {
            fresh[c] = f;
            let q = &mut patch[b];
            q.0 += f;
            q.1 = q.1 + off * f;
            q.2 = q.2 + n * f;
            q.4 += 1;
        }
    }
    for q in patch.iter_mut() {
        #[allow(clippy::neg_cmp_op_on_partial_ord)] // also true for NaN
        if q.4 < PATCH_CORNERS || !(q.0 > 0.0) || !(q.2.length() >= PATCH_SPREAD * q.0) {
            q.3 = -1.0;
        }
    }
    // The push: a unit push along `n` at the mean point moves touching corner `c` along its
    // normal by `u`, so the push may be at most `fresh / u` (zero for a touching corner with no
    // fresh overlap) for every touching corner it moves out.
    for c in 0..g.end.len() {
        if fresh[c] == 0.0 {
            continue;
        }
        let Endpoint::Riding(b, off) = g.end[c] else { continue };
        let b = b as usize;
        let (sum, poff, nrm, most, _) = patch[b];
        if most <= 0.0 {
            continue;
        }
        let n = nrm / nrm.length();
        let rot = s.rot[b];
        let rp = rot.rotate(poff / sum);
        let u = g.normal[c].dot(n * m.body[b] + turn(m, rot, b, rp.cross(n)).cross(rot.rotate(off)));
        let cap = if fresh[c] > 0.0 { fresh[c] / u } else { 0.0 };
        if u > 0.0 && cap < most {
            patch[b].3 = cap;
        }
    }
    for (b, q) in patch.iter().enumerate() {
        let (sum, poff, nrm, dl, _) = *q;
        if dl > 0.0 && dl.is_finite() {
            apply_correction(s, m, Endpoint::Fixed, Endpoint::Riding(b as u32, poff / sum), nrm / nrm.length(), dl);
        }
    }
    for c in 0..g.end.len() {
        if fresh[c] <= 0.0 {
            continue;
        }
        if let Endpoint::Riding(b, _) = g.end[c] {
            let (sum, _, _, dl, _) = patch[b as usize];
            if dl > 0.0 && dl.is_finite() {
                pushes[c].0 = dl * (fresh[c] / sum);
            }
        }
    }
}

/// The friction of [`solve_ground_contact`], after its push `dl_n` (none without a push). The
/// slip is measured from `p0` for an end of loose nodes (the recovery moved them along the
/// normal only, so that is the same slip), and from the end's place in `start` now for an end
/// that touches a body: the recovery turned the body's start pose, which is not slip.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn ground_friction(
    s: &mut Pose,
    start: &Pose,
    m: &Mass,
    end: Endpoint,
    normal: Vec3,
    dl_n: Real,
    p0: Vec3,
    mu: Real,
) {
    ground_friction_rec(s, start, m, end, normal, dl_n, p0, mu);
}

/// [`ground_friction`], also returning the friction's `Δλ` times its direction: the end moves by
/// its weight times this, so the friction impulse on the end in this substep is this over `h`.
/// Zero when there was no push or no slip. Read off only (phase 5.7).
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn ground_friction_rec(
    s: &mut Pose,
    start: &Pose,
    m: &Mass,
    end: Endpoint,
    normal: Vec3,
    dl_n: Real,
    p0: Vec3,
    mu: Real,
) -> Vec3 {
    if dl_n == 0.0 {
        return Vec3::ZERO;
    }
    let p0 = if end.touches_body(m) {
        end.place(m, start.pos, start.centre, start.rot)
    } else {
        p0
    };
    let moved = end.place(m, s.pos, s.centre, s.rot) - p0;
    contact_friction(s, m, Endpoint::Fixed, end, normal, dl_n, moved, mu)
}

/// [`ground_friction_rec`] against a moving ground surface (`ground_vel` in m/s over substep `h`).
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn ground_friction_rec_vel(
    s: &mut Pose,
    start: &Pose,
    m: &Mass,
    end: Endpoint,
    normal: Vec3,
    dl_n: Real,
    p0: Vec3,
    mu: Real,
    ground_vel: Vec3,
    h: Real,
) -> Vec3 {
    if dl_n == 0.0 {
        return Vec3::ZERO;
    }
    let p0 = if end.touches_body(m) {
        end.place(m, start.pos, start.centre, start.rot)
    } else {
        p0
    };
    let moved = end.place(m, s.pos, s.centre, s.rot) - p0 - ground_vel * h;
    contact_friction(s, m, Endpoint::Fixed, end, normal, dl_n, moved, mu)
}

/// One ground contact's friction step, found and not applied (plan 013): the slip `end` made
/// since the substep's start, across `normal`, as a direction and the `dl` that takes back `1/n`
/// of it, at most `mu * dl_n`. Zero when there was no push or no slip.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn ground_friction_step(
    s: &Pose,
    start: &Pose,
    m: &Mass,
    end: Endpoint,
    normal: Vec3,
    dl_n: Real,
    p0: Vec3,
    mu: Real,
    n: Real,
) -> (Vec3, Real) {
    if dl_n == 0.0 {
        return (Vec3::ZERO, 0.0);
    }
    let p0 = if end.touches_body(m) {
        end.place(m, start.pos, start.centre, start.rot)
    } else {
        p0
    };
    ground_friction_from(s, m, end, normal, dl_n, p0, mu, n)
}

/// [`ground_friction_step`] with the slip counted from `from`.
#[allow(clippy::too_many_arguments)]
#[inline]
fn ground_friction_from(s: &Pose, m: &Mass, end: Endpoint, normal: Vec3, dl_n: Real, from: Vec3, mu: Real, n: Real) -> (Vec3, Real) {
    let moved = end.place(m, s.pos, s.centre, s.rot) - from;
    let slip = moved - normal * normal.dot(moved);
    let sl = slip.length();
    if sl == 0.0 {
        return (Vec3::ZERO, 0.0);
    }
    let along = slip / sl;
    let full = sl / (Endpoint::Fixed.weight(m, s.rot, along) + end.weight(m, s.rot, along)) / n;
    let limit = mu * dl_n;
    (along, if full <= limit { full } else { limit })
}

/// [`ground_friction_step`] against a moving ground surface (`ground_vel` in m/s over substep `h`).
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn ground_friction_step_vel(
    s: &Pose,
    start: &Pose,
    m: &Mass,
    end: Endpoint,
    normal: Vec3,
    dl_n: Real,
    p0: Vec3,
    mu: Real,
    n: Real,
    ground_vel: Vec3,
    h: Real,
) -> (Vec3, Real) {
    if dl_n == 0.0 {
        return (Vec3::ZERO, 0.0);
    }
    let p0 = if end.touches_body(m) {
        end.place(m, start.pos, start.centre, start.rot)
    } else {
        p0
    };
    let moved = end.place(m, s.pos, s.centre, s.rot) - p0 - ground_vel * h;
    let slip = moved - normal * normal.dot(moved);
    let sl = slip.length();
    if sl == 0.0 {
        return (Vec3::ZERO, 0.0);
    }
    let along = slip / sl;
    let full = sl / (Endpoint::Fixed.weight(m, s.rot, along) + end.weight(m, s.rot, along)) / n;
    let limit = mu * dl_n;
    (along, if full <= limit { full } else { limit })
}

/// The one friction kernel, for the ground ([`ground_friction_rec`], `a` [`Endpoint::Fixed`]) and
/// between craft ([`craft_friction`], phase 8.5): `moved` is how far `b` moved against `a` in
/// this substep; its part across `normal` is the slip, taken back along the slip by at most
/// `mu * dl_n`, `a` moving one way and `b` the other through [`apply_correction`]. Returns the
/// friction's `dl` times its direction, as `b` takes it (`a` takes the opposite).
#[allow(clippy::too_many_arguments)]
#[inline(always)]
pub fn contact_friction(
    s: &mut Pose,
    m: &Mass,
    a: Endpoint,
    b: Endpoint,
    normal: Vec3,
    dl_n: Real,
    moved: Vec3,
    mu: Real,
) -> Vec3 {
    let slip = moved - normal * normal.dot(moved);
    let sl = slip.length();
    if sl > 0.0 {
        let along = slip / sl;
        let wt = a.weight(m, s.rot, along) + b.weight(m, s.rot, along);
        let full = sl / wt;
        let limit = mu * dl_n;
        let dl_t = if full <= limit { full } else { limit };
        apply_correction(s, m, a, b, along, -dl_t);
        return along * -dl_t;
    }
    Vec3::ZERO
}

/// One side of a craft contact (phase 8.5) as a kernel end: a sphere is its node's end; a capsule
/// is the [`Endpoint::Point`] at `t` on its beam, or, when both ends ride one body, the riding
/// point between their offsets (so its weight is the body's exact one).
#[inline(always)]
pub fn craft_end(m: &Mass, side: CraftSide) -> Endpoint {
    let (n0, n1, t) = side;
    if n1 == crate::island::NO_NODE {
        return m.end(n0);
    }
    match (m.end(n0), m.end(n1)) {
        (Endpoint::Riding(b0, o0), Endpoint::Riding(b1, o1)) if b0 == b1 => {
            Endpoint::Riding(b0, o0 + (o1 - o0) * t)
        }
        _ => Endpoint::Point(n0, n1, t),
    }
}

/// The nearest points of a craft contact's two sides again (phase 8.5), from the places at the
/// substep's start: a capsule's parameter follows its partner as they slide, so friction and the
/// push act where the two touch now, not where they touched when the step began. Spheres keep
/// theirs. One pass over all pairs before any push, so no pair sees another's move.
#[inline]
pub fn craft_sides_at(m: &Mass, start: &Pose, a: CraftSide, b: CraftSide) -> (CraftSide, CraftSide) {
    use crate::collide::{closest_on_segment, closest_segments};
    let at = |n: u32| m.end(n).place(m, start.pos, start.centre, start.rot);
    let none = crate::island::NO_NODE;
    let ((a0, a1, _), (b0, b1, _)) = (a, b);
    match (a1 == none, b1 == none) {
        (true, true) => (a, b),
        (true, false) => (a, (b0, b1, closest_on_segment(at(a0), at(b0), at(b1)))),
        (false, true) => ((a0, a1, closest_on_segment(at(b0), at(a0), at(a1))), b),
        (false, false) => {
            let (s, t) = closest_segments(at(a0), at(a1), at(b0), at(b1));
            ((a0, a1, s), (b0, b1, t))
        }
    }
}

/// One side of a craft contact: a sphere `(node, NO_NODE, 0)` or a capsule `(end, end, t)`.
pub type CraftSide = (u32, u32, Real);

/// The craft contact push (plan 008, phase 8.5): the two sides `a` and `b` held at least `radius`
/// (the two radii summed) apart, through the one kernel as [`solve_distance`] moves a beam's ends,
/// but only ever pushing. The direction is from `a`'s place to `b`'s at the substep's start
/// (`normal`, the step's, when they coincide), so the push is a pair of equal and opposite
/// impulses along the line between the two points: it changes neither the linear nor the angular
/// momentum of the pair. Overlap the substep started with is drained at most `recovery * h` per
/// substep, split off as the ground does ([`push_ground_contact_rec`]): that part moves the start
/// and predicted poses too and so adds no speed. Returns `(dl_n, direction, recovered)`, `b`
/// moving `+direction * w_b * dl_n`. `guard` turns on the wrong-side guard (self pairs only).
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn push_craft_contact(
    s: &mut Pose,
    start: &mut Pose,
    pred: &mut Pose,
    m: &Mass,
    a: Endpoint,
    b: Endpoint,
    radius: Real,
    normal: Vec3,
    recovery: Real,
    h: Real,
    guard: bool,
) -> (Real, Vec3, Real) {
    let sep0 = b.place(m, start.pos, start.centre, start.rot) - a.place(m, start.pos, start.centre, start.rot);
    let mut len0 = sep0.length();
    let mut dir = if len0 > 0.0 { sep0 / len0 } else { normal };
    // The wrong-side guard (plan 016, 16.4), for a pair inside one craft: `normal` is the side the
    // pair came from. A pair whose direction now opposes it has crossed the other's centre line,
    // and is pushed back along `normal` with its signed distance, not out through the far side.
    if guard && len0 > 0.0 && dir.dot(normal) < 0.0 {
        len0 = normal.dot(sep0);
        dir = normal;
    }
    let w = a.weight(m, s.rot, dir) + b.weight(m, s.rot, dir);
    if w == 0.0 {
        return (0.0, dir, 0.0);
    }
    let d = radius - dir.dot(b.place(m, s.pos, s.centre, s.rot) - a.place(m, s.pos, s.centre, s.rot));
    let d0 = radius - len0;
    let cap = recovery * h;
    let allowed = if d0 > cap { d0 - cap } else { 0.0 };
    #[allow(clippy::neg_cmp_op_on_partial_ord)] // also true for NaN: a bad number is not pushed
    if !(d > allowed) {
        return (0.0, dir, 0.0);
    }
    let push = d - allowed;
    let dl_n = push / w;
    apply_correction(s, m, a, b, dir, dl_n);
    let old = d0 - allowed;
    let mut rec = 0.0;
    if old > 0.0 {
        let recovered = if push < old { push } else { old };
        rec = recovered / w;
        a.shift(start, m, dir, rec, false, true);
        b.shift(start, m, dir, rec, true, true);
        a.shift(pred, m, dir, rec, false, false);
        b.shift(pred, m, dir, rec, true, false);
    }
    (dl_n, dir, rec)
}

/// Islands with fewer craft contacts than this work every pair out: the skip's own cost is not
/// worth it.
const CRAFT_SKIP_FROM: usize = 64;

/// Where packed node `i` is in the start pose, and how far it has moved since, never less than the
/// true distance. A node riding a body is where its body puts it.
#[inline(always)]
fn start_and_moved(m: &Mass, start: &Pose, now: &Pose, i: u32) -> (Vec3, Real) {
    let end = m.end(i);
    let from = end.place(m, start.pos, start.centre, start.rot);
    let d = end.place(m, now.pos, now.centre, now.rot) - from;
    (from, d.x.abs() + d.y.abs() + d.z.abs())
}

/// Whether [`push_craft_contact`] cannot push this pair now: the boxes round its two sides at the
/// substep's start are further apart, on one axis, than the radius and what the sides' nodes have
/// moved since. The push measures along the line between two points of the sides at the start,
/// which are no nearer than the boxes, and each side has moved no further than its faster end.
/// Never for a self pair, whose guard can push one that is far.
#[inline(always)]
fn craft_out_of_reach(start: &[Vec3], moved: &[Real], a: CraftSide, b: CraftSide, radius: Real) -> bool {
    let side = |(n0, n1, _): CraftSide| {
        let p = start[n0 as usize];
        if n1 == crate::island::NO_NODE {
            return (p, p, moved[n0 as usize]);
        }
        let q = start[n1 as usize];
        let low = Vec3::new(p.x.min(q.x), p.y.min(q.y), p.z.min(q.z));
        let high = Vec3::new(p.x.max(q.x), p.y.max(q.y), p.z.max(q.z));
        (low, high, moved[n0 as usize].max(moved[n1 as usize]))
    };
    let (la, ha, ma) = side(a);
    let (lb, hb, mb) = side(b);
    // The micrometre covers rounding.
    let reach = radius.max(0.0) + ma + mb + 1e-6;
    lb.x - ha.x > reach || la.x - hb.x > reach || lb.y - ha.y > reach || la.y - hb.y > reach || lb.z - ha.z > reach || la.z - hb.z > reach
}

/// The friction of [`push_craft_contact`], after its push `dl_n` along `normal` (none without a
/// push): [`contact_friction`] with `moved` how far `b` moved against `a` since the substep's start
/// (the start pose after every recovery, so recovery is never slip). The caller passes the push
/// less its recovery as `dl_n`, so the friction limit `μ · dl_n` grows with no recovery.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn craft_friction(
    s: &mut Pose,
    start: &Pose,
    m: &Mass,
    a: Endpoint,
    b: Endpoint,
    normal: Vec3,
    dl_n: Real,
    mu: Real,
) -> Vec3 {
    if dl_n == 0.0 {
        return Vec3::ZERO;
    }
    let ma = a.place(m, s.pos, s.centre, s.rot) - a.place(m, start.pos, start.centre, start.rot);
    let mb = b.place(m, s.pos, s.centre, s.rot) - b.place(m, start.pos, start.centre, start.rot);
    contact_friction(s, m, a, b, normal, dl_n, mb - ma, mu)
}

/// The one distance constraint (layout rule 6). A beam endpoint is a loose node or a point
/// riding a body. Returns `Δλ`; the ends move along the beam through [`apply_correction`], by
/// their weight times `Δλ`, in opposite senses.
///
/// `C` is current length minus rest, `w` the sum of the ends' weights along the beam and
/// `α = compliance / h²`:
///
/// `Δλ = -C / (w + α)`
///
/// The beam's spring force is `F = -Δλ / h²`, in newtons, positive in tension. Damping is not
/// in here: it is a separate velocity pass after each substep ([`damp_beam`]), so this is the
/// spring alone.
///
/// **Yield cap.** `yield_elong` is the elastic stretch at yield (`yield_strain · rest0`), so
/// the yield force is `F_y = yield_elong / compliance` and the largest `|Δλ|` is `F_y · h²`. A
/// larger correction is clamped to that, in either sign, so the spring never carries more than
/// `F_y` in any substep and the excess load goes to its neighbours in the same substep. When
/// the clamp fires the beam yields: `rest` becomes the length after the clamped move, minus
/// `yield_elong` in tension and plus it in compression (both ends move along the beam, so that
/// length is `len + w · Δλ`, no square root), and the function returns `true` so the caller
/// sets the yielded flag. With zero compliance, or an infinite or NaN `yield_elong`, there is
/// no cap. A beam between two pinned nodes (`w = 0`) is skipped: it carries no force and never
/// yields, though break still reads its length.
///
/// Returns `(Δλ, yielded)`.
#[allow(clippy::too_many_arguments)]
pub fn solve_distance(
    s: &mut Pose,
    m: &Mass,
    a: Endpoint,
    b: Endpoint,
    rest: &mut Real,
    yield_elong: Real,
    compliance: Real,
    h: Real,
) -> (Real, bool) {
    let mut lambda = 0.0;
    let (dl, yielded) =
        solve_distance_carried(s, m, a, b, *rest, yield_elong, compliance, h, &mut lambda);
    if yielded {
        let len = (b.place(m, s.pos, s.centre, s.rot) - a.place(m, s.pos, s.centre, s.rot)).length();
        *rest = if lambda < 0.0 { len - yield_elong } else { len + yield_elong };
    }
    (dl, yielded)
}

/// One XPBD distance projection carrying the substep's Lagrange multiplier `lambda` across
/// multiple passes (plan 013, phase 13.3). Holds `rest` fixed during the passes and clamps the
/// running `lambda` to `±(yield_elong / compliance) · h²` so the beam never carries more than
/// `F_y` across the substep. Plastic flow (`rest` update) happens once after the substep's passes
/// finish (return-mapping), so neighbouring beams moving in the same substep do not spuriously
/// unload a yielding beam.
#[allow(clippy::too_many_arguments)]
pub fn solve_distance_carried(
    s: &mut Pose,
    m: &Mass,
    a: Endpoint,
    b: Endpoint,
    rest: Real,
    yield_elong: Real,
    compliance: Real,
    h: Real,
    lambda: &mut Real,
) -> (Real, bool) {
    project_distance(s, m, a, b, rest, yield_elong, compliance, h, lambda, None)
}

#[allow(clippy::too_many_arguments)]
fn project_distance(
    s: &mut Pose, m: &Mass, a: Endpoint, b: Endpoint, rest: Real, yield_elong: Real,
    compliance: Real, h: Real, lambda: &mut Real, start_axis: Option<Vec3>,
) -> (Real, bool) {
    let d = b.place(m, s.pos, s.centre, s.rot) - a.place(m, s.pos, s.centre, s.rot);
    let len = d.length();
    if len == 0.0 {
        // No direction to push along. Coincident endpoints are a generator bug; 1.6 guards it.
        return (0.0, false);
    }
    // With v' = (x' - x) / h, two opposite projection impulses preserve
    // angular momentum exactly when parallel to the original separation x_b-x_a.
    // The predicted length still sets the extension and the material cap.
    let dir = match start_axis {
        Some(axis) if axis.dot(d) > 0.0 => axis / axis.length(),
        _ => d / len,
    };
    let w = a.weight(m, s.rot, dir) + b.weight(m, s.rot, dir);
    if w == 0.0 {
        return (0.0, false);
    }
    let alpha = compliance / (h * h);
    let mut dl = -((len - rest) + alpha * *lambda) / (w + alpha);
    let mut next = *lambda + dl;
    let mut yielded = false;
    if compliance > 0.0 {
        let cap = yield_elong / compliance * (h * h);
        if next < -cap {
            next = -cap; // tension: the spring is at its yield force
            dl = next - *lambda;
            yielded = true;
        } else if next > cap {
            next = cap; // compression
            dl = next - *lambda;
            yielded = true;
        }
    }
    *lambda = next;
    apply_correction(s, m, a, b, dir, dl);
    (dl, yielded)
}

/// Beam damping, as a velocity pass after each substep's velocities are derived: a damper of
/// `damping` newton-seconds per metre beside the spring, acting on the endpoints' relative
/// speed along the beam. Implicit, so it never overshoots: the relative speed `v` becomes
/// `v / (1 + β · w)` with `β = damping · h` and `w` the ends' weights along the beam, by an
/// impulse `β · v / (1 + β · w)` given to each end through its weight (a riding end's body
/// takes it as `V += p / M`, `ω += I⁻¹ (r × p)`). Positions are not touched.
///
/// Why a separate pass and not the XPBD `γ` term inside the constraint (the phase 1.3 form):
/// with one pass per substep the `γ` term sees each substep's predicted move as speed, so a
/// still, loaded structure carries damper force. Elastic beams hid that as extra sag; with
/// yield capping the spring it showed as wrong forces at rest, and a damped beam yielded when
/// spring plus damper passed `F_y`. Here a still structure has zero relative speed and zero
/// damper force, and yield reads the spring alone (ER 001, phase 1.5 damping fix).
#[allow(clippy::too_many_arguments)]
pub fn damp_beam(
    pos: &[Vec3],
    centre: &[Vec3],
    rot: &[Quat],
    v: &mut Vel,
    m: &Mass,
    a: Endpoint,
    b: Endpoint,
    damping: Real,
    h: Real,
) {
    if damping == 0.0 {
        return;
    }
    let d = b.place(m, pos, centre, rot) - a.place(m, pos, centre, rot);
    let len = d.length();
    if len == 0.0 {
        return;
    }
    let dir = d / len;
    let w = a.weight(m, rot, dir) + b.weight(m, rot, dir);
    if w == 0.0 {
        return;
    }
    let vr = dir.dot(b.velocity(m, rot, v) - a.velocity(m, rot, v));
    let beta = damping * h;
    let j = beta * vr / (1.0 + beta * w);
    a.kick(m, rot, v, dir, j, true);
    b.kick(m, rot, v, dir, j, false);
}

/// What one island's solve returns.
#[derive(Debug, PartialEq)]
pub struct SolveOutput {
    /// Events in ascending beam order, `step` left at zero for the caller to stamp. A frozen
    /// island has exactly one, the freeze event.
    pub events: Vec<Event>,
    /// Nodes of this island clamped to `max_speed` at least once this step.
    pub clamped: u32,
    /// Sum over the step's substeps of the normal impulse (`|Δλ_n − recovery| / h`, N·s) of craft
    /// contacts inside one vessel (plan 016). Read off only, never fed back.
    pub self_impulse: Real,
    /// The island hit a bad number and was frozen: the caller sets `NODE_FROZEN` on its movable
    /// nodes and riders.
    pub frozen: bool,
}

/// The island's soil under material `m`.
#[inline(always)]
fn soil_of(stiffness: &[Real; MAX_MATERIALS], damping: &[Real; MAX_MATERIALS], m: u8) -> Soil {
    Soil { stiffness: stiffness[m as usize], damping: damping[m as usize] }
}

/// Advances one island by one fixed step in `n` substeps. Per substep: predict (gravity and
/// gathered forces into velocity, move; the bodies by their own integrator,
/// [`crate::body::predict_body`]), solve every beam once in order, then the ground contacts,
/// derive velocity from the change in position (bodies against their predicted pose,
/// [`crate::body::derive_body`]), damp every beam once in order ([`damp_beam`]), then apply
/// the clamps and the bad-number check. Pinned nodes (inverse mass zero) never move. A node
/// riding a body is moved only through its body, as an [`Endpoint::Riding`] end, and is placed
/// once after the last substep (`centre + R · offset`, velocity `V + ω × r`). Yield happens
/// inside the substeps (the force cap in [`solve_distance`], which sets the `YIELDED` flag).
/// After the last substep, break is checked once and the events returned ([`check_failure`]).
///
/// **Movement clamp.** Speeds are measured from the island's [`clamp_frame`] (phase 25.3a). A
/// movable node whose speed from it is above `max_speed` has that relative velocity scaled to
/// `max_speed` (one square root, one divide) and its position reset to the substep's start
/// position plus the clamped velocity times `h`, so position and velocity stay consistent. A
/// speed that is NaN is not above anything and is left to the bad-number check. A body's linear
/// speed is scaled the same way, its pose left as it is (phase 5.2).
///
/// **Bad-number freeze.** At the end of every substep, after the clamp, each movable node's
/// position and velocity, and each body's pose and velocities, must be finite. If one is not,
/// the island stops at once: every node's position goes back to its value at the start of the
/// step (pinned nodes included, since a bad number reaches them through zero-weight
/// arithmetic), movable and riding velocities are zeroed, bodies go back to their start pose
/// with no velocity, beam `rest`, flags and `last_lambda` go back to their start-of-step
/// values, and the substep number is reported in a freeze event. Nothing else is checked or
/// emitted.
///
/// `last_lambda` ends up holding each beam's spring force from the last substep, `-Δλ / h²`,
/// in newtons, positive in tension. It never exceeds the beam's yield force, and it does not
/// include the damper (zero for a beam that just broke).
#[allow(clippy::needless_range_loop)] // explicit ascending index order is a determinism rule
/// Structural damping (phase 13.4), once per 60 Hz step after the last substep. For each
/// beam-connected piece with a rate α: its mass `M`, centre `X`, velocity `V`, angular momentum
/// `L` about `X` and inertia `I` (riders count through their body's mass, inertia and spin), and
/// `ω = I⁻¹ L`. Each loose node's velocity relative to `V + ω × (x − X)` is divided by
/// `1 + α dt`, and so are each body's velocity and spin relative to the piece's; a piece a beam
/// ties to a pinned node damps toward rest instead. Linear and angular momentum of a free piece are
/// kept by construction. A free piece whose inertia is degenerate (one node, a line) is left
/// alone. Packed order throughout; empty piece tables (no rate anywhere) cost nothing.
fn damp_structure(isl: &mut Island) {
    let pieces = isl.piece_rate.len();
    if pieces == 0 {
        return;
    }
    // The estimate's record (phase 13.6b): the velocities before, the change after. Output only.
    let before = (!isl.damp_dv.is_empty()).then(|| isl.vel.clone());
    damp_pieces(isl, pieces);
    if let Some(before) = before {
        for (i, v) in before.iter().enumerate() {
            isl.damp_dv[i] = isl.vel[i] - *v;
        }
    }
}

/// The damping of [`damp_structure`] proper, over its `pieces` (at least one).
fn damp_pieces(isl: &mut Island, pieces: usize) {
    let nodes = isl.pos.len();
    let bodies = isl.body_world.len();
    let loose = |isl: &Island, i: usize| {
        let p = isl.node_piece[i];
        (!isl.rides(i) && p != NO_PIECE && isl.piece_rate[p as usize] > 0.0).then_some(p as usize)
    };
    let in_body = |isl: &Island, b: usize| {
        let p = isl.body_piece[b];
        (p != NO_PIECE && isl.piece_rate[p as usize] > 0.0).then_some(p as usize)
    };
    let mut mass = vec![0.0 as Real; pieces];
    let mut moment = vec![Vec3::ZERO; pieces];
    let mut momentum = vec![Vec3::ZERO; pieces];
    for i in 0..nodes {
        if let Some(p) = loose(isl, i) {
            let m = 1.0 / isl.inv_mass[i];
            mass[p] += m;
            moment[p] = moment[p] + isl.pos[i] * m;
            momentum[p] = momentum[p] + isl.vel[i] * m;
        }
    }
    for b in 0..bodies {
        if let Some(p) = in_body(isl, b) {
            let m = isl.body_mass[b];
            mass[p] += m;
            moment[p] = moment[p] + isl.body_centre[b] * m;
            momentum[p] = momentum[p] + isl.body_vel[b] * m;
        }
    }
    let centre: Vec<Vec3> = (0..pieces).map(|p| moment[p] / mass[p]).collect();
    let vel: Vec<Vec3> = (0..pieces).map(|p| momentum[p] / mass[p]).collect();
    let mut spin = vec![Vec3::ZERO; pieces];
    let mut inertia = vec![Sym3::ZERO; pieces];
    for i in 0..nodes {
        if let Some(p) = loose(isl, i) {
            let m = 1.0 / isl.inv_mass[i];
            let r = isl.pos[i] - centre[p];
            spin[p] = spin[p] + r.cross(isl.vel[i] - vel[p]) * m;
            inertia[p] = inertia[p].add(Sym3::point(m, r));
        }
    }
    let world_inertia: Vec<Sym3> = (0..bodies)
        .map(|b| isl.body_inertia[b].rotated(&isl.body_rot[b].to_mat3()))
        .collect();
    for b in 0..bodies {
        if let Some(p) = in_body(isl, b) {
            let m = isl.body_mass[b];
            let r = isl.body_centre[b] - centre[p];
            spin[p] = spin[p] + r.cross(isl.body_vel[b] - vel[p]) * m + world_inertia[b].mul_vec(isl.body_omega[b]);
            inertia[p] = inertia[p].add(world_inertia[b]).add(Sym3::point(m, r));
        }
    }
    // Per piece: the kept factor and the rigid motion (zero for an anchored piece); `None` skips.
    let rigid: Vec<Option<(Real, Vec3, Vec3)>> = (0..pieces)
        .map(|p| {
            let f = 1.0 / (1.0 + isl.piece_rate[p] * STEP_SECONDS);
            if isl.piece_anchored[p] {
                Some((f, Vec3::ZERO, Vec3::ZERO))
            } else {
                degenerate_or_inverse(inertia[p]).map(|inv| (f, vel[p], inv.mul_vec(spin[p])))
            }
        })
        .collect();
    for i in 0..nodes {
        if let Some(p) = loose(isl, i) {
            if let Some((f, v, w)) = rigid[p] {
                let r = if isl.piece_anchored[p] { Vec3::ZERO } else { isl.pos[i] - centre[p] };
                let base = v + w.cross(r);
                isl.vel[i] = base + (isl.vel[i] - base) * f;
            }
        }
    }
    for b in 0..bodies {
        if let Some(p) = in_body(isl, b) {
            if let Some((f, v, w)) = rigid[p] {
                let r = if isl.piece_anchored[p] { Vec3::ZERO } else { isl.body_centre[b] - centre[p] };
                let base = v + w.cross(r);
                isl.body_vel[b] = base + (isl.body_vel[b] - base) * f;
                isl.body_omega[b] = w + (isl.body_omega[b] - w) * f;
            }
        }
    }
    if bodies > 0 {
        for i in 0..nodes {
            if isl.rides(i) {
                let b = isl.node_body[i] as usize;
                isl.vel[i] = isl.body_vel[b] + isl.body_omega[b].cross(isl.pos[i] - isl.body_centre[b]);
            }
        }
    }
}

/// The velocity the movement clamp measures from (plan 025, phase 25.3a): the mass-weighted mean
/// of the island's movable node and body velocities as they stand, in ascending order, or zero if
/// any node is pinned (held still or moved by the host) or the island has no mass. An island at
/// rest or anchored to the ground gets exactly zero, so its clamp is the old absolute one, bit for
/// bit; a craft coasting at orbital speed is clamped only for motion within itself.
pub fn clamp_frame(isl: &Island) -> Vec3 {
    let mut sum = Vec3::ZERO;
    let mut mass: Real = 0.0;
    for i in 0..isl.pos.len() {
        if isl.inv_mass[i] == 0.0 {
            if isl.rides(i) {
                continue;
            }
            return Vec3::ZERO;
        }
        let m = 1.0 / isl.inv_mass[i];
        sum = sum + isl.vel[i] * m;
        mass += m;
    }
    for b in 0..isl.body_vel.len() {
        let m = isl.body_mass[b];
        sum = sum + isl.body_vel[b] * m;
        mass += m;
    }
    if mass > 0.0 && mass.is_finite() {
        let v = sum * (1.0 / mass);
        if v.is_finite() {
            return v;
        }
    }
    Vec3::ZERO
}

// Pressure follows the skin. Holding the initial normals in world space
// through a turn injects spin under compression. Keep the original packed
// forces for the estimate and apply only the difference at each substep.
fn follow_pressure(isl: &mut Island, start: &[Vec3], h: Real) {
    for chamber in &isl.pressure {
        let initial = (chamber.inside - chamber.outside) / 6.0;
        let mut scale = initial;
        if chamber.volume > 0.0 {
            // Isothermal gas. Expansion during a rupture must reduce the
            // pressure before the next face load, even within a single tick.
            let origin = isl.pos[chamber.faces[0][0] as usize];
            let mut six_v = 0.0;
            for face in &chamber.faces {
                let [a, b, c] = face.map(|i| isl.pos[i as usize] - origin);
                six_v += a.dot(b.cross(c));
            }
            scale = if chamber.liquid > 0.0 && six_v > 0.0 {
                // Compress only the gas. Bound the singularity during a
                // catastrophic fold to 100x this step's initial pressure.
                let gas = chamber.volume - chamber.liquid;
                let six_gas = (six_v - 6.0 * chamber.liquid).max(0.06 * gas);
                chamber.inside * gas / six_gas - chamber.outside / 6.0
            } else if six_v > 0.0 {
                chamber.inside * chamber.volume / six_v - chamber.outside / 6.0
            } else { 0.0 };
        }
        for face in &chamber.faces {
            let [a, b, c] = face.map(|i| i as usize);
            let normal = |p: &[Vec3]| (p[b] - p[a]).cross(p[c] - p[a]);
            let impulse = (normal(&isl.pos) * scale - normal(start) * initial) * h;
            for i in [a, b, c] {
                isl.vel[i] = isl.vel[i] + impulse * isl.inv_mass[i];
            }
        }
    }
}

pub fn solve_island(isl: &mut Island, n: u32, max_speed: Real) -> SolveOutput {
    let h = STEP_SECONDS / n as Real;
    let nodes = isl.pos.len();
    let beams = isl.beam_a.len();
    let mut skin = Vec::new();
    if !isl.pressure.is_empty() {
        skin.resize(nodes, false);
        for chamber in &isl.pressure {
            for &node in chamber.faces.iter().flatten() { skin[node as usize] = true; }
        }
    }
    let bodies = isl.body_world.len();
    let mut prev = isl.pos.clone();
    let mut prev_centre = isl.body_centre.clone();
    let mut prev_rot = isl.body_rot.clone();
    let flags_before = isl.beam_flags.clone();
    let start_pos = isl.pos.clone();
    let start_vel = isl.vel.clone();
    let start_centre = isl.body_centre.clone();
    let start_rot = isl.body_rot.clone();
    let start_rest = isl.rest.clone();
    let start_lambda = isl.last_lambda.clone();
    let mut was_clamped = vec![false; nodes];
    // The clamp's frame (plan 025, phase 25.3a): the island's mass-weighted mean velocity at the
    // step's start, or still if any node is pinned. A craft in orbit moves at kilometres per
    // second as one piece; only motion relative to the rest of its island can be a runaway.
    let frame = clamp_frame(isl);
    // Ground points (phase 20.3): the node contacts, then under a planet the midpoint of each
    // body's inner beam in ground contact, one more point of its body ([`Island::inner_a`]). A
    // body meets a curve where its live beams did (a tank ring's cross beams under the rim's
    // sag), and every point of it takes the shared push, the friction batch and the hold
    // together: pushed one by one after the corners, a rigid stack rocked on its centre for
    // 500 steps on the 250 m planet. Off a planet the list is the node contacts alone, the same
    // values in the same order.
    let nc = isl.contact_node.len();
    let nb = isl.beam_a.len();
    // Off-centre contacts use the point solver on flat maps too.
    let point_beams = isl.planet.is_some() || !isl.beam_t.is_empty();
    let has_gvel = !isl.contact_vel.is_empty() || !isl.beam_contact_vel.is_empty();
    let mut g_end: Vec<Endpoint> = Vec::with_capacity(nc);
    let mut g_radius: Vec<Real> = Vec::with_capacity(nc);
    let mut g_normal: Vec<Vec3> = isl.contact_normal.clone();
    let mut g_offset: Vec<Real> = isl.contact_offset.clone();
    let mut g_material: Vec<u8> = isl.contact_material.clone();
    let mut g_vel: Vec<Vec3> = if has_gvel {
        if isl.contact_vel.len() == nc { isl.contact_vel.clone() } else { vec![Vec3::ZERO; nc] }
    } else {
        Vec::new()
    };
    // Per inner ground point: its beam contact, and its two packed nodes.
    let mut g_inner: Vec<(usize, u32, u32, Real)> = Vec::new();
    {
        let m = mass!(isl);
        for c in 0..nc {
            let i = isl.contact_node[c];
            g_end.push(m.end(i));
            g_radius.push(isl.radius[i as usize]);
        }
        for c in 0..isl.beam_contact.len() {
            let k = isl.beam_contact[c] as usize;
            if k < nb && !point_beams {
                continue;
            }
            let (a, b) = if k < nb { (isl.beam_a[k], isl.beam_b[k]) } else { (isl.inner_a[k - nb], isl.inner_b[k - nb]) };
            let (ra, rb) = (isl.radius[a as usize], isl.radius[b as usize]);
            let t = isl.ground_fraction(c);
            g_end.push(if t == 0.5 { midpoint(&m, a, b) } else { craft_end(&m, (a, b, t)) });
            g_radius.push(if ra < rb { ra } else { rb });
            g_normal.push(isl.beam_contact_normal[c]);
            g_offset.push(isl.beam_contact_offset[c]);
            g_material.push(isl.beam_contact_material[c]);
            if has_gvel {
                g_vel.push(isl.beam_contact_vel.get(c).copied().unwrap_or(Vec3::ZERO));
            }
            g_inner.push((c, a, b, t));
        }
    }
    let ng = g_end.len();
    let mut g_prev_offset: Vec<Real> = if has_gvel { g_offset.clone() } else { Vec::new() };
    let mut beam_offset: Vec<Real> = if has_gvel { isl.beam_contact_offset.clone() } else { Vec::new() };
    let mut beam_prev_offset: Vec<Real> = if has_gvel { isl.beam_contact_offset.clone() } else { Vec::new() };
    let has_wvel = !isl.wheel_vel.is_empty();
    let mut wheel_offset: Vec<Real> = if has_wvel { isl.wheel_offset.clone() } else { Vec::new() };
    let mut wheel_prev_offset: Vec<Real> = if has_wvel { isl.wheel_offset.clone() } else { Vec::new() };
    let mut pushes = vec![(0.0 as Real, Vec3::ZERO); ng];
    // Scratch for [`patch_push`]: per body, then each contact's fresh overlap.
    let mut patch = vec![(0.0 as Real, Vec3::ZERO, Vec3::ZERO, 0.0 as Real, 0u32); bodies];
    let mut fresh = vec![0.0 as Real; ng];
    // Each node and beam contact's overlap at the substep's start, read before any contact
    // drains (phase 15.13): the recovery cap holds per end, not once per contact touching it.
    let mut base = vec![0.0 as Real; ng];
    let mut beam_base = vec![0.0 as Real; isl.beam_contact.len()];
    // Scratch for the shared friction pass (plan 013): per body, its touching corners; then each
    // contact's friction step, found before any is applied.
    let mut touching = vec![0u32; bodies];
    // Scratch for rolling resistance: per body, its ground points' summed push, and their
    // push-weighted normal and place.
    let mut roll = vec![(0.0 as Real, Vec3::ZERO, Vec3::ZERO); if isl.hold { bodies } else { 0 }];
    // The bodies no live beam, joint or wheel ties to anything: rolling resistance turns only
    // these. A body held by live structure (a foot pad under its leg) is damped through it, and
    // pinning its turn there made the legged hopper's pads creep under their legs' pull.
    let mut alone = vec![isl.hold; if isl.hold { bodies } else { 0 }];
    if isl.hold && bodies > 0 {
        let mut tie = |i: u32| {
            if let Some(&b) = isl.node_body.get(i as usize) {
                if b != NO_BODY {
                    alone[b as usize] = false;
                }
            }
        };
        for k in 0..isl.beam_a.len() {
            tie(isl.beam_a[k]);
            tie(isl.beam_b[k]);
        }
        for ends in &isl.joint_ends {
            for &i in ends {
                tie(i);
            }
        }
        for ends in &isl.wheel_ends {
            for &i in ends {
                tie(i);
            }
        }
    }
    let mut stick = vec![(Vec3::ZERO, 0.0 as Real); ng];
    let mut used = vec![0.0 as Real; if isl.hold { ng } else { 0 }];
    // Each body's pose at the substep's start before any recovery moved it, and the friction each
    // corner spent on the recovery's own slide.
    let mut unmoved = vec![(Vec3::ZERO, Quat::IDENTITY); if isl.hold { bodies } else { 0 }];
    let mut slid = vec![0.0 as Real; ng];
    let mut craft_used: Vec<Real> = Vec::new();
    // The stress estimate (phase 5.7) asks for each node's contact impulse over the step by
    // sizing `contact_impulse`; empty, nothing is recorded. Read off only, never fed back.
    let record = !isl.contact_impulse.is_empty();
    let mut recovered = vec![0.0 as Real; if record { ng } else { 0 }];
    // Each contact's normal impulse summed over the substeps, for the deform stamp (phase 7.2).
    // Read off only, never fed back.
    isl.contact_jn.clear();
    isl.contact_jn.resize(isl.contact_node.len(), 0.0);
    isl.beam_contact_jn.clear();
    isl.beam_contact_jn.resize(isl.beam_contact.len(), 0.0);
    isl.wheel_jn.clear();
    isl.wheel_jn.resize(isl.wheel_contact.len(), 0.0);
    // And each craft contact's (plan 024, phase 24.1), for the impact events.
    isl.craft_jn.clear();
    isl.craft_jn.resize(isl.craft_a.len(), 0.0);
    let mut clamped = 0u32;
    let mut self_impulse: Real = 0.0;
    // Joints (phase 5.5): their kernel ends, the angle at the step's start, and each substep's
    // start angle for the drives.
    let joints = isl.joint_world.len();
    let joint_ends: Vec<[Endpoint; 6]> = {
        let m = mass!(isl);
        isl.joint_ends.iter().map(|e| e.map(|i| m.end(i))).collect()
    };
    let unit_at = |isl: &Island, j: usize| -> [Real; 3] {
        let m = mass!(isl);
        let p = joint_ends[j].map(|x| x.place(&m, &isl.pos, &isl.body_centre, &isl.body_rot));
        unit_measure(p, isl.joint_spec[j].zero, isl.joint_spec[j].slide_zero)
    };
    let joint_angle_at = |isl: &Island, j: usize| -> Real {
        let m = mass!(isl);
        if isl.joint_spec[j].kind == JOINT_UNIT {
            return unit_at(isl, j)[0];
        }
        if isl.joint_spec[j].kind == JOINT_SLIDER {
            let p = joint_ends[j].map(|x| x.place(&m, &isl.pos, &isl.body_centre, &isl.body_rot));
            return slide_position(p, isl.joint_spec[j].slide_zero).unwrap_or(Real::NAN);
        }
        match geometry(
            &m,
            &isl.pos,
            &isl.body_centre,
            &isl.body_rot,
            &joint_ends[j],
            isl.joint_spec[j].zero,
        ) {
            Some(g) => g.angle,
            None => Real::NAN,
        }
    };
    let joint_start: Vec<Real> = (0..joints).map(|j| joint_angle_at(isl, j)).collect();
    // Craft contacts (phase 8.5): each one's sides and kernel ends in the current substep (the
    // nearest points found again at every substep's start), and its push.
    let crafts = isl.craft_radius.len();
    let mut craft_sides: Vec<(CraftSide, CraftSide)> = (0..crafts).map(|c| (isl.craft_a[c], isl.craft_b[c])).collect();
    let mut craft_ends = vec![(Endpoint::Fixed, Endpoint::Fixed); crafts];
    let mut craft_push = vec![(0.0 as Real, Vec3::ZERO, 0.0 as Real); crafts];
    let mut phi0 = joint_start.clone();
    let mut unit0 = vec![[Real::NAN; 3]; joints];
    let mut joint_torque = vec![0.0 as Real; joints];
    let mut joint_peak = vec![0.0 as Real; joints];
    // Locks (phase 14.1): held until one breaks, then off for the rest of the step.
    let mut lock_on: Vec<bool> = isl.joint_spec.iter().map(|j| j.locked).collect();
    let mut joint_broke = vec![false; joints];
    // Pin thresholds (plan 028, phase 28.4): each pin's push over the whole step, as a vector.
    let mut pin_push = vec![Vec3::ZERO; joints];
    // Characters (plan 028, phase 28.0): the assist's work, the substeps each had a term at its
    // cap, and the normal impulses seen so far (to read each substep's load from the difference).
    let nchars = isl.chars.len();
    // Each character's own rigid bodies, torso and legs: what its parts touching each other are
    // told apart from the world by (phase 28.3). Only for one that rights itself.
    let char_own: Vec<Vec<u32>> = (0..nchars)
        .map(|c| {
            let ch = &isl.chars[c];
            if !(ch.air_cap > 0.0) {
                return Vec::new();
            }
            let mut own = vec![isl.node_body[ch.node as usize]];
            for k in 0..ch.leg_count as usize {
                for j in [ch.leg_hip[k], ch.leg_knee[k], ch.leg_ankle[k]] {
                    if j != crate::character::NO_LEG {
                        own.extend(isl.joint_ends[j as usize].iter().map(|&n| isl.node_body[n as usize]));
                    }
                }
            }
            own.sort_unstable();
            own.dedup();
            own
        })
        .collect();
    let mut char_work: Real = 0.0;
    let mut char_capped_subs = vec![0u32; nchars];
    let mut char_load = vec![0.0 as Real; nchars];
    // In the air at the last substep (phase 28.3).
    let mut char_airborne = vec![false; nchars];
    let mut char_ground_jn: Vec<Real> = if nchars > 0 { isl.contact_jn.clone() } else { Vec::new() };
    let mut char_craft_jn: Vec<Real> = if nchars > 0 { isl.craft_jn.clone() } else { Vec::new() };
    // Craft pairs out of reach are passed over (plan 038, 38.12), which changes nothing they would
    // have done. A character reads every pair's points, so not with one.
    let skipping = crafts >= CRAFT_SKIP_FROM && nchars == 0;
    // Per node: its place in the start pose and how far it has moved since. A push moves the pair's
    // own nodes, and with a node on a body, every node that body carries.
    let mut placed: Vec<Vec3> = if skipping { vec![Vec3::ZERO; nodes] } else { Vec::new() };
    let mut moved: Vec<Real> = if skipping { vec![0.0; nodes] } else { Vec::new() };
    let mut riders: Vec<Vec<u32>> = vec![Vec::new(); if skipping { bodies } else { 0 }];
    if skipping {
        for (i, &b) in isl.node_body.iter().enumerate() {
            if b != NO_BODY {
                riders[b as usize].push(i as u32);
            }
        }
    }
    let (mut at_pos, mut at_centre, mut at_rot) = (Vec::new(), Vec::new(), Vec::new());
    for substep in 1..=n {
        if substep > 1 && !isl.pressure.is_empty() {
            follow_pressure(isl, &start_pos, h);
        }
        if substep > 1 {
            for j in 0..joints {
                phi0[j] = joint_angle_at(isl, j);
            }
        }
        for j in 0..joints {
            if isl.joint_spec[j].kind == JOINT_UNIT && !isl.joint_spec[j].dead {
                unit0[j] = unit_at(isl, j);
                phi0[j] = unit0[j][0];
            }
        }
        for i in 0..nodes {
            prev[i] = isl.pos[i];
            let w = isl.inv_mass[i];
            if w == 0.0 {
                continue;
            }
            let acc = gravity_at(&isl.planet, isl.pos[i]) + isl.force[i] * w;
            isl.vel[i] = isl.vel[i] + acc * h;
            isl.pos[i] = isl.pos[i] + isl.vel[i] * h;
        }
        for b in 0..bodies {
            prev_centre[b] = isl.body_centre[b];
            prev_rot[b] = isl.body_rot[b];
            predict_body(isl, b, h);
        }
        {
            let m = mass!(isl);
            let mut s = Pose {
                pos: &mut isl.pos,
                centre: &mut isl.body_centre,
                rot: &mut isl.body_rot,
            };
            // The symmetric sweep (plan 013, phase 13.3): every beam twice per substep, first in
            // ascending order then in descending order, carrying the XPBD Lagrange multiplier
            // `lambda` across the two passes. One forward pass is not energy-stable on a loaded
            // stack (ER 013, 13.2b); this is, while keeping exact static stiffness and yield caps.
            // `last_lambda` holds the running `lambda` during the two passes and ends as `-λ / h²`.
            for k in 0..beams {
                isl.last_lambda[k] = 0.0;
            }
            for pass in 0..2 {
                for i in 0..beams {
                    let k = if pass == 0 { i } else { beams - 1 - i };
                    // No original length means no strain scale, so no cap (a generator bug 1.6 guards).
                    let yield_elong = if isl.rest0[k] == 0.0 {
                        Real::INFINITY
                    } else {
                        isl.yield_strain[k] * isl.rest0[k]
                    };
                    // A rope (phase 23.3) is a one-sided clamp decided in this pass from its
                    // current length: slack, it gives no correction and its multiplier resets.
                    // Taut with `lambda` at or below zero, the projection keeps it in tension.
                    if isl.beam_flags[k] & BEAM_ROPE != 0 {
                        let a = m.end(isl.beam_a[k]);
                        let b = m.end(isl.beam_b[k]);
                        let len = (b.place(&m, s.pos, s.centre, s.rot)
                            - a.place(&m, s.pos, s.centre, s.rot))
                        .length();
                        if len <= isl.rest[k] {
                            isl.last_lambda[k] = 0.0;
                            continue;
                        }
                    }
                    let a = isl.beam_a[k] as usize;
                    let b = isl.beam_b[k] as usize;
                    let axis = (!skin.is_empty() && skin[a] && skin[b]).then(|| prev[b] - prev[a]);
                    let (_, _) = project_distance(
                        &mut s,
                        &m,
                        m.end(isl.beam_a[k]),
                        m.end(isl.beam_b[k]),
                        isl.rest[k],
                        yield_elong,
                        isl.compliance[k],
                        h,
                        &mut isl.last_lambda[k],
                        axis,
                    );
                }
            }
            // Return-mapping plastic flow: any beam still on its yield cap after both passes
            // advances `rest` to match its end-of-substep length minus/plus `yield_elong`.
            let h2 = h * h;
            for k in 0..beams {
                let lam = isl.last_lambda[k];
                let c = isl.compliance[k];
                if c > 0.0 && isl.rest0[k] != 0.0 {
                    let yield_elong = isl.yield_strain[k] * isl.rest0[k];
                    let cap = yield_elong / c * h2;
                    if yield_elong > 0.0 && lam <= -cap {
                        let a = m.end(isl.beam_a[k]);
                        let b = m.end(isl.beam_b[k]);
                        let len = (b.place(&m, s.pos, s.centre, s.rot)
                            - a.place(&m, s.pos, s.centre, s.rot))
                        .length();
                        let target = len - yield_elong;
                        if target > isl.rest[k] {
                            isl.rest[k] = target;
                        }
                        isl.beam_flags[k] |= BEAM_YIELDED;
                    } else if yield_elong > 0.0 && lam >= cap {
                        let a = m.end(isl.beam_a[k]);
                        let b = m.end(isl.beam_b[k]);
                        let len = (b.place(&m, s.pos, s.centre, s.rot)
                            - a.place(&m, s.pos, s.centre, s.rot))
                        .length();
                        let target = len + yield_elong;
                        if target < isl.rest[k] {
                            isl.rest[k] = target;
                        }
                        isl.beam_flags[k] |= BEAM_YIELDED;
                    }
                }
                isl.last_lambda[k] = -lam / h2;
            }
            if !isl.mean_lambda.is_empty() {
                for k in 0..beams {
                    isl.mean_lambda[k] += isl.last_lambda[k] / n as Real;
                }
            }
            // Joints after the beams, before the ground, in ascending joint order (phase 5.5).
            for j in 0..joints {
                let out = if isl.joint_spec[j].kind == JOINT_UNIT {
                    if isl.joint_spec[j].dead || joint_broke[j] {
                        continue;
                    }
                    solve_unit(
                        &mut s,
                        &m,
                        &isl.joint_ends[j],
                        &joint_ends[j],
                        &isl.joint_spec[j],
                        unit0[j],
                        pin_push[j],
                        isl.joint_spec[j].unit_break * (h * h) * n as Real,
                        h,
                    )
                } else if isl.joint_spec[j].kind == JOINT_SLIDER {
                    solve_slider(
                        &mut s,
                        &m,
                        &isl.joint_ends[j],
                        &joint_ends[j],
                        &isl.joint_spec[j],
                        phi0[j],
                        lock_on[j],
                        h,
                    )
                } else {
                    solve_joint(
                        &mut s,
                        &m,
                        &isl.joint_ends[j],
                        &joint_ends[j],
                        &isl.joint_spec[j],
                        phi0[j],
                        lock_on[j],
                        h,
                    )
                };
                if out.broke {
                    lock_on[j] = false;
                    joint_broke[j] = true;
                }
                pin_push[j] = pin_push[j] + out.push;
                let t = out.torque;
                joint_torque[j] = t;
                let a = if t < 0.0 { -t } else { t };
                if a > joint_peak[j] {
                    joint_peak[j] = a;
                }
            }
            // Characters' balance assist (plan 028, phase 28.0): after the beams and joints,
            // before the ground, so the contacts take the load from the pose the assist wants.
            if nchars > 0 {
                let support: Vec<crate::character::Support> = (0..nchars)
                    .map(|c| {
                        let ch = &isl.chars[c];
                        let feet = ch.foot_first..ch.foot_first + ch.foot_count;
                        let load = if substep == 1 {
                            crate::character::weight_at(&isl.planet, s.pos[ch.node as usize], 1.0 / m.body[m.node_body[ch.node as usize] as usize])
                        } else {
                            char_load[c]
                        };
                        // The ground under the feet for torso levelling and the slope gait.
                        let mut normal = Vec3::ZERO;
                        if ch.level_ground != 0 || ch.leg_count > 0 {
                            for k in 0..nc {
                                if feet.contains(&isl.contact_node[k]) {
                                    normal = normal + isl.contact_normal[k];
                                }
                            }
                            let l = normal.length();
                            normal = if l > 0.0 { normal / l } else { Vec3::ZERO };
                        }
                        // Nothing outside itself near any of its parts: a character that rights itself is in the air.
                        let airborne = ch.air_cap > 0.0 && {
                            let any = |n: u32| feet.contains(&n) || char_own[c].binary_search(&m.node_body[n as usize]).is_ok();
                            !(0..nc).any(|k| any(isl.contact_node[k]))
                                && !(0..crafts).any(|k| {
                                    let (sa, sb) = craft_sides[k];
                                    let side = |s: CraftSide| any(s.0) || (s.1 != crate::island::NO_NODE && any(s.1));
                                    side(sa) != side(sb)
                                })
                        };
                        // A rising character rests on any node of its body, not only its feet.
                        let body = m.node_body[ch.node as usize];
                        let rising = ch.state == crate::character::CHAR_RISING;
                        let mine = |n: u32| feet.contains(&n) || (rising && m.node_body[n as usize] == body);
                        for k in 0..nc {
                            if mine(isl.contact_node[k]) {
                                let mu = isl.mat_friction[isl.contact_material[k] as usize];
                                return crate::character::Support { end: Some(Endpoint::Fixed), mu, load, normal, airborne };
                            }
                        }
                        for k in 0..crafts {
                            let (sa, sb) = craft_sides[k];
                            let in_side = |side: CraftSide| mine(side.0) || (side.1 != crate::island::NO_NODE && mine(side.1));
                            if in_side(sa) && !in_side(sb) {
                                return crate::character::Support { end: Some(craft_end(&m, sb)), mu: isl.craft_mu, load, normal, airborne };
                            }
                            if in_side(sb) && !in_side(sa) {
                                return crate::character::Support { end: Some(craft_end(&m, sa)), mu: isl.craft_mu, load, normal, airborne };
                            }
                        }
                        crate::character::Support { end: None, mu: 0.0, load, normal, airborne }
                    })
                    .collect();
                for c in 0..nchars {
                    char_airborne[c] = support[c].airborne;
                }
                let mut capped = vec![false; nchars];
                let v = Vel {
                    node: &mut isl.vel,
                    lin: &mut isl.body_vel,
                    ang: &mut isl.body_omega,
                };
                char_work += crate::character::assist_substep(
                    &mut s,
                    &m,
                    &v,
                    &isl.chars,
                    &isl.body_inertia,
                    &isl.planet,
                    &support,
                    h,
                    &mut capped,
                );
                for c in 0..nchars {
                    if capped[c] {
                        char_capped_subs[c] += 1;
                    }
                }
            }
            // Ground contacts after the beams: node contacts in ascending packed node order,
            // then beam midpoints in ascending beam order (phases 3.2 and 3.3).
            let mut start = Pose {
                pos: &mut prev,
                centre: &mut prev_centre,
                rot: &mut prev_rot,
            };
            let mut pred = Pose {
                pos: &mut [],
                centre: &mut isl.body_pred_centre,
                rot: &mut isl.body_pred_rot,
            };
            // Node contacts in two passes: every push, then every friction (phase 5.3). A
            // loose node's contact touches only that node, so for loose nodes this is the same
            // arithmetic as one pass; for a body's corners it keeps one corner's push from
            // tilting the body under another corner's friction.
            //
            // A body's corners on hard ground first take one shared push (the walk of ER 008,
            // 8.8): pushed one by one in a fixed order, the first corner's push tilts the
            // body onto the others and the load lands by order, which kept a resting rigid body
            // rocking at centimetres per second and walking millimetres per second. The
            // per-corner pass below then takes whatever overlap the shared push left.
            for c in 0..ng {
                base[c] = start_overlap(&start, &m, g_end[c], g_radius[c], g_normal[c], g_offset[c]);
                if has_gvel {
                    g_prev_offset[c] = g_offset[c];
                    g_offset[c] += g_normal[c].dot(g_vel[c]) * h;
                }
            }
            for c in 0..isl.beam_contact.len() {
                let k = isl.beam_contact[c] as usize;
                if k >= nb || point_beams {
                    continue; // a ground point above
                }
                let (a, b) = (isl.beam_a[k], isl.beam_b[k]);
                let (ra, rb) = (isl.radius[a as usize], isl.radius[b as usize]);
                let r = if ra < rb { ra } else { rb };
                let off = if has_gvel { beam_offset[c] } else { isl.beam_contact_offset[c] };
                beam_base[c] = start_overlap(&start, &m, Endpoint::Point(a, b, 0.5), r, isl.beam_contact_normal[c], off);
                if has_gvel {
                    beam_prev_offset[c] = off;
                    let bv = isl.beam_contact_vel.get(c).copied().unwrap_or(Vec3::ZERO);
                    beam_offset[c] = off + isl.beam_contact_normal[c].dot(bv) * h;
                }
            }
            for (b, u) in unmoved.iter_mut().enumerate() {
                *u = (start.centre[b], start.rot[b]);
            }
            if bodies > 0 {
                let ground = Ground {
                    end: &g_end[..nc],
                    normal: &g_normal[..nc],
                    offset: &g_offset[..nc],
                    prev_offset: if has_gvel { &g_prev_offset[..nc] } else { &g_offset[..nc] },
                    material: &g_material[..nc],
                    stiffness: &isl.mat_stiffness,
                    radius: &g_radius[..nc],
                };
                patch_push(&mut s, &start, &m, &ground, &mut patch, &mut fresh, &mut pushes);
                for p in &mut pushes[nc..] {
                    *p = (0.0, Vec3::ZERO);
                }
            }
            for c in 0..ng {
                let (dl_n, p0, rec) = if has_gvel {
                    push_ground_contact_moving(
                        &mut s,
                        &mut start,
                        &mut pred,
                        &m,
                        g_end[c],
                        g_radius[c],
                        g_normal[c],
                        g_offset[c],
                        g_prev_offset[c],
                        soil_of(&isl.mat_stiffness, &isl.mat_damping, g_material[c]),
                        h,
                        Some(base[c]),
                    )
                } else {
                    push_ground_contact_from(
                        &mut s,
                        &mut start,
                        &mut pred,
                        &m,
                        g_end[c],
                        g_radius[c],
                        g_normal[c],
                        g_offset[c],
                        soil_of(&isl.mat_stiffness, &isl.mat_damping, g_material[c]),
                        h,
                        Some(base[c]),
                    )
                };
                // The corner's share of its body's shared push counts as its own push: in its
                // friction limit, its normal impulse and its stress.
                let dl_n = if bodies > 0 { dl_n + pushes[c].0 } else { dl_n };
                pushes[c] = (dl_n, p0);
                if c < nc {
                    isl.contact_jn[c] += (dl_n - rec) / h;
                } else {
                    isl.beam_contact_jn[g_inner[c - nc].0] += (dl_n - rec) / h;
                }
                if record {
                    recovered[c] = rec;
                }
            }
            // Friction, every contact's step found from one pose and then applied (plan 013). Taken
            // one corner after another, each corner's sticking turns the body and moves the
            // others, and the order fed a ring of corners a steady wobble (ER 013). A corner of a
            // body with `n` touching corners takes back `1/n` of its slip, up to its own full limit,
            // so a body that sticks is held once, not `n` times, and one that slides still feels
            // the whole `mu` of every corner. A free node has `n` one: what it did before.
            if bodies > 0 {
                touching.fill(0);
                for c in 0..ng {
                    if let Endpoint::Riding(b, _) = g_end[c] {
                        if pushes[c].0 != 0.0 {
                            touching[b as usize] += 1;
                        }
                    }
                }
            }
            // Parking on: the recovery's own slide. Digging one corner out turns the body, which
            // swings its corners along the ground, and the start pose takes the same move, so the
            // friction below never sees it. Friction on a tall body sinks a corner a little every
            // substep, so a 55 m rocket on four feet walked 1.7 mm/s under a steady lean. Each
            // corner takes the slide back within its `mu * dl_n`, on every pose the recovery moved,
            // so no velocity comes of it. What it spends here the friction below does not have.
            if isl.hold && bodies > 0 {
                slid.fill(0.0);
                for _ in 0..HOLD_PASSES {
                    let mut any = false;
                    for c in 0..ng {
                        stick[c] = (Vec3::ZERO, 0.0);
                        let Endpoint::Riding(b, offset) = g_end[c] else { continue };
                        let b = b as usize;
                        let mu = isl.mat_friction[g_material[c] as usize];
                        let left = if mu > 0.0 { pushes[c].0 - slid[c] / mu } else { 0.0 };
                        if !(left > 0.0) || (start.centre[b] == unmoved[b].0 && start.rot[b] == unmoved[b].1) {
                            continue;
                        }
                        let was = unmoved[b].0 + unmoved[b].1.rotate(offset);
                        stick[c] = ground_friction_from(&start, &m, g_end[c], g_normal[c], left, was, mu, touching[b].max(1) as Real);
                    }
                    for c in 0..ng {
                        let (along, dl_t) = stick[c];
                        if dl_t != 0.0 {
                            any = true;
                            slid[c] += dl_t;
                            g_end[c].shift(&mut s, &m, along, -dl_t, true, true);
                            g_end[c].shift(&mut start, &m, along, -dl_t, true, true);
                            g_end[c].shift(&mut pred, &m, along, -dl_t, true, false);
                        }
                    }
                    if !any {
                        break;
                    }
                }
            }
            for c in 0..ng {
                let (dl_n, p0) = pushes[c];
                let dl_n = if slid[c] > 0.0 { (dl_n - slid[c] / isl.mat_friction[g_material[c] as usize]).max(0.0) } else { dl_n };
                let end = g_end[c];
                let n = match end {
                    Endpoint::Riding(b, _) => touching[b as usize].max(1),
                    _ => 1,
                };
                stick[c] = if has_gvel {
                    ground_friction_step_vel(
                        &s,
                        &start,
                        &m,
                        end,
                        g_normal[c],
                        dl_n,
                        p0,
                        isl.mat_friction[g_material[c] as usize],
                        n as Real,
                        g_vel[c],
                        h,
                    )
                } else {
                    ground_friction_step(
                        &s,
                        &start,
                        &m,
                        end,
                        g_normal[c],
                        dl_n,
                        p0,
                        isl.mat_friction[g_material[c] as usize],
                        n as Real,
                    )
                };
            }
            for c in 0..ng {
                let (along, dl_t) = stick[c];
                if dl_t != 0.0 {
                    apply_correction(&mut s, &m, Endpoint::Fixed, g_end[c], along, -dl_t);
                }
                let fr = along * -dl_t;
                let dl_n = pushes[c].0;
                if record {
                    let j = (g_normal[c] * (dl_n - recovered[c]) + fr) / h;
                    if c < nc {
                        let i = isl.contact_node[c] as usize;
                        isl.contact_impulse[i] = isl.contact_impulse[i] + j;
                    } else {
                        let (_, a, b, t) = g_inner[c - nc];
                        isl.contact_impulse[a as usize] = isl.contact_impulse[a as usize] + j * (1.0 - t);
                        isl.contact_impulse[b as usize] = isl.contact_impulse[b as usize] + j * t;
                    }
                }
            }
            // Parking on (phase 20.3): the pass above takes back `1/n` of each corner's slip from
            // one pose, and a body's turn leaves part of it, so a rigid foot pad on two corners
            // under a steady sideways load crept 3.7 mm/s and its hopper never parked. More passes
            // take back what is left (about two thirds a pass), each within what remains of the
            // corner's `mu * dl_n`; six still let it creep 8 mm in 800 steps, twelve hold it.
            if isl.hold {
                for c in 0..ng {
                    used[c] = slid[c] + stick[c].1;
                }
                for _ in 0..HOLD_PASSES {
                    for c in 0..ng {
                        let (dl_n, p0) = pushes[c];
                        let end = g_end[c];
                        let n = match end {
                            Endpoint::Riding(b, _) => touching[b as usize].max(1),
                            _ => 1,
                        };
                        let mu = isl.mat_friction[g_material[c] as usize];
                        let left = if mu > 0.0 { dl_n - used[c] / mu } else { 0.0 };
                        stick[c] = if left > 0.0 {
                            if has_gvel {
                                ground_friction_step_vel(&s, &start, &m, end, g_normal[c], left, p0, mu, n as Real, g_vel[c], h)
                            } else {
                                ground_friction_step(&s, &start, &m, end, g_normal[c], left, p0, mu, n as Real)
                            }
                        } else {
                            (Vec3::ZERO, 0.0)
                        };
                    }
                    for c in 0..ng {
                        let (along, dl_t) = stick[c];
                        if dl_t != 0.0 {
                            apply_correction(&mut s, &m, Endpoint::Fixed, g_end[c], along, -dl_t);
                            used[c] += dl_t;
                            if record {
                                let j = along * (-dl_t / h);
                                if c < nc {
                                    let i = isl.contact_node[c] as usize;
                                    isl.contact_impulse[i] = isl.contact_impulse[i] + j;
                                } else {
                                    let (_, a, b, t) = g_inner[c - nc];
                                    isl.contact_impulse[a as usize] = isl.contact_impulse[a as usize] + j * (1.0 - t);
                                    isl.contact_impulse[b as usize] = isl.contact_impulse[b as usize] + j * t;
                                }
                            }
                        }
                    }
                }
            }
            // Rolling resistance ([`ROLL_ARM`]): each touching body's turn this substep about the
            // ground's axes is taken back, up to the couple its ground points can give.
            // A beam on the ground at its midpoint resists see-sawing about it the same way: the
            // change this substep in how far its ends sit apart along the normal is taken back,
            // up to a couple of `ROLL_ARM` times its push (a live tank ring rolled on the bulge
            // under its centre from its landing until its sleep).
            if isl.hold {
                for c in nc..ng {
                    let Endpoint::Point(a, b, _) = g_end[c] else { continue };
                    let dl_n = pushes[c].0;
                    if !(dl_n > 0.0) {
                        continue;
                    }
                    let (ea, eb) = (m.end(a), m.end(b));
                    let n = g_normal[c];
                    let (pa, pb) = (ea.place(&m, s.pos, s.centre, s.rot), eb.place(&m, s.pos, s.centre, s.rot));
                    let (qa, qb) = (ea.place(&m, start.pos, start.centre, start.rot), eb.place(&m, start.pos, start.centre, start.rot));
                    let len = (pb - pa).length();
                    let w = ea.weight(&m, s.rot, n) + eb.weight(&m, s.rot, n);
                    if !(len > 0.0) || !(w > 0.0) {
                        continue;
                    }
                    let mut dl = ((qb - qa).dot(n) - (pb - pa).dot(n)) / w;
                    let cap = ROLL_ARM * dl_n / len;
                    if dl > cap {
                        dl = cap;
                    } else if dl < -cap {
                        dl = -cap;
                    }
                    if dl != 0.0 {
                        apply_correction(&mut s, &m, ea, eb, n, dl);
                    }
                }
            }
            if isl.hold && bodies > 0 {
                roll.fill((0.0, Vec3::ZERO, Vec3::ZERO));
                for c in 0..ng {
                    if let Endpoint::Riding(b, _) = g_end[c] {
                        let dl_n = pushes[c].0;
                        if dl_n > 0.0 {
                            let at = g_end[c].place(&m, s.pos, s.centre, s.rot);
                            let r = &mut roll[b as usize];
                            *r = (r.0 + dl_n, r.1 + g_normal[c] * dl_n, r.2 + at * dl_n);
                        }
                    }
                }
                for b in 0..bodies {
                    let (sum, nrm, at) = roll[b];
                    if !alone[b] || !(sum > 0.0) {
                        continue;
                    }
                    let q = s.rot[b];
                    let mut turned = q.delta_vec(start.rot[b]) * 2.0;
                    if q.delta_w(start.rot[b]) < 0.0 {
                        turned = turned * -1.0;
                    }
                    let n = nrm * (1.0 / nrm.length());
                    let t = turned - n * n.dot(turned);
                    let angle = t.length();
                    if !(angle > 0.0) {
                        continue;
                    }
                    let axis = t * (1.0 / angle);
                    let w = turn(&m, q, b, axis).dot(axis);
                    if !(w > 0.0) {
                        continue;
                    }
                    let cap = ROLL_ARM * sum;
                    let dl = if angle / w < cap { angle / w } else { cap };
                    let dt = turn(&m, q, b, axis * -dl);
                    let d = Quat::new(0.0, dt.x, dt.y, dt.z).mul(q);
                    let turned_to = Quat::new(q.w + 0.5 * d.w, q.x + 0.5 * d.x, q.y + 0.5 * d.y, q.z + 0.5 * d.z).normalize();
                    // About the points' push-weighted centre, so the turn moves no ground point
                    // along the ground (about the body's centre it slid them, and friction fought it).
                    let pivot = at * (1.0 / sum);
                    s.centre[b] = pivot + turned_to.rotate(q.inv_rotate(s.centre[b] - pivot));
                    s.rot[b] = turned_to;
                }
            }
            for c in 0..isl.beam_contact.len() {
                let k = isl.beam_contact[c] as usize;
                if k >= nb || point_beams {
                    continue; // a ground point, solved with the node contacts
                }
                let (a, b) = (isl.beam_a[k], isl.beam_b[k]);
                let (ra, rb) = (isl.radius[a as usize], isl.radius[b as usize]);
                // `solve_ground_contact` spelled out, so the impulse can be read off.
                let end = Endpoint::Point(a, b, 0.5);
                let normal = isl.beam_contact_normal[c];
                let mat = isl.beam_contact_material[c];
                let (dl_n, p0, rec) = if has_gvel {
                    push_ground_contact_moving(
                        &mut s,
                        &mut start,
                        &mut pred,
                        &m,
                        end,
                        if ra < rb { ra } else { rb },
                        normal,
                        beam_offset[c],
                        beam_prev_offset[c],
                        soil_of(&isl.mat_stiffness, &isl.mat_damping, mat),
                        h,
                        Some(beam_base[c]),
                    )
                } else {
                    push_ground_contact_from(
                        &mut s,
                        &mut start,
                        &mut pred,
                        &m,
                        end,
                        if ra < rb { ra } else { rb },
                        normal,
                        isl.beam_contact_offset[c],
                        soil_of(&isl.mat_stiffness, &isl.mat_damping, mat),
                        h,
                        Some(beam_base[c]),
                    )
                };
                isl.beam_contact_jn[c] += (dl_n - rec) / h;
                let mu = isl.mat_friction[mat as usize];
                let fr = if has_gvel {
                    let bv = isl.beam_contact_vel.get(c).copied().unwrap_or(Vec3::ZERO);
                    ground_friction_rec_vel(&mut s, &start, &m, end, normal, dl_n, p0, mu, bv, h)
                } else {
                    ground_friction_rec(&mut s, &start, &m, end, normal, dl_n, p0, mu)
                };
                if record {
                    let j = (normal * (dl_n - rec) + fr) / h;
                    let (a, b) = (a as usize, b as usize);
                    isl.contact_impulse[a] = isl.contact_impulse[a] + j * 0.5;
                    isl.contact_impulse[b] = isl.contact_impulse[b] + j * 0.5;
                }
            }
            // Wheel contacts (phase 14.3), after the beam midpoints, in ascending wheel order: the
            // circle's push, the tyre's friction and the rolling resistance.
            for c in 0..isl.wheel_contact.len() {
                let k = isl.wheel_contact[c] as usize;
                let mat = isl.wheel_material[c];
                isl.wheel_jn[c] += if has_wvel {
                    let off = wheel_offset[c];
                    wheel_prev_offset[c] = off;
                    let wv = isl.wheel_vel.get(c).copied().unwrap_or(Vec3::ZERO);
                    wheel_offset[c] = off + isl.wheel_normal[c].dot(wv) * h;
                    crate::wheel::solve_wheel_contact_moving(
                        &mut s,
                        &mut start,
                        &mut pred,
                        &m,
                        isl.wheel_ends[k],
                        &isl.wheel_spec[k],
                        isl.wheel_normal[c],
                        wheel_offset[c],
                        wheel_prev_offset[c],
                        wv,
                        soil_of(&isl.mat_stiffness, &isl.mat_damping, mat),
                        isl.mat_friction[mat as usize],
                        h,
                    )
                } else {
                    crate::wheel::solve_wheel_contact(
                        &mut s,
                        &mut start,
                        &mut pred,
                        &m,
                        isl.wheel_ends[k],
                        &isl.wheel_spec[k],
                        isl.wheel_normal[c],
                        isl.wheel_offset[c],
                        soil_of(&isl.mat_stiffness, &isl.mat_damping, mat),
                        isl.mat_friction[mat as usize],
                        h,
                    )
                };
            }
            // Craft contacts after the ground (phase 8.5), in the search's order: every push,
            // then every friction, as the node ground contacts are.
            if skipping {
                // Each pair's points are of the start before any push of this substep, so keep it.
                at_pos.clear();
                at_pos.extend_from_slice(start.pos);
                at_centre.clear();
                at_centre.extend_from_slice(start.centre);
                at_rot.clear();
                at_rot.extend_from_slice(start.rot);
                for i in 0..nodes {
                    (placed[i], moved[i]) = start_and_moved(&m, &start, &s, i as u32);
                }
            } else {
                for c in 0..crafts {
                    let (a, b) = craft_sides_at(&m, &start, craft_sides[c].0, craft_sides[c].1);
                    craft_sides[c] = (a, b);
                    craft_ends[c] = (craft_end(&m, a), craft_end(&m, b));
                }
            }
            for c in 0..crafts {
                if skipping {
                    let (a, b) = craft_sides[c];
                    if !isl.craft_self.get(c).copied().unwrap_or(false) && craft_out_of_reach(&placed, &moved, a, b, isl.craft_radius[c]) {
                        craft_push[c] = (0.0, isl.craft_normal[c], 0.0);
                        continue;
                    }
                    let (a, b) = craft_sides_at(&m, &Pose { pos: &mut at_pos, centre: &mut at_centre, rot: &mut at_rot }, a, b);
                    craft_sides[c] = (a, b);
                    craft_ends[c] = (craft_end(&m, a), craft_end(&m, b));
                }
                let (a, b) = craft_ends[c];
                // Two sides riding one body (a sleeping stack joined into one, phase 8.8) do not
                // move against each other: nothing to push.
                if let (Endpoint::Riding(ba, _), Endpoint::Riding(bb, _)) = (a, b) {
                    if ba == bb {
                        craft_push[c] = (0.0, isl.craft_normal[c], 0.0);
                        continue;
                    }
                }
                craft_push[c] = push_craft_contact(
                    &mut s,
                    &mut start,
                    &mut pred,
                    &m,
                    a,
                    b,
                    isl.craft_radius[c],
                    isl.craft_normal[c],
                    isl.craft_recovery,
                    h,
                    isl.craft_self.get(c).copied().unwrap_or(false),
                );
                if skipping && craft_push[c].0 != 0.0 {
                    let ((a0, a1, _), (b0, b1, _)) = craft_sides[c];
                    for i in [a0, a1, b0, b1] {
                        if i == crate::island::NO_NODE {
                            continue;
                        }
                        match m.end(i) {
                            Endpoint::Riding(body, _) => {
                                for &j in &riders[body as usize] {
                                    (placed[j as usize], moved[j as usize]) = start_and_moved(&m, &start, &s, j);
                                }
                            }
                            _ => (placed[i as usize], moved[i as usize]) = start_and_moved(&m, &start, &s, i),
                        }
                    }
                }
            }
            if isl.hold {
                craft_used.clear();
                craft_used.resize(crafts, 0.0);
            }
            for c in 0..crafts {
                let (a, b) = craft_ends[c];
                let (dl_n, dir, rec) = craft_push[c];
                let fr = craft_friction(&mut s, &start, &m, a, b, dir, dl_n - rec, isl.craft_mu);
                if isl.hold {
                    craft_used[c] = fr.length();
                }
                isl.craft_jn[c] += (dl_n - rec) / h;
                if isl.craft_self.get(c).copied().unwrap_or(false) {
                    let jn = (dl_n - rec) / h;
                    self_impulse += if jn < 0.0 { -jn } else { jn };
                }
                if record && dl_n != 0.0 {
                    let j = (dir * (dl_n - rec) + fr) / h;
                    for (side, sign) in [(craft_sides[c].0, -1.0), (craft_sides[c].1, 1.0)] {
                        let (n0, n1, t) = side;
                        if n1 == crate::island::NO_NODE {
                            let i = n0 as usize;
                            isl.contact_impulse[i] = isl.contact_impulse[i] + j * sign;
                        } else {
                            let (i0, i1) = (n0 as usize, n1 as usize);
                            isl.contact_impulse[i0] = isl.contact_impulse[i0] + j * (sign * (1.0 - t));
                            isl.contact_impulse[i1] = isl.contact_impulse[i1] + j * (sign * t);
                        }
                    }
                }
            }
            // Parking on (phase 20.3): the craft contacts' friction again, as the ground's above,
            // each within what remains of its `mu * dl_n`. One pass, one contact after another,
            // left the catch tower's booster sliding on the arms under the 1,000 km planet's
            // sideways pull of 5e-5 m/s² 5 m off the axis, and it never parked.
            if isl.hold && isl.craft_mu > 0.0 {
                for _ in 0..HOLD_PASSES {
                    for c in 0..crafts {
                        let (a, b) = craft_ends[c];
                        let (dl_n, dir, rec) = craft_push[c];
                        let left = (dl_n - rec) - craft_used[c] / isl.craft_mu;
                        if !(left > 0.0) {
                            continue;
                        }
                        let fr = craft_friction(&mut s, &start, &m, a, b, dir, left, isl.craft_mu);
                        craft_used[c] += fr.length();
                        if record {
                            let j = fr / h;
                            for (side, sign) in [(craft_sides[c].0, -1.0), (craft_sides[c].1, 1.0)] {
                                let (n0, n1, t) = side;
                                if n1 == crate::island::NO_NODE {
                                    let i = n0 as usize;
                                    isl.contact_impulse[i] = isl.contact_impulse[i] + j * sign;
                                } else {
                                    let (i0, i1) = (n0 as usize, n1 as usize);
                                    isl.contact_impulse[i0] = isl.contact_impulse[i0] + j * (sign * (1.0 - t));
                                    isl.contact_impulse[i1] = isl.contact_impulse[i1] + j * (sign * t);
                                }
                            }
                        }
                    }
                }
            }
            // Solids last (plan 031), so nothing after them pushes a craft back into one.
            if !isl.solid.is_empty() {
                let soils = crate::solid_contact::Soils { stiffness: &isl.mat_stiffness, damping: &isl.mat_damping };
                crate::solid_contact::solve(&mut s, &mut start, &mut pred, &m, &mut isl.solid, &soils, h, &mut isl.contact_impulse);
            }
        }
        // Each character's load for the next substep: the normal impulse its feet were given
        // in this one, over `h`.
        if nchars > 0 {
            for c in 0..nchars {
                let ch = &isl.chars[c];
                let feet = ch.foot_first..ch.foot_first + ch.foot_count;
                let mut j: Real = 0.0;
                for k in 0..nc {
                    if feet.contains(&isl.contact_node[k]) {
                        j += isl.contact_jn[k] - char_ground_jn[k];
                    }
                }
                for k in 0..crafts {
                    let (sa, sb) = craft_sides[k];
                    let touches = |side: CraftSide| feet.contains(&side.0) || (side.1 != crate::island::NO_NODE && feet.contains(&side.1));
                    if touches(sa) || touches(sb) {
                        j += isl.craft_jn[k] - char_craft_jn[k];
                    }
                }
                char_load[c] = if j > 0.0 { j / h } else { 0.0 };
            }
            char_ground_jn.copy_from_slice(&isl.contact_jn);
            char_craft_jn.copy_from_slice(&isl.craft_jn);
        }
        for i in 0..nodes {
            if isl.inv_mass[i] == 0.0 {
                continue;
            }
            isl.vel[i] = (isl.pos[i] - prev[i]) / h;
        }
        for b in 0..bodies {
            derive_body(isl, b, h);
        }
        {
            let m = mass!(isl);
            let mut v = Vel {
                node: &mut isl.vel,
                lin: &mut isl.body_vel,
                ang: &mut isl.body_omega,
            };
            for k in 0..beams {
                // A slack rope has no damper (phase 23.3).
                if isl.beam_flags[k] & BEAM_ROPE != 0 {
                    let a = m.end(isl.beam_a[k]);
                    let b = m.end(isl.beam_b[k]);
                    let len = (b.place(&m, &isl.pos, &isl.body_centre, &isl.body_rot)
                        - a.place(&m, &isl.pos, &isl.body_centre, &isl.body_rot))
                    .length();
                    if len <= isl.rest[k] {
                        continue;
                    }
                }
                damp_beam(
                    &isl.pos,
                    &isl.body_centre,
                    &isl.body_rot,
                    &mut v,
                    &m,
                    m.end(isl.beam_a[k]),
                    m.end(isl.beam_b[k]),
                    isl.damping[k],
                    h,
                );
            }
        }
        // Movement and velocity clamp, then the bad-number check, in ascending node order,
        // then the bodies in ascending order.
        let mut bad = false;
        for i in 0..nodes {
            if isl.inv_mass[i] == 0.0 {
                continue;
            }
            let rel = isl.vel[i] - frame;
            let speed = rel.length();
            if speed > max_speed {
                isl.vel[i] = frame + rel * (max_speed / speed);
                isl.pos[i] = prev[i] + isl.vel[i] * h;
                if !was_clamped[i] {
                    was_clamped[i] = true;
                    clamped += 1;
                }
            }
            let (p, v) = (isl.pos[i], isl.vel[i]);
            if !(p.x.is_finite()
                && p.y.is_finite()
                && p.z.is_finite()
                && v.x.is_finite()
                && v.y.is_finite()
                && v.z.is_finite())
            {
                bad = true;
            }
        }
        for b in 0..bodies {
            let rel = isl.body_vel[b] - frame;
            let speed = rel.length();
            if speed > max_speed {
                isl.body_vel[b] = frame + rel * (max_speed / speed);
            }
            if !(isl.body_centre[b].is_finite()
                && isl.body_rot[b].is_finite()
                && isl.body_vel[b].is_finite()
                && isl.body_omega[b].is_finite())
            {
                bad = true;
            }
        }
        if bad {
            for i in 0..nodes {
                isl.pos[i] = start_pos[i];
                isl.vel[i] = if isl.inv_mass[i] != 0.0 || isl.rides(i) {
                    Vec3::ZERO
                } else {
                    start_vel[i]
                };
            }
            for b in 0..bodies {
                isl.body_centre[b] = start_centre[b];
                isl.body_rot[b] = start_rot[b];
                isl.body_pred_centre[b] = start_centre[b];
                isl.body_pred_rot[b] = start_rot[b];
                isl.body_vel[b] = Vec3::ZERO;
                isl.body_omega[b] = Vec3::ZERO;
            }
            isl.rest.copy_from_slice(&start_rest);
            isl.beam_flags.copy_from_slice(&flags_before);
            isl.last_lambda.copy_from_slice(&start_lambda);
            if !isl.mean_lambda.is_empty() {
                isl.mean_lambda.copy_from_slice(&start_lambda);
            }
            let event = Event {
                kind: EVENT_FREEZE,
                index: isl.root,
                step: 0,
                value: substep as Real,
            };
            return SolveOutput {
                events: vec![event],
                clamped,
                self_impulse,
                frozen: true,
            };
        }
    }
    // Riders follow their bodies, once per step, in node order (break reads their positions).
    for i in 0..nodes {
        if !isl.rides(i) {
            continue;
        }
        let b = isl.node_body[i] as usize;
        let p = isl.body_centre[b] + isl.body_rot[b].rotate(isl.offset[i]);
        isl.pos[i] = p;
        isl.vel[i] = isl.body_vel[b] + isl.body_omega[b].cross(p - isl.body_centre[b]);
    }
    let mut sw = crate::clock::Stopwatch::start();
    damp_structure(isl);
    crate::clock::add_damp(sw.lap());
    for j in 0..joints {
        let end = joint_angle_at(isl, j);
        let d = if isl.joint_spec[j].kind == JOINT_SLIDER {
            end - joint_start[j]
        } else {
            wrap(end - joint_start[j])
        };
        isl.joint_angle[j] = end;
        isl.joint_torque[j] = joint_torque[j];
        isl.joint_peak[j] = joint_peak[j];
        isl.joint_moved[j] = d > JOINT_MOVE_EPS || d < -JOINT_MOVE_EPS;
        isl.joint_broke[j] = joint_broke[j];
        // The mean pin force over the step: the summed push over `h²` and the substeps.
        let load = pin_push[j].length() / (h * h * n as Real);
        isl.joint_torn[j] = load > isl.joint_spec[j].pin_break;
        let sp = &isl.joint_spec[j];
        isl.joint_hurt_now[j] = sp.hurtable && !sp.hurt && !isl.joint_torn[j] && load > sp.hurt_force;
    }
    let mut events = check_failure(isl, &flags_before);
    // Broken locks after the beam events, ascending joint (phase 14.1).
    for j in 0..joints {
        if joint_broke[j] {
            events.push(Event {
                kind: EVENT_JOINT_BROKEN,
                index: isl.joint_world[j],
                step: 0,
                value: if isl.joint_spec[j].kind == JOINT_UNIT {
                    isl.joint_spec[j].unit_break
                } else {
                    isl.joint_spec[j].lock_break
                },
            });
        }
        if isl.joint_torn[j] {
            events.push(Event {
                kind: EVENT_JOINT_BROKEN,
                index: isl.joint_world[j],
                step: 0,
                value: isl.joint_spec[j].pin_break,
            });
            if isl.joint_spec[j].hurtable {
                events.push(Event {
                    kind: EVENT_LIMB_LOST,
                    index: isl.joint_world[j],
                    step: 0,
                    value: isl.joint_spec[j].pin_break,
                });
            }
        }
        if isl.joint_hurt_now[j] {
            events.push(Event {
                kind: EVENT_JOINT_HURT,
                index: isl.joint_world[j],
                step: 0,
                value: isl.joint_spec[j].hurt_force,
            });
        }
    }
    // Characters (phase 28.0): the step's work, the run of steps at a cap and the fall.
    isl.char_work = char_work;
    for c in 0..nchars {
        // Hard landings (phase 28.5): the torso's downward speed peaks in a fall; losing over half
        // of a peak at the landing speed or more is one landing, and one at the hurt speed hurts
        // the legs.
        if isl.chars[c].landing_speed > 0.0 {
            let ch = isl.chars[c];
            let b = isl.node_body[ch.node as usize] as usize;
            let up = crate::planet::up_at(&isl.planet, isl.body_centre[b]);
            let down = -isl.body_vel[b].dot(up);
            if ch.landing_hold > 0 {
                isl.chars[c].landing_hold = ch.landing_hold - 1;
                isl.chars[c].fall_peak = 0.0;
            } else if down > ch.fall_peak {
                isl.chars[c].fall_peak = down;
            } else if down < 0.5 * ch.fall_peak {
                if ch.fall_peak >= ch.landing_speed {
                    isl.chars[c].landing_hold = crate::character::LANDING_HOLD_STEPS;
                    events.push(Event {
                        kind: crate::event::EVENT_HARD_LANDING,
                        index: isl.char_world[c],
                        step: 0,
                        value: ch.fall_peak,
                    });
                    if ch.fall_peak >= ch.hurt_speed {
                        for k in 0..ch.leg_count as usize {
                            for j in [ch.leg_hip[k], ch.leg_knee[k], ch.leg_ankle[k]] {
                                if j == crate::character::NO_LEG {
                                    continue;
                                }
                                let j = j as usize;
                                let sp = &isl.joint_spec[j];
                                if sp.hurtable && !sp.hurt && !isl.joint_hurt_now[j] && !isl.joint_torn[j] {
                                    isl.joint_hurt_now[j] = true;
                                    events.push(Event {
                                        kind: EVENT_JOINT_HURT,
                                        index: isl.joint_world[j],
                                        step: 0,
                                        value: ch.fall_peak,
                                    });
                                }
                            }
                        }
                    }
                }
                isl.chars[c].fall_peak = if ch.fall_peak >= ch.landing_speed { 0.0 } else { down.max(0.0) };
            }
        }
        // A character that rights itself stands while it is in the air: it cannot fall there, and
        // lands with its legs set (phase 28.3).
        if char_airborne[c] && isl.chars[c].dial > 0.0 {
            // One that was down is back up from here: report it, so every fall has its stood event.
            if isl.chars[c].state != crate::character::CHAR_STANDING {
                let ch = isl.chars[c];
                let at = isl.node_body[ch.node as usize] as usize;
                let up = crate::planet::up_at(&isl.planet, isl.body_centre[at]);
                events.push(Event {
                    kind: crate::event::EVENT_CHARACTER_STOOD,
                    index: isl.char_world[c],
                    step: 0,
                    value: crate::character::tilt_of(&ch, isl.body_rot[at], up),
                });
            }
            isl.chars[c].state = crate::character::CHAR_STANDING;
            isl.chars[c].timer = crate::character::LAND_STEPS;
            isl.chars[c].cap_steps = 0;
            continue;
        }
        let ch = isl.chars[c];
        if ch.state == crate::character::CHAR_STANDING {
            // The gait clock and its footsteps (phase 28.2): one event per leg as it touches down.
            let (next, down) = crate::character::advance_clock(&ch, STEP_SECONDS);
            isl.chars[c].phase = next;
            for k in 0..ch.leg_count as usize {
                if down[k] {
                    events.push(Event {
                        kind: crate::event::EVENT_FOOTSTEP,
                        index: isl.char_world[c],
                        step: 0,
                        value: k as Real,
                    });
                }
            }
            // No progress for two seconds at a set speed: one stuck event until it moves again.
            let b = isl.node_body[ch.node as usize] as usize;
            let up = crate::planet::up_at(&isl.planet, isl.body_centre[b]);
            if ch.dial > 0.0 && ch.speed > crate::character::GAIT_MIN_SPEED {
                let here = isl.body_centre[b];
                if ch.stuck_t == 0 {
                    isl.chars[c].stuck_x = here;
                    isl.chars[c].stuck_t = 1;
                } else if ch.stuck_t + 1 >= crate::character::STUCK_STEPS {
                    let d = here - ch.stuck_x;
                    let moved = (d - up * d.dot(up)).length();
                    let wanted = ch.speed * STEP_SECONDS * crate::character::STUCK_STEPS as Real;
                    let stuck = moved < crate::character::STUCK_SHARE * wanted;
                    if stuck && ch.stuck_on == 0 {
                        events.push(Event {
                            kind: crate::event::EVENT_CHARACTER_STUCK,
                            index: isl.char_world[c],
                            step: 0,
                            value: moved,
                        });
                    }
                    isl.chars[c].stuck_on = if stuck { 1 } else { 0 };
                    isl.chars[c].stuck_t = 0;
                } else {
                    isl.chars[c].stuck_t = ch.stuck_t + 1;
                }
            } else {
                isl.chars[c].stuck_t = 0;
                isl.chars[c].stuck_on = 0;
            }
        }
        if ch.state == crate::character::CHAR_DOWN || ch.state == crate::character::CHAR_RISING {
            // The get-up (phase 28.1): wait, rise, stand or start over. A zero dial stays down.
            let b = isl.node_body[ch.node as usize] as usize;
            let up = crate::planet::up_at(&isl.planet, isl.body_centre[b]);
            let tilt = crate::character::tilt_of(&ch, isl.body_rot[b], up);
            let t = ch.timer + 1;
            if ch.dial <= 0.0 {
                continue;
            }
            if ch.state == crate::character::CHAR_DOWN {
                if t >= crate::character::DOWN_STEPS {
                    isl.chars[c].state = crate::character::CHAR_RISING;
                    isl.chars[c].timer = 0;
                } else {
                    isl.chars[c].timer = t;
                }
            } else if tilt <= crate::character::STOOD_TILT
                && t >= crate::character::HOVER_RAMP_STEPS
                && isl.body_omega[b].length() <= crate::character::STOOD_SPIN
                && isl.body_vel[b].length() <= crate::character::STOOD_SPEED
            {
                isl.chars[c].state = crate::character::CHAR_STANDING;
                isl.chars[c].timer = 0;
                isl.chars[c].cap_steps = 0;
                events.push(Event {
                    kind: crate::event::EVENT_CHARACTER_STOOD,
                    index: isl.char_world[c],
                    step: 0,
                    value: tilt,
                });
            } else if t >= crate::character::RISE_FAIL_STEPS && tilt > ch.tilt_limit {
                isl.chars[c].state = crate::character::CHAR_DOWN;
                isl.chars[c].timer = 0;
            } else {
                isl.chars[c].timer = t;
            }
            continue;
        }
        let landing = ch.timer > 0;
        let steps = if char_capped_subs[c] >= n && !landing { ch.cap_steps + 1 } else { 0 };
        if landing {
            isl.chars[c].timer = ch.timer - 1;
        }
        let b = isl.node_body[ch.node as usize] as usize;
        let up = crate::planet::up_at(&isl.planet, isl.body_centre[b]);
        let tilt = crate::character::tilt_of(&ch, isl.body_rot[b], up);
        let fell = ch.dial > 0.0 && !landing && (steps >= crate::character::CAP_STEPS_FALL || tilt > ch.tilt_limit);
        isl.chars[c].cap_steps = steps;
        if fell {
            isl.chars[c].state = crate::character::CHAR_DOWN;
            isl.chars[c].timer = 0;
            events.push(Event {
                kind: crate::event::EVENT_CHARACTER_FELL,
                index: isl.char_world[c],
                step: 0,
                value: tilt,
            });
        }
    }
    SolveOutput {
        events,
        clamped,
        self_impulse,
        frozen: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::island::build_islands;
    use crate::sim::{state_hash, step, step_with_substeps};
    use crate::world::{BeamSpec, World};

    const G: Real = 9.81;

    fn beam(compliance: Real, damping: Real) -> BeamSpec {
        BeamSpec {
            rest: 1.0,
            compliance,
            damping,
            yield_strain: 0.01,
            break_strain: 0.05,
        }
    }

    fn run(w: &mut World, seconds: u32) {
        for _ in 0..seconds * 60 {
            step(w);
        }
    }

    fn len(w: &World, a: usize, b: usize) -> Real {
        (w.pos[b] - w.pos[a]).length()
    }

    /// One mass hanging from a pinned node, starting at rest length. Returns the settled
    /// stretch. Damping is chosen near half of critical so it settles within a few seconds.
    fn hanging_stretch(mass: Real, compliance: Real) -> Real {
        let mut w = World::new();
        w.add_node(Vec3::new(0.0, 0.0, 0.0), 0.0, 0.1);
        w.add_node(Vec3::new(0.0, -1.0, 0.0), 1.0 / mass, 0.1);
        let critical = 2.0 * (mass / compliance).sqrt();
        w.add_beam(0, 1, beam(compliance, 0.5 * critical));
        run(&mut w, 5);
        assert!(w.vel[1].length() < 1e-6, "still moving: {:?}", w.vel[1]);
        len(&w, 0, 1) - 1.0
    }

    /// A single hanging mass settles at weight times compliance. With one constraint the
    /// XPBD fixed point is exact, so the tolerance is tight.
    #[test]
    fn a_craft_pair_is_passed_over_only_while_neither_side_could_have_closed_the_gap() {
        // Two beams 0.5 m apart along x, radii summed 0.1: a gap of 0.4 m to close.
        let at = [(0.0, 0.0), (0.0, 1.0), (0.5, 0.0), (0.5, 1.0)].map(|(x, y)| Vec3::new(x, y, 0.0));
        let (a, b) = ((0, 1, 0.0), (2, 3, 0.0));
        let out = |moved: [Real; 4]| super::craft_out_of_reach(&at, &moved, a, b, 0.1);
        assert!(out([0.0; 4]));
        assert!(out([0.0, 0.19, 0.0, 0.19]));
        assert!(!out([0.0, 0.21, 0.0, 0.2]), "the faster end of each side counts");
        assert!(!out([0.4, 0.0, 0.0, 0.0]));
    }

    #[test]
    fn hanging_mass_stretches_by_weight_over_stiffness() {
        let stretch = hanging_stretch(2.0, 1e-4);
        let expected = 2.0 * G * 1e-4;
        assert!(
            (stretch - expected).abs() < 1e-6 * expected,
            "stretch {stretch}, expected {expected}"
        );
    }

    /// Ten times stiffer, ten times less stretch.
    #[test]
    fn stiffer_beam_stretches_less() {
        let soft = hanging_stretch(1.0, 1e-4);
        let stiff = hanging_stretch(1.0, 1e-5);
        assert!(stiff < soft);
        let ratio = soft / stiff;
        assert!((ratio - 10.0).abs() < 1e-3, "ratio {ratio}");
    }

    /// A pendulum released level: the rod keeps its length, the bob swings through the
    /// bottom at about the free-fall speed, reaches the far side, and never climbs above
    /// where it started (no energy gain).
    #[test]
    fn pendulum_swings_and_keeps_length() {
        let mut w = World::new();
        w.add_node(Vec3::new(0.0, 0.0, 0.0), 0.0, 0.1);
        w.add_node(Vec3::new(1.0, 0.0, 0.0), 1.0, 0.1);
        w.add_beam(0, 1, beam(1e-7, 0.0));
        let (mut max_speed, mut min_x, mut max_y, mut worst_len) =
            (0.0 as Real, 1.0 as Real, Real::MIN, 0.0 as Real);
        // A level pendulum of length 1 m has a half period of about 1.18 s.
        for _ in 0..90 {
            step(&mut w);
            max_speed = max_speed.max(w.vel[1].length());
            min_x = min_x.min(w.pos[1].x);
            max_y = max_y.max(w.pos[1].y);
            worst_len = worst_len.max((len(&w, 0, 1) - 1.0).abs());
        }
        let free_fall = (2.0 * G).sqrt();
        assert!(worst_len < 1e-3, "rod length off by {worst_len}");
        assert!(
            (max_speed - free_fall).abs() < 0.02 * free_fall,
            "bottom speed {max_speed}, free fall {free_fall}"
        );
        assert!(min_x < -0.9, "did not reach the far side: {min_x}");
        assert!(max_y < 1e-6, "climbed above the start: {max_y}");
    }

    /// A chain of ten 0.5 kg masses on beams of compliance 1e-5, damped at a quarter of
    /// one link's critical value, settled for `seconds` at `substeps` (0 means the rule).
    /// Returns each beam's stretch divided by the textbook stretch (weight below it times
    /// compliance), top beam first.
    fn chain_stretch_ratios(substeps: u32, seconds: u32) -> (World, Vec<Real>) {
        let mut w = World::new();
        let (m, c) = (0.5, 1e-5);
        w.add_node(Vec3::new(0.0, 0.0, 0.0), 0.0, 0.1);
        for i in 1..=10 {
            w.add_node(Vec3::new(0.0, -(i as Real), 0.0), 1.0 / m, 0.1);
            w.add_beam(i - 1, i, beam(c, 0.5 * (m / c).sqrt()));
        }
        for _ in 0..seconds * 60 {
            if substeps == 0 {
                step(&mut w);
            } else {
                step_with_substeps(&mut w, substeps);
            }
        }
        let ratios = (0..10usize)
            .map(|k| (len(&w, k, k + 1) - 1.0) / ((10 - k) as Real * m * G * c))
            .collect();
        (w, ratios)
    }

    /// The chain settles on its line, every beam is in tension, and the carried force
    /// (`last_lambda`) decreases strictly from top to bottom. With the symmetric carried sweep
    /// (phase 13.3), beam 0 is projected last in every substep so its stretch sits close to the
    /// textbook value while beam 1 retains a small residual from beam 0's final move; every beam
    /// reads softer than or equal to the textbook, never stiffer, and the excess shrinks rapidly
    /// as substeps rise.
    #[test]
    fn hanging_chain_settles_and_converges_with_substeps() {
        let (w, r) = chain_stretch_ratios(0, 10);
        let mut prev_force = Real::MAX;
        for k in 0..10usize {
            let stretch = len(&w, k, k + 1) - 1.0;
            let force = w.last_lambda[k];
            assert!(stretch > 0.0, "beam {k} stretch {stretch}");
            assert!(
                force > 0.0 && force < prev_force,
                "beam {k} force {force} vs prev {prev_force}"
            );
            assert!(r[k] >= 1.0 - 1e-9 && r[k] < 2.0, "beam {k} ratio {}", r[k]);
            prev_force = force;
        }
        for i in 1..=10usize {
            assert!(w.vel[i].length() < 1e-6, "node {i} still moving");
            assert!(
                w.pos[i].x == 0.0 && w.pos[i].z == 0.0,
                "chain left its line"
            );
        }
        // Four times the substeps, well under half the excess stretch on the chain.
        let (w32, r32) = chain_stretch_ratios(32, 10);
        let (_, r8) = chain_stretch_ratios(8, 10);
        // At 32 substeps, stretches themselves are strictly decreasing top to bottom.
        let mut prev_stretch = Real::MAX;
        for k in 0..10usize {
            let stretch = len(&w32, k, k + 1) - 1.0;
            assert!(
                stretch > 0.0 && stretch < prev_stretch,
                "32 substeps beam {k} stretch {stretch}"
            );
            prev_stretch = stretch;
        }
        let max_excess = |ratios: &[Real]| ratios.iter().map(|&x| x - 1.0).fold(0.0 as Real, Real::max);
        assert!(
            max_excess(&r32) < 0.25 * max_excess(&r8),
            "8 substeps {:?}, 32 substeps {:?}",
            r8,
            r32
        );
    }

    /// Stored beam force is the tension, in newtons: the top beam of a settled hanging mass
    /// carries its weight.
    #[test]
    fn last_lambda_is_tension_in_newtons() {
        let mut w = World::new();
        w.add_node(Vec3::new(0.0, 0.0, 0.0), 0.0, 0.1);
        w.add_node(Vec3::new(0.0, -1.0, 0.0), 1.0 / 3.0, 0.1);
        w.add_beam(0, 1, beam(1e-4, 2.0 * (3.0 / 1e-4 as Real).sqrt()));
        run(&mut w, 5);
        let weight = 3.0 * G;
        assert!(
            (w.last_lambda[0] - weight).abs() < 1e-6 * weight,
            "force {}",
            w.last_lambda[0]
        );
    }

    fn one_beam_island(inv_a: Real, inv_b: Real, compliance: Real) -> World {
        let mut w = World::new();
        w.add_node(Vec3::new(0.0, 0.0, 0.0), inv_a, 0.1);
        w.add_node(Vec3::new(1.0, 0.0, 0.0), inv_b, 0.1);
        w.add_beam(0, 1, beam(compliance, 0.0));
        w
    }

    fn count(w: &World) -> u32 {
        substep_count(&build_islands(w)[0])
    }

    /// The count is the smallest n in 4..=32 with ω_max · h ≤ c.
    #[test]
    fn substep_count_follows_the_rule() {
        // ω = sqrt(1e6 · 1) = 1000 rad/s; n ≥ 1000 / 60 = 16.7, so 17.
        assert_eq!(count(&one_beam_island(0.0, 1.0, 1e-6)), 17);
        // Soft beam: ω = 10, well under the minimum.
        assert_eq!(count(&one_beam_island(1.0, 1.0, 0.02)), MIN_SUBSTEPS);
        // Very stiff: clamped to the maximum.
        assert_eq!(count(&one_beam_island(1.0, 1.0, 1e-9)), MAX_SUBSTEPS);
        // Zero compliance between movable nodes asks for the maximum.
        assert_eq!(count(&one_beam_island(0.0, 1.0, 0.0)), MAX_SUBSTEPS);
        // A beam between two pinned nodes asks for nothing, even with zero compliance.
        assert_eq!(count(&one_beam_island(0.0, 0.0, 0.0)), MIN_SUBSTEPS);
        // The rule's boundary, checked directly across a sweep of stiffnesses.
        let mut compliance: Real = 1e-3;
        for _ in 0..60 {
            compliance *= 0.8;
            let w = one_beam_island(0.0, 1.0, compliance);
            let n = count(&w);
            let omega = (1.0 / compliance).sqrt();
            assert!((MIN_SUBSTEPS..=MAX_SUBSTEPS).contains(&n));
            if n < MAX_SUBSTEPS {
                assert!(
                    omega * STEP_SECONDS / n as Real <= SUBSTEP_C,
                    "n {n} too small"
                );
            }
            if n > MIN_SUBSTEPS {
                assert!(
                    omega * STEP_SECONDS / (n - 1) as Real > SUBSTEP_C,
                    "n {n} not the smallest"
                );
            }
        }
        // The stiffest beam wins, and the step reports the count it used.
        let mut w = one_beam_island(0.0, 1.0, 1e-6);
        w.add_node(Vec3::new(2.0, 0.0, 0.0), 1.0, 0.1);
        w.add_beam(1, 2, beam(0.02, 0.0));
        assert_eq!(count(&w), 17);
        assert_eq!(step(&mut w), 17);
    }

    /// The solver is a pure function of the buffer: the same island solved twice gives the
    /// same bits, and the same scene stepped twice gives the same hash.
    #[test]
    fn same_inputs_same_bits() {
        let make = || {
            let mut w = World::new();
            w.add_node(Vec3::new(0.0, 0.0, 0.0), 0.0, 0.1);
            w.add_node(Vec3::new(1.0, 0.1, 0.2), 1.0, 0.1);
            w.add_node(Vec3::new(1.5, 1.0, -0.3), 0.7, 0.1);
            w.add_beam(0, 1, beam(1e-5, 30.0));
            w.add_beam(1, 2, beam(1e-4, 10.0));
            w.add_beam(0, 2, beam(1e-5, 30.0));
            w
        };
        let mut i1 = build_islands(&make());
        let mut i2 = build_islands(&make());
        solve_island(&mut i1[0], 9, 1000.0);
        solve_island(&mut i2[0], 9, 1000.0);
        assert_eq!(i1, i2);
        let (mut a, mut b) = (make(), make());
        for s in 0..300 {
            if s == 10 {
                a.add_force(2, Vec3::new(5.0, 0.0, 0.0));
                b.add_force(2, Vec3::new(5.0, 0.0, 0.0));
            }
            step(&mut a);
            step(&mut b);
        }
        assert_eq!(state_hash(&a), state_hash(&b));
        // A different substep count is a different run.
        let mut c = make();
        for s in 0..300 {
            if s == 10 {
                c.add_force(2, Vec3::new(5.0, 0.0, 0.0));
            }
            step_with_substeps(&mut c, 5);
        }
        assert_ne!(state_hash(&a), state_hash(&c));
    }

    /// Plan 025, 25.2 (Plan 016's 16.4): the wrong-side guard, on the push itself. A sphere that
    /// starts a substep 2 cm past a capsule's centre line, having come from above (the recorded
    /// side `+y`), is pushed back above with the guard and out below without it. A pair still on
    /// its own side is pushed the same either way. No scene was found where the guard changes an
    /// outcome (ER 016): each substep pushes along its starting direction, which undoes a crossing
    /// within the substep, so the guard is proven here, where a crossing is given.
    #[test]
    fn wrong_side_guard_pushes_back_to_the_recorded_side() {
        let run = |sphere_y: Real, guard: bool| -> (Vec3, Vec3) {
            let p0 = [Vec3::new(-1.0, 0.0, 0.0), Vec3::new(1.0, 0.0, 0.0), Vec3::new(0.0, sphere_y, 0.0)];
            let (mut pos, mut start, mut pred) = (p0, p0, p0);
            let inv = [0.0, 0.0, 1.0];
            let m = Mass::nodes(&inv);
            let (dl, dir, _) = push_craft_contact(
                &mut Pose::nodes(&mut pos),
                &mut Pose::nodes(&mut start),
                &mut Pose::nodes(&mut pred),
                &m,
                Endpoint::Point(0, 1, 0.5),
                Endpoint::Node(2),
                0.1,
                Vec3::new(0.0, 1.0, 0.0),
                1.0e9,
                1.0 / 240.0,
                guard,
            );
            assert!(dl > 0.0);
            (pos[2], dir)
        };
        let (on, dir_on) = run(-0.02, true);
        let (off, dir_off) = run(-0.02, false);
        assert!((on.y - 0.1).abs() < 1e-12, "guarded sphere at {:?}", on);
        assert!(dir_on.y == 1.0);
        assert!((off.y + 0.1).abs() < 1e-12, "unguarded sphere at {:?}", off);
        assert!(dir_off.y == -1.0);
        // Same side: the guard changes nothing, bit for bit.
        let (a, da) = run(0.03, true);
        let (b, db) = run(0.03, false);
        assert_eq!((a.x.to_bits(), a.y.to_bits(), a.z.to_bits()), (b.x.to_bits(), b.y.to_bits(), b.z.to_bits()));
        assert_eq!(da.y.to_bits(), db.y.to_bits());
        assert!((a.y - 0.1).abs() < 1e-12);
    }
}
