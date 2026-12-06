//! Round planets, phase 20.5 (plan 020; design brief D6, D7): the round sea and the air by altitude.
//!
//! - R8: the sealed raft of phase 7.7 (four pontoon tanks) floats on the round sea of a 250 m
//!   planet, at a place away from the pole, at its flat draft within 2% (the sea is at the ground
//!   radius, so the local g there is the flat 9.81), and parks afloat: 60 s parked with no wake
//!   and not one bit of movement.
//! - A sealed tank held under the sea of a 100 m planet, at three tilts and three depths: its
//!   buoyancy has no torque about the tank's centre of volume (so it gains no spin), points along
//!   the local up and is `ρ |g| V`. One tangent water plane and one gravity per compartment (D6).
//! - Air density at five altitudes, read through the aero pass, matches `ρ0 exp(−h / H)` with
//!   `h = |p − c| − R` to 1e-12.
//!
//! Numbers print with `--nocapture`.

use beam_core::aero::{apply_aero, AERO_STATION};
use beam_core::command::*;
use beam_core::event::EVENT_UNPARK;
use beam_core::hull::apply_buoyancy;
use beam_core::maths::{exp, TAU};
use beam_core::planet::down_gravity;
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::world::{BeamSpec, World};

const RHO: Real = 1025.0;
const G0: Real = 9.81;
const NONE: u32 = u32::MAX;

fn rec(kind: u32, a: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b: 0, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    assert!(r.iter().all(|&x| x != REJECTED), "refused: {r:?}");
}

/// A world with water of density `RHO`; with `Some(r)`, on a planet of radius `r` centred at
/// `(0, −r, 0)` whose sea is at radius `sea`.
fn world(planet: Option<(Real, Real)>) -> World {
    let mut w = World::new();
    if let Some((r, sea)) = planet {
        apply(&mut w, &[rec(CMD_SET_PLANET, 0, [0.0, -r, 0.0, r, G0, sea])]);
    }
    apply(&mut w, &[rec(CMD_SET_WATER, 0, [0.0, RHO, 0.0, 0.0, 0.0, 0.0])]);
    w
}

/// `p` turned about the axis of `r` by the angle `|r|` (Rodrigues).
fn turn_by(r: Vec3, p: Vec3) -> Vec3 {
    let a = r.length();
    if a == 0.0 {
        return p;
    }
    let k = r * (1.0 / a);
    p * a.cos() + k.cross(p) * a.sin() + k * (k.dot(p) * (1.0 - a.cos()))
}

// ---- The pontoon and the raft (as `tests/afloat.rs`) -----------------------------------------

/// Pontoon: a regular 8-gon prism, circumradius 1 m, 1.2 m high, sealed, 1000 kg, a beam between
/// every pair of its nodes and one water-drag body station.
const N: usize = 8;
const R_TANK: Real = 1.0;
const H: Real = 1.2;
const MASS: Real = 1000.0;

fn a_wp() -> Real {
    0.5 * N as Real * R_TANK * R_TANK * (TAU / N as Real).sin()
}

/// Still-water draft of a pontoon at the flat g: `m / (ρ A_wp)`.
fn draft() -> Real {
    MASS / (RHO * a_wp())
}

fn spec(rest: Real) -> BeamSpec {
    BeamSpec { rest, compliance: rest / 2e8, damping: 5000.0, yield_strain: 1.0, break_strain: 2.0 }
}

