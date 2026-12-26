//! Plan 013, phase 13.2b: the mechanism experiments of the damping and stability consensus
//! (`docs/research/damping-stability-consensus.md`). Measurement only; the core is not changed.
//!
//! Every variant runs through a test-side copy of the island solve for loose-node islands (as
//! `tests/ledger.rs`), with knobs the core does not have: beam sweeps per substep (with or without
//! the multiplier carried between sweeps), sweep order (forward, reverse, alternating, symmetric),
//! velocity from the multiplier, a 120 Hz outer step, stiffness and mass changes, gravity off. With
//! every knob at its default the copy is the core's step bit for bit (checked every step in the
//! normal run), so the core's default path is untouched by construction: nothing here is in
//! `core/src`.
//!
//! Three kinds of measurement:
//!
//! - time runs of the awake craft stack (`test/fixtures/stack-awake.cmds`, on rock, air on, knocked
//!   with 1 kN after 5 s), 600 s: growth rate `σ` of the mid-ring amplitude, amplitudes, and the
//!   energy ledger lumped into knock, air, structure step (prediction, beams, contacts), velocity
//!   derive and beam damping;
//! - the linear growth rate: the stack with its base pinned, no contact and no air, settled, and
//!   the Jacobian of one 60 Hz step by central differences; its dominant eigenvalue (power
//!   iteration with a two-vector fit for a complex pair) gives the growth rate of the worst mode
//!   per second and its frequency;
//! - small exact cases: one beam and a three-beam chain against backward Euler, and the stack's
//!   own vibration modes from its stiffness and mass matrices.
//!
//! Run the long parts in release: `cargo test --release --test mechanism -- --ignored --nocapture`
//! (`MECH_SECONDS` shortens the time runs, `MECH_ONLY` filters by name). Tables go to the gitignored
//! `artifacts/stability/`.

#[path = "support/parts.rs"]
mod parts;

use beam_core::command::CMD_ADD_FORCE;
use beam_core::event::Event;
use beam_core::failure::check_failure;
use beam_core::island::Island;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{begin_step, finish_step, gravity_at, state_hash, step_with_rule, step_with_substeps};
use beam_core::solver::{damp_beam, ground_friction_rec, push_ground_contact_rec, Endpoint, Mass, Pose, Soil, SubstepRule, Vel};
use beam_core::task::{prepare_island, IslandOut, Shared, Substeps};
use beam_core::world::{World, BEAM_YIELDED};
use beam_core::STEP_SECONDS;
use parts::*;
use std::fmt::Write as _;

const STACK: &[u8] = include_bytes!("../../test/fixtures/stack-awake.cmds");
const SETTLE: usize = 300;
const KNOCK_STEPS: usize = 6;
const KNOCK_N: Real = 1e3;
const WINDOW: usize = 600;

// ---------------------------------------------------------------------------------------------
// Knobs

