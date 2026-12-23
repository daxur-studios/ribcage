//! Plan 038, phase 38.8: blasts push rigid solids by the faces that look at them, and the loose
//! pieces' rest rules reach solids of shapes alone.
use beam_core::{
    blast::{impulse_per_area, WAKE_BLAST},
    command::*,
    event::EVENT_UNPARK,
    maths::{Quat, PI},
    real::{Real, Vec3},
    segment::SEG_NEVER_LIVE,
    sim::{state_hash, step},
    solid::{ShapeSpec, SHAPE_BOX, SHAPE_CAPSULE, SHAPE_HULL, SHAPE_SPHERE},
    world::World,
};

fn v(x: Real, y: Real, z: Real) -> Vec3 {
    Vec3::new(x, y, z)
}

fn spec(kind: u32, at: Vec3, size: Vec3) -> ShapeSpec {
    ShapeSpec { kind, at, rot: Quat::IDENTITY, size, amount: 100.0, by_mass: true, points: Vec::new() }
}

/// A lump with no two faces alike, about half a metre across.
fn rock(at: Vec3) -> ShapeSpec {
    let points = vec![
        v(-0.25, -0.2, -0.22), v(0.24, -0.2, -0.25), v(0.27, -0.2, 0.2), v(-0.2, -0.2, 0.26),
        v(-0.12, 0.18, -0.2), v(0.2, 0.1, -0.1), v(0.12, 0.22, 0.14), v(-0.24, 0.05, 0.1),
    ];
    ShapeSpec { points, ..spec(SHAPE_HULL, at, Vec3::ZERO) }
}

fn loose(w: &mut World, s: ShapeSpec) -> usize {
    w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[s]).unwrap() as usize
}

fn send(w: &mut World, kind: u32, a: u32, f: [Real; 6]) {
    let mut out = Vec::new();
    apply_commands(w, &[Command { kind, a, b: 0, reserved: 0, f }], &mut out);
    assert_ne!(out[0], u32::MAX);
}

fn parking(w: &mut World, settle: Real, nudge: Real) {
    send(w, CMD_SET_SLEEPING, 2, [settle, nudge, 0., 0., 0., 0.]);
}

/// Steps the world and one with no blast until the front has passed: what the blast gave a body.
fn given(s: ShapeSpec, centre: Vec3, kg: Real) -> (Vec3, Vec3, Vec3) {
    let make = || {
        let mut w = World::new();
        let b = loose(&mut w, s.clone());
        (w, b)
    };
    let ((mut w, b), (mut calm, _)) = (make(), make());
    w.blast(centre, kg, 100.0, u32::MAX).unwrap();
    let mut row = Vec3::ZERO;
    for _ in 0..200 {
        step(&mut w);
        step(&mut calm);
        if let [.., x, y, z, _, _, _] = w.blast.last[..] {
            row = v(x, y, z);
        }
        if w.blast.fronts.is_empty() {
            return ((w.body_vel[b] - calm.body_vel[b]) * w.body_mass[b], w.body_spin(b as u32), row);
        }
    }
    panic!("the front never passed");
}

fn near(a: Vec3, b: Vec3, tol: Real) {
    assert!((a - b).length() <= tol * b.length().max(1e-9), "{a:?} is not {b:?}");
}

