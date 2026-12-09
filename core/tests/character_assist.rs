//! Characters (plan 028, phase 28.0): the capsule and its balance assist. A 70 kg capsule, 1.8 m
//! tall, stands on flat ground, takes a shove, falls when pushed past its caps, and gets no help
//! when it is lifted or the dial is zero.

use beam_core::event::EVENT_CHARACTER_FELL;
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::terrain::Terrain;
use beam_core::world::World;

const MASS: Real = 70.0;
const HIP: Real = 0.9;
const CAP_TWIST: Real = 300.0;
const CAP_HOVER: Real = 2500.0;
const CAP_PUSH: Real = 400.0;
const TILT_LIMIT: Real = 0.7;

struct Capsule {
    nodes: Vec<u32>,
    feet: u32,
    top: [u32; 4],
}

/// Eight nodes of 8.75 kg at the corners of a 0.4 x 1.8 x 0.4 m box (nodes 0 to 3 the feet, whose
/// lowest point sits 0.1 m up for the node radius), one rigid body, and a character on it.
fn capsule(w: &mut World, x: Real, y: Real) -> (Capsule, u32) {
    let s = w.add_segment(u32::MAX, 0, 0.01, 1e-5).expect("segment");
    let mut nodes = Vec::new();
    for k in 0..8 {
        let px = if k & 1 != 0 { 0.2 } else { -0.2 };
        let pz = if k & 2 != 0 { 0.2 } else { -0.2 };
        let py = if k & 4 != 0 { 1.9 } else { 0.1 };
        let n = w.add_node(Vec3::new(x + px, y + py, pz), 1.0 / (MASS / 8.0), 0.1).index;
        assert!(w.assign_node_segment(n, s));
        nodes.push(n);
    }
    w.make_rigid(&[s]).expect("a capsule is not degenerate");
    let c = w
        .add_character(nodes[0], nodes[0], 4, HIP, CAP_TWIST, CAP_HOVER, CAP_PUSH, TILT_LIMIT)
        .expect("character");
    let top = [nodes[4], nodes[5], nodes[6], nodes[7]];
    (Capsule { feet: nodes[0], nodes, top }, c)
}

fn flat() -> World {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -200.0, -200.0, 400.0, 0.8));
    w
}

fn centre(w: &World, c: &Capsule) -> Vec3 {
    let mut p = Vec3::ZERO;
    for &n in &c.nodes {
        p = p + w.pos[n as usize];
    }
    p / 8.0
}

/// Angle between the capsule's long axis and the vertical, radians.
fn tilt(w: &World, c: &Capsule) -> Real {
    let a = w.pos[c.top[0] as usize] + w.pos[c.top[1] as usize] + w.pos[c.top[2] as usize] + w.pos[c.top[3] as usize]
        - w.pos[c.feet as usize]
        - w.pos[c.feet as usize + 1]
        - w.pos[c.feet as usize + 2]
        - w.pos[c.feet as usize + 3];
    (a.x * a.x + a.z * a.z).sqrt().atan2(a.y)
}

fn fell(w: &World) -> usize {
    w.events.iter().filter(|e| e.kind == EVENT_CHARACTER_FELL).count()
}

/// A pure couple: `f` newtons sideways on the top nodes and the same back on the feet, a torque of
/// `1.8 f` newton metres, for `steps` steps.
fn couple(w: &mut World, c: &Capsule, f: Real, steps: u32) -> usize {
    let mut falls = 0;
    for _ in 0..steps {
        for k in 0..4 {
            w.add_force(c.top[k], Vec3::new(f / 4.0, 0.0, 0.0));
            w.add_force(c.feet + k as u32, Vec3::new(-f / 4.0, 0.0, 0.0));
        }
        step(w);
        falls += fell(w);
    }
    falls
}

#[test]
fn stands_for_ten_minutes() {
    let mut w = flat();
    let (c, _) = capsule(&mut w, 0.0, 0.0);
    for _ in 0..120 {
        step(&mut w);
    }
    let y0 = centre(&w, &c).y;
    let mut worst: Real = 0.0;
    for _ in 0..(600 * 60) {
        step(&mut w);
        worst = worst.max(tilt(&w, &c));
    }
    let drift = (centre(&w, &c).y - y0).abs();
    assert!(worst < 1.0_f32.to_radians() as Real, "tilt {worst}");
    assert!(drift < 0.005, "drift {drift}");
    assert_eq!(fell(&w), 0);
    assert!(w.assist_work.is_finite());
}

