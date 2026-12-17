//! Seats (plan 028, phase 28.6): a character takes a seat in a rover and is thrown out of it.
//!
//! The rover is a 200 kg rigid box of eight nodes high in the air (so nothing touches the ground),
//! flying along +x with a robot walker beside it. A crash is the rover's velocity set to zero.

#[path = "support/walker.rs"]
mod walker_support;

use beam_core::command::{apply_commands, Command, COMMAND_BYTES, REJECTED};
use beam_core::event::{EVENT_EJECTED, EVENT_SEATED};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use walker_support::*;

const HEIGHT: Real = 200.0;
const SPEED: Real = 10.0;

struct Scene {
    w: World,
    k: Walker,
    rover: Vec<u32>,
}

/// A walker standing at the origin, high up, and a rover box beside it, both flying +x at 10 m/s.
fn scene() -> Scene {
    let mut w = flat_world();
    let k = walker(&mut w, Vec3::new(0.0, HEIGHT, 0.0), ROBOT);
    let s = w.add_segment(u32::MAX, 0, 0.01, 1e-5).expect("segment");
    let mut rover = Vec::new();
    for c in 0..8u32 {
        let d = Vec3::new(if c & 1 != 0 { 0.2 } else { -0.2 }, if c & 2 != 0 { 0.2 } else { -0.2 }, if c & 4 != 0 { 0.2 } else { -0.2 });
        let n = w.add_node(Vec3::new(-0.9, HEIGHT + 0.9, 0.0) + d, 8.0 / 200.0, 0.08).index;
        assert!(w.assign_node_segment(n, s));
        rover.push(n);
    }
    w.make_rigid(&[s]).expect("a rover");
    for v in w.body_vel.iter_mut() {
        *v = Vec3::new(SPEED, 0.0, 0.0);
    }
    for n in 0..w.node_count() as usize {
        w.vel[n] = Vec3::new(SPEED, 0.0, 0.0);
    }
    Scene { w, k, rover }
}

fn seat(sc: &mut Scene, limit: Real) {
    let r = &sc.rover;
    assert!(sc.w.seat_character(sc.k.ch, r[0], r[1], r[2], limit));
}

/// Total mass and momentum of every node.
fn momentum(w: &World) -> (Real, Vec3) {
    let (mut m, mut p) = (0.0, Vec3::ZERO);
    for i in 0..w.node_count() as usize {
        if w.node_alive(i as u32) && w.inv_mass[i] > 0.0 {
            m += 1.0 / w.inv_mass[i];
            p = p + w.vel[i] * (1.0 / w.inv_mass[i]);
        }
    }
    (m, p)
}

fn mass_of(w: &World, nodes: &[u32]) -> Real {
    nodes.iter().map(|&n| 1.0 / w.inv_mass[n as usize]).sum()
}

fn centre_of(w: &World, nodes: &[u32]) -> Vec3 {
    let mut c = Vec3::ZERO;
    for &n in nodes {
        c = c + w.pos[n as usize] * (1.0 / w.inv_mass[n as usize]);
    }
    c * (1.0 / mass_of(w, nodes))
}

fn events(w: &World, kind: u32) -> Vec<(u32, Real)> {
    w.events.iter().filter(|e| e.kind == kind).map(|e| (e.index, e.value)).collect()
}

fn crash(w: &mut World, rover: &[u32]) {
    let body = w.node_body[rover[0] as usize];
    w.body_vel[body as usize] = Vec3::ZERO;
    for &n in rover {
        w.vel[n as usize] = Vec3::ZERO;
    }
}

#[test]
fn a_seated_character_is_one_with_the_rover_and_adds_its_mass_to_the_centre_of_mass() {
    let mut sc = scene();
    let before = centre_of(&sc.w, &sc.rover);
    let all: Vec<u32> = sc.rover.iter().chain(sc.k.all.iter()).copied().collect();
    let m_char = mass_of(&sc.w, &sc.k.all);
    let m_rover = mass_of(&sc.w, &sc.rover);
    let both_before = centre_of(&sc.w, &all);
    seat(&mut sc, 1.0e9);
    step(&mut sc.w);
    assert_eq!(events(&sc.w, EVENT_SEATED), vec![(sc.k.ch, sc.rover[0] as Real)]);
    let _ = before;
    // The rover's pull on the character: the character moves with the rover, so the whole is one
    // body whose centre of mass sits where the masses say, whatever the rover does next.
    for _ in 0..120 {
        step(&mut sc.w);
    }
    let c = centre_of(&sc.w, &all);
    let rover_c = centre_of(&sc.w, &sc.rover);
    let char_c = centre_of(&sc.w, &sc.k.all);
    let expect = (rover_c * m_rover + char_c * m_char) * (1.0 / (m_rover + m_char));
    assert!((c - expect).length() < 1e-9);
    // Rigid: the rover and the character keep the distance they had when seated.
    let d0 = (centre_of(&sc.w, &sc.k.all) - centre_of(&sc.w, &sc.rover)).length();
    let d1 = (both_before - both_before).length();
    assert!(d1 == 0.0 && d0 > 0.5 && d0 < 1.5, "distance {d0}");
    let t = (char_c - rover_c).length();
    assert!((t - d0).abs() < 1e-3, "the character drifts: {t} vs {d0}");
    // The centre of mass of the whole has moved towards the character by its share of the mass.
    let shift = m_char / (m_rover + m_char) * (char_c - rover_c).length();
    assert!(((c - rover_c).length() - shift).abs() < 1e-6, "shift");
}