#[derive(Clone, Copy, Debug, PartialEq)]
enum Order {
    /// Ascending beam order every sweep (the core).
    Forward,
    Reverse,
    /// Ascending on odd substeps, descending on even ones.
    Alternate,
    /// Ascending then descending in every substep (symmetric Gauss-Seidel; two sweeps).
    Symmetric,
    /// Ascending then descending, each pass at half stiffness (twice the compliance), multiplier
    /// not carried: in the soft limit the two half passes move as far as one full pass.
    SymmetricHalf,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum VelFrom {
    /// `(x − x_start) / h` (the core).
    Position,
    /// Prediction plus the beams' summed impulses `w Δλ / h` along the directions they were applied
    /// in: the same as `Position` in exact arithmetic, so a rounding-only check.
    MultSameDir,
    /// Prediction plus each beam's summed `Δλ` applied along its direction at the substep's end.
    MultFinalDir,
}

#[derive(Clone, Copy, Debug)]
struct Knobs {
    name: &'static str,
    /// Fixed substeps per solve; `None` is the rule.
    n: Option<u32>,
    sweeps: u32,
    /// Carry each beam's multiplier between sweeps of one substep (standard XPBD iterations).
    accumulate: bool,
    order: Order,
    vel: VelFrom,
    /// Two outer steps of `STEP_SECONDS / 2` per 60 Hz step (a 120 Hz world), each with `n`.
    half_steps: bool,
    /// Scale every compliance so `ω_max · h` is this at `n` (yield and break forces and beam
    /// damping ratios kept).
    omega_h: Option<Real>,
    /// Every movable node the mean mass, compliance scaled per beam to keep its `ω`.
    equal_mass: bool,
    /// Scale on every beam's damping.
    zeta: Real,
    air: bool,
    pin_base: bool,
    no_contact: bool,
    knock: bool,
    gravity: Real,
}

const DEFAULT: Knobs = Knobs {
    name: "default",
    n: None,
    sweeps: 1,
    accumulate: false,
    order: Order::Forward,
    vel: VelFrom::Position,
    half_steps: false,
    omega_h: None,
    equal_mass: false,
    zeta: 1.0,
    air: true,
    pin_base: false,
    no_contact: false,
    knock: true,
    gravity: 1.0,
};

// ---------------------------------------------------------------------------------------------
// The solve

/// Ledger terms: knock, air (other external force), gravity integrator, beams (all sweeps),
/// contacts (pushes, recovery, friction, beam-midpoint contacts), velocity derive, beam damping.
#[allow(dead_code)]
const TERMS: [&str; 7] = ["knock", "air", "grav", "beam", "contact", "derive", "damp"];

#[derive(Default)]
struct Log {
    t: [Real; 7],
    yields: u32,
    n: u32,
}

fn energy(isl: &Island, prev: &[Vec3], h: Real, g: Real) -> Real {
    let mut e = 0.0;
    for i in 0..isl.pos.len() {
        let w = isl.inv_mass[i];
        if w == 0.0 {
            continue;
        }
        let m = 1.0 / w;
        let v = (isl.pos[i] - prev[i]) / h;
        e += 0.5 * m * v.length_squared() - m * g * gravity_at(isl.pos[i]).y * isl.pos[i].y;
    }
    e + elastic(isl)
}

fn energy_v(isl: &Island, g: Real) -> Real {
    let mut e = 0.0;
    for i in 0..isl.pos.len() {
        let w = isl.inv_mass[i];
        if w == 0.0 {
            continue;
        }
        let m = 1.0 / w;
        e += 0.5 * m * isl.vel[i].length_squared() - m * g * gravity_at(isl.pos[i]).y * isl.pos[i].y;
    }
    e + elastic(isl)
}

fn elastic(isl: &Island) -> Real {
    let mut e = 0.0;
    for k in 0..isl.beam_a.len() {
        if isl.compliance[k] == 0.0 {
            continue;
        }
        let c = (isl.pos[isl.beam_b[k] as usize] - isl.pos[isl.beam_a[k] as usize]).length() - isl.rest[k];
        e += 0.5 * c * c / isl.compliance[k];
    }
    e
}

/// One beam's projection: [`beam_core::solver::solve_distance`] for two loose nodes, written out
/// with a carried multiplier `lam` (zero gives the core's bits: `−C − α·0` is `−C`). The yield cap
/// applies to the carried total. Returns `(Δλ, yielded)`; `disp` collects each node's move.
#[allow(clippy::too_many_arguments)]
#[inline(always)]
fn project(
    pos: &mut [Vec3],
    inv_mass: &[Real],
    a: usize,
    b: usize,
    rest: &mut Real,
    yield_elong: Real,
    compliance: Real,
    h: Real,
    lam: Real,
    disp: Option<&mut [Vec3]>,
) -> (Real, bool) {
    let d = pos[b] - pos[a];
    let len = d.length();
    if len == 0.0 {
        return (0.0, false);
    }
    let dir = d / len;
    let w = inv_mass[a] + inv_mass[b];
    if w == 0.0 {
        return (0.0, false);
    }
    let alpha = compliance / (h * h);
    let mut dl = (-(len - *rest) - alpha * lam) / (w + alpha);
    let mut yielded = false;
    if compliance > 0.0 {
        let cap = yield_elong / compliance * (h * h);
        if lam + dl < -cap {
            dl = -cap - lam;
            *rest = (len + w * dl) - yield_elong;
            yielded = true;
        } else if lam + dl > cap {
            dl = cap - lam;
            *rest = (len + w * dl) + yield_elong;
            yielded = true;
        }
    }
    let da = dir * (inv_mass[a] * dl);
    let db = dir * (inv_mass[b] * dl);
    pos[a] = pos[a] - da;
    pos[b] = pos[b] + db;
    if let Some(disp) = disp {
        disp[a] = disp[a] - da;
        disp[b] = disp[b] + db;
    }
    (dl, yielded)
}

/// The island solve with the knobs. Same kernels, order and arithmetic as the core's
/// `solve_island` for loose nodes when every knob is at its default.
#[allow(clippy::needless_range_loop)]
fn solve_variant(isl: &mut Island, n: u32, h: Real, k: &Knobs, knock: &[Vec3], measure: bool, log: &mut Log) -> Vec<Event> {
    assert!(isl.body_world.is_empty() && isl.joint_world.is_empty() && isl.craft_radius.is_empty(), "loose islands only");
    let g = k.gravity;
    let nodes = isl.pos.len();
    let beams = isl.beam_a.len();
    let mut prev = isl.pos.clone();
    let flags_before = isl.beam_flags.clone();
    let mut pushes = vec![(0.0 as Real, Vec3::ZERO); isl.contact_node.len()];
    isl.contact_jn.clear();
    isl.contact_jn.resize(isl.contact_node.len(), 0.0);
    isl.beam_contact_jn.clear();
    isl.beam_contact_jn.resize(isl.beam_contact.len(), 0.0);
    let fwd: Vec<usize> = (0..beams).collect();
    let rev: Vec<usize> = (0..beams).rev().collect();
    let track = k.vel != VelFrom::Position;
    let mut lam = vec![0.0 as Real; beams];
    let mut disp = vec![Vec3::ZERO; if track { nodes } else { 0 }];
    let t = &mut log.t;
    for sub in 1..=n {
        // Predict.
        let e0 = if measure { energy_v(isl, g) } else { 0.0 };
        let mut work = 0.0;
        for i in 0..nodes {
            prev[i] = isl.pos[i];
            let w = isl.inv_mass[i];
            if w == 0.0 {
                continue;
            }
            let grav = if g == 1.0 { gravity_at(isl.pos[i]) } else { gravity_at(isl.pos[i]) * g };
            let acc = grav + isl.force[i] * w;
            isl.vel[i] = isl.vel[i] + acc * h;
            isl.pos[i] = isl.pos[i] + isl.vel[i] * h;
            if measure {
                let dx = isl.pos[i] - prev[i];
                t[0] += knock[i].dot(dx);
                t[1] += (isl.force[i] - knock[i]).dot(dx);
                work += isl.force[i].dot(dx);
            }
        }
        let e1 = if measure { energy(isl, &prev, h, g) } else { 0.0 };
        // Beams: the passes of this substep, each (descending, compliance factor).
        let passes: Vec<(bool, Real)> = match k.order {
            Order::Forward => vec![(false, 1.0); k.sweeps as usize],
            Order::Reverse => vec![(true, 1.0); k.sweeps as usize],
            Order::Alternate => vec![(sub % 2 == 0, 1.0); k.sweeps as usize],
            Order::Symmetric => vec![(false, 1.0), (true, 1.0)],
            Order::SymmetricHalf => vec![(false, 2.0), (true, 2.0)],
        };
        if track {
            disp.iter_mut().for_each(|d| *d = Vec3::ZERO);
        }
        lam.iter_mut().for_each(|l| *l = 0.0);
        for &(down, cf) in &passes {
            let order = if down { &rev } else { &fwd };
            for &b in order {
                let yield_elong = if isl.rest0[b] == 0.0 { Real::INFINITY } else { isl.yield_strain[b] * isl.rest0[b] };
                let carried = if k.accumulate { lam[b] } else { 0.0 };
                let compliance = if cf == 1.0 { isl.compliance[b] } else { isl.compliance[b] * cf };
                let (dl, yielded) = project(
                    &mut isl.pos,
                    &isl.inv_mass,
                    isl.beam_a[b] as usize,
                    isl.beam_b[b] as usize,
                    &mut isl.rest[b],
                    if cf == 1.0 { yield_elong } else { yield_elong * cf },
                    compliance,
                    h,
                    carried,
                    if track { Some(&mut disp) } else { None },
                );
                if yielded {
                    isl.beam_flags[b] |= BEAM_YIELDED;
                    log.yields += 1;
                }
                lam[b] += dl;
                isl.last_lambda[b] = if passes.len() == 1 { -dl / (h * h) } else { -lam[b] / (h * h) };
            }
        }
        let e2 = if measure { energy(isl, &prev, h, g) } else { 0.0 };
        // Node ground contacts: every push, then every friction.
        {
            let m = Mass::nodes(&isl.inv_mass);
            let mut s = Pose { pos: &mut isl.pos, centre: &mut [], rot: &mut [] };
            let mut start = Pose { pos: &mut prev, centre: &mut [], rot: &mut [] };
            let mut pred = Pose { pos: &mut [], centre: &mut [], rot: &mut [] };
            for c in 0..isl.contact_node.len() {
                let i = isl.contact_node[c];
                let mat = isl.contact_material[c] as usize;
                let (dl_n, p0, rec) = push_ground_contact_rec(
                    &mut s,
                    &mut start,
                    &mut pred,
                    &m,
                    Endpoint::Node(i),
                    isl.radius[i as usize],
                    isl.contact_normal[c],
                    isl.contact_offset[c],
                    Soil { stiffness: isl.mat_stiffness[mat], damping: isl.mat_damping[mat] },
                    h,
                );
                pushes[c] = (dl_n, p0);
                isl.contact_jn[c] += (dl_n - rec) / h;
            }
        }
        {
            let m = Mass::nodes(&isl.inv_mass);
            let mut s = Pose { pos: &mut isl.pos, centre: &mut [], rot: &mut [] };
            let start = Pose { pos: &mut prev, centre: &mut [], rot: &mut [] };
            for c in 0..isl.contact_node.len() {
                let (dl_n, p0) = pushes[c];
                ground_friction_rec(
                    &mut s,
                    &start,
                    &m,
                    Endpoint::Node(isl.contact_node[c]),
                    isl.contact_normal[c],
                    dl_n,
                    p0,
                    isl.mat_friction[isl.contact_material[c] as usize],
                );
            }
        }
        for c in 0..isl.beam_contact.len() {
            let b = isl.beam_contact[c] as usize;
            let (a, bb) = (isl.beam_a[b], isl.beam_b[b]);
            let (ra, rb) = (isl.radius[a as usize], isl.radius[bb as usize]);
            let end = Endpoint::Point(a, bb, 0.5);
            let normal = isl.beam_contact_normal[c];
            let mat = isl.beam_contact_material[c] as usize;
            let (dl_n, p0, rec);
            {
                let m = Mass::nodes(&isl.inv_mass);
                let mut s = Pose { pos: &mut isl.pos, centre: &mut [], rot: &mut [] };
                let mut start = Pose { pos: &mut prev, centre: &mut [], rot: &mut [] };
                let mut pred = Pose { pos: &mut [], centre: &mut [], rot: &mut [] };
                (dl_n, p0, rec) = push_ground_contact_rec(
                    &mut s,
                    &mut start,
                    &mut pred,
                    &m,
                    end,
                    if ra < rb { ra } else { rb },
                    normal,
                    isl.beam_contact_offset[c],
                    Soil { stiffness: isl.mat_stiffness[mat], damping: isl.mat_damping[mat] },
                    h,
                );
            }
            isl.beam_contact_jn[c] += (dl_n - rec) / h;
            {
                let m = Mass::nodes(&isl.inv_mass);
                let mut s = Pose { pos: &mut isl.pos, centre: &mut [], rot: &mut [] };
                let start = Pose { pos: &mut prev, centre: &mut [], rot: &mut [] };
                ground_friction_rec(&mut s, &start, &m, end, normal, dl_n, p0, isl.mat_friction[mat]);
            }
        }
        let e3 = if measure { energy(isl, &prev, h, g) } else { 0.0 };
        // Derive velocity.
        match k.vel {
            VelFrom::Position => {
                for i in 0..nodes {
                    if isl.inv_mass[i] == 0.0 {
                        continue;
                    }
                    isl.vel[i] = (isl.pos[i] - prev[i]) / h;
                }
            }
            VelFrom::MultSameDir => {
                for i in 0..nodes {
                    if isl.inv_mass[i] == 0.0 {
                        continue;
                    }
                    isl.vel[i] = (isl.pos[i] - prev[i] - disp[i]) / h + disp[i] / h;
                }
            }
            VelFrom::MultFinalDir => {
                for i in 0..nodes {
                    if isl.inv_mass[i] == 0.0 {
                        continue;
                    }
                    isl.vel[i] = (isl.pos[i] - prev[i] - disp[i]) / h;
                }
                for b in 0..beams {
                    let (a, bb) = (isl.beam_a[b] as usize, isl.beam_b[b] as usize);
                    let d = isl.pos[bb] - isl.pos[a];
                    let len = d.length();
                    if len == 0.0 {
                        continue;
                    }
                    let dir = d / len;
                    isl.vel[a] = isl.vel[a] - dir * (isl.inv_mass[a] * lam[b] / h);
                    isl.vel[bb] = isl.vel[bb] + dir * (isl.inv_mass[bb] * lam[b] / h);
                }
            }
        }
        let e4 = if measure { energy_v(isl, g) } else { 0.0 };
        {
            let m = Mass::nodes(&isl.inv_mass);
            let mut vel = Vel { node: &mut isl.vel, lin: &mut [], ang: &mut [] };
            for b in 0..beams {
                damp_beam(&isl.pos, &[], &[], &mut vel, &m, Endpoint::Node(isl.beam_a[b]), Endpoint::Node(isl.beam_b[b]), isl.damping[b], h);
            }
        }
        let e5 = if measure { energy_v(isl, g) } else { 0.0 };
        for i in 0..nodes {
            if isl.inv_mass[i] == 0.0 {
                continue;
            }
            assert!(isl.vel[i].length() <= isl_max_speed(), "a node hit the speed clamp; not modelled here");
            assert!(isl.pos[i].is_finite() && isl.vel[i].is_finite(), "bad number");
        }
        if measure {
            t[2] += e1 - e0 - work;
            t[3] += e2 - e1;
            t[4] += e3 - e2;
            t[5] += e4 - e3;
            t[6] += e5 - e4;
        }
    }
    check_failure(isl, &flags_before)
}

fn isl_max_speed() -> Real {
    // The world's default limit (checked against `World::new()` in the bit test).
    beam_core::world::World::new().max_speed
}

/// One outer step of `dt = STEP_SECONDS / cycles` through the core's halves, the island solve
/// replaced by [`solve_variant`].
fn variant_step(w: &mut World, k: &Knobs, cycles: u32, knock: &[Vec3], measure: bool, log: &mut Log) {
    let subs = match k.n {
        Some(n) => Substeps::Fixed(n),
        None => Substeps::Rule(SubstepRule::DEFAULT),
    };
    let mut begun = begin_step(w, subs);
    let shared = Shared { ground: w.ground(), max_speed: w.max_speed, estimate: w.est.on, substeps: subs, ground_waves: &w.ground_waves, step: w.step_count };
    let mut outs = Vec::new();
    for isl in begun.islands.iter_mut() {
        if isl.skipped {
            outs.push(IslandOut::default());
            continue;
        }
        prepare_island(isl, &shared);
        assert!(isl.contact_impulse.is_empty(), "the estimate is off in these scenes");
        if k.no_contact {
            isl.contact_node.clear();
            isl.contact_normal.clear();
            isl.contact_offset.clear();
            isl.contact_material.clear();
            isl.beam_contact.clear();
            isl.beam_contact_normal.clear();
            isl.beam_contact_offset.clear();
            isl.beam_contact_material.clear();
        }
        let n = match subs {
            Substeps::Rule(rule) => beam_core::solver::substep_count_with(isl, rule),
            Substeps::Fixed(n) => n,
        };
        log.n = log.n.max(n);
        let h = STEP_SECONDS / (n * cycles) as Real;
        let kn: Vec<Vec3> = isl.node_world.iter().map(|&i| knock[i as usize]).collect();
        let events = solve_variant(isl, n, h, k, &kn, measure, log);
        outs.push(IslandOut {
            solved: true,
            events,
            clamped: 0,
            self_impulse: 0.0,
            frozen: false,
            substeps: n,
            contacts: isl.contact_node.len() as u32,
            beam_contacts: isl.beam_contact.len() as u32,
            stamps: Vec::new(),
        });
    }
    finish_step(w, begun, outs);
}

// ---------------------------------------------------------------------------------------------
// The scene

struct Stack {
    w: World,
    mid: usize,
    ring: Vec<u32>,
    #[allow(dead_code)]
    base: Vec<u32>,
}

fn omega_max(w: &World) -> Real {
    let mut o2: Real = 0.0;
    for b in 0..w.beam_count() as usize {
        let s = w.inv_mass[w.beam_a[b] as usize] + w.inv_mass[w.beam_b[b] as usize];
        if s > 0.0 && w.compliance[b] > 0.0 {
            o2 = o2.max(s / w.compliance[b]);
        }
    }
    o2.sqrt()
}

fn stack(k: &Knobs) -> Stack {
    // The experiments run with structural damping off (the mirror has no such pass), so drop the fixture's rate records.
    let mut w = world_of(&records(STACK).into_iter().filter(|c| c.kind != 36).collect::<Vec<_>>());
    let n = w.node_count() as usize;
    let (mut lo, mut hi) = (Real::INFINITY, Real::NEG_INFINITY);
    for i in 0..n {
        lo = lo.min(w.pos[i].y);
        hi = hi.max(w.pos[i].y);
    }
    let mid_y = 0.5 * (lo + hi);
    let mut mid = 0;
    let mut best = Real::INFINITY;
    for i in 0..n {
        let d = (w.pos[i].y - mid_y).abs() + if w.pos[i].x < 0.0 { 1e-3 } else { 0.0 };
        if d < best {
            best = d;
            mid = i;
        }
    }
    let ring = (0..n as u32).filter(|&i| (w.pos[i as usize].y - w.pos[mid].y).abs() < 1e-3).collect();
    let base: Vec<u32> = (0..n as u32).filter(|&i| w.pos[i as usize].y < lo + 1e-3).collect();
    if !k.air {
        w.air.rho0 = 0.0;
    }
    if k.pin_base {
        for &i in &base {
            w.set_inv_mass(i, 0.0);
        }
    }
    if k.equal_mass {
        let beams = w.beam_count() as usize;
        let old: Vec<Real> = (0..beams).map(|b| w.inv_mass[w.beam_a[b] as usize] + w.inv_mass[w.beam_b[b] as usize]).collect();
        let movable: Vec<u32> = (0..n as u32).filter(|&i| w.inv_mass[i as usize] != 0.0).collect();
        let total: Real = movable.iter().map(|&i| 1.0 / w.inv_mass[i as usize]).sum();
        let mean = total / movable.len() as Real;
        for &i in &movable {
            w.set_inv_mass(i, 1.0 / mean);
        }
        for b in 0..beams {
            let new = w.inv_mass[w.beam_a[b] as usize] + w.inv_mass[w.beam_b[b] as usize];
            if old[b] == 0.0 {
                continue;
            }
            let f = new / old[b];
            w.compliance[b] *= f;
            w.yield_strain[b] *= f;
            w.break_strain[b] *= f;
            w.damping[b] /= f;
        }
    }
    if let Some(target) = k.omega_h {
        let n_sub = k.n.expect("omega_h needs a fixed n") as Real;
        let s = omega_max(&w) * (STEP_SECONDS / n_sub) / target;
        let s = s * s;
        for b in 0..w.beam_count() as usize {
            w.compliance[b] *= s;
            w.yield_strain[b] *= s;
            w.break_strain[b] *= s;
            w.damping[b] /= s.sqrt();
        }
    }
    if k.zeta != 1.0 {
        for d in w.damping.iter_mut() {
            *d *= k.zeta;
        }
    }
    Stack { w, mid, ring, base }
}

fn knock_at(s: &Stack, step: usize) -> Vec<(u32, Vec3)> {
    if step < SETTLE || step >= SETTLE + KNOCK_STEPS {
        return Vec::new();
    }
    s.ring.iter().map(|&i| (i, Vec3::new(KNOCK_N / s.ring.len() as Real, 0.0, 0.0))).collect()
}

/// One 60 Hz step of the scene (two 120 Hz steps when `half_steps`), the knock re-sent to each.
fn scene_step(s: &mut Stack, k: &Knobs, step: usize, measure: bool, log: &mut Log) {
    let cycles = if k.half_steps { 2 } else { 1 };
    let nodes = s.w.node_count() as usize;
    for _ in 0..cycles {
        let kn = if k.knock { knock_at(s, step) } else { Vec::new() };
        let mut knock = vec![Vec3::ZERO; nodes];
        for &(i, f) in &kn {
            apply(&mut s.w, &[cmd(CMD_ADD_FORCE, i, 0, &[f.x, f.y, f.z])]);
            knock[i as usize] = f;
        }
        variant_step(&mut s.w, k, cycles, &knock, measure, log);
    }
}

// ---------------------------------------------------------------------------------------------
// Time runs

#[derive(Default)]
struct Run {
    a: Vec<Real>,
    kmax: Vec<Real>,
    terms: [Real; 7],
    de: Real,
    n: u32,
    yields: u64,
    /// Mid-ring node position (x, z) every 60 Hz step from the knock.
    series: Vec<(Real, Real)>,
}

fn sigma(a: &[Real]) -> Real {
    let pts: Vec<(Real, Real)> = a.iter().enumerate().skip(6).map(|(k, &v)| ((k as Real + 0.5) * 10.0, v.max(1e-300).ln())).collect();
    let n = pts.len() as Real;
    let (sx, sy) = pts.iter().fold((0.0, 0.0), |(x, y), p| (x + p.0, y + p.1));
    let (mx, my) = (sx / n, sy / n);
    let (num, den) = pts.iter().fold((0.0, 0.0), |(u, d), p| (u + (p.0 - mx) * (p.1 - my), d + (p.0 - mx) * (p.0 - mx)));
    num / den
}

fn class(a: &[Real]) -> &'static str {
    if a.iter().all(|&v| v < 1e-6) {
        return "rest";
    }
    let s = sigma(a);
    let mut lo = Real::INFINITY;
    for &v in a {
        if v >= 1e-5 && v > 2.0 * lo {
            return "growth";
        }
        lo = lo.min(v);
    }
    if s > 0.001 {
        "growth"
    } else if s < -0.001 {
        "decay"
    } else {
        "limit-cycle"
    }
}

