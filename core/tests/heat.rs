//! Heat in the engine (plan 035, phases 35.1 and 35.2): heat moves as the textbook says, a hot
//! loaded beam parts where its table predicts, live, rigid and parked crafts all notice, and a
//! world that never asked for heat is untouched. Draft strength numbers.

#[path = "support/parts.rs"]
mod parts;
#[path = "support/truss.rs"]
mod truss;

use beam_core::command::*;
use beam_core::event::{EVENT_BREAK, EVENT_MELTED, EVENT_PARK, EVENT_UNPARK, EVENT_YIELD};
use beam_core::heat::{MATERIAL_KEEPS_LOSS, WAKE_HEAT};
use beam_core::park::NODE_PARKED;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step, total_energy};
use beam_core::world::{BeamSpec, World, BEAM_BROKEN};
use parts::{apply, cmd, place, rock, world_of, Counts, TANK, UPRIGHT};

const G: Real = 9.81;
const STEEL: &[(Real, Real)] = &[(673.0, 1.0), (773.0, 0.78), (873.0, 0.47), (973.0, 0.23), (1073.0, 0.11), (1173.0, 0.06), (1273.0, 0.04), (1473.0, 0.0)];
const ALUMINIUM: &[(Real, Real)] = &[(293.0, 1.0), (373.0, 0.95), (423.0, 0.91), (473.0, 0.79), (523.0, 0.55), (573.0, 0.31), (623.0, 0.10), (823.0, 0.0)];
/// Air K, sky K, W/(m²·K), emissivity, water K.
const EARTH: [Real; 5] = [288.0, 288.0, 10.0, 0.85, 288.0];
const SEALED: [Real; 5] = [288.0, 288.0, 0.0, 0.0, 288.0];

/// Switches heat on with one material, W/(m·K).
fn heat(w: &mut World, around: [Real; 5], conductivity: Real, table: &[(Real, Real)], flags: u32) {
    let mut c = vec![cmd(CMD_SET_HEAT, 1, 0, &around), cmd(CMD_SET_HEAT_MATERIAL, 0, flags, &[conductivity])];
    c.extend(table.iter().map(|&(t, s)| cmd(CMD_ADD_HEAT_POINT, 0, 0, &[t, s])));
    apply(w, &c);
}

/// Every node gets `capacity` J/K and `area` m², every beam material 0 over `section` m².
fn all(w: &mut World, capacity: Real, area: Real, section: Real) {
    let nodes = (0..w.pos.len() as u32).map(|i| cmd(CMD_SET_NODE_HEAT, i, 0, &[capacity, area]));
    let beams = (0..w.beam_a.len() as u32).map(|k| cmd(CMD_SET_BEAM_HEAT, k, 0, &[section]));
    let c: Vec<Command> = nodes.chain(beams).collect();
    apply(w, &c);
}

fn warm(w: &mut World, i: u32, kelvin: Real) {
    apply(w, &[cmd(CMD_SET_TEMPERATURE, i, 0, &[kelvin])]);
}

/// A row of `n` pinned nodes `gap` apart along x.
fn bar(n: usize, gap: Real) -> World {
    let mut w = World::new();
    for i in 0..n {
        w.add_node(Vec3::new(i as Real * gap, 10.0, 0.0), 0.0, 0.01);
    }
    for i in 1..n {
        w.add_beam(i as u32 - 1, i as u32, BeamSpec { rest: gap, compliance: 1e-6, damping: 0.0, yield_strain: 0.01, break_strain: 0.1 });
    }
    w
}

fn run(w: &mut World, seconds: u32) {
    for _ in 0..seconds * 60 {
        step(w);
    }
}

fn joules(w: &World) -> Real {
    w.heat.temp.iter().zip(&w.heat.capacity).map(|(t, c)| t * c).sum()
}

