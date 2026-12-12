//! Phase 23.3: rope lines. A rope pulls when stretched past its rest length and carries nothing,
//! with no damping, when slack; it breaks at its own strain in tension only. The slack or taut
//! choice is made per solver pass from the current length, so a world with no rope steps as
//! before.

use beam_core::command::*;
use beam_core::event::EVENT_BREAK;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::{World, BEAM_ROPE};

const G: Real = 9.81;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn node(y: Real, mass: Real) -> Command {
    rec(CMD_ADD_NODE, 0, 0, [0.0, y, 0.0, 1.0 / mass, 0.1, 0.0])
}

fn pin(y: Real) -> Command {
    rec(CMD_ADD_NODE, 0, 0, [0.0, y, 0.0, 0.0, 0.1, 0.0])
}

/// A beam with a high yield cap, so only the spring and the break act.
fn beam(a: u32, b: u32, rest: Real, compliance: Real, damping: Real, brk: Real) -> Command {
    rec(CMD_ADD_BEAM, a, b, [rest, compliance, damping, 10.0, brk, 0.0])
}

fn rope(k: u32, on: bool) -> Command {
    rec(CMD_SET_BEAM_ROPE, k, on as u32, [0.0; 6])
}

fn no_air() -> Command {
    rec(CMD_SET_AIR, 0, 0, [0.0, 0.0, 0.0, 0.0, 0.0, 340.0])
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

/// An anchor pinned at 10 m and a mass hanging from it on beam 0, starting at height `y`.
fn hang(y: Real, mass: Real, rest: Real, compliance: Real, damping: Real, brk: Real, as_rope: bool) -> World {
    let mut w = World::new();
    let mut cmds = vec![no_air(), pin(10.0), node(y, mass), beam(0, 1, rest, compliance, damping, brk)];
    if as_rope {
        cmds.push(rope(0, true));
    }
    let r = apply(&mut w, &cmds);
    assert!(r.iter().all(|&x| x != REJECTED), "the scene is accepted: {r:?}");
    w
}

fn length(w: &World) -> Real {
    (w.pos[1] - w.pos[0]).length()
}

#[test]
fn a_taut_rope_hangs_like_the_beam() {
    let (mass, c) = (50.0, 1e-5);
    let mut b = hang(8.0, mass, 2.0, c, 50.0, 0.5, false);
    let mut r = hang(8.0, mass, 2.0, c, 50.0, 0.5, true);
    for _ in 0..600 {
        step(&mut b);
        step(&mut r);
    }
    assert_eq!(r.pos[1], b.pos[1], "a taut rope moves exactly as the beam");
    let stretch = length(&r) - 2.0;
    let expect = mass * G * c;
    assert!((stretch - expect).abs() < 0.01 * expect, "static stretch {stretch} against m g c {expect}");
    assert!(r.vel[1].length() < 1e-6, "it has settled: {:?}", r.vel[1]);
}

#[test]
fn a_slack_rope_gives_no_force() {
    // The mass starts 1 m below the anchor on a 2 m rope: it falls freely until the rope is taut,
    // exactly as a mass with no line at all.
    let mut r = hang(9.0, 20.0, 2.0, 1e-6, 50.0, 0.5, true);
    let mut free = World::new();
    apply(&mut free, &[no_air(), pin(10.0), node(9.0, 20.0)]);
    let mut slack_steps = 0;
    for _ in 0..120 {
        step(&mut r);
        step(&mut free);
        if length(&free) < 2.0 {
            assert_eq!(r.pos[1], free.pos[1], "slack: no force and no damping");
            assert_eq!(r.vel[1], free.vel[1]);
            slack_steps += 1;
        }
    }
    assert!(slack_steps > 20, "the fall stayed slack for {slack_steps} steps");
    assert!(length(&r) < 2.0 + 0.01, "the rope caught the mass: {}", length(&r));
    // Pushed together it carries nothing either: two free masses side by side on a rope, one
    // moving toward the other, fall together under gravity and keep their sideways speeds.
    let mut w = World::new();
    apply(
        &mut w,
        &[
            no_air(),
            rec(CMD_ADD_NODE, 0, 0, [0.0, 500.0, 0.0, 1.0, 0.1, 0.0]),
            rec(CMD_ADD_NODE, 0, 0, [2.0, 500.0, 0.0, 1.0, 0.1, 0.0]),
            beam(0, 1, 2.0, 1e-6, 50.0, 0.5),
            rope(0, true),
        ],
    );
    w.vel[0] = Vec3::new(1.0, 0.0, 0.0);
    for _ in 0..30 {
        step(&mut w);
    }
    assert!((w.vel[0].x - 1.0).abs() < 1e-12 && w.vel[1].x.abs() < 1e-12 && w.vel[0].y == w.vel[1].y, "no push: {:?} {:?}", w.vel[0], w.vel[1]);
    assert!(w.events.iter().all(|e| e.kind != EVENT_BREAK), "slack is not strain");
}

#[test]
fn a_jerk_past_break_snaps_it() {
    // 500 kg dropped from beside the anchor on a stiff 2 m rope breaking at 5%: a beam would break
    // at once (its strain is near −100%); the rope holds while slack and snaps at the catch.
    let mut w = hang(9.99, 500.0, 2.0, 1e-6, 0.0, 0.05, true);
    let mut breaks = Vec::new();
    for s in 0..120 {
        let before = length(&w);
        step(&mut w);
        for e in w.events.iter().filter(|e| e.kind == EVENT_BREAK) {
            breaks.push((s, e.index, e.value, before));
        }
    }
    assert_eq!(breaks.len(), 1, "one break: {breaks:?}");
    let (s, index, value, before) = breaks[0];
    assert_eq!(index, 0);
    assert!(value > 0.05, "it broke in tension at strain {value}");
    assert!(before > 1.9, "it broke at the catch (step {s}, length before {before})");
    assert!(!w.beam_alive(0), "the rope is broken");
}

#[test]
fn bouncing_on_a_rope_for_ten_minutes_gains_no_energy() {
    // An undamped bungee: 10 kg dropped 1 m above the anchor on a soft 2 m rope.
    let (mass, c, rest) = (10.0, 1e-4, 2.0);
    let mut w = hang(11.0, mass, rest, c, 0.0, 50.0, true);
    let energy = |w: &World| {
        let s = (length(w) - rest).max(0.0);
        0.5 * mass * w.vel[1].dot(w.vel[1]) + mass * G * w.pos[1].y + 0.5 * s * s / c
    };
    let e0 = energy(&w);
    let mut most = e0;
    let mut catches = 0;
    let mut was_taut = false;
    for minute in 0..10 {
        for _ in 0..3600 {
            step(&mut w);
            most = most.max(energy(&w));
            let taut = length(&w) > rest;
            if taut && !was_taut {
                catches += 1;
            }
            was_taut = taut;
        }
        println!("{{\"type\":\"progress\",\"done\":{},\"total\":10,\"unit\":\"minutes\"}}", minute + 1);
    }
    let e1 = energy(&w);
    println!("bungee: start {e0:.6} J, most {most:.6} J, end {e1:.6} J, {catches} catches");
    // The solver loses energy (a plain beam spring settles within seconds, ER 023, 23.3), so the
    // bounces die away; the rope still goes slack and catches many times on the way.
    assert!(catches >= 10, "it bounced slack and taut: {catches} catches");
    assert!(most <= e0 * (1.0 + 1e-3), "no energy gain: start {e0}, most {most}");
    assert!(w.events.is_empty() || w.events.iter().all(|e| e.kind != EVENT_BREAK));
}

#[test]
fn bad_records_are_rejected_and_the_flag_is_saved() {
    let mut w = hang(8.0, 50.0, 2.0, 1e-5, 50.0, 0.5, false);
    let r = apply(&mut w, &[rope(1, true), rec(CMD_SET_BEAM_ROPE, 0, 2, [0.0; 6]), rope(0, true)]);
    assert_eq!(r, vec![REJECTED, REJECTED, 1]);
    assert!(w.beam_flags[0] & BEAM_ROPE != 0);
    apply(&mut w, &[rec(CMD_BREAK_BEAM, 0, 0, [0.0; 6])]);
    assert_eq!(apply(&mut w, &[rope(0, false)]), vec![REJECTED], "a broken beam is refused");

    let mut r = hang(8.0, 50.0, 2.0, 1e-5, 50.0, 0.5, true);
    for _ in 0..30 {
        step(&mut r);
    }
    let mut back = World::load(&r.save()).expect("the save loads");
    assert!(back.beam_flags[0] & BEAM_ROPE != 0, "the rope flag is saved");
    for _ in 0..30 {
        step(&mut r);
        step(&mut back);
    }
    assert_eq!(state_hash(&back), state_hash(&r));
}

#[test]
fn a_rope_set_and_cleared_steps_as_a_plain_beam() {
    let mut plain = hang(8.0, 50.0, 2.0, 1e-5, 50.0, 0.5, false);
    let mut w = hang(8.0, 50.0, 2.0, 1e-5, 50.0, 0.5, true);
    apply(&mut w, &[rope(0, false)]);
    assert_eq!(state_hash(&w), state_hash(&plain));
    for _ in 0..60 {
        step(&mut w);
        step(&mut plain);
    }
    assert_eq!(state_hash(&w), state_hash(&plain));
}