fn total_energy_g(w: &World, g: Real) -> Real {
    let mut e = 0.0;
    for i in 0..w.node_count() as usize {
        if w.inv_mass[i] == 0.0 {
            continue;
        }
        let m = 1.0 / w.inv_mass[i];
        e += 0.5 * m * w.vel[i].length_squared() - m * g * gravity_at(w.pos[i]).y * w.pos[i].y;
    }
    for b in 0..w.beam_count() as usize {
        if w.compliance[b] == 0.0 {
            continue;
        }
        let c = (w.pos[w.beam_b[b] as usize] - w.pos[w.beam_a[b] as usize]).length() - w.rest[b];
        e += 0.5 * c * c / w.compliance[b];
    }
    e
}

fn run(k: &Knobs, seconds: usize) -> Run {
    let mut s = stack(k);
    let nodes = s.w.node_count() as usize;
    let mut r = Run::default();
    let (mut lo, mut hi) = ([Real::INFINITY; 2], [Real::NEG_INFINITY; 2]);
    let mut kmax: Real = 0.0;
    let mut e_knock = 0.0;
    for step in 0..SETTLE + seconds * 60 {
        let measure = step >= SETTLE;
        let mut log = Log::default();
        scene_step(&mut s, k, step, measure, &mut log);
        r.n = r.n.max(log.n);
        r.yields += log.yields as u64;
        if step + 1 == SETTLE {
            e_knock = total_energy_g(&s.w, k.gravity);
        }
        if !measure {
            continue;
        }
        for i in 0..7 {
            r.terms[i] += log.t[i];
        }
        let p = s.w.pos[s.mid];
        r.series.push((p.x, p.z));
        for (ax, x) in [p.x, p.z].into_iter().enumerate() {
            lo[ax] = lo[ax].min(x);
            hi[ax] = hi[ax].max(x);
        }
        let mut ke = 0.0;
        for i in 0..nodes {
            if s.w.inv_mass[i] != 0.0 {
                ke += 0.5 / s.w.inv_mass[i] * s.w.vel[i].length_squared();
            }
        }
        kmax = kmax.max(ke);
        if (step + 1 - SETTLE) % WINDOW == 0 {
            r.a.push((0..2).map(|ax| 0.5 * (hi[ax] - lo[ax])).fold(0.0, Real::max));
            r.kmax.push(kmax);
            (lo, hi) = ([Real::INFINITY; 2], [Real::NEG_INFINITY; 2]);
            kmax = 0.0;
        }
    }
    r.de = total_energy_g(&s.w, k.gravity) - e_knock;
    r
}

