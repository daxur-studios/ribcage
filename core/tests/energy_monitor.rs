//! Plan 013, phase 13.7 (done in Plan 025's 25.3): the debug energy monitor. Quiet scenes never
//! flag (rest, a ring-down after a knock, a free fall); an island fed energy from inside (beams
//! with negative damping, a stand-in for a solver fault) is flagged; an island under a host force
//! is skipped; and the monitor changes no bit of the run.

#[path = "support/flat_truss.rs"]
#[allow(dead_code)]
mod flat_truss;

use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use flat_truss::{add_flat_truss, flat_truss_nodes};

fn truss(damping: Real, monitor: bool) -> World {
    let mut w = World::new();
    add_flat_truss(&mut w, 0.0, 0.0, 3, 1e-6, damping);
    w.energy_monitor.on = monitor;
    w
}

fn knock(w: &mut World) {
    let n = flat_truss_nodes(3);
    w.vel[(n - 1) as usize] = Vec3::new(0.0, 3.0, 1.0);
}

fn run(w: &mut World, steps: u64, force: &dyn Fn(&mut World, u64)) -> u64 {
    for s in 1..=steps {
        force(w, s);
        step(w);
    }
    let m = &w.energy_monitor;
    println!("flags {}: {:?}", m.flag_count, m.flags.iter().take(3).collect::<Vec<_>>());
    m.flag_count
}

#[test]
fn quiet_scenes_never_flag() {
    let mut rest = truss(200.0, true);
    assert_eq!(run(&mut rest, 1200, &|_, _| {}), 0, "a resting truss flagged");
    let mut ring = truss(200.0, true);
    knock(&mut ring);
    assert_eq!(run(&mut ring, 1200, &|_, _| {}), 0, "a ringing truss flagged");
    let mut light = truss(0.0, true);
    knock(&mut light);
    assert_eq!(run(&mut light, 1200, &|_, _| {}), 0, "an undamped ringing truss flagged");
    // A free body falling: kinetic energy rises, the total does not.
    let mut fall = World::new();
    let a = fall.add_node(Vec3::new(0.0, 50.0, 0.0), 1.0, 0.1).index;
    let b = fall.add_node(Vec3::new(1.0, 50.0, 0.0), 1.0, 0.1).index;
    fall.add_beam(a, b, beam_core::world::BeamSpec { rest: 1.0, compliance: 1e-6, damping: 10.0, yield_strain: 0.05, break_strain: 0.2 });
    fall.vel[a as usize] = Vec3::new(0.0, 0.0, 2.0);
    fall.energy_monitor.on = true;
    assert_eq!(run(&mut fall, 180, &|_, _| {}), 0, "a free fall flagged");
}

/// A bar resting on flat ground; `sink` steps in, the host moves it 0.4 m under the ground between
/// steps (not counted). The contact then lifts it back out inside the following steps: about 9 J
/// gained with no input, the kind of solver gain the monitor is for.
fn buried(sink: u64, push: bool) -> World {
    let mut w = World::new();
    w.terrain = Some(beam_core::terrain::Terrain::flat(2, 2, -100.0, -100.0, 200.0, 0.5));
    let a = w.add_node(Vec3::new(0.0, 0.1, 0.0), 1.0, 0.1).index;
    let b = w.add_node(Vec3::new(1.0, 0.1, 0.0), 1.0, 0.1).index;
    w.add_beam(a, b, beam_core::world::BeamSpec { rest: 1.0, compliance: 1e-6, damping: 10.0, yield_strain: 0.05, break_strain: 0.2 });
    w.energy_monitor.on = true;
    for s in 1..=240u64 {
        if s == sink {
            w.pos[a as usize].y = -0.4;
            w.pos[b as usize].y = -0.4;
        }
        if push && s >= sink {
            w.force[a as usize] = Vec3::new(1e-9, 0.0, 0.0);
        }
        step(&mut w);
    }
    w
}

#[test]
fn energy_gained_with_no_input_is_flagged() {
    let w = buried(100, false);
    let m = &w.energy_monitor;
    println!("flags {}: {:?}", m.flag_count, m.flags);
    assert_eq!(m.flag_count, 1, "the push-out is flagged once");
    let f = m.flags[0];
    assert_eq!((f.step, f.node), (120, 0), "at the end of the window it fell in, by its lowest node");
    assert!(f.after - f.before > 5.0, "about 9 J gained: {f:?}");
}

#[test]
fn a_host_force_is_external_input() {
    let w = buried(100, true);
    assert_eq!(w.energy_monitor.flag_count, 0, "an island under a host force is skipped");
}

#[test]
fn the_monitor_changes_no_bit() {
    let mut on = truss(200.0, true);
    let mut off = truss(200.0, false);
    knock(&mut on);
    knock(&mut off);
    run(&mut on, 600, &|_, _| {});
    run(&mut off, 600, &|_, _| {});
    assert_eq!(state_hash(&on), state_hash(&off));
    assert_eq!(off.energy_monitor.flag_count, 0);
    assert_eq!(on.save(), off.save(), "the monitor is in no save");
}
