//! Plan 024, phase 24.7: world save. Recorded scenes, wrecks among them, are replayed; partway
//! through (a third and two thirds of the way on one thread, halfway on eight) the world is saved
//! and loaded into a fresh one, and both run on with the same commands. After every later step the loaded world must have the unbroken run's state hash and
//! the same events, and at the end the two must save to the same bytes. Saves from another ABI,
//! short saves and damaged saves are refused with a message.

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::ffi::ABI_VERSION;
use beam_core::real::Real;
use beam_core::save::SAVE_HEADER_BYTES;
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

const HEADER_BYTES: usize = 40;

/// Wrecks (a bridge that breaks, a crushed ram, a breached raft, a landing that splits, a
/// mechanism catch, a collapsing tower), a hard plane landing on wheels, a parked landing, a
/// self-folding craft and a leg craft that sleeps.
const SCENES: [(&str, &[u8]); 10] = [
    ("weak-bridge", include_bytes!("../../test/fixtures/weak-bridge.rcrd")),
    ("catch-ram-crush", include_bytes!("../../test/fixtures/catch-ram-crush.rcrd")),
    ("raft-breach", include_bytes!("../../test/fixtures/raft-breach.rcrd")),
    ("teleport-k8-landing-split", include_bytes!("../../test/fixtures/teleport-k8-landing-split.rcrd")),
    ("mech-catch", include_bytes!("../../test/fixtures/mech-catch.rcrd")),
    ("tower-collapse", include_bytes!("../../test/fixtures/tower-collapse.rcrd")),
    ("plane-hard-landing", include_bytes!("../../test/fixtures/plane-hard-landing.rcrd")),
    ("rebase-landed", include_bytes!("../../test/fixtures/rebase-landed.rcrd")),
    ("self-fold", include_bytes!("../../test/fixtures/self-fold.rcrd")),
    ("teleport-k8-legs-sleep", include_bytes!("../../test/fixtures/teleport-k8-legs-sleep.rcrd")),
];

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

fn command_at(b: &[u8]) -> Command {
    let w = std::mem::size_of::<Real>();
    let mut f = [0.0; 6];
    for (i, x) in f.iter_mut().enumerate() {
        *x = Real::from_le_bytes(b[16 + i * w..16 + (i + 1) * w].try_into().unwrap());
    }
    Command { kind: u32_at(b, 0), a: u32_at(b, 4), b: u32_at(b, 8), reserved: u32_at(b, 12), f }
}

/// The recording's `steps + 1` command lists.
fn lists(bytes: &[u8]) -> Vec<Vec<Command>> {
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES, "record size differs from this build");
    let steps = u32_at(bytes, 16) as usize;
    let cps = u32_at(bytes, 24) as usize;
    let mut o = HEADER_BYTES + cps * 8;
    let mut out = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        out.push((0..n).map(|i| command_at(&bytes[o + i * COMMAND_BYTES..])).collect());
        o += n * COMMAND_BYTES;
    }
    out
}

/// Replays the scene, saves after step `at`, loads, and runs both to the end in lockstep.
/// Returns the save's size in bytes.
fn split_run(name: &str, lists: &[Vec<Command>], threads: u32, at: usize) -> usize {
    let mut w = World::new();
    w.threads = threads;
    let mut results = Vec::new();
    apply_commands(&mut w, &lists[0], &mut results);
    for list in &lists[1..=at] {
        apply_commands(&mut w, list, &mut results);
        step(&mut w);
    }
    let saved = w.save();
    let mut l = World::load(&saved).unwrap_or_else(|e| panic!("{name}: load failed: {e}"));
    assert_eq!(l.save(), saved, "{name}: a loaded world saves to other bytes");
    for (k, list) in lists[at + 1..].iter().enumerate() {
        apply_commands(&mut w, list, &mut results);
        apply_commands(&mut l, list, &mut results);
        step(&mut w);
        step(&mut l);
        let s = at + 1 + k;
        assert_eq!(state_hash(&l), state_hash(&w), "{name}: hash differs {} steps after the load (step {s})", k + 1);
        assert_eq!(l.events, w.events, "{name}: events differ at step {s}");
        assert_eq!(l.hooks.impacts, w.hooks.impacts, "{name}: impacts differ at step {s}");
        assert_eq!(l.hooks.splashes, w.hooks.splashes, "{name}: splashes differ at step {s}");
    }
    assert_eq!(l.save(), w.save(), "{name}: the two runs end in different saves");
    saved.len()
}

#[test]
fn a_loaded_world_runs_on_to_the_unbroken_hashes() {
    std::thread::scope(|sc| {
        let handles: Vec<_> = SCENES
            .iter()
            .map(|&(name, bytes)| {
                sc.spawn(move || {
                    let lists = lists(bytes);
                    let steps = lists.len() - 1;
                    let mut sizes = Vec::new();
                    for (threads, at) in [(1, steps / 3), (1, 2 * steps / 3), (8, steps / 2)] {
                        sizes.push(split_run(name, &lists, threads, at.max(1)));
                    }
                    println!("{name}: {steps} steps, saves of {sizes:?} bytes");
                })
            })
            .collect();
        for h in handles {
            h.join().expect("a scene failed");
        }
    });
}

/// A small world mid-fall: one scene's first steps.
fn small_save() -> Vec<u8> {
    let lists = lists(SCENES[0].1);
    let mut w = World::new();
    let mut results = Vec::new();
    for list in &lists[..=10] {
        apply_commands(&mut w, list, &mut results);
        step(&mut w);
    }
    w.save()
}

#[test]
fn another_abi_is_refused_by_name() {
    let mut s = small_save();
    s[8..12].copy_from_slice(&(ABI_VERSION - 1).to_le_bytes());
    let e = World::load(&s).err().expect("an older ABI's save loaded");
    assert!(e.contains(&format!("ABI {}", ABI_VERSION - 1)) && e.contains(&format!("ABI {ABI_VERSION}")), "{e}");
}

#[test]
fn short_and_damaged_saves_are_refused() {
    let s = small_save();
    assert!(World::load(&s[..s.len() - 1]).is_err(), "a short save loaded");
    assert!(World::load(&s[..10]).is_err(), "a header-only save loaded");
    assert!(World::load(b"not a save at all, just text").is_err());
    let mut long = s.clone();
    long.push(0);
    assert!(World::load(&long).is_err(), "a save with bytes left over loaded");
    // The first node's x position: the length of `pos` is 8 bytes, then x's bits.
    let mut bent = s.clone();
    bent[SAVE_HEADER_BYTES + 8 + 3] ^= 0x10;
    let e = World::load(&bent).err().expect("a save with a changed position loaded");
    assert!(e.contains("hashes"), "{e}");
}
