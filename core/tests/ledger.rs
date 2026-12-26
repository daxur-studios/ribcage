//! Plan 013, phase 13.2: the energy ledger and the hypothesis experiments. Measurement only; the
//! core is not changed.
//!
//! The ledger runs a step through the core's own halves ([`begin_step`], [`finish_step`]) with the
//! island solve replaced by a test-side copy of [`beam_core::solver::solve_island`] for islands of
//! loose nodes (no bodies, joints or craft contacts), built from the same public kernels in the same
//! order. It is checked bit for bit against the core's step (state hash every step), and between its
//! passes it reads the energy `E = KE + PE + elastic` (KE from the velocity implied by
//! `(pos − prev) / h` inside a substep), so every pass's energy change is one ledger term:
//!
//! - `knock`, `ext`: work of the knock and of the other external forces (air) in the prediction;
//! - `grav`: the rest of the prediction's change, the gravity integrator's own error;
//! - `beam`: the one-pass beam solve (springs and the yield cap);
//! - `push`, `recov`, `fric`: node ground contacts: the push, the split recovery's move of the start
//!   pose, friction; `bpush`, `brecov`, `bfric` the same for beam-midpoint contacts;
//! - `damp`: the beam damping pass; `clamp`: the speed clamp; `derive`: rounding of the velocity
//!   derive.
//!
//! The scenes come from the generators through `node scripts/stack-fixture.mjs`: the awake craft
//! stack of 13.1 (`test/fixtures/stack-awake.cmds`) and the owner's pinned wing of 13.0
//! (`test/fixtures/wing-owner-pinned.cmds`). Long runs are ignored; run them in release with
//! `cargo test --release --test ledger -- --ignored --nocapture`. Tables go to the gitignored
//! `artifacts/stability/`.

#[path = "support/parts.rs"]
mod parts;

use beam_core::command::CMD_ADD_FORCE;
use beam_core::failure::check_failure;
use beam_core::island::Island;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{begin_step, finish_step, gravity_at, state_hash, step_with_rule, total_energy, StepStats};
use beam_core::solver::{
    damp_beam, ground_friction_rec, push_ground_contact_rec, solve_distance, substep_count_with, Endpoint, Mass, Pose,
    Soil, SubstepRule, Vel,
};
use beam_core::task::{prepare_island, IslandOut, Shared, Substeps};
use beam_core::world::{World, BEAM_YIELDED};
use beam_core::STEP_SECONDS;
use parts::*;
use std::fmt::Write as _;

const STACK: &[u8] = include_bytes!("../../test/fixtures/stack-awake.cmds");
const WING: &[u8] = include_bytes!("../../test/fixtures/wing-owner-pinned.cmds");
/// As `test/stability-support.ts`: 5 s settle, 1 kN on the mid ring along +x for 6 steps, 10 s windows.
const SETTLE: usize = 300;
const KNOCK_STEPS: usize = 6;
const KNOCK_N: Real = 1e3;
const WINDOW: usize = 600;
/// The sand row of `src/surface.ts`: `k_p`, `c_p`, `μ`.
const SAND: (Real, Real, Real) = (5.0e6, 2.0e4, 0.55);
/// The awake stack's state hash after 300, 600 and 1500 steps (knock from step 300) in WebAssembly,
/// from `stackScene(core, { sleeping: false })` of `test/stability-support.ts`.
const WASM_HASHES: [(usize, u64); 3] = [(300, 0xe81e_fb3a_f5ec_6016), (600, 0xe0f2_34cc_c0c9_dbcd), (1500, 0x0bbe_790e_208d_43a3)];

// ---------------------------------------------------------------------------------------------
// The measured step

#[derive(Clone, Copy, Debug)]
struct Variant {
    name: &'static str,
    knock: bool,
    air: bool,
    pin_base: bool,
    /// Drop every ground contact found (with the base pinned: no contact at all).
    no_contact: bool,
    friction: Option<Real>,
    sand: bool,
    fixed_n: Option<u32>,
    /// Scale on every beam's damping.
    zeta: Real,
    /// Solve the beams in descending order (test-only; the core never does).
    reverse: bool,
    measure: bool,
}

const BASE: Variant = Variant {
    name: "base",
    knock: true,
    air: true,
    pin_base: false,
    no_contact: false,
    friction: None,
    sand: false,
    fixed_n: None,
    zeta: 1.0,
    reverse: false,
    measure: true,
};

#[derive(Clone, Copy, Debug, Default)]
struct Terms {
    knock: Real,
    ext: Real,
    grav: Real,
    beam: Real,
    push: Real,
    recov: Real,
    fric: Real,
    bpush: Real,
    brecov: Real,
    bfric: Real,
    damp: Real,
    clamp: Real,
    derive: Real,
}

const TERM_NAMES: [&str; 13] =
    ["knock", "ext", "grav", "beam", "push", "recov", "fric", "bpush", "brecov", "bfric", "damp", "clamp", "derive"];