/// One sealed pontoon built at `(cx, y0, cz)` (bottom centre) and placed by the rigid map `at`,
/// as segment `seg` (`parent` its parent). Returns its nodes, bottom ring first.
fn tank(w: &mut World, at: &dyn Fn(Vec3) -> Vec3, cx: Real, y0: Real, cz: Real, parent: u32) -> Vec<u32> {
    let m = MASS / (2 * N) as Real;
    let pos = |ring: usize, j: usize| {
        let a = TAU * j as Real / N as Real;
        at(Vec3::new(cx + R_TANK * a.cos(), y0 + H * ring as Real, cz + R_TANK * a.sin()))
    };
    let bottom: Vec<u32> = (0..N).map(|j| w.add_node(pos(0, j), 1.0 / m, 0.1).index).collect();
    let top: Vec<u32> = (0..N).map(|j| w.add_node(pos(1, j), 1.0 / m, 0.1).index).collect();
    let comp = w.add_compartment(a_wp() * H).unwrap();
    for j in 0..N {
        let j2 = (j + 1) % N;
        w.add_hull_tri(bottom[j], top[j], top[j2], comp).unwrap();
        w.add_hull_tri(bottom[j], top[j2], bottom[j2], comp).unwrap();
    }
    for j in 1..N - 1 {
        w.add_hull_tri(bottom[0], bottom[j], bottom[j + 1], comp).unwrap();
        w.add_hull_tri(top[0], top[j + 1], top[j], comp).unwrap();
    }
    let all: Vec<u32> = bottom.iter().chain(top.iter()).copied().collect();
    for i in 0..all.len() {
        for j in i + 1..all.len() {
            let rest = (w.pos[all[j] as usize] - w.pos[all[i] as usize]).length();
            w.add_beam(all[i], all[j], spec(rest));
        }
    }
    let e = w.add_aero_element(AERO_STATION, [a_wp(), 0.8, 0.0, 2.0 * R_TANK * H, 0.0, 0.0]).unwrap();
    for &i in &all {
        assert!(w.add_aero_node(e, i, 1.0));
    }
    assert!(w.set_aero_frame(e, [bottom[0], top[0], NONE, NONE]));
    let s = w.add_segment(parent, 0, 0.01, 1e-5).unwrap();
    for &i in &all {
        assert!(w.assign_node_segment(i, s));
    }
    all
}

/// The raft of phase 7.7: four pontoons at `(±2.5, ±2.5)`, bottoms at `−draft()`, joined into a
/// tree by a beam between every pair of nodes across each seam, placed by `at`.
fn raft(w: &mut World, at: &dyn Fn(Vec3) -> Vec3) -> Vec<Vec<u32>> {
    let centres = [(-2.5, -2.5), (2.5, -2.5), (-2.5, 2.5), (2.5, 2.5)];
    let parents = [NONE, 0, 0, 1];
    let mut tanks: Vec<Vec<u32>> = Vec::new();
    for (k, &(cx, cz)) in centres.iter().enumerate() {
        let all = tank(w, at, cx, -draft(), cz, parents[k]);
        if parents[k] != NONE {
            for &i in &all {
                for &j in &tanks[parents[k] as usize] {
                    let rest = (w.pos[j as usize] - w.pos[i as usize]).length();
                    w.add_beam(i, j, spec(rest));
                }
            }
        }
        tanks.push(all);
    }
    tanks
}

fn mean(w: &World, nodes: &[u32]) -> Vec3 {
    let mut p = Vec3::ZERO;
    for &i in nodes {
        p = p + w.pos[i as usize];
    }
    p / nodes.len() as Real
}

// ---- R8: the raft on the round sea ------------------------------------------------------------

