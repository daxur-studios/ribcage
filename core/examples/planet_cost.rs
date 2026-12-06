//! Round planets, phase 20.7 (plan 020), R10: what planet mode costs.
//!
//! - **B3 with a planet.** Replays the B3 recording (`artifacts/timing-m8/b3.rcrd`, made by
//!   `scripts/m8-recordings.mjs`) as recorded and again with a 1,000 km planet set first (centre
//!   `(0, −1e6, 0)`, g0 9.81, no sea). The flat terrain stays the ground, so the scene is the same
//!   but gravity, up and sleep come from the planet. The recording's own hash no longer applies to
//!   the planet run; only the time matters. Mean milliseconds per step over the whole replay.
//! - **A parked fleet.** Sixteen tanks (`test/fixtures/tank.cmds`) on a 4 × 4 grid 6 m apart:
//!   once on flat rock in rigid sleep (sleeping mode 1), once on the ground of the 1,000 km planet
//!   with parking (mode 2). Each settles for `SETTLE` steps, then the mean of the next `MEASURE`
//!   steps is the fleet's cost at rest.
//!
//! Every case runs `--runs` times (default 5, fresh world each time) and the median is reported.
//! Usage: cargo run --release -p beam-core --example planet_cost -- [--threads N] [--runs R] [b3.rcrd]

#[path = "../tests/support/parts.rs"]
#[allow(dead_code)]
mod parts;

use beam_core::command::{apply_commands, Command, CMD_SET_PLANET, CMD_SET_PLANET_GROUND, CMD_SET_SLEEPING, COMMAND_BYTES, REJECTED};
use beam_core::body::NO_BODY;
use beam_core::park::NODE_PARKED;
use beam_core::real::{Real, Vec3};
use beam_core::sim::step_with_rule;
use beam_core::solver::SubstepRule;
use beam_core::world::{World, NODE_ALIVE, NODE_FROZEN};
use parts::{cmd, place, records, rock, u32_at, Counts, TANK, UPRIGHT};
use std::time::Instant;

const R: Real = 1.0e6;
const G0: Real = 9.81;
const SETTLE: usize = 1_500;
const MEASURE: usize = 600;

fn planet() -> Command {
    cmd(CMD_SET_PLANET, 0, 0, &[0.0, -R, 0.0, R, G0, 0.0])
}

fn read(bytes: &[u8]) -> Vec<Vec<Command>> {
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES, "record size differs from this build");
    let steps = u32_at(bytes, 16) as usize;
    let mut o = 40 + u32_at(bytes, 24) as usize * 8;
    let mut lists = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        lists.push(records(&bytes[o..o + n * COMMAND_BYTES]));
        o += n * COMMAND_BYTES;
    }
    lists
}

fn timed_step(w: &mut World) -> f64 {
    let t = Instant::now();
    step_with_rule(w, SubstepRule::DEFAULT);
    t.elapsed().as_secs_f64() * 1e3
}

/// One B3 replay: mean ms per step, and the mean of each of the step's parts ([`PARTS`]).
fn b3(lists: &[Vec<Command>], threads: u32, with_planet: bool) -> (f64, [f64; 6]) {
    let mut w = World::new();
    w.threads = threads;
    let mut res = Vec::new();
    if with_planet {
        apply_commands(&mut w, &[planet()], &mut res);
    }
    apply_commands(&mut w, &lists[0], &mut res);
    let (mut ms, mut parts) = (0.0, [0.0; 6]);
    let steps = (lists.len() - 1) as f64;
    for l in &lists[1..] {
        apply_commands(&mut w, l, &mut res);
        let t = Instant::now();
        let st = step_with_rule(&mut w, SubstepRule::DEFAULT);
        ms += t.elapsed().as_secs_f64() * 1e3;
        add_parts(&mut parts, &st.profile, steps);
    }
    (ms / steps, parts)
}

fn add_parts(parts: &mut [f64; 6], p: &beam_core::sim::Profile, n: f64) {
    for (a, v) in parts.iter_mut().zip([p.forces, p.search, p.touch, p.build, p.tasks, p.merge + p.after]) {
        *a += v as f64 / 1e6 / n;
    }
}

fn show(parts: [f64; 6]) -> String {
    PARTS.iter().zip(parts).map(|(n, v)| format!("{n} {v:.3}")).collect::<Vec<_>>().join(", ")
}

/// The step's parts (`sim::Profile`), in ms.
const PARTS: [&str; 6] = ["forces", "search", "touch", "build", "tasks", "after"];

