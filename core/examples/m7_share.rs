//! The ground and water passes' own cost (milestone 7, phase 7.11): replays recordings (`.rcrd`, see
//! `src/recording.ts`) natively and reports nodes, beams, aero elements, hull triangles, substeps,
//! milliseconds per step and the share of it the air, buoyancy and water drag passes take.
//!
//! As in `aero_share.rs`, each pass is timed by itself on the world as the step will see it (after
//! the step's commands, before the step), three times with the fastest kept, and everything it
//! touched is put back, so the step that follows is exactly the recording's step and the hash is
//! unchanged. The order is the step's own: air first (it finds the wetted fractions), then
//! buoyancy, then water drag. The core never reads a clock; only this example does.
//!
//! The ground pass runs inside the island solve and the deform stamp after it, so neither can be
//! timed by itself from outside the core: the cost of soft ground is read as the same scene's step
//! time on rock against mud (see the engineering record).
//!
//! Flags (applied after the setup commands, so the recording's own hash no longer applies and is
//! not compared): `--water0` sets the water density to zero (the buoyancy pass returns at once, the
//! drag pass has nothing wet), `--air0` sets the air's sea-level density to zero (every air force is
//! zero, the pass still runs), `--nosleep` turns sleeping off (every segment stays live). `--steps N` stops after N steps.
//!
//! Usage: cargo run --release -p beam-core --example m7_share -- [--water0] [--air0] [--nosleep] [--steps N] <file.rcrd>...
//! Debug builds are far slower; only a release number means anything.

use beam_core::aero::{apply_aero, apply_water_drag};
use beam_core::command::{apply_commands, Command, COMMAND_BYTES};
use beam_core::hull::apply_buoyancy;
use beam_core::real::Real;
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use std::fs;
use std::time::Instant;

const HEADER_BYTES: usize = 40;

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

/// The command lists of a recording (`steps + 1` of them) and its final hash.
fn read_recording(bytes: &[u8]) -> (Vec<Vec<Command>>, u64) {
    assert_eq!(&bytes[0..4], b"RCRD", "not a recording");
    assert_eq!(u32_at(bytes, 12) as usize, COMMAND_BYTES, "record size differs from this build");
    let steps = u32_at(bytes, 16) as usize;
    let cps = u32_at(bytes, 24) as usize;
    let hash = u64::from_le_bytes(bytes[32..40].try_into().unwrap());
    let mut o = HEADER_BYTES + cps * 8;
    let mut lists = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        lists.push((0..n).map(|i| command_at(&bytes[o + i * COMMAND_BYTES..])).collect());
        o += n * COMMAND_BYTES;
    }
    assert_eq!(o, bytes.len(), "extra bytes at the end");
    (lists, hash)
}

/// What the three passes write, kept so each timing can be undone.
struct Saved {
    force: Vec<beam_core::real::Vec3>,
    env: Vec<beam_core::real::Vec3>,
    af: Vec<beam_core::real::Vec3>,
    aw: Vec<beam_core::real::Vec3>,
    clamped: u32,
    capped: u32,
}

fn save(w: &World) -> Saved {
    Saved {
        force: w.force.clone(),
        env: w.env_force.clone(),
        af: w.aero_force.clone(),
        aw: w.aero_flow.clone(),
        clamped: w.aero_mach_clamped,
        capped: w.water_drag_capped,
    }
}

fn restore(w: &mut World, s: &Saved) {
    w.force.clone_from(&s.force);
    w.env_force.clone_from(&s.env);
    w.aero_force.clone_from(&s.af);
    w.aero_flow.clone_from(&s.aw);
    w.aero_mach_clamped = s.clamped;
    w.water_drag_capped = s.capped;
}

/// Times `pass` three times on `world`, undoing each, and returns the fastest in milliseconds.
fn time_pass(world: &mut World, pass: fn(&mut World)) -> f64 {
    let s = save(world);
    let mut best = f64::INFINITY;
    for _ in 0..3 {
        let t = Instant::now();
        pass(world);
        best = best.min(t.elapsed().as_secs_f64() * 1e3);
        restore(world, &s);
    }
    best
}

