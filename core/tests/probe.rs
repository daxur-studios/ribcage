//! Phase 8.9: tunnelling and the probe. One surface node with the gap rule's 0.10 m probe diameter
//! and the lightest budget node's mass (1.851 kg, ER 007 phase 7.6) is fired at the generators' own
//! parts (`test/fixtures/tank.cmds`, `pod.cmds`, `wing.cmds`) at 5, 20, 50, 100 and 200 m/s, aimed
//! along the inward normal of each part's widest face (the gap rule's largest opening) at that
//! face's centroid, at one of its edges' midpoint and at one of its nodes. The part and the probe
//! fall freely together (no ground), so only the hit moves one against the other. Run with
//! `--nocapture` to see the table the engineering record logs.

#[path = "support/parts.rs"]
mod parts;

use beam_core::command::{Command, CMD_ADD_FORCE, CMD_ADD_NODE};
use beam_core::event::{EVENT_BREAK, EVENT_FREEZE, EVENT_YIELD};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::{World, NODE_FROZEN};
use beam_core::STEP_SECONDS;
use parts::*;

const WING: &[u8] = include_bytes!("../../test/fixtures/wing.cmds");
/// The probe: the gap rule's diameter, and the lightest node of any part's mass budget.
const PROBE_RADIUS: Real = 0.05;
const PROBE_MASS: Real = 1.851;
/// Speeds fired at, m/s.
const SPEEDS: [Real; 5] = [5.0, 20.0, 50.0, 100.0, 200.0];
/// The probe starts this far off the aim point after its launch step (plus the launch step's own
/// travel, which it covers before it can touch anything).
const STANDOFF: Real = 1.5;
/// Steps per shot: 2 s, long enough for the 5 m/s shot to arrive and rebound.
const SHOT_STEPS: usize = 120;
/// `test/probe.test.ts` replays these two shots in WebAssembly.
const TANK_FACE_200_HASH: u64 = 0x23f6_d941_59b0_0389;
const WING_NODE_100_HASH: u64 = 0x96f6_6f19_37e9_4e41;
/// Those two shots' launches as f64 bits, the probe's start (x, y, z) then its launch force
/// (x, y, z): `test/probe.test.ts` builds the shots from these.
const TANK_FACE_200_LAUNCH: [u64; 6] =
    [0xbfb3_97e8_8558_8781, 0x401a_8888_8888_8889, 0xbfc7_a6bc_a5c2_0a9e, 0x8000_0000_0000_0000, 0xc0d5_b100_0000_0000, 0x8000_0000_0000_0000];
const WING_NODE_100_LAUNCH: [u64; 6] =
    [0x3ff0_0000_0000_0000, 0x400b_5555_5555_5556, 0, 0, 0xc0c5_b100_0000_0000, 0];

/// The aims of `src/probe-scenes.ts` (`PROBE_AIMS`), part-local node indices.
struct Part {
    name: &'static str,
    bytes: &'static [u8],
    face: &'static [u32],
    edge: [u32; 2],
    node: u32,
}

const PARTS: [Part; 3] = [
    Part { name: "tank", bytes: TANK, face: &[8, 13, 12], edge: [8, 12], node: 12 },
    Part { name: "pod", bytes: POD, face: &[0, 4, 5], edge: [0, 4], node: 0 },
    Part { name: "wing", bytes: WING, face: &[0, 1, 5, 4], edge: [4, 5], node: 4 },
];

#[derive(Clone, Copy, Debug, PartialEq)]
enum Aim {
    Face,
    Edge,
    Node,
}

fn p(w: &World, i: u32) -> Vec3 {
    w.pos[i as usize]
}

/// The aimed face's outward normal: its first three nodes' cross product, turned away from the
/// part's node centroid.
fn normal(w: &World, part: &Part, nodes: &[u32]) -> Vec3 {
    let f: Vec<Vec3> = part.face.iter().map(|&i| p(w, i)).collect();
    let n = (f[1] - f[0]).cross(f[2] - f[0]);
    let n = n * (1.0 / n.length());
    let mid = nodes.iter().fold(Vec3::ZERO, |s, &i| s + p(w, i)) * (1.0 / nodes.len() as Real);
    let centre = f.iter().fold(Vec3::ZERO, |s, &q| s + q) * (1.0 / f.len() as Real);
    if n.dot(centre - mid) < 0.0 {
        n * -1.0
    } else {
        n
    }
}

