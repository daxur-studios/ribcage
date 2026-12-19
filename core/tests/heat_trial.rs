//! The heat lab's checks (ER 035, trial of 2026-12-18): heat moves as the textbook says, and a hot
//! live structure sags and parts where its strength table predicts. Draft strength numbers.

#[path = "../experiments/heat.rs"]
mod heat;
#[path = "support/truss.rs"]
mod truss;

use beam_core::event::{EVENT_BREAK, EVENT_YIELD};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step, total_energy};
use beam_core::world::{BeamSpec, World};
use beam_core::STEP_SECONDS;
use heat::*;

const G: Real = 9.81;
const STEEL_YIELD: Real = 350e6 / 20e9;
const ALUMINIUM_YIELD: Real = 200e6 / 7e9;

/// A row of `n` nodes `gap` apart along x, pinned.
fn bar(n: usize, gap: Real) -> World {
    let mut w = World::new();
    for i in 0..n {
        w.add_node(Vec3::new(i as Real * gap, 0.0, 0.0), 0.0, 0.01);
    }
    for i in 1..n {
        w.add_beam(i as u32 - 1, i as u32, BeamSpec { rest: gap, compliance: 1e-6, damping: 0.0, yield_strain: 0.01, break_strain: 0.1 });
    }
    w
}

#[test]
fn insulated_bar_keeps_its_heat() {
    let mut w = bar(40, 0.05);
    let mut h = Heat::new(&w, &ALUMINIUM, 1e-3, 0.0, 0.135, 288.0, Surroundings::INSULATED);
    for i in 0..10 {
        h.temp[i] = 900.0;
    }
    h.wake_all();
    let before = h.total();
    for _ in 0..60 * 600 {
        h.tick(&mut w, STEP_SECONDS);
    }
    assert!((h.total() / before - 1.0).abs() < 1e-9, "heat changed by {:e}", h.total() / before - 1.0);
    assert!(h.temp[12] > 400.0, "heat did not move along the bar: {}", h.temp[12]);
}

/// One end held hot: the temperature share at distance x is erfc(x / 2 sqrt(D t)).
#[test]
fn heated_end_follows_the_textbook_curve() {
    let (gap, section) = (0.02, 1e-3);
    let mut w = bar(100, gap);
    let mass = 2700.0 * section * gap;
    let mut h = Heat::new(&w, &ALUMINIUM, section, 0.0, mass, 288.0, Surroundings::INSULATED);
    h.capacity[0] = 1e15;
    h.temp[0] = 788.0;
    h.wake_all();
    let seconds = 600;
    for _ in 0..60 * seconds {
        h.tick(&mut w, STEP_SECONDS);
    }
    let d = 170.0 / (2700.0 * 900.0);
    let reach = 2.0 * (d * seconds as Real).sqrt();
    // erfc(z) at 0.25, 0.5 and 1 from tables.
    for (z, want) in [(0.25, 0.723674), (0.5, 0.479500), (1.0, 0.157299)] {
        let at = z * reach / gap;
        let (i, f) = (at as usize, at - at.floor());
        let t = h.temp[i] * (1.0 - f) + h.temp[i + 1] * f;
        let got = (t - 288.0) / 500.0;
        println!("z {z}: {got:.4} want {want:.4}");
        assert!((got - want).abs() < 0.02, "z {z}: {got} want {want}");
    }
}

/// A plate lit on one side, radiating from both, settles where emission matches the light.
#[test]
fn sunlit_plate_settles_at_its_balance_temperature() {
    for (light, hz) in [(1361.0, 60), (34_000.0, 60), (136_100.0, 60), (136_100.0, 10)] {
        let mut w = bar(2, 1.0);
        let s = Surroundings { emissivity: 1.0, ..Surroundings::VACUUM };
        let mut h = Heat::new(&w, &ALUMINIUM, 0.0, 2.0, 5.4, 288.0, s);
        h.power = vec![light; 2];
        h.wake_all();
        for _ in 0..hz * 3600 {
            h.tick(&mut w, 1.0 / hz as Real);
        }
        let want = (light / (2.0 * SIGMA)).sqrt().sqrt();
        println!("{light} W/m2 at {hz} Hz: {:.1} K want {want:.1}", h.temp[0]);
        assert!((h.temp[0] / want - 1.0).abs() < 0.01);
    }
}

