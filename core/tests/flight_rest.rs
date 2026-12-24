//! Rest in flight (plan 040, phases 40.1 and 40.2): `CMD_SET_SLEEPING` mode 3 lets a craft
//! coasting in vacuum around a planet go rigid until something loads it; mode 4 (`'air'`, ABI 73)
//! also lets a vessel rest whole during steady air flight while preserving the awake substep count.
//!
//! - A tumbling 10 minute orbit falls asleep once and never wakes, and keeps its orbit and spin.
//! - What ends a coast wakes it on the right step: landing, engine restart, another craft, a blast,
//!   the air (mode 3), water, a slow docking, and a switch back to mode 2 (or mode 3 in air). A
//!   save taken in mid-coast or mid-air goes on to the same hash.
//! - Modes 1 and 2 still never rest in flight around a planet; mode 3 stays vacuum-only.
//! - Mode 4 rests whole in air, preserves awake substeps, and composes with loose-piece `whole`.
//! - One hash on 1, 2 and 8 threads (vacuum and air).

#[path = "support/parts.rs"]
mod parts;

use beam_core::body::NO_BODY;
use beam_core::command::*;
use beam_core::event::{EVENT_SLEEP, EVENT_WAKE};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::sleep::{WAKE_CONTACT, WAKE_CRAFT, WAKE_FLIGHT, WAKE_THRUST, WAKE_WATER};
use beam_core::world::World;
use parts::{apply, cmd, collide_flags, com};

const G0: Real = 9.81;
/// Nodes and beams of one [`cube`].
const NODES: u32 = 8;
const BEAMS: u32 = 16;

fn planet(r: Real) -> Command {
    cmd(CMD_SET_PLANET, 0, 0, &[0.0, -r, 0.0, r, G0, 0.0])
}

fn sleeping(mode: u32) -> Command {
    cmd(CMD_SET_SLEEPING, mode, 0, &[])
}

/// Cube number `k`: eight 10 kg nodes 1 m apart about `at`, braced, one segment, four 500 N
/// thrusters up its edges.
fn cube(k: u32, at: Vec3) -> Vec<Command> {
    let n0 = k * NODES;
    let mut out = Vec::new();
    for i in 0..NODES {
        let side = |bit: u32| if i & bit != 0 { 0.5 } else { -0.5 };
        out.push(cmd(CMD_ADD_NODE, 0, 0, &[at.x + side(1), at.y + side(2), at.z + side(4), 0.1, 0.1]));
    }
    let beam = |a: u32, b: u32, rest: Real| cmd(CMD_ADD_BEAM, n0 + a, n0 + b, &[rest, 1e-5, 20.0, 0.05, 0.5]);
    for i in 0..NODES {
        for bit in [1u32, 2, 4] {
            if i & bit == 0 {
                out.push(beam(i, i | bit, 1.0));
            }
        }
    }
    for (a, b) in [(0, 7), (1, 6), (2, 5), (3, 4)] {
        out.push(beam(a, b, Real::sqrt(3.0)));
    }
    out.push(cmd(CMD_ADD_SEGMENT, u32::MAX, 0, &[]));
    for i in 0..NODES {
        out.push(cmd(CMD_SET_NODE_SEGMENT, n0 + i, k, &[]));
    }
    for (t, h) in [(0, 2), (1, 3), (4, 6), (5, 7)] {
        out.push(cmd(CMD_ADD_THRUSTER, n0 + t, n0 + h, &[500.0]));
    }
    out
}

/// Gives cube `k` a velocity and a spin about its centre.
fn launch(w: &mut World, k: u32, at: Vec3, v: Vec3, omega: Vec3) {
    for i in (k * NODES)..((k + 1) * NODES) {
        w.vel[i as usize] = v + omega.cross(w.pos[i as usize] - at);
    }
}

/// One cube in vacuum 100 km up a 600 km planet, at rest, in this mode.
fn aloft(mode: u32) -> (World, Vec3) {
    let at = Vec3::new(0.0, 100_000.0, 0.0);
    let mut cmds = vec![planet(600_000.0)];
    cmds.extend(cube(0, at));
    cmds.push(sleeping(mode));
    (parts::world_of(&cmds), at)
}

fn asleep(w: &World, k: u32) -> bool {
    w.sleep.asleep.get(k as usize).is_some_and(|&a| a != 0)
}

/// Wake reasons and the number of sleeps in the last step's events.
fn switches(w: &World) -> (Vec<u32>, u32) {
    let wakes = w.events.iter().filter(|e| e.kind == EVENT_WAKE).map(|e| e.value as u32).collect();
    (wakes, w.events.iter().filter(|e| e.kind == EVENT_SLEEP).count() as u32)
}

/// Steps until cube 0 sleeps, checking every switch keeps momentum and spin to 1e-12 of the
/// craft's own momentum, and about the origin.
fn until_asleep(w: &mut World) -> u32 {
    for s in 0..400 {
        step(w);
        check_switches(w);
        if asleep(w, 0) {
            return s;
        }
    }
    panic!("never fell asleep");
}

