//! Frames of the hot-world trial for the heat explainer: the loaded cantilever truss of
//! `tests/heat_trial.rs` (`on_a_hot_world_aluminium_fails_and_steel_stands`), in aluminium and in
//! steel, run in the live solver with the same setup and stepping, and written as one JSON file.
//!
//! Per frame: node positions (x, y in millimetres), node temperatures (whole kelvin), beam states
//! (0 whole, 1 yielded, 2 broken) and the strength share at the hottest node. About 10 frames a
//! second, 30 from six seconds before the first aluminium break to five seconds after the last one (there is
//! no ground, so the wreck falls away and never settles).
//!
//! Usage: cargo run --release -p beam-core --example heat_frames
//! Writes dist/web/explainers/heat-frames.json (ignored by git), so run it after the web build.

#[path = "../experiments/heat.rs"]
mod heat;
#[path = "../tests/support/truss.rs"]
mod truss;

use beam_core::event::EVENT_BREAK;
use beam_core::real::Real;
use beam_core::sim::step;
use beam_core::world::{World, BEAM_BROKEN, BEAM_YIELDED};
use beam_core::STEP_SECONDS;
use heat::*;
use std::fmt::Write as _;

const STEEL_YIELD: Real = 350e6 / 20e9;
const ALUMINIUM_YIELD: Real = 200e6 / 7e9;
const LOAD: Real = 200.0;
const SECONDS: u32 = 270;
const EVERY: u32 = 6;

struct Frame {
    n: u32,
    x: Vec<i32>,
    y: Vec<i32>,
    temp: Vec<i32>,
    flag: String,
    share: Real,
    sag: Real,
    broken: usize,
}

struct Run {
    first: Option<Real>,
    broken_events: usize,
    broken_flags: usize,
    sag_at_break: Real,
    end_drop: Real,
    max_temp: Real,
    share_end: Real,
    max_z_drift: Real,
    /// Seconds to the last break.
    last_break: Real,
    frames: Vec<Frame>,
    nodes: usize,
    beams: Vec<(u32, u32)>,
    pinned: Vec<u32>,
    tips: Vec<usize>,
    rest: Vec<[Real; 3]>,
}

/// The cantilever of the trial, stepped as in `heat_trial.rs`, recording the steps `want` picks.
fn cantilever(m: &'static Material, yield_strain: Real, want: &dyn Fn(u32) -> bool) -> Run {
    let mut spec = truss::TrussSpec::standard();
    spec.damping = 200.0;
    spec.tip_force = LOAD;
    let mut w = truss::build(&spec);
    for k in 0..w.beam_a.len() {
        w.yield_strain[k] = yield_strain;
        w.break_strain[k] = 0.1;
    }
    for _ in 0..30 * 60 {
        truss::apply_tip_load(&mut w, &spec);
        for i in 4..w.pos.len() {
            let v = w.vel[i];
            w.add_force(i as u32, v * -20.0);
        }
        step(&mut w);
    }
    assert!(w.beam_flags.iter().all(|f| f & BEAM_BROKEN == 0), "broke cold");
    let cold = truss::tip_deflection(&w, &spec);
    let mut h = Heat::new(&w, m, 5e-5, 0.1, 1.0, 288.0, Surroundings::HOT_WORLD);
    for i in 4..12 {
        h.power[i] = 0.0;
    }
    h.wake_all();
    let rest: Vec<[Real; 3]> = w.pos.iter().map(|p| [p.x, p.y, p.z]).collect();
    let mut out = Run {
        first: None,
        broken_events: 0,
        broken_flags: 0,
        sag_at_break: 0.0,
        end_drop: 0.0,
        max_temp: 0.0,
        share_end: 1.0,
        max_z_drift: 0.0,
        last_break: 0.0,
        frames: Vec::new(),
        nodes: w.pos.len(),
        beams: (0..w.beam_a.len()).map(|k| (w.beam_a[k], w.beam_b[k])).collect(),
        pinned: (0..w.pos.len() as u32).filter(|&i| w.inv_mass[i as usize] == 0.0).collect(),
        tips: spec.tip_nodes().to_vec(),
        rest: rest.clone(),
    };
    let snap = |out: &mut Run, n: u32, w: &World, h: &Heat| {
        let hottest = h.temp.iter().copied().fold(0.0, Real::max);
        let flag: String = w.beam_flags.iter().map(|f| if f & BEAM_BROKEN != 0 { '2' } else if f & BEAM_YIELDED != 0 { '1' } else { '0' }).collect();
        let broken = flag.bytes().filter(|&c| c == b'2').count();
        out.frames.push(Frame {
            n,
            x: w.pos.iter().map(|p| (p.x * 1000.0).round() as i32).collect(),
            y: w.pos.iter().map(|p| (p.y * 1000.0).round() as i32).collect(),
            temp: h.temp.iter().map(|t| t.round() as i32).collect(),
            flag,
            share: m.share(hottest),
            sag: truss::tip_deflection(w, &spec) - cold,
            broken,
        });
    };
    for n in 0..SECONDS * 60 {
        if want(n) {
            snap(&mut out, n, &w, &h);
        }
        if n % EVERY == 0 {
            h.tick(&mut w, STEP_SECONDS * EVERY as Real);
        }
        truss::apply_tip_load(&mut w, &spec);
        step(&mut w);
        let breaks = w.events.iter().filter(|e| e.kind == EVENT_BREAK).count();
        if breaks > 0 && out.first.is_none() {
            out.first = Some(n as Real / 60.0);
        }
        // As in the test: the sag is the last one measured before any break.
        if out.first.is_none() {
            out.sag_at_break = truss::tip_deflection(&w, &spec) - cold;
        }
        out.broken_events += breaks;
        if breaks > 0 {
            out.last_break = n as Real / 60.0;
        }
        for (i, p) in w.pos.iter().enumerate() {
            out.max_z_drift = out.max_z_drift.max((p.z - rest[i][2]).abs());
        }
    }
    let last = SECONDS * 60;
    snap(&mut out, last, &w, &h);
    out.broken_flags = w.beam_flags.iter().filter(|f| *f & BEAM_BROKEN != 0).count();
    out.end_drop = truss::tip_deflection(&w, &spec) - cold;
    out.max_temp = h.temp.iter().copied().fold(0.0, Real::max);
    out.share_end = m.share(out.max_temp);
    out
}

