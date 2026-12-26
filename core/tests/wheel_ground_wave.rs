//! Moving-ground (ground wave) contact proof for wheeled vehicles (`core/src/wheel.rs`).
//!
//! Verifies that wheeled rovers react to analytic ground waves (impact shocks and earthquakes)
//! through the wheel contact boundary without double-counting damping, without disturbing
//! zero-wave hashes, while preserving 1/2/8-thread determinism, wire round-trip, and parked-craft
//! wake bounds.
#![allow(dead_code)]

#[path = "support/parts.rs"]
mod parts;

#[path = "support/cart.rs"]
mod cart;

use beam_core::command::{
    CMD_ADD_GROUND_WAVE, CMD_SET_DEFORM_GRID, CMD_SET_SLEEPING, CMD_SET_SURFACE,
    CMD_SET_TERRAIN, CMD_SURFACE_CELLS,
};
use beam_core::ground_wave::{WAVE_IMPACT, WAVE_QUAKE};
use beam_core::island::build_islands;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::solver::SubstepRule;
use beam_core::task::{prepare_island, Shared, Substeps};
use beam_core::terrain::ground_of;
use beam_core::wire::{pack_island, unpack_island, In, Out};
use beam_core::world::World;
use cart::*;
use parts::cmd;

const MUD: [Real; 5] = [1.0e6, 1.0e3, 0.30, 40e3, 1.0];

fn mud_world() -> World {
    let mut w = World::new();
    apply_to(
        &mut w,
        &[
            cmd(CMD_SET_TERRAIN, 2, 2, &[-100.0, -100.0, 200.0, MU]),
            cmd(CMD_SET_SURFACE, 1, 0, &[MUD[0], MUD[1], MUD[2], MUD[3], MUD[4]]),
            cmd(CMD_SURFACE_CELLS, 0, 1, &[1.0]),
            cmd(CMD_SET_DEFORM_GRID, 0, 0, &[-16.0, -16.0]),
        ],
    );
    w
}

fn add_wave(w: &mut World, kind: u32, origin: Vec3, peak_speed: Real, radius: Real, duration: Real, seed: u32) {
    apply_to(
        w,
        &[cmd(
            CMD_ADD_GROUND_WAVE,
            kind,
            seed,
            &[origin.x, origin.y, origin.z, peak_speed, radius, duration],
        )],
    );
}

fn run(w: &mut World, steps: usize) {
    for _ in 0..steps {
        step(w);
    }
}

#[test]
fn stationary_cart_heaves_and_settles_under_impact_wave_and_wire_roundtrips() {
    let run_with_threads = |threads: u32| -> (u64, Real, Real, Real) {
        let mut w = rock_world();
        w.threads = threads;
        let c = cart_on(&mut w, Vec3::new(12.0, 0.001, 0.0), flat(), OPTS);
        run(&mut w, 60);
        let x0 = c.centre(&w).x;
        let y0 = c.hub(&w, 0).y;

        add_wave(&mut w, WAVE_IMPACT, Vec3::new(0.0, 0.0, 0.0), 4.0, 80.0, 0.16, 1);

        // Verify wire round-trip while wave is active on a wheel contact.
        let mut wire_checked = false;
        let mut max_vy: Real = 0.0;
        let mut max_dx: Real = 0.0;
        for _ in 0..180 {
            if !wire_checked && !w.ground_waves.is_empty() {
                let mut islands = build_islands(&w);
                let shared = Shared {
                    ground: ground_of(&w.terrain, &w.planet, &w.planet_ground),
                    max_speed: w.max_speed,
                    estimate: false,
                    substeps: Substeps::Rule(SubstepRule::DEFAULT),
                    ground_waves: &w.ground_waves,
                    step: w.step_count,
                };
                for isl in &mut islands {
                    prepare_island(isl, &shared);
                    if !isl.wheel_vel.is_empty() {
                        let mut out = Out { bytes: Vec::new() };
                        pack_island(isl, &mut out);
                        let mut inp = In::new(&out.bytes);
                        let decoded = unpack_island(&mut inp).expect("unpack_island with wheel_vel");
                        assert_eq!(decoded.wheel_vel, isl.wheel_vel);
                        wire_checked = true;
                    }
                }
            }
            step(&mut w);
            let v = c.velocity(&w);
            if v.y > max_vy {
                max_vy = v.y;
            }
            let dx = (c.centre(&w).x - x0).abs();
            if dx > max_dx {
                max_dx = dx;
            }
        }
        assert!(wire_checked, "expected at least one wheel contact with wheel_vel");
        let y_end = c.hub(&w, 0).y;
        assert!(
            (y_end - y0).abs() < 0.05,
            "cart did not settle back near ground: start {y0:.4}, end {y_end:.4}"
        );
        (state_hash(&w), max_vy, max_dx, y_end)
    };

    let (h1, max_vy, max_dx, _) = run_with_threads(1);
    let (h2, _, _, _) = run_with_threads(2);
    let (h8, _, _, _) = run_with_threads(8);
    assert_eq!(h1, h2, "1 vs 2 thread hash mismatch");
    assert_eq!(h1, h8, "1 vs 8 thread hash mismatch");
    assert!(max_vy > 0.25, "impact wave did not lift wheeled cart: max_vy={max_vy:.4}");
    assert!(max_dx > 0.01, "impact wave did not shift wheeled cart radially: max_dx={max_dx:.4}");
}

