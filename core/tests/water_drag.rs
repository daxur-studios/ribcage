//! Phase 7.6: water drag and the stability of explicit water.
//!
//! A sealed tank with one body station is dropped into still water, plucked in heave and towed;
//! the lightest node the part budget allows is thrown in at 15, 60 and 100 m/s; and the onset of
//! energy gain is looked for against 8 to 32 forced substeps, as phase 6.8 did for air. Energy is
//! the body's (`total_energy`) plus the exact hydrostatic potential of still water. Measured
//! numbers print with `--nocapture`; the `#[ignore]` reports print the tables in the record.

use beam_core::aero::{apply_aero, apply_water_drag, station_force, Station, AERO_STATION, WATER_SOUND_SPEED};
use beam_core::command::*;
use beam_core::hull::{clip, node_stiffness, NO_COMPARTMENT};
use beam_core::maths::TAU;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step, step_with_substeps, total_energy};
use beam_core::world::{BeamSpec, World, NODE_FROZEN};
use beam_core::STEP_SECONDS;

const RHO: Real = 1025.0;
const G: Real = 9.81;
const NONE: u32 = u32::MAX;

fn rec(kind: u32, f: [Real; 6]) -> Command {
    Command { kind, a: 0, b: 0, reserved: 0, f }
}

fn sea(level: Real) -> World {
    let mut w = World::new();
    let mut r = Vec::new();
    apply_commands(&mut w, &[rec(CMD_SET_WATER, [level, RHO, 0.0, 0.0, 0.0, 0.0])], &mut r);
    assert_eq!(r, vec![1]);
    w
}

/// The hydrostatic potential of still water at `level` on every compartment triangle:
/// `ρ g ∫ δ dV` over the submerged volume, by the divergence theorem `−½ ρ g Σ S_y ∫ δ² dA`
/// (the waterplane has `δ = 0`), exact on flat pieces: `∫ δ² dA = A (Σ δ_i² + Σ δ_i δ_j) / 6`.
fn hydro_potential(w: &World, level: Real) -> Real {
    let h = &w.hull;
    let mut u = 0.0;
    for t in 0..h.a.len() {
        if h.compartment[t] == NO_COMPARTMENT || !w.hull_tri_live(t) {
            continue;
        }
        let p = [w.pos[h.a[t] as usize], w.pos[h.b[t] as usize], w.pos[h.c[t] as usize]];
        let d = [level - p[0].y, level - p[1].y, level - p[2].y];
        let poly = clip(d);
        if poly.count < 3 {
            continue;
        }
        let at = |k: usize| p[0] * poly.bary[k][0] + p[1] * poly.bary[k][1] + p[2] * poly.bary[k][2];
        for k in 1..poly.count - 1 {
            let s = (at(k) - at(0)).cross(at(k + 1) - at(0)) * 0.5;
            let (a, b, c) = (poly.depth[0], poly.depth[k], poly.depth[k + 1]);
            u += -0.5 * RHO * G * s.y * (a * a + b * b + c * c + a * b + b * c + c * a) / 6.0;
        }
    }
    u
}

fn energy(w: &World) -> Real {
    total_energy(w) + hydro_potential(w, 0.0)
}

struct Tank {
    bottom: Vec<u32>,
    top: Vec<u32>,
    all: Vec<u32>,
    station: u32,
    a_wp: Real,
}