/// Each shape square on takes what its lit side catches (it falls a little before the front comes), the row's total is what the body gained,
/// and only a lopsided one is turned.
#[test]
fn a_solid_takes_the_law_on_the_side_that_looks_at_the_blast() {
    let (r, kg) = (10.0, 5.0);
    let at = v(r, 0., 0.);
    let i = |r: Real| impulse_per_area(r, kg);
    // The box's near face is half a metre closer than its middle; its sides are edge on.
    let (p, l, row) = given(spec(SHAPE_BOX, at, v(0.5, 0.3, 0.2)), Vec3::ZERO, kg);
    near(p, v(i(r - 0.5) * 0.6 * 0.4, 0., 0.), 1e-3);
    near(row, p, 1e-3);
    assert!(l.length() < 1e-9, "{l:?}");
    let (p, l, _) = given(spec(SHAPE_SPHERE, at, v(0.4, 0., 0.)), Vec3::ZERO, kg);
    near(p, v(i(r) * 2. / 3. * PI * 0.16, 0., 0.), 1e-3);
    assert!(l.length() < 1e-9, "{l:?}");
    // A capsule standing across the front, then end on.
    let (p, _, _) = given(spec(SHAPE_CAPSULE, at, v(0.2, 0.5, 0.)), Vec3::ZERO, kg);
    near(p, v(i(r) * (2. / 3. * PI * 0.04 + 0.5 * PI * 0.2), 0., 0.), 1e-3);
    let (p, _, _) = given(spec(SHAPE_CAPSULE, v(0., r, 0.), v(0.2, 0.5, 0.)), Vec3::ZERO, kg);
    near(p, v(0., i(r) * 2. / 3. * PI * 0.04, 0.), 1e-3);
    let (p, l, row) = given(rock(at), Vec3::ZERO, kg);
    near(row, p, 1e-3);
    assert!(p.x > 0.8 * p.length() && l.length() > 0.01 * p.length(), "{p:?} {l:?}");
}

/// A ball of many faces takes nearly what a ball does, so the two rules are one.
#[test]
fn many_flat_faces_take_what_a_ball_takes() {
    let mut points = vec![v(0., 0.4, 0.), v(0., -0.4, 0.)];
    for ring in [-0.75, -0.25, 0.25, 0.75] {
        for k in 0..8 {
            let (up, round) = (0.5 * PI * ring * 0.8, 2.0 * PI * k as Real / 8.0);
            points.push(v(0.4 * up.cos() * round.cos(), 0.4 * up.sin(), 0.4 * up.cos() * round.sin()));
        }
    }
    let at = v(30., 0., 0.);
    let (hull, _, _) = given(ShapeSpec { points, ..spec(SHAPE_HULL, at, Vec3::ZERO) }, Vec3::ZERO, 50.0);
    let (ball, _, _) = given(spec(SHAPE_SPHERE, at, v(0.4, 0., 0.)), Vec3::ZERO, 50.0);
    assert!((hull - ball).length() < 0.15 * ball.length(), "{hull:?} {ball:?}");
}

/// Twenty boxes at rest on a floor, 4 m and further from the blast to come.
fn field(settle: Real, nudge: Real) -> (World, u32) {
    let mut w = World::new();
    w.add_solid(true, Vec3::ZERO, Vec3::ZERO, &[spec(SHAPE_BOX, v(0., -0.5, 0.), v(60., 0.5, 60.))]).unwrap();
    parking(&mut w, settle, nudge);
    for k in 0..20 {
        loose(&mut w, spec(SHAPE_BOX, v(4.0 + 2.0 * k as Real, 0.25, 0.), v(0.25, 0.25, 0.25)));
    }
    for s in 1..600 {
        step(&mut w);
        if w.shapes[1..].iter().all(|s| s.parked) {
            return (w, s);
        }
    }
    panic!("the field never rested");
}

fn bang(w: &mut World, kg: Real) {
    w.blast(v(0., 0.3, 0.), kg, 60.0, u32::MAX).unwrap();
}

#[test]
fn solids_settle_sooner_when_loose_pieces_do() {
    assert_eq!(field(15.0, 0.0).1 + 45, field(0.0, 0.0).1);
}

