//! Seam breaks on every thread count (plan 009, phase 9.1). The visual layer learns which seams are
//! open from break events alone; here the core's own events are folded per seam with the core's own
//! `beam_seam`, on 1 and 8 threads and in other task orders, and the log must be the same everywhere
//! and equal to the numbers `test/seams.test.ts` pins for the page's tracker (WebAssembly, one thread).
//! Read-only: this test changes no core code and no hash.

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::event::EVENT_BREAK;
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::task::TaskOrder;
use beam_core::world::World;

const HEADER_BYTES: usize = 40;

const CONFIGS: [(u32, TaskOrder); 4] = [
    (1, TaskOrder::Forward),
    (8, TaskOrder::Forward),
    (1, TaskOrder::Reversed),
    (8, TaskOrder::Permuted(0x5eed_0901)),
];

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

fn u64_at(b: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(b[o..o + 8].try_into().unwrap())
}

fn command_at(b: &[u8]) -> Command {
    let w = std::mem::size_of::<Real>();
    let mut f = [0.0; 6];
    for (i, x) in f.iter_mut().enumerate() {
        *x = Real::from_le_bytes(b[16 + i * w..16 + (i + 1) * w].try_into().unwrap());
    }
    Command { kind: u32_at(b, 0), a: u32_at(b, 4), b: u32_at(b, 8), reserved: u32_at(b, 12), f }
}

/// The command lists of a recording and its final hash.
fn read_recording(bytes: &[u8]) -> (Vec<Vec<Command>>, u64) {
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES, "record size differs from this build");
    let steps = u32_at(bytes, 16) as usize;
    let cps = u32_at(bytes, 24) as usize;
    let mut o = HEADER_BYTES + cps * 8;
    let mut lists = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        lists.push((0..n).map(|i| command_at(&bytes[o + i * COMMAND_BYTES..])).collect());
        o += n * COMMAND_BYTES;
    }
    (lists, u64_at(bytes, 32))
}

/// What one run saw: every break in a seam as (seam, step), in event order, and per seam the beam
/// count and the broken count at the end, and the seams that ended fully open as (seam, last step).
#[derive(Debug, PartialEq)]
struct Dump {
    breaks: Vec<(u32, u64)>,
    beams: Vec<u32>,
    broken: Vec<u32>,
    open: Vec<(u32, u64)>,
}

fn run(bytes: &[u8], threads: u32, order: TaskOrder) -> Dump {
    let (lists, hash) = read_recording(bytes);
    let mut world = World::new();
    world.threads = threads;
    world.task_order = order;
    let mut results = Vec::new();
    apply_commands(&mut world, &lists[0], &mut results);
    let seams = world.seam_a.len();
    let mut beams = vec![0u32; seams];
    for b in 0..world.beam_a.len() as u32 {
        if let Some(s) = world.beam_seam(b) {
            beams[s as usize] += 1;
        }
    }
    let mut breaks = Vec::new();
    let mut broken = vec![0u32; seams];
    let mut last = vec![0u64; seams];
    for list in lists.iter().skip(1) {
        apply_commands(&mut world, list, &mut results);
        step(&mut world);
        for e in world.events.iter().filter(|e| e.kind == EVENT_BREAK) {
            if let Some(s) = world.beam_seam(e.index) {
                breaks.push((s, e.step));
                broken[s as usize] += 1;
                last[s as usize] = e.step;
            }
        }
    }
    assert_eq!(state_hash(&world), hash, "{threads} threads, {order:?}: the recording's hash");
    let open = (0..seams).filter(|&s| beams[s] > 0 && broken[s] == beams[s]).map(|s| (s as u32, last[s])).collect();
    Dump { breaks, beams, broken, open }
}

fn on_every_config(name: &str, bytes: &[u8]) -> Dump {
    let mut first: Option<Dump> = None;
    for (threads, order) in CONFIGS {
        let d = run(bytes, threads, order);
        match &first {
            None => first = Some(d),
            Some(f) => assert_eq!(&d, f, "{name}: the seam log differs on {threads} threads, {order:?}"),
        }
    }
    first.unwrap()
}

#[test]
fn hard_landing_seam_breaks_are_the_same_on_1_and_8_threads() {
    let d = on_every_config("hard-landing-rigid", include_bytes!("../../test/fixtures/hard-landing-rigid.rcrd"));
    // The numbers `test/seams.test.ts` pins for the page's tracker (a broken count per seam, none open).
    assert_eq!(d.beams, [24, 24, 24, 24, 40, 12, 12, 12, 12]);
    assert_eq!(d.broken, [0, 0, 2, 0, 0, 2, 0, 0, 0]);
    assert!(d.open.is_empty(), "the hopper's landing opens no whole seam: {:?}", d.open);
}

#[test]
fn hopper_on_rover_seam_breaks_are_the_same_on_1_and_8_threads() {
    let d = on_every_config("collide-hopper", include_bytes!("../../test/fixtures/collide-hopper.rcrd"));
    // Moved in 15.13 from [.., 1, 0, 2] (per-end ground drain), then to [.., 3, 0, 2] in 16.3 (re-recorded with activation and the socket rule).
    // The hinge pivot correction (d454d9b9) leaves seam 10 intact, even on the old tape.
    assert_eq!(d.broken, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
    assert!(d.open.is_empty(), "{:?}", d.open);
}