#[test]
fn insulated_bar_keeps_its_heat() {
    let mut w = bar(40, 0.05);
    heat(&mut w, SEALED, 170.0, &[], 0);
    all(&mut w, 0.135 * 900.0, 0.1, 1e-3);
    for i in 0..10 {
        warm(&mut w, i, 900.0);
    }
    let before = joules(&w);
    run(&mut w, 600);
    let change = joules(&w) / before - 1.0;
    assert!(change.abs() < 1e-9, "heat changed by {change:e}");
    assert!(w.temperature(12) > 400.0, "heat did not move: {}", w.temperature(12));
}

/// One end held hot: the temperature share at distance x is erfc(x / 2 sqrt(D t)).
#[test]
fn heated_end_follows_the_textbook_curve() {
    let gap = 0.02;
    let mut w = bar(100, gap);
    heat(&mut w, SEALED, 170.0, &[], 0);
    all(&mut w, 2700.0 * 1e-3 * gap * 900.0, 0.0, 1e-3);
    apply(&mut w, &[cmd(CMD_SET_NODE_HEAT, 0, 0, &[1e15, 0.0])]);
    warm(&mut w, 0, 788.0);
    run(&mut w, 600);
    let reach = 2.0 * (170.0 / (2700.0 * 900.0) * 600.0 as Real).sqrt();
    for (z, want) in [(0.25, 0.723674), (0.5, 0.479500), (1.0, 0.157299)] {
        let at = z * reach / gap;
        let (i, f) = (at as u32, at - at.floor());
        let got = (w.temperature(i) * (1.0 - f) + w.temperature(i + 1) * f - 288.0) / 500.0;
        println!("z {z}: {got:.4} want {want:.4}");
        assert!((got - want).abs() < 0.02, "z {z}: {got} want {want}");
    }
}

/// A plate lit on one side and radiating from both settles where emission matches the light.
#[test]
fn lit_plate_settles_at_its_balance_temperature() {
    for light in [1361.0, 34_000.0, 136_100.0] {
        let mut w = bar(2, 1.0);
        apply(&mut w, &[cmd(CMD_SET_AIR, 0, 0, &[0.0, 8500.0, 0.0, 0.0, 0.0, 340.0])]);
        // Space here is 288 K, so the balance is against that.
        heat(&mut w, [288.0, 288.0, 10.0, 1.0, 288.0], 170.0, &[], 0);
        all(&mut w, 5.4 * 900.0, 2.0, 0.0);
        apply(&mut w, &[cmd(CMD_SET_HEAT_POWER, 0, 0, &[light]), cmd(CMD_SET_HEAT_POWER, 1, 0, &[light])]);
        run(&mut w, 3600);
        let s: Real = 288.0 * 288.0;
        let want = (light / (2.0 * 5.670374419e-8) + s * s).sqrt().sqrt();
        println!("{light} W/m2: {:.1} K want {want:.1}", w.temperature(0));
        assert!((w.temperature(0) / want - 1.0).abs() < 0.01);
    }
}

#[test]
fn hot_bar_cools_faster_in_water_and_leaves_the_list() {
    let mut left = Vec::new();
    for sea in [-100.0, 100.0] {
        let mut w = bar(5, 0.5);
        apply(&mut w, &[cmd(CMD_SET_WATER, 1, 0, &[sea, 1000.0])]);
        heat(&mut w, EARTH, 45.0, STEEL, 0);
        all(&mut w, 490.0, 0.1, 1e-4);
        for i in 0..5 {
            warm(&mut w, i, 900.0);
        }
        run(&mut w, 60);
        left.push(w.temperature(2));
        run(&mut w, 3600);
        assert_eq!(w.heat.hot.len(), 0, "still on the list at {} K", w.temperature(2));
        assert_eq!(w.hot_yield(0), 0.01, "cold strength came back");
    }
    println!("after a minute: air {:.0} K, water {:.0} K", left[0], left[1]);
    assert!(left[1] < 300.0 && left[0] > 600.0, "{left:?}");
}

