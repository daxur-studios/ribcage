//! Frames of the small tank fire for its explainer (plan 035, 35.2b): three copies of the craft of
//! `experiments/burning_craft.rs`, dropped alike, run in the live solver and written as one JSON file.
//! The first holds 3 kg of fuel, the second 12 kg, and the third 12 kg in a tank that bursts at 600 K.
//!
//! Per frame: node positions (millimetres), node temperatures (whole kelvin), beam states (0 whole,
//! 1 yielded, 2 broken), whether the fire is lit and the fuel left. 10 frames a second, and 30
//! around each break, the landing and the burst. The flame itself is not simulated: the page draws one.
//!
//! Usage: cargo run --release -p beam-core --example fire_frames
//! Writes dist/web/explainers/fire-frames.json (ignored by git), so run it after the web build.

#[path = "../experiments/burning_craft.rs"]
mod burning_craft;
#[path = "../experiments/heat.rs"]
mod heat;
#[path = "../experiments/tank_fire.rs"]
mod tank_fire;
#[path = "../tests/support/truss.rs"]
mod truss;

use beam_core::event::{EVENT_BREAK, EVENT_TANK_RUPTURED};
use beam_core::real::Real;
use beam_core::world::{World, BEAM_ALIVE, BEAM_BROKEN, BEAM_YIELDED};
use beam_core::STEP_SECONDS;
use burning_craft::*;
use std::fmt::Write as _;
use tank_fire::{pieces, FireSpec};

const SECONDS: u32 = 180;

fn list(v: impl Iterator<Item = i64>) -> String {
    format!("[{}]", v.map(|x| x.to_string()).collect::<Vec<_>>().join(","))
}

fn record(name: &str, spec: CraftSpec) -> String {
    let mut c = Craft::new(spec);
    let beams: Vec<i64> = (0..c.w.beam_a.len()).flat_map(|k| [c.w.beam_a[k] as i64, c.w.beam_b[k] as i64]).collect();
    let tank = list(c.w.fuel.nodes[0].iter().map(|&n| n as i64));
    let nodes = c.w.pos.len();
    let snap = |n: u32, w: &World, c: &Craft, broken: usize| {
        let mm = |f: &dyn Fn(usize) -> Real| list((0..nodes).map(|i| (f(i) * 1000.0).round() as i64));
        let flag: String = w.beam_flags.iter().map(|f| if f & (BEAM_ALIVE | BEAM_BROKEN) != BEAM_ALIVE { '2' } else if f & BEAM_YIELDED != 0 { '1' } else { '0' }).collect();
        format!(
            "{{\"n\":{n},\"x\":{},\"y\":{},\"z\":{},\"t\":{},\"f\":\"{flag}\",\"l\":{},\"u\":{:.3},\"b\":{broken}}}",
            mm(&|i| w.pos[i].x), mm(&|i| w.pos[i].y), mm(&|i| w.pos[i].z), list(c.h.temp.iter().map(|t| t.round() as i64)), c.fire.lit as u8, w.fuel.fuel[0]
        )
    };
    let mut frames = vec![(0, snap(0, &c.w, &c, 0))];
    // Steps worth watching closely.
    let mut busy = vec![0u32];
    let (mut lit, mut out, mut broke, mut split, mut burst) = (None, None, None, None, None);
    let (mut broken, mut hottest, mut breaks) = (0, 0.0 as Real, Vec::new());
    for n in 1..=SECONDS * 60 {
        c.step();
        let now = n as Real * STEP_SECONDS;
        if c.fire.lit && lit.is_none() { lit = Some(now); }
        if !c.fire.lit && lit.is_some() && out.is_none() { out = Some(now); }
        let count = c.w.events.iter().filter(|e| e.kind == EVENT_BREAK).count();
        if count > 0 {
            broken += count;
            busy.push(n);
            breaks.push((now * 10.0).round() / 10.0);
            broke = broke.or(Some(now));
            let p = pieces(&c.w);
            if split.is_none() && p[0] != p[48] { split = Some(now); }
        }
        if c.w.events.iter().any(|e| e.kind == EVENT_TANK_RUPTURED) { burst = Some(now); busy.push(n); }
        hottest = c.h.temp.iter().copied().fold(hottest, Real::max);
        if n % 2 == 0 { frames.push((n, snap(n, &c.w, &c, broken))); }
    }
    let total = frames.len();
    frames.retain(|(n, _)| n % 6 == 0 || busy.iter().any(|b| n + 60 >= *b && *n <= b + 240));
    breaks.dedup();
    println!("{name}: lit {lit:?}, out {out:?}, first break {broke:?}, ends parted {split:?}, burst {burst:?}, broken {broken}, hottest {hottest:.0} K, fuel left {:.2}, {} of {total} frames, breaks at {breaks:?}", c.w.fuel.fuel[0], frames.len());
    let at = |o: Option<Real>| o.map_or("null".into(), |v| format!("{v:.3}"));
    let mut s = String::new();
    write!(s, "{{\"name\":\"{name}\",\"fuel\":{},\"leak\":{},\"lit\":{},\"out\":{},\"broke\":{},\"split\":{},\"burst\":{},\"tank\":{tank},\"beams\":{},\"frames\":[{}]}}",
        spec.fuel, c.fire.leak.map_or(-1, |l| l as i64), at(lit), at(out), at(broke), at(split), at(burst), list(beams.into_iter()),
        frames.into_iter().map(|f| f.1).collect::<Vec<_>>().join(",")).unwrap();
    s
}

fn main() {
    let s = CraftSpec::STANDARD;
    let weak = FireSpec { cook_off: 600.0, ..s.fire };
    let mut craft = vec![record("small", CraftSpec { fuel: 3.0, ..s }), record("large", s), record("burst", CraftSpec { fire: weak, ..s })];
    if std::env::args().any(|a| a == "--scan") {
        for (fuel, ends) in [(6.0, 160.0), (8.0, 160.0), (12.0, 20.0)] {
            print!("{fuel} kg, ends {ends}: ");
            record("burst", CraftSpec { fuel, ends, fire: weak, ..s });
        }
        return;
    }
    let json = format!("{{\"stepSeconds\":{STEP_SECONDS:.8},\"seconds\":{SECONDS},\"craft\":[{}]}}", craft.drain(..).collect::<Vec<_>>().join(","));
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("dist").join("web").join("explainers");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("fire-frames.json"), &json).unwrap();
    println!("wrote fire-frames.json, {:.1} MB", json.len() as f64 / 1e6);
}
