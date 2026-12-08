//! Plan 024, phase 24.1: the game hooks. Impacts (kind 13) and splashes (kind 14) with their side
//! tables, and contact ended (kind 15). The tables are read off only: no floor moves the hash, and
//! the events and tables are the same on 1 and 8 threads. Run with `--nocapture` to see the
//! measured numbers.

use beam_core::event::{Event, EVENT_CONTACT_BEGAN, EVENT_CONTACT_ENDED, EVENT_IMPACT, EVENT_SPLASH};
use beam_core::hooks::{Impact, Splash, GROUND};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{gravity_at, state_hash, step};
use beam_core::terrain::Terrain;
use beam_core::world::{BeamSpec, World};
use beam_core::STEP_SECONDS;

const NONE: u32 = u32::MAX;

fn flat_world() -> World {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -100.0, -100.0, 200.0, 0.5));
    w
}

fn kinds(w: &World, kind: u32) -> Vec<Event> {
    w.events.iter().filter(|e| e.kind == kind).copied().collect()
}

/// A lone 2 kg node dropped from 1.5 m onto flat ground. The ground stops it over two steps (its
/// recovery speed is capped), so the landing gives one impact on each of those steps, never two on
/// one step, and each impulse is that step's momentum change less gravity's `m g Δt`, within 1%.
/// Resting afterwards gives none (the closing speed is under the 1 m/s floor).
#[test]
fn a_drop_gives_one_impact_equal_to_the_momentum_change() {
    let mut w = flat_world();
    let mass: Real = 2.0;
    let n = w.add_node(Vec3::new(0.0, 1.5, 0.0), 1.0 / mass, 0.1).index;
    let g = gravity_at(Vec3::ZERO).y;
    let mut found = Vec::new();
    for s in 0..240u32 {
        let v0 = w.vel[n as usize].y;
        step(&mut w);
        let v1 = w.vel[n as usize].y;
        let ev = kinds(&w, EVENT_IMPACT);
        assert_eq!(ev.len(), w.hooks.impacts.len(), "one event per row");
        if !ev.is_empty() {
            let dp = mass * (v1 - v0) - mass * g * STEP_SECONDS;
            found.push((s, ev[0], w.hooks.impacts[0], dp, v0));
        }
    }
    for (s, e, imp, dp, v0) in &found {
        println!("step {s}: impulse {:.5} N s, momentum change {dp:.5}, speed {:.3} (v0 {v0:.3}), contacts {}", e.value, imp.speed, imp.contacts);
    }
    assert!(!found.is_empty() && found.len() <= 3, "the landing gives a few impacts: {}", found.len());
    for (k, &(s, e, imp, dp, v0)) in found.iter().enumerate() {
        assert_eq!(s, found[0].0 + k as u32, "impacts on consecutive steps only");
        assert_eq!(e.index, 0);
        assert_eq!(e.value, imp.impulse);
        assert_eq!(imp.vessel_b, GROUND);
        assert_eq!(imp.node_a, n);
        assert_eq!(imp.contacts, 1);
        assert!(imp.speed >= 1.0 && (imp.speed - (-v0)).abs() < 0.01, "closing speed {} against {}", imp.speed, -v0);
        assert!((imp.impulse - dp).abs() <= 0.01 * dp.abs(), "impulse {} against momentum change {dp}", imp.impulse);
        assert!(imp.point.y.abs() < 0.2, "the place is on the ground: {:?}", imp.point);
    }
    let total: Real = found.iter().map(|f| f.2.impulse).sum();
    println!("landing: {} impacts, {total:.4} N s in all against {:.4} N s of speed lost", found.len(), mass * -found[0].4);
    assert_eq!(w.hooks.overflow, 0);
}

/// A 1 m lattice cube of eight 1 kg nodes landing flat: one row (one vessel against the ground),
/// summing the four bottom contacts.
#[test]
fn a_landing_cube_gives_one_row() {
    let mut w = flat_world();
    let mut nodes = Vec::new();
    for k in 0..8u32 {
        let s = |bit: u32| if k & bit != 0 { 0.5 } else { -0.5 };
        nodes.push(w.add_node(Vec3::new(s(1), 1.6 + s(2), s(4)), 1.0, 0.1).index);
    }
    for i in 0..8 {
        for j in i + 1..8 {
            let rest = (w.pos[nodes[j] as usize] - w.pos[nodes[i] as usize]).length();
            w.add_beam(nodes[i], nodes[j], BeamSpec { rest, compliance: 1e-7, damping: 0.0, yield_strain: 1e9, break_strain: 1e9 });
        }
    }
    let mut rows = Vec::new();
    for s in 0..240 {
        step(&mut w);
        for imp in &w.hooks.impacts {
            rows.push((s, *imp));
        }
    }
    for (s, imp) in &rows {
        println!("cube step {s}: impulse {:.4} N s over {} contacts, speed {:.3}", imp.impulse, imp.contacts, imp.speed);
    }
    assert!(!rows.is_empty(), "the cube landed with an impact");
    let first = rows[0].0;
    assert_eq!(rows.iter().filter(|r| r.0 == first).count(), 1, "one row on the landing step");
    assert!(rows[0].1.contacts >= 4, "the four bottom corners summed into it");
    assert!(rows.iter().all(|r| r.0 < first + 10), "no impacts once resting");
}