/// Nothing announces hot air to a cold craft: the sweep finds it.
#[test]
fn cold_bar_in_hot_air_warms_up() {
    let mut w = bar(5, 0.5);
    heat(&mut w, EARTH, 45.0, STEEL, 0);
    all(&mut w, 490.0, 0.1, 1e-4);
    run(&mut w, 2);
    assert!(w.heat.hot.is_empty());
    apply(&mut w, &[cmd(CMD_SET_HEAT, 1, 0, &[737.0, 737.0, 100.0, 0.85, 288.0])]);
    run(&mut w, 600);
    assert!((w.temperature(2) - 737.0).abs() < 2.0, "{}", w.temperature(2));
}

struct Hang {
    yielded: Real,
    parted: Real,
    hash: u64,
}

/// A weight of `share` of the cold yield force on one beam, warmed at 5 K/s.
fn hang(table: &[(Real, Real)], share: Real) -> Hang {
    let (ea, mass) = (4e5, 100.0);
    let mut w = World::new();
    w.add_node(Vec3::ZERO, 0.0, 0.01);
    w.add_node(Vec3::new(0.0, -1.0 - mass * G / ea, 0.0), 1.0 / mass, 0.01);
    w.add_beam(0, 1, BeamSpec { rest: 1.0, compliance: 1.0 / ea, damping: 2000.0, yield_strain: mass * G / (ea * share), break_strain: 0.1 });
    heat(&mut w, SEALED, 0.0, table, 0);
    all(&mut w, 1000.0, 0.0, 0.0);
    apply(&mut w, &[cmd(CMD_SET_HEAT_POWER, 0, 0, &[5000.0]), cmd(CMD_SET_HEAT_POWER, 1, 0, &[5000.0])]);
    let mut yielded = 0.0;
    loop {
        step(&mut w);
        for e in &w.events {
            if e.kind == EVENT_YIELD && yielded == 0.0 {
                yielded = w.temperature(1);
            }
            if e.kind == EVENT_BREAK {
                return Hang { yielded, parted: w.temperature(1), hash: state_hash(&w) };
            }
        }
        assert!(w.temperature(1) < 2000.0, "never parted");
    }
}

#[test]
fn loaded_beam_parts_where_its_table_says() {
    for (name, table) in [("steel", STEEL), ("aluminium", ALUMINIUM)] {
        for share in [0.7, 0.5, 0.2] {
            let p = table.windows(2).find(|p| p[1].1 < share).unwrap();
            let want = p[0].0 + (p[0].1 - share) / (p[0].1 - p[1].1) * (p[1].0 - p[0].0);
            let got = hang(table, share);
            println!("{name} load {share}: yields {:.0} K, parts {:.0} K, table {want:.0} K", got.yielded, got.parted);
            assert!(got.yielded > 0.0 && got.yielded <= got.parted);
            // It starts to give where the table says, then draws out before it parts.
            assert!((got.yielded / want - 1.0).abs() < 0.02);
            assert!((got.parted / want - 1.0).abs() < 0.1);
            assert_eq!(got.hash, hang(table, share).hash, "repeat run differs");
        }
    }
}

