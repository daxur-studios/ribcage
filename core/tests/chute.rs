//! Phase 23.4: the parachute. A canopy of light nodes carries an aero plate whose deploy fraction
//! ramps up in the core from one command; its rope lines carry the drag into the payload. Packed,
//! the canopy is small and held to the payload by a tie group the first deploy breaks. Opened too
//! fast, the lines snap with ordinary break events and the canopy flies off on its own.

use beam_core::chute::scale;
use beam_core::command::*;
use beam_core::event::{EVENT_BREAK, EVENT_CHUTE_DEPLOYED};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use beam_core::STEP_SECONDS;

const G: Real = 9.81;
const RHO: Real = 1.225;
const CN: Real = 1.2;
/// The open canopy: ring radius, apex height over the ring, line length, plate area.
const RADIUS: Real = 7.0;
const DOME: Real = 2.0;
const LINE: Real = 15.0;
const AREA: Real = 300.0;
const CANOPY_NODE: Real = 3.0;
const PACKED: Real = 0.1;
const RING: u32 = 8;
/// Line strain at break: about 120 kN a line.
const LINE_BREAK: Real = 0.008;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn node(p: Vec3, mass: Real) -> Command {
    rec(CMD_ADD_NODE, 0, 0, [p.x, p.y, p.z, 1.0 / mass, 0.1, 0.0])
}

fn beam(a: u32, b: u32, rest: Real, compliance: Real, damping: Real, brk: Real) -> Command {
    rec(CMD_ADD_BEAM, a, b, [rest, compliance, damping, 10.0, brk, 0.0])
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

fn ok(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let r = apply(w, cmds);
    assert!(r.iter().all(|&x| x != REJECTED), "accepted: {r:?}");
    r
}

/// The scene's indices.
struct Chute {
    payload: u32,
    chute: u32,
    plate: u32,
    first_line: u32,
    lines: u32,
    /// Canopy nodes: ring then apex.
    canopy_nodes: std::ops::Range<u32>,
}

/// A payload node of `mass` at height `y` and a packed chute on top of it: 8 ring nodes and an
/// apex, built at their open lengths and packed by `CMD_ADD_CHUTE`, lines of `line_break` strain
/// to the payload, and a tie group of beams from the ring to the payload. Constant air.
fn scene(mass: Real, y: Real, line_break: Real) -> (World, Chute) {
    let mut w = World::new();
    ok(&mut w, &[rec(CMD_SET_AIR, 0, 0, [RHO, 0.0, 0.0, 0.0, 0.0, 340.0])]);
    let payload = ok(&mut w, &[node(Vec3::new(0.0, y, 0.0), mass)])[0];
    // Packed positions: the open shape scaled by PACKED, sitting 0.5 m over the payload.
    let base = y + 0.5;
    let mut cmds = Vec::new();
    for j in 0..RING {
        let a = (j as Real) * (2.0 * beam_core::maths::PI) / RING as Real;
        let (s, c) = (beam_core::maths::sin(a), beam_core::maths::cos(a));
        cmds.push(node(Vec3::new(RADIUS * PACKED * c, base, RADIUS * PACKED * s), CANOPY_NODE));
    }
    cmds.push(node(Vec3::new(0.0, base + DOME * PACKED, 0.0), CANOPY_NODE));
    let r = ok(&mut w, &cmds);
    let ring: Vec<u32> = r[..RING as usize].to_vec();
    let apex = r[RING as usize];
    // Open lengths of the canopy beams.
    let at = |j: u32| {
        let a = (j % RING) as Real * (2.0 * beam_core::maths::PI) / RING as Real;
        Vec3::new(RADIUS * beam_core::maths::cos(a), 0.0, RADIUS * beam_core::maths::sin(a))
    };
    let top = Vec3::new(0.0, DOME, 0.0);
    let (cc, cd) = (1e-7, 200.0);
    let mut canopy = Vec::new();
    for j in 0..RING {
        canopy.push(beam(ring[j as usize], ring[((j + 1) % RING) as usize], (at(j + 1) - at(j)).length(), cc, cd, 10.0));
        canopy.push(beam(ring[j as usize], apex, (top - at(j)).length(), cc, cd, 10.0));
        canopy.push(beam(ring[j as usize], ring[((j + 2) % RING) as usize], (at(j + 2) - at(j)).length(), cc, cd, 10.0));
    }
    for j in 0..RING / 2 {
        canopy.push(beam(ring[j as usize], ring[(j + RING / 2) as usize], 2.0 * RADIUS, cc, cd, 10.0));
    }
    let cr = ok(&mut w, &canopy);
    let first = cr[0];
    let mut lines = Vec::new();
    for j in 0..RING {
        lines.push(beam(ring[j as usize], payload, LINE, 1e-6, 0.0, line_break));
    }
    let lr = ok(&mut w, &lines);
    let first_line = lr[0];
    let mut ropes = Vec::new();
    for &k in &lr {
        ropes.push(rec(CMD_SET_BEAM_ROPE, k, 1, [0.0; 6]));
    }
    ok(&mut w, &ropes);
    // The tie: ring to payload, at the packed distance, in one break group.
    let mut tie = Vec::new();
    for j in 0..RING {
        let d = (w.pos[ring[j as usize] as usize] - w.pos[payload as usize]).length();
        tie.push(beam(ring[j as usize], payload, d, 1e-7, 100.0, 10.0));
    }
    let tr = ok(&mut w, &tie);
    let g = ok(&mut w, &[rec(CMD_ADD_BREAK_GROUP, 0, 0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0])])[0];
    for chunk in tr.chunks(4) {
        let mut f = [0.0; 6];
        for (i, &k) in chunk.iter().enumerate() {
            f[i] = k as Real;
        }
        ok(&mut w, &[rec(CMD_ADD_GROUP_BEAMS, g, chunk.len() as u32, f)]);
    }
    // The plate: every canopy node, framed by two ring diameters. Its friction equals its normal
    // coefficient, so a tilted canopy drags like a bluff body instead of gliding like a wing.
    let plate = ok(&mut w, &[rec(CMD_ADD_AERO_ELEMENT, 3, 0, [AREA, CN, 0.0, 0.0, 0.0, 0.0])])[0];
    let mut pn = Vec::new();
    for &n in ring.iter().chain(std::iter::once(&apex)) {
        pn.push(rec(CMD_ADD_AERO_NODE, plate, n, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]));
    }
    pn.push(rec(CMD_SET_AERO_FRAME, plate, ring[0], [ring[4] as Real, ring[2] as Real, ring[6] as Real, 0.0, 0.0, 0.0]));
    ok(&mut w, &pn);
    let chute = ok(
        &mut w,
        &[rec(CMD_ADD_CHUTE, plate, first, [canopy.len() as Real, RING as Real, PACKED, g as Real, 0.0, 0.0])],
    )[0];
    let c = Chute { payload, chute, plate, first_line, lines: RING, canopy_nodes: ring[0]..apex + 1 };
    (w, c)
}

