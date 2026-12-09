//! Characters (plan 028, phase 28.1): a knocked-down capsule waits, gets up and sends one stood-up
//! event; one pinned under a heavy box never does. Flat ground, and the tiny planet at three of
//! the six flat places.

#[path = "support/parts.rs"]
mod parts;
#[path = "support/planet_hills.rs"]
mod planet_hills;

use beam_core::command::apply_commands;
use beam_core::event::{EVENT_CHARACTER_FELL, EVENT_CHARACTER_STOOD};
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::terrain::Terrain;
use beam_core::world::World;

const MASS: Real = 70.0;
const HIP: Real = 0.9;
const CAP_TWIST: Real = 620.0;
const CAP_HOVER: Real = 1400.0;
const CAP_PUSH: Real = 350.0;
const TILT_LIMIT: Real = 1.0471975511965976; // 60 degrees
const R: Real = 250.0;
const N: u32 = 129;
const G0: Real = 9.81;

struct Capsule {
    nodes: Vec<u32>,
    up: Vec3,
    side: Vec3,
}

/// Eight nodes of 8.75 kg at the corners of a 0.4 x 1.8 x 0.4 m box whose long axis is `up`; the
/// feet (nodes 0 to 3) sit with their lowest point at `base`. One rigid body and a character.
fn capsule(w: &mut World, base: Vec3, up: Vec3, side: Vec3) -> Capsule {
    let third = up.cross(side);
    let s = w.add_segment(u32::MAX, 0, 0.01, 1e-5).expect("segment");
    let mut nodes = Vec::new();
    for k in 0..8 {
        let a = if k & 1 != 0 { 0.2 } else { -0.2 };
        let b = if k & 2 != 0 { 0.2 } else { -0.2 };
        let h = if k & 4 != 0 { 1.9 } else { 0.1 };
        let n = w.add_node(base + side * a + third * b + up * h, 1.0 / (MASS / 8.0), 0.1).index;
        assert!(w.assign_node_segment(n, s));
        nodes.push(n);
    }
    w.make_rigid(&[s]).expect("a capsule is not degenerate");
    w.add_character(nodes[0], nodes[0], 4, HIP, CAP_TWIST, CAP_HOVER, CAP_PUSH, TILT_LIMIT).expect("character");
    Capsule { nodes, up, side }
}

fn flat() -> (World, Capsule) {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -200.0, -200.0, 400.0, 0.8));
    let c = capsule(&mut w, Vec3::ZERO, Vec3::new(0.0, 1.0, 0.0), Vec3::new(1.0, 0.0, 0.0));
    (w, c)
}

/// The planet of 250 m centred at `(0, -R, 0)`, the capsule standing at one of the flat places:
/// 0 the north pole, 1 the +x place, 2 the -z place.
fn planet(spot: usize) -> (World, Capsule) {
    let h = planet_hills::hills(N as usize, R, planet_hills::SEED);
    let cmds = planet_hills::planet_with(R, G0, N, &h, 0.8);
    let mut w = World::new();
    let mut res = Vec::new();
    apply_commands(&mut w, &cmds, &mut res);
    let (d, side) = match spot {
        0 => (Vec3::new(0.0, 1.0, 0.0), Vec3::new(1.0, 0.0, 0.0)),
        1 => (Vec3::new(1.0, 0.0, 0.0), Vec3::new(0.0, 1.0, 0.0)),
        _ => (Vec3::new(0.0, 0.0, -1.0), Vec3::new(1.0, 0.0, 0.0)),
    };
    let base = Vec3::new(0.0, -R, 0.0) + d * R;
    let c = capsule(&mut w, base, d, side);
    (w, c)
}

fn centre(w: &World, c: &Capsule) -> Vec3 {
    let mut p = Vec3::ZERO;
    for &n in &c.nodes {
        p = p + w.pos[n as usize];
    }
    p / 8.0
}

/// Angle between the capsule's long axis and its spawn up, radians.
fn tilt(w: &World, c: &Capsule) -> Real {
    let mut a = Vec3::ZERO;
    for k in 0..4 {
        a = a + w.pos[c.nodes[4 + k] as usize] - w.pos[c.nodes[k] as usize];
    }
    let along = a.dot(c.up);
    let across = (a - c.up * along).length();
    across.atan2(along)
}