#[test]
fn a_gentle_shove_is_recovered() {
    let mut w = flat();
    let (c, _) = capsule(&mut w, 0.0, 0.0);
    for _ in 0..120 {
        step(&mut w);
    }
    let mut worst: Real = 0.0;
    for _ in 0..6 {
        for &n in &c.top {
            w.add_force(n, Vec3::new(0.5 * CAP_PUSH / 4.0, 0.0, 0.0));
        }
        step(&mut w);
        worst = worst.max(tilt(&w, &c));
    }
    for _ in 0..120 {
        step(&mut w);
        worst = worst.max(tilt(&w, &c));
    }
    assert!(worst < 10.0_f32.to_radians() as Real, "worst tilt {worst}");
    assert!(tilt(&w, &c) < 2.0_f32.to_radians() as Real, "tilt after 2 s {}", tilt(&w, &c));
    assert_eq!(fell(&w), 0);
}

#[test]
fn a_hard_push_knocks_it_down_once() {
    let mut w = flat();
    let (c, _) = capsule(&mut w, 0.0, 0.0);
    for _ in 0..120 {
        step(&mut w);
    }
    let mut falls = couple(&mut w, &c, 3.0 * CAP_TWIST / 1.8, 30);
    for _ in 0..120 {
        step(&mut w);
        falls += fell(&w);
    }
    assert_eq!(falls, 1, "one fell event");
}

#[test]
fn lifted_it_gets_no_help() {
    let mut w = flat();
    let (c, _) = capsule(&mut w, 0.0, 0.5);
    let before = w.assist_work;
    for _ in 0..15 {
        step(&mut w);
    }
    assert_eq!(w.assist_work, before);
    assert!(centre(&w, &c).y < 1.4, "it fell {}", 1.5 - centre(&w, &c).y);
}

#[test]
fn dial_zero_falls_like_a_plain_body() {
    let mut w = flat();
    let (c, id) = capsule(&mut w, 0.0, 0.0);
    assert!(w.set_character_assist(id, 0.0));
    for _ in 0..120 {
        step(&mut w);
    }
    assert_eq!(w.assist_work, 0.0);
    // Standing on four feet it does not tip by itself, but it gets no hover or push.
    assert!(tilt(&w, &c) < 0.05);
}

/// Six characters on their own islands, three shoved: one hash on 1, 2 and 8 threads.
#[test]
fn one_hash_on_every_thread_count() {
    use beam_core::sim::state_hash;
    let run = |threads: u32| -> u64 {
        let mut w = flat();
        w.threads = threads;
        let caps: Vec<Capsule> = (0..6).map(|i| capsule(&mut w, 5.0 * i as Real, 0.0).0).collect();
        for t in 0..400 {
            for (i, c) in caps.iter().enumerate() {
                if i % 2 == 0 && t < 8 {
                    for &n in &c.top {
                        w.add_force(n, Vec3::new(0.5 * CAP_PUSH / 4.0, 0.0, 0.0));
                    }
                }
            }
            step(&mut w);
        }
        state_hash(&w)
    };
    let one = run(1);
    assert_eq!(run(2), one);
    assert_eq!(run(8), one);
}

/// Nodes of every body in the world, for centre-of-mass sums: `(mass, x, y)` per node.
fn all_nodes(w: &World) -> Vec<(Real, Vec3)> {
    (0..w.node_count())
        .filter(|&i| w.node_alive(i) && w.inv_mass[i as usize] > 0.0)
        .map(|i| (1.0 / w.inv_mass[i as usize], w.pos[i as usize]))
        .collect()
}

/// Kinetic plus gravitational energy of every massed node, joules.
fn energy(w: &World) -> Real {
    all_nodes(w).iter().zip(0..).map(|((m, p), _)| m * 9.81 * p.y).sum::<Real>()
        + (0..w.node_count())
            .filter(|&i| w.node_alive(i) && w.inv_mass[i as usize] > 0.0)
            .map(|i| 0.5 * w.vel[i as usize].length_squared() / w.inv_mass[i as usize])
            .sum::<Real>()
}