#[test]
fn rolling_cart_handles_earthquake_without_instability() {
    let run_case = |with_quake: bool, threads: u32| -> (u64, Real, Real, Real) {
        let mut w = rock_world();
        w.threads = threads;
        let c = cart_on(&mut w, Vec3::new(-10.0, 0.001, 0.0), flat(), OPTS);
        c.drive(&mut w, 6.0, 120.0);
        run(&mut w, 120);
        if with_quake {
            add_wave(&mut w, WAVE_QUAKE, Vec3::new(0.0, 0.0, 0.0), 1.8, 120.0, 1.8, 42);
        }
        let mut max_vz: Real = 0.0;
        let mut min_hub_y: Real = Real::INFINITY;
        for _ in 0..180 {
            step(&mut w);
            let vz = c.velocity(&w).z.abs();
            if vz > max_vz {
                max_vz = vz;
            }
            let hy = c.hub(&w, 0).y;
            if hy < min_hub_y {
                min_hub_y = hy;
            }
            assert!(c.centre(&w).x.is_finite() && c.centre(&w).y.is_finite());
        }
        (state_hash(&w), c.velocity(&w).x, max_vz, min_hub_y)
    };

    let (_, vx_base, vz_base, _) = run_case(false, 1);
    let (h1, vx_q, vz_q, min_hub_y) = run_case(true, 1);
    let (h2, _, _, _) = run_case(true, 2);
    let (h8, _, _, _) = run_case(true, 8);
    assert_eq!(h1, h2, "rolling quake 1 vs 2 thread hash mismatch");
    assert_eq!(h1, h8, "rolling quake 1 vs 8 thread hash mismatch");
    assert!(
        vz_q > vz_base + 0.05,
        "rolling cart should feel lateral quake shaking: base={vz_base:.4}, quake={vz_q:.4}"
    );
    assert!(vx_q > 3.0, "rolling cart stalled unexpectedly during moderate quake: vx={vx_q:.3} (base={vx_base:.3})");
    assert!(min_hub_y > 0.25, "wheel hub collapsed through ground: min_hub_y={min_hub_y:.4}");
}

#[test]
fn soft_ground_cart_under_impact_wave_stays_bounded() {
    let mut w = mud_world();
    let c = cart_on(&mut w, Vec3::new(8.0, 0.001, 0.0), flat(), OPTS);
    run(&mut w, 60);
    let y0 = c.hub(&w, 0).y;

    add_wave(&mut w, WAVE_IMPACT, Vec3::new(0.0, 0.0, 0.0), 3.0, 60.0, 0.16, 7);
    let mut max_vy: Real = 0.0;
    for _ in 0..150 {
        step(&mut w);
        let v = c.velocity(&w);
        assert!(v.length().is_finite() && v.length() < 30.0, "soft-ground wheel blew up: v={v:?}");
        if v.y > max_vy {
            max_vy = v.y;
        }
    }
    let y_end = c.hub(&w, 0).y;
    assert!(max_vy > 0.1, "soft-ground wheel did not respond to impact wave: max_vy={max_vy:.4}");
    assert!(y_end > 0.15 && y_end < y0 + 0.2, "soft-ground wheel ended at unexpected height {y_end:.4} (start {y0:.4})");
}

#[test]
fn parked_rover_wakes_inside_radius_while_distant_rover_stays_parked() {
    let mut w = rock_world();
    apply_to(&mut w, &[cmd(CMD_SET_SLEEPING, 2, 0, &[])]);
    let near = cart_on(&mut w, Vec3::new(10.0, 0.001, 0.0), flat(), OPTS);
    let far = cart_on(&mut w, Vec3::new(140.0, 0.001, 0.0), flat(), OPTS);
    // Let both carts settle and park.
    run(&mut w, 300);
    assert!(w.node_parked(near.chassis[0]), "near rover should be parked before wave");
    assert!(w.node_parked(far.chassis[0]), "far rover should be parked before wave");
    let near_p0 = near.centre(&w);
    let far_p0 = far.centre(&w);

    add_wave(&mut w, WAVE_IMPACT, Vec3::new(0.0, 0.0, 0.0), 4.0, 60.0, 0.16, 3);
    let mut near_woke = false;
    let mut near_max_speed: Real = 0.0;
    for _ in 0..120 {
        step(&mut w);
        if !w.node_parked(near.chassis[0]) {
            near_woke = true;
        }
        assert!(w.node_parked(far.chassis[0]), "far rover outside cutoff must stay parked");
        let sp = near.velocity(&w).length();
        if sp > near_max_speed {
            near_max_speed = sp;
        }
    }
    let far_shift = (far.centre(&w) - far_p0).length();
    assert!(near_woke, "near parked rover did not wake on ground wave");
    assert!(
        near_max_speed > 0.2,
        "near parked rover should wake and jolt: near_max_speed={near_max_speed:.4}, shift={:.4}",
        (near.centre(&w) - near_p0).length()
    );
    assert!(
        far_shift < 1e-6,
        "far parked rover beyond cut-off radius should stay asleep: far_shift={far_shift:.6}"
    );
}
