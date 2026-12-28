//! Plan 041, phase 41.16: water inside a hull lies level, runs to the low end, spills through
//! openings from room to room, and leaks through cracks as wide as they are said to be.

use beam_core::command::*;
use beam_core::hull::{apply_buoyancy, DISCHARGE, NO_COMPARTMENT};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::{BeamSpec, World};
use beam_core::STEP_SECONDS;
use std::collections::BTreeMap;

const RHO: Real = 1025.0;
const G: Real = 9.81;
const LONG: Real = 4.0;
const WIDE: Real = 3.0;
const TALL: Real = 2.0;
const ROOM: Real = LONG * WIDE * TALL;

fn apply(w: &mut World, c: Command) -> u32 {
    let mut r = Vec::new();
    apply_commands(w, &[c], &mut r);
    r[0]
}

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

struct Barge {
    /// Four nodes a frame: bottom left, bottom right, top right, top left.
    frames: Vec<[u32; 4]>,
    beams: BTreeMap<(u32, u32), u32>,
}

impl Barge {
    fn beam(&self, a: u32, b: u32) -> u32 {
        self.beams[&(a.min(b), a.max(b))]
    }
}

/// `rooms` boxes in a row along x, sharing the walls between them, in a sea at `level`. `turn` maps
/// each corner; `inv_mass` zero pins them.
fn barge(level: Real, rooms: usize, inv_mass: Real, turn: impl Fn(Vec3) -> Vec3) -> (World, Barge) {
    let mut w = World::new();
    apply(&mut w, rec(CMD_SET_WATER, 0, 0, [level, RHO, 0.0, 0.0, 0.0, 0.0]));
    let frames: Vec<[u32; 4]> = (0..=rooms)
        .map(|i| [(0.0, 0.0), (0.0, WIDE), (TALL, WIDE), (TALL, 0.0)].map(|(y, z)| w.add_node(turn(Vec3::new(i as Real * LONG, y, z)), inv_mass, 0.1).index))
        .collect();
    let all: Vec<u32> = frames.iter().flatten().copied().collect();
    let mut beams = BTreeMap::new();
    for (i, &a) in all.iter().enumerate() {
        for &b in &all[i + 1..] {
            let rest = (w.pos[b as usize] - w.pos[a as usize]).length();
            let k = w.add_beam(a, b, BeamSpec { rest, compliance: rest / 2e8, damping: 5e4, yield_strain: 1.0, break_strain: 2.0 });
            beams.insert((a, b), k.index);
        }
    }
    let s = Barge { frames, beams };
    for r in 0..rooms {
        let c = w.add_compartment(ROOM).unwrap();
        let (f, a) = (s.frames[r], s.frames[r + 1]);
        let mut tris = vec![[f[0], f[1], f[2]], [f[0], f[2], f[3]], [a[0], a[2], a[1]], [a[0], a[3], a[2]]];
        for k in 0..4 {
            let j = (k + 1) % 4;
            tris.push([f[k], a[k], a[j]]);
            tris.push([f[k], a[j], f[j]]);
        }
        for [x, y, z] in tris {
            w.add_hull_tri_edges(x, y, z, c, [s.beam(x, y), s.beam(y, z), s.beam(z, x)]).unwrap();
        }
        let v = w.compartment_volume(c);
        assert!((v - ROOM).abs() < 1e-9, "room {r} encloses {v}");
    }
    (w, s)
}

fn still(p: Vec3) -> Vec3 {
    p
}

/// The whole force on the hull, and its moment about the origin.
fn load(w: &mut World) -> (Vec3, Vec3) {
    w.env_force.iter_mut().for_each(|f| *f = Vec3::ZERO);
    apply_buoyancy(w);
    (0..w.pos.len()).fold((Vec3::ZERO, Vec3::ZERO), |(f, m), i| (f + w.env_force[i], m + w.pos[i].cross(w.env_force[i])))
}

