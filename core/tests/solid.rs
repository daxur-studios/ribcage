//! Plan 031, phase 31.1: solids exist. They fall and spin with momentum and energy kept, static
//! ones stay put, shapes ride a never-live segment with its nodes, and all of it saves, replays and
//! refuses bad input. Contact comes in 31.2.
use beam_core::{
    body::NO_BODY,
    command::*,
    maths::{Quat, Sym3},
    real::{Real, Vec3},
    segment::SEG_NEVER_LIVE,
    sim::{state_hash, step, total_energy},
    solid::{ShapeSpec, SHAPE_BOX, SHAPE_CAPSULE, SHAPE_HULL, SHAPE_SPHERE},
    terrain::Terrain,
    world::{BeamSpec, World},
};

fn v(x: Real, y: Real, z: Real) -> Vec3 {
    Vec3::new(x, y, z)
}

fn spec(kind: u32, at: Vec3, size: Vec3) -> ShapeSpec {
    ShapeSpec { kind, at, rot: Quat::IDENTITY, size, amount: 500.0, by_mass: false, points: Vec::new() }
}

fn hull(at: Vec3, points: Vec<Vec3>) -> ShapeSpec {
    ShapeSpec { points, ..spec(SHAPE_HULL, at, Vec3::ZERO) }
}

fn corners(h: Vec3) -> Vec<Vec3> {
    (0..8).map(|k| v(if k & 1 == 0 { -h.x } else { h.x }, if k & 2 == 0 { -h.y } else { h.y }, if k & 4 == 0 { -h.z } else { h.z })).collect()
}

fn near(a: Real, b: Real, tol: Real) {
    assert!((a - b).abs() <= tol * b.abs().max(1.0), "{a} is not {b}");
}

fn entries(i: Sym3) -> [Real; 6] {
    [i.xx, i.yy, i.zz, i.xy, i.xz, i.yz]
}

/// Momentum and angular momentum about the origin of every body.
fn totals(w: &World) -> (Vec3, Vec3) {
    let (mut p, mut l) = (Vec3::ZERO, Vec3::ZERO);
    for b in (0..w.body_slot_count()).filter(|&b| w.body_alive(b)) {
        let u = b as usize;
        let m = w.body_vel[u] * w.body_mass[u];
        p = p + m;
        l = l + w.body_centre[u].cross(m) + w.body_spin(b);
    }
    (p, l)
}

fn cmd(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn send(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut out = Vec::new();
    apply_commands(w, cmds, &mut out);
    assert_eq!(out.len(), cmds.len());
    out
}

#[test]
fn a_hull_of_a_box_is_the_box() {
    let h = v(0.5, 1.0, 1.5);
    // Points inside, on a face, on an edge and twice over change nothing.
    let mut points = corners(h);
    points.extend([Vec3::ZERO, v(0.5, 0.2, 0.1), v(0.5, 1.0, 0.3), v(0.5, 1.0, 1.5)]);
    let turn = Quat::new(0.8, 0.1, -0.3, 0.5).normalize();
    let mut w = World::new();
    let a = w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[ShapeSpec { rot: turn, ..spec(SHAPE_BOX, v(3., 4., 5.), h) }]).unwrap() as usize;
    let moved: Vec<Vec3> = points.iter().map(|&p| turn.rotate(p) + v(1., 1., 1.)).collect();
    let b = w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[hull(v(2., 3., 4.), moved)]).unwrap() as usize;
    near(w.body_mass[a], 3000.0, 1e-12);
    near(w.body_mass[b], 3000.0, 1e-9);
    assert!((w.body_centre[a] - w.body_centre[b]).length() < 1e-9);
    for (x, y) in entries(w.body_inertia[a]).into_iter().zip(entries(w.body_inertia[b])) {
        near(y, x, 1e-9);
    }
    let faces = &w.shapes[1].hull;
    assert_eq!((faces.normals.len(), faces.points.len(), faces.corners.len()), (6, 8, 24));
    for (n, d) in faces.normals.iter().zip(&faces.planes) {
        assert!(*d > 0.0 && faces.points.iter().all(|p| n.dot(*p) < d + 1e-9));
    }
}