/// The raft afloat at its draft on the flat sea, then on the round sea of a 250 m planet at a place
/// 69° from the pole: the same draft within 2%, and it parks afloat and stays parked.
#[test]
fn r8_a_raft_on_the_round_sea_floats_at_its_flat_draft_and_parks() {
    // Flat reference: sleeping on, 1200 steps, the draft from the bottom rings.
    let mut flat = world(None);
    let tanks = raft(&mut flat, &|p| p);
    apply(&mut flat, &[rec(CMD_SET_SLEEPING, 1, [0.0; 6])]);
    for _ in 0..1200 {
        step(&mut flat);
    }
    let flat_draft: Real = tanks.iter().map(|t| -mean(&flat, &t[..N]).y).sum::<Real>() / 4.0;

    // The planet: sea at the ground radius, so |g| at the surface is G0 and the flat draft holds.
    let r = 250.0;
    let c = Vec3::new(0.0, -r, 0.0);
    let rot = Vec3::new(0.9, 0.0, -0.6) * (1.2 / (0.9 * 0.9 + 0.6 * 0.6 as Real).sqrt());
    let mut w = world(Some((r, r)));
    let at = |p: Vec3| c + turn_by(rot, p - c);
    let tanks = raft(&mut w, &at);
    let up = turn_by(rot, Vec3::new(0.0, 1.0, 0.0));
    assert!(up.y < 0.4, "the place is far from the pole: up {up:?}");
    apply(&mut w, &[rec(CMD_SET_SLEEPING, 2, [0.0; 6])]);
    let all: Vec<u32> = tanks.iter().flatten().copied().collect();
    let parked = |w: &World| all.iter().all(|&i| w.node_parked(i));
    let mut parked_at = None;
    for k in 0..3000u32 {
        step(&mut w);
        if parked(&w) {
            parked_at = Some(k);
            break;
        }
    }
    let parked_at = parked_at.expect("the raft parks afloat within 3000 steps");
    let depth = |w: &World, t: &[u32]| r - (mean(w, &t[..N]) - c).length();
    let drafts: Vec<Real> = tanks.iter().map(|t| depth(&w, t)).collect();
    let round_draft = drafts.iter().sum::<Real>() / 4.0;
    let off = (round_draft - flat_draft) / flat_draft;
    println!(
        "R8: flat draft {flat_draft:.6} m (analytic {:.6}), round {round_draft:.6} m ({:+.3}%), per tank {drafts:.5?}; parked at step {parked_at}",
        draft(),
        100.0 * off
    );
    assert!(off.abs() < 0.02, "round draft {round_draft} vs flat {flat_draft}");
    // It floats upright on the local up: the raft's own up (bottom to top of a tank) along it.
    let t0 = &tanks[0];
    let axis = (mean(&w, &t0[N..]) - mean(&w, &t0[..N])) * (1.0 / H);
    let local = (mean(&w, t0) - c) * (1.0 / (mean(&w, t0) - c).length());
    let raft_up = turn_by(rot, Vec3::new(0.0, 1.0, 0.0));
    println!("R8: tank 0 axis vs its local up {:.2e} rad, vs the raft's up {:.2e} rad", axis.cross(local).length(), axis.cross(raft_up).length());
    assert!(axis.cross(raft_up).length() < 0.01, "the raft stays level about its centre");

    // 60 s parked: no wake, not one bit of movement.
    let before = w.pos.clone();
    let mut unparks = 0;
    for _ in 0..3600 {
        step(&mut w);
        unparks += w.events.iter().filter(|e| e.kind == EVENT_UNPARK).count();
    }
    let moved = all.iter().filter(|&&i| w.pos[i as usize] != before[i as usize]).count();
    println!("R8: 60 s parked: {unparks} wakes, {moved} nodes moved");
    assert_eq!(unparks, 0, "the parked raft woke");
    assert_eq!(moved, 0, "a parked raft node moved");
}

// ---- A sealed tank under water gains no spin --------------------------------------------------

/// One pontoon held under the sea of a 100 m planet at a place off the pole, at three depths and
/// three tilts. Its buoyancy, from one water plane and one gravity for the compartment, has no
/// torque about its centre of volume, points along the local up there and is `ρ |g| V`.
#[test]
fn a_sealed_tank_held_under_the_round_sea_gains_no_spin() {
    let r = 100.0;
    let c = Vec3::new(0.0, -r, 0.0);
    let place = Vec3::new(0.3, 0.0, 0.8);
    let mut worst_torque: Real = 0.0;
    let mut worst_dir: Real = 0.0;
    let mut worst_size: Real = 0.0;
    for depth in [2.0, 6.0, 15.0] {
        for tilt in [Vec3::ZERO, Vec3::new(0.5, 0.0, 0.0), Vec3::new(0.4, 0.7, -0.9)] {
            let mut w = world(Some((r, r)));
            // Built about its centre of volume at the pole `depth` metres down, tilted, then placed.
            let at = |p: Vec3| {
                let centre = Vec3::new(0.0, -depth, 0.0);
                c + turn_by(place, centre + turn_by(tilt, p - centre) - c)
            };
            let nodes = tank(&mut w, &at, 0.0, -depth - H / 2.0, 0.0, NONE);
            w.buoyancy_lead = 0.0;
            apply_buoyancy(&mut w);
            let centre = mean(&w, &nodes);
            let (mut f, mut tau) = (Vec3::ZERO, Vec3::ZERO);
            for &i in &nodes {
                let fi = w.env_force[i as usize];
                f = f + fi;
                tau = tau + (w.pos[i as usize] - centre).cross(fi);
            }
            let up = (centre - c) * (1.0 / (centre - c).length());
            let expect = RHO * down_gravity(&w.planet, centre) * a_wp() * H;
            let t = tau.length() / (f.length() * R_TANK);
            let d = f.cross(up).length() / f.length();
            let s = (f.dot(up) - expect).abs() / expect;
            println!("tank at depth {depth:4} m, tilt {tilt:?}: |F| {:.3} N (ρgV {expect:.3}), torque/(F·r) {t:.1e}, off the up {d:.1e}", f.length());
            worst_torque = worst_torque.max(t);
            worst_dir = worst_dir.max(d);
            worst_size = worst_size.max(s);
        }
    }
    println!("tank: worst torque/(F·r) {worst_torque:.1e}, worst angle off the up {worst_dir:.1e}, worst size {worst_size:.1e}");
    assert!(worst_torque < 1e-9, "a held tank would spin: {worst_torque:e}");
    assert!(worst_dir < 1e-9, "buoyancy off the local up: {worst_dir:e}");
    assert!(worst_size < 1e-9, "buoyancy not ρ g V: {worst_size:e}");
}