impl Terms {
    fn arr(&self) -> [Real; 13] {
        [
            self.knock, self.ext, self.grav, self.beam, self.push, self.recov, self.fric, self.bpush, self.brecov,
            self.bfric, self.damp, self.clamp, self.derive,
        ]
    }
    fn from(a: [Real; 13]) -> Terms {
        Terms {
            knock: a[0],
            ext: a[1],
            grav: a[2],
            beam: a[3],
            push: a[4],
            recov: a[5],
            fric: a[6],
            bpush: a[7],
            brecov: a[8],
            bfric: a[9],
            damp: a[10],
            clamp: a[11],
            derive: a[12],
        }
    }
    fn sum(&self) -> Real {
        self.arr().iter().sum()
    }
    fn add(&mut self, o: &Terms) {
        let (a, b) = (self.arr(), o.arr());
        *self = Terms::from(std::array::from_fn(|i| a[i] + b[i]));
    }
    fn minus(&self, o: &Terms) -> Terms {
        let (a, b) = (self.arr(), o.arr());
        Terms::from(std::array::from_fn(|i| a[i] - b[i]))
    }
}

#[derive(Default)]
struct StepLog {
    terms: Terms,
    yields: u32,
    n: u32,
}

/// Kinetic (from `(pos − prev) / h`), gravitational and elastic energy of an island.
fn energy(isl: &Island, prev: &[Vec3], h: Real) -> Real {
    let mut e = 0.0;
    for i in 0..isl.pos.len() {
        let w = isl.inv_mass[i];
        if w == 0.0 {
            continue;
        }
        let m = 1.0 / w;
        let v = (isl.pos[i] - prev[i]) / h;
        e += 0.5 * m * v.length_squared() - m * gravity_at(isl.pos[i]).y * isl.pos[i].y;
    }
    e + elastic(isl)
}

/// The same with the island's velocities.
fn energy_v(isl: &Island) -> Real {
    let mut e = 0.0;
    for i in 0..isl.pos.len() {
        let w = isl.inv_mass[i];
        if w == 0.0 {
            continue;
        }
        let m = 1.0 / w;
        e += 0.5 * m * isl.vel[i].length_squared() - m * gravity_at(isl.pos[i]).y * isl.pos[i].y;
    }
    e + elastic(isl)
}

fn beam_elastic(isl: &Island, k: usize) -> Real {
    if isl.compliance[k] == 0.0 {
        return 0.0;
    }
    let c = (isl.pos[isl.beam_b[k] as usize] - isl.pos[isl.beam_a[k] as usize]).length() - isl.rest[k];
    0.5 * c * c / isl.compliance[k]
}

fn elastic(isl: &Island) -> Real {
    (0..isl.beam_a.len()).map(|k| beam_elastic(isl, k)).sum()
}

/// The part of [`energy`] that nodes `a` and `b` and their beams carry.
fn local(isl: &Island, prev: &[Vec3], h: Real, adj: &[Vec<usize>], a: usize, b: usize) -> Real {
    let mut e = 0.0;
    for i in [a, b] {
        let w = isl.inv_mass[i];
        if w == 0.0 {
            continue;
        }
        let m = 1.0 / w;
        let v = (isl.pos[i] - prev[i]) / h;
        e += 0.5 * m * v.length_squared() - m * gravity_at(isl.pos[i]).y * isl.pos[i].y;
    }
    for &k in &adj[a] {
        e += beam_elastic(isl, k);
    }
    for &k in &adj[b] {
        let other = if isl.beam_a[k] as usize == b { isl.beam_b[k] } else { isl.beam_a[k] } as usize;
        if other != a {
            e += beam_elastic(isl, k);
        }
    }
    e
}