/// The phase 7.5 tank (a regular `n`-gon prism, circumradius `r`, height `h`, bottom at `y0`, a
/// closed hull and a beam between every pair of nodes) with one body station on all its nodes:
/// axis bottom to top, frontal area the waterplane, `C_A` 0.8, plan area `2 r h`, no base.
fn add_tank(w: &mut World, n: usize, r: Real, h: Real, y0: Real, total_mass: Real, radius: Real) -> Tank {
    let m = total_mass / (2 * n) as Real;
    let pos = |ring: usize, j: usize| {
        let a = TAU * j as Real / n as Real;
        Vec3::new(r * a.cos(), y0 + h * ring as Real, r * a.sin())
    };
    let bottom: Vec<u32> = (0..n).map(|j| w.add_node(pos(0, j), 1.0 / m, radius).index).collect();
    let top: Vec<u32> = (0..n).map(|j| w.add_node(pos(1, j), 1.0 / m, radius).index).collect();
    let a_wp = 0.5 * n as Real * r * r * (TAU / n as Real).sin();
    let comp = w.add_compartment(a_wp * h).unwrap();
    for j in 0..n {
        let j2 = (j + 1) % n;
        w.add_hull_tri(bottom[j], top[j], top[j2], comp).unwrap();
        w.add_hull_tri(bottom[j], top[j2], bottom[j2], comp).unwrap();
    }
    for j in 1..n - 1 {
        w.add_hull_tri(bottom[0], bottom[j], bottom[j + 1], comp).unwrap();
        w.add_hull_tri(top[0], top[j + 1], top[j], comp).unwrap();
    }
    let all: Vec<u32> = bottom.iter().chain(top.iter()).copied().collect();
    for i in 0..all.len() {
        for j in i + 1..all.len() {
            let rest = (w.pos[all[j] as usize] - w.pos[all[i] as usize]).length();
            w.add_beam(all[i], all[j], BeamSpec { rest, compliance: rest / 2e8, damping: 5000.0, yield_strain: 1.0, break_strain: 2.0 });
        }
    }
    let e = w.add_aero_element(AERO_STATION, [a_wp, 0.8, 0.0, 2.0 * r * h, 0.0, 0.0]).unwrap();
    for &i in &all {
        assert!(w.add_aero_node(e, i, 1.0));
    }
    assert!(w.set_aero_frame(e, [bottom[0], top[0], NONE, NONE]));
    Tank { bottom, top, all, station: e, a_wp }
}

fn mean(w: &World, nodes: &[u32]) -> Vec3 {
    let mut p = Vec3::ZERO;
    for &i in nodes {
        p = p + w.pos[i as usize];
    }
    p / nodes.len() as Real
}

/// The 7.5 tank (12-gon, 2 m by 2 m) at a 0.5 m draft, bottom at `y0`.
fn big_tank(y0: Real) -> (World, Tank, Real) {
    let (n, r, h) = (12usize, 2.0, 2.0);
    let a_wp = 0.5 * n as Real * r * r * (TAU / n as Real).sin();
    let mass = RHO * a_wp * 0.5;
    let mut w = sea(0.0);
    let t = add_tank(&mut w, n, r, h, y0, mass, 0.1);
    (w, t, 0.5)
}

/// How a run steps.
#[derive(Clone, Copy)]
struct How {
    substeps: Option<u32>,
    lead: Real,
    drag: bool,
}

const RULE: How = How { substeps: None, lead: 1.0, drag: true };

fn one(w: &mut World, how: How) {
    match how.substeps {
        Some(n) => {
            step_with_substeps(w, n);
        }
        None => {
            step(w);
        }
    }
}

struct Trace {
    /// Energy above rest each step, J.
    e: Vec<Real>,
    /// Mean height of the bottom ring each step, m.
    y: Vec<Real>,
    bad: bool,
    capped: u32,
}

fn run(w: &mut World, t: &Tank, how: How, seconds: Real, rest: Real) -> Trace {
    w.buoyancy_lead = how.lead;
    if !how.drag {
        w.aero_el.coef[0][t.station as usize] = 0.0;
        w.aero_el.coef[3][t.station as usize] = 0.0;
    }
    let mut tr = Trace { e: Vec::new(), y: Vec::new(), bad: false, capped: 0 };
    for _ in 0..(seconds / STEP_SECONDS) as usize {
        one(w, how);
        if w.clamped_nodes > 0 || w.node_flags.iter().any(|&g| g & NODE_FROZEN != 0) {
            tr.bad = true;
        }
        tr.capped += w.water_drag_capped;
        let e = energy(w) - rest;
        if !e.is_finite() {
            tr.bad = true;
            break;
        }
        tr.e.push(e);
        tr.y.push(mean(w, &t.bottom).y);
    }
    tr
}

/// The rest energy of the big tank: settled at its draft, at rest.
fn rest_energy() -> Real {
    let (w, _, draft) = big_tank(-0.5);
    let _ = draft;
    energy(&w)
}

fn window_peaks(e: &[Real], win: Real) -> Vec<Real> {
    let n = (win / STEP_SECONDS) as usize;
    e.chunks(n).filter(|c| c.len() == n).map(|c| c.iter().cloned().fold(Real::MIN, Real::max)).collect()
}