fn ints(v: &[i32]) -> String {
    let mut s = String::from("[");
    for (i, x) in v.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        write!(s, "{x}").unwrap();
    }
    s.push(']');
    s
}

fn metal_json(name: &str, r: &Run) -> String {
    let mut s = String::new();
    write!(s, "\"{name}\":{{\"first\":{},\"brokenFlags\":{},\"brokenEvents\":{},\"sagAtBreak\":{:.3},\"endDrop\":{:.3},\"maxTemp\":{:.1},\"shareEnd\":{:.4},\"frames\":[", r.first.map_or("null".into(), |f| format!("{f:.3}")), r.broken_flags, r.broken_events, r.sag_at_break, r.end_drop, r.max_temp, r.share_end).unwrap();
    for (i, f) in r.frames.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        write!(s, "{{\"n\":{},\"x\":{},\"y\":{},\"t\":{},\"f\":\"{}\",\"s\":{:.3},\"g\":{:.3},\"b\":{}}}", f.n, ints(&f.x), ints(&f.y), ints(&f.temp), f.flag, f.share, f.sag, f.broken).unwrap();
    }
    s.push_str("]}");
    s
}

fn main() {
    // First pass: 10 fps, to find the first aluminium break and when the wreck stops moving.
    let probe = cantilever(&ALUMINIUM, ALUMINIUM_YIELD, &|n| n % EVERY == 0);
    let first = probe.first.expect("aluminium held");
    let from = ((first - 6.0).max(0.0) * 60.0) as u32;
    // The wreck never settles: with no ground it falls away. Dense frames run until the last break and a few seconds on,
    // by which time every piece is well out of view.
    let to = (((probe.last_break + 5.0) * 60.0) as u32).min(SECONDS * 60);
    println!("first break {first:.2} s, last break {:.2} s, dense frames {:.1} to {:.1} s", probe.last_break, from as f64 / 60.0, to as f64 / 60.0);
    // Both metals share one frame schedule.
    let want = move |n: u32| n % EVERY == 0 || (n >= from && n <= to && n % 2 == 0);
    let al = cantilever(&ALUMINIUM, ALUMINIUM_YIELD, &want);
    let st = cantilever(&STEEL, STEEL_YIELD, &want);
    assert_eq!(al.frames.len(), st.frames.len());
    for (name, r) in [("aluminium", &al), ("steel", &st)] {
        println!(
            "{name}: first break {:?} s, broken {} (events {}), sag before first break {:.3} m, tip drop at {SECONDS} s (a free-falling wreck) {:.3} m, hottest {:.1} K, strength left at hottest {:.1}%, max z drift {:.4} m, {} frames",
            r.first, r.broken_flags, r.broken_events, r.sag_at_break, r.end_drop, r.max_temp, r.share_end * 100.0, r.max_z_drift, r.frames.len()
        );
    }
    let mut s = String::new();
    write!(s, "{{\"stepSeconds\":{:.6},\"seconds\":{SECONDS},\"load\":{LOAD},\"air\":737,\"nodes\":{},\"beams\":{},\"pinned\":{},\"tips\":{:?},\"restX\":{},\"restY\":{},\"restZ\":{},\"t\":{},", STEP_SECONDS, al.nodes,
        format!("[{}]", al.beams.iter().map(|(a, b)| format!("{a},{b}")).collect::<Vec<_>>().join(",")),
        format!("{:?}", al.pinned), al.tips,
        ints(&al.rest.iter().map(|p| (p[0] * 1000.0).round() as i32).collect::<Vec<_>>()),
        ints(&al.rest.iter().map(|p| (p[1] * 1000.0).round() as i32).collect::<Vec<_>>()),
        ints(&al.rest.iter().map(|p| (p[2] * 1000.0).round() as i32).collect::<Vec<_>>()),
        format!("[{}]", al.frames.iter().map(|f| f.n.to_string()).collect::<Vec<_>>().join(","))).unwrap();
    s.push_str(&metal_json("aluminium", &al));
    s.push(',');
    s.push_str(&metal_json("steel", &st));
    s.push('}');
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("dist").join("web").join("explainers");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("heat-frames.json"), &s).unwrap();
    println!("wrote heat-frames.json, {:.1} MB", s.len() as f64 / 1e6);
}