/// A planet with a sea radius of zero has no sea: nothing floats, nothing is afloat, nothing floods.
#[test]
fn a_planet_with_no_sea_gives_no_buoyancy() {
    let r = 100.0;
    let mut w = world(Some((r, 0.0)));
    let nodes = tank(&mut w, &|p| p, 0.0, -5.0, 0.0, NONE);
    apply_buoyancy(&mut w);
    assert!(nodes.iter().all(|&i| w.env_force[i as usize] == Vec3::ZERO));
    assert!(w.sleep_afloat_nodes().is_empty());
}

// ---- Air density at five altitudes ------------------------------------------------------------

/// One body station (two nodes, still) moved rigidly along the local up to five altitudes on a
/// 250 m planet, in a wind: its aero force is linear in the density, so the force over the force
/// at the surface is `exp(−h / H)` with `h = |p − c| − R`.
#[test]
fn air_density_at_five_altitudes_matches_the_formula() {
    let r = 250.0;
    let c = Vec3::new(0.0, -r, 0.0);
    let (rho0, scale) = (1.225, 8500.0);
    let dir = Vec3::new(0.48, 0.6, 0.64);
    let up = dir * (1.0 / dir.length());
    let mut forces = Vec::new();
    let heights = [0.0, 37.5, 820.0, 8_500.0, 41_000.0];
    for &h in &heights {
        let mut w = World::new();
        apply(&mut w, &[rec(CMD_SET_PLANET, 0, [c.x, c.y, c.z, r, G0, 0.0]), rec(CMD_SET_AIR, 0, [rho0, scale, 12.0, -3.0, 5.0, 340.0])]);
        let base = c + up * (r + h);
        let a = w.add_node(base, 1.0, 0.1).index;
        let b = w.add_node(base + Vec3::new(1.0, 0.25, -0.5), 1.0, 0.1).index;
        let e = w.add_aero_element(AERO_STATION, [1.5, 0.8, 0.1, 2.0, 0.0, 0.0]).unwrap();
        assert!(w.add_aero_node(e, a, 1.0) && w.add_aero_node(e, b, 1.0));
        assert!(w.set_aero_frame(e, [a, b, NONE, NONE]));
        apply_aero(&mut w);
        let alt = ((base + Vec3::new(1.0, 0.25, -0.5) * 0.5) - c).length() - r;
        forces.push((w.aero_force[e as usize], alt));
    }
    let (f0, h0) = forces[0];
    let mut worst: Real = 0.0;
    for &(f, h) in &forces {
        let want = exp(-h / scale) / exp(-h0 / scale);
        let got = f.dot(f0) / f0.dot(f0);
        let side = (f - f0 * got).length() / f0.length();
        let off = (got - want).abs() / want;
        println!("air at {h:9.3} m: density ratio {got:.15} vs formula {want:.15} ({off:.1e}), off the line {side:.1e}");
        worst = worst.max(off).max(side);
    }
    assert!(worst < 1e-12, "density off the formula by {worst:e}");
}