/// A live cantilever under a tip load, heated near its root: it sags, then breaks, and gains no
/// energy on the way. The same truss with no burner stands still.
#[test]
fn heated_truss_sags_then_breaks_and_the_cold_one_stands() {
    let load = 200.0;
    for burner in [0.0, 12_000.0] {
        let mut spec = truss::TrussSpec::standard();
        spec.damping = 200.0;
        spec.tip_force = load;
        let mut w = truss::build(&spec);
        for k in 0..w.beam_a.len() {
            w.yield_strain[k] = 350e6 / 20e9;
            w.break_strain[k] = 0.1;
        }
        for _ in 0..30 * 60 {
            truss::apply_tip_load(&mut w, &spec);
            for i in 4..w.pos.len() {
                let v = w.vel[i];
                w.add_force(i as u32, v * -20.0);
            }
            step(&mut w);
        }
        let cold = truss::tip_deflection(&w, &spec);
        heat(&mut w, EARTH, 45.0, STEEL, 0);
        all(&mut w, 490.0, 0.1, 5e-5);
        for i in 4..12 {
            apply(&mut w, &[cmd(CMD_SET_HEAT_POWER, i, 0, &[burner])]);
        }
        let energy = |w: &World| total_energy(w) - load * truss::tip_deflection(w, &spec);
        let (mut lowest, mut gain, mut sag, mut first) = (energy(&w), 0.0 as Real, 0.0 as Real, None);
        for n in 0..60 * 60 {
            truss::apply_tip_load(&mut w, &spec);
            step(&mut w);
            if w.events.iter().any(|e| e.kind == EVENT_BREAK) {
                first = Some(n as Real / 60.0);
                break;
            }
            gain = gain.max(energy(&w) - lowest);
            lowest = lowest.min(energy(&w));
            sag = truss::tip_deflection(&w, &spec) - cold;
        }
        println!("burner {burner}: sag {sag:.4} m, first break {first:?} s, energy gain {gain:.2e} J");
        assert!(gain < 0.5, "energy rose by {gain}");
        if burner > 0.0 {
            assert!(first.is_some() && sag > 0.01);
        } else {
            assert!(first.is_none() && sag.abs() < 1e-3);
        }
    }
}

#[test]
fn melting_breaks_a_beam_once_and_kept_loss_stays() {
    let mut w = bar(3, 0.5);
    heat(&mut w, SEALED, 0.0, STEEL, MATERIAL_KEEPS_LOSS);
    all(&mut w, 490.0, 0.0, 0.0);
    warm(&mut w, 0, 1500.0);
    warm(&mut w, 2, 873.0);
    let mut seen = Vec::new();
    for _ in 0..60 {
        step(&mut w);
        seen.extend(w.events.iter().map(|e| (e.kind, e.index)));
    }
    assert_eq!(seen, [(EVENT_MELTED, 0), (EVENT_BREAK, 0)]);
    assert!((w.heat.share[1] - 0.47).abs() < 1e-9);
    warm(&mut w, 2, 300.0);
    run(&mut w, 1);
    assert!((w.heat.share[1] - 0.47).abs() < 1e-9, "a charred beam recovered");
}

/// One metal beam squashed far past its cold limit while hot: it does not break, and cooled it keeps
/// its new length and its strength comes back. The same squash cold breaks it, and so does more of it.
#[test]
fn hot_metal_crumples_and_keeps_its_shape() {
    let squash = |hot: Real, to: Real| {
        let mut w = World::new();
        w.add_node(Vec3::ZERO, 0.0, 0.01);
        w.add_node(Vec3::new(0.0, 1.0, 0.0), 0.1, 0.01);
        w.add_beam(0, 1, BeamSpec { rest: 1.0, compliance: 1e-6, damping: 200.0, yield_strain: 0.002, break_strain: 0.1 });
        heat(&mut w, SEALED, 0.0, STEEL, 0);
        all(&mut w, 1000.0, 0.0, 0.0);
        warm(&mut w, 0, hot);
        warm(&mut w, 1, hot);
        run(&mut w, 1);
        for n in 1..=120 {
            w.pos[1].y = 1.0 - (1.0 - to) * n as Real / 120.0;
            w.vel[1] = Vec3::ZERO;
            step(&mut w);
        }
        w
    };
    let broken = |w: &World| w.beam_flags[0] & BEAM_BROKEN != 0;
    assert!(broken(&squash(290.0, 0.75)), "cold metal took a quarter off");
    assert!(broken(&squash(1000.0, 0.5)), "hot metal took half off");
    let mut w = squash(1000.0, 0.75);
    assert!(!broken(&w), "hot metal snapped");
    warm(&mut w, 0, 290.0);
    warm(&mut w, 1, 290.0);
    run(&mut w, 20);
    assert!(!broken(&w), "snapped as it cooled");
    assert_eq!(w.hot_yield(0), 0.002);
    assert!((w.pos[1].y - 0.75).abs() < 0.01, "sprang back to {}", w.pos[1].y);
    assert!((w.heat.give[0] - 0.25).abs() < 0.01, "kept {}", w.heat.give[0]);
    for n in 1..=120 {
        w.pos[1].y = 0.75 - 0.15 * n as Real / 120.0;
        w.vel[1] = Vec3::ZERO;
        step(&mut w);
    }
    assert!(broken(&w), "never breaks again once cooled");
}

