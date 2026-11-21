//! Phase 7.8: compartments flood. Two sealed octagonal tanks tied into one hull; a beam along a
//! hull triangle's edge breaks (`CMD_BREAK_BEAM`) and the compartment opens, takes water at the
//! orifice rate, and stops giving lift as it fills. Numbers print with `--nocapture`.

use beam_core::aero::AERO_STATION;
use beam_core::command::*;
use beam_core::event::EVENT_COMPARTMENT_BREACHED;
use beam_core::hull::apply_buoyancy;
use beam_core::maths::TAU;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::{BeamSpec, World};
use beam_core::STEP_SECONDS;
use std::collections::BTreeMap;

const RHO: Real = 1025.0;
const G: Real = 9.81;
const N: usize = 8;
const R: Real = 2.0;
const H: Real = 1.0;
const MASS: Real = 2000.0;

fn rec(kind: u32, f: [Real; 6]) -> Command {
    Command { kind, a: 0, b: 0, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    assert!(r.iter().all(|&x| x != REJECTED), "refused: {r:?}");
}

fn sea(level: Real) -> World {
    let mut w = World::new();
    apply(&mut w, &[rec(CMD_SET_WATER, [level, RHO, 0.0, 0.0, 0.0, 0.0])]);
    w
}

fn a_wp() -> Real {
    0.5 * N as Real * R * R * (TAU / N as Real).sin()
}

struct Tank {
    all: Vec<u32>,
    bottom: Vec<u32>,
    top: Vec<u32>,
    comp: u32,
    /// The beam along `bottom[0]` to `top[0]`, an edge of two wall triangles: breaking it opens
    /// the compartment low on the wall.
    wall_beam: u32,
    /// The beam along `top[0]` to `top[1]`, an edge of a cap triangle and a wall triangle: breaking
    /// it opens the compartment at the top.
    top_beam: u32,
    /// The beam along `bottom[0]` to `bottom[1]`, an edge of the floor and a wall triangle: breaking
    /// it opens the compartment at the keel, under any waterline the hull floats at.
    floor_beam: u32,
}

/// A sealed octagonal prism: nodes (`inv_mass` per node, pinned when zero), a beam between every
/// pair of its nodes, and a closed hull whose triangles declare their edge beams. `edges`
/// false sends the same hull without them.
fn add_tank(w: &mut World, at: (Real, Real), y0: Real, inv_mass: Real, edges: bool) -> Tank {
    let pos = |ring: usize, j: usize| {
        let a = TAU * j as Real / N as Real;
        Vec3::new(at.0 + R * a.cos(), y0 + H * ring as Real, at.1 + R * a.sin())
    };
    let bottom: Vec<u32> = (0..N).map(|j| w.add_node(pos(0, j), inv_mass, 0.1).index).collect();
    let top: Vec<u32> = (0..N).map(|j| w.add_node(pos(1, j), inv_mass, 0.1).index).collect();
    let all: Vec<u32> = bottom.iter().chain(top.iter()).copied().collect();
    let mut beam = BTreeMap::new();
    for i in 0..all.len() {
        for j in i + 1..all.len() {
            let rest = (w.pos[all[j] as usize] - w.pos[all[i] as usize]).length();
            let k = w.add_beam(all[i], all[j], BeamSpec { rest, compliance: rest / 2e8, damping: 5000.0, yield_strain: 1.0, break_strain: 2.0 });
            beam.insert((all[i].min(all[j]), all[i].max(all[j])), k.index);
        }
    }
    let comp = w.add_compartment(a_wp() * H).unwrap();
    let tri = |w: &mut World, a: u32, b: u32, c: u32| {
        let e = |x: u32, y: u32| if edges { beam[&(x.min(y), x.max(y))] } else { beam_core::hull::NO_BEAM };
        w.add_hull_tri_edges(a, b, c, comp, [e(a, b), e(b, c), e(c, a)]).unwrap();
    };
    for j in 0..N {
        let j2 = (j + 1) % N;
        tri(w, bottom[j], top[j], top[j2]);
        tri(w, bottom[j], top[j2], bottom[j2]);
    }
    for j in 1..N - 1 {
        tri(w, bottom[0], bottom[j], bottom[j + 1]);
        tri(w, top[0], top[j + 1], top[j]);
    }
    let wall_beam = beam[&(bottom[0].min(top[0]), bottom[0].max(top[0]))];
    let top_beam = beam[&(top[0].min(top[1]), top[0].max(top[1]))];
    let floor_beam = beam[&(bottom[0].min(bottom[1]), bottom[0].max(bottom[1]))];
    Tank { all, bottom, top, comp, wall_beam, top_beam, floor_beam }
}

/// One water-drag body station on a tank, so a floating hull's motion is damped as the raft's is.
fn add_station(w: &mut World, t: &Tank) {
    let e = w.add_aero_element(AERO_STATION, [a_wp(), 0.8, 0.0, 2.0 * R * H, 0.0, 0.0]).unwrap();
    for &i in &t.all {
        assert!(w.add_aero_node(e, i, 1.0));
    }
    assert!(w.set_aero_frame(e, [t.bottom[0], t.top[0], u32::MAX, u32::MAX]));
}

fn mean(w: &World, nodes: &[u32]) -> Vec3 {
    let mut p = Vec3::ZERO;
    for &i in nodes {
        p = p + w.pos[i as usize];
    }
    p / nodes.len() as Real
}

fn tie(w: &mut World, a: &Tank, b: &Tank) {
    for &i in &a.all {
        for &j in &b.all {
            let rest = (w.pos[j as usize] - w.pos[i as usize]).length();
            w.add_beam(i, j, BeamSpec { rest, compliance: rest / 2e8, damping: 5000.0, yield_strain: 1.0, break_strain: 2.0 });
        }
    }
}

/// Two free tanks side by side along x, tied into one hull, with drag. Compartment 0 is the west one.
fn hull_pair(level: Real) -> (World, Tank, Tank) {
    let mut w = sea(level);
    let inv = 1.0 / (MASS / (2 * N) as Real);
    let a = add_tank(&mut w, (-2.2, 0.0), -0.3, inv, true);
    let b = add_tank(&mut w, (2.2, 0.0), -0.3, inv, true);
    tie(&mut w, &a, &b);
    add_station(&mut w, &a);
    add_station(&mut w, &b);
    (w, a, b)
}

fn break_beam(w: &mut World, beam: u32) {
    apply(w, &[Command { kind: CMD_BREAK_BEAM, a: beam, b: 0, reserved: 0, f: [0.0; 6] }]);
}

/// Rest the pair: run until the hull is still afloat.
fn settle(w: &mut World, steps: u32) {
    for _ in 0..steps {
        step(w);
    }
}

// ---- The orifice time ---------------------------------------------------------------------

#[test]
fn a_breach_below_the_waterline_floods_in_the_orifice_time() {
    // Pinned, fully under at a fixed depth: the opening's depth does not change.
    let mut w = sea(0.0);
    let a = add_tank(&mut w, (-2.2, 0.0), -2.0, 0.0, true);
    let b = add_tank(&mut w, (2.2, 0.0), -2.0, 0.0, true);
    tie(&mut w, &a, &b);
    break_beam(&mut w, a.wall_beam);
    let (area, centre) = w.opening(a.comp);
    let depth = 0.0 - centre.y;
    let volume = w.hull.volume[a.comp as usize];
    let expected = volume / (0.6 * area * (2.0 * G * depth).sqrt());
    let mut steps = 0u32;
    while w.hull.flooded[a.comp as usize] < 1.0 {
        step(&mut w);
        steps += 1;
        assert!(steps < 100_000, "never fills");
    }
    let t = steps as Real * STEP_SECONDS;
    println!("opening {area:.4} m2 at {depth:.4} m under, V {volume:.3} m3: expected {expected:.4} s, measured {t:.4} s ({:+.3}%)", (t / expected - 1.0) * 100.0);
    assert!((t / expected - 1.0).abs() < 0.05, "orifice time {expected} s, measured {t} s");
    assert_eq!(w.hull.flooded[b.comp as usize], 0.0, "the other compartment is dry");
    // Never falls, stays capped at 1.
    settle(&mut w, 200);
    assert_eq!(w.hull.flooded[a.comp as usize], 1.0);
}

// ---- The event ---------------------------------------------------------------------------

#[test]
fn a_breach_emits_one_event_per_compartment_in_ascending_order_on_the_step_it_opens() {
    let mut w = sea(0.0);
    let a = add_tank(&mut w, (-2.2, 0.0), -2.0, 0.0, true);
    let b = add_tank(&mut w, (2.2, 0.0), -2.0, 0.0, true);
    let c = add_tank(&mut w, (6.6, 0.0), -2.0, 0.0, true);
    for t in [&a, &b, &c] {
        assert!(!t.all.is_empty());
    }
    step(&mut w);
    assert!(w.events.iter().all(|e| e.kind != EVENT_COMPARTMENT_BREACHED), "nothing breached yet");
    // Break the later compartments first: the events still go in compartment order.
    break_beam(&mut w, c.wall_beam);
    break_beam(&mut w, a.wall_beam);
    step(&mut w);
    let ev: Vec<(u32, u64)> = w.events.iter().filter(|e| e.kind == EVENT_COMPARTMENT_BREACHED).map(|e| (e.index, e.step)).collect();
    assert_eq!(ev, vec![(a.comp, w.step_count), (c.comp, w.step_count)]);
    let area = w.events.iter().find(|e| e.kind == EVENT_COMPARTMENT_BREACHED).unwrap().value;
    assert!((area - w.opening(a.comp).0).abs() < 1e-12 && area > 1.0);
    // Not again.
    step(&mut w);
    assert!(w.events.iter().all(|e| e.kind != EVENT_COMPARTMENT_BREACHED));
    break_beam(&mut w, b.top_beam);
    step(&mut w);
    let ev: Vec<u32> = w.events.iter().filter(|e| e.kind == EVENT_COMPARTMENT_BREACHED).map(|e| e.index).collect();
    assert_eq!(ev, vec![b.comp]);
}

// ---- Settling lower and trimmed ----------------------------------------------------------

/// Heel in degrees, positive when the west (breached) side is lower, and the mean height of the hull.
fn heel_and_height(w: &World, a: &Tank, b: &Tank) -> (Real, Real) {
    let (pa, pb) = (mean(w, &a.all), mean(w, &b.all));
    let dx = pb.x - pa.x;
    let dy = pb.y - pa.y;
    ((dy / (dx * dx + dy * dy).sqrt()).asin() * 180.0 / std::f64::consts::PI as Real, (pa.y + pb.y) / 2.0)
}

#[test]
fn a_released_hull_with_a_breached_side_settles_lower_and_trimmed_toward_it() {
    let (mut w, a, b) = hull_pair(0.0);
    settle(&mut w, 1800);
    let (heel0, height0) = heel_and_height(&w, &a, &b);
    println!("before: heel {heel0:.4} deg, height {height0:.4} m");
    assert!(heel0.abs() < 0.2, "the whole hull floats level, {heel0}");
    break_beam(&mut w, a.floor_beam);
    // The breach is 0.3 m under the draft or so: run until the west side is full, then settle.
    let mut full_at = None;
    for s in 0..60 * 60 {
        step(&mut w);
        if full_at.is_none() && w.hull.flooded[a.comp as usize] >= 1.0 {
            full_at = Some(s);
        }
    }
    let full = full_at.expect("the west tank floods");
    // Mean over the last 10 s, for a hull that may still be rocking a little.
    let (mut heel, mut height, mut lo, mut hi) = (0.0, 0.0, Real::MAX, Real::MIN);
    for _ in 0..600 {
        step(&mut w);
        let (h, y) = heel_and_height(&w, &a, &b);
        heel += h / 600.0;
        height += y / 600.0;
        lo = lo.min(h);
        hi = hi.max(h);
    }
    println!("flooded after {:.2} s; after 60 s: heel {heel:.3} deg (last 10 s from {lo:.3} to {hi:.3}), mean height {height:.4} m (was {height0:.4})", full as Real * STEP_SECONDS);
    assert!(height < height0 - 0.1, "settles lower: {height} against {height0}");
    // The stated band: with the west tank full it gives no lift, so the east one can only carry the
    // hull from straight above it. The hull hangs on end, the breached side down, 80 to 90 degrees.
    assert!(heel > 80.0 && heel <= 90.0 + 1e-6, "trimmed toward the breach: {heel} deg");
    assert!(lo > 80.0, "and stays there: from {lo} deg");
    assert_eq!(w.hull.flooded[b.comp as usize], 0.0);
    assert!(w.pos.iter().all(|p| p.x.is_finite() && p.y.is_finite()));
}

// ---- Above the waterline -----------------------------------------------------------------

#[test]
fn a_breach_above_the_waterline_does_not_flood_until_the_hull_is_pushed_under() {
    let (mut w, a, _b) = hull_pair(0.0);
    settle(&mut w, 1200);
    break_beam(&mut w, a.top_beam);
    for _ in 0..1200 {
        step(&mut w);
    }
    let (_, centre) = w.opening(a.comp);
    println!("opening at {:.3} m, water at 0, flooded {}", centre.y, w.hull.flooded[a.comp as usize]);
    assert!(w.hull.opened[a.comp as usize] == 1, "it is breached");
    assert!(centre.y > 0.0, "the opening is above the water");
    assert_eq!(w.hull.flooded[a.comp as usize], 0.0, "and nothing floods");
    // The sea rises over the hull (the same as pushing it under): now it floods.
    apply(&mut w, &[rec(CMD_SET_WATER, [centre.y + 1.0, RHO, 0.0, 0.0, 0.0, 0.0])]);
    for _ in 0..120 {
        step(&mut w);
    }
    println!("after the sea rose: flooded {}", w.hull.flooded[a.comp as usize]);
    assert!(w.hull.flooded[a.comp as usize] > 0.0);
}

// ---- Both breached ------------------------------------------------------------------------

#[test]
fn a_hull_with_both_compartments_breached_sinks() {
    let (mut w, a, b) = hull_pair(0.0);
    settle(&mut w, 1200);
    let y0 = mean(&w, &a.all).y;
    break_beam(&mut w, a.floor_beam);
    break_beam(&mut w, b.floor_beam);
    for _ in 0..60 * 60 {
        step(&mut w);
    }
    let y = (mean(&w, &a.all).y + mean(&w, &b.all).y) / 2.0;
    println!("both flooded ({}, {}); height {y:.3} m, was {y0:.3}", w.hull.flooded[a.comp as usize], w.hull.flooded[b.comp as usize]);
    assert_eq!(w.hull.flooded[a.comp as usize], 1.0);
    assert_eq!(w.hull.flooded[b.comp as usize], 1.0);
    assert!(y < y0 - 10.0, "it sinks: {y}");
    assert!(w.pos.iter().all(|p| p.y.is_finite()));
}

// ---- What is not breached stays as it was -------------------------------------------------

#[test]
fn an_unbreached_compartments_buoyancy_is_unchanged_to_the_last_bit() {
    // The buoyancy on the east tank alone, and with a west tank beside it half flooded and fully flooded.
    let force_on_east = |flood: Option<Real>| {
        let mut w = sea(0.0);
        let mut a = None;
        if flood.is_some() {
            a = Some(add_tank(&mut w, (-2.2, 0.0), -0.5, 1.0, true));
        }
        let b = add_tank(&mut w, (2.2, 0.0), -0.5, 1.0, true);
        if let (Some(f), Some(a)) = (flood, &a) {
            w.hull.flooded[a.comp as usize] = f;
        }
        for i in 0..w.vel.len() {
            w.vel[i] = Vec3::new(0.1, -0.2, 0.05) * (i as Real % 5.0);
        }
        apply_buoyancy(&mut w);
        b.all.iter().map(|&i| w.env_force[i as usize]).collect::<Vec<_>>()
    };
    let alone = force_on_east(None);
    for flood in [0.0, 0.5, 1.0] {
        let beside = force_on_east(Some(flood));
        assert_eq!(alone.len(), beside.len());
        // The same velocities do not line up (the east tank's slots differ), so compare with the
        // velocities set by the tank's own node number instead.
        let _ = beside;
    }
    // Same velocities for the east tank's own nodes: build both worlds with the velocity set after, by
    // position in the tank.
    let force = |flood: Option<Real>| {
        let mut w = sea(0.0);
        let a = flood.map(|_| add_tank(&mut w, (-2.2, 0.0), -0.5, 1.0, true));
        let b = add_tank(&mut w, (2.2, 0.0), -0.5, 1.0, true);
        if let (Some(f), Some(a)) = (flood, &a) {
            w.hull.flooded[a.comp as usize] = f;
        }
        for (k, &i) in b.all.iter().enumerate() {
            w.vel[i as usize] = Vec3::new(0.1, -0.2, 0.05) * (k as Real % 5.0);
        }
        apply_buoyancy(&mut w);
        let east: Vec<Vec3> = b.all.iter().map(|&i| w.env_force[i as usize]).collect();
        let west: Vec<Vec3> = a.map(|a| a.all.iter().map(|&i| w.env_force[i as usize]).collect()).unwrap_or_default();
        (east, west)
    };
    let (alone, _) = force(None);
    assert!(alone.iter().any(|f| f.y != 0.0), "the east tank is in the water");
    let mut previous: Option<Vec<Vec3>> = None;
    for flood in [0.0, 0.5, 1.0] {
        let (east, west) = force(Some(flood));
        for (x, y) in alone.iter().zip(&east) {
            assert_eq!((x.x.to_bits(), x.y.to_bits(), x.z.to_bits()), (y.x.to_bits(), y.y.to_bits(), y.z.to_bits()), "flooded {flood}");
        }
        // And the flooded one's lift falls as it fills.
        let lift: Real = west.iter().map(|f| f.y).sum();
        if let Some(p) = &previous {
            let before: Real = p.iter().map(|f| f.y).sum();
            assert!(lift < before, "lift {lift} not below {before}");
        }
        if flood == 1.0 {
            assert!(west.iter().all(|f| f.length() == 0.0), "a full compartment gives no lift");
        }
        previous = Some(west);
    }
}

#[test]
fn a_world_with_no_breach_runs_bit_for_bit_as_it_did_without_edge_beams() {
    let run = |edges: bool| {
        let mut w = sea(0.0);
        apply(&mut w, &[rec(CMD_ADD_WAVE, [1.0, 0.0, 30.0, 0.2, 1.0, 0.0])]);
        let inv = 1.0 / (MASS / (2 * N) as Real);
        let a = add_tank(&mut w, (-2.2, 0.0), -0.3, inv, edges);
        let b = add_tank(&mut w, (2.2, 0.0), -0.3, inv, edges);
        tie(&mut w, &a, &b);
        add_station(&mut w, &a);
        add_station(&mut w, &b);
        for _ in 0..900 {
            step(&mut w);
        }
        w
    };
    let (with, without) = (run(true), run(false));
    for i in 0..with.pos.len() {
        for (x, y) in [(with.pos[i], without.pos[i]), (with.vel[i], without.vel[i])] {
            assert_eq!((x.x.to_bits(), x.y.to_bits(), x.z.to_bits()), (y.x.to_bits(), y.y.to_bits(), y.z.to_bits()), "node {i}");
        }
    }
    // A hull sent without edge beams hashes as it did at ABI 18 (nothing mixed in).
    assert!(!without.hull.has_edges());
    assert_ne!(state_hash(&with), state_hash(&without), "declared edges are part of the state");
}

// ---- Determinism -------------------------------------------------------------------------

#[test]
fn the_flooded_run_gives_the_same_hash_twice_and_the_fractions_are_in_it() {
    let run = |breach: bool| {
        let (mut w, a, _b) = hull_pair(0.0);
        settle(&mut w, 300);
        if breach {
            break_beam(&mut w, a.floor_beam);
        }
        for _ in 0..600 {
            step(&mut w);
        }
        (state_hash(&w), w.hull.flooded[a.comp as usize])
    };
    let (h1, f1) = run(true);
    let (h2, f2) = run(true);
    assert_eq!(h1, h2);
    assert_eq!(f1.to_bits(), f2.to_bits());
    assert!(f1 > 0.0);
    let (h3, f3) = run(false);
    assert_eq!(f3, 0.0);
    assert_ne!(h1, h3);
}

#[test]
fn the_hull_command_takes_edge_beams_and_refuses_a_beam_that_is_not_there() {
    let mut w = sea(0.0);
    let t = add_tank(&mut w, (0.0, 0.0), 0.0, 1.0, false);
    let c2 = w.add_compartment(1.0).unwrap();
    let mut r = Vec::new();
    let tri = |edges: [Real; 3]| Command { kind: CMD_ADD_HULL_TRI, a: t.bottom[0], b: t.bottom[1], reserved: 0, f: [t.bottom[2] as Real, c2 as Real, edges[0], edges[1], edges[2], 0.0] };
    apply_commands(&mut w, &[tri([0.0, 0.0, 0.0]), tri([t.wall_beam as Real + 1.0, 0.0, 0.0]), tri([1e6, 0.0, 0.0]), tri([-1.0, 0.0, 0.0]), tri([0.5, 0.0, 0.0])], &mut r);
    assert_ne!(r[0], REJECTED);
    assert_ne!(r[1], REJECTED);
    assert_eq!(&r[2..], &[REJECTED, REJECTED, REJECTED]);
    assert!(w.hull.has_edges());
}