/// Dominant frequency (Hz) of a 60 Hz series between two indices, mean removed, by a direct
/// Fourier scan from 0.05 to 30 Hz in 0.005 Hz steps (test-side analysis; library trigonometry).
fn dominant_freq(x: &[Real]) -> (Real, Real) {
    let n = x.len();
    let mean = x.iter().sum::<Real>() / n as Real;
    let mut best = (0.0, 0.0);
    let mut f = 0.05;
    while f <= 30.0 {
        let wdt = 2.0 * std::f64::consts::PI * f * STEP_SECONDS;
        let (mut c, mut s) = (0.0, 0.0);
        for (i, &v) in x.iter().enumerate() {
            let (si, co) = (wdt * i as Real).sin_cos();
            c += (v - mean) * co;
            s += (v - mean) * si;
        }
        let p = c * c + s * s;
        if p > best.1 {
            best = (f, p);
        }
        f += 0.005;
    }
    best
}

fn row(k: &Knobs, r: &Run, ms: u128) -> String {
    let a = &r.a;
    let structure = r.terms[2] + r.terms[3] + r.terms[4];
    let mut x: Vec<Real> = r.series.iter().map(|p| p.0).collect();
    let from = x.len().min(60 * 60);
    let to = x.len().min(60 * 180);
    let f = if to > from + 600 { dominant_freq(&x[from..to]).0 } else { 0.0 };
    x.clear();
    format!(
        "{}\tn {}\t{}\t{:+.4}\t{:.2e}\t{:.2e}\t{:.2e}\t{:.2e}\t{:+.3e}\t{:+.3e}\t{:+.3e}\t{:+.3e}\t{:+.3e}\t{:+.3e}\t{:.3}\t{}\t{}",
        k.name,
        r.n,
        class(a),
        sigma(a),
        a[0],
        a.iter().cloned().fold(Real::INFINITY, Real::min),
        a[a.len() - 1],
        r.kmax[r.kmax.len() - 1],
        r.de,
        r.terms[0],
        r.terms[1],
        structure,
        r.terms[5],
        r.terms[6],
        f,
        r.yields,
        ms
    )
}

const HEADER: &str = "variant\tsubsteps\tclass\tsigma_per_s\ta_first_m\ta_min_m\ta_last_m\tK_last_J\tdE_J\tknock_J\tair_J\tstructure_J\tderive_J\tdamp_J\tf_60_180s_Hz\tyields\tms";

fn time_variants() -> Vec<Knobs> {
    let n13 = Knobs { n: Some(13), ..DEFAULT };
    let mut v = vec![Knobs { name: "rule (13), the core", ..DEFAULT }];
    // 1: stiffness sweep at 13 substeps.
    for (name, wh) in [
        ("e1 omega_max h 0.20", 0.2),
        ("e1 omega_max h 0.30", 0.3),
        ("e1 omega_max h 0.40", 0.4),
        ("e1 omega_max h 0.50", 0.5),
        ("e1 omega_max h 0.60", 0.6),
        ("e1 omega_max h 0.76", 0.7641),
        ("e1 omega_max h 0.90", 0.9),
        ("e1 omega_max h 1.00", 1.0),
        ("e1 omega_max h 1.20", 1.2),
        ("e1 omega_max h 1.50", 1.5),
    ] {
        v.push(Knobs { name, omega_h: Some(wh), ..n13 });
    }
    // 2: equal cost.
    v.push(Knobs { name: "e2 13 x 1 sweep", ..n13 });
    v.push(Knobs { name: "e2 13 x 2 sweeps, multiplier carried", sweeps: 2, accumulate: true, ..n13 });
    v.push(Knobs { name: "e2 13 x 2 sweeps, plain repeat", sweeps: 2, ..n13 });
    v.push(Knobs { name: "e2 26 x 1 sweep", n: Some(26), ..DEFAULT });
    v.push(Knobs { name: "e2 13 x 8 sweeps, multiplier carried", sweeps: 8, accumulate: true, ..n13 });
    v.push(Knobs { name: "e2 13 x 32 sweeps, multiplier carried", sweeps: 32, accumulate: true, ..n13 });
    // 3: order.
    v.push(Knobs { name: "e3 13 reverse", order: Order::Reverse, ..n13 });
    v.push(Knobs { name: "e3 13 alternating", order: Order::Alternate, ..n13 });
    v.push(Knobs { name: "e3 13 symmetric, multiplier carried", order: Order::Symmetric, accumulate: true, ..n13 });
    v.push(Knobs { name: "e3 13 symmetric, half stiffness each", order: Order::SymmetricHalf, ..n13 });
    // 4: outer step.
    v.push(Knobs { name: "e4 60 Hz x 26", n: Some(26), ..DEFAULT });
    v.push(Knobs { name: "e4 120 Hz x 13", n: Some(13), half_steps: true, ..DEFAULT });
    // 5: equal masses.
    v.push(Knobs { name: "e5 equal node masses, 13", equal_mass: true, ..n13 });
    // 8: velocity from the multiplier.
    v.push(Knobs { name: "e8 13 velocity from multiplier, same direction", vel: VelFrom::MultSameDir, ..n13 });
    v.push(Knobs { name: "e8 13 velocity from multiplier, end direction", vel: VelFrom::MultFinalDir, ..n13 });
    // Beam damping off, for the cures.
    v.push(Knobs { name: "z0 13 x 1", zeta: 0.0, ..n13 });
    v.push(Knobs { name: "z0 13 x 2 carried", zeta: 0.0, sweeps: 2, accumulate: true, ..n13 });
    v.push(Knobs { name: "z0 13 symmetric carried", zeta: 0.0, order: Order::Symmetric, accumulate: true, ..n13 });
    v.push(Knobs { name: "z0 26 x 1", zeta: 0.0, n: Some(26), ..DEFAULT });
    v.push(Knobs { name: "z0 32 x 1", zeta: 0.0, n: Some(32), ..DEFAULT });
    v.push(Knobs { name: "z0 13 alternating", zeta: 0.0, order: Order::Alternate, ..n13 });
    v.push(Knobs { name: "sym z0 13 symmetric half stiffness", zeta: 0.0, order: Order::SymmetricHalf, ..n13 });
    v.push(Knobs { name: "sym 7 symmetric half stiffness", order: Order::SymmetricHalf, n: Some(7), ..DEFAULT });
    v.push(Knobs { name: "sym 7 symmetric half stiffness, zeta 0", zeta: 0.0, order: Order::SymmetricHalf, n: Some(7), ..DEFAULT });
    v.push(Knobs { name: "alt rule (13)", order: Order::Alternate, ..DEFAULT });
    v.push(Knobs { name: "alt 13, omega_max h 1.5", order: Order::Alternate, omega_h: Some(1.5), ..n13 });
    v
}