#[test]
fn round_shapes_weigh_what_they_should() {
    let mut w = World::new();
    let ball = w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[ShapeSpec { amount: 10.0, by_mass: true, ..spec(SHAPE_SPHERE, Vec3::ZERO, v(2., 0., 0.)) }]).unwrap();
    near(w.body_mass[ball as usize], 10.0, 1e-12);
    near(w.body_inertia[ball as usize].xx, 0.4 * 10.0 * 4.0, 1e-12);
    // The capsule against thin slices along its axis.
    let (r, h) = (0.4, 0.7);
    let rod = w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[spec(SHAPE_CAPSULE, Vec3::ZERO, v(r, h, 0.))]).unwrap() as usize;
    let n = 200_000;
    let dy = 2.0 * (r + h) / n as Real;
    let (mut mass, mut along, mut across) = (0.0, 0.0, 0.0);
    for k in 0..n {
        let y = -(r + h) + (k as Real + 0.5) * dy;
        let over = (y.abs() - h).max(0.0);
        let r2 = r * r - over * over;
        let m = 500.0 * beam_core::maths::PI * r2 * dy;
        mass += m;
        along += m * r2 / 2.0;
        across += m * (r2 / 4.0 + y * y);
    }
    near(w.body_mass[rod], mass, 1e-8);
    near(w.body_inertia[rod].yy, along, 1e-8);
    near(w.body_inertia[rod].xx, across, 1e-8);
}

/// A box, a capsule, a tetrahedron and an off-centre pair, all thrown and spinning.
fn thrown() -> World {
    let mut w = World::new();
    let spin = v(3., -5., 2.);
    let tetra = vec![v(0., 0., 0.), v(1., 0., 0.), v(0., 1.5, 0.), v(0., 0., 0.7)];
    let sets = [
        vec![spec(SHAPE_BOX, v(0., 50., 0.), v(0.2, 0.5, 1.0))],
        vec![spec(SHAPE_CAPSULE, v(5., 50., 0.), v(0.3, 0.8, 0.))],
        vec![hull(v(10., 50., 0.), tetra)],
        vec![spec(SHAPE_SPHERE, v(15., 50., 0.), v(0.5, 0., 0.)), spec(SHAPE_BOX, v(16., 50.5, 0.), v(0.5, 0.1, 0.1))],
    ];
    for s in &sets {
        w.add_solid(false, v(1., 20., -2.), spin, s).unwrap();
    }
    w
}

#[test]
fn solids_fall_and_spin_with_momentum_and_energy_kept() {
    let mut w = thrown();
    let (p0, _) = totals(&w);
    let spin0: Vec<Vec3> = (0..4).map(|b| w.body_spin(b)).collect();
    let (e0, c0, mass) = (total_energy(&w), w.body_centre.clone(), w.body_mass.iter().sum::<Real>());
    let t = 300;
    for _ in 0..t {
        step(&mut w);
    }
    let seconds = t as Real * beam_core::STEP_SECONDS;
    let (p1, _) = totals(&w);
    near(p1.x, p0.x, 1e-9);
    near(p1.z, p0.z, 1e-9);
    let g = beam_core::sim::gravity_at(Vec3::ZERO).y;
    near(p1.y - p0.y, mass * g * seconds, 1e-9);
    for b in 0..4 {
        assert!((w.body_spin(b as u32) - spin0[b]).length() < 1e-6 * spin0[b].length(), "spin of {b}");
        assert!(w.body_rot[b] != Quat::IDENTITY);
        near(w.body_centre[b].x, c0[b].x + seconds, 1e-9);
    }
    // What a fall in substeps loses by itself, `m g² T h / 2`, and nothing beside it.
    near(total_energy(&w), e0 - mass * g * g * seconds * beam_core::STEP_SECONDS / 4.0 / 2.0, 1e-7);
}

#[test]
fn threads_and_modes_change_nothing() {
    let run = |threads: usize, set: &[Command]| {
        let mut w = thrown();
        w.threads = threads as _;
        assert!(send(&mut w, set).iter().all(|&r| r != REJECTED));
        for _ in 0..120 {
            step(&mut w);
        }
        (state_hash(&w), w.body_centre[0])
    };
    let one = run(1, &[]);
    assert_eq!(run(2, &[]), one);
    assert_eq!(run(8, &[]), one);
    // Parking on: a falling solid keeps falling.
    let park = run(1, &[cmd(CMD_SET_SLEEPING, 2, 0, [0.; 6])]);
    assert_eq!(park.1, one.1);
}

#[test]
fn a_static_solid_never_moves() {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(17, 17, -8., -8., 1., 0.8));
    let slab = w.add_solid(true, Vec3::ZERO, Vec3::ZERO, &[spec(SHAPE_BOX, v(0., 5., 0.), v(4., 0.5, 4.))]).unwrap();
    let n = w.add_node(v(0., 5., 0.), 1., 0.1).index;
    assert!(!w.assign_node_segment(n, slab));
    assert_eq!(w.make_rigid(&[slab]), None);
    assert_eq!(w.segment_body(slab), NO_BODY);
    let before = w.shapes.clone();
    for _ in 0..60 {
        step(&mut w);
    }
    assert_eq!(w.shapes, before);
    assert!(w.pos[n as usize].y < 5.0, "nothing holds the node up yet");
    // The ground takes it along when the world's origin moves.
    assert_eq!(send(&mut w, &[cmd(CMD_REBASE, 0, 0, [100., 0., -50., 0., 0., 0.])]), [1]);
    assert_eq!(w.shape_pose(0).0, v(100., 5., -50.));
}