#[test]
fn water_weighs_where_it_lies() {
    let weight = RHO * G * ROOM / 2.0;
    let (mut w, _) = barge(-100.0, 1, 0.0, still);
    assert!(w.set_crack(0.01));
    w.hull.flooded[0] = 0.5;
    let (f, m) = load(&mut w);
    assert!((f - Vec3::new(0.0, -weight, 0.0)).length() < 1e-6 * weight, "{f:?}");
    assert!((m.z / f.y - LONG / 2.0).abs() < 1e-6, "acts at x = {}", m.z / f.y);
    // Tipped nose down: the same weight, further towards the low end than the box itself went.
    let (s, c) = (0.3 as Real).sin_cos();
    let (mut w, _) = barge(-100.0, 1, 0.0, |p| Vec3::new(p.x * c - p.y * s, p.x * s + p.y * c, p.z));
    assert!(w.set_crack(0.01));
    w.hull.flooded[0] = 0.5;
    let (f, m) = load(&mut w);
    assert!((f - Vec3::new(0.0, -weight, 0.0)).length() < 1e-6 * weight, "{f:?}");
    let middle = LONG / 2.0 * c - TALL / 2.0 * s;
    println!("tipped: acts at x = {:.3}, the box's middle is at {middle:.3}", m.z / f.y);
    assert!(m.z / f.y < middle - 0.2, "acts at x = {}, the middle is at {middle}", m.z / f.y);
}

#[test]
fn a_room_filled_to_sea_level_has_no_lift() {
    let (mut w, _) = barge(1.2, 1, 0.0, still);
    let dry = load(&mut w).0;
    assert!((dry.y - RHO * G * LONG * WIDE * 1.2).abs() < 1e-6 * dry.y);
    assert!(w.set_crack(0.01));
    assert_eq!(load(&mut w).0, dry, "an empty room floats as before");
    w.hull.flooded[0] = 1.2 / TALL;
    let (f, _) = load(&mut w);
    assert!(f.length() < 1e-6 * dry.y, "{f:?}");
}

#[test]
fn water_spills_over_the_sill_and_none_is_lost() {
    let (mut w, s) = barge(-100.0, 2, 0.0, still);
    // An opening half-way up the wall between the rooms.
    let [_, _, _, top] = s.frames[1];
    let done = apply(&mut w, rec(CMD_ADD_PASSAGE, 0, 1, [s.frames[1][0] as Real, top as Real, 0.5, 0.2, 0.0, 0.0]));
    assert_eq!(done, 0);
    w.hull.flooded[0] = 0.9;
    for i in 0..60 * 60 {
        step(&mut w);
        let sum = w.hull.flooded[0] + w.hull.flooded[1];
        assert!((sum - 0.9).abs() < 1e-9, "step {i}: {sum}");
    }
    let (a, b) = (w.hull.flooded[0], w.hull.flooded[1]);
    assert!((a - 0.5).abs() < 1e-3 && (b - 0.4).abs() < 1e-3, "{a} {b}");
    // Below the sill nothing runs.
    w.hull.flooded[0] = 0.3;
    w.hull.flooded[1] = 0.1;
    step(&mut w);
    assert_eq!((w.hull.flooded[0], w.hull.flooded[1]), (0.3, 0.1));
}

#[test]
fn a_torn_wall_between_rooms_lets_water_through_not_the_sea() {
    let (mut w, s) = barge(50.0, 2, 0.0, still);
    assert!(w.set_crack(0.05));
    w.hull.flooded[0] = 0.8;
    // The diagonal of the shared wall belongs to no outer triangle.
    apply(&mut w, rec(CMD_BREAK_BEAM, s.beam(s.frames[1][0], s.frames[1][2]), 0, [0.0; 6]));
    for _ in 0..60 * 120 {
        step(&mut w);
    }
    let (a, b) = (w.hull.flooded[0], w.hull.flooded[1]);
    assert!((a + b - 0.8).abs() < 1e-9 && (a - b).abs() < 1e-3, "{a} {b}");
}