fn check_switches(w: &World) {
    let nodes: Vec<u32> = (0..w.pos.len() as u32).collect();
    let speed = nodes.iter().map(|&i| w.vel[i as usize].length()).fold(1.0, Real::max);
    let reach = nodes.iter().map(|&i| w.pos[i as usize].length()).fold(1.0, Real::max);
    let mass = com(w, &nodes).2;
    for c in &w.sleep.checks {
        let dp = (c.momentum_after - c.momentum_before).length() / (mass * speed);
        let dl = (c.spin_after - c.spin_before).length() / (mass * speed * reach);
        assert!(dp <= 1e-12, "a switch changed the momentum by {dp:e}");
        assert!(dl <= 1e-12, "a switch changed the spin by {dl:e}");
        let de = (c.energy_after - c.energy_before) / (0.5 * mass * speed * speed);
        assert!(de <= 1e-12, "a switch added {de:e} of the energy");
    }
}

/// The spin of a cube about its own centre of mass.
fn own_spin(w: &World) -> Vec3 {
    let nodes: Vec<u32> = (0..NODES).collect();
    let (x, v, _) = com(w, &nodes);
    nodes.iter().fold(Vec3::ZERO, |l, &i| {
        let i = i as usize;
        l + (w.pos[i] - x).cross(w.vel[i] - v) * (1.0 / w.inv_mass[i])
    })
}

#[test]
fn a_ten_minute_tumbling_orbit_sleeps_once_and_never_wakes() {
    let (mut w, at) = aloft(3);
    let r = 700_000.0;
    let mu = G0 * 600_000.0 * 600_000.0;
    launch(&mut w, 0, at, Vec3::new((mu / r as Real).sqrt(), 0.0, 0.0), Vec3::new(0.05, 0.1, 0.15));
    let spin0 = own_spin(&w);
    let (mut wakes, mut sleeps, mut drift, mut subs) = (0, 0, 0.0 as Real, 0);
    for s in 0..36_000 {
        subs = step(&mut w);
        check_switches(&w);
        let (wk, sl) = switches(&w);
        wakes += wk.len();
        sleeps += sl;
        if s % 600 == 0 {
            let x = com(&w, &(0..NODES).collect::<Vec<_>>()).0;
            drift = drift.max(((x - Vec3::new(0.0, -600_000.0, 0.0)).length() / r - 1.0).abs());
        }
    }
    let turn = (own_spin(&w) - spin0).length() / spin0.length();
    println!("{sleeps} sleeps, {wakes} wakes, orbit radius within {drift:e}, spin changed {turn:e}, {subs} substeps");
    assert_eq!((sleeps, wakes), (1, 0));
    assert!(asleep(&w, 0));
    assert!(drift < 1e-3, "the limit of tests/planet.rs");
    assert!(turn < 1e-3, "a tumble in vacuum keeps its spin");
}

#[test]
fn modes_1_and_2_still_never_rest_in_flight_and_mode_5_is_refused() {
    for mode in [1, 2] {
        let (mut w, _) = aloft(mode);
        for _ in 0..300 {
            step(&mut w);
            assert!(!asleep(&w, 0), "mode {mode}");
        }
    }
    let (mut w, _) = aloft(3);
    let mut res = Vec::new();
    apply_commands(&mut w, &[sleeping(5)], &mut res);
    assert_eq!(res, vec![REJECTED]);
    until_asleep(&mut w);
    // Back to mode 2 in mid-coast: the flight rule wakes it on the next step and holds it.
    apply(&mut w, &[sleeping(2)]);
    step(&mut w);
    assert_eq!(switches(&w).0, vec![WAKE_FLIGHT]);
    for _ in 0..200 {
        step(&mut w);
        assert!(!asleep(&w, 0));
    }
}

/// Falls 30 m onto the ground of a planet: (landing step, asleep on the step before, wake reasons
/// on the landing step, highest load, broken beams, end position).
fn land(mode: u32) -> (u32, bool, Vec<u32>, Vec<u32>, Vec3) {
    let at = Vec3::new(0.0, 30.6, 0.0);
    let mut cmds = vec![planet(600_000.0), cmd(CMD_SET_TERRAIN, 2, 2, &[-100.0, -100.0, 200.0, 0.8])];
    cmds.extend(cube(0, at));
    cmds.push(sleeping(mode));
    let mut w = parts::world_of(&cmds);
    let (mut landed, mut slept, mut why) = (0, false, Vec::new());
    for s in 1..400 {
        let before = asleep(&w, 0);
        step(&mut w);
        check_switches(&w);
        if landed == 0 && w.sleep.near.iter().any(|&n| n) {
            (landed, slept, why) = (s, before, switches(&w).0);
            assert!(!asleep(&w, 0), "awake before the landing is solved");
            assert_eq!(w.node_body[0], NO_BODY);
        }
    }
    let broken = (0..BEAMS).filter(|&k| w.beam_flags[k as usize] & beam_core::world::BEAM_BROKEN != 0).collect();
    (landed, slept, why, broken, com(&w, &(0..NODES).collect::<Vec<_>>()).0)
}

#[test]
fn a_landing_wakes_it_before_the_solve_and_ends_as_the_live_run_does() {
    let live = land(2);
    let rested = land(3);
    println!("live {live:?}\nrested {rested:?}");
    assert!(!live.1 && rested.1, "only mode 3 rests on the way down");
    assert_eq!(rested.2, vec![WAKE_CONTACT]);
    assert_eq!(rested.0, live.0, "touches down on the same step");
    assert_eq!(rested.3, live.3, "breaks the same beams");
    assert!((rested.4 - live.4).length() < 0.01, "comes to rest in the same place");
}

