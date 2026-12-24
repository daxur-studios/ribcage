//! Plan 031, phases 31.2 and 31.3: solids against craft, the ground, water and each other.
#[path = "support/parts.rs"]
#[allow(dead_code)]
mod parts;

use beam_core::{
    command::*,
    maths::Quat,
    park::NODE_PARKED,
    real::{Real, Vec3},
    segment::NO_SEGMENT,
    sim::{state_hash, step},
    solid::{ShapeSpec, SHAPE_BOX, SHAPE_CAPSULE, SHAPE_HULL, SHAPE_SPHERE},
    terrain::Terrain,
    world::{BeamSpec, World},
};
use parts::{apply, cmd, collide_flags, place, rock, Counts, ROVER, UPRIGHT};

const HEADER_BYTES: usize = 40;

fn v(x: Real, y: Real, z: Real) -> Vec3 {
    Vec3::new(x, y, z)
}

fn spec(kind: u32, at: Vec3, size: Vec3) -> ShapeSpec {
    ShapeSpec { kind, at, rot: Quat::IDENTITY, size, amount: 500.0, by_mass: false, points: Vec::new() }
}

fn boxed(at: Vec3, half: Vec3) -> ShapeSpec {
    spec(SHAPE_BOX, at, half)
}

fn hull(at: Vec3, points: Vec<Vec3>) -> ShapeSpec {
    ShapeSpec { points, ..spec(SHAPE_HULL, at, Vec3::ZERO) }
}

/// A prism of `n` sides, radius `r` and half height `h`, standing on its flat end.
fn prism(at: Vec3, n: usize, r: Real, h: Real) -> ShapeSpec {
    let points = (0..2 * n)
        .map(|k| {
            let a = 2.0 * beam_core::maths::PI * (k / 2) as Real / n as Real;
            v(r * a.cos(), if k % 2 == 0 { -h } else { h }, r * a.sin())
        })
        .collect();
    hull(at, points)
}

fn fixed(w: &mut World, s: ShapeSpec) -> u32 {
    w.add_solid(true, Vec3::ZERO, Vec3::ZERO, &[s]).unwrap()
}

fn loose(w: &mut World, s: ShapeSpec) -> usize {
    w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[s]).unwrap() as usize
}

/// A static floor whose top is at `y`.
fn floor(w: &mut World, y: Real) -> u32 {
    fixed(w, boxed(v(0., y - 0.5, 0.), v(30., 0.5, 30.)))
}

fn parking(w: &mut World) {
    apply(w, &[cmd(CMD_SET_SLEEPING, 2, 0, &[])]);
}

fn run(w: &mut World, steps: usize) {
    for _ in 0..steps {
        step(w);
        assert!(w.body_centre.iter().all(|c| c.is_finite()));
    }
}

/// Craft flags on every node and beam from these slots on.
fn collides(w: &mut World, node: u32, beam: u32) {
    let (n, b) = (w.node_count() - node, w.beam_count() - beam);
    for (beams, first, count) in [(false, node, n), (true, beam, b)] {
        // Records start on multiples of 24 slots only from slot 0, so flag from there.
        assert_eq!(first, 0);
        apply(w, &collide_flags(beams, 0, count));
    }
}

fn hopper(w: &mut World) {
    let bytes = include_bytes!("../../test/fixtures/hard-landing-rigid.rcrd");
    let word = |o: usize| parts::u32_at(bytes, o) as usize;
    // The recording's first list, its setup, comes after the header and the checkpoint hashes.
    let list = HEADER_BYTES + word(24) * 8;
    let setup = parts::records(&bytes[list + 4..list + 4 + word(list) * COMMAND_BYTES]);
    apply(w, &setup.into_iter().filter(|c| !matches!(c.kind, 7 | 8 | 17)).collect::<Vec<_>>());
}

fn rover(w: &mut World, y: Real) {
    let mut cmds = Vec::new();
    place(&mut cmds, ROVER, &mut Counts::default(), UPRIGHT, v(0., y, 0.));
    // The part comes with its motors running: hold the wheels instead.
    for c in cmds.iter_mut().filter(|c| c.kind == CMD_SET_JOINT_TARGET) {
        c.f[0] = 0.0;
    }
    apply(w, &cmds);
}

fn lowest(w: &World) -> Real {
    (0..w.pos.len()).filter(|&i| w.node_alive(i as u32)).map(|i| w.pos[i].y - w.radius[i]).fold(Real::INFINITY, Real::min)
}