#[test]
fn a_crack_leaks_by_its_own_size_and_drains_when_lifted_out() {
    let (depth, width) = (30.0, 0.02);
    let (mut w, s) = barge(depth, 1, 0.0, still);
    assert!(w.set_crack(width));
    // A bottom edge along x: two outer triangles share it.
    apply(&mut w, rec(CMD_BREAK_BEAM, s.beam(s.frames[0][0], s.frames[1][0]), 0, [0.0; 6]));
    for _ in 0..61 {
        step(&mut w);
    }
    let want = DISCHARGE * LONG * width * (2.0 * G * depth).sqrt() * 60.0 * STEP_SECONDS / ROOM;
    let got = w.hull.flooded[0];
    println!("flooded {got:.4} in a second, Torricelli says {want:.4}");
    assert!((got / want - 1.0).abs() < 0.03, "{got} against {want}");
    apply(&mut w, rec(CMD_SET_WATER, 0, 0, [-50.0, RHO, 0.0, 0.0, 0.0, 0.0]));
    w.hull.flooded[0] = 0.6;
    for _ in 0..60 * 120 {
        step(&mut w);
    }
    assert!(w.hull.flooded[0] < 0.01, "{} still in it", w.hull.flooded[0]);
}

#[test]
fn a_flooding_barge_goes_down_at_one_end_quietly_and_the_same_after_a_load() {
    let rooms = 4;
    let (mut w, s) = barge(0.7, rooms, 1.0 / (RHO * LONG * WIDE * 0.7 * rooms as Real / 20.0), still);
    for r in 0..rooms - 1 {
        let f = s.frames[r + 1];
        assert_eq!(apply(&mut w, rec(CMD_ADD_PASSAGE, r as u32, r as u32 + 1, [f[0] as Real, f[3] as Real, 0.6, 0.3, 0.0, 0.0])), r as u32);
    }
    // A hole in the first room's bow, below the water.
    let f = s.frames[0];
    assert_eq!(apply(&mut w, rec(CMD_ADD_PASSAGE, 0, NO_COMPARTMENT, [f[0] as Real, f[1] as Real, 0.5, 0.3, 0.0, 0.0])), 3);
    let (mut other, mut fastest, mut trim) = (None, 0.0 as Real, 0.0 as Real);
    for i in 0..60 * 60 {
        if i == 600 {
            other = Some(World::load(&w.save()).unwrap());
        }
        step(&mut w);
        if let Some(o) = &mut other {
            if i < 1800 {
                step(o);
                assert_eq!(state_hash(o), state_hash(&w), "step {i}");
            }
        }
        fastest = w.vel.iter().fold(fastest, |m, v| m.max(v.length()));
        trim = trim.max(w.pos[s.frames[rooms][0] as usize].y - w.pos[f[0] as usize].y);
        if i % 600 == 0 {
            println!("{:4} s: flooded {:.2?}, trim {trim:.2} m, fastest {fastest:.2} m/s", i / 60, w.hull.flooded);
        }
    }
    assert!(trim > 0.5, "the bow only went {trim} m down");
    assert!(w.hull.flooded[1] > 0.1, "it spilled: {:?}", w.hull.flooded);
    // It ends up falling through deep water with nothing but its weight: under free fall, always.
    assert!(w.vel.iter().all(|v| v.x.is_finite() && v.length() < G * 60.0));
}

#[test]
fn bad_openings_are_refused() {
    let (mut w, s) = barge(0.0, 2, 0.0, still);
    let (a, b) = (s.frames[1][0] as Real, s.frames[1][3] as Real);
    for (from, to, f) in [
        (2, 0, [a, b, 0.5, 1.0]),
        (0, 0, [a, b, 0.5, 1.0]),
        (0, 2, [a, b, 0.5, 1.0]),
        (0, 1, [a, 999.0, 0.5, 1.0]),
        (0, 1, [a, b + 0.5, 0.5, 1.0]),
        (0, 1, [a, b, 1.5, 1.0]),
        (0, 1, [a, b, 0.5, 0.0]),
        (0, 1, [a, b, 0.5, Real::NAN]),
    ] {
        assert_eq!(apply(&mut w, rec(CMD_ADD_PASSAGE, from, to, [f[0], f[1], f[2], f[3], 0.0, 0.0])), REJECTED, "{from} {to} {f:?}");
    }
    assert_eq!(apply(&mut w, rec(CMD_SET_CRACK, 0, 0, [-1.0, 0.0, 0.0, 0.0, 0.0, 0.0])), REJECTED);
    assert!(!w.hull.pools());
}