struct Hang {
    /// Temperatures at first yield and at break.
    yielded: Real,
    parted: Real,
    hash: u64,
}

/// A weight of `share` of the cold yield force on one beam, warmed at `rate` K/s.
fn hang(m: &'static Material, share: Real, rate: Real, every: u32) -> Hang {
    let (ea, mass) = (4e5, 100.0);
    let spec = BeamSpec { rest: 1.0, compliance: 1.0 / ea, damping: 2000.0, yield_strain: mass * G / (ea * share), break_strain: 0.1 };
    let mut w = World::new();
    w.add_node(Vec3::ZERO, 0.0, 0.01);
    w.add_node(Vec3::new(0.0, -1.0 - mass * G / ea, 0.0), 1.0 / mass, 0.01);
    w.add_beam(0, 1, spec);
    let s = Surroundings { emissivity: 0.0, ..Surroundings::EARTH };
    let mut h = Heat::new(&w, m, 0.0, 0.0, mass, 288.0, s);
    h.power = h.capacity.iter().map(|c| c * rate).collect();
    h.wake_all();
    let (mut yielded, mut n) = (0.0, 0);
    loop {
        if n % every == 0 {
            h.tick(&mut w, STEP_SECONDS * every as Real);
        }
        n += 1;
        step(&mut w);
        for e in &w.events {
            if e.kind == EVENT_YIELD {
                yielded = h.temp[1];
            }
            if e.kind == EVENT_BREAK {
                return Hang { yielded, parted: h.temp[1], hash: state_hash(&w) };
            }
        }
        assert!(h.temp[1] < 2000.0, "never parted");
    }
}

#[test]
fn loaded_beam_parts_where_its_table_says() {
    for (name, m) in [("steel", &STEEL), ("aluminium", &ALUMINIUM)] {
        for share in [0.7, 0.5, 0.2] {
            let want = m.temperature_at(share);
            for every in [1, 6] {
                let got = hang(m, share, 5.0, every);
                println!("{name} load {share} every {every}: yields {:.0} K parts {:.0} K, predicted {want:.0} K", got.yielded, got.parted);
                assert!(got.yielded > 0.0 && got.yielded <= got.parted);
                assert!((got.parted / want - 1.0).abs() < 0.05);
                assert_eq!(got.hash, hang(m, share, 5.0, every).hash, "repeat run differs");
            }
        }
    }
}

struct Tower {
    sag: Real,
    broken: usize,
    /// Seconds to the first break, if any.
    first: Option<Real>,
    peak_gain: Real,
    max_temp: Real,
}

/// A live cantilever truss holding a tip load, `seconds` long after a cold settle. Both materials
/// share the truss stiffness, so only their yield strain and heat numbers differ.
fn cantilever(m: &'static Material, yield_strain: Real, load: Real, s: Surroundings, burner: Real, seconds: u32, every: u32) -> Tower {
    let mut spec = truss::TrussSpec::standard();
    spec.damping = 200.0;
    spec.tip_force = load;
    let mut w = truss::build(&spec);
    // The truss builder never yields. Give the members a material limit.
    for k in 0..w.beam_a.len() {
        w.yield_strain[k] = yield_strain;
        w.break_strain[k] = 0.1;
    }
    // Settle with a test-side drag, as the cantilever test does, then let go of it.
    for _ in 0..30 * 60 {
        truss::apply_tip_load(&mut w, &spec);
        for i in 4..w.pos.len() {
            let v = w.vel[i];
            w.add_force(i as u32, v * -20.0);
        }
        step(&mut w);
    }
    assert!(w.beam_flags.iter().all(|f| f & beam_core::world::BEAM_BROKEN == 0), "broke cold");
    let cold = truss::tip_deflection(&w, &spec);
    let mut h = Heat::new(&w, m, 5e-5, 0.1, 1.0, 288.0, s);
    for i in 4..12 {
        h.power[i] = burner;
    }
    h.wake_all();
    // Energy counts the load's own work, so only heat could add to it.
    let energy = |w: &World| total_energy(w) - load * truss::tip_deflection(w, &spec);
    let mut lowest = energy(&w);
    let mut out = Tower { sag: 0.0, broken: 0, first: None, peak_gain: 0.0, max_temp: 0.0 };
    for n in 0..seconds * 60 {
        if n % every == 0 {
            h.tick(&mut w, STEP_SECONDS * every as Real);
        }
        truss::apply_tip_load(&mut w, &spec);
        step(&mut w);
        let breaks = w.events.iter().filter(|e| e.kind == EVENT_BREAK).count();
        if breaks > 0 && out.first.is_none() {
            out.first = Some(n as Real / 60.0);
        }
        out.broken += breaks;
        if out.first.is_none() {
            let e = energy(&w);
            out.peak_gain = out.peak_gain.max(e - lowest);
            lowest = lowest.min(e);
            out.sag = truss::tip_deflection(&w, &spec) - cold;
        }
    }
    out.max_temp = h.temp.iter().copied().fold(0.0, Real::max);
    out
}