/// A sealed 8-gon pontoon (1000 kg, 1.2 m high) dropped from 3 m into still water: its bottom
/// nodes cross going in on one step, giving entering splashes, and none leaving while it floats.
#[test]
fn a_dropped_pontoon_splashes_in() {
    let mut w = pontoon(3.0);
    let mut log: Vec<(u32, Splash)> = Vec::new();
    for s in 0..600 {
        step(&mut w);
        let ev = kinds(&w, EVENT_SPLASH);
        assert_eq!(ev.len(), w.hooks.splashes.len());
        for (k, e) in ev.iter().enumerate() {
            assert_eq!(e.index as usize, k);
            assert_eq!(e.value, w.hooks.splashes[k].speed);
        }
        for sp in &w.hooks.splashes {
            log.push((s, *sp));
        }
    }
    for (s, sp) in &log {
        println!("step {s}: vessel {} node {} nodes {} entering {} speed {:.3} at {:?}", sp.vessel, sp.node, sp.nodes, sp.entering, sp.speed, sp.point);
    }
    let entering: Vec<_> = log.iter().filter(|x| x.1.entering == 1).collect();
    assert!(!entering.is_empty(), "the pontoon splashed in");
    let first = entering[0];
    assert!(first.1.speed > 5.0, "entering fast: {}", first.1.speed);
    assert!(first.1.point.y.abs() < 0.5, "at the surface: {:?}", first.1.point);
    assert!(log.iter().all(|x| x.1.speed.abs() >= 1.0), "every splash passed the floor");
}

fn pontoon(y0: Real) -> World {
    use beam_core::command::{apply_commands, Command, CMD_SET_WATER, REJECTED};
    use beam_core::maths::TAU;
    let mut w = World::new();
    let mut r = Vec::new();
    apply_commands(&mut w, &[Command { kind: CMD_SET_WATER, a: 0, b: 0, reserved: 0, f: [0.0, 1025.0, 0.0, 0.0, 0.0, 0.0] }], &mut r);
    assert!(r.iter().all(|&x| x != REJECTED));
    const N: usize = 8;
    let m = 1000.0 / (2 * N) as Real;
    let a_wp = 0.5 * N as Real * (TAU / N as Real).sin();
    let pos = |ring: usize, j: usize| {
        let a = TAU * j as Real / N as Real;
        Vec3::new(a.cos(), y0 + 1.2 * ring as Real, a.sin())
    };
    let bottom: Vec<u32> = (0..N).map(|j| w.add_node(pos(0, j), 1.0 / m, 0.1).index).collect();
    let top: Vec<u32> = (0..N).map(|j| w.add_node(pos(1, j), 1.0 / m, 0.1).index).collect();
    let comp = w.add_compartment(a_wp * 1.2).unwrap();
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
            w.add_beam(all[i], all[j], BeamSpec { rest, compliance: rest / 2e8, damping: 5000.0, yield_strain: 1e9, break_strain: 1e9 });
        }
    }
    w
}

/// Two single-node craft, each its own root segment, pushed into each other and then apart:
/// contact began, later contact ended, naming the same pair.
#[test]
fn two_craft_touch_then_part() {
    let mut w = World::new();
    let a = w.add_node(Vec3::new(0.0, 50.0, 0.0), 1.0, 0.3).index;
    let b = w.add_node(Vec3::new(1.0, 50.0, 0.0), 1.0, 0.3).index;
    for (i, n) in [a, b].into_iter().enumerate() {
        let s = w.add_segment(NONE, 0, 0.01, 1e-5).unwrap();
        assert_eq!(s, i as u32);
        assert!(w.assign_node_segment(n, s));
    }
    assert!(w.set_collide(false, 0, &[0b11]));
    w.vel[a as usize] = Vec3::new(1.0, 0.0, 0.0);
    w.vel[b as usize] = Vec3::new(-1.0, 0.0, 0.0);
    let (mut began, mut ended) = (Vec::new(), Vec::new());
    for s in 0..180u32 {
        if s == 30 {
            w.vel[a as usize].x -= 3.0;
            w.vel[b as usize].x += 3.0;
        }
        step(&mut w);
        for e in kinds(&w, EVENT_CONTACT_BEGAN) {
            began.push((s, e));
        }
        for e in kinds(&w, EVENT_CONTACT_ENDED) {
            ended.push((s, e));
        }
    }
    println!("began {began:?}\nended {ended:?}");
    assert_eq!(began.len(), 1, "one began");
    assert_eq!(ended.len(), 1, "one ended");
    assert!(ended[0].0 > began[0].0);
    assert_eq!((ended[0].1.index, ended[0].1.value), (began[0].1.index, began[0].1.value), "the same pair");
}