/// Experiments 1 to 5 and 8 as time runs on the awake craft stack.
#[test]
#[ignore]
fn time_runs() {
    let secs: usize = std::env::var("MECH_SECONDS").ok().and_then(|s| s.parse().ok()).unwrap_or(600);
    let only = std::env::var("MECH_ONLY").ok();
    let mut text = format!("# awake craft stack, on rock, air on, knocked 1 kN for 6 steps after 5 s; {secs} s from the knock\n{HEADER}\n");
    println!("{HEADER}");
    for k in time_variants() {
        if only.as_deref().is_some_and(|o| !k.name.contains(o)) {
            continue;
        }
        let t0 = std::time::Instant::now();
        let r = run(&k, secs);
        let line = row(&k, &r, t0.elapsed().as_millis());
        println!("{line}");
        let _ = writeln!(text, "{line}");
        let a: Vec<String> = r.a.iter().step_by(6).map(|x| format!("{x:.2e}")).collect();
        let _ = writeln!(text, "#   a per minute: {}", a.join(" "));
        save(&format!("mechanism-time-{secs}s.tsv"), &text);
    }
}

fn save(name: &str, text: &str) {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../artifacts/stability");
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(format!("{dir}/{name}"), text);
}

// ---------------------------------------------------------------------------------------------
// The bit check: every knob at its default is the core's step

#[test]
fn default_knobs_are_the_core_step() {
    assert_eq!(isl_max_speed(), World::new().max_speed);
    // Since phase 13.3 the core's step is the symmetric carried-multiplier sweep (the old single
    // forward pass is `DEFAULT` here, kept as the baseline the experiments compare against).
    let core = Knobs { name: "core", order: Order::Symmetric, accumulate: true, ..DEFAULT };
    for (k, fixed) in [(core, None), (Knobs { n: Some(26), ..core }, Some(26u32))] {
        let mut s = stack(&k);
        let mut twin = stack(&k);
        for step in 0..SETTLE + 120 {
            let mut log = Log::default();
            scene_step(&mut s, &k, step, step % 7 == 0, &mut log);
            for (i, f) in knock_at(&twin, step) {
                apply(&mut twin.w, &[cmd(CMD_ADD_FORCE, i, 0, &[f.x, f.y, f.z])]);
            }
            match fixed {
                Some(n) => {
                    step_with_substeps(&mut twin.w, n);
                }
                None => {
                    step_with_rule(&mut twin.w, SubstepRule::DEFAULT);
                }
            }
            assert_eq!(state_hash(&s.w), state_hash(&twin.w), "variant copy left the core's bits at step {step} ({fixed:?})");
        }
    }
}