/// A bar lies across another. Once the lower one has melted away its nodes hold nothing up; a lower
/// one that lost its beam cold still does.
#[test]
fn melted_away_nodes_hold_nothing_up() {
    let drop = |melt: bool| {
        let mut w = World::new();
        let spec = BeamSpec { rest: 1.0, compliance: 1e-7, damping: 10.0, yield_strain: 0.01, break_strain: 0.1 };
        for (y, mass) in [(0.0, 0.0), (0.41, 0.1)] {
            let a = w.add_node(Vec3::new(0.0, y, 0.0), mass, 0.2);
            let b = w.add_node(Vec3::new(1.0, y, 0.0), mass, 0.2);
            w.add_beam(a.index, b.index, spec);
        }
        assert!(w.set_collide(false, 0, &[0b1111]));
        heat(&mut w, SEALED, 0.0, STEEL, 0);
        all(&mut w, 1000.0, 0.0, 0.0);
        run(&mut w, 1);
        assert!(w.pos[2].y > 0.35, "not resting: {}", w.pos[2].y);
        if melt {
            warm(&mut w, 0, 1500.0);
        } else {
            w.delete_beam(0);
        }
        run(&mut w, 1);
        w.pos[2].y
    };
    assert!(drop(false) > 0.35, "cold nodes let go");
    assert!(drop(true) < -1.0, "still held at {}", drop(true));
}

/// A tank stood on rock, settled for a minute in sleeping mode `mode`.
fn stack(mode: u32) -> World {
    let (mut c, mut n) = (rock(), Counts::default());
    let low = parts::records(TANK).iter().filter(|c| c.kind == CMD_ADD_NODE).map(|c| c.f[1]).fold(Real::MAX, Real::min);
    place(&mut c, TANK, &mut n, UPRIGHT, Vec3::new(0.0, 0.1 - low, 0.0));
    c.push(cmd(CMD_SET_SLEEPING, mode, 0, &[]));
    let mut w = world_of(&c);
    run(&mut w, 60);
    heat(&mut w, SEALED, 45.0, STEEL, 0);
    let c: Vec<Command> = (0..w.pos.len() as u32).map(|i| cmd(CMD_SET_NODE_HEAT, i, 0, &[490.0 / w.inv_mass[i as usize].max(1e-3), 0.0])).collect();
    apply(&mut w, &c);
    let c: Vec<Command> = (0..w.beam_a.len() as u32).map(|k| cmd(CMD_SET_BEAM_HEAT, k, 0, &[1e-4])).collect();
    apply(&mut w, &c);
    w
}

fn resting(w: &World) -> bool {
    w.node_flags.iter().any(|f| f & NODE_PARKED != 0) || w.sleep.asleep.iter().any(|&a| a != 0)
}

/// The same craft live, asleep as a rigid body and parked: warmed alike, each fails by itself, at
/// nearly the same time.
#[test]
fn live_rigid_and_parked_crafts_fail_together() {
    let mut steps = Vec::new();
    for mode in [0, 1, 2] {
        let mut w = stack(mode);
        assert_eq!(resting(&w), mode != 0, "mode {mode}");
        let c: Vec<Command> = (0..w.pos.len() as u32).map(|i| cmd(CMD_SET_HEAT_POWER, i, 0, &[w.heat.capacity[i as usize] * 20.0])).collect();
        apply(&mut w, &c);
        let (mut first, mut woke) = (None, None);
        for n in 0..60 * 70 {
            step(&mut w);
            woke = woke.or((!resting(&w)).then_some(n));
            if w.events.iter().any(|e| matches!(e.kind, EVENT_YIELD | EVENT_BREAK)) {
                first = Some(n);
                break;
            }
        }
        println!("mode {mode}: awake at step {woke:?}, first damage at step {first:?}, {:.0} K", w.temperature(0));
        steps.push(first.expect("never failed") as i64);
        run(&mut w, 20);
        assert!(w.beam_flags.iter().any(|f| f & BEAM_BROKEN != 0), "mode {mode} never broke");
    }
    let (lo, hi) = (*steps.iter().min().unwrap(), *steps.iter().max().unwrap());
    assert!(hi - lo <= 60, "failed {} steps apart: {steps:?}", hi - lo);
}