#[test]
fn an_engine_restart_wakes_it_on_that_step() {
    let (mut w, _) = aloft(3);
    until_asleep(&mut w);
    let v0 = com(&w, &(0..NODES).collect::<Vec<_>>()).1;
    apply(&mut w, &(0..4).map(|t| cmd(CMD_SET_THROTTLE, t, 0, &[1.0])).collect::<Vec<_>>());
    step(&mut w);
    assert_eq!(switches(&w).0, vec![WAKE_THRUST]);
    let dv = com(&w, &(0..NODES).collect::<Vec<_>>()).1 - v0;
    // 2,000 N on 80 kg, less gravity 100 km up.
    let want = (2000.0 / 80.0 - G0 * (6.0f64 / 7.0).powi(2) as Real) / 60.0;
    assert!((dv.y - want).abs() < 1e-3, "gained {} m/s, not {want}", dv.y);
}

#[test]
fn another_craft_or_a_blast_wakes_it() {
    // A second cube closes at 15 m/s from 60 m.
    let at = Vec3::new(0.0, 100_000.0, 0.0);
    let other = at + Vec3::new(60.0, 0.0, 0.0);
    let mut cmds = vec![planet(600_000.0)];
    cmds.extend(cube(0, at));
    cmds.extend(cube(1, other));
    cmds.extend(collide_flags(false, 0, 2 * NODES));
    cmds.extend(collide_flags(true, 0, 2 * BEAMS));
    cmds.push(sleeping(3));
    let mut w = parts::world_of(&cmds);
    launch(&mut w, 1, other, Vec3::new(-15.0, 0.0, 0.0), Vec3::ZERO);
    // The same meeting with both craft live throughout.
    cmds.pop();
    cmds.push(sleeping(2));
    let mut live = parts::world_of(&cmds);
    launch(&mut live, 1, other, Vec3::new(-15.0, 0.0, 0.0), Vec3::ZERO);
    let (mut both, mut hit) = (false, None);
    for s in 0..400 {
        both |= asleep(&w, 0) && asleep(&w, 1);
        step(&mut w);
        step(&mut live);
        check_switches(&w);
        if both && hit.is_none() && !asleep(&w, 0) {
            hit = Some(s);
        }
    }
    let nodes: Vec<u32> = (0..NODES).collect();
    let pushed = com(&w, &nodes).1.x;
    println!("woken by the other craft at step {hit:?}, pushed to {pushed:.2} m/s");
    assert!(both, "both rest before they meet");
    assert!(hit.is_some_and(|s| s > 200), "awake when they meet and not before");
    let pushed_live = com(&live, &nodes).1.x;
    let yielded = |w: &World| (0..2 * BEAMS as usize).filter(|&k| w.beam_flags[k] & beam_core::world::BEAM_YIELDED != 0).count();
    println!("live: pushed to {pushed_live:.2} m/s; beams yielded {} rested, {} live", yielded(&w), yielded(&live));
    assert!((pushed - pushed_live).abs() < 0.05, "the hit pushes it as it pushes a live craft");
    assert!(yielded(&live) > 0, "hard enough to bend them");
    assert_eq!(yielded(&w), yielded(&live));

    let (mut w, at) = aloft(3);
    until_asleep(&mut w);
    let c = com(&w, &nodes).0;
    assert!((c - at).length() < 20.0);
    apply(&mut w, &[cmd(CMD_BLAST, u32::MAX, 0, &[c.x - 5.0, c.y, c.z, 1.0, 50.0])]);
    let woke = (0..30).any(|_| {
        step(&mut w);
        !asleep(&w, 0)
    });
    assert!(woke, "a blast wakes it");
}

/// A cube with one body station in air of 1.2 kg/m³ at the ground, scale height 8,500 m, moving
/// straight up at `speed` from `height`. Air thins to `AIR_DENSITY` at about 119 km and to the
/// leaving level at about 125 km.
fn in_air(height: Real, speed: Real) -> World {
    let at = Vec3::new(0.0, height, 0.0);
    let mut cmds = vec![planet(600_000.0), cmd(CMD_SET_AIR, 0, 0, &[1.2, 8500.0, 0.0, 0.0, 0.0, 340.0])];
    cmds.extend(cube(0, at));
    cmds.push(cmd(CMD_ADD_AERO_ELEMENT, 1, 0, &[1.0, 1.0, 0.0, 1.0, 1.0]));
    cmds.extend((0..NODES).map(|n| cmd(CMD_ADD_AERO_NODE, 0, n, &[1.0])));
    cmds.push(cmd(CMD_SET_AERO_FRAME, 0, 0, &[2.0, 1.0, u32::MAX as Real]));
    cmds.push(sleeping(3));
    let mut w = parts::world_of(&cmds);
    launch(&mut w, 0, at, Vec3::new(0.0, speed, 0.0), Vec3::ZERO);
    w
}