/// `solve_island` for an island of loose nodes, pass by pass, with the energy read between passes.
/// Same kernels, same order, same arithmetic; `v` may change the order or drop passes (test-only).
#[allow(clippy::needless_range_loop)]
fn solve_measured(isl: &mut Island, n: u32, max_speed: Real, v: &Variant, knock: &[Vec3], log: &mut StepLog) -> Vec<beam_core::event::Event> {
    assert!(isl.body_world.is_empty() && isl.joint_world.is_empty() && isl.craft_radius.is_empty(), "loose islands only");
    assert!(isl.contact_impulse.is_empty(), "the estimate is off in these scenes");
    let h = STEP_SECONDS / n as Real;
    let nodes = isl.pos.len();
    let beams = isl.beam_a.len();
    let measure = v.measure;
    let mut prev = isl.pos.clone();
    let flags_before = isl.beam_flags.clone();
    let mut adj = vec![Vec::new(); nodes];
    for k in 0..beams {
        adj[isl.beam_a[k] as usize].push(k);
        adj[isl.beam_b[k] as usize].push(k);
    }
    let mut pushes = vec![(0.0 as Real, Vec3::ZERO); isl.contact_node.len()];
    isl.contact_jn.clear();
    isl.contact_jn.resize(isl.contact_node.len(), 0.0);
    isl.beam_contact_jn.clear();
    isl.beam_contact_jn.resize(isl.beam_contact.len(), 0.0);
    let order: Vec<usize> = if v.reverse { (0..beams).rev().collect() } else { (0..beams).collect() };
    let t = &mut log.terms;
    for _substep in 1..=n {
        // Predict.
        let e0 = if measure { energy_v(isl) } else { 0.0 };
        let mut work = 0.0;
        for i in 0..nodes {
            prev[i] = isl.pos[i];
            let w = isl.inv_mass[i];
            if w == 0.0 {
                continue;
            }
            let acc = gravity_at(isl.pos[i]) + isl.force[i] * w;
            isl.vel[i] = isl.vel[i] + acc * h;
            isl.pos[i] = isl.pos[i] + isl.vel[i] * h;
            if measure {
                let dx = isl.pos[i] - prev[i];
                t.knock += knock[i].dot(dx);
                t.ext += (isl.force[i] - knock[i]).dot(dx);
                work += isl.force[i].dot(dx);
            }
        }
        let e1 = if measure { energy(isl, &prev, h) } else { 0.0 };
        // Beams.
        {
            let m = Mass::nodes(&isl.inv_mass);
            let mut s = Pose { pos: &mut isl.pos, centre: &mut [], rot: &mut [] };
            for &k in &order {
                let yield_elong = if isl.rest0[k] == 0.0 { Real::INFINITY } else { isl.yield_strain[k] * isl.rest0[k] };
                let (dl, yielded) = solve_distance(
                    &mut s,
                    &m,
                    Endpoint::Node(isl.beam_a[k]),
                    Endpoint::Node(isl.beam_b[k]),
                    &mut isl.rest[k],
                    yield_elong,
                    isl.compliance[k],
                    h,
                );
                if yielded {
                    isl.beam_flags[k] |= BEAM_YIELDED;
                    log.yields += 1;
                }
                isl.last_lambda[k] = -dl / (h * h);
            }
        }
        let e2 = if measure { energy(isl, &prev, h) } else { 0.0 };
        // Node ground contacts: every push, then every friction.
        let prev_before = if measure { prev.clone() } else { Vec::new() };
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
        let (e3a, e3) = if measure { (energy(isl, &prev_before, h), energy(isl, &prev, h)) } else { (0.0, 0.0) };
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
        let e4 = if measure { energy(isl, &prev, h) } else { 0.0 };
        if measure {
            t.grav += e1 - e0 - work;
            t.beam += e2 - e1;
            t.push += e3a - e2;
            t.recov += e3 - e3a;
            t.fric += e4 - e3;
        }
        // Beam-midpoint contacts, push then friction per contact; energy from the two ends' share.
        for c in 0..isl.beam_contact.len() {
            let k = isl.beam_contact[c] as usize;
            let (a, b) = (isl.beam_a[k], isl.beam_b[k]);
            let (ua, ub) = (a as usize, b as usize);
            let (ra, rb) = (isl.radius[ua], isl.radius[ub]);
            let end = Endpoint::Point(a, b, 0.5);
            let normal = isl.beam_contact_normal[c];
            let mat = isl.beam_contact_material[c] as usize;
            let (pa, pb) = (prev[ua], prev[ub]);
            let before = if measure { local(isl, &prev, h, &adj, ua, ub) } else { 0.0 };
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
            if measure {
                let (na, nb) = (prev[ua], prev[ub]);
                prev[ua] = pa;
                prev[ub] = pb;
                let pushed_old = local(isl, &prev, h, &adj, ua, ub);
                prev[ua] = na;
                prev[ub] = nb;
                let pushed = local(isl, &prev, h, &adj, ua, ub);
                t.bpush += pushed_old - before;
                t.brecov += pushed - pushed_old;
            }
            let mid = if measure { local(isl, &prev, h, &adj, ua, ub) } else { 0.0 };
            {
                let m = Mass::nodes(&isl.inv_mass);
                let mut s = Pose { pos: &mut isl.pos, centre: &mut [], rot: &mut [] };
                let start = Pose { pos: &mut prev, centre: &mut [], rot: &mut [] };
                ground_friction_rec(&mut s, &start, &m, end, normal, dl_n, p0, isl.mat_friction[mat]);
            }
            if measure {
                t.bfric += local(isl, &prev, h, &adj, ua, ub) - mid;
            }
        }
        // Derive velocity, then damp.
        let e5 = if measure { energy(isl, &prev, h) } else { 0.0 };
        for i in 0..nodes {
            if isl.inv_mass[i] == 0.0 {
                continue;
            }
            isl.vel[i] = (isl.pos[i] - prev[i]) / h;
        }
        let e6 = if measure { energy_v(isl) } else { 0.0 };
        {
            let m = Mass::nodes(&isl.inv_mass);
            let mut vel = Vel { node: &mut isl.vel, lin: &mut [], ang: &mut [] };
            for k in 0..beams {
                damp_beam(
                    &isl.pos,
                    &[],
                    &[],
                    &mut vel,
                    &m,
                    Endpoint::Node(isl.beam_a[k]),
                    Endpoint::Node(isl.beam_b[k]),
                    isl.damping[k],
                    h,
                );
            }
        }
        let e7 = if measure { energy_v(isl) } else { 0.0 };
        // Clamp and the bad-number check.
        for i in 0..nodes {
            if isl.inv_mass[i] == 0.0 {
                continue;
            }
            let speed = isl.vel[i].length();
            if speed > max_speed {
                isl.vel[i] = isl.vel[i] * (max_speed / speed);
                isl.pos[i] = prev[i] + isl.vel[i] * h;
                panic!("a node hit the speed clamp; not modelled here");
            }
            assert!(isl.pos[i].is_finite() && isl.vel[i].is_finite(), "bad number");
        }
        if measure {
            t.derive += e6 - e5;
            t.damp += e7 - e6;
        }
    }
    check_failure(isl, &flags_before)
}

