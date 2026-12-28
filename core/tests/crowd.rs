//! Plan 028, phase 28.7: the crowd's native replay and the rest rules of the parked tier.

use beam_core::character::{CHAR_DOWN, CHAR_STANDING};
use beam_core::command::{apply_commands, Command, CMD_SET_CHARACTER_MOVE, CMD_SET_SLEEPING, COMMAND_BYTES, REJECTED};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

#[path = "support/walker.rs"]
mod walker;
use walker::{flat_world, walker, ROBOT};

/// `test/fixtures/crowd.cmds`, written by `scripts/crowd-fixture.mjs`.
const CROWD: &[u8] = include_bytes!("../../test/fixtures/crowd.cmds");
/// Pinned from the WebAssembly run in `test/crowd.test.ts`.
const CROWD_HASH: u64 = 0x382a_e77a_2e44_ad32;

fn command_at(b: &[u8]) -> Command {
    let u = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
    let w = std::mem::size_of::<Real>();
    let mut f = [0.0; 6];
    for (i, x) in f.iter_mut().enumerate() {
        *x = Real::from_le_bytes(b[16 + i * w..16 + (i + 1) * w].try_into().unwrap());
    }
    Command { kind: u(0), a: u(4), b: u(8), reserved: u(12), f }
}

fn send(w: &mut World, records: &[Command]) {
    let mut results = Vec::new();
    apply_commands(w, records, &mut results);
    assert!(results.iter().all(|&r| r != REJECTED));
}

fn walk(w: &mut World, c: u32, speed: Real) {
    send(w, &[Command { kind: CMD_SET_CHARACTER_MOVE, a: c, b: 0, reserved: 0, f: [0.0, 0.0, 1.0, speed, 0.0, 0.0] }]);
}

fn run(w: &mut World, steps: usize) {
    for _ in 0..steps {
        step(w);
    }
}

#[test]
fn the_crowd_reaches_the_webassembly_hash_on_every_thread_count() {
    let records: Vec<Command> = (0..CROWD.len() / COMMAND_BYTES).map(|i| command_at(&CROWD[i * COMMAND_BYTES..])).collect();
    for threads in [1, 2, 8] {
        let mut w = World::new();
        w.threads = threads;
        send(&mut w, &records);
        run(&mut w, 240);
        walk(&mut w, 0, 1.2);
        run(&mut w, 120);
        walk(&mut w, 0, 0.0);
        run(&mut w, 360);
        assert_eq!(state_hash(&w), CROWD_HASH, "{threads} threads");
    }
}

/// A character waiting to get up lies still, and must not be frozen there.
#[test]
fn a_character_waiting_to_get_up_does_not_park() {
    for (dial, parks) in [(1.0, false), (0.0, true)] {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, ROBOT);
        let torso = k.torso[0];
        send(&mut w, &[Command { kind: CMD_SET_SLEEPING, a: 2, b: 0, reserved: 0, f: [0.0; 6] }]);
        let c = k.ch as usize;
        assert_eq!(w.chars[c].state, CHAR_STANDING);
        w.chars[c].dial = dial;
        w.chars[c].state = CHAR_DOWN;
        let mut parked = false;
        for _ in 0..900 {
            // Held down: the wait never ends.
            w.chars[c].timer = 0;
            step(&mut w);
            parked |= w.node_parked(torso);
        }
        assert_eq!(parked, parks, "dial {dial}");
    }
}