/// A blast wakes the solids it would shift and leaves the rest where they are, more of them with a
/// longer nudge; none it leaves asleep would have gone that far. The floor stays put.
#[test]
fn a_blast_wakes_only_the_solids_it_would_shift() {
    let run = |nudge: Real, awake: bool| {
        let (mut w, _) = field(0.0, nudge);
        if awake {
            send(&mut w, CMD_SET_SLEEPING, 0, [0.; 6]);
        }
        let from = w.body_centre.clone();
        bang(&mut w, 5.0);
        let mut woke = vec![false; 21];
        for _ in 0..60 {
            step(&mut w);
            for (k, s) in w.shapes.iter().enumerate() {
                woke[k] |= !s.parked;
            }
        }
        assert_eq!(w.shapes[0].offset, v(0., -0.5, 0.));
        (1..21).map(|k| (woke[k], (w.body_centre[k] - from[k]).x)).collect::<Vec<_>>()
    };
    let (usual, set, live) = (run(0.0, false), run(0.01, false), run(0.0, true));
    let asleep = |r: &[(bool, Real)]| r.iter().filter(|x| !x.0).count();
    println!("asleep {} then {}; blown {:?} mm", asleep(&usual), asleep(&set), live.iter().map(|x| (x.1 * 1e4).round() / 10.0).collect::<Vec<_>>());
    assert!(asleep(&usual) > 0 && asleep(&set) > asleep(&usual) && set[0].0 && set[0].1 > 0.01);
    for (r, most) in [(&usual, 0.001), (&set, 0.01)] {
        for (k, x) in r.iter().enumerate().filter(|x| !x.1 .0) {
            assert_eq!(x.1, 0.0, "a parked box moved");
            assert!(live[k].1.abs() < most, "box {k} slept through a slide of {} m", live[k].1);
        }
    }
}

/// A live front's solids are state: a save half way runs on to the same hash on any threads, and
/// taking one solid away mid-front leaves the others their own pushes.
#[test]
fn a_front_among_solids_saves_and_outlives_one() {
    let scene = |threads: u32| {
        let (mut w, _) = field(15.0, 0.02);
        w.threads = threads;
        bang(&mut w, 50.0);
        for _ in 0..3 {
            step(&mut w);
        }
        assert!(!w.blast.fronts[0].shapes.is_empty());
        w
    };
    let (mut a, mut b) = (scene(1), scene(4));
    let mut c = World::load(&a.save()).unwrap();
    for w in [&mut a, &mut b, &mut c] {
        send(w, CMD_REMOVE_SHAPES, 2, [0.; 6]);
    }
    for s in 0..120 {
        for w in [&mut a, &mut b, &mut c] {
            step(w);
        }
        assert_eq!(state_hash(&a), state_hash(&b), "threads, step {s}");
        assert_eq!(state_hash(&a), state_hash(&c), "save, step {s}");
    }
    let mut whole = scene(1);
    for _ in 0..120 {
        step(&mut whole);
    }
    // Shape 2 there is the box after the one taken away here.
    assert_eq!(a.shapes.len() + 1, whole.shapes.len());
    let went = |w: &World, body: usize| w.body_centre[body].x;
    assert!((went(&a, 3) - went(&whole, 3)).abs() < 0.05, "{} {}", went(&a, 3), went(&whole, 3));
}

/// Shapes on a craft's part catch the blast for it: a parked one wakes whole and moves off.
#[test]
fn shapes_on_a_part_push_the_craft() {
    let mut w = World::new();
    w.add_solid(true, Vec3::ZERO, Vec3::ZERO, &[spec(SHAPE_BOX, v(0., -0.5, 0.), v(60., 0.5, 60.))]).unwrap();
    parking(&mut w, 0.0, 0.0);
    let s = w.add_segment(u32::MAX, SEG_NEVER_LIVE, 0.0, 0.0).unwrap();
    for at in [v(9.8, 0.3, 0.), v(10.2, 0.3, 0.), v(10., 0.3, 0.2)] {
        let n = w.add_node(at, 0.1, 0.01).index;
        assert!(w.assign_node_segment(n, s));
    }
    assert!(w.add_shapes(s, &[spec(SHAPE_BOX, v(10., 0.3, 0.), v(0.5, 0.3, 0.5))]));
    for _ in 0..300 {
        step(&mut w);
    }
    assert!(w.node_parked(0) && w.shapes[1].parked);
    let from = w.pos[0];
    bang(&mut w, 50.0);
    let mut why = Vec::new();
    for _ in 0..30 {
        step(&mut w);
        why.extend(w.events.iter().filter(|e| e.kind == EVENT_UNPARK).map(|e| e.value));
    }
    assert_eq!(why, [WAKE_BLAST as Real]);
    assert!((w.pos[0] - from).x > 0.05, "{:?}", w.pos[0] - from);
}