fn parked(w: &World) -> bool {
    (0..w.pos.len()).filter(|&i| w.node_alive(i as u32) && w.node_segment[i] != NO_SEGMENT).all(|i| w.node_flags[i] & NODE_PARKED != 0)
}

#[test]
fn craft_land_on_a_box_and_on_a_hull_and_park() {
    for craft in ["hopper", "rover"] {
        for on_hull in [false, true] {
            let mut w = World::new();
            if craft == "hopper" { hopper(&mut w) } else { rover(&mut w, 1.0) }
            for x in &mut w.vel {
                *x = Vec3::ZERO;
            }
            for x in &mut w.body_vel {
                *x = Vec3::ZERO;
            }
            collides(&mut w, 0, 0);
            let top = lowest(&w) - 0.2;
            if on_hull {
                fixed(&mut w, prism(v(0., top - 1.0, 0.), 12, 25., 1.0));
            } else {
                floor(&mut w, top);
            }
            parking(&mut w);
            let mut at = 0;
            while !parked(&w) && at < 1500 {
                step(&mut w);
                at += 1;
            }
            let gap = lowest(&w) - top;
            println!("{craft} on {}: parked after {at} steps, gap {gap}", if on_hull { "a hull" } else { "a box" });
            assert!(parked(&w), "{craft} never parked");
            assert!(gap > -1e-3 && gap < 5e-3, "{craft} rests {gap} off the top");
            let before = w.pos.clone();
            run(&mut w, 60);
            assert_eq!(w.pos, before);
            // Taken away, it drops what stood on it.
            let s = w.shapes[0].segment;
            apply(&mut w, &[cmd(CMD_REMOVE_SHAPES, s, 0, &[])]);
            run(&mut w, 30);
            assert!(lowest(&w) < top - 0.5);
        }
    }
}

/// A square table of four pinned feet and four top nodes on beams, 2 m wide and 1 m tall.
fn table(w: &mut World) -> Vec<u32> {
    let mut n = Vec::new();
    for y in [0.0, 1.0] {
        for (x, z) in [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.)] {
            n.push(w.add_node(v(x, y, z), if y == 0.0 { 0.0 } else { 0.1 }, 0.05).index);
        }
    }
    let mut beam = |a: usize, b: usize| {
        let rest = (w.pos[n[a] as usize] - w.pos[n[b] as usize]).length();
        w.add_beam(n[a], n[b], BeamSpec { rest, compliance: 1e-7, damping: 1e-3, yield_strain: 0.5, break_strain: 1.0 });
    };
    for a in 0..8 {
        for b in a + 1..8 {
            if b >= 4 {
                beam(a, b);
            }
        }
    }
    n
}

#[test]
fn a_crate_lands_on_a_craft_and_its_beams_take_the_load() {
    let mut w = World::new();
    let n = table(&mut w);
    collides(&mut w, 0, 0);
    let b = loose(&mut w, boxed(v(0.1, 1.6, 0.05), v(1.2, 0.2, 1.2)));
    run(&mut w, 600);
    let weight = w.body_mass[b] * 9.81;
    let frame: Real = 4.0 * 10.0 * 9.81;
    println!("crate at {:?}, moving {}", w.body_centre[b], w.body_vel[b].length());
    assert!((w.body_centre[b].y - 1.25).abs() < 2e-2);
    assert!(w.body_vel[b].length() < 1e-2);
    // The vertical pull of the beams on the top nodes holds the crate and the top itself.
    let mut held = 0.0;
    for k in 0..w.beam_count() as usize {
        let (p, q) = (w.beam_a[k], w.beam_b[k]);
        if n[..4].contains(&p) && n[4..].contains(&q) {
            let d = w.pos[q as usize] - w.pos[p as usize];
            held += w.last_lambda[k].abs() * d.y / d.length();
        }
    }
    println!("beams hold {held} of {}", weight + frame);
    assert!((held / (weight + frame) - 1.0).abs() < 0.05);
}

