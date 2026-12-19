//! What one tick of the heat lab costs beside one engine step (ER 035, trial of 2026-12-18).
//!
//! One live lattice, a long truss pinned at one end, in three states: every node hot, 100 nodes
//! hot, none hot. Then one burning tank on the same lattice. Native, one thread. Each figure is the median of nine rounds.
//!
//! Usage: cargo run --release -p beam-core --example heat_cost

#[path = "../experiments/heat.rs"]
mod heat;
#[path = "../experiments/tank_fire.rs"]
mod tank_fire;
#[path = "../tests/support/truss.rs"]
mod truss;

use beam_core::sim::step;
use beam_core::STEP_SECONDS;
use heat::*;
use std::time::Instant;

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.total_cmp(b));
    v[v.len() / 2]
}

fn main() {
    for bays in [249, 2499] {
        let spec = truss::TrussSpec { bays, tip_force: 0.0, ..truss::TrussSpec::standard() };
        let mut w = truss::build(&spec);
        let (nodes, beams) = (w.pos.len(), w.beam_a.len());
        let mut round = Vec::new();
        for _ in 0..9 {
            let t = Instant::now();
            for _ in 0..20 {
                step(&mut w);
            }
            round.push(t.elapsed().as_secs_f64() * 1e6 / 20.0);
        }
        let step_us = median(round);
        println!("{nodes} nodes, {beams} beams: engine step {step_us:.0} us");
        for hot in [nodes, 100, 0] {
            let mut rounds = Vec::new();
            let mut left = 0;
            for _ in 0..9 {
                let mut h = Heat::new(&w, &STEEL, 5e-5, 0.1, 1.0, 288.0, Surroundings::EARTH);
                for i in 0..hot {
                    h.temp[i] = 500.0 + (i % 7) as f64 * 20.0;
                }
                h.wake_all();
                let t = Instant::now();
                for _ in 0..200 {
                    h.tick(&mut w, STEP_SECONDS);
                }
                rounds.push(t.elapsed().as_secs_f64() * 1e6 / 200.0);
                left = h.hot_count();
            }
            let us = median(rounds);
            println!("  {hot} hot at the start, {left} at the end: {us:.2} us a tick, {:.2}% of a step at 60 Hz, {:.2}% at 10 Hz", us / step_us * 100.0, us / step_us * 100.0 / 6.0);
        }
        // Twelve tank nodes mid-truss. The leak is too slow to empty the tank while it is timed.
        let first = 4 * (bays / 2);
        let tank = w.add_tank(4.0, 4.0).expect("tank");
        let shares: Vec<(u32, f64)> = (first..first + 12).map(|n| (n, 1.0 / 12.0)).collect();
        assert!(w.add_tank_nodes(tank, &shares));
        let spec = tank_fire::FireSpec { leak_rate: 1e-4, ..tank_fire::FireSpec::KEROSENE };
        let mut h = Heat::new(&w, &STEEL, 5e-5, 0.1, 1.0, 288.0, Surroundings::EARTH);
        let mut fire = tank_fire::TankFire::new(&w, &mut h, tank, STEEL.specific_heat, spec);
        fire.leak = Some(first);
        fire.light();
        let mut rounds = Vec::new();
        for _ in 0..9 {
            let t = Instant::now();
            for _ in 0..200 {
                fire.tick(&mut w, &mut h, &Surroundings::EARTH, 0.1);
            }
            rounds.push(t.elapsed().as_secs_f64() * 1e6 / 200.0);
        }
        assert!(fire.lit && fire.burned > 0.0);
        let us = median(rounds);
        println!("  one tank fire: {us:.2} us a tick on top, {:.3}% of a step at 10 Hz", us / step_us * 100.0 / 6.0);
    }
}