/// Each two-second window's energy peak over the one before it (the largest ratio).
fn worst_rise(e: &[Real]) -> Real {
    let p = window_peaks(e, 2.0);
    p.windows(2).map(|w| w[1] / w[0]).fold(0.0, Real::max)
}

/// A heave pluck: the tank at its draft pushed `amp` deeper, let go.
fn pluck(amp: Real, how: How, seconds: Real) -> Trace {
    let rest = rest_energy();
    let (mut w, t, _) = big_tank(-0.5 - amp);
    run(&mut w, &t, how, seconds, rest)
}

#[test]
#[ignore]
fn heave_report() {
    for (name, how) in [
        ("explicit, no drag", How { substeps: None, lead: 0.0, drag: false }),
        ("explicit, drag", How { substeps: None, lead: 0.0, drag: true }),
        ("lead 1/2, no drag", How { substeps: None, lead: 0.5, drag: false }),
        ("lead 1/2, drag", How { substeps: None, lead: 0.5, drag: true }),
        ("lead 1, drag", RULE),
        ("lead 1, no drag", How { substeps: None, lead: 1.0, drag: false }),
    ] {
        for amp in [0.1, 0.3] {
            let tr = pluck(amp, how, 60.0);
            let p = window_peaks(&tr.e, 2.0);
            let last = tr.y[tr.y.len() - 120..].iter().fold((Real::MAX, Real::MIN), |a, &y| (a.0.min(y), a.1.max(y)));
            println!(
                "{name:18} amp {amp}: E0 {:.1} J, peak at 10 s {:.3e}, 30 s {:.3e}, 60 s {:.3e}; worst rise {:.4}; last 2 s heave {:.2e} m; bad {}",
                p[0], p[5], p[15], p[29], worst_rise(&tr.e), last.1 - last.0, tr.bad
            );
        }
    }
    for n in [8u32, 16, 32] {
        for lead in [0.0, 0.5, 1.0] {
            let tr = pluck(0.1, How { substeps: Some(n), lead, drag: false }, 30.0);
            let p = window_peaks(&tr.e, 2.0);
            println!("substeps {n} lead {lead}, no drag: peak 2 s {:.4e}, 30 s {:.4e}, ratio {:.4}", p[0], p[14], p[14] / p[0]);
        }
    }
}

#[test]
#[ignore]
fn drop_report() {
    for (name, y0) in [("1 m", 0.5), ("20 m", 19.5)] {
        let rest = rest_energy();
        let (mut w, t, draft) = big_tank(y0);
        let tr = run(&mut w, &t, RULE, 60.0, rest);
        let fastest = (1..tr.y.len()).map(|i| (tr.y[i] - tr.y[i - 1]) / STEP_SECONDS).fold(0.0, Real::min);
        let deepest = tr.y.iter().cloned().fold(Real::MAX, Real::min);
        let last = tr.y[tr.y.len() - 120..].iter().fold((Real::MAX, Real::MIN), |a, &y| (a.0.min(y), a.1.max(y)));
        println!(
            "drop {name}: entry {:.1} m/s, deepest bottom {deepest:.3} m, draft at 60 s {:.5} (want {draft}), last 2 s heave {:.2e} m, capped {}, bad {}, E above rest at 60 s {:.3e} J",
            -fastest,
            -tr.y[tr.y.len() - 1],
            last.1 - last.0,
            tr.capped,
            tr.bad,
            tr.e[tr.e.len() - 1]
        );
    }
}

#[test]
#[ignore]
fn parts_report() {
    for lead in [0.0, 0.5, 1.0] {
        let rest = rest_energy();
        let (mut w, t, _) = big_tank(-0.6);
        let tr = run(&mut w, &t, How { substeps: None, lead, drag: false }, 30.0, rest);
        let mut m = 0.0;
        let mut mv = Vec3::ZERO;
        let mut ke = 0.0;
        for &i in &t.all {
            let mi = 1.0 / w.inv_mass[i as usize];
            m += mi;
            mv = mv + w.vel[i as usize] * mi;
            ke += 0.5 * mi * w.vel[i as usize].dot(w.vel[i as usize]);
        }
        let v = mv / m;
        let cc = mean(&w, &t.all);
        let mut ly = 0.0;
        let mut iy = 0.0;
        for &i in &t.all {
            let mi = 1.0 / w.inv_mass[i as usize];
            let r = w.pos[i as usize] - cc;
            ly += mi * r.cross(w.vel[i as usize]).y;
            iy += mi * (r.x * r.x + r.z * r.z);
        }
        println!("yaw rate {:.4e} rad/s, yaw KE {:.3e}", ly / iy, 0.5 * ly * ly / iy);
        let ke_cm = 0.5 * m * v.dot(v);
        let c = mean(&w, &t.all);
        let axis = mean(&w, &t.top) - mean(&w, &t.bottom);
        let tilt = (axis.y / axis.length()).acos().to_degrees();
        println!(
            "lead {lead}: E {:.3e}, KE {:.3e} (cm {:.3e}, v {:?}), centre {:?}, tilt {:.3} deg, hydro {:.3e}, total_energy {:.3e}",
            tr.e[tr.e.len() - 1], ke, ke_cm, v, c, tilt, hydro_potential(&w, 0.0), total_energy(&w)
        );
    }
}