/// One fleet run: mean ms per step at rest, live nodes not resting at the end, and the parts' means.
fn fleet(threads: u32, on_planet: bool, mode: u32) -> (f64, usize, [f64; 6]) {
    let mut out = if on_planet { vec![planet(), cmd(CMD_SET_PLANET_GROUND, 0, 0, &[0.8])] } else { rock() };
    let mut n = Counts::default();
    const SPOTS: [Real; 4] = [-9.0, -3.0, 3.0, 9.0];
    for k in 0..16 {
        let (x, z) = (SPOTS[k % 4], SPOTS[k / 4]);
        // The planet's surface drops x²/2R (40 µm at 9 m) from the pole: below the lift's margin.
        place(&mut out, TANK, &mut n, UPRIGHT, Vec3::new(x, 0.22, z));
    }
    out.push(cmd(CMD_SET_SLEEPING, mode, 0, &[]));
    let mut w = World::new();
    w.threads = threads;
    let mut res = Vec::new();
    apply_commands(&mut w, &out, &mut res);
    assert!(!res.contains(&REJECTED), "a fleet command was rejected");
    for _ in 0..SETTLE {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
    }
    let (mut ms, mut parts) = (0.0, [0.0; 6]);
    for _ in 0..MEASURE {
        let t = Instant::now();
        let st = step_with_rule(&mut w, SubstepRule::DEFAULT);
        ms += t.elapsed().as_secs_f64() * 1e3;
        add_parts(&mut parts, &st.profile, MEASURE as f64);
    }
    let rest = if mode == 2 { NODE_PARKED | NODE_FROZEN } else { NODE_FROZEN };
    let resting = |i: usize| w.node_flags[i] & rest != 0 || w.node_body[i] != NO_BODY;
    let awake = (0..w.node_count() as usize).filter(|&i| w.node_flags[i] & NODE_ALIVE != 0 && !resting(i)).count();
    (ms / MEASURE as f64, awake, parts)
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.total_cmp(b));
    v[v.len() / 2]
}

fn main() {
    let mut threads = 4u32;
    let mut runs = 5usize;
    let mut file = String::from("artifacts/timing-m8/b3.rcrd");
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--threads" => threads = args.next().and_then(|v| v.parse().ok()).expect("--threads N"),
            "--runs" => runs = args.next().and_then(|v| v.parse().ok()).expect("--runs R"),
            _ => file = a,
        }
    }
    let lists = read(&std::fs::read(&file).unwrap_or_else(|e| panic!("{file}: {e}")));
    // Alternate the two cases so drift in the machine's speed falls on both alike.
    let (mut plain, mut round) = (Vec::new(), Vec::new());
    let (mut plain_parts, mut round_parts) = ([0.0; 6], [0.0; 6]);
    for _ in 0..runs {
        let (m, p) = b3(&lists, threads, false);
        plain.push(m);
        plain_parts = p;
        let (m, p) = b3(&lists, threads, true);
        round.push(m);
        round_parts = p;
    }
    let (p, r) = (median(plain.clone()), median(round.clone()));
    println!("R10 B3 {threads} threads, {} steps, median of {runs}: flat {p:.3} ms, with planet {r:.3} ms, {:+.1}%", lists.len() - 1, (r / p - 1.0) * 100.0);
    println!("  runs flat {plain:.3?}, planet {round:.3?}");
    println!("R10 B3 parts, last run: flat {}", show(plain_parts));
    println!("R10 B3 parts, last run: planet {}", show(round_parts));
    // The fleet: rigid sleep on flat rock (the reference), parked on the planet (R10), and the two
    // other pairings so the planet's own cost and parking's own saving show apart.
    for (name, on_planet, mode) in [("rigid sleep, flat rock", false, 1), ("parked, planet", true, 2), ("rigid sleep, planet", true, 1), ("parked, flat rock", false, 2)] {
        let mut t = Vec::new();
        let (mut awake, mut parts) = (0, [0.0; 6]);
        for _ in 0..runs {
            let (m, a, p) = fleet(threads, on_planet, mode);
            t.push(m);
            awake = awake.max(a);
            parts = p;
        }
        let m = median(t.clone());
        println!("R10 fleet of 16, {name}, {threads} threads, median of {runs}: {m:.4} ms per step ({awake} nodes neither frozen, parked nor rigid); last run {}", show(parts));
        println!("  runs {t:.4?}");
    }
}