#[test]
fn entering_air_wakes_it_and_leaving_lets_it_rest() {
    let height = |w: &World| com(w, &(0..NODES).collect::<Vec<_>>()).0.y;
    let mut w = in_air(130_000.0, -3000.0);
    until_asleep(&mut w);
    let mut at = 0.0;
    while asleep(&w, 0) {
        step(&mut w);
        at = height(&w);
        assert!(at > 100_000.0, "still asleep at {at} m");
    }
    println!("woken entering the air at {at:.0} m, {:?}", switches(&w).0);
    assert_eq!(switches(&w).0, vec![WAKE_FLIGHT]);
    assert!((118_500.0..119_500.0).contains(&at));
    for _ in 0..200 {
        step(&mut w);
        assert!(!asleep(&w, 0), "awake while it falls through air");
    }

    let mut w = in_air(115_000.0, 3000.0);
    let mut wakes = 0;
    let mut slept_at = None;
    for _ in 0..600 {
        step(&mut w);
        wakes += switches(&w).0.len();
        if slept_at.is_none() && asleep(&w, 0) {
            slept_at = Some(height(&w));
        }
    }
    println!("asleep again at {slept_at:?} m");
    assert!(slept_at.is_some_and(|h| h > 124_500.0), "only above the leaving level");
    assert_eq!(wakes, 0);
}

#[test]
fn a_save_in_mid_coast_goes_on_to_the_same_hash() {
    let (mut w, at) = aloft(3);
    launch(&mut w, 0, at, Vec3::new(2000.0, 0.0, 0.0), Vec3::new(0.0, 0.1, 0.2));
    until_asleep(&mut w);
    for _ in 0..50 {
        step(&mut w);
    }
    let mut back = World::load(&w.save()).expect("loads");
    assert!(back.sleep.flight_rest && asleep(&back, 0));
    for _ in 0..300 {
        step(&mut w);
        step(&mut back);
        assert!(asleep(&back, 0), "the loaded craft goes on resting");
    }
    assert_eq!(state_hash(&w), state_hash(&back));
}

#[test]
fn one_hash_on_every_thread_count() {
    let hashes: Vec<u64> = [1u32, 2, 8]
        .iter()
        .map(|&threads| {
            let mut cmds = vec![planet(600_000.0), cmd(CMD_SET_TERRAIN, 2, 2, &[-100.0, -100.0, 200.0, 0.8])];
            for k in 0..6 {
                cmds.extend(cube(k, Vec3::new(4.0 * k as Real, 20.6 + 5.0 * k as Real, 0.0)));
            }
            cmds.push(sleeping(3));
            let mut w = parts::world_of(&cmds);
            w.threads = threads;
            let mut rested = 0;
            for _ in 0..400 {
                step(&mut w);
                rested += (0..6).filter(|&k| asleep(&w, k)).count();
            }
            assert!(rested > 0);
            state_hash(&w)
        })
        .collect();
    assert!(hashes.iter().all(|&h| h == hashes[0]), "{hashes:x?}");
}

/// Two cubes meet at `speed` after both could rest: (both asleep before, wake reasons on the step
/// they first wake, final speeds, wakes in the 10 s after).
fn dock(mode: u32, speed: Real, omega: Vec3) -> (bool, Vec<u32>, Real, Real, usize) {
    let at = Vec3::new(0.0, 100_000.0, 0.0);
    // Four seconds of closing before the 0.1 m skins meet.
    let other = at + Vec3::new(1.2 + 4.0 * speed, 0.0, 0.0);
    let mut cmds = vec![planet(600_000.0)];
    cmds.extend(cube(0, at));
    cmds.extend(cube(1, other));
    cmds.extend(collide_flags(false, 0, 2 * NODES));
    cmds.extend(collide_flags(true, 0, 2 * BEAMS));
    cmds.push(sleeping(mode));
    let mut w = parts::world_of(&cmds);
    // About the pair's middle, so a spin turns them as one.
    let mid = (at + other) * 0.5;
    launch(&mut w, 0, mid, Vec3::new(speed / 2.0, 0.0, 0.0), omega);
    launch(&mut w, 1, mid, Vec3::new(-speed / 2.0, 0.0, 0.0), omega);
    let (mut both, mut why, mut later) = (false, Vec::new(), 0);
    for _ in 0..900 {
        let before = asleep(&w, 0) && asleep(&w, 1);
        both |= before;
        step(&mut w);
        check_switches(&w);
        let wakes = switches(&w).0;
        if before && why.is_empty() {
            why = wakes;
        } else {
            later += wakes.len();
        }
    }
    let v = |k: u32| com(&w, &(k * NODES..(k + 1) * NODES).collect::<Vec<_>>()).1.x;
    (both, why, v(0), v(1), later)
}

#[test]
fn two_resting_craft_that_meet_slowly_wake_and_part_as_live_ones_do() {
    for speed in [0.1, 0.25, 0.251] {
        let live = dock(2, speed, Vec3::ZERO);
        let rested = dock(3, speed, Vec3::ZERO);
        println!("{speed} m/s: live {live:?}, rested {rested:?}");
        assert!(rested.0, "both rest before they meet");
        assert_eq!(rested.1, vec![WAKE_CRAFT, WAKE_CRAFT], "both wake on the touch");
        assert!((rested.2 - live.2).abs() < 0.01 && (rested.3 - live.3).abs() < 0.01, "they part as live craft do");
        assert!(rested.4 <= 4, "and do not keep waking: {}", rested.4);
    }
}