fn aim_point(w: &World, part: &Part, aim: Aim) -> Vec3 {
    match aim {
        Aim::Face => part.face.iter().fold(Vec3::ZERO, |s, &i| s + p(w, i)) * (1.0 / part.face.len() as Real),
        Aim::Edge => (p(w, part.edge[0]) + p(w, part.edge[1])) * 0.5,
        Aim::Node => p(w, part.node),
    }
}

/// The polyhedron of the part's node centres, as outward triangles: the tank's and the pod's hull
/// triangles; for the wing (no hull triangles), each bay's top, trailing edge, bottom and leading
/// edge quads and the root and tip ribs, split in two and turned away from their bay's centroid.
/// The probe tunnels when its centre enters this polyhedron, which lies a node radius (0.215 m or
/// more) inside the surface the contacts hold, so a probe kept outside never touches it.
fn surface(w: &World, part: &Part) -> Vec<[Vec3; 3]> {
    if part.name != "wing" {
        return (0..w.hull.a.len()).map(|t| [w.hull.a[t], w.hull.b[t], w.hull.c[t]].map(|i| p(w, i))).collect();
    }
    let bays = 5u32;
    let mut out = Vec::new();
    let mut quad = |q: [u32; 4], bay: u32| {
        let mid = (0..8).fold(Vec3::ZERO, |s, j| s + p(w, 4 * bay + j)) * 0.125;
        for t in [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] {
            let [a, b, c] = t.map(|i| p(w, i));
            let n = (b - a).cross(c - a);
            out.push(if n.dot(a - mid) >= 0.0 { [a, b, c] } else { [a, c, b] });
        }
    };
    for k in 0..bays {
        let r = 4 * k;
        quad([r, r + 1, r + 5, r + 4], k);
        quad([r + 1, r + 2, r + 6, r + 5], k);
        quad([r + 2, r + 3, r + 7, r + 6], k);
        quad([r + 3, r, r + 4, r + 7], k);
    }
    quad([0, 1, 2, 3], 0);
    quad([4 * bays, 4 * bays + 1, 4 * bays + 2, 4 * bays + 3], bays - 1);
    out
}

/// Winding number of the closed surface about `q` (solid angles, Van Oosterom and Strackee): about
/// 1 inside, about 0 outside.
fn winding(tris: &[[Vec3; 3]], q: Vec3) -> Real {
    let mut s = 0.0;
    for t in tris {
        let [a, b, c] = t.map(|x| x - q);
        let (la, lb, lc) = (a.length(), b.length(), c.length());
        let num = a.dot(b.cross(c));
        let den = la * lb * lc + a.dot(b) * lc + b.dot(c) * la + c.dot(a) * lb;
        s += 2.0 * num.atan2(den);
    }
    s / (4.0 * std::f64::consts::PI as Real)
}

/// Whether the segment `p0`–`p1` crosses any of the triangles (Möller and Trumbore).
fn crosses(tris: &[[Vec3; 3]], p0: Vec3, p1: Vec3) -> bool {
    let d = p1 - p0;
    tris.iter().any(|[a, b, c]| {
        let (e1, e2) = (*b - *a, *c - *a);
        let h = d.cross(e2);
        let det = e1.dot(h);
        if det.abs() < 1e-12 {
            return false;
        }
        let s = p0 - *a;
        let u = s.dot(h) / det;
        let q = s.cross(e1);
        let v = d.dot(q) / det;
        let t = e2.dot(q) / det;
        (0.0..=1.0).contains(&u) && v >= 0.0 && u + v <= 1.0 && (0.0..=1.0).contains(&t)
    })
}

/// A shot's scene: the part upright at the origin, then the probe, launched by one step's force.
fn shot(part: &Part, aim: Aim, speed: Real, flagged: bool) -> (Vec<Command>, Vec<u32>, u32) {
    let mut c = Vec::new();
    let mut n = Counts::default();
    let nodes = place(&mut c, part.bytes, &mut n, UPRIGHT, Vec3::ZERO);
    let w = world_of(&c);
    let nrm = normal(&w, part, &nodes);
    let start = aim_point(&w, part, aim) + nrm * (STANDOFF + speed * STEP_SECONDS);
    let probe = n.nodes;
    c.push(cmd(CMD_ADD_NODE, 0, 0, &[start.x, start.y, start.z, 1.0 / PROBE_MASS, PROBE_RADIUS]));
    if flagged {
        c.extend(collide_flags(false, probe, 1));
    }
    let f = nrm * (-PROBE_MASS * speed / STEP_SECONDS);
    c.push(cmd(CMD_ADD_FORCE, probe, 0, &[f.x, f.y, f.z]));
    (c, nodes, probe)
}

