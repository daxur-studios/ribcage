//! Command tapes for R9 (plan 020, phase 20.7). With `RC_TAPE_DIR` set, a test turns a fresh
//! world's tape on ([`on`]) and, after its last step, saves the run as a recording ([`save`]) in
//! the format of `src/recording.ts`. `tests/planet_threads.rs` then replays every saved run on 1,
//! 2 and 8 threads and `test/planet-r9.test.ts` in WebAssembly, each against the saved hash.
//! Without the variable both calls do nothing, so the tests run as before.

#![allow(dead_code)]

use beam_core::command::{Command, COMMAND_BYTES};
use beam_core::real::Real;
use beam_core::sim::state_hash;
use beam_core::world::World;
use std::path::PathBuf;

/// The ABI the recordings are stamped with.
pub const ABI: u32 = beam_core::ffi::ABI_VERSION;

pub fn dir() -> Option<PathBuf> {
    std::env::var_os("RC_TAPE_DIR").map(PathBuf::from)
}

/// Turns the tape of a fresh world on, if tapes are wanted.
pub fn on(w: &mut World) {
    if dir().is_some() {
        assert_eq!(w.step_count, 0, "a tape starts on a fresh world");
        w.tape = Some(vec![Vec::new()]);
    }
}

/// The recording bytes of `lists` (`steps + 1` of them: the setup, then the list applied right
/// before each step) ending on `hash`, no checkpoints.
pub fn encode(lists: &[Vec<Command>], hash: u64) -> Vec<u8> {
    let steps = (lists.len() - 1) as u32;
    let mut out = Vec::new();
    out.extend_from_slice(b"RCRD");
    for v in [1u32, ABI, COMMAND_BYTES as u32, steps, steps + 1, 0, 0] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.extend_from_slice(&hash.to_le_bytes());
    for l in lists {
        out.extend_from_slice(&(l.len() as u32).to_le_bytes());
        for c in l {
            for v in [c.kind, c.a, c.b, c.reserved] {
                out.extend_from_slice(&v.to_le_bytes());
            }
            for x in c.f {
                out.extend_from_slice(&(x as Real).to_le_bytes());
            }
        }
    }
    out
}

/// Saves the run so far as `<RC_TAPE_DIR>/<name>.rcrd`. Call it right after a step: commands
/// sent after the last step would be in the world but not in the file.
pub fn save(w: &mut World, name: &str) {
    let Some(dir) = dir() else { return };
    let Some(mut lists) = w.tape.take() else { return };
    // The world's tape has `[k]` sent before step k + 1, and a last list opened by the last step.
    // A recording (`src/recording.ts`) has list 0 as the setup and list k applied right before
    // step k, so the setup is `[0]`, list 1 is empty and list k + 1 is `[k]`.
    assert!(lists.pop().is_some_and(|l| l.is_empty()), "{name}: commands after the last step");
    lists.insert(1, Vec::new());
    assert_eq!(lists.len() as u64, w.step_count + 1, "{name}: the tape missed a step");
    let hash = state_hash(w);
    std::fs::create_dir_all(&dir).expect("the tape folder");
    std::fs::write(dir.join(format!("{name}.rcrd")), encode(&lists, hash)).expect("a tape file");
    println!("tape {name}: {} steps, hash {hash:016x}", lists.len() - 1);
}