/// Falls 30 m into the sea of a planet with no air: (asleep on the step before, wake reasons on the step the water
/// first acts, velocity on it and the 40 steps after, yielded beams).
fn splash(mode: u32) -> (bool, Vec<u32>, Vec<Vec3>, usize) {
    let r = 600_000.0;
    let at = Vec3::new(0.0, 30.6, 0.0);
    let mut cmds = vec![cmd(CMD_SET_PLANET, 0, 0, &[0.0, -r - 500.0, 0.0, r, G0, r + 500.0]), cmd(CMD_SET_WATER, 0, 0, &[0.0, 1025.0, 0.0, 0.0, 0.0, 0.0]), cmd(CMD_SET_AIR, 0, 0, &[0.0, 8500.0, 0.0, 0.0, 0.0, 340.0])];
    cmds.extend(cube(0, at));
    cmds.push(cmd(CMD_ADD_AERO_ELEMENT, 1, 0, &[1.0, 1.0, 0.0, 1.0, 1.0]));
    cmds.extend((0..4).map(|n| cmd(CMD_ADD_AERO_NODE, 0, n, &[1.0])));
    cmds.push(cmd(CMD_SET_AERO_FRAME, 0, 0, &[2.0, 1.0, u32::MAX as Real]));
    cmds.push(sleeping(mode));
    let mut w = parts::world_of(&cmds);
    let nodes: Vec<u32> = (0..NODES).collect();
    for _ in 0..600 {
        let before = asleep(&w, 0);
        step(&mut w);
        check_switches(&w);
        if w.water_wet.iter().any(|&x| x > 0.0) {
            let why = switches(&w).0;
            let mut path = vec![com(&w, &nodes).1];
            for _ in 0..40 {
                step(&mut w);
                path.push(com(&w, &nodes).1);
            }
            let yielded = w.beam_flags.iter().filter(|&&f| f & beam_core::world::BEAM_YIELDED != 0).count();
            return (before, why, path, yielded);
        }
    }
    panic!("never reached the sea");
}

#[test]
fn a_splashdown_wakes_it_before_the_water_acts() {
    let live = splash(2);
    let rested = splash(3);
    println!("live {:?} to {:?}, {} yielded; rested {:?} to {:?}, {} yielded", live.2[0], live.2[40], live.3, rested.2[0], rested.2[40], rested.3);
    assert!(!live.0 && rested.0, "only mode 3 rests on the way down");
    assert_eq!(rested.1, vec![WAKE_WATER]);
    assert!(live.2[40].y - live.2[0].y > 5.0, "the water hits hard");
    for (a, b) in live.2.iter().zip(&rested.2) {
        assert!((*a - *b).length() < 0.05, "slows as the live craft does: {a:?}, {b:?}");
    }
    assert_eq!(rested.3, live.3);
}

#[test]
fn thin_air_met_very_fast_wakes_it() {
    // At 122 km the air is about 0.7e-6 kg/m³, under the density level: 12 km/s makes that 50 Pa.
    let mut w = in_air(150_000.0, -12_000.0);
    let (mut slept, mut woke) = (false, None);
    for _ in 0..200 {
        slept |= asleep(&w, 0);
        step(&mut w);
        let y = com(&w, &(0..NODES).collect::<Vec<_>>()).0.y;
        if slept && !asleep(&w, 0) {
            woke = Some((y, switches(&w).0));
            break;
        }
    }
    println!("{woke:?}");
    let (y, why) = woke.expect("wakes on the way in");
    assert_eq!(why, vec![WAKE_FLIGHT]);
    let rho = 1.2 * beam_core::maths::exp(-(y + 200.0) / 8500.0);
    assert!(rho < beam_core::sleep::AIR_DENSITY, "woken by the pressure, above the density level: {y} m, {rho:e}");
}

#[test]
fn air_rest_preserves_substeps_while_vacuum_stays_at_four() {
    let stiff = |w: &mut World| {
        for c in &mut w.compliance {
            *c = 1e-7;
        }
    };
    // Vacuum coast around a planet still drops to 4 substeps once asleep (both mode 3 and mode 4).
    for mode in [3, 4] {
        let (mut vac, _) = aloft(mode);
        stiff(&mut vac);
        until_asleep(&mut vac);
        assert_eq!(step(&mut vac), 4, "mode {mode} vacuum coast stays at 4 substeps");
    }

    // Mode 3 ('coast') stays awake in air; mode 4 ('air') rests and keeps the awake substep count.
    let mut live = in_air(2000.0, -30.0);
    stiff(&mut live);
    apply(&mut live, &[sleeping(2)]);
    let mut coast = in_air(2000.0, -30.0);
    stiff(&mut coast);
    let mut rest = in_air(2000.0, -30.0);
    stiff(&mut rest);
    apply(&mut rest, &[sleeping(4)]);
    let mut live_sub = 0;
    let mut rest_sub = 0;
    let mut coast_slept = false;
    let mut rest_slept = false;
    for _ in 0..120 {
        live_sub = step(&mut live);
        step(&mut coast);
        rest_sub = step(&mut rest);
        coast_slept |= asleep(&coast, 0);
        rest_slept |= asleep(&rest, 0);
    }
    assert!(!coast_slept, "mode 3 stays vacuum-only and never rests in air");
    assert!(rest_slept, "mode 4 rests in steady air");
    assert!(live_sub > 4, "cube needs more than 4 substeps awake: {live_sub}");
    assert_eq!(rest_sub, live_sub, "air rest preserves awake substep count");

    // Switching from mode 4 back to mode 3 in mid-air wakes the vessel on the next step.
    apply(&mut rest, &[sleeping(3)]);
    step(&mut rest);
    assert_eq!(switches(&rest).0, vec![WAKE_FLIGHT]);
    assert!(!asleep(&rest, 0));
}