/// The awake stack's hashes (the ones `tests/ledger.rs` checks against WebAssembly) under the
/// default knobs, which must equal today's, and under alternating and symmetric order, as the 13.3 prediction.
#[test]
#[ignore]
fn fix_hash_prediction() {
    const OLD: [(usize, u64); 3] = [(300, 0xe81e_fb3a_f5ec_6016), (600, 0xe0f2_34cc_c0c9_dbcd), (1500, 0x0bbe_790e_208d_43a3)];
    let alt = Knobs { name: "alternating", order: Order::Alternate, ..DEFAULT };
    let sym = Knobs { name: "symmetric half stiffness", order: Order::SymmetricHalf, ..DEFAULT };
    for k in [DEFAULT, alt, sym] {
        let mut s = stack(&k);
        for step in 0..1500 {
            let mut log = Log::default();
            scene_step(&mut s, &k, step, false, &mut log);
            for &(at, old) in &OLD {
                if step + 1 == at {
                    let h = state_hash(&s.w);
                    println!("{}\tstep {at}\t{h:#018x}\t(today {old:#018x})", k.name);
                    if k.order == Order::Forward {
                        assert_eq!(h, old);
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Linear growth rate: the Jacobian of one step of the pinned stack

/// The pinned stack (base pinned, no contact, no air, no knock), settled 300 steps with its own
/// solve. With `unload`, gravity is then switched off and every rest length set to the settled
/// length, so the same shape is an equilibrium with no load in any beam.
fn lin_base(k: &Knobs, unload: bool) -> (Stack, Knobs) {
    let k = Knobs { pin_base: true, no_contact: true, air: false, knock: false, ..*k };
    let mut s = stack(&k);
    for step in 0..SETTLE {
        let mut log = Log::default();
        scene_step(&mut s, &k, step, false, &mut log);
    }
    if !unload {
        return (s, k);
    }
    for b in 0..s.w.beam_count() as usize {
        s.w.rest[b] = (s.w.pos[s.w.beam_b[b] as usize] - s.w.pos[s.w.beam_a[b] as usize]).length();
    }
    for v in s.w.vel.iter_mut() {
        *v = Vec3::ZERO;
    }
    (s, Knobs { gravity: 0.0, ..k })
}

/// Free nodes and the state vector (positions, then velocities scaled by `1 / ω_ref`).
const OMEGA_REF: Real = 100.0;

fn free_nodes(w: &World) -> Vec<usize> {
    (0..w.node_count() as usize).filter(|&i| w.inv_mass[i] != 0.0).collect()
}

fn phi(base: &Stack, k: &Knobs, free: &[usize], x: &[Real]) -> Vec<Real> {
    let mut s = stack(k);
    s.w.rest.copy_from_slice(&base.w.rest);
    s.w.pos.copy_from_slice(&base.w.pos);
    s.w.vel.copy_from_slice(&base.w.vel);
    let m = free.len();
    for (j, &i) in free.iter().enumerate() {
        s.w.pos[i] = Vec3::new(x[3 * j], x[3 * j + 1], x[3 * j + 2]);
        s.w.vel[i] = Vec3::new(x[3 * (m + j)], x[3 * (m + j) + 1], x[3 * (m + j) + 2]) * OMEGA_REF;
    }
    let mut log = Log::default();
    scene_step(&mut s, k, SETTLE + 1000, false, &mut log);
    assert_eq!(log.yields, 0);
    let mut y = vec![0.0; 6 * m];
    for (j, &i) in free.iter().enumerate() {
        let (p, v) = (s.w.pos[i], s.w.vel[i] / OMEGA_REF);
        y[3 * j..3 * j + 3].copy_from_slice(&[p.x, p.y, p.z]);
        y[3 * (m + j)..3 * (m + j) + 3].copy_from_slice(&[v.x, v.y, v.z]);
    }
    y
}

struct Lin {
    /// Growth rate of the dominant mode's amplitude, per second (from the log-norm average).
    sigma: Real,
    /// The same from the two-vector fit, and the fitted frequency (Hz) and fit residual.
    sigma_fit: Real,
    freq: Real,
    resid: Real,
    /// Shape: share of the dominant vector's position part at each height band (bottom to top).
    vec: Vec<Real>,
}

fn linear(k: &Knobs, unload: bool, iters: usize) -> Lin {
    let (base, k) = lin_base(k, unload);
    let free = free_nodes(&base.w);
    let m = free.len();
    let dim = 6 * m;
    let mut x0 = vec![0.0; dim];
    for (j, &i) in free.iter().enumerate() {
        let (p, v) = (base.w.pos[i], base.w.vel[i] / OMEGA_REF);
        x0[3 * j..3 * j + 3].copy_from_slice(&[p.x, p.y, p.z]);
        x0[3 * (m + j)..3 * (m + j) + 3].copy_from_slice(&[v.x, v.y, v.z]);
    }
    const EPS: Real = 1e-7;
    // Column-major Jacobian.
    let mut jac = vec![0.0; dim * dim];
    for c in 0..dim {
        let mut xp = x0.clone();
        xp[c] += EPS;
        let mut xm = x0.clone();
        xm[c] -= EPS;
        let (yp, ym) = (phi(&base, &k, &free, &xp), phi(&base, &k, &free, &xm));
        for r in 0..dim {
            jac[c * dim + r] = (yp[r] - ym[r]) / (2.0 * EPS);
        }
    }
    let mul = |v: &[Real]| -> Vec<Real> {
        let mut y = vec![0.0; dim];
        for c in 0..dim {
            let vc = v[c];
            if vc == 0.0 {
                continue;
            }
            let col = &jac[c * dim..(c + 1) * dim];
            for r in 0..dim {
                y[r] += col[r] * vc;
            }
        }
        y
    };
    let norm = |v: &[Real]| v.iter().map(|x| x * x).sum::<Real>().sqrt();
    // Start from a smooth sway: every free node moved along x by its height.
    let mut v: Vec<Real> = (0..dim).map(|r| if r < 3 * m && r % 3 == 0 { base.w.pos[free[r / 3]].y } else { 1e-3 * ((r * 7919 % 101) as Real - 50.0) }).collect();
    let n0 = norm(&v);
    v.iter_mut().for_each(|x| *x /= n0);
    let mut logsum = 0.0;
    let count = iters / 2;
    for it in 0..iters {
        let mut y = mul(&v);
        let ny = norm(&y);
        if it >= iters - count {
            logsum += ny.ln();
        }
        y.iter_mut().for_each(|x| *x /= ny);
        v = y;
    }
    let sigma = logsum / count as Real / STEP_SECONDS;
    // Two-vector fit: J²v ≈ a Jv + b v.
    let u = mul(&v);
    let w2 = mul(&u);
    let dot = |a: &[Real], b: &[Real]| a.iter().zip(b).map(|(x, y)| x * y).sum::<Real>();
    let (uu, uv, vv, wu, wv) = (dot(&u, &u), dot(&u, &v), dot(&v, &v), dot(&w2, &u), dot(&w2, &v));
    let det = uu * vv - uv * uv;
    let a = (wu * vv - wv * uv) / det;
    let b = (wv * uu - wu * uv) / det;
    let res: Vec<Real> = (0..dim).map(|r| w2[r] - a * u[r] - b * v[r]).collect();
    let resid = norm(&res) / norm(&w2);
    let disc = a * a + 4.0 * b;
    let (modulus, arg) = if disc < 0.0 { ((-b).sqrt(), ((-disc).sqrt() / 2.0).atan2(a / 2.0)) } else { (((a.abs() + disc.sqrt()) / 2.0), 0.0) };
    // Shape by height band.
    let (lo, hi) = free.iter().fold((Real::INFINITY, Real::NEG_INFINITY), |(l, h), &i| (l.min(base.w.pos[i].y), h.max(base.w.pos[i].y)));
    let mut bands = vec![0.0; 6];
    for (j, &i) in free.iter().enumerate() {
        let band = (((base.w.pos[i].y - lo) / (hi - lo + 1e-9)) * 6.0) as usize;
        bands[band.min(5)] += v[3 * j].powi(2) + v[3 * j + 1].powi(2) + v[3 * j + 2].powi(2);
    }
    let tot: Real = bands.iter().sum();
    bands.iter_mut().for_each(|x| *x /= tot);
    Lin { sigma, sigma_fit: modulus.ln() / STEP_SECONDS, freq: arg / (2.0 * std::f64::consts::PI * STEP_SECONDS), resid, vec: bands }
}

fn lin_variants() -> Vec<(Knobs, bool)> {
    let n13 = Knobs { n: Some(13), ..DEFAULT };
    let mut v = vec![
        (Knobs { name: "13 x 1 (the core's scheme)", ..n13 }, false),
        (Knobs { name: "13 x 1, unloaded (gravity off, rest = settled length)", ..n13 }, true),
        (Knobs { name: "13 x 1, zeta 0", zeta: 0.0, ..n13 }, false),
        (Knobs { name: "13 x 1, zeta 0, unloaded", zeta: 0.0, ..n13 }, true),
        (Knobs { name: "10 x 1 (pinned stack's rule)", n: Some(10), ..DEFAULT }, false),
        (Knobs { name: "e2 13 x 2 carried", sweeps: 2, accumulate: true, ..n13 }, false),
        (Knobs { name: "e2 13 x 2 plain repeat", sweeps: 2, ..n13 }, false),
        (Knobs { name: "e2 26 x 1", n: Some(26), ..DEFAULT }, false),
        (Knobs { name: "e2 13 x 32 carried (converged)", sweeps: 32, accumulate: true, ..n13 }, false),
        (Knobs { name: "e2 13 x 32 carried, zeta 0", sweeps: 32, accumulate: true, zeta: 0.0, ..n13 }, false),
        (Knobs { name: "e3 13 reverse", order: Order::Reverse, ..n13 }, false),
        (Knobs { name: "e3 13 alternating", order: Order::Alternate, ..n13 }, false),
        (Knobs { name: "e3 13 symmetric carried", order: Order::Symmetric, accumulate: true, ..n13 }, false),
        (Knobs { name: "e3 13 symmetric half stiffness", order: Order::SymmetricHalf, ..n13 }, false),
        (Knobs { name: "e5 13 equal masses", equal_mass: true, ..n13 }, false),
        (Knobs { name: "e8 13 velocity, multiplier end direction", vel: VelFrom::MultFinalDir, ..n13 }, false),
        (Knobs { name: "32 x 1", n: Some(32), ..DEFAULT }, false),
    ];
    for (name, wh) in [("e1 13, omega_max h 0.3", 0.3), ("e1 13, omega_max h 0.5", 0.5), ("e1 13, omega_max h 1.0", 1.0), ("e1 13, omega_max h 1.5", 1.5)] {
        v.push((Knobs { name, omega_h: Some(wh), ..n13 }, false));
    }
    // The alternating-order candidate across the range the rule can produce.
    let alt = Knobs { order: Order::Alternate, ..n13 };
    for (name, wh) in [("alt 13, omega_max h 0.5", 0.5), ("alt 13, omega_max h 1.0", 1.0), ("alt 13, omega_max h 1.5", 1.5), ("alt 13, omega_max h 2.0", 2.0)] {
        v.push((Knobs { name, omega_h: Some(wh), ..alt }, false));
    }
    for (name, n) in [("alt 4", 4), ("alt 6", 6), ("alt 10", 10), ("alt 12", 12), ("alt 14", 14), ("alt 26", 26)] {
        v.push((Knobs { name, n: Some(n), ..alt }, false));
    }
    v.push((Knobs { name: "alt 13, zeta 0", zeta: 0.0, ..alt }, false));
    v.push((Knobs { name: "alt 13, zeta 0, unloaded", zeta: 0.0, ..alt }, true));
    v.push((Knobs { name: "alt 13, equal masses", equal_mass: true, ..alt }, false));
    for (name, n) in [("symhalf 4", 4), ("symhalf 7", 7), ("symhalf 10", 10), ("symhalf 26", 26)] {
        v.push((Knobs { name, n: Some(n), order: Order::SymmetricHalf, ..DEFAULT }, false));
    }
    v.push((Knobs { name: "symhalf 13, zeta 0, unloaded", zeta: 0.0, order: Order::SymmetricHalf, ..n13 }, true));
    v.push((Knobs { name: "symhalf 13, omega_max h 1.5", order: Order::SymmetricHalf, omega_h: Some(1.5), ..n13 }, false));
    v.push((Knobs { name: "carried2 13, omega_max h 1.5", sweeps: 2, accumulate: true, omega_h: Some(1.5), ..n13 }, false));
    v
}

/// The linear growth rate of the worst mode per variant (pinned stack).
#[test]
#[ignore]
fn linear_rates() {
    let iters: usize = std::env::var("MECH_ITERS").ok().and_then(|s| s.parse().ok()).unwrap_or(20000);
    let only = std::env::var("MECH_ONLY").ok();
    let mut text = format!("# pinned stack (base pinned, no contact, no air), Jacobian of one 60 Hz step, power iteration {iters}\nvariant\tsigma_lin_per_s\tsigma_fit_per_s\tfreq_Hz\tfit_resid\tshape_by_height_band_bottom_to_top\tms\n");
    for (k, unload) in lin_variants() {
        if only.as_deref().is_some_and(|o| !k.name.contains(o)) {
            continue;
        }
        let t0 = std::time::Instant::now();
        let l = linear(&k, unload, iters);
        let bands: Vec<String> = l.vec.iter().map(|x| format!("{x:.2}")).collect();
        let line = format!("{}\t{:+.5}\t{:+.5}\t{:.3}\t{:.1e}\t{}\t{}", k.name, l.sigma, l.sigma_fit, l.freq, l.resid, bands.join(" "), t0.elapsed().as_millis());
        println!("{line}");
        let _ = writeln!(text, "{line}");
        save("mechanism-linear.tsv", &text);
    }
}

// ---------------------------------------------------------------------------------------------
// Experiment 6: the stack's vibration modes, the growing mode, aliasing

/// Symmetric eigen-decomposition by cyclic Jacobi rotations (test-side analysis).
fn jacobi_eigen(mut a: Vec<Real>, n: usize) -> (Vec<Real>, Vec<Real>) {
    let mut v = vec![0.0; n * n];
    for i in 0..n {
        v[i * n + i] = 1.0;
    }
    for _sweep in 0..100 {
        let mut off = 0.0;
        for p in 0..n {
            for q in p + 1..n {
                off += a[p * n + q] * a[p * n + q];
            }
        }
        if off < 1e-22 {
            break;
        }
        for p in 0..n {
            for q in p + 1..n {
                let apq = a[p * n + q];
                if apq.abs() < 1e-300 {
                    continue;
                }
                let theta = (a[q * n + q] - a[p * n + p]) / (2.0 * apq);
                let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let t = if theta == 0.0 { 1.0 } else { t };
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for r in 0..n {
                    let (arp, arq) = (a[r * n + p], a[r * n + q]);
                    a[r * n + p] = c * arp - s * arq;
                    a[r * n + q] = s * arp + c * arq;
                }
                for r in 0..n {
                    let (apr, aqr) = (a[p * n + r], a[q * n + r]);
                    a[p * n + r] = c * apr - s * aqr;
                    a[q * n + r] = s * apr + c * aqr;
                }
                for r in 0..n {
                    let (vrp, vrq) = (v[r * n + p], v[r * n + q]);
                    v[r * n + p] = c * vrp - s * vrq;
                    v[r * n + q] = s * vrp + c * vrq;
                }
            }
        }
    }
    ((0..n).map(|i| a[i * n + i]).collect(), v)
}

/// Mass-normalised modes of the settled pinned stack: stiffness from every beam's axial term
/// `k d dᵀ` and its load term `T / L (I − d dᵀ)` (tension positive). Returns (ω per mode
/// ascending, mode shapes as columns of `M^-1/2`-scaled vectors over the free coordinates).
fn modes(w: &World, free: &[usize]) -> (Vec<Real>, Vec<Vec<Real>>) {
    let n = 3 * free.len();
    let mut idx = vec![usize::MAX; w.node_count() as usize];
    for (j, &i) in free.iter().enumerate() {
        idx[i] = j;
    }
    let mut kmat = vec![0.0; n * n];
    for b in 0..w.beam_count() as usize {
        let (a, c) = (w.beam_a[b] as usize, w.beam_b[b] as usize);
        let d = w.pos[c] - w.pos[a];
        let len = d.length();
        let dir = d / len;
        let ks = 1.0 / w.compliance[b];
        let tension = (len - w.rest[b]) * ks;
        let dv = [dir.x, dir.y, dir.z];
        let mut blk = [[0.0; 3]; 3];
        for r in 0..3 {
            for s in 0..3 {
                let id = if r == s { 1.0 } else { 0.0 };
                blk[r][s] = ks * dv[r] * dv[s] + tension / len * (id - dv[r] * dv[s]);
            }
        }
        for (p, sp) in [(a, 1.0), (c, -1.0)] {
            for (q, sq) in [(a, 1.0), (c, -1.0)] {
                if idx[p] == usize::MAX || idx[q] == usize::MAX {
                    continue;
                }
                for r in 0..3 {
                    for s in 0..3 {
                        kmat[(3 * idx[p] + r) * n + 3 * idx[q] + s] += sp * sq * blk[r][s];
                    }
                }
            }
        }
    }
    let sq: Vec<Real> = free.iter().flat_map(|&i| [w.inv_mass[i].sqrt(); 3]).collect();
    for r in 0..n {
        for s in 0..n {
            kmat[r * n + s] *= sq[r] * sq[s];
        }
    }
    let (vals, vecs) = jacobi_eigen(kmat, n);
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&x, &y| vals[x].partial_cmp(&vals[y]).unwrap());
    let om = order.iter().map(|&i| vals[i].max(0.0).sqrt()).collect();
    let shapes = order.iter().map(|&i| (0..n).map(|r| vecs[r * n + i]).collect()).collect();
    (om, shapes)
}

/// Experiment 6: the modes, the time run's dominant frequency, the Jacobian's, and how the kinetic
/// energy splits over the modes as the pinned stack grows at 13 substeps.
#[test]
#[ignore]
fn modes_and_aliasing() {
    let secs: usize = std::env::var("MECH_SECONDS").ok().and_then(|s| s.parse().ok()).unwrap_or(240);
    let k = Knobs { name: "pinned 13", n: Some(13), pin_base: true, no_contact: true, air: false, ..DEFAULT };
    let mut text = String::new();
    let (base, _) = lin_base(&k, false);
    let free = free_nodes(&base.w);
    let (om, shapes) = modes(&base.w, &free);
    let h = STEP_SECONDS / 13.0;
    let _ = writeln!(text, "# pinned stack, settled: lowest modes from K (axial + load term) and M; f_hz, omega_h at 13 substeps; and highest");
    for (i, &o) in om.iter().enumerate().take(12) {
        let _ = writeln!(text, "mode {i}\t{:.4} Hz\tomega h {:.4}", o / (2.0 * std::f64::consts::PI), o * h);
    }
    let _ = writeln!(text, "highest\t{:.2} Hz\tomega h {:.4}", om[om.len() - 1] / (2.0 * std::f64::consts::PI), om[om.len() - 1] * h);
    // Time run with modal kinetic energy shares at chosen times.
    let mut s = stack(&k);
    let sqm: Vec<Real> = free.iter().map(|&i| (1.0 / s.w.inv_mass[i]).sqrt()).collect();
    let mut series = Vec::new();
    let _ = writeln!(text, "# kinetic energy by mode during the run (share of total), knocked at 5 s");
    let _ = writeln!(text, "t_s\tK_J\tmode0\tmode1\tmode2\tmode3\tmodes4-11\trest");
    for step in 0..SETTLE + secs * 60 {
        let mut log = Log::default();
        scene_step(&mut s, &k, step, false, &mut log);
        if step >= SETTLE {
            series.push(s.w.pos[s.mid].x);
        }
        let t = (step + 1) as Real * STEP_SECONDS;
        if (step + 1) % 1200 == 0 {
            // q̇_i = φ_iᵀ M^{1/2} v.
            let vv: Vec<Real> = free.iter().enumerate().flat_map(|(j, &i)| [s.w.vel[i].x * sqm[j], s.w.vel[i].y * sqm[j], s.w.vel[i].z * sqm[j]]).collect();
            let ktot: Real = vv.iter().map(|x| 0.5 * x * x).sum();
            let e: Vec<Real> = shapes.iter().map(|phi| 0.5 * phi.iter().zip(&vv).map(|(a, b)| a * b).sum::<Real>().powi(2)).collect();
            let low4: Real = e[4..12].iter().sum();
            let rest: Real = e[12..].iter().sum();
            let _ = writeln!(text, "{:.0}\t{:.3e}\t{:.3}\t{:.3}\t{:.3}\t{:.3}\t{:.3}\t{:.2e}", t, ktot, e[0] / ktot, e[1] / ktot, e[2] / ktot, e[3] / ktot, low4 / ktot, rest / ktot);
        }
    }
    for (from, to) in [(10, 60), (60, 180), (180, secs)] {
        if to * 60 <= series.len() && to > from {
            let (f, _) = dominant_freq(&series[from * 60..to * 60]);
            let _ = writeln!(text, "dominant frequency of the mid-ring sway {from}-{to} s: {f:.3} Hz; step rate / f = {:.2}, substep rate (780 Hz) / f = {:.1}", 60.0 / f, 780.0 / f);
        }
    }
    let l = linear(&k, false, 20000);
    let _ = writeln!(text, "Jacobian dominant mode: sigma {:+.5}/s, frequency {:.3} Hz (fit residual {:.1e})", l.sigma, l.freq, l.resid);
    println!("{text}");
    save("mechanism-modes.txt", &text);
}

// ---------------------------------------------------------------------------------------------
// Experiment 7: one beam and a three-beam chain against backward Euler (exact linear maps)

/// One substep of a 1D chain (node 0 pinned at 0, masses `m[1..]`, springs `k[i]` between node
/// `i − 1` and `i`, rest 0), as a map on `(u, v)`: `gs` the core's scheme (predict, one forward
/// projection pass with `α = 1 / (k h²)`, velocity from the position change), otherwise backward
/// Euler solved exactly.
fn chain_map(m: &[Real], k: &[Real], h: Real, gs: bool, order_rev: bool) -> Vec<Real> {
    let n = m.len();
    let dim = 2 * n;
    let mut out = vec![0.0; dim * dim];
    for c in 0..dim {
        let mut u = vec![0.0; n];
        let mut v = vec![0.0; n];
        if c < n {
            u[c] = 1.0;
        } else {
            v[c - n] = 1.0;
        }
        let (un, vn) = if gs {
            let mut x: Vec<Real> = (0..n).map(|i| u[i] + h * v[i]).collect();
            let idx: Vec<usize> = if order_rev { (0..n).rev().collect() } else { (0..n).collect() };
            for &i in &idx {
                let (xa, wa) = if i == 0 { (0.0, 0.0) } else { (x[i - 1], 1.0 / m[i - 1]) };
                let wb = 1.0 / m[i];
                let alpha = 1.0 / (k[i] * h * h);
                let dl = -(x[i] - xa) / (wa + wb + alpha);
                if i > 0 {
                    x[i - 1] -= wa * dl;
                }
                x[i] += wb * dl;
            }
            let vn: Vec<Real> = (0..n).map(|i| (x[i] - u[i]) / h).collect();
            (x, vn)
        } else {
            // (M + h² K) x = M (u + h v), tridiagonal, by dense Gaussian elimination.
            let mut a = vec![0.0; n * n];
            let mut rhs: Vec<Real> = (0..n).map(|i| m[i] * (u[i] + h * v[i])).collect();
            for i in 0..n {
                a[i * n + i] += m[i] + h * h * k[i];
                if i + 1 < n {
                    a[i * n + i] += h * h * k[i + 1];
                    a[i * n + i + 1] -= h * h * k[i + 1];
                    a[(i + 1) * n + i] -= h * h * k[i + 1];
                }
            }
            for p in 0..n {
                for r in p + 1..n {
                    let f = a[r * n + p] / a[p * n + p];
                    for s in p..n {
                        a[r * n + s] -= f * a[p * n + s];
                    }
                    rhs[r] -= f * rhs[p];
                }
            }
            let mut x = vec![0.0; n];
            for p in (0..n).rev() {
                let mut s = rhs[p];
                for q in p + 1..n {
                    s -= a[p * n + q] * x[q];
                }
                x[p] = s / a[p * n + p];
            }
            let vn: Vec<Real> = (0..n).map(|i| (x[i] - u[i]) / h).collect();
            (x, vn)
        };
        for r in 0..n {
            out[r * dim + c] = un[r];
            out[(r + n) * dim + c] = vn[r];
        }
    }
    out
}

/// Spectral radius by power iteration (log-norm average) and the largest one-step energy ratio
/// over the map's states (power iteration on the energy-norm map's symmetric part, `AᵀEA` against
/// `E`).
fn radius_and_gain(a: &[Real], dim: usize, m: &[Real], k: &[Real]) -> (Real, Real) {
    let mul = |x: &[Real]| -> Vec<Real> { (0..dim).map(|r| (0..dim).map(|c| a[r * dim + c] * x[c]).sum()).collect() };
    let mut x: Vec<Real> = (0..dim).map(|i| 1.0 + 0.37 * i as Real).collect();
    let mut logs = 0.0;
    let iters = 40000;
    for it in 0..iters {
        let y = mul(&x);
        let ny = y.iter().map(|v| v * v).sum::<Real>().sqrt();
        if it >= iters / 2 {
            logs += ny.ln();
        }
        x = y.iter().map(|v| v / ny).collect();
    }
    let rho = (logs / (iters / 2) as Real).exp();
    // Energy E = ½ vᵀ M v + ½ Σ k_i (u_i − u_{i−1})²; largest E(Ax)/E(x) by random search plus
    // refinement is enough here (small dims): sample many states.
    let n = m.len();
    let en = |x: &[Real]| -> Real {
        let mut e = 0.0;
        for i in 0..n {
            e += 0.5 * m[i] * x[n + i] * x[n + i];
            let d = x[i] - if i == 0 { 0.0 } else { x[i - 1] };
            e += 0.5 * k[i] * d * d;
        }
        e
    };
    let mut worst: Real = 0.0;
    let mut seed: u64 = 12345;
    for _ in 0..20000 {
        let x: Vec<Real> = (0..dim)
            .map(|_| {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                ((seed >> 11) as Real / (1u64 << 53) as Real) - 0.5
            })
            .collect();
        worst = worst.max(en(&mul(&x)) / en(&x));
    }
    (rho, worst)
}

#[test]
fn one_beam_is_backward_euler() {
    // One beam, end pinned: one projection pass is backward Euler exactly.
    for wh in [0.1, 0.5, 1.0, 2.0] {
        let (m, k) = ([2.0], [2.0 * (wh * 780.0) * (wh * 780.0)]);
        let h = 1.0 / 780.0;
        let gs = chain_map(&m, &k, h, true, false);
        let be = chain_map(&m, &k, h, false, false);
        let diff = gs.iter().zip(&be).map(|(a, b)| (a - b).abs()).fold(0.0, Real::max);
        assert!(diff < 1e-12, "one beam differs from backward Euler by {diff} at omega h {wh}");
    }
}

/// Experiment 7: the three-beam chain, one forward pass against backward Euler, over `ω h`.
#[test]
#[ignore]
fn chain_against_backward_euler() {
    let mut text = String::from("# 1D chain, node 0 pinned; masses m, springs k; one substep map. rho = spectral radius per substep; gain = largest one-step energy ratio found\ncase\tomega_max_h\trho_gs\trho_gs_reverse\trho_be\tgain_gs\tgain_be\n");
    let h = 1.0 / 780.0;
    for (case, m, kr) in [("equal", [1.0, 1.0, 1.0], [1.0, 1.0, 1.0]), ("mass ratio 2.3", [1.0, 2.3, 1.0], [1.0, 1.0, 1.0]), ("stiff middle", [1.0, 2.3, 1.0], [1.0, 4.0, 0.25])] {
        for wh in [0.1, 0.3, 0.5, 0.76, 1.0, 1.5, 2.0, 3.0] {
            // Scale so the largest beam ω (sqrt(k (w_a + w_b))) times h is `wh`.
            let mut om2: Real = 0.0;
            for i in 0..3 {
                let w = 1.0 / m[i] + if i == 0 { 0.0 } else { 1.0 / m[i - 1] };
                om2 = om2.max(kr[i] * w);
            }
            let s = (wh / h) * (wh / h) / om2;
            let k: Vec<Real> = kr.iter().map(|x| x * s).collect();
            let gs = chain_map(&m, &k, h, true, false);
            let gr = chain_map(&m, &k, h, true, true);
            let be = chain_map(&m, &k, h, false, false);
            let (rg, gg) = radius_and_gain(&gs, 6, &m, &k);
            let (rr, _) = radius_and_gain(&gr, 6, &m, &k);
            let (rb, gb) = radius_and_gain(&be, 6, &m, &k);
            let _ = writeln!(text, "{case}\t{wh}\t{rg:.8}\t{rr:.8}\t{rb:.8}\t{gg:.6}\t{gb:.6}");
        }
    }
    println!("{text}");
    save("mechanism-chain.tsv", &text);
}