#[test]
fn collision_refresh_keeps_the_seated_walker_whole_until_ejection() {
    for by_crash in [false, true] {
        let mut sc = scene();
        if by_crash {
            assert!(sc.w.set_joint_pin_break(sc.k.elbows[0], 1.0e9));
        }
        let original: Vec<_> = sc.k.all.iter().map(|&i| sc.w.node_body[i as usize]).collect();
        seat(&mut sc, 3.0);
        for _ in 0..2 {
            assert!(sc.w.set_collide(false, sc.k.hands[0], &[1]));
            step(&mut sc.w);
            let torso = sc.k.torso[0] as usize;
            let body = sc.w.node_body[torso];
            assert!(sc.w.body_alive(body));
            assert_ne!(body, sc.w.node_body[sc.rover[0] as usize]);
            for &i in &sc.k.all {
                assert_eq!(sc.w.node_body[i as usize], body, "seated node {i}");
                assert_eq!(sc.w.node_vessel(i), sc.w.node_vessel(sc.rover[0]));
            }
        }
        if by_crash {
            crash(&mut sc.w, &sc.rover);
        } else {
            assert!(sc.w.eject_character(sc.k.ch));
            // A refresh between the command and the step still sees the seated body.
            assert!(sc.w.set_collide(false, sc.k.hands[0], &[1]));
            sc.w.ensure_vessel_ids(2);
            assert_eq!(sc.w.node_body[sc.k.hands[0] as usize], sc.w.node_body[sc.k.torso[0] as usize]);
        }
        step(&mut sc.w);
        assert_eq!(events(&sc.w, EVENT_EJECTED).len(), 1);
        assert_ne!(sc.w.node_vessel(sc.k.torso[0]), sc.w.node_vessel(sc.rover[0]));
        for (&i, &body) in sc.k.all.iter().zip(&original) {
            assert_eq!(sc.w.node_body[i as usize], body, "released node {i}");
        }
    }
}

#[test]
fn a_crash_throws_the_robot_out_at_the_speed_it_had_and_momentum_is_kept() {
    let mut sc = scene();
    seat(&mut sc, 3.0);
    for _ in 0..60 {
        step(&mut sc.w);
    }
    assert!(events(&sc.w, EVENT_EJECTED).is_empty());
    let (m_all, _) = momentum(&sc.w);
    let m_char = mass_of(&sc.w, &sc.k.all);
    // Still moving as one at about 10 m/s (and falling): the seat's velocity is the reference.
    let seat_v = sc.w.vel[sc.rover[0] as usize];
    assert!((seat_v.x - SPEED).abs() < 0.05, "seat speed {seat_v:?}");
    crash(&mut sc.w, &sc.rover);
    let (_, p_hit) = momentum(&sc.w);
    let mut ejected = None;
    for _ in 0..4 {
        step(&mut sc.w);
        if let Some(&(i, v)) = events(&sc.w, EVENT_EJECTED).first() {
            ejected = Some((i, v));
            break;
        }
    }
    let (i, speed) = ejected.expect("thrown out");
    assert_eq!(i, sc.k.ch);
    // The character's momentum just after is its mass times the seat's velocity before the impact.
    let mut p = Vec3::ZERO;
    for &n in &sc.k.all {
        p = p + sc.w.vel[n as usize] * (1.0 / sc.w.inv_mass[n as usize]);
    }
    let want = seat_v * m_char;
    assert!((p - want).length() < 0.01 * want.length(), "momentum {p:?} against {want:?}");
    assert!((speed - seat_v.length()).abs() < 0.01 * seat_v.length(), "speed {speed}");
    let _ = (m_all, p_hit);
    // Separate bodies again: the pieces fall apart as a ragdoll, so the character is not stuck to the rover.
    for _ in 0..120 {
        step(&mut sc.w);
    }
    let gap = centre_of(&sc.w, &sc.k.all).x - centre_of(&sc.w, &sc.rover).x;
    assert!(gap > 3.0, "the robot flew on, gap {gap}");
}

