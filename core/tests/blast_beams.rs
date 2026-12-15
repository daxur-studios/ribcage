//! Plan 022, phase 22.2c: a blast against beams. A beam given a blast width takes
//! `I · width · length · facing` at its midpoint, square to the beam and away from the centre,
//! half on each end; square on it takes the whole `width · length`, at 30° half, end on nothing.
//! A pinned end's half goes into its support. A width of 0 (the default) catches nothing and
//! leaves the hash as it was; a beam within reach counts its end nodes in the command's result;
//! a save in the middle of a front steps on to the same hashes; bad records are refused. Each
//! case runs until the blast's front has passed (phase 22.2b).

use beam_core::blast::scaled_impulse;
use beam_core::command::*;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

const MASS: Real = 1000.0;
const LEN: Real = 4.0;
const WIDTH: Real = 0.3;
const YIELD: Real = 8.0;
const DIST: Real = 5.0;

fn width(beam: u32, w: Real) -> Command {
    rec(CMD_SET_BEAM_BLAST_WIDTH, beam, 0, [w, 0.0, 0.0, 0.0, 0.0, 0.0])
}

fn blast(c: Vec3, radius: Real) -> Command {
    rec(CMD_BLAST, u32::MAX, 0, [c.x, c.y, c.z, YIELD, radius, 0.0])
}

/// Two nodes `LEN` apart along x around the origin, joined by one stiff beam with blast width
/// `w`, in a vacuum; with `pin`, node 0 is pinned.
fn rod(w: Real, pin: bool) -> World {
    let mut world = World::new();
    let h = 0.5 * LEN;
    let mut cmds = vec![
        rec(CMD_SET_AIR, 0, 0, [0.0, 0.0, 0.0, 0.0, 0.0, 340.0]),
        rec(CMD_ADD_NODE, 0, 0, [-h, 0.0, 0.0, if pin { 0.0 } else { 1.0 / MASS }, 0.1, 0.0]),
        rec(CMD_ADD_NODE, 0, 0, [h, 0.0, 0.0, 1.0 / MASS, 0.1, 0.0]),
        rec(CMD_ADD_BEAM, 0, 1, [LEN, 1e-8, 0.0, 10.0, 10.0, 0.0]),
    ];
    if w > 0.0 {
        cmds.push(width(0, w));
    }
    assert!(!apply(&mut world, &cmds).contains(&REJECTED));
    world
}

/// The momentum the beam's own share gave, summed over its nodes: the same blast on the same rod
/// with no width is taken away. Also the blast row's total against the momentum gained, from the
/// front's last step.
fn beam_share(centre: Vec3, pin: bool) -> (Vec3, Vec3, Vec3) {
    let mut with = rod(WIDTH, pin);
    let mut bare = rod(0.0, pin);
    let mut calm = rod(WIDTH, pin);
    let b = blast(centre, 100.0);
    apply(&mut with, &[b]);
    apply(&mut bare, &[b]);
    let mut row = Vec::new();
    while row.is_empty() || !with.blast.fronts.is_empty() {
        step(&mut with);
        step(&mut bare);
        step(&mut calm);
        row = with.blast.last.clone();
        assert!(with.step_count < 1000, "the front passes");
    }
    assert!(bare.blast.fronts.is_empty());
    let (mut share, mut gained) = (Vec3::ZERO, Vec3::ZERO);
    for i in 0..2 {
        share = share + (with.vel[i] - bare.vel[i]) * MASS;
        gained = gained + (with.vel[i] - calm.vel[i]) * MASS;
    }
    (share, gained, Vec3::new(row[8], row[9], row[10]))
}

/// The law's impulse on area `a` at distance `r`.
fn law(r: Real, a: Real) -> Real {
    let w3 = YIELD.cbrt();
    w3 * scaled_impulse(r / w3) * a
}

fn close(a: Vec3, b: Vec3, what: &str) {
    let scale = b.length().max(1.0);
    assert!((a - b).length() <= 1e-9 * scale, "{what}: {a:?} vs {b:?}");
}

#[test]
fn square_on_thirty_degrees_and_end_on() {
    // Square on from −z: the whole width times length, along +z.
    let (share, gained, row) = beam_share(Vec3::new(0.0, 0.0, -DIST), false);
    close(share, Vec3::new(0.0, 0.0, law(DIST, WIDTH * LEN)), "square on");
    close(row, gained, "the row is the momentum gained");
    // From +y: the same, along −y.
    let (share, _, _) = beam_share(Vec3::new(0.0, DIST, 0.0), false);
    close(share, Vec3::new(0.0, -law(DIST, WIDTH * LEN), 0.0), "square on from above");
    // 30° off the beam's axis, in the x-z plane: half, square to the beam (+z).
    let (s, c) = ((30.0 as Real).to_radians().sin(), (30.0 as Real).to_radians().cos());
    let (share, gained, row) = beam_share(Vec3::new(-DIST * c, 0.0, -DIST * s), false);
    assert!(share.x.abs() < 1e-9 && share.y.abs() < 1e-9, "square to the beam only: {share:?}");
    let got = share.z / law(DIST, WIDTH * LEN);
    assert!((got - 0.5).abs() < 1e-9, "30°: {got} of the square-on impulse");
    close(row, gained, "the row is the momentum gained at 30°");
    // End on: nothing, and nothing later when gravity has moved the rod off the line.
    let (share, _, _) = beam_share(Vec3::new(-DIST - 0.5 * LEN, 0.0, 0.0), false);
    close(share, Vec3::ZERO, "end on");
}