#[test]
fn mode_4_save_in_air_and_fast_game_loose_settings_compose() {
    // Save and reload mid-air in mode 4 goes on to the exact same hash.
    let mut w = in_air(2000.0, -30.0);
    apply(&mut w, &[sleeping(4)]);
    until_asleep(&mut w);
    for _ in 0..30 {
        step(&mut w);
    }
    let mut back = World::load(&w.save()).expect("loads mode 4 world");
    assert!(back.sleep.flight_rest && back.sleep.air_rest && asleep(&back, 0));
    for _ in 0..120 {
        step(&mut w);
        step(&mut back);
        assert!(asleep(&back, 0), "reloaded vessel keeps resting in air");
    }
    assert_eq!(state_hash(&w), state_hash(&back));

    // Mode 4 accepts the fast-game loose settings (settle=15, nudge=0.01, whole=1) and a loose
    // crate (no thrusters) rests in air after 15 quiet steps, wakes on impact, and saves cleanly.
    let at = Vec3::new(0.0, 25.0, 0.0);
    let mut cmds = vec![
        cmd(CMD_SET_TERRAIN, 2, 2, &[-100.0, -100.0, 200.0, 0.8]),
        cmd(CMD_SET_AIR, 0, 0, &[1.2, 8500.0, 0.0, 0.0, 0.0, 340.0]),
    ];
    for i in 0..NODES {
        let side = |bit: u32| if i & bit != 0 { 0.5 } else { -0.5 };
        cmds.push(cmd(CMD_ADD_NODE, 0, 0, &[at.x + side(1), at.y + side(2), at.z + side(4), 0.1, 0.1]));
    }
    let beam = |a: u32, b: u32, rest: Real| cmd(CMD_ADD_BEAM, a, b, &[rest, 1e-6, 20.0, 0.05, 0.5]);
    for i in 0..NODES {
        for bit in [1u32, 2, 4] {
            if i & bit == 0 {
                cmds.push(beam(i, i | bit, 1.0));
            }
        }
    }
    for (a, b) in [(0, 7), (1, 6), (2, 5), (3, 4)] {
        cmds.push(beam(a, b, Real::sqrt(3.0)));
    }
    cmds.push(cmd(CMD_ADD_SEGMENT, u32::MAX, 0, &[]));
    for i in 0..NODES {
        cmds.push(cmd(CMD_SET_NODE_SEGMENT, i, 0, &[]));
    }
    cmds.push(cmd(CMD_ADD_AERO_ELEMENT, 1, 0, &[1.0, 1.0, 0.0, 1.0, 1.0]));
    cmds.extend((0..NODES).map(|n| cmd(CMD_ADD_AERO_NODE, 0, n, &[1.0])));
    cmds.push(cmd(CMD_SET_AERO_FRAME, 0, 0, &[2.0, 1.0, u32::MAX as Real]));
    cmds.push(cmd(CMD_SET_SLEEPING, 4, 0, &[15.0, 0.01, 1.0]));
    let mut fast = parts::world_of(&cmds);
    assert!(fast.sleep.air_rest && fast.sleep.flight_rest && fast.park.on && fast.whole.on);
    assert_eq!(fast.park.loose_settle, 15);
    assert_eq!(fast.park.loose_nudge, 0.01);
    let mut slept_step = None;
    let mut hit_live = false;
    for s in 1..240 {
        let sub = step(&mut fast);
        if slept_step.is_none() && asleep(&fast, 0) {
            slept_step = Some((s, sub));
        }
        if fast.sleep.near.iter().any(|&n| n) && fast.node_body[0] == NO_BODY {
            hit_live = true;
        }
    }
    let (step_asleep, sub_asleep) = slept_step.expect("loose crate rests in air quickly");
    assert!(step_asleep <= 25, "loose settleSteps=15 sleeps quickly in air (got step {step_asleep})");
    assert!(sub_asleep >= 4);
    assert!(hit_live, "hard landing still releases whole crate to live beams");
    let reloaded = World::load(&fast.save()).expect("loads fast-game world");
    assert_eq!(state_hash(&reloaded), state_hash(&fast));
}

#[test]
fn one_hash_on_every_thread_count_in_air() {
    let hashes: Vec<u64> = [1u32, 2, 8]
        .iter()
        .map(|&threads| {
            let mut cmds = vec![
                planet(600_000.0),
                cmd(CMD_SET_AIR, 0, 0, &[1.2, 8500.0, 4.0, 0.0, 0.0, 340.0]),
            ];
            for k in 0..6 {
                let at = Vec3::new(4.0 * k as Real, 2000.0 + 5.0 * k as Real, 0.0);
                cmds.extend(cube(k, at));
                cmds.push(cmd(CMD_ADD_AERO_ELEMENT, 1, 0, &[1.0, 1.0, 0.0, 1.0, 1.0]));
                let n0 = k * NODES;
                cmds.extend((0..NODES).map(|n| cmd(CMD_ADD_AERO_NODE, k, n0 + n, &[1.0])));
                cmds.push(cmd(CMD_SET_AERO_FRAME, k, n0, &[(n0 + 2) as Real, (n0 + 1) as Real, u32::MAX as Real]));
            }
            cmds.push(sleeping(4));
            let mut w = parts::world_of(&cmds);
            for k in 0..6 {
                let at = Vec3::new(4.0 * k as Real, 2000.0 + 5.0 * k as Real, 0.0);
                launch(&mut w, k, at, Vec3::new(0.0, -30.0, 0.0), Vec3::ZERO);
            }
            w.threads = threads;
            let mut rested = 0;
            for _ in 0..180 {
                step(&mut w);
                rested += (0..6).filter(|&k| asleep(&w, k)).count();
            }
            assert!(rested > 0);
            state_hash(&w)
        })
        .collect();
    assert!(hashes.iter().all(|&h| h == hashes[0]), "{hashes:x?}");
}