fn deploy(w: &mut World, c: &Chute, target: Real, seconds: Real) -> u32 {
    apply(w, &[rec(CMD_DEPLOY_CHUTE, c.chute, 0, [target, seconds, 0.0, 0.0, 0.0, 0.0])])[0]
}

fn finite(w: &World) -> bool {
    w.pos.iter().chain(w.vel.iter()).all(|v| v.x.is_finite() && v.y.is_finite() && v.z.is_finite())
}

fn lines_broken(w: &World, c: &Chute) -> u32 {
    (c.first_line..c.first_line + c.lines)
        .filter(|&k| w.beam_flags[k as usize] & beam_core::world::BEAM_BROKEN != 0)
        .count() as u32
}

/// Runs `steps` steps, failing on a non-finite state; returns the break events seen on lines.
fn run(w: &mut World, c: &Chute, steps: u32) -> u32 {
    let mut breaks = 0;
    for _ in 0..steps {
        step(w);
        assert!(finite(w), "the state stays finite");
        breaks += w
            .events
            .iter()
            .filter(|e| e.kind == EVENT_BREAK && e.index >= c.first_line && e.index < c.first_line + c.lines)
            .count() as u32;
    }
    breaks
}

#[test]
fn a_packed_chute_rides_with_its_payload() {
    let (mut w, c) = scene(1200.0, 2000.0, LINE_BREAK);
    assert_eq!(w.aero_el.deflection[c.plate as usize], 0.0);
    let ring0 = (c.canopy_nodes.start) as usize;
    let gap0 = w.pos[ring0] - w.pos[c.payload as usize];
    run(&mut w, &c, 120);
    let gap = w.pos[ring0] - w.pos[c.payload as usize];
    assert!((gap - gap0).length() < 0.05, "the tie holds it packed: {gap0:?} then {gap:?}");
    assert_eq!(w.aero_force[c.plate as usize], Vec3::ZERO, "a packed chute has no drag");
}

