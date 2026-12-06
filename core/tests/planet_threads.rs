//! Round planets, phase 20.7 (plan 020), R9: every new planet scene gives one hash on 1, 2 and 8
//! threads, natively and in WebAssembly.
//!
//! - The raft of `test/fixtures/raft.cmds` afloat on the round sea of planets of 100 m, 10 km and
//!   1,000 km, built from commands here, runs on 1, 2 and 8 threads to one hash per radius.
//! - The closed-loop and long scenes (the six parked craft of `tests/parked.rs` on the sphere and
//!   on hills, the grid hopper at three radii, the drive and the hops of `tests/planet_drive.rs`)
//!   save their command streams as recordings when `RC_TAPE_DIR` is set (`support/tape.rs`).
//!   The ignored test here replays every recording in that folder on 1, 2 and 8 threads against
//!   its saved hash; `test/planet-r9.test.ts` replays the same files in WebAssembly.
//!
//! Run: `RC_TAPE_DIR=<dir> cargo test --release --test parked --test planet_drive --test
//! planet_threads`, then `cargo test --release --test planet_threads -- --ignored` with the same
//! folder (`scripts/run-20-7-checks.sh` does both, then the WebAssembly replay).

#[path = "support/parts.rs"]
mod parts;
#[path = "support/tape.rs"]
mod tape;

use beam_core::command::*;
use beam_core::park::NODE_PARKED;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use parts::{cmd, place_by, records, u32_at, Counts, RAFT};

const G0: Real = 9.81;
const RHO: Real = 1025.0;
const RADII: [Real; 3] = [100.0, 1.0e4, 1.0e6];
const THREADS: [u32; 3] = [1, 2, 8];
const RAFT_STEPS: u64 = 1_500;

/// The raft scene on a planet of radius `r` whose sea is at its ground radius. The raft sits at
/// the origin, turned so its up is `d` (0.5 rad from +y about +z); the planet centre is `−r d`, so
/// the craft stays near the origin at every radius. Parking on.
fn raft_scene(r: Real) -> Vec<Command> {
    let (s, c) = (0.5 as Real).sin_cos();
    let d = Vec3::new(-s, c, 0.0);
    let centre = d * -r;
    let mut out = vec![
        cmd(CMD_SET_PLANET, 0, 0, &[centre.x, centre.y, centre.z, r, G0, r]),
        cmd(CMD_SET_WATER, 0, 0, &[0.0, RHO, 0.0, 0.0, 0.0, 0.0]),
    ];
    let mut n = Counts::default();
    place_by(&mut out, RAFT, &mut n, [[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], Vec3::ZERO);
    out.push(cmd(CMD_SET_SLEEPING, 2, 0, &[]));
    out
}

fn run_raft(r: Real, threads: u32, tape_it: bool) -> (u64, Option<u64>) {
    let mut w = World::new();
    w.threads = threads;
    if tape_it {
        tape::on(&mut w);
    }
    let mut res = Vec::new();
    apply_commands(&mut w, &raft_scene(r), &mut res);
    assert!(!res.contains(&REJECTED), "R={r}: a raft command was rejected");
    let mut parked_at = None;
    for k in 1..=RAFT_STEPS {
        step(&mut w);
        if parked_at.is_none() && (0..w.node_count() as usize).all(|i| w.node_flags[i] & NODE_PARKED != 0) {
            parked_at = Some(k);
        }
    }
    if tape_it {
        tape::save(&mut w, &format!("raft-{r}"));
    }
    (state_hash(&w), parked_at)
}

#[test]
fn r9_the_raft_on_a_round_sea_gives_one_hash_on_1_2_and_8_threads() {
    for r in RADII {
        let runs: Vec<(u64, Option<u64>)> = std::thread::scope(|s| {
            let hs: Vec<_> = THREADS.iter().map(|&t| s.spawn(move || run_raft(r, t, t == 1))).collect();
            hs.into_iter().map(|h| h.join().expect("a raft run panicked")).collect()
        });
        println!("R9 raft R={r}: hash {:016x}, parked at {:?}", runs[0].0, runs[0].1);
        for (t, run) in THREADS.iter().zip(&runs) {
            assert_eq!(run.0, runs[0].0, "R={r}: the raft's hash differs on {t} threads");
        }
    }
}

// ---- Replaying the saved tapes -----------------------------------------------------------------

/// A recording's per-step lists and its final hash.
fn read(bytes: &[u8]) -> (Vec<Vec<Command>>, u64) {
    assert_eq!(&bytes[0..4], b"RCRD");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES);
    let steps = u32_at(bytes, 16) as usize;
    let cps = u32_at(bytes, 24) as usize;
    let hash = u64::from_le_bytes(bytes[32..40].try_into().unwrap());
    let mut o = 40 + cps * 8;
    let mut lists = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        lists.push(records(&bytes[o..o + n * COMMAND_BYTES]));
        o += n * COMMAND_BYTES;
    }
    assert_eq!(o, bytes.len());
    (lists, hash)
}

/// Replays as `src/recording.ts` does: list 0 is the setup, then list k is applied and step k taken.
fn replay(lists: &[Vec<Command>], threads: u32) -> u64 {
    let mut w = World::new();
    w.threads = threads;
    let mut res = Vec::new();
    for (k, l) in lists.iter().enumerate() {
        apply_commands(&mut w, l, &mut res);
        assert!(!res.contains(&REJECTED), "a taped command was rejected in list {k}");
        if k > 0 {
            step(&mut w);
        }
    }
    state_hash(&w)
}

#[test]
#[ignore = "replays the tapes the planet tests save with RC_TAPE_DIR set; run by scripts/run-20-7-checks.sh"]
fn r9_every_saved_planet_tape_gives_its_hash_on_1_2_and_8_threads() {
    let dir = tape::dir().expect("set RC_TAPE_DIR to the folder of saved tapes");
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .expect("the tape folder")
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "rcrd"))
        .collect();
    files.sort();
    assert!(!files.is_empty(), "no tapes in {}", dir.display());
    let mut failed = Vec::new();
    for f in &files {
        let (lists, want) = read(&std::fs::read(f).unwrap());
        let got: Vec<u64> = std::thread::scope(|s| {
            let hs: Vec<_> = THREADS.iter().map(|&t| { let l = &lists; s.spawn(move || replay(l, t)) }).collect();
            hs.into_iter().map(|h| h.join().expect("a replay panicked")).collect()
        });
        let name = f.file_stem().unwrap().to_string_lossy().into_owned();
        let ok = got.iter().all(|&h| h == want);
        println!("R9 {name}: {} steps, saved {want:016x}, 1/2/8 threads {:016x} {:016x} {:016x} {}", lists.len() - 1, got[0], got[1], got[2], if ok { "ok" } else { "DIFFERS" });
        if !ok {
            failed.push(name);
        }
    }
    assert!(failed.is_empty(), "hashes differ: {failed:?}");
}
