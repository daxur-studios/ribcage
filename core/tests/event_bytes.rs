//! Plan 024, phase 24.3: byte equality of the event stream. Five recorded scenes are replayed on
//! 1, 2 and 8 threads; after every step the event records, the impact table, the splash table and
//! the overflow count are fed, as the raw bytes the host reads, into one FNV-1a digest per scene.
//! The digest must be the same on every thread count and equal the stated [`SCENES`] value, which
//! `test/event-bytes.test.ts` checks the WebAssembly build gives too. Run with `--nocapture` to
//! see each scene's events by kind.

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::event::Event;
use beam_core::hooks::{Impact, Splash};
use beam_core::real::Real;
use beam_core::sim::step;
use beam_core::world::World;

const HEADER_BYTES: usize = 40;

/// The scenes, their recordings and the digest of their full event stream. The same table is in
/// `test/event-bytes.test.ts`. Between them they send yields, breaks, wakes, sleeps, splits,
/// segments, breaches, contacts began and ended, impacts and splashes; none of the committed
/// recordings freezes a beam, breaks a joint or parks a vessel.
const SCENES: [(&str, &[u8], u64); 5] = [
    ("weak-bridge", include_bytes!("../../test/fixtures/weak-bridge.rcrd"), 0x4491_155b_b438_425e),
    ("catch-ram-crush", include_bytes!("../../test/fixtures/catch-ram-crush.rcrd"), 0x925b_14c2_a6ac_ca24),
    ("raft-breach", include_bytes!("../../test/fixtures/raft-breach.rcrd"), 0xf4e5_1361_1db9_48c3),
    ("teleport-k8-landing-split", include_bytes!("../../test/fixtures/teleport-k8-landing-split.rcrd"), 0xad24_5a6d_9062_a57c),
    ("mech-catch", include_bytes!("../../test/fixtures/mech-catch.rcrd"), 0xf443_bcde_96ff_e6bb),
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

/// FNV-1a, 64 bits.
struct Digest(u64);

impl Digest {
    fn feed(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0 ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
}

/// The bytes of a `repr(C)` record slice, as the host sees them through the core's pointers.
fn bytes_of<T: Copy>(rows: &[T]) -> &[u8] {
    // SAFETY: `Event`, `Impact` and `Splash` are `repr(C)` with no padding (24, 64 and 48 bytes).
    unsafe { std::slice::from_raw_parts(rows.as_ptr().cast::<u8>(), std::mem::size_of_val(rows)) }
}

/// Replays one scene on `threads` threads; returns the digest and the event count per kind.
fn run(lists: &[Vec<Command>], threads: u32) -> (u64, [usize; 16]) {
    assert_eq!(std::mem::size_of::<Event>(), 24);
    assert_eq!(std::mem::size_of::<Impact>(), 64);
    assert_eq!(std::mem::size_of::<Splash>(), 48);
    let mut w = World::new();
    w.threads = threads;
    let mut results = Vec::new();
    apply_commands(&mut w, &lists[0], &mut results);
    let mut d = Digest(0xcbf2_9ce4_8422_2325);
    let mut by_kind = [0usize; 16];
    for list in &lists[1..] {
        apply_commands(&mut w, list, &mut results);
        step(&mut w);
        let (e, i, s) = (&w.events, &w.hooks.impacts, &w.hooks.splashes);
        for n in [e.len(), i.len(), s.len(), w.hooks.overflow as usize] {
            d.feed(&(n as u32).to_le_bytes());
        }
        d.feed(bytes_of(e));
        d.feed(bytes_of(i));
        d.feed(bytes_of(s));
        for x in e {
            by_kind[(x.kind as usize).min(15)] += 1;
        }
    }
    (d.0, by_kind)
}

#[test]
fn every_scene_gives_one_event_stream_on_one_two_and_eight_threads() {
    std::thread::scope(|sc| {
        let handles: Vec<_> = SCENES
            .iter()
            .map(|&(name, bytes, want)| {
                sc.spawn(move || {
                    let lists = lists(bytes);
                    let (one, kinds) = run(&lists, 1);
                    println!("{name}: {} steps, digest {one:#018x}, events by kind {kinds:?}", lists.len() - 1);
                    for t in [2, 8] {
                        assert_eq!(run(&lists, t).0, one, "{name}: the event stream differs on {t} threads");
                    }
                    (name, one, want)
                })
            })
            .collect();
        let mut wrong = Vec::new();
        for h in handles {
            let (name, got, want) = h.join().expect("a scene panicked");
            if got != want {
                wrong.push(format!("{name}: {got:#018x}, stated {want:#018x}"));
            }
        }
        assert!(wrong.is_empty(), "digests differ from the stated ones:\n{}", wrong.join("\n"));
    });
}