#[test]
fn nothing_fast_passes_a_thin_box() {
    for off in 0..20 {
        let mut w = World::new();
        fixed(&mut w, boxed(v(0., 0., 0.), v(3., 0.01, 3.)));
        let s = w.add_segment(NO_SEGMENT, 0, 0., 0.).unwrap();
        let i = w.add_node(v(0.3, 5.0 + off as Real * 0.09, 0.2), 1.0, 0.02).index;
        assert!(w.assign_node_segment(i, s));
        w.vel[i as usize] = v(1., -100., 0.);
        apply(&mut w, &collide_flags(false, 0, 1));
        let b = loose(&mut w, spec(SHAPE_SPHERE, v(-1., 5.0 + off as Real * 0.09, 0.), v(0.05, 0., 0.)));
        w.body_vel[b] = v(0., -100., 0.);
        run(&mut w, 20);
        assert!(w.pos[i as usize].y > 0.02, "the node went through: {:?}", w.pos[i as usize]);
        assert!(w.body_centre[b].y > 0.05, "the ball went through: {:?}", w.body_centre[b]);
    }
}

#[test]
fn a_miss_past_an_edge_is_a_miss() {
    let mut w = World::new();
    fixed(&mut w, boxed(Vec3::ZERO, v(1., 1., 1.)));
    let b = loose(&mut w, spec(SHAPE_SPHERE, v(1.2, 3.0, 0.), v(0.1, 0., 0.)));
    w.body_vel[b] = v(0., -60., 0.);
    run(&mut w, 6);
    assert_eq!(w.body_centre[b].x, 1.2);
    assert!(w.body_vel[b].y < -60.0);
}

/// Every shape dropped, turned, on flat rock and on a static box.
#[test]
fn every_shape_comes_to_rest_and_parks() {
    let turn = Quat::new(0.9, 0.2, 0.1, -0.15).normalize();
    for ground in [true, false] {
        let mut w = World::new();
        if ground {
            apply(&mut w, &rock());
        } else {
            floor(&mut w, 0.0);
        }
        parking(&mut w);
        let bodies: Vec<usize> = [
            boxed(v(0., 2., 0.), v(0.5, 0.3, 0.8)),
            spec(SHAPE_CAPSULE, v(4., 2., 0.), v(0.3, 0.6, 0.)),
            prism(v(-4., 2., 0.), 8, 0.5, 0.4),
        ]
        .into_iter()
        .map(|s| loose(&mut w, ShapeSpec { rot: turn, ..s }))
        .collect();
        run(&mut w, 1200);
        for (&b, rest) in bodies.iter().zip([0.3, 0.3, 0.4]) {
            println!("ground {ground}: {:?} v {}", w.body_centre[b], w.body_vel[b].length());
            assert!((w.body_centre[b].y - rest).abs() < 2e-3, "rests at {}", w.body_centre[b].y);
        }
        println!("parked {:?}", w.shapes.iter().map(|s| (s.parked, s.still)).collect::<Vec<_>>());
        assert!(bodies.iter().all(|&b| w.shapes.iter().any(|s| s.segment == b as u32 && s.parked)));
    }
}

#[test]
fn a_crate_floats_at_its_draught() {
    let mut w = World::new();
    apply(&mut w, &[cmd(CMD_SET_WATER, 0, 0, &[0.0, 1000.0, 0.0, 0.0, 0.0, 0.0])]);
    let b = loose(&mut w, boxed(v(0., 0.5, 0.), v(0.5, 0.25, 0.5)));
    let c = loose(&mut w, spec(SHAPE_SPHERE, v(3., 0.5, 0.), v(0.4, 0., 0.)));
    run(&mut w, 1800);
    println!("box {:?}, ball {:?}", w.body_centre[b], w.body_centre[c]);
    assert!(w.body_centre[b].y.abs() < 5e-3);
    assert!(w.body_centre[c].y.abs() < 5e-3);
}

fn stack(w: &mut World, n: usize) -> Vec<usize> {
    (0..n).map(|k| loose(w, boxed(v(0., 0.5 + k as Real, 0.), v(0.5, 0.5, 0.5)))).collect()
}

/// Stands for a minute awake within a millimetre, then parks once parking is on.
fn stands(mut w: World, bodies: &[usize], settle: usize) {
    run(&mut w, settle);
    let start = w.body_centre.clone();
    let mut worst: Real = 0.0;
    for _ in 0..3600 {
        step(&mut w);
        for &b in bodies {
            worst = worst.max((w.body_centre[b] - start[b]).length());
        }
    }
    println!("{} solids: worst drift {} mm", bodies.len(), worst * 1000.0);
    assert!(worst < 1e-3);
    parking(&mut w);
    run(&mut w, 200);
    assert!(bodies.iter().all(|&b| w.shapes.iter().any(|s| s.segment == b as u32 && s.parked)));
    let rest = w.body_centre.clone();
    run(&mut w, 60);
    assert_eq!(w.body_centre, rest);
}