#[derive(Default)]
struct Log {
    fell: Vec<u32>,
    stood: Vec<u32>,
}

fn run(w: &mut World, log: &mut Log, steps: u32, force: Option<(&Capsule, Real)>) {
    for i in 0..steps {
        if let Some((c, f)) = force {
            for k in 0..4 {
                w.add_force(c.nodes[4 + k], c.side * (f / 4.0));
                w.add_force(c.nodes[k], c.side * (-f / 4.0));
            }
        }
        step(w);
        let at = w.step_count as u32;
        for e in &w.events {
            if e.kind == EVENT_CHARACTER_FELL {
                log.fell.push(at);
            }
            if e.kind == EVENT_CHARACTER_STOOD {
                log.stood.push(at);
            }
        }
        let _ = i;
    }
}

/// A hard couple, one step at a time, until the fall event (at most 40 steps).
fn knock(w: &mut World, c: &Capsule, log: &mut Log) {
    for _ in 0..40 {
        run(w, log, 1, Some((c, 3.0 * CAP_TWIST / 1.8)));
        if !log.fell.is_empty() {
            return;
        }
    }
}

/// Stand 2 s, a hard couple for 0.5 s (a fall), then 6 s more.
fn knock_down_and_wait(mut w: World, c: Capsule) -> (World, Capsule, Log) {
    let mut log = Log::default();
    run(&mut w, &mut log, 120, None);
    assert!(tilt(&w, &c) < 0.02, "it stands before the knock");
    knock(&mut w, &c, &mut log);
    run(&mut w, &mut log, 360, None);
    (w, c, log)
}

fn check_gets_up(w: &World, c: &Capsule, log: &Log, what: &str) {
    assert_eq!(log.fell.len(), 1, "{what}: one fall, got {:?}", log.fell);
    assert_eq!(log.stood.len(), 1, "{what}: one stood-up, got {:?}", log.stood);
    let took = log.stood[0] - log.fell[0];
    assert!(took <= 180, "{what}: upright {took} steps after the fall");
    assert!(tilt(w, c) < 3.0_f64.to_radians() as Real, "{what}: tilt {}", tilt(w, c));
}

#[test]
fn it_gets_up_on_flat_ground() {
    let (w, c) = flat();
    let (w, c, log) = knock_down_and_wait(w, c);
    check_gets_up(&w, &c, &log, "flat");
    assert!(centre(&w, &c).y > 0.8, "standing height {}", centre(&w, &c).y);
}

#[test]
fn it_gets_up_on_the_tiny_planet_at_three_places() {
    for spot in 0..3 {
        let (w, c) = planet(spot);
        let (w, c, log) = knock_down_and_wait(w, c);
        check_gets_up(&w, &c, &log, &format!("planet place {spot}"));
    }
}

#[test]
fn a_zero_dial_stays_down() {
    let (mut w, c) = flat();
    let mut log = Log::default();
    run(&mut w, &mut log, 120, None);
    knock(&mut w, &c, &mut log);
    assert!(w.set_character_assist(0, 0.0));
    run(&mut w, &mut log, 600, None);
    assert!(log.stood.is_empty());
    assert!(tilt(&w, &c) > 1.0);
}