/// A never-live part of eight nodes at `at`, joined to a loose node by a beam; the part's segment.
fn part(w: &mut World, at: Vec3) -> u32 {
    let s = w.add_segment(u32::MAX, SEG_NEVER_LIVE, 0., 0.).unwrap();
    let first = w.node_count();
    for p in corners(v(0.5, 0.5, 0.5)) {
        let i = w.add_node(at + p, 0.1, 0.05).index;
        assert!(w.assign_node_segment(i, s));
        w.vel[i as usize] = v(2., 0., 1.);
    }
    let tip = w.add_node(at + v(1.5, 0.5, 0.5), 0.5, 0.05).index;
    w.vel[tip as usize] = v(2., 0., 1.);
    w.add_beam(first + 7, tip, BeamSpec { rest: 1.0, compliance: 1e-6, damping: 0., yield_strain: 1., break_strain: 2. });
    s
}

#[test]
fn shapes_ride_a_part_with_its_nodes() {
    let mut w = World::new();
    let s = part(&mut w, v(0., 50., 0.));
    assert!(w.add_shapes(s, &[spec(SHAPE_BOX, v(0., 51., 0.), v(0.5, 0.5, 0.5))]));
    let b = w.segment_body(s) as usize;
    near(w.body_mass[b], 580.0, 1e-12);
    near(w.seg_mass[s as usize], 580.0, 1e-12);
    near(w.body_centre[b].y, 50.0 + 500.0 / 580.0, 1e-12);
    let props = w.segment_centre_and_inertia(s).unwrap();
    for (x, y) in props.inertia.into_iter().zip(entries(w.body_world_inertia(b as u32))) {
        near(x, y, 1e-9);
    }
    w.body_omega[b] = v(1., 2., 3.);
    for _ in 0..50 {
        step(&mut w);
    }
    // Coming apart and together again, adding a second shape and losing a node keep the motion.
    let (p0, l0) = totals(&w);
    let (pose, e0) = (w.shape_pose(0), total_energy(&w));
    assert!(w.release(&[s]));
    let b = w.segment_body(s);
    assert!(b != NO_BODY, "a part with shapes is never left loose");
    let (p1, l1) = totals(&w);
    assert!((p1 - p0).length() < 1e-8 * p0.length() && (l1 - l0).length() < 1e-8 * l0.length());
    near(total_energy(&w), e0, 1e-9);
    assert!((w.shape_pose(0).0 - pose.0).length() < 1e-9);
    let omega = w.body_omega[b as usize];
    assert!(w.add_shapes(s, &[spec(SHAPE_SPHERE, w.shape_pose(0).0, v(0.2, 0., 0.))]));
    assert!((w.body_omega[b as usize] - omega).length() < 1e-9);
    w.delete_node(0);
    near(w.body_mass[w.segment_body(s) as usize], 570.0 + 500.0 * 4.0 / 3.0 * beam_core::maths::PI * 0.008, 1e-9);
    assert!((w.body_omega[w.segment_body(s) as usize] - omega).length() < 1e-9);
    // Without its shapes it is the lattice part again; the whole craft takes them along when it goes.
    assert!(w.remove_shapes(s) && !w.remove_shapes(s));
    near(w.body_mass[w.segment_body(s) as usize], 70.0, 1e-9);
    assert!(w.add_shapes(s, &[spec(SHAPE_SPHERE, v(0., 50., 0.), v(0.2, 0., 0.))]));
    assert_eq!(send(&mut w, &[cmd(CMD_RETIRE_VESSEL, 1, 0, [0.; 6])]), [1]);
    assert!(w.shapes.is_empty() && w.body_count() == 0);
}

#[test]
fn a_solid_goes_when_its_shapes_do() {
    let mut w = thrown();
    assert_eq!(send(&mut w, &[cmd(CMD_REMOVE_SHAPES, 1, 0, [0.; 6]), cmd(CMD_REMOVE_SHAPES, 1, 0, [0.; 6])]), [1, REJECTED]);
    assert_eq!((w.body_count(), w.segment_body(1)), (3, NO_BODY));
    step(&mut w);
}