#[test]
fn a_stack_of_ten_boxes_stands_for_a_minute_and_sleeps() {
    let mut w = World::new();
    floor(&mut w, 0.0);
    let b = stack(&mut w, 10);
    stands(w, &b, 600);
}

#[test]
fn a_pile_of_five_hulls_stands_for_a_minute_and_sleeps() {
    let mut w = World::new();
    floor(&mut w, 0.0);
    // Three below, two across the gaps between them.
    let mut b: Vec<usize> = [-1.05, 0.0, 1.05].iter().map(|&x| loose(&mut w, prism(v(x, 0.4, 0.), 8, 0.5, 0.4))).collect();
    b.extend([-0.52, 0.52].iter().map(|&x| loose(&mut w, prism(v(x, 1.25, 0.), 6, 0.45, 0.4))));
    stands(w, &b, 240);
}

#[test]
fn a_sliding_box_slows_by_mu_g() {
    let mut w = World::new();
    floor(&mut w, 0.0);
    let mu = 0.3;
    apply(&mut w, &[cmd(CMD_SET_CONTACT, 0, 0, &[mu, 2.0])]);
    let b = loose(&mut w, boxed(v(-10., 0.25, 0.), v(0.5, 0.25, 0.5)));
    run(&mut w, 10);
    w.body_vel[b] = v(6., 0., 0.);
    run(&mut w, 60);
    let slows = 6.0 - w.body_vel[b].x;
    println!("slowed by {slows} m/s in a second, mu g = {}", mu * 9.81);
    assert!((slows / (mu * 9.81) - 1.0).abs() < 0.05);
    run(&mut w, 120);
    assert!(w.body_vel[b].length() < 1e-3);
}

/// A heap of every shape falling on a static hull, a rover and rock, parking on.
fn heap(threads: u32) -> World {
    let mut w = World::new();
    w.threads = threads;
    apply(&mut w, &rock());
    rover(&mut w, 0.3);
    collides(&mut w, 0, 0);
    fixed(&mut w, prism(v(3., 0.3, 0.), 7, 1.0, 0.4));
    parking(&mut w);
    for k in 0..24 {
        let at = v((k % 4) as Real * 0.9 - 0.5, 1.5 + (k / 4) as Real * 0.9, (k % 3) as Real * 0.7 - 0.7);
        let rot = Quat::new(1.0, 0.1 * k as Real, 0.3, -0.05 * k as Real).normalize();
        let s = match k % 4 {
            0 => boxed(at, v(0.3, 0.2, 0.25)),
            1 => spec(SHAPE_SPHERE, at, v(0.25, 0., 0.)),
            2 => spec(SHAPE_CAPSULE, at, v(0.15, 0.25, 0.)),
            _ => prism(at, 5, 0.3, 0.2),
        };
        loose(&mut w, ShapeSpec { rot, amount: 20.0, ..s });
    }
    w
}

#[test]
fn a_heap_is_the_same_on_any_threads_and_from_a_save() {
    let hashes = |threads: u32| {
        let mut w = heap(threads);
        let mut out = Vec::new();
        for _ in 0..6 {
            run(&mut w, 60);
            out.push(state_hash(&w));
        }
        (out, w)
    };
    let (one, w) = hashes(1);
    assert_eq!(hashes(2).0, one);
    assert_eq!(hashes(8).0, one);
    let mut back = World::load(&w.save()).unwrap();
    let mut w = w;
    run(&mut w, 60);
    run(&mut back, 60);
    assert_eq!(state_hash(&w), state_hash(&back));
}