#[test]
fn the_ramp_takes_the_stated_time_and_sends_one_event() {
    let (mut w, c) = scene(1200.0, 2000.0, LINE_BREAK);
    assert_eq!(deploy(&mut w, &c, 0.1, 0.5), 1);
    step(&mut w);
    let ev: Vec<_> = w.events.iter().filter(|e| e.kind == EVENT_CHUTE_DEPLOYED).collect();
    assert_eq!(ev.len(), 1, "one deploy event");
    assert_eq!((ev[0].index, ev[0].value, ev[0].step), (c.chute, 0.1, 1));
    let steps = (0.5 / STEP_SECONDS).round() as u32;
    for _ in 1..steps - 1 {
        step(&mut w);
    }
    assert!(w.aero_el.deflection[c.plate as usize] < 0.1, "still opening one step early");
    step(&mut w);
    assert!((w.aero_el.deflection[c.plate as usize] - 0.1).abs() < 1e-12, "open to the stage at the stated time");
    let k = w.chutes.first[0] as usize;
    let s = scale(PACKED, 0.1);
    assert!((w.rest[k] - w.chutes.open[0][0] * s).abs() < 1e-12, "the canopy is sized for the stage");
    assert!(w.events.iter().all(|e| e.kind != EVENT_CHUTE_DEPLOYED), "no second event");
    // The tie broke on the first deploy.
    let tie = w.chutes.tie[0] as usize;
    for &k in &w.group_beams[tie] {
        assert!(w.beam_flags[k as usize] & beam_core::world::BEAM_BROKEN != 0, "tie beam {k} broke");
    }
}