/// Knocks the capsule down, waits until it lies, then drops 300 kg across its middle. Returns
/// the box's nodes.
fn pin(w: &mut World, c: &Capsule, log: &mut Log) -> Vec<u32> {
    run(w, log, 120, None);
    knock(w, c, log);
    for _ in 0..40 {
        run(w, log, 6, None);
        if tilt(w, c) > 1.3 {
            break;
        }
    }
    assert_eq!(log.fell.len(), 1);
    assert!(log.stood.is_empty(), "it must still be down when the box lands");
    let at = centre(w, c);
    let s = w.add_segment(u32::MAX, 0, 0.01, 1e-5).expect("segment");
    // A slab 2.2 m long and 0.6 wide, resting on both ends of the lying body: a layer of 27
    // overlapping spheres underneath (9 along its length, 3 across) and four corners on top.
    let mut box_nodes = Vec::new();
    let mut under = Vec::new();
    let mass = 300.0 / 31.0;
    for i in 0..9 {
        for j in 0..3 {
            let p = Vec3::new(at.x - 1.1 + 0.275 * i as Real, 0.7, at.z - 0.3 + 0.3 * j as Real);
            let n = w.add_node(p, 1.0 / mass, 0.15).index;
            assert!(w.assign_node_segment(n, s));
            box_nodes.push(n);
            under.push(n);
        }
    }
    for k in 0..4 {
        let p = Vec3::new(at.x + if k & 1 != 0 { 1.1 } else { -1.1 }, 1.0, at.z + if k & 2 != 0 { 0.3 } else { -0.3 });
        let n = w.add_node(p, 1.0 / mass, 0.05).index;
        assert!(w.assign_node_segment(n, s));
        box_nodes.push(n);
    }
    w.make_rigid(&[s]).expect("a box is not degenerate");
    let mut on = under;
    on.extend_from_slice(&c.nodes);
    let n = w.node_count();
    for start in (0..n).step_by(24) {
        let mut m = 0u32;
        for &i in &on {
            if i >= start && i < start + 24 {
                m |= 1 << (i - start);
            }
        }
        assert!(w.set_collide(false, start, &[m]));
    }
    w.collide.contact = Some((0.9, 2.0));
    box_nodes
}

#[test]
fn pinned_under_a_heavy_box_it_never_gets_up() {
    let (mut w, c) = flat();
    let mut log = Log::default();
    let b = pin(&mut w, &c, &mut log);
    run(&mut w, &mut log, 1200, None);
    assert!(w.pos[b[0] as usize].y < 0.6, "the box stays on it");
    assert!(log.stood.is_empty(), "stood under the box at steps {:?}", log.stood);
    assert!(tilt(&w, &c) > 1.0, "tilt {}", tilt(&w, &c));
}

#[test]
fn a_standing_world_is_unchanged_by_the_timer() {
    // Standing characters never touch the timer: the same run twice gives the same hash.
    use beam_core::sim::state_hash;
    let (mut a, _) = flat();
    let (mut b, _) = flat();
    let mut log = Log::default();
    run(&mut a, &mut log, 240, None);
    run(&mut b, &mut log, 240, None);
    assert_eq!(state_hash(&a), state_hash(&b));
    assert_eq!(a.chars[0].timer, 0);
}

/// Three characters on their own islands, each knocked down and getting up: one hash on 1, 2 and
/// 8 threads.
#[test]
fn one_hash_on_every_thread_count() {
    use beam_core::sim::state_hash;
    let go = |threads: u32| -> u64 {
        let mut w = World::new();
        w.terrain = Some(Terrain::flat(2, 2, -200.0, -200.0, 400.0, 0.8));
        w.threads = threads;
        let caps: Vec<Capsule> = (0..3)
            .map(|i| capsule(&mut w, Vec3::new(5.0 * i as Real, 0.0, 0.0), Vec3::new(0.0, 1.0, 0.0), Vec3::new(1.0, 0.0, 0.0)))
            .collect();
        let mut log = Log::default();
        run(&mut w, &mut log, 120, None);
        for _ in 0..40 {
            for c in &caps {
                for k in 0..4 {
                    w.add_force(c.nodes[4 + k], Vec3::new(3.0 * CAP_TWIST / 1.8 / 4.0, 0.0, 0.0));
                    w.add_force(c.nodes[k], Vec3::new(-3.0 * CAP_TWIST / 1.8 / 4.0, 0.0, 0.0));
                }
            }
            step(&mut w);
            if w.chars.iter().all(|c| c.state != 0) {
                break;
            }
        }
        for _ in 0..360 {
            step(&mut w);
        }
        assert!(w.chars.iter().all(|c| c.state == 0), "all three stood up again");
        state_hash(&w)
    };
    let one = go(1);
    assert_eq!(go(2), one);
    assert_eq!(go(8), one);
}