#[test]
fn a_pinned_end_takes_its_half_into_its_support() {
    // Read as soon as the beam has given its whole share, before the rod, now a pendulum, has
    // swung far under gravity: its pull on the free end then turns the end's path.
    let centre = Vec3::new(0.0, 0.0, -DIST);
    let (mut with, mut bare) = (rod(WIDTH, true), rod(0.0, true));
    apply(&mut with, &[blast(centre, 100.0)]);
    apply(&mut bare, &[blast(centre, 100.0)]);
    loop {
        step(&mut with);
        step(&mut bare);
        if with.blast.fronts[0].beams.first().is_some_and(|h| !(h.taken < 1.0)) {
            break;
        }
        assert!(with.step_count < 100, "the beam's share is given");
    }
    let share = (with.vel[1] - bare.vel[1]) * MASS;
    assert_eq!(with.vel[0], Vec3::ZERO, "the pinned end stays");
    let row = with.blast.last.clone();
    let row = Vec3::new(row[8], row[9], row[10]);
    // The free end gets its half; the pinned end's half goes nowhere. The step's small swing
    // under gravity moves it by about 3e-6.
    let want = 0.5 * law(DIST, WIDTH * LEN);
    assert!((share.z / want - 1.0).abs() < 1e-5, "half on the free end: {} of {want}", share.z);
    // The row gives only what was given: the free end's own share and its half of the beam's.
    let own = law((DIST * DIST + 0.25 * LEN * LEN).sqrt(), std::f64::consts::PI as Real * 0.1 * 0.1);
    assert!(row.z < want + own + 1e-9 && row.z > want, "the row: {row:?}");
}

#[test]
fn a_zero_width_changes_nothing() {
    // A width set to 0 is accepted and leaves the world hashing as one never given a width.
    let mut zero = rod(0.0, false);
    let plain = rod(0.0, false);
    assert_eq!(apply(&mut zero, &[width(0, 0.0)]), vec![1]);
    assert!(!zero.beam_blast_on);
    assert_eq!(state_hash(&zero), state_hash(&plain));
    // A blast on it steps and hashes as on the plain rod, and its front reaches no beam.
    let mut plain = plain;
    let b = blast(Vec3::new(0.0, 0.0, -DIST), 100.0);
    apply(&mut zero, &[b]);
    apply(&mut plain, &[b]);
    for _ in 0..60 {
        step(&mut zero);
        step(&mut plain);
        assert_eq!(state_hash(&zero), state_hash(&plain));
        assert!(zero.blast.fronts.iter().all(|f| f.beams.is_empty()));
    }
    // A width above 0 is state: the hash moves at once.
    let mut wide = rod(0.0, false);
    apply(&mut wide, &[width(0, WIDTH)]);
    assert!(wide.beam_blast_on);
    assert_ne!(state_hash(&wide), state_hash(&rod(0.0, false)));
}

#[test]
fn a_beam_in_reach_counts_its_ends() {
    // The ends are √29 ≈ 5.39 m from the centre and the midpoint 5 m: a cut-off at 5.2 m reaches
    // the beam and neither node's own footprint.
    let centre = Vec3::new(0.0, 0.0, -DIST);
    let mut bare = rod(0.0, false);
    let mut wide = rod(WIDTH, false);
    assert_eq!(apply(&mut bare, &[blast(centre, 5.2)]), vec![0]);
    assert_eq!(apply(&mut wide, &[blast(centre, 5.2)]), vec![2]);
    while wide.step_count == 0 || !wide.blast.fronts.is_empty() {
        step(&mut wide);
        assert!(wide.step_count < 1000, "the front passes");
    }
    let row = &wide.blast.last;
    assert_eq!(row[6], 2.0, "the row counts the beam's two ends");
    let p = Vec3::new(row[8], row[9], row[10]);
    close(p, Vec3::new(0.0, 0.0, law(DIST, WIDTH * LEN)), "the beam's share alone");
}

#[test]
fn a_save_mid_front_steps_on_to_one_hash() {
    // 100 t at 200 m: the positive phase lasts about ten steps.
    let mut w = rod(WIDTH, false);
    apply(&mut w, &[rec(CMD_BLAST, u32::MAX, 0, [0.0, 0.0, -200.0, 1e5, 300.0, 0.0])]);
    let mut mid = false;
    for _ in 0..200 {
        step(&mut w);
        if w.blast.fronts.first().is_some_and(|f| !f.beams.is_empty() && f.beams[0].taken < 1.0) {
            mid = true;
            break;
        }
    }
    assert!(mid, "the front is part way through the beam");
    let mut back = World::load(&w.save()).expect("load");
    assert_eq!(state_hash(&w), state_hash(&back));
    for _ in 0..120 {
        step(&mut w);
        step(&mut back);
        assert_eq!(state_hash(&w), state_hash(&back), "a save mid-front steps on to one hash");
    }
    assert!(w.blast.fronts.is_empty());
}

#[test]
fn bad_records_are_refused() {
    let mut w = rod(0.0, false);
    let before = state_hash(&w);
    let r = apply(&mut w, &[width(1, WIDTH), width(0, -0.1), width(0, Real::NAN), width(0, Real::INFINITY)]);
    assert_eq!(r, vec![REJECTED; 4]);
    assert_eq!(state_hash(&w), before, "a refused record changes nothing");
    // A deleted beam is refused, and a slot reused by a new beam starts at width 0.
    apply(&mut w, &[width(0, WIDTH), rec(CMD_DELETE_BEAM, 0, 0, [0.0; 6])]);
    assert_eq!(apply(&mut w, &[width(0, WIDTH)]), vec![REJECTED]);
    let k = apply(&mut w, &[rec(CMD_ADD_BEAM, 0, 1, [LEN, 1e-8, 0.0, 10.0, 10.0, 0.0])])[0];
    assert_eq!(k, 0, "the slot is reused");
    assert_eq!(w.beam_blast_width[0], 0.0);
}