#[test]
fn a_parked_stack_wakes_when_hit_and_not_before() {
    let mut w = World::new();
    floor(&mut w, 0.0);
    let b = stack(&mut w, 3);
    parking(&mut w);
    run(&mut w, 200);
    let still = |w: &World| b.iter().filter(|&&b| w.shapes.iter().any(|s| s.segment == b as u32 && s.parked)).count();
    assert_eq!(still(&w), 3);
    let ball = loose(&mut w, ShapeSpec { amount: 4000.0, ..spec(SHAPE_SPHERE, v(-3., 2.5, 0.), v(0.3, 0., 0.)) });
    w.body_vel[ball] = v(12., 0., 0.);
    let before = w.body_centre[b[2]];
    run(&mut w, 8);
    assert_eq!((still(&w), w.body_centre[b[2]]), (3, before));
    run(&mut w, 60);
    assert!(w.body_centre[b[2]].x > 0.3, "knocked off: {:?}", w.body_centre[b[2]]);
}

#[test]
fn a_crate_rests_on_a_planet_where_down_is_sideways() {
    let mut w = World::new();
    let r = 100.0;
    apply(&mut w, &[cmd(CMD_SET_PLANET, 0, 0, &[0.0, 0.0, 0.0, r, 9.81, 0.0]), cmd(CMD_SET_PLANET_GROUND, 0, 0, &[0.8])]);
    parking(&mut w);
    let b = loose(&mut w, boxed(v(r + 1.0, 0., 0.), v(0.3, 0.5, 0.5)));
    run(&mut w, 400);
    println!("crate at {:?}", w.body_centre[b]);
    // Its corners touch the round ground first, 2.5 mm below the top of the sphere.
    assert!((w.body_centre[b].length() - (r + 0.3)).abs() < 5e-3);
    assert!(w.shapes[0].parked);
}

/// The scene of `test/solid.test.ts`, which must end on this hash in WebAssembly too.
#[test]
fn a_falling_heap_ends_on_the_web_builds_hash() {
    let mut w = World::new();
    fixed(&mut w, ShapeSpec { amount: 0.0, ..boxed(v(0., -0.5, 0.), v(20., 0.5, 20.)) });
    parking(&mut w);
    for k in 0..24u32 {
        let f = |x: u32| x as Real;
        let at = v(f(k % 3) * 0.75 - 0.75, 1.0 + f(k / 3) * 0.75, f(k % 2) * 0.5);
        let s = match k % 4 {
            0 => boxed(at, v(0.25, 0.25, 0.5)),
            1 => spec(SHAPE_SPHERE, at, v(0.25, 0., 0.)),
            2 => spec(SHAPE_CAPSULE, at, v(0.125, 0.25, 0.)),
            _ => hull(at, vec![v(-0.25, -0.25, -0.25), v(0.25, -0.25, -0.25), v(0., -0.25, 0.25), v(0., 0.25, 0.)]),
        };
        w.add_solid(false, Vec3::ZERO, v(f(k % 5), 1.0, -f(k % 7)), &[ShapeSpec { amount: 25.0, by_mass: true, ..s }]).unwrap();
    }
    run(&mut w, 240);
    assert_eq!(format!("{:016x}", state_hash(&w)), "b84c09036599e64d");
}

/// Soft ground damps a solid by the mass on each corner (plan 038, 38.9). With the material's own
/// damper alone the heavy rock took 602 steps to park, and left the sand at 2 m/s.
#[test]
fn a_rock_dropped_on_sand_soon_rests_and_does_not_bounce() {
    for (size, mass, within) in [(0.4, 8.0, 130), (1.0, 130.0, 130), (2.4, 1800.0, 180)] {
        let mut w = World::new();
        let mut t = Terrain::flat(2, 2, -100.0, -100.0, 200.0, 0.8);
        t.set_material(1, 5.0e6, 2.0e4, 0.55, 50e3, 0.5); // SAND in src/surface.ts
        t.cell_material.fill(1);
        w.terrain = Some(t);
        parking(&mut w);
        let lump = [
            v(-0.25, -0.2, -0.22), v(0.24, -0.2, -0.25), v(0.27, -0.2, 0.2), v(-0.2, -0.2, 0.26),
            v(-0.12, 0.18, -0.2), v(0.2, 0.1, -0.1), v(0.12, 0.22, 0.14), v(-0.24, 0.05, 0.1),
        ];
        let s = ShapeSpec { amount: mass, by_mass: true, ..hull(v(0.0, 0.2 * size + 1.0, 0.0), lump.map(|p| p * size).to_vec()) };
        let b = w.add_solid(false, v(0.3, 0.0, 0.0), v(0.4, 0.0, 0.7), &[s]).unwrap() as usize;
        let mut up: Real = 0.0;
        let rested = (0..1000).find(|_| {
            step(&mut w);
            up = up.max(w.body_vel[b].y);
            w.shapes[0].parked
        });
        assert!(up < 0.4, "{mass} kg left the sand at {up} m/s");
        assert!(rested.is_some_and(|n| n < within), "{mass} kg took {rested:?} steps to park");
    }
}