/// Warm but well inside its strength, a parked craft stays parked; warmed up to failing it wakes
/// for heat.
#[test]
fn a_hot_parked_craft_sleeps_until_it_must_not() {
    let mut w = stack(2);
    for i in 0..w.pos.len() as u32 {
        warm(&mut w, i, 800.0);
    }
    for _ in 0..60 * 30 {
        step(&mut w);
        assert!(w.events.iter().all(|e| !matches!(e.kind, EVENT_PARK | EVENT_UNPARK)), "woke at 800 K");
    }
    for i in 0..w.pos.len() as u32 {
        warm(&mut w, i, 1500.0);
    }
    let mut why = None;
    for _ in 0..12 {
        step(&mut w);
        why = why.or(w.events.iter().find(|e| e.kind == EVENT_UNPARK).map(|e| e.value));
    }
    assert_eq!(why, Some(WAKE_HEAT as Real));
}

/// Saved mid-burn and loaded, a world carries on to the same hash; so does another thread count.
#[test]
fn a_burning_save_carries_on() {
    let start = |threads: u32| {
        let mut w = stack(2);
        w.threads = threads;
        for i in 0..8 {
            let watts = w.heat.capacity[i as usize] * 60.0;
            apply(&mut w, &[cmd(CMD_SET_HEAT_POWER, i, 0, &[watts])]);
        }
        run(&mut w, 10);
        w
    };
    let mut a = start(1);
    let mut b = World::load(&a.save()).expect("loads");
    assert_eq!(state_hash(&a), state_hash(&b));
    run(&mut a, 20);
    run(&mut b, 20);
    assert_eq!(state_hash(&a), state_hash(&b), "loaded copy differs");
    for threads in [2, 8] {
        let mut t = start(threads);
        run(&mut t, 20);
        assert_eq!(state_hash(&a), state_hash(&t), "{threads} threads differ");
    }
}

/// Off until asked for, and in the hash from then.
#[test]
fn heat_is_outside_the_hash_until_used() {
    let mut a = bar(3, 0.5);
    let mut b = bar(3, 0.5);
    run(&mut a, 1);
    run(&mut b, 1);
    assert_eq!(state_hash(&a), state_hash(&b));
    heat(&mut b, EARTH, 45.0, STEEL, 0);
    assert_ne!(state_hash(&a), state_hash(&b));
    for bad in [
        cmd(CMD_SET_HEAT, 2, 0, &EARTH),
        cmd(CMD_SET_HEAT, 1, 0, &[0.0, 288.0, 10.0, 0.85, 288.0]),
        cmd(CMD_SET_HEAT_MATERIAL, 5, 0, &[45.0]),
        cmd(CMD_ADD_HEAT_POINT, 0, 0, &[500.0, 0.5]),
        cmd(CMD_SET_NODE_HEAT, 99, 0, &[1.0, 1.0]),
        cmd(CMD_SET_NODE_HEAT, 0, 0, &[-1.0, 1.0]),
        cmd(CMD_SET_BEAM_HEAT, 0, 7, &[1e-4]),
        cmd(CMD_SET_TEMPERATURE, 0, 0, &[Real::NAN]),
        cmd(CMD_SET_HEAT_POWER, 99, 0, &[1.0]),
    ] {
        let mut out = Vec::new();
        apply_commands(&mut b, &[bad], &mut out);
        assert_eq!(out, [REJECTED], "{} taken", bad.kind);
    }
}