#[test]
fn bad_chutes_and_deploys_are_refused() {
    let (mut w, c) = scene(1200.0, 2000.0, LINE_BREAK);
    let first = w.chutes.first[0];
    let canopy = w.chutes.canopy[0] as Real;
    let before = state_hash(&w);
    let bad = [
        // Already a chute's plate.
        rec(CMD_ADD_CHUTE, c.plate, first, [canopy, 8.0, 0.1, -1.0, 0.0, 0.0]),
        // Not a plate (no such element).
        rec(CMD_ADD_CHUTE, 99, first, [canopy, 8.0, 0.1, -1.0, 0.0, 0.0]),
        // Unknown chute, fraction above 1, not above the last, negative time.
        rec(CMD_DEPLOY_CHUTE, 7, 0, [0.5, 1.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_DEPLOY_CHUTE, c.chute, 0, [1.5, 1.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_DEPLOY_CHUTE, c.chute, 0, [0.0, 1.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_DEPLOY_CHUTE, c.chute, 0, [0.5, -1.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_DEPLOY_CHUTE, c.chute, 0, [0.5, Real::NAN, 0.0, 0.0, 0.0, 0.0]),
    ];
    for b in bad {
        assert_eq!(apply(&mut w, &[b])[0], REJECTED, "refused: {b:?}");
    }
    assert_eq!(state_hash(&w), before, "a refused command changes nothing");
    // A second plate with the canopy beams as lines (not ropes), a bad share, a bad group.
    let p2 = ok(&mut w, &[rec(CMD_ADD_AERO_ELEMENT, 3, 0, [10.0, 0.0, 0.0, 0.0, 0.0, 0.0])])[0];
    for f in [
        [canopy - 1.0, 2.0, 0.1, -1.0, 0.0, 0.0],
        [canopy, 8.0, 0.0, -1.0, 0.0, 0.0],
        [canopy, 8.0, 0.1, 5.0, 0.0, 0.0],
        [0.0, 8.0, 0.1, -1.0, 0.0, 0.0],
        [canopy, 8.5, 0.1, -1.0, 0.0, 0.0],
    ] {
        assert_eq!(apply(&mut w, &[rec(CMD_ADD_CHUTE, p2, first, f)])[0], REJECTED, "refused: {f:?}");
    }
    assert_eq!(w.chutes.count(), 1);
    // Steps further: a stage, then the same fraction again is refused, a higher one is taken.
    assert_eq!(deploy(&mut w, &c, 0.1, 0.0), 1);
    assert_eq!(deploy(&mut w, &c, 0.1, 0.0), REJECTED);
    assert_eq!(deploy(&mut w, &c, 1.0, 2.0), 1);
}

#[test]
fn a_world_with_no_chute_hashes_as_before() {
    // The same plate and canopy with no CMD_ADD_CHUTE: nothing of the chute is in the hash, and the
    // same world built twice hashes the same.
    let build = || {
        let mut w = World::new();
        ok(&mut w, &[rec(CMD_SET_AIR, 0, 0, [RHO, 0.0, 0.0, 0.0, 0.0, 340.0])]);
        ok(&mut w, &[node(Vec3::new(0.0, 10.0, 0.0), 5.0), node(Vec3::new(1.0, 10.0, 0.0), 5.0)]);
        w
    };
    let (mut a, mut b) = (build(), build());
    for _ in 0..30 {
        step(&mut a);
        step(&mut b);
    }
    assert!(!a.chutes.any());
    assert_eq!(state_hash(&a), state_hash(&b));
}

#[test]
fn a_saved_chute_loads_and_opens_the_same() {
    let (mut w, c) = scene(1200.0, 2000.0, LINE_BREAK);
    deploy(&mut w, &c, 0.1, 1.0);
    run(&mut w, &c, 20);
    let mut l = World::load(&w.save()).expect("loads");
    assert_eq!(state_hash(&l), state_hash(&w));
    deploy(&mut w, &c, 1.0, 2.0);
    deploy(&mut l, &c, 1.0, 2.0);
    for _ in 0..120 {
        step(&mut w);
        step(&mut l);
    }
    assert_eq!(state_hash(&l), state_hash(&w), "the loaded world opens the same");
}

/// Mean downward speed of the payload over the last `window` steps of `steps`.
fn descent(w: &mut World, c: &Chute, steps: u32, window: u32) -> Real {
    let mut sum = 0.0;
    for i in 0..steps {
        step(w);
        assert!(finite(w));
        if i >= steps - window {
            sum += -w.vel[c.payload as usize].y;
        }
    }
    sum / window as Real
}

#[test]
fn a_taut_line_only_supports_drag_at_the_shared_speed() {
    let (mut w, c) = scene(1200.0, 3000.0, LINE_BREAK);
    let e = c.plate as usize;
    let down = Vec3::new(0.0, -20.0, 0.0);
    let force = Vec3::new(0.0, 100_000.0, 0.0);
    for n in c.canopy_nodes.clone() {
        w.vel[n as usize] = down;
    }
    let payload = c.payload as usize;
    w.vel[payload] = down;
    let drag = |w: &World| beam_core::chute::cap(w, e, force, -down).0.y;
    let free = 0.5 * 9.0 * CANOPY_NODE * down.length() / STEP_SECONDS;
    assert!((drag(&w) - free).abs() < 1e-8, "slack");
    w.pos[c.canopy_nodes.start as usize].y += LINE;
    assert!(w.chute_line_taut(0));
    assert_eq!(drag(&w), force.y);
    w.vel[payload] = down * 0.5;
    assert!((drag(&w) - (force.y * 0.25 + free * 0.5)).abs() < 1e-8);
    w.vel[payload] = Vec3::new(20.0, 0.0, 0.0);
    assert!((drag(&w) - free).abs() < 1e-8, "sideways");
}

#[test]
fn steady_descent_is_the_terminal_speed() {
    // Plan check: v = sqrt(2 m g / (rho Cd A)) within 3%, with m the payload and canopy together.
    let mass = 1200.0;
    let (mut w, c) = scene(mass, 3000.0, LINE_BREAK);
    deploy(&mut w, &c, 0.1, 1.0);
    run(&mut w, &c, 240);
    deploy(&mut w, &c, 1.0, 3.0);
    assert_eq!(lines_broken(&w, &c), 0);
    let v = descent(&mut w, &c, 1800, 300);
    assert_eq!(lines_broken(&w, &c), 0, "a staged opening keeps its lines");
    let m = mass + CANOPY_NODE * 9.0;
    let expect = (2.0 * m * G / (RHO * CN * AREA)).sqrt();
    println!("descent {v:.3} m/s against {expect:.3}");
    assert!((v - expect).abs() < 0.03 * expect, "descent {v} against {expect}");
}

#[test]
fn an_opening_too_fast_tears_the_lines() {
    // Falling at 80 m/s, a full opening in a quarter second: the shock snaps the lines with ordinary
    // break events and the canopy flies off on its own, finite and slowed by its capped drag.
    let (mut w, c) = scene(1200.0, 3000.0, LINE_BREAK);
    let down = Vec3::new(0.0, -80.0, 0.0);
    for i in 0..w.pos.len() {
        w.vel[i] = down;
    }
    deploy(&mut w, &c, 1.0, 0.25);
    let breaks = run(&mut w, &c, 120);
    assert_eq!(lines_broken(&w, &c), c.lines, "every line snapped");
    assert_eq!(breaks, c.lines, "one break event per line");
    let free = run(&mut w, &c, 300);
    assert_eq!(free, 0);
    let canopy_v: Real = c.canopy_nodes.clone().map(|n| w.vel[n as usize].y).sum::<Real>() / 9.0;
    let payload_v = w.vel[c.payload as usize].y;
    assert!(payload_v < -80.0, "the payload falls on: {payload_v}");
    assert!(canopy_v > -20.0 && canopy_v < 0.0, "the torn canopy drifts down slowly: {canopy_v}");
}