// ---- craft with joints (phase 40.3) ----------------------------------------------------------------

/// Two cubes hinged along a shared bottom edge, `at` the first one's middle: joint 0, limits ±2 rad.
fn hinged(at: Vec3) -> Vec<Command> {
    let mut out = cube(0, at);
    out.extend(cube(1, at + Vec3::new(1.0, 0.0, 0.0)));
    let m = NODES as Real;
    out.push(cmd(CMD_ADD_JOINT, 1, NODES, &[5.0, m + 4.0, 0.0, m + 1.0, -2.0, 2.0]));
    out
}

fn hinged_aloft(mode: u32) -> World {
    let mut cmds = vec![planet(600_000.0)];
    cmds.extend(hinged(Vec3::new(0.0, 100_000.0, 0.0)));
    cmds.push(sleeping(mode));
    parts::world_of(&cmds)
}

/// The same craft 30 m over flat ground.
fn hinged_drop(mode: u32) -> World {
    let mut cmds = vec![planet(600_000.0), cmd(CMD_SET_TERRAIN, 2, 2, &[-100.0, -100.0, 200.0, 0.8])];
    cmds.extend(hinged(Vec3::new(0.0, 30.6, 0.0)));
    cmds.push(sleeping(mode));
    parts::world_of(&cmds)
}

fn both_asleep(w: &World) -> bool {
    asleep(w, 0) && asleep(w, 1)
}

fn both_awake(w: &World) -> bool {
    !asleep(w, 0) && !asleep(w, 1)
}

/// Steps until both sides of the hinge rest.
fn until_both_asleep(w: &mut World) {
    for _ in 0..400 {
        step(w);
        check_switches(w);
        if both_asleep(w) {
            return;
        }
    }
    panic!("never fell asleep");
}

#[test]
fn a_hinged_craft_rests_in_a_vacuum_coast_as_one_body_a_side() {
    for mode in [3, 4] {
        let mut w = hinged_aloft(mode);
        until_both_asleep(&mut w);
        assert!(w.node_body[0] != NO_BODY && w.node_body[NODES as usize] != NO_BODY);
        assert_ne!(w.node_body[0], w.node_body[NODES as usize], "each side its own body");
        for _ in 0..600 {
            step(&mut w);
            assert!(both_asleep(&w), "and never wakes");
        }
    }
    let mut w = hinged_aloft(2);
    for _ in 0..400 {
        step(&mut w);
        assert!(both_awake(&w), "mode 2 keeps it awake");
    }
}

#[test]
fn a_drive_wakes_both_sides_and_folds_as_on_a_live_craft() {
    let mut w = hinged_aloft(3);
    let mut live = hinged_aloft(2);
    until_both_asleep(&mut w);
    let drive = cmd(CMD_SET_JOINT_TARGET, 0, 1, &[1.0, 1.0, 5000.0]);
    apply(&mut w, &[drive]);
    apply(&mut live, &[drive]);
    for s in 0..652 {
        step(&mut w);
        step(&mut live);
        check_switches(&w);
        if (1..50).contains(&s) {
            assert!(both_awake(&w), "both sides wake as it starts to move, and stay awake (step {s})");
        }
    }
    let (a, b) = (w.joint_angle[0], live.joint_angle[0]);
    println!("angle {a} rested, {b} live");
    assert!((a - 1.0).abs() < 0.01 && (a - b).abs() < 1e-3);
    assert!(both_asleep(&w), "rests again, folded");
}

#[test]
fn a_touch_or_an_engine_on_one_side_of_a_hinge_wakes_both_on_that_step() {
    let mut w = hinged_aloft(3);
    until_both_asleep(&mut w);
    // Cube 1's thrusters only.
    apply(&mut w, &(4..8).map(|t| cmd(CMD_SET_THROTTLE, t, 0, &[1.0])).collect::<Vec<_>>());
    step(&mut w);
    assert!(both_awake(&w), "the engine wakes both sides");

    // A third cube comes at cube 1 from the side away from cube 0, which rests out of its reach.
    let at = Vec3::new(0.0, 100_000.0, 0.0);
    let mut cmds = vec![planet(600_000.0)];
    cmds.extend(hinged(at));
    let other = at + Vec3::new(20.0, 0.0, 0.0);
    cmds.extend(cube(2, other));
    cmds.extend(collide_flags(false, 0, 3 * NODES));
    cmds.extend(collide_flags(true, 0, 3 * BEAMS));
    cmds.push(sleeping(3));
    let mut w = parts::world_of(&cmds);
    launch(&mut w, 2, other, Vec3::new(-8.0, 0.0, 0.0), Vec3::ZERO);
    let mut rested = false;
    for _ in 0..200 {
        let before = both_asleep(&w);
        rested |= before && asleep(&w, 2);
        step(&mut w);
        if rested && before && !both_asleep(&w) {
            assert!(both_awake(&w), "the touch wakes both sides");
            return;
        }
    }
    panic!("never touched (rested: {rested})");
}