fn main() {
    let mut files: Vec<String> = Vec::new();
    let mut limit = usize::MAX;
    let (mut water0, mut air0, mut nosleep) = (false, false, false);
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--steps" => limit = args.next().and_then(|v| v.parse().ok()).expect("--steps needs a number"),
            "--water0" => water0 = true,
            "--air0" => air0 = true,
            "--nosleep" => nosleep = true,
            _ => files.push(a),
        }
    }
    if files.is_empty() {
        eprintln!("usage: m7_share [--water0] [--air0] [--nosleep] [--steps N] <file.rcrd>...");
        std::process::exit(2);
    }
    if cfg!(debug_assertions) {
        println!("[DEBUG BUILD: numbers meaningless]");
    }
    println!(
        "{:<22} {:>5} {:>5} {:>5} {:>5} {:>5} {:>7} {:>8} {:>6} {:>8} {:>8} {:>8} {:>8} {:>7} {:>7}",
        "run", "nodes", "beams", "aero", "tris", "steps", "max sub", "mean sub", "asleep", "step ms", "air ms", "buoy ms", "wdrag ms", "water %", "hash"
    );
    for f in &files {
        let bytes = fs::read(f).expect("cannot read file");
        let (lists, want) = read_recording(&bytes);
        let mut world = World::new();
        let mut results = Vec::new();
        apply_commands(&mut world, &lists[0], &mut results);
        if water0 {
            world.water.density = 0.0;
        }
        if air0 {
            world.air.rho0 = 0.0;
        }
        if nosleep {
            world.set_sleeping(false);
        }
        let (mut step_ms, mut air_ms, mut buoy_ms, mut drag_ms) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
        let (mut sub_sum, mut max_sub, mut n) = (0u64, 0u32, 0usize);
        let mut asleep_sum = 0u64;
        for list in lists[1..].iter().take(limit) {
            apply_commands(&mut world, list, &mut results);
            air_ms += time_pass(&mut world, apply_aero);
            // The water passes read what the air pass found, so run it for real, time them, then undo it.
            let before = save(&world);
            apply_aero(&mut world);
            buoy_ms += time_pass(&mut world, apply_buoyancy);
            drag_ms += time_pass(&mut world, apply_water_drag);
            restore(&mut world, &before);
            let t = Instant::now();
            let s = step_with_rule(&mut world, SubstepRule::DEFAULT);
            step_ms += t.elapsed().as_secs_f64() * 1e3;
            max_sub = max_sub.max(s.max_substeps);
            sub_sum += s.max_substeps as u64;
            asleep_sum += world.sleep.asleep.iter().filter(|&&a| a == 1).count() as u64;
            n += 1;
        }
        let name = f.rsplit(['/', '\\']).next().unwrap_or(f).trim_end_matches(".rcrd");
        let flags = format!("{}{}{}", if water0 { "+w0" } else { "" }, if air0 { "+a0" } else { "" }, if nosleep { "+ns" } else { "" });
        let hash = if n == lists.len() - 1 && !water0 && !air0 && !nosleep {
            if state_hash(&world) == want { "equal" } else { "DIFFERS" }
        } else {
            "-"
        };
        println!(
            "{:<22} {:>5} {:>5} {:>5} {:>5} {:>5} {:>7} {:>8.1} {:>6.1} {:>8.3} {:>8.4} {:>8.4} {:>8.4} {:>6.1}% {:>7}",
            format!("{name}{flags}"),
            world.node_count(),
            world.beam_count(),
            world.aero_element_count(),
            world.hull.a.len(),
            n,
            max_sub,
            sub_sum as f64 / n as f64,
            asleep_sum as f64 / n as f64,
            step_ms / n as f64,
            air_ms / n as f64,
            buoy_ms / n as f64,
            drag_ms / n as f64,
            100.0 * (buoy_ms + drag_ms) / step_ms,
            hash,
        );
    }
}