#[test]
fn commands_build_the_same_world_or_nothing() {
    let turn = cmd(CMD_SHAPE_TURN, 0, 0, [1., 0., 0., 0., 500., 0.]);
    let pts = cmd(CMD_HULL_POINTS, 0, 0, [0., 0., 0., 1., 0., 0.]);
    let list = [
        cmd(CMD_ADD_SOLID, 0, 6, [1., 2., 3., 4., 5., 6.]),
        cmd(CMD_SHAPE, SHAPE_BOX, 0, [0., 9., 0., 1., 1., 1.]),
        turn,
        cmd(CMD_SHAPE, SHAPE_HULL, 4, [0., 11., 0., 0., 0., 0.]),
        turn,
        pts,
        cmd(CMD_HULL_POINTS, 0, 0, [0., 1., 0., 0., 0., 1.]),
    ];
    let mut w = World::new();
    assert_eq!(send(&mut w, &list), [0; 7]);
    let mut direct = World::new();
    let tetra = vec![Vec3::ZERO, v(1., 0., 0.), v(0., 1., 0.), v(0., 0., 1.)];
    direct.add_solid(false, v(1., 2., 3.), v(4., 5., 6.), &[spec(SHAPE_BOX, v(0., 9., 0.), v(1., 1., 1.)), hull(v(0., 11., 0.), tetra)]).unwrap();
    assert_eq!(state_hash(&w), state_hash(&direct));

    let before = state_hash(&w);
    let shape = cmd(CMD_SHAPE, SHAPE_BOX, 0, [0., 0., 0., 1., 1., 1.]);
    let solid = |n: u32| cmd(CMD_ADD_SOLID, 0, n, [0.; 6]);
    let bad: Vec<Vec<Command>> = vec![
        vec![solid(0)],
        vec![solid(2), shape],
        vec![solid(1), shape],
        vec![cmd(CMD_ADD_SOLID, 2, 2, [0.; 6]), shape, turn],
        vec![cmd(CMD_ADD_SOLID, 0, 2, [Real::NAN, 0., 0., 0., 0., 0.]), shape, turn],
        vec![solid(2), cmd(CMD_SHAPE, 4, 0, shape.f), turn],
        vec![solid(2), cmd(CMD_SHAPE, SHAPE_BOX, 0, [0., 0., 0., 1., 0., 1.]), turn],
        vec![solid(2), shape, cmd(CMD_SHAPE_TURN, 0, 0, [0., 0., 0., 0., 500., 0.])],
        vec![solid(2), shape, cmd(CMD_SHAPE_TURN, 0, 0, [1., 0., 0., 0., 0., 0.])],
        vec![solid(2), shape, cmd(CMD_ADD_NODE, 0, 0, [0., 0., 0., 1., 0.1, 0.])],
        // A flat hull.
        vec![solid(4), cmd(CMD_SHAPE, SHAPE_HULL, 4, [0.; 6]), turn, pts, cmd(CMD_HULL_POINTS, 0, 0, [0., 1., 0., 1., 1., 0.])],
        vec![cmd(CMD_ADD_SHAPES, 9, 2, [0.; 6]), shape, turn],
        vec![shape],
    ];
    for b in &bad {
        assert_eq!(send(&mut w, b)[0], REJECTED, "{b:?}");
        // A stray payload record must not have been taken for something else.
        if b.iter().all(|c| c.kind != CMD_ADD_NODE) {
            assert_eq!(state_hash(&w), before, "{b:?}");
        } else {
            w.delete_node(0);
            w = World::new();
            send(&mut w, &list);
        }
    }
    // A live segment takes no shape.
    let live = w.add_segment(u32::MAX, 0, 0., 0.).unwrap();
    assert!(!w.add_shapes(live, &[spec(SHAPE_SPHERE, Vec3::ZERO, v(1., 0., 0.))]));
}

#[test]
fn a_save_steps_on_to_the_same_hash() {
    let mut w = thrown();
    w.add_solid(true, Vec3::ZERO, Vec3::ZERO, &[hull(Vec3::ZERO, corners(v(1., 1., 1.)))]).unwrap();
    let s = part(&mut w, v(30., 50., 0.));
    assert!(w.add_shapes(s, &[spec(SHAPE_BOX, v(30., 51., 0.), v(0.5, 0.5, 0.5))]));
    for _ in 0..30 {
        step(&mut w);
    }
    let mut back = World::load(&w.save()).unwrap();
    for _ in 0..30 {
        step(&mut w);
        step(&mut back);
    }
    assert_eq!(state_hash(&w), state_hash(&back));
}

#[test]
fn on_a_planet_a_solid_falls_towards_it() {
    let mut w = World::new();
    let radius = 6.0e5;
    w.planet = Some(beam_core::planet::Planet { centre: Vec3::ZERO, mu: 9.81 * radius * radius, radius, sea_radius: 0.0, r_min: radius * 0.5 });
    w.planet_ever = true;
    let b = w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[spec(SHAPE_BOX, v(radius + 1000., 0., 0.), v(1., 1., 1.))]).unwrap() as usize;
    let e0 = total_energy(&w);
    for _ in 0..60 {
        step(&mut w);
    }
    let g = 9.81 * (radius / (radius + 1000.0)) * (radius / (radius + 1000.0));
    near(w.body_vel[b].x, -g * 60.0 * beam_core::STEP_SECONDS, 1e-3);
    near(total_energy(&w), e0, 1e-6);
}