#[test]
fn heated_truss_sags_then_breaks_and_the_cold_one_stands() {
    let cold = cantilever(&STEEL, STEEL_YIELD, 200.0, Surroundings::EARTH, 0.0, 60, 1);
    assert!(cold.broken == 0 && cold.sag.abs() < 1e-3, "cold copy moved {}", cold.sag);
    let mut times = Vec::new();
    for every in [1, 6] {
        let hot = cantilever(&STEEL, STEEL_YIELD, 200.0, Surroundings::EARTH, 12_000.0, 60, every);
        println!("burner, every {every}: sag {:.3} m, first break {:?} s, broken {}, energy gain {:.2e} J, {:.0} K", hot.sag, hot.first, hot.broken, hot.peak_gain, hot.max_temp);
        assert!(hot.first.is_some(), "never broke");
        assert!(hot.sag > 0.01, "no sag before the break: {}", hot.sag);
        assert!(hot.peak_gain < 0.5, "energy rose by {}", hot.peak_gain);
        times.push(hot.first.unwrap());
    }
    assert!((times[0] - times[1]).abs() < 0.2, "10 Hz against 60 Hz: {times:?}");
}

#[test]
fn on_a_hot_world_aluminium_fails_and_steel_stands() {
    let al = cantilever(&ALUMINIUM, ALUMINIUM_YIELD, 200.0, Surroundings::HOT_WORLD, 0.0, 270, 6);
    let st = cantilever(&STEEL, STEEL_YIELD, 200.0, Surroundings::HOT_WORLD, 0.0, 270, 6);
    println!("737 K: aluminium sag {:.3} first break {:?} broken {}; steel sag {:.4} broken {} at {:.0} K", al.sag, al.first, al.broken, st.sag, st.broken, st.max_temp);
    assert!(al.first.is_some(), "aluminium held");
    assert_eq!(st.broken, 0, "steel failed");
    assert!(st.max_temp > 730.0);
}

#[test]
fn hot_parts_with_no_load_stay_whole_and_settle_off_the_list() {
    let mut w = bar(10, 0.5);
    let mut h = Heat::new(&w, &STEEL, 1e-4, 0.1, 1.0, 1200.0, Surroundings::EARTH);
    assert_eq!(h.hot_count(), 10);
    for _ in 0..60 * 3600 {
        h.tick(&mut w, STEP_SECONDS);
        step(&mut w);
        assert!(w.events.is_empty());
    }
    assert_eq!(h.hot_count(), 0);
    assert_eq!(w.yield_strain[0], 0.01, "cold strength came back");
}

#[test]
fn melted_beams_break_by_the_ordinary_event() {
    let mut w = bar(3, 0.5);
    let mut h = Heat::new(&w, &STEEL, 0.0, 0.0, 1.0, 288.0, Surroundings::INSULATED);
    h.temp[0] = 1500.0;
    h.wake_all();
    h.tick(&mut w, STEP_SECONDS);
    step(&mut w);
    let broke: Vec<u32> = w.events.iter().filter(|e| e.kind == EVENT_BREAK).map(|e| e.index).collect();
    assert_eq!(broke, [0]);
}