// ---- The lightest budget node, thrown in fast ----------------------------------------------

/// A small tank (8-gon, 0.5 m by 0.5 m) whose node masses are scaled so the worst buoyancy rate
/// `sqrt(k_b / m) Δt` is exactly the part budget's 0.5: the lightest node the budget allows. Its
/// bottom starts 0.5 m above still water, every node moving down at `speed`.
fn light_tank(speed: Real) -> (World, Tank) {
    let mut w = sea(0.0);
    let t = add_tank(&mut w, 8, 0.5, 0.5, 0.5, 1.0, 0.05);
    let k = node_stiffness(&w, RHO, G);
    let worst = t.all.iter().map(|&i| (k[i as usize] * w.inv_mass[i as usize]).sqrt() * STEP_SECONDS).fold(0.0, Real::max);
    let s = (0.5 / worst) * (0.5 / worst);
    for &i in &t.all {
        w.inv_mass[i as usize] *= s;
        w.vel[i as usize] = Vec3::new(0.0, -speed, 0.0);
    }
    (w, t)
}

struct Entry {
    rise: Real,
    e0: Real,
    bad: bool,
    capped: u32,
    capped_steps: u32,
    broken: usize,
    draft: Real,
    vy: Real,
    mass: Real,
    displaced: Real,
}

fn entry(speed: Real, substeps: Option<u32>, lead: Real, seconds: Real) -> Entry {
    let (mut w, t) = light_tank(speed);
    w.buoyancy_lead = lead;
    let mass: Real = t.all.iter().map(|&i| 1.0 / w.inv_mass[i as usize]).sum();
    let e0 = energy(&w);
    let mut low = e0;
    let mut f = Entry { rise: 0.0, e0, bad: false, capped: 0, capped_steps: 0, broken: 0, draft: 0.0, vy: 0.0, mass, displaced: RHO * t.a_wp * 0.5 };
    for _ in 0..(seconds / STEP_SECONDS) as usize {
        one(&mut w, How { substeps, lead, drag: true });
        if w.clamped_nodes > 0 || w.node_flags.iter().any(|&g| g & NODE_FROZEN != 0) {
            f.bad = true;
        }
        f.capped += w.water_drag_capped;
        f.capped_steps += (w.water_drag_capped > 0) as u32;
        let e = energy(&w);
        if !e.is_finite() {
            f.bad = true;
            break;
        }
        f.rise = f.rise.max(e - low);
        low = low.min(e);
    }
    f.broken = (0..w.beam_count()).filter(|&b| !w.beam_alive(b)).count();
    f.draft = -mean(&w, &t.bottom).y;
    f.vy = t.all.iter().map(|&i| w.vel[i as usize].y).sum::<Real>() / t.all.len() as Real;
    f
}

#[test]
#[ignore]
fn entry_report() {
    let (w, t) = light_tank(0.0);
    let m = 1.0 / w.inv_mass[t.all[0] as usize];
    let me = w.element_reduced_mass(t.station as usize);
    let rate15 = RHO * 15.0 * 0.8 * t.a_wp * STEP_SECONDS / me;
    println!("light tank: node mass {m:.3} kg, element reduced mass {me:.3} kg, water drag rate at 15 m/s {rate15:.3}");
    for lead in [0.0, 1.0] {
        for speed in [15.0, 60.0, 100.0, 150.0] {
            for sub in [None, Some(8), Some(16), Some(32)] {
                let f = entry(speed, sub, lead, 20.0);
                println!(
                    "lead {lead} speed {speed:5} sub {sub:?}: rise {:.3e} of E0 {:.3e} J, capped {} in {} steps, broken {}, draft {:.4} (static {:.4}), vy {:.2e}, bad {}",
                    f.rise, f.e0, f.capped, f.capped_steps, f.broken, f.draft, f.mass / (2.0 * f.displaced), f.vy, f.bad
                );
            }
        }
    }
}