#[derive(Debug, PartialEq)]
enum Outcome {
    /// Its centre never enters the polyhedron of the part's node centres: it rebounds, rests or
    /// glances off.
    Stops,
    /// The probe or a part node hit the movement clamp.
    Clamps,
    /// Its centre enters or crosses that polyhedron at some step.
    Passes,
}

struct Shot {
    outcome: Outcome,
    /// Least and last height of the probe's centre over the aimed face's plane at the aim point, m.
    least: Real,
    last: Real,
    /// The probe's speed along the outward normal relative to the part at the end, m/s.
    out_speed: Real,
    /// Craft contacts summed over the shot's steps (none: it missed).
    contacts: u32,
    clamps: u32,
    frozen: usize,
    yields: usize,
    breaks: usize,
    hash: u64,
}

fn fire(part: &Part, aim: Aim, speed: Real, threads: u32) -> Shot {
    fire_as(part, aim, speed, threads, true)
}

/// [`fire`], the probe a surface node or (`flagged` false) a node nothing collides with.
fn fire_as(part: &Part, aim: Aim, speed: Real, threads: u32, flagged: bool) -> Shot {
    let (c, nodes, probe) = shot(part, aim, speed, flagged);
    let mut w = world_of(&c);
    w.threads = threads;
    let (mut least, mut clamps, mut yields, mut breaks, mut freezes) = (Real::INFINITY, 0, 0, 0, 0);
    let (mut entered, mut contacts) = (false, 0u32);
    let height = |w: &World| {
        let n = normal(w, part, &nodes);
        (p(w, probe) - aim_point(w, part, aim)).dot(n)
    };
    // The probe's place relative to the part's centre of mass, so the path is taken in the part's
    // frame (the part moves a little when hit).
    let rel = |w: &World| p(w, probe) - com(w, &nodes).0;
    let mut before = rel(&w);
    for _ in 0..SHOT_STEPS {
        let st = step_with_rule(&mut w, SubstepRule::DEFAULT);
        contacts += st.craft_contacts;
        let tris = surface(&w, part);
        let mid = com(&w, &nodes).0;
        let now = rel(&w);
        let shifted: Vec<[Vec3; 3]> = tris.iter().map(|t| t.map(|x| x - mid)).collect();
        if crosses(&shifted, before, now) || winding(&shifted, now).abs() > 0.5 {
            entered = true;
        }
        before = now;
        least = least.min(height(&w));
        clamps += w.clamped_nodes;
        yields += w.events.iter().filter(|e| e.kind == EVENT_YIELD).count();
        breaks += w.events.iter().filter(|e| e.kind == EVENT_BREAK).count();
        freezes += w.events.iter().filter(|e| e.kind == EVENT_FREEZE).count();
    }
    let last = height(&w);
    let frozen = freezes + (0..w.node_count() as usize).filter(|&i| w.node_flags[i] & NODE_FROZEN != 0).count();
    let outcome = if clamps > 0 {
        Outcome::Clamps
    } else if entered {
        Outcome::Passes
    } else {
        Outcome::Stops
    };
    let out_speed = (w.vel[probe as usize] - com(&w, &nodes).1).dot(normal(&w, part, &nodes));
    Shot { outcome, least, last, out_speed, contacts, clamps, frozen, yields, breaks, hash: state_hash(&w) }
}

fn row(part: &Part, aim: Aim, v: Real, s: &Shot) {
    println!(
        "{:5} {:5} {:6} {:7} {:+.4}  {:+.4}  {:+8.3} {:6} {:6} {:6} {:6} {:6}",
        part.name,
        format!("{aim:?}"),
        v,
        format!("{:?}", s.outcome),
        s.least,
        s.last,
        s.out_speed,
        s.contacts,
        s.clamps,
        s.frozen,
        s.yields,
        s.breaks
    );
}

const HEADER: &str = "part  aim      m/s outcome least(m)  last(m)  out(m/s) contacts clamps frozen yields breaks";