/// Whatever energy a shove and the recovery leave, it never exceeds what the shove put in and
/// the assist declared: `ΔE ≤ W_shove + W_assist + 1 %`. Friction and the contacts only take away.
#[test]
fn the_assist_creates_no_energy_it_does_not_declare() {
    let mut w = flat();
    let (c, _) = capsule(&mut w, 0.0, 0.0);
    for _ in 0..120 {
        step(&mut w);
    }
    let e0 = energy(&w);
    let a0 = w.assist_work;
    let mut shoved: Real = 0.0;
    for t in 0..300 {
        let before: Vec<Vec3> = c.top.iter().map(|&n| w.pos[n as usize]).collect();
        let f = Vec3::new(0.5 * CAP_PUSH / 4.0, 0.0, 0.0);
        if t < 6 {
            for &n in &c.top {
                w.add_force(n, f);
            }
        }
        step(&mut w);
        if t < 6 {
            for (k, &n) in c.top.iter().enumerate() {
                shoved += f.dot(w.pos[n as usize] - before[k]);
            }
        }
    }
    let gain = energy(&w) - e0;
    let allowed = shoved + (w.assist_work - a0);
    eprintln!("energy gain {gain} J, declared {allowed} J (shove {shoved}, assist {})", w.assist_work - a0);
    assert!(gain <= allowed + 0.01 * allowed.abs() + 0.5, "gain {gain} J, declared {allowed} J");
}

/// A pyramid for the capsule to stand on: four top nodes right under its feet, four wide bottom
/// nodes, 500 kg, one rigid body, craft contact on for the feet and the top nodes.
fn pedestal(w: &mut World) -> Vec<u32> {
    let s = w.add_segment(u32::MAX, 0, 0.01, 1e-5).expect("segment");
    let mut ids = Vec::new();
    for k in 0..8 {
        let top = k & 4 != 0;
        let a = if top { 0.2 } else { 1.0 };
        let px = if k & 1 != 0 { a } else { -a };
        let pz = if k & 2 != 0 { a } else { -a };
        let n = w.add_node(Vec3::new(px, if top { 0.5 } else { 0.1 }, pz), 8.0 / 500.0, 0.1).index;
        assert!(w.assign_node_segment(n, s));
        ids.push(n);
    }
    w.make_rigid(&[s]).expect("a pedestal is not degenerate");
    ids
}

fn flag_nodes(w: &mut World, on: &[u32]) {
    let n = w.node_count();
    for start in (0..n).step_by(24) {
        let mut m = 0u32;
        for &i in on {
            if i >= start && i < start + 24 {
                m |= 1 << (i - start);
            }
        }
        assert!(w.set_collide(false, start, &[m]));
    }
}

/// A character walking on a frictionless-ground pedestal pushes the pedestal back: the centre of
/// mass of the pair stays put (horizontal momentum kept to 0.1 % of the capsule's own).
#[test]
fn walking_on_a_pedestal_pushes_it_back() {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -200.0, -200.0, 400.0, 0.0));
    let ped = pedestal(&mut w);
    let (c, id) = capsule(&mut w, 0.0, 0.6);
    let mut on = ped[4..8].to_vec();
    on.extend_from_slice(&c.nodes[0..4]);
    flag_nodes(&mut w, &on);
    w.collide.contact = Some((0.9, 2.0));
    for _ in 0..60 {
        step(&mut w);
    }
    let com_x = |w: &World| {
        let n = all_nodes(w);
        n.iter().map(|(m, p)| m * p.x).sum::<Real>() / n.iter().map(|(m, _)| m).sum::<Real>()
    };
    let (x0, cap0, ped0) = (com_x(&w), centre(&w, &c).x, w.pos[ped[0] as usize].x);
    assert!(w.set_character_move(id, Vec3::new(1.0, 0.0, 0.0), 1.0));
    for _ in 0..120 {
        step(&mut w);
    }
    let walked = centre(&w, &c).x - cap0;
    let back = w.pos[ped[0] as usize].x - ped0;
    eprintln!("walked {walked} m, pedestal {back} m");
    assert!(walked > 0.3, "the capsule moved {walked} m");
    assert!(back < -0.001, "the pedestal moved {back} m");
    let drift = (com_x(&w) - x0).abs();
    assert!(drift < 0.001 * walked, "centre of mass drifted {drift} m for {walked} m walked");
}
