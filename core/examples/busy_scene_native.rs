//! The busy scene (plan 038, phase 38.1) natively: replays the recording `scripts/busy-scene-cost.mjs
//! --record` writes, on one thread, and prints what a step costs in each window of the scene, with
//! the part of the step that takes it, and the final hash. With `awake` it lists the pieces still
//! awake at the end instead: how long they have lain still, and how far their nodes wander. With
//! `full` every step searches for every contact again, which must give the same hash. With `slow`
//! it also prints what the four slowest steps of each window solved, and each step that woke 20
//! pieces or more, with the reasons (`WAKE_*` in `core/src/park.rs` and beside it). A number after that sets the threads (1).
//!
//! Usage: cargo run --release -p beam-core --example busy_scene_native -- <busy-scene.rcrd> [awake|full|slow|time] [threads]

use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::event::EVENT_UNPARK;
use beam_core::park::NODE_PARKED;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step_with_rule, Profile, StepStats};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use std::collections::BTreeMap;
use std::time::Instant;

/// As `BUSY_WINDOWS` in `src/busy-scene.ts`.
const WINDOWS: [(&str, usize, usize); 5] = [("calm", 300, 540), ("crash", 540, 780), ("blast", 780, 1020), ("settling", 1020, 1500), ("after", 1500, 1800)];

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

/// The recording's command lists (layout in `src/recording.ts`).
fn lists(b: &[u8]) -> Vec<Vec<Command>> {
    assert_eq!(&b[..4], b"RCRD");
    let (steps, checkpoints) = (u32_at(b, 16) as usize, u32_at(b, 24) as usize);
    let mut o = 40 + 8 * checkpoints;
    (0..=steps)
        .map(|_| {
            let n = u32_at(b, o) as usize;
            o += 4;
            (0..n)
                .map(|_| {
                    let r = &b[o..o + COMMAND_BYTES];
                    o += COMMAND_BYTES;
                    let f = std::array::from_fn(|i| Real::from_le_bytes(r[16 + 8 * i..24 + 8 * i].try_into().unwrap()));
                    Command { kind: u32_at(r, 0), a: u32_at(r, 4), b: u32_at(r, 8), reserved: 0, f }
                })
                .collect()
        })
        .collect()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut lists = lists(&std::fs::read(args.first().expect("usage: busy_scene_native <busy-scene.rcrd> [awake]")).unwrap());
    // `SETTLE` and `NUDGE` (steps, m) set the loose pieces' settings the recording did not have.
    let env = |n: &str| std::env::var(n).ok().map(|v| v.parse::<Real>().expect("a number"));
    if let (Some(settle), Some(nudge)) = (env("SETTLE"), env("NUDGE")) {
        for c in lists.iter_mut().flatten().filter(|c| c.kind == beam_core::command::CMD_SET_SLEEPING && c.a >= 2) {
            c.f[0] = settle;
            c.f[1] = nudge;
        }
    }
    let full = args.get(1).is_some_and(|a| a == "full");
    let mut world = World::new();
    world.threads = args.get(2).map_or(1, |t| t.parse().expect("threads"));
    let mut res = Vec::new();
    apply_commands(&mut world, &lists[0], &mut res);
    let mut rows: Vec<(f64, Profile)> = Vec::new();
    let mut solved: Vec<(usize, StepStats, usize)> = Vec::new();
    let mut before: Vec<Vec3> = Vec::new();
    let steps = lists.len() - 1;
    for (s, list) in lists[1..].iter().enumerate() {
        if s % 300 == 0 {
            println!("{{\"type\":\"progress\",\"done\":{s},\"total\":{steps},\"unit\":\"steps\",\"message\":\"steps: scene\"}}");
        }
        if s + 60 == steps {
            before = world.pos.clone();
        }
        let t = Instant::now();
        res.clear();
        if full {
            world.forget_search();
        }
        apply_commands(&mut world, list, &mut res);
        let stats = step_with_rule(&mut world, SubstepRule::DEFAULT);
        rows.push((t.elapsed().as_secs_f64() * 1e3, stats.profile));
        let mut why: BTreeMap<u32, usize> = BTreeMap::new();
        for e in world.events.iter().filter(|e| e.kind == EVENT_UNPARK) {
            *why.entry(e.value as u32).or_default() += 1;
        }
        if args.get(1).is_some_and(|a| a == "slow") && why.values().sum::<usize>() >= 20 {
            println!("step {}: woke pieces by reason {why:?}", s + 1);
        }
        solved.push((s, stats, (0..world.pos.len()).filter(|&i| world.node_flags[i] & NODE_PARKED == 0).count()));
    }
    if args.get(1).is_some_and(|a| a == "awake") {
        let mut awake: BTreeMap<u32, (usize, u32, Real, Vec3)> = BTreeMap::new();
        for i in 0..world.node_count() {
            let u = i as usize;
            if world.node_alive(i) && world.node_flags[u] & NODE_PARKED == 0 {
                let e = awake.entry(world.node_vessel(i)).or_insert((0, u32::MAX, 0.0, world.pos[u]));
                e.0 += 1;
                e.1 = e.1.min(world.park.still[u]);
                e.2 = e.2.max((world.pos[u] - before[u]).length());
            }
        }
        for (v, (n, still, moved, p)) in awake {
            println!("vessel {v}: {n} nodes awake at ({:.1}, {:.2}, {:.1}), least still {still} steps, most moved {:.2} mm in the last second", p.x, p.y, p.z, moved * 1e3);
        }
    } else {
        for (name, from, to) in WINDOWS {
            let mut ms: Vec<f64> = rows[from..to].iter().map(|r| r.0).collect();
            ms.sort_by(f64::total_cmp);
            let n = ms.len();
            let part = |f: fn(&Profile) -> u64| rows[from..to].iter().map(|r| f(&r.1)).sum::<u64>() as f64 / 1e6 / n as f64;
            println!(
                "{name}: mean {:.2} p95 {:.2} worst {:.2} ms; forces {:.2} search {:.2} touch {:.2} build {:.2} tasks {:.2} merge {:.2} after {:.2}",
                ms.iter().sum::<f64>() / n as f64, ms[n * 95 / 100], ms[n - 1],
                part(|p| p.forces), part(|p| p.search), part(|p| p.touch), part(|p| p.build), part(|p| p.tasks), part(|p| p.merge), part(|p| p.after)
            );
        }
    }
    if args.get(1).is_some_and(|a| a == "slow") {
        solved.sort_by(|a, b| rows[b.0].0.total_cmp(&rows[a.0].0));
        let slowest = WINDOWS.iter().flat_map(|&(_, from, to)| solved.iter().filter(move |x| (from..to).contains(&x.0)).take(4));
        for (s, st, awake) in slowest {
            println!(
                "step {}: {:.1} ms, tasks {:.1}; {awake} nodes awake, {} islands, most substeps {}, {} beam solves, {} ground and {} beam contacts, {} craft contacts of {} pairs",
                s + 1, rows[*s].0, st.profile.tasks as f64 / 1e6, st.islands, st.max_substeps, st.beam_solves, st.contacts, st.beam_contacts, st.craft_contacts, st.craft_pairs
            );
        }
    }
    println!("hash {:016x}", state_hash(&world));
}