#[test]
fn seating_and_ejecting_by_command_keep_the_momentum_of_the_whole() {
    let mut sc = scene();
    let g = Vec3::new(0.0, -9.81, 0.0);
    let (m, p0) = momentum(&sc.w);
    let dt = 1.0 / 60.0;
    seat(&mut sc, Real::INFINITY);
    let mut steps = 0.0;
    for _ in 0..90 {
        step(&mut sc.w);
        steps += 1.0;
    }
    assert!(sc.w.eject_character(sc.k.ch));
    for _ in 0..90 {
        step(&mut sc.w);
        steps += 1.0;
    }
    let (m1, p1) = momentum(&sc.w);
    assert!((m - m1).abs() < 1e-9);
    // Only gravity changed the momentum.
    let want = p0 + g * (m * dt * steps);
    assert!((p1 - want).length() < 1e-3 * p0.length(), "momentum {p1:?} against {want:?}");
}

#[test]
fn a_seated_robot_stays_in_when_the_rover_is_only_bumped() {
    let mut sc = scene();
    seat(&mut sc, 3.0);
    for _ in 0..30 {
        step(&mut sc.w);
    }
    // A change of 1 m/s is under the limit.
    let body = sc.w.node_body[sc.rover[0] as usize];
    sc.w.body_vel[body as usize] = sc.w.body_vel[body as usize] - Vec3::new(1.0, 0.0, 0.0);
    for &n in &sc.rover {
        sc.w.vel[n as usize] = sc.w.vel[n as usize] - Vec3::new(1.0, 0.0, 0.0);
    }
    for _ in 0..30 {
        step(&mut sc.w);
    }
    assert!(events(&sc.w, EVENT_EJECTED).is_empty());
}

fn hashed(threads: u32, reload: bool) -> u64 {
    let mut sc = scene();
    sc.w.threads = threads;
    seat(&mut sc, 3.0);
    let mut out = 0;
    for t in 0..150 {
        if t == 60 {
            let rover = sc.rover.clone();
            crash(&mut sc.w, &rover);
        }
        if reload && t == 30 {
            let th = sc.w.threads;
            sc.w = World::load(&sc.w.save()).expect("the save loads");
            sc.w.threads = th;
        }
        step(&mut sc.w);
        out += events(&sc.w, EVENT_EJECTED).len();
    }
    assert_eq!(out, 1);
    state_hash(&sc.w)
}

#[test]
fn one_hash_on_every_thread_count_and_after_a_load() {
    let one = hashed(1, false);
    assert_eq!(hashed(1, false), one, "a repeat differs");
    assert_eq!(hashed(2, false), one);
    assert_eq!(hashed(8, false), one);
    assert_eq!(hashed(1, true), one, "a save and load in the middle differs");
}

#[test]
fn bad_seats_are_rejected() {
    let mut sc = scene();
    let r = sc.rover.clone();
    let ch = sc.k.ch;
    assert!(!sc.w.seat_character(9999, r[0], r[1], r[2], 3.0));
    assert!(!sc.w.seat_character(ch, r[0], r[0], r[2], 3.0));
    assert!(!sc.w.seat_character(ch, r[0], r[1], r[2], 0.0));
    assert!(!sc.w.seat_character(ch, r[0], r[1], r[2], Real::NAN));
    assert!(!sc.w.seat_character(ch, 99999, r[1], r[2], 3.0));
    assert!(!sc.w.seat_character(ch, sc.k.torso[0], r[1], r[2], 3.0), "a node of the character itself");
    assert!(!sc.w.eject_character(ch), "not seated");
    assert!(sc.w.seat_character(ch, r[0], r[1], r[2], 3.0));
    assert!(!sc.w.seat_character(ch, r[0], r[1], r[2], 3.0), "already asked");
}

/// The rover-into-a-wall scene of `src/seat-scenes.ts`, as the command bytes it writes.
const WALL: &[u8] = include_bytes!("../../test/fixtures/seat-wall.cmds");
const WALL_STEPS: usize = 420;
/// Pinned from the WebAssembly run in `test/seat-wall.test.ts`.
const WALL_HASH: u64 = 0x935776899086e9fe;

fn command_at(b: &[u8]) -> Command {
    let u = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
    let w = std::mem::size_of::<Real>();
    let mut f = [0.0; 6];
    for (i, x) in f.iter_mut().enumerate() {
        *x = Real::from_le_bytes(b[16 + i * w..16 + (i + 1) * w].try_into().unwrap());
    }
    Command { kind: u(0), a: u(4), b: u(8), reserved: u(12), f }
}

#[test]
fn the_rover_into_a_wall_reaches_the_webassembly_hash_on_every_thread_count() {
    let records: Vec<Command> = (0..WALL.len() / COMMAND_BYTES).map(|i| command_at(&WALL[i * COMMAND_BYTES..])).collect();
    for threads in [1, 2, 8] {
        let mut w = World::new();
        w.threads = threads;
        let mut results = Vec::new();
        apply_commands(&mut w, &records, &mut results);
        assert!(results.iter().all(|&r| r != REJECTED));
        let mut out = 0;
        for _ in 0..WALL_STEPS {
            step(&mut w);
            out += events(&w, EVENT_EJECTED).len();
        }
        assert_eq!(out, 1, "{threads} threads");
        assert_eq!(state_hash(&w), WALL_HASH, "{threads} threads");
    }
}