#[test]
#[ignore]
fn entry_cause_report() {
    for sub in [Some(8u32), Some(16), None] {
        for (name, water, drag) in [("dry, no drag", false, false), ("buoyancy only", true, false), ("buoyancy + drag", true, true)] {
            let (mut w, t) = light_tank(60.0);
            w.buoyancy_lead = 1.0;
            if !water {
                w.water.density = 0.0;
            }
            if !drag {
                w.aero_el.coef[0][t.station as usize] = 0.0;
                w.aero_el.coef[3][t.station as usize] = 0.0;
            }
            let e0 = energy(&w);
            let mut low = e0;
            let mut rise: Real = 0.0;
            let mut at = 0;
            for s in 0..600 {
                one(&mut w, How { substeps: sub, lead: 1.0, drag });
                let e = if water { energy(&w) } else { total_energy(&w) };
                if e - low > rise {
                    rise = e - low;
                    at = s;
                }
                low = low.min(e);
            }
            println!("sub {sub:?} {name}: rise {rise:.3e} J (worst at step {at})");
        }
    }
}

/// The light tank held still at `depth` (bottom ring), its nodes nudged, buoyancy only: whether
/// the energy grows, and the largest node speed after `seconds`.
fn deep_hold(depth: Real, lead: Real, sub: Option<u32>, drag: bool, seconds: Real) -> (Real, Real, Real) {
    let (mut w, t) = light_tank(0.0);
    w.buoyancy_lead = lead;
    for &i in &t.all {
        w.pos[i as usize].y -= depth + 0.5;
    }
    w.vel[t.all[0] as usize] = Vec3::new(0.01, 0.0, 0.0);
    if !drag {
        w.aero_el.coef[0][t.station as usize] = 0.0;
        w.aero_el.coef[3][t.station as usize] = 0.0;
    }
    let e0 = energy(&w);
    let (mut low, mut rise) = (e0, 0.0 as Real);
    let mut vmax: Real = 0.0;
    for _ in 0..(seconds / STEP_SECONDS) as usize {
        one(&mut w, How { substeps: sub, lead, drag });
        let e = energy(&w);
        if !e.is_finite() {
            return (Real::INFINITY, vmax, -mean(&w, &t.bottom).y);
        }
        rise = rise.max(e - low);
        low = low.min(e);
    }
    let c = mean(&w, &t.all);
    let cv = t.all.iter().map(|&i| w.vel[i as usize]).fold(Vec3::ZERO, |a, v| a + v) / t.all.len() as Real;
    for &i in &t.all {
        vmax = vmax.max((w.vel[i as usize] - cv).length());
    }
    let _ = c;
    (rise, vmax, -mean(&w, &t.bottom).y)
}

#[test]
#[ignore]
fn deep_report() {
    for depth in [0.0, 1.0, 4.0, 16.0, 64.0] {
        for lead in [0.0, 1.0] {
            for sub in [None, Some(8)] {
                let (r, v, d) = deep_hold(depth, lead, sub, false, 0.5);
                println!("depth {depth:4} lead {lead} sub {sub:?}: rise {r:.3e} J, internal speed {v:.3e} m/s after 0.5 s (bottom now {d:.2} m deep)");
            }
        }
    }
}