/// The probe's start and launch force in a shot's commands, as f64 bits.
fn launch(c: &[Command]) -> [u64; 6] {
    let node = c.iter().rev().find(|c| c.kind == CMD_ADD_NODE).unwrap();
    let force = c.iter().rev().find(|c| c.kind == CMD_ADD_FORCE).unwrap();
    [node.f[0], node.f[1], node.f[2], force.f[0], force.f[1], force.f[2]].map(|x| x.to_bits())
}

/// The pinned shots' launches are the bits `test/probe.test.ts` copies.
#[test]
fn pinned_launches_are_the_ones_the_webassembly_test_copies() {
    let tank = launch(&shot(&PARTS[0], Aim::Face, 200.0, true).0);
    let wing = launch(&shot(&PARTS[2], Aim::Node, 100.0, true).0);
    assert_eq!(tank, TANK_FACE_200_LAUNCH);
    assert_eq!(wing, WING_NODE_100_LAUNCH);
}

/// The stated limit, 200 m/s: at every part, aim and tested speed up to it the probe stops (its
/// centre never enters the part), hits (craft contacts), freezes nothing and is not clamped; each
/// shot gives the same hash on 1 and 8 threads, and two are pinned (`test/probe.test.ts` replays
/// them in WebAssembly). Prints the table the engineering record logs.
#[test]
fn nothing_gets_in_up_to_200_m_s() {
    println!("{HEADER}");
    for part in &PARTS {
        for aim in [Aim::Face, Aim::Edge, Aim::Node] {
            for &v in &SPEEDS {
                let s = fire(part, aim, v, 1);
                row(part, aim, v, &s);
                assert_eq!(fire(part, aim, v, 8).hash, s.hash, "{} {aim:?} {v}: 8 threads give the 1-thread hash", part.name);
                assert_eq!(s.outcome, Outcome::Stops, "{} {aim:?} {v} m/s: the probe stays out", part.name);
                assert!(s.contacts > 0, "{} {aim:?} {v} m/s: the probe hits", part.name);
                assert_eq!(s.frozen, 0, "{} {aim:?} {v} m/s: nothing freezes", part.name);
                if part.name == "tank" && aim == Aim::Face && v == 200.0 {
                    assert_eq!(s.hash, TANK_FACE_200_HASH, "tank face 200 m/s: {:#018x}", s.hash);
                }
                if part.name == "wing" && aim == Aim::Node && v == 100.0 {
                    assert_eq!(s.hash, WING_NODE_100_HASH, "wing node 100 m/s: {:#018x}", s.hash);
                }
            }
        }
    }
}

/// The tunnel check is live: a probe that is not a surface node goes through every part at every
/// aim, and the check sees it.
#[test]
fn an_unflagged_probe_is_seen_passing() {
    for part in &PARTS {
        for aim in [Aim::Face, Aim::Edge, Aim::Node] {
            let s = fire_as(part, aim, 20.0, 1, false);
            assert_eq!(s.outcome, Outcome::Passes, "{} {aim:?}", part.name);
            assert_eq!(s.contacts, 0);
        }
    }
}

/// Above the limit: from 300 to 800 m/s the probe still stops at every aim (the wing's beams
/// yield or break from 400 m/s, a 1.85 kg slug carrying 150 to 600 kJ); at 1000 and 1500 m/s it is
/// clamped to the 1000 m/s movement limit and still does not get in. Nothing freezes.
#[test]
#[ignore = "slow in debug; run with cargo test --release -- --ignored"]
fn above_the_limit_it_stops_or_clamps() {
    println!("{HEADER}");
    for v in [300.0, 400.0, 600.0, 800.0, 1000.0, 1500.0] {
        for part in &PARTS {
            for aim in [Aim::Face, Aim::Edge, Aim::Node] {
                let s = fire(part, aim, v, 1);
                row(part, aim, v, &s);
                assert_ne!(s.outcome, Outcome::Passes, "{} {aim:?} {v} m/s: the probe stays out", part.name);
                assert_eq!(s.frozen, 0, "{} {aim:?} {v} m/s: nothing freezes", part.name);
                if v < 1000.0 {
                    assert_eq!(s.outcome, Outcome::Stops, "{} {aim:?} {v} m/s: under the movement limit", part.name);
                }
            }
        }
    }
}