/// The drop with every floor changed (and with impacts and splashes filtered out entirely) ends on
/// the same hash, step for step.
#[test]
fn floors_never_move_the_hash() {
    let run = |floors: Option<(Real, Real, Real)>| {
        let mut w = pontoon(3.0);
        w.terrain = Some(Terrain::flat(2, 2, -100.0, -100.0, 200.0, 0.5));
        w.terrain.as_mut().unwrap().heights = vec![-1.5; 4];
        if let Some((s, i, sp)) = floors {
            w.hooks.impact_speed = s;
            w.hooks.impact_impulse = i;
            w.hooks.splash_speed = sp;
        }
        let mut hashes = Vec::new();
        let mut events = 0;
        for _ in 0..300 {
            step(&mut w);
            events += w.hooks.impacts.len() + w.hooks.splashes.len();
            hashes.push(state_hash(&w));
        }
        (hashes, events)
    };
    let (base, n0) = run(None);
    let (none, n1) = run(Some((1e9, 1e9, 1e9)));
    let (all, n2) = run(Some((0.0, 0.0, 0.0)));
    println!("rows: default {n0}, none {n1}, all {n2}");
    assert_eq!(n1, 0);
    assert!(n2 >= n0 && n0 > 0);
    assert_eq!(base, none, "high floors moved the hash");
    assert_eq!(base, all, "zero floors moved the hash");
}

/// The pontoon landing on a shallow sea floor and two craft meeting give the same events, impact
/// table and splash table on 1 and 8 threads.
#[test]
fn events_and_tables_match_on_one_and_eight_threads() {
    let run = |threads: u32| {
        let mut w = pontoon(3.0);
        w.terrain = Some(Terrain::flat(2, 2, -100.0, -100.0, 200.0, 0.5));
        w.terrain.as_mut().unwrap().heights = vec![-1.5; 4];
        let c = w.add_node(Vec3::new(1.2, 6.0, 0.0), 0.2, 0.3).index;
        let s = w.add_segment(NONE, 0, 0.01, 1e-5).unwrap();
        for i in 0..16u32 {
            assert!(w.assign_node_segment(i, s));
        }
        let s2 = w.add_segment(NONE, 0, 0.01, 1e-5).unwrap();
        assert!(w.assign_node_segment(c, s2));
        assert!(w.set_collide(false, 0, &[0x1_ffff]));
        w.threads = threads;
        let mut log: Vec<(Vec<Event>, Vec<Impact>, Vec<Splash>)> = Vec::new();
        for _ in 0..360 {
            step(&mut w);
            log.push((w.events.clone(), w.hooks.impacts.clone(), w.hooks.splashes.clone()));
        }
        (log, state_hash(&w))
    };
    let (one, h1) = run(1);
    let (eight, h8) = run(8);
    let count = |k: u32| one.iter().map(|x| x.0.iter().filter(|e| e.kind == k).count()).sum::<usize>();
    println!("impacts {}, splashes {}, began {}, ended {}", count(EVENT_IMPACT), count(EVENT_SPLASH), count(EVENT_CONTACT_BEGAN), count(EVENT_CONTACT_ENDED));
    assert!(count(EVENT_IMPACT) > 0 && count(EVENT_SPLASH) > 0);
    assert_eq!(h1, h8);
    for (s, (a, b)) in one.iter().zip(&eight).enumerate() {
        assert_eq!(a.0.len(), b.0.len(), "step {s}: event count");
        for (x, y) in a.0.iter().zip(&b.0) {
            assert_eq!((x.kind, x.index, x.step, x.value.to_bits()), (y.kind, y.index, y.step, y.value.to_bits()), "step {s}");
        }
        assert_eq!(a.1, b.1, "step {s}: impacts");
        assert_eq!(a.2, b.2, "step {s}: splashes");
    }
}