#[test]
fn a_hinged_craft_is_awake_before_it_lands_and_stays_so_on_the_ground() {
    let run = |mode: u32| {
        let mut w = hinged_drop(mode);
        let (mut rested, mut landed) = (false, 0);
        for s in 1..500 {
            let before = both_asleep(&w);
            step(&mut w);
            if landed == 0 && w.sleep.near.iter().any(|&n| n) {
                (rested, landed) = (before, s);
            }
            // A bounce is a short coast, too short to rest in.
            assert!(landed == 0 || both_awake(&w), "no side sleeps once it is down");
        }
        let broken: Vec<u32> = (0..2 * BEAMS).filter(|&k| w.beam_flags[k as usize] & beam_core::world::BEAM_BROKEN != 0).collect();
        (rested, landed, broken, com(&w, &(0..2 * NODES).collect::<Vec<_>>()).0)
    };
    let (live, rest) = (run(2), run(3));
    println!("live {live:?}\nrested {rest:?}");
    assert!(rest.0 && !live.0, "only mode 3 rests on the way down");
    assert_eq!((rest.1, &rest.2), (live.1, &live.2), "same touchdown step and broken beams");
    assert!((rest.3 - live.3).length() < 0.02);
}

#[test]
fn a_hinged_craft_never_rests_in_air_and_wakes_on_entering_it() {
    for mode in [3, 4] {
        // Falls from 160 km at 2 km/s; air begins at about 119 km.
        let at = Vec3::new(0.0, 160_000.0, 0.0);
        let mut cmds = vec![planet(600_000.0), cmd(CMD_SET_AIR, 0, 0, &[1.2, 8500.0, 0.0, 0.0, 0.0, 340.0])];
        cmds.extend(hinged(at));
        cmds.push(cmd(CMD_ADD_AERO_ELEMENT, 1, 0, &[1.0, 1.0, 0.0, 1.0, 1.0]));
        cmds.extend((0..NODES).map(|n| cmd(CMD_ADD_AERO_NODE, 0, n, &[1.0])));
        cmds.push(cmd(CMD_SET_AERO_FRAME, 0, 0, &[2.0, 1.0, u32::MAX as Real]));
        cmds.push(sleeping(mode));
        let mut w = parts::world_of(&cmds);
        for k in 0..2 {
            launch(&mut w, k, at, Vec3::new(0.0, -2000.0, 0.0), Vec3::ZERO);
        }
        let (mut above, mut woke_at) = (0, None);
        for _ in 0..1500 {
            let before = both_asleep(&w);
            step(&mut w);
            let h = com(&w, &(0..NODES).collect::<Vec<_>>()).0.y;
            above += both_asleep(&w) as u32;
            if before && !both_asleep(&w) {
                assert!(both_awake(&w), "wakes whole");
                woke_at = Some(h);
            }
            assert!(h >= 118_000.0 || both_awake(&w), "mode {mode} asleep in air at {h}");
        }
        println!("mode {mode}: rested {above} steps, woke at {woke_at:?}");
        assert!(above > 300 && woke_at.is_some_and(|h| (110_000.0..130_000.0).contains(&h)));
    }
}

/// Saved on every step from mid-coast to past the touchdown: the flag that lets a joint rest is
/// neither saved nor hashed, so a loaded world must work it out again before anything reads it.
#[test]
fn a_save_of_a_resting_hinged_craft_goes_on_to_the_same_hash() {
    let mut w = hinged_drop(3);
    let (mut saves, mut rested) = (Vec::new(), 0);
    for s in 0..220 {
        if s >= 60 {
            rested += both_asleep(&w) as u32;
            saves.push((s, w.save()));
        }
        step(&mut w);
    }
    assert!(rested > 60 && both_awake(&w), "rested {rested} steps");
    for (s, bytes) in saves {
        let mut back = World::load(&bytes).expect("loads");
        for _ in s..220 {
            step(&mut back);
        }
        assert_eq!(state_hash(&back), state_hash(&w), "saved at step {s}");
    }
}

#[test]
fn one_hash_on_every_thread_count_with_a_hinge() {
    let hashes: Vec<u64> = [1u32, 2, 8]
        .iter()
        .map(|&threads| {
            let mut cmds = vec![planet(600_000.0), cmd(CMD_SET_TERRAIN, 2, 2, &[-100.0, -100.0, 200.0, 0.8])];
            cmds.extend(hinged(Vec3::new(0.0, 30.6, 0.0)));
            for k in 2..6 {
                cmds.extend(cube(k, Vec3::new(4.0 * k as Real, 20.6 + 5.0 * k as Real, 0.0)));
            }
            cmds.push(sleeping(3));
            let mut w = parts::world_of(&cmds);
            w.threads = threads;
            let mut rested = 0;
            for _ in 0..400 {
                step(&mut w);
                rested += both_asleep(&w) as u32;
            }
            assert!(rested > 0);
            state_hash(&w)
        })
        .collect();
    assert!(hashes.iter().all(|&h| h == hashes[0]), "{hashes:x?}");
}