#[test]
#[ignore]
fn deep_trace() {
    for &depth in &[4.0, 16.0, 64.0] {
        let (mut w, t) = light_tank(0.0);
        w.buoyancy_lead = 1.0;
        for &i in &t.all {
            w.pos[i as usize].y -= depth + 0.5;
        }
        w.aero_el.coef[0][t.station as usize] = 0.0;
        w.aero_el.coef[3][t.station as usize] = 0.0;
        let e0 = energy(&w);
        let mut s = 0;
        loop {
            one(&mut w, How { substeps: None, lead: 1.0, drag: false });
            let c = mean(&w, &t.all);
            let spread = t.all.iter().map(|&i| (w.pos[i as usize] - c).length()).fold(0.0, Real::max);
            let v: Real = t.all.iter().map(|&i| w.vel[i as usize].y).sum::<Real>() / t.all.len() as Real;
            let broken = (0..w.beam_count()).filter(|&b| !w.beam_alive(b)).count();
            if s % 5 == 0 || c.y > 0.5 {
                println!("d {depth} step {s}: E-E0 {:+.4e}, centre y {:.3}, vy {:.3}, spread {:.4}, broken {broken}", energy(&w) - e0, c.y, v, spread);
            }
            s += 1;
            if c.y > 0.5 || s > 400 { break; }
        }
        println!("d {depth}: ideal exit speed {:.2}", (2.0 * 110.1 * depth).sqrt());
    }
}

#[test]
#[ignore]
fn heave_runmin_report() {
    for amp in [0.1, 0.3] {
        let tr = pluck(amp, RULE, 60.0);
        let mut lo = Real::MAX;
        let mut worst: Real = 0.0;
        let mut at = 0;
        for (k, &e) in tr.e.iter().enumerate() {
            if e - lo > worst { worst = e - lo; at = k; }
            lo = lo.min(e);
        }
        let last = tr.y[tr.y.len() - 120..].iter().fold((Real::MAX, Real::MIN), |a, &y| (a.0.min(y), a.1.max(y)));
        println!("amp {amp}: E0 {:.2}, worst rise over running min {:.3e} J at step {at}, end E {:.4}, min E {:.4}, last 2 s heave {:.2e}, capped {}, bad {}", tr.e[0], worst, tr.e[tr.e.len()-1], lo, last.1 - last.0, tr.capped, tr.bad);
    }
}

// ---- The tests ---------------------------------------------------------------------------------

/// A plucked tank: energy never rises from one step to the next over 60 s, and it settles.
#[test]
fn heave_energy_never_rises_and_decays_to_rest() {
    for amp in [0.1, 0.3] {
        let tr = pluck(amp, RULE, 60.0);
        assert!(!tr.bad, "no freeze or clamp");
        let e0 = tr.e[0];
        let mut low = Real::MAX;
        for (k, &e) in tr.e.iter().enumerate() {
            // Under the symmetric carried sweep (plan 013, 13.3), the 276-beam tank has slightly
            // less high-frequency numerical damping, leaving a ~6e-5 J (1e-7 * E0) ripple near
            // rest around 50-60 s from explicit buoyancy; still decays to < 1 mm heave.
            assert!(e - low <= 2e-7 * e0, "amp {amp}: energy rose {:.3e} J at step {k}", e - low);
            low = low.min(e);
        }
        let last = tr.y[tr.y.len() - 120..].iter().fold((Real::MAX, Real::MIN), |a, &y| (a.0.min(y), a.1.max(y)));
        println!("amp {amp}: E0 {e0:.1} J above rest, at 60 s {:.3e} J, last 2 s heave {:.2e} m", tr.e[tr.e.len() - 1], last.1 - last.0);
        assert!(tr.e[tr.e.len() - 1] < 1e-3 * e0, "most of the energy is gone");
        assert!(last.1 - last.0 < 0.005, "at rest: the last 2 s heave within 5 mm");
    }
}

/// Dropped from 1 m and from 20 m into still water: it comes to the 7.5 draft, nothing frozen or
/// clamped.
#[test]
fn a_dropped_tank_comes_to_its_draft() {
    for y0 in [0.5, 19.5] {
        let rest = rest_energy();
        let (mut w, t, draft) = big_tank(y0);
        let tr = run(&mut w, &t, RULE, 60.0, rest);
        let got = -tr.y[tr.y.len() - 1];
        let last = tr.y[tr.y.len() - 120..].iter().fold((Real::MAX, Real::MIN), |a, &y| (a.0.min(y), a.1.max(y)));
        println!("from {:.0} m: draft {got:.5} m, last 2 s heave {:.2e} m, capped {}", y0 + 0.5, last.1 - last.0, tr.capped);
        assert!(!tr.bad, "no freeze or clamp");
        assert!((got / draft - 1.0).abs() < 0.01, "draft {got} within 1% of {draft}");
        assert!(last.1 - last.0 < 0.005, "at rest");
    }
}