/// One step with the island solve replaced by [`solve_measured`].
fn measured_step(w: &mut World, v: &Variant, knock: &[Vec3], log: &mut StepLog) -> StepStats {
    let subs = match v.fixed_n {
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
        if let Some(mu) = v.friction {
            isl.mat_friction = [mu; beam_core::terrain::MAX_MATERIALS];
        }
        if v.sand {
            isl.mat_stiffness = [SAND.0; beam_core::terrain::MAX_MATERIALS];
            isl.mat_damping = [SAND.1; beam_core::terrain::MAX_MATERIALS];
            isl.mat_friction = [SAND.2; beam_core::terrain::MAX_MATERIALS];
        }
        if v.no_contact {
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
            Substeps::Rule(rule) => substep_count_with(isl, rule),
            Substeps::Fixed(n) => n,
        };
        log.n = log.n.max(n);
        let kn: Vec<Vec3> = isl.node_world.iter().map(|&i| knock[i as usize]).collect();
        let events = solve_measured(isl, n, shared.max_speed, v, &kn, log);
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
    assert!(w.terrain.as_ref().is_none_or(|t| t.grid.is_none()), "no deform grid in these scenes");
    finish_step(w, begun, outs)
}

// ---------------------------------------------------------------------------------------------
// The stack runs

struct Stack {
    w: World,
    mid: usize,
    ring: Vec<u32>,
    base: Vec<u32>,
}

fn stack(v: &Variant) -> Stack {
    let mut w = world_of(&records(STACK));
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
    if !v.air {
        w.air.rho0 = 0.0;
    }
    if v.pin_base {
        for &i in &base {
            w.set_inv_mass(i, 0.0);
        }
    }
    for d in w.damping.iter_mut() {
        *d *= v.zeta;
    }
    Stack { w, mid, ring, base }
}

fn knock_at(s: &Stack, step: usize) -> Vec<(u32, Vec3)> {
    if step < SETTLE || step >= SETTLE + KNOCK_STEPS {
        return Vec::new();
    }
    s.ring.iter().map(|&i| (i, Vec3::new(KNOCK_N / s.ring.len() as Real, 0.0, 0.0))).collect()
}

#[derive(Default)]
struct Run {
    /// Per 10 s window after the settle: mid-ring amplitude (absolute and against the base ring's
    /// mean), kinetic maximum, energy at the window's end, ledger terms summed over the window.
    a: Vec<Real>,
    a_rel: Vec<Real>,
    k: Vec<Real>,
    e: Vec<Real>,
    terms: Vec<Terms>,
    /// Total energy at the settle's end (the knock's start).
    e_knock: Real,
    /// Sum over the run after the settle of (ΔE of the world) − (sum of the terms).
    residual: Real,
    /// Largest per-step |residual| relative to the energy scale.
    worst_step: Real,
    n_min: u32,
    n_max: u32,
    n_changes: u32,
    yields: u64,
    events: usize,
    rest_drift: Real,
    hash_checked: usize,
}

/// `σ`, the least-squares slope of ln a against time over the windows from 60 s.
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

fn energy_scale(w: &World) -> Real {
    let mut s = 0.0;
    for i in 0..w.node_count() as usize {
        if w.inv_mass[i] == 0.0 {
            continue;
        }
        let m = 1.0 / w.inv_mass[i];
        s += 0.5 * m * w.vel[i].length_squared() + (m * gravity_at(w.pos[i]).y * w.pos[i].y).abs();
    }
    s
}

fn run_stack(v: Variant, seconds: usize, hash_check: bool) -> Run {
    let mut s = stack(&v);
    let mut twin = if hash_check { Some(stack(&v)) } else { None };
    let total = SETTLE + seconds * 60;
    let nodes = s.w.node_count() as usize;
    let mut r = Run { n_min: u32::MAX, ..Run::default() };
    let mut last_n = 0;
    let (mut lo, mut hi, mut lo_r, mut hi_r) = ([Real::INFINITY; 2], [Real::NEG_INFINITY; 2], [Real::INFINITY; 2], [Real::NEG_INFINITY; 2]);
    let mut kmax: Real = 0.0;
    let mut acc = Terms::default();
    for step in 0..total {
        let kn = if v.knock { knock_at(&s, step) } else { Vec::new() };
        let mut knock = vec![Vec3::ZERO; nodes];
        for &(i, f) in &kn {
            apply(&mut s.w, &[cmd(CMD_ADD_FORCE, i, 0, &[f.x, f.y, f.z])]);
            knock[i as usize] = f;
        }
        if let Some(t) = twin.as_mut() {
            for &(i, f) in &kn {
                apply(&mut t.w, &[cmd(CMD_ADD_FORCE, i, 0, &[f.x, f.y, f.z])]);
            }
        }
        let e_before = total_energy(&s.w);
        let mut log = StepLog::default();
        measured_step(&mut s.w, &v, &knock, &mut log);
        let e_after = total_energy(&s.w);
        if let Some(t) = twin.as_mut() {
            match v.fixed_n {
                Some(n) => {
                    beam_core::sim::step_with_substeps(&mut t.w, n);
                }
                None => {
                    step_with_rule(&mut t.w, SubstepRule::DEFAULT);
                }
            }
            assert_eq!(state_hash(&t.w), state_hash(&s.w), "the measured step left the core's bits at step {step}");
            r.hash_checked += 1;
        }
        if v.name == "base" && hash_check {
            for &(at, hash) in &WASM_HASHES {
                if step + 1 == at {
                    assert_eq!(state_hash(&s.w), hash, "native bits differ from WebAssembly after {at} steps");
                }
            }
        }
        r.events += s.w.events.len();
        r.yields += log.yields as u64;
        if last_n != 0 && log.n != last_n {
            r.n_changes += 1;
        }
        last_n = log.n;
        r.n_min = r.n_min.min(log.n);
        r.n_max = r.n_max.max(log.n);
        if step + 1 == SETTLE {
            r.e_knock = e_after;
        }
        if step < SETTLE {
            continue;
        }
        if v.measure {
            let res = (e_after - e_before) - log.terms.sum();
            r.residual += res;
            r.worst_step = r.worst_step.max(res.abs() / energy_scale(&s.w));
            acc.add(&log.terms);
        }
        let p = s.w.pos[s.mid];
        let mut base = Vec3::ZERO;
        for &i in &s.base {
            base = base + s.w.pos[i as usize];
        }
        let base = base / s.base.len() as Real;
        for (ax, (x, xr)) in [(p.x, p.x - base.x), (p.z, p.z - base.z)].into_iter().enumerate() {
            lo[ax] = lo[ax].min(x);
            hi[ax] = hi[ax].max(x);
            lo_r[ax] = lo_r[ax].min(xr);
            hi_r[ax] = hi_r[ax].max(xr);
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
            r.a_rel.push((0..2).map(|ax| 0.5 * (hi_r[ax] - lo_r[ax])).fold(0.0, Real::max));
            r.k.push(kmax);
            r.e.push(e_after);
            r.terms.push(acc);
            (lo, hi, lo_r, hi_r) = ([Real::INFINITY; 2], [Real::NEG_INFINITY; 2], [Real::INFINITY; 2], [Real::NEG_INFINITY; 2]);
            kmax = 0.0;
            acc = Terms::default();
        }
    }
    r.rest_drift = (0..s.w.beam_count() as usize).map(|k| (s.w.rest[k] - s.w.rest0[k]).abs()).sum();
    r
}

fn summary(v: &Variant, r: &Run) -> String {
    format!(
        "{}: class {} sigma {:+.4}/s (rel to base: {} {:+.4}/s), a first {:.2e} min {:.2e} last {:.2e} m, K last {:.2e} J, n {}..{} ({} changes), yields {}, events {}, sum|rest-rest0| {:.2e} m",
        v.name,
        class(&r.a),
        sigma(&r.a),
        class(&r.a_rel),
        sigma(&r.a_rel),
        r.a[0],
        r.a.iter().cloned().fold(Real::INFINITY, Real::min),
        r.a[r.a.len() - 1],
        r.k[r.k.len() - 1],
        r.n_min,
        r.n_max,
        r.n_changes,
        r.yields,
        r.events,
        r.rest_drift
    )
}

fn save(name: &str, text: &str) {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../artifacts/stability");
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(format!("{dir}/{name}"), text);
}

/// The ledger table of a run: per minute after the knock, the energy gained and each term summed
/// over the minute, less the standing exchange (the first 10 s window of the unknocked twin, where
/// the structure is still to 3e-4 m, scaled to a minute): the beams, the ground pushes and gravity
/// trade a large, constant amount every substep just to hold the structure up, and that part is
/// taken out. `proj` is every position projection (beams, pushes, recovery, friction).
fn ledger_table(v: &Variant, r: &Run, still: &Run) -> String {
    let mut out = String::new();
    let base = still.terms[0];
    let _ = writeln!(out, "# standing exchange per 10 s (unknocked twin, first window), J:");
    let _ = write!(out, "#");
    for (name, x) in TERM_NAMES.iter().zip(base.arr()) {
        let _ = write!(out, " {name} {x:+.4e}");
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "t_s	a_m	K_J	dE_J	sum_J	proj_J	{}", TERM_NAMES.join("	"));
    let windows = r.terms.len();
    let mut acc = Terms::default();
    let mut e0 = r.e_knock;
    for k in 0..windows {
        acc.add(&r.terms[k].minus(&base));
        if (k + 1) % 6 != 0 && k + 1 != windows {
            continue;
        }
        let ex = acc;
        let de = r.e[k] - e0;
        let proj = ex.beam + ex.push + ex.recov + ex.fric + ex.bpush + ex.brecov + ex.bfric;
        let _ = write!(out, "{}	{:.3e}	{:.3e}	{:+.4e}	{:+.4e}	{:+.4e}", (k + 1) * 10, r.a[k], r.k[k], de, ex.sum(), proj);
        for x in ex.arr() {
            let _ = write!(out, "	{x:+.4e}");
        }
        let _ = writeln!(out);
        acc = Terms::default();
        e0 = r.e[k];
    }
    let _ = writeln!(out, "# {}: per minute, terms less the standing exchange (J); sum_J differs from dE_J by the exchange taken out", v.name);
    let mut tot = Terms::default();
    for t in &r.terms {
        tot.add(t);
    }
    let structure = tot.grav + tot.beam + tot.push + tot.recov + tot.fric + tot.bpush + tot.brecov + tot.bfric;
    let _ = writeln!(
        out,
        "# totals from the knock, absolute: dE {:+.4e} J = knock {:+.4e} + air {:+.4e} + structure step (predict, beams, contacts) {:+.4e} + beam damping {:+.4e} + clamp {:+.4e} + derive {:+.4e}; of the structure step, contacts {:+.4e}",
        r.e[r.e.len() - 1] - r.e_knock,
        tot.knock,
        tot.ext,
        structure,
        tot.damp,
        tot.clamp,
        tot.derive,
        tot.push + tot.recov + tot.fric + tot.bpush + tot.brecov + tot.bfric
    );
    out
}

#[test]
#[ignore = "13.2 harness: its step copies the pre-13.3 single forward pass, so it no longer equals the core's symmetric sweep"]
fn measured_step_is_the_core_step_and_the_ledger_closes() {
    // 300 settle steps and 2 s after the knock, against the core's own step every step.
    let v = BASE;
    let r = run_stack(v, 2, true);
    assert_eq!(r.hash_checked, SETTLE + 120);
    println!("residual over 2 s {:.3e} J, worst step {:.3e} of the energy scale, n {}..{}", r.residual, r.worst_step, r.n_min, r.n_max);
    assert!(r.worst_step < 1e-9, "per-step ledger residual {:.3e} of the energy scale", r.worst_step);
}

#[test]
#[ignore = "13.2 harness: copies the pre-13.3 single forward pass (see measured_step_is_the_core_step)"]
fn native_bits_match_webassembly() {
    let r = run_stack(BASE, 20, true);
    assert_eq!(r.hash_checked, SETTLE + 1200);
}

/// The ledger on the growing scene: 600 s, the twin unknocked.
#[test]
#[ignore]
fn ledger_awake_stack() {
    let secs: usize = std::env::var("LEDGER_SECONDS").ok().and_then(|s| s.parse().ok()).unwrap_or(600);
    let t0 = std::time::Instant::now();
    let r = run_stack(BASE, secs, true);
    let still = run_stack(Variant { name: "base unknocked", knock: false, ..BASE }, secs, false);
    let de = r.e[r.e.len() - 1] - r.e_knock;
    let mut text = String::new();
    let _ = writeln!(text, "{}", summary(&BASE, &r));
    let _ = writeln!(text, "{}", summary(&Variant { name: "base unknocked", ..BASE }, &still));
    let _ = writeln!(
        text,
        "closure: dE from the knock {:.6e} J, sum of terms {:.6e} J, residual {:.3e} J ({:.2e} of dE), worst step {:.2e} of the energy scale; hash checked {} steps",
        de,
        de - r.residual,
        r.residual,
        (r.residual / de).abs(),
        r.worst_step,
        r.hash_checked
    );
    text += &ledger_table(&BASE, &r, &still);
    let _ = writeln!(text, "# {} ms", t0.elapsed().as_millis());
    println!("{text}");
    save(&format!("ledger-stack-{secs}s.tsv"), &text);
    assert!((r.residual / de).abs() < 0.01, "ledger does not close within 1%");
}

/// H1, H3, H4, H5, H6: the variants, each 600 s (`LEDGER_SECONDS` to shorten), class and numbers.
#[test]
#[ignore]
fn hypothesis_variants() {
    let secs: usize = std::env::var("LEDGER_SECONDS").ok().and_then(|s| s.parse().ok()).unwrap_or(600);
    let only = std::env::var("LEDGER_ONLY").ok();
    let quick = Variant { measure: false, ..BASE };
    let pinned = Variant { pin_base: true, no_contact: true, ..quick };
    let variants = [
        Variant { name: "base", ..quick },
        Variant { name: "no knock", knock: false, ..quick },
        Variant { name: "air off", air: false, ..quick },
        Variant { name: "H1 base pinned, no contact", ..pinned },
        Variant { name: "H1 friction 0", friction: Some(0.0), ..quick },
        Variant { name: "H1 sand", sand: true, ..quick },
        Variant { name: "H3 fixed n 24", fixed_n: Some(24), ..quick },
        Variant { name: "H3 fixed n 32", fixed_n: Some(32), ..quick },
        Variant { name: "H4 pinned, no contact, n 24, zeta 0", fixed_n: Some(24), zeta: 0.0, ..pinned },
        Variant { name: "H4 pinned, no contact, n 24", fixed_n: Some(24), ..pinned },
        Variant { name: "H4 pinned, reversed beams", reverse: true, ..pinned },
        Variant { name: "zeta 0", zeta: 0.0, ..quick },
        Variant { name: "zeta x2", zeta: 2.0, ..quick },
    ];
    let mut text = String::new();
    for v in variants {
        if only.as_deref().is_some_and(|o| !v.name.contains(o)) {
            continue;
        }
        let t0 = std::time::Instant::now();
        let r = run_stack(v, secs, false);
        let line = format!("{} [{} ms]", summary(&v, &r), t0.elapsed().as_millis());
        println!("{line}");
        let _ = writeln!(text, "{line}");
        let a: Vec<String> = r.a.iter().step_by(6).map(|x| format!("{x:.2e}")).collect();
        let _ = writeln!(text, "  a per minute: {}", a.join(" "));
    }
    save(&format!("ledger-variants-{secs}s.txt"), &text);
}

/// The same ledger with a variant, against its unknocked twin (`LEDGER_VARIANT`: friction0, pinned,
/// airoff, zeta0).
#[test]
#[ignore]
fn ledger_variant() {
    let secs: usize = std::env::var("LEDGER_SECONDS").ok().and_then(|s| s.parse().ok()).unwrap_or(120);
    let which = std::env::var("LEDGER_VARIANT").unwrap_or_else(|_| "friction0".into());
    let v = match which.as_str() {
        "friction0" => Variant { name: "friction 0", friction: Some(0.0), ..BASE },
        "pinned" => Variant { name: "pinned, no contact", pin_base: true, no_contact: true, ..BASE },
        "airoff" => Variant { name: "air off", air: false, ..BASE },
        "zeta0" => Variant { name: "zeta 0", zeta: 0.0, ..BASE },
        "sand" => Variant { name: "sand", sand: true, ..BASE },
        "base" => BASE,
        "n32" => Variant { name: "fixed n 32", fixed_n: Some(32), ..BASE },
        "pinned24" => Variant { name: "pinned, no contact, n 24, zeta 0", pin_base: true, no_contact: true, fixed_n: Some(24), zeta: 0.0, ..BASE },
        other => panic!("unknown variant {other}"),
    };
    let r = run_stack(v, secs, false);
    let still = run_stack(Variant { knock: false, ..v }, secs, false);
    let mut text = format!("{}\n{}\n", summary(&v, &r), stiffness(&stack(&v).w));
    text += &ledger_table(&v, &r, &still);
    println!("{text}");
    save(&format!("ledger-{which}-{secs}s.tsv"), &text);
}

/// The beams' axial frequencies `ω_b = sqrt((w_a + w_b) / compliance)`: largest, median, and the
/// largest mass ratio across a beam.
fn stiffness(w: &World) -> String {
    let mut om = Vec::new();
    let mut ratio: Real = 1.0;
    for k in 0..w.beam_count() as usize {
        let (wa, wb) = (w.inv_mass[w.beam_a[k] as usize], w.inv_mass[w.beam_b[k] as usize]);
        if w.compliance[k] > 0.0 {
            om.push(((wa + wb) / w.compliance[k]).sqrt());
        }
        if wa > 0.0 && wb > 0.0 {
            ratio = ratio.max(wa / wb).max(wb / wa);
        }
    }
    om.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let (max, med) = (om[om.len() - 1], om[om.len() / 2]);
    let h = STEP_SECONDS;
    format!(
        "beam omega max {:.0} rad/s, median {:.0} rad/s, largest mass ratio across a beam {:.1}; omega_max h at n 10, 13, 24, 32: {:.3} {:.3} {:.3} {:.3}",
        max, med, ratio, max * h / 10.0, max * h / 13.0, max * h / 24.0, max * h / 32.0
    )
}

// ---------------------------------------------------------------------------------------------
// The pinned wing's floor

struct WingFit {
    freq: Real,
    zeta_m: Real,
    terms: Terms,
}

/// Plucks the owner's pinned wing on its tip nodes (half-sine, 4 steps, `force` newtons in all along
/// +y), runs `secs`, and fits the first mode's frequency and damping ratio from the response (the
/// plucked tip minus the unplucked twin's), as `ringOf` in `test/stability-wing-support.ts`.
fn wing_ring(zeta: Real, fixed_n: Option<u32>, force: Real, secs: usize, measure: bool) -> WingFit {
    let make = || {
        let mut w = world_of(&records(WING));
        for d in w.damping.iter_mut() {
            *d *= zeta;
        }
        w
    };
    let (mut w, mut twin) = (make(), make());
    let n = w.node_count() as usize;
    let mut far: Real = -1.0;
    let mut tip = 0;
    for i in 0..n {
        let d = (w.pos[i].x * w.pos[i].x + w.pos[i].z * w.pos[i].z).sqrt();
        if w.inv_mass[i] != 0.0 && d > far {
            far = d;
            tip = i;
        }
    }
    let tips: Vec<u32> =
        (0..n as u32).filter(|&i| w.inv_mass[i as usize] != 0.0 && (w.pos[i as usize].x.powi(2) + w.pos[i as usize].z.powi(2)).sqrt() > far - 0.6).collect();
    let v = Variant { name: "wing", fixed_n, zeta, measure, ..BASE };
    let still = Variant { measure, ..v };
    let steps = secs * 60;
    let mut r = vec![0.0; steps];
    let (mut tw, mut tt) = (Terms::default(), Terms::default());
    const PULSE: usize = 4;
    for s in 0..steps {
        let mut knock = vec![Vec3::ZERO; n];
        if s < PULSE {
            let shape = (beam_core::maths::PI * (s as Real + 0.5) / PULSE as Real).sin();
            for &i in &tips {
                let f = Vec3::new(0.0, force * shape / tips.len() as Real, 0.0);
                apply(&mut w, &[cmd(CMD_ADD_FORCE, i, 0, &[f.x, f.y, f.z])]);
                knock[i as usize] = f;
            }
        }
        let mut log = StepLog::default();
        measured_step(&mut w, &v, &knock, &mut log);
        tw.add(&log.terms);
        assert!(w.events.is_empty(), "the pluck yielded a beam");
        let mut log = StepLog::default();
        measured_step(&mut twin, &still, &vec![Vec3::ZERO; n], &mut log);
        tt.add(&log.terms);
        r[s] = w.pos[tip].y - twin.pos[tip].y;
    }
    // Frequency from zero crossings in the first 20 s, decay from the extrema of |r|.
    let peak = r[PULSE..PULSE + 120].iter().fold(0.0 as Real, |m, x| m.max(x.abs()));
    let floor = (peak * 1e-4).max(1e-7);
    let mut cross = Vec::new();
    let mut last = 0.0;
    for (i, &x) in r.iter().enumerate().skip(PULSE) {
        if x.abs() < floor {
            continue;
        }
        let sg = x.signum();
        if last != 0.0 && sg != last {
            cross.push(i);
        }
        last = sg;
    }
    let useful: Vec<usize> = cross.iter().copied().filter(|&i| i <= PULSE + 1200).collect();
    let freq = (useful.len() - 1) as Real / 2.0 / ((useful[useful.len() - 1] - useful[0]) as Real * STEP_SECONDS);
    let mut ex = Vec::new();
    for i in PULSE..steps - 1 {
        let x = r[i].abs();
        let t = (i - PULSE) as Real * STEP_SECONDS;
        if x > r[i - 1].abs() && x >= r[i + 1].abs() && x > floor && t > 2.0 / freq && x > 1e-5 && x < 0.5 * peak {
            ex.push((t, x.ln()));
        }
    }
    let nn = ex.len() as Real;
    let (mx, my) = (ex.iter().map(|p| p.0).sum::<Real>() / nn, ex.iter().map(|p| p.1).sum::<Real>() / nn);
    let slope = ex.iter().map(|p| (p.0 - mx) * (p.1 - my)).sum::<Real>() / ex.iter().map(|p| (p.0 - mx).powi(2)).sum::<Real>();
    WingFit { freq, zeta_m: -slope / (2.0 * beam_core::maths::PI * freq), terms: tw.minus(&tt) }
}

/// Where the pinned wing's damping floor comes from: its first-mode damping ratio with beam damping
/// off and on, at the rule's substep count and at fixed counts, and the ledger of the undamped ring.
#[test]
#[ignore]
fn wing_floor() {
    let mut text = String::new();
    let w = world_of(&records(WING));
    let n_rule = {
        let mut w = world_of(&records(WING));
        step_with_rule(&mut w, SubstepRule::DEFAULT).max_substeps
    };
    let _ = writeln!(text, "owner pinned wing: {} nodes, {} beams, rule substeps {}", w.node_count(), w.beam_count(), n_rule);
    let _ = writeln!(text, "zeta\tn\tfreq_Hz\tzeta_m");
    for zeta in [0.0, 1.0] {
        for n in [None, Some(6), Some(12), Some(24), Some(48), Some(96)] {
            let f = wing_ring(zeta, n, 3e3, 30, false);
            let line = format!(
                "{}\t{}\t{:.4}\t{:.5}",
                if zeta == 0.0 { "0" } else { "0.05 (generator)" },
                n.map_or(format!("rule {n_rule}"), |n| n.to_string()),
                f.freq,
                f.zeta_m
            );
            println!("{line}");
            let _ = writeln!(text, "{line}");
        }
    }
    let f = wing_ring(0.0, None, 3e3, 10, true);
    let _ = writeln!(text, "ledger of the undamped ring, first 10 s, plucked minus unplucked (J):");
    for (name, x) in TERM_NAMES.iter().zip(f.terms.arr()) {
        let _ = writeln!(text, "  {name}\t{x:+.4e}");
    }
    println!("{text}");
    save("ledger-wing-floor.txt", &text);
}