/// Eight nodes at the corners of a box, all their mass, on a never-live segment, every node and
/// `beams` edges flagged as surface; with `skin`, their hull rides them.
fn case(w: &mut World, at: Vec3, half: Vec3, skin: bool) -> u32 {
    let s = w.add_segment(u32::MAX, beam_core::segment::SEG_NEVER_LIVE, 0., 0.).unwrap();
    let first = w.node_count();
    let points: Vec<Vec3> = (0..8)
        .map(|k| v(if k & 1 == 0 { -half.x } else { half.x }, if k & 2 == 0 { -half.y } else { half.y }, if k & 4 == 0 { -half.z } else { half.z }))
        .collect();
    for &p in &points {
        let i = w.add_node(at + p, 0.05, 0.05).index;
        assert!(w.assign_node_segment(i, s));
    }
    for a in 0..8u32 {
        for b in a + 1..8 {
            if (a ^ b).count_ones() == 1 {
                let rest = (points[a as usize] - points[b as usize]).length();
                w.add_beam(first + a, first + b, BeamSpec { rest, compliance: 1e-6, damping: 0., yield_strain: 1., break_strain: 2. });
            }
        }
    }
    collides(w, 0, 0);
    if skin {
        assert!(w.add_shapes(s, &[ShapeSpec { amount: 0.0, ..hull(at, points) }]));
    } else {
        w.make_rigid(&[s]).unwrap();
    }
    s
}

#[test]
fn a_skin_weighs_nothing_and_closes_the_net() {
    for skin in [false, true] {
        let mut w = World::new();
        floor(&mut w, 0.0);
        let s = case(&mut w, v(0., 0.56, 0.), v(1., 0.5, 1.), skin);
        let b = w.segment_body(s) as usize;
        assert!((w.body_mass[b] - 160.0).abs() < 1e-9);
        // A ball smaller than the opening between the corners.
        let ball = loose(&mut w, ShapeSpec { amount: 5.0, by_mass: true, ..spec(SHAPE_SPHERE, v(0.1, 2., 0.2), v(0.15, 0., 0.)) });
        run(&mut w, 240);
        let y = w.body_centre[ball].y;
        if skin {
            // The skin runs through the node centres: 1 m of case, then the ball.
            assert!((y - 1.15).abs() < 1e-3, "the ball lies on the lid, at {y}");
            assert!(w.solids.contacts.iter().all(|c| c.key[1] == 0), "only shapes meet: the skin stands for its nodes");
        } else {
            assert!(y < 0.3, "the ball fell through the net, to {y}");
        }
    }
}

#[test]
fn a_skin_leaves_the_water_to_the_hull() {
    let mut w = World::new();
    apply(&mut w, &[cmd(CMD_SET_WATER, 0, 0, &[0.0, 1000.0, 0.0, 0.0, 0.0, 0.0])]);
    let s = case(&mut w, v(0., -5., 0.), v(1., 0.5, 1.), true);
    run(&mut w, 30);
    // Nothing but its weight moves it: a solid of its size and mass would shoot up.
    let b = w.segment_body(s) as usize;
    assert!(w.body_vel[b].y < -4.0, "{}", w.body_vel[b].y);
}

#[test]
fn a_skin_leaves_the_blast_to_the_frame() {
    let thrown = [false, true].map(|skin| {
        let mut w = World::new();
        let s = case(&mut w, v(0., 5., 0.), v(1., 0.5, 1.), skin);
        w.blast(v(-6., 5., 0.), 20.0, 100.0, u32::MAX).unwrap();
        run(&mut w, 60);
        w.body_vel[w.segment_body(s) as usize]
    });
    assert!(thrown[0].x > 0.1, "{:?}", thrown[0]);
    assert!((thrown[1] - thrown[0]).length() < 1e-9 * thrown[0].length(), "{thrown:?}");
}

#[test]
fn a_solid_of_shapes_alone_needs_a_mass() {
    let mut w = World::new();
    assert!(w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[ShapeSpec { amount: 0.0, ..boxed(Vec3::ZERO, v(1., 1., 1.)) }]).is_none());
}