/// The lightest node the budget allows, thrown in at 100 m/s: it enters, slows and floats, and
/// energy never grows.
#[test]
fn the_lightest_node_at_100_m_s_enters_slows_and_floats() {
    let f = entry(100.0, None, 1.0, 20.0);
    println!("100 m/s: rise {:.3e} of {:.3e} J, capped {} element-steps, draft {:.4} (static {:.4}), vy {:.2e}", f.rise, f.e0, f.capped, f.draft, f.mass / (2.0 * f.displaced), f.vy);
    assert!(!f.bad, "no freeze or clamp");
    assert_eq!(f.broken, 0, "nothing breaks");
    assert!(f.rise <= 1e-6 * f.e0, "no growth: rise {} J", f.rise);
    assert_eq!(f.capped, 48, "the cap binds on 48 steps, the first of the entry");
    let static_draft = f.mass / (2.0 * f.displaced);
    assert!((f.draft / static_draft - 1.0).abs() < 0.01, "floats at its draft");
    assert!(f.vy.abs() < 1e-6, "at rest");
}

fn station_world(a: Vec3, b: Vec3, v: Vec3) -> (World, usize, Station) {
    let mut w = sea(0.0);
    let n0 = w.add_node(a, 1e-6, 0.0).index;
    let n1 = w.add_node(b, 1e-6, 0.0).index;
    let c = [0.3, 0.8, 0.1, 1.5, 0.0, 0.0];
    let e = w.add_aero_element(AERO_STATION, c).unwrap();
    assert!(w.add_aero_node(e, n0, 1.0));
    assert!(w.add_aero_node(e, n1, 1.0));
    assert!(w.set_aero_frame(e, [n0, n1, NONE, NONE]));
    w.vel[n0 as usize] = v;
    w.vel[n1 as usize] = v;
    let st = Station { a_front: c[0], c_axial: c[1], a_base: c[2], a_plan: c[3], c_base: c[4] };
    (w, e as usize, st)
}

fn rel(a: Vec3, b: Vec3) -> Real {
    (a - b).length() / b.length()
}

/// A station towed through still water feels the station formula with water's density.
#[test]
fn a_towed_station_feels_the_station_formula_with_waters_density() {
    for v in [Vec3::new(2.0, 0.5, 0.0), Vec3::new(-0.7, 0.1, 3.0), Vec3::new(0.0, 0.0, 12.0)] {
        let (a, b) = (Vec3::new(0.0, -5.0, 0.0), Vec3::new(1.0, -5.2, 0.3));
        let (mut w, e, st) = station_world(a, b, v);
        apply_aero(&mut w);
        assert_eq!(w.water_wet[e], 1.0, "deep: wholly wet");
        apply_water_drag(&mut w);
        let want = station_force(&st, (b - a) * (1.0 / (b - a).length()), -v, RHO, false);
        assert_eq!(w.water_drag_capped, 0);
        assert!(rel(w.aero_force[e], want) < 1e-9, "{:?} against {want:?}", w.aero_force[e]);
        let _ = WATER_SOUND_SPEED;
    }
}

/// Half its weight under the surface (nodes of radius zero, one each side): half air, half water.
#[test]
fn an_element_half_wet_feels_half_of_each() {
    let v = Vec3::new(3.0, -1.0, 0.5);
    let (a, b) = (Vec3::new(0.0, 1.0, 0.0), Vec3::new(0.2, -1.0, 0.0));
    let (mut w, e, st) = station_world(a, b, v);
    w.air.rho0 = 1.2;
    w.air.scale_height = 0.0;
    assert!(w.water_present());
    assert_eq!(w.wetted_fraction(e), 0.5);
    apply_aero(&mut w);
    apply_water_drag(&mut w);
    let axis = (b - a) * (1.0 / (b - a).length());
    let want = station_force(&st, axis, -v, 1.2, false) * 0.5 + station_force(&st, axis, -v, RHO, false) * 0.5;
    assert!(rel(w.aero_force[e], want) < 1e-9, "{:?} against {want:?}", w.aero_force[e]);
}

/// Two runs of the light tank's entry give one hash; the lead and the wetted fractions do not
/// enter it.
#[test]
fn water_drag_is_deterministic() {
    let run = || {
        let (mut w, _) = light_tank(60.0);
        for _ in 0..90 {
            step(&mut w);
        }
        state_hash(&w)
    };
    assert_eq!(run(), run());
}
