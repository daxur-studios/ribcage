//! Stage 1 proof tests for the shared Ground Wave contract (`core/src/ground_wave.rs`):
//! 1. One earthquake and one meteor ground wave tested against the same parked craft (near vs far).
//! 2. Distant parked craft stay asleep (zero wake storm).
//! 3. Airborne craft above the ground get zero motion (proving contact-boundary-only delivery,
//!    no double-injection).
//! 4. Identical state hash on 1, 2, and 8 threads.

use beam_core::command::{
    apply_commands, Command, CMD_ADD_BEAM, CMD_ADD_GROUND_WAVE, CMD_ADD_NODE, CMD_ADD_SEGMENT,
    CMD_MAKE_RIGID, CMD_SET_NODE_SEGMENT, CMD_SET_SLEEPING, CMD_SET_TERRAIN,
};
use beam_core::ground_wave::{WAVE_IMPACT, WAVE_QUAKE};
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

fn cmd(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply_all(w: &mut World, cmds: &[Command]) -> u32 {
    let mut out = Vec::new();
    apply_commands(w, cmds, &mut out)
}

/// Builds a simple 4-foot rigid sled/crate resting on flat terrain at `(cx, cz)`, optionally
/// lifted by `lift` metres above the ground. Returns the 4 bottom node indices.
fn add_crate(w: &mut World, cx: Real, cz: Real, lift: Real) -> [u32; 4] {
    let mut cmds = Vec::new();
    let r = 0.2;
    let y0 = r + lift;
    let y1 = y0 + 1.2;
    let half = 1.0;
    let inv_m = 1.0 / 25.0; // 200 kg total across 8 corners
    let corners = [
        (cx - half, y0, cz - half),
        (cx + half, y0, cz - half),
        (cx + half, y0, cz + half),
        (cx - half, y0, cz + half),
        (cx - half, y1, cz - half),
        (cx + half, y1, cz - half),
        (cx + half, y1, cz + half),
        (cx - half, y1, cz + half),
    ];
    let base = w.node_count();
    for &(x, y, z) in &corners {
        cmds.push(cmd(CMD_ADD_NODE, 0, 0, [x, y, z, inv_m, r, 0.0]));
    }
    let edges = [
        (0, 1), (1, 2), (2, 3), (3, 0),
        (4, 5), (5, 6), (6, 7), (7, 4),
        (0, 4), (1, 5), (2, 6), (3, 7),
        (0, 5), (1, 6), (2, 7), (3, 4),
        (0, 2), (4, 6),
    ];
    for &(a, b) in &edges {
        let pa = corners[a];
        let pb = corners[b];
        let dx = pb.0 - pa.0;
        let dy = pb.1 - pa.1;
        let dz = pb.2 - pa.2;
        let len = (dx * dx + dy * dy + dz * dz).sqrt();
        cmds.push(cmd(
            CMD_ADD_BEAM,
            base + a as u32,
            base + b as u32,
            [len, 1e-7, 50.0, 0.05, 0.2, 0.0],
        ));
    }
    let seg = w.seg_parent.len() as u32;
    cmds.push(cmd(CMD_ADD_SEGMENT, u32::MAX, 0, [0.0; 6]));
    for k in 0..8u32 {
        cmds.push(cmd(CMD_SET_NODE_SEGMENT, base + k, seg, [0.0; 6]));
    }
    cmds.push(cmd(CMD_MAKE_RIGID, seg, u32::MAX, [0.0; 6]));
    assert_eq!(apply_all(w, &cmds), 0, "crate setup rejected");
    [base, base + 1, base + 2, base + 3]
}

fn setup_parked_pair(threads: u32) -> (World, [u32; 4], [u32; 4]) {
    let mut w = World::new();
    w.threads = threads;
    assert_eq!(
        apply_all(
            &mut w,
            &[
                cmd(CMD_SET_TERRAIN, 32, 32, [-100.0, -100.0, 20.0, 0.85, 0.0, 0.0]),
                cmd(CMD_SET_SLEEPING, 2, 0, [0.0; 6]),
            ],
        ),
        0
    );
    let near = add_crate(&mut w, 12.0, 0.0, 0.0);
    let far = add_crate(&mut w, 260.0, 0.0, 0.0);
    // Let both crates settle and park.
    for _ in 0..180 {
        step(&mut w);
    }
    assert!(w.node_parked(near[0]), "near crate should be parked before wave");
    assert!(w.node_parked(far[0]), "far crate should be parked before wave");
    (w, near, far)
}

#[test]
fn meteor_ground_wave_wakes_near_only_and_is_deterministic() {
    let run = |threads: u32| {
        let (mut w, near, far) = setup_parked_pair(threads);
        let near_x0 = w.pos[near[0] as usize].x;
        let far_pos0 = w.pos[far[0] as usize];
        assert_eq!(
            apply_all(
                &mut w,
                &[cmd(CMD_ADD_GROUND_WAVE, WAVE_IMPACT, 1, [0.0, 0.0, 0.0, 4.5, 90.0, 0.12])],
            ),
            0
        );
        let mut near_woke = false;
        for _ in 0..45 {
            step(&mut w);
            if !w.node_parked(near[0]) {
                near_woke = true;
            }
            assert!(w.node_parked(far[0]), "far crate outside cutoff must stay parked");
        }
        assert!(near_woke, "near crate should wake when meteor ground wave arrives");
        let shift = (w.pos[near[0] as usize].x - near_x0).abs();
        assert!(shift > 0.01, "near crate should shift radially from moving ground contact, got {shift}");
        assert_eq!(w.pos[far[0] as usize], far_pos0, "far crate must not move");
        state_hash(&w)
    };
    let h1 = run(1);
    let h2 = run(2);
    let h8 = run(8);
    assert_eq!(h1, h2, "1-thread and 2-thread hashes must match");
    assert_eq!(h1, h8, "1-thread and 8-thread hashes must match");
}

#[test]
fn earthquake_wave_shakes_near_only_and_is_deterministic() {
    let run = |threads: u32| {
        let (mut w, near, far) = setup_parked_pair(threads);
        let near_p0 = w.pos[near[0] as usize];
        let far_p0 = w.pos[far[0] as usize];
        assert_eq!(
            apply_all(
                &mut w,
                &[cmd(CMD_ADD_GROUND_WAVE, WAVE_QUAKE, 42, [0.0, 0.0, 0.0, 3.2, 120.0, 1.5])],
            ),
            0
        );
        let mut max_disp: Real = 0.0;
        let mut near_woke = false;
        for _ in 0..90 {
            step(&mut w);
            if !w.node_parked(near[0]) {
                near_woke = true;
            }
            assert!(w.node_parked(far[0]), "far crate outside quake cutoff must stay parked");
            let d = (w.pos[near[0] as usize] - near_p0).length();
            if d > max_disp {
                max_disp = d;
            }
        }
        assert!(near_woke, "near crate should wake during earthquake");
        assert!(max_disp > 0.02, "near crate should shake horizontally/vertically, got {max_disp}");
        assert_eq!(w.pos[far[0] as usize], far_p0, "far crate must not move");
        state_hash(&w)
    };
    let h1 = run(1);
    let h2 = run(2);
    let h8 = run(8);
    assert_eq!(h1, h2, "1-thread and 2-thread quake hashes must match");
    assert_eq!(h1, h8, "1-thread and 8-thread quake hashes must match");
}

#[test]
fn ground_wave_never_pushes_airborne_craft() {
    // Proves contact-boundary-only delivery: a crate falling freely above the ground takes zero
    // horizontal or vertical force from a ground wave passing underneath it.
    let run = |with_wave: bool| {
        let mut w = World::new();
        assert_eq!(
            apply_all(
                &mut w,
                &[cmd(CMD_SET_TERRAIN, 16, 16, [-50.0, -50.0, 10.0, 0.85, 0.0, 0.0])],
            ),
            0
        );
        let crate_nodes = add_crate(&mut w, 5.0, 0.0, 20.0);
        if with_wave {
            assert_eq!(
                apply_all(
                    &mut w,
                    &[cmd(CMD_ADD_GROUND_WAVE, WAVE_QUAKE, 7, [0.0, 0.0, 0.0, 8.0, 100.0, 1.0])],
                ),
                0
            );
        }
        for _ in 0..30 {
            step(&mut w);
        }
        (w.pos[crate_nodes[0] as usize], w.vel[crate_nodes[0] as usize])
    };
    let (p_no, v_no) = run(false);
    let (p_yes, v_yes) = run(true);
    assert_eq!(p_no, p_yes, "airborne craft position must be unaffected by ground wave");
    assert_eq!(v_no, v_yes, "airborne craft velocity must be unaffected by ground wave");
}

#[test]
fn ground_displacement_is_continuous_across_ticks_and_returns_to_zero() {
    use beam_core::ground_wave::GroundWave;
    use beam_core::real::Vec3;
    use beam_core::STEP_SECONDS;

    let cases = [
        GroundWave {
            kind: WAVE_IMPACT,
            seed: 1,
            origin: Vec3::ZERO,
            peak_speed: 6.0,
            radius: 100.0,
            duration: 0.001, // narrower than 1 tick -> clamped to MIN_PULSE_DURATION
            start_step: 10,
        },
        GroundWave {
            kind: WAVE_IMPACT,
            seed: 2,
            origin: Vec3::ZERO,
            peak_speed: 5.0,
            radius: 100.0,
            duration: 0.14,
            start_step: 10,
        },
        GroundWave {
            kind: WAVE_QUAKE,
            seed: 42,
            origin: Vec3::ZERO,
            peak_speed: 4.0,
            radius: 120.0,
            duration: 1.4,
            start_step: 10,
        },
    ];
    let p = Vec3::new(15.0, 0.0, 4.0);
    for wave in &cases {
        let mut saw_motion = false;
        let mut prev_end = Vec3::ZERO;
        let mut s = wave.start_step;
        while !wave.expired(s) {
            let (u0, v) = wave.sample_step_motion(p, s);
            let err = (u0 - prev_end).length();
            assert!(
                err < 1e-9,
                "ground displacement discontinuity {err} at step {s} for kind {}",
                wave.kind
            );
            if v.length() > 0.01 {
                saw_motion = true;
            }
            prev_end = u0 + v * STEP_SECONDS;
            s += 1;
            assert!(s < wave.start_step + 1000, "wave did not expire");
        }
        assert!(saw_motion, "wave kind {} (dur {}) produced no motion", wave.kind, wave.duration);
        assert_eq!(prev_end, Vec3::ZERO, "wave kind {} left residual displacement {prev_end:?}", wave.kind);
        let (after_u, after_v) = wave.sample_step_motion(p, s);
        assert_eq!(after_u, Vec3::ZERO);
        assert_eq!(after_v, Vec3::ZERO);
    }
}

#[test]
fn mid_wave_save_load_preserves_continuation_hash() {
    let (mut w, near, _) = setup_parked_pair(1);
    assert_eq!(
        apply_all(
            &mut w,
            &[cmd(CMD_ADD_GROUND_WAVE, WAVE_QUAKE, 42, [0.0, 0.0, 0.0, 3.5, 120.0, 1.2])],
        ),
        0
    );
    // Advance mid-wave so ground_waves is active and near crate is shaking.
    for _ in 0..18 {
        step(&mut w);
    }
    assert!(!w.ground_waves.is_empty(), "wave should still be active at save point");
    assert!(!w.node_parked(near[0]), "near crate should be awake mid-wave");

    let saved = w.save();
    let mut loaded = World::load(&saved).expect("mid-wave save should load cleanly");
    assert_eq!(loaded.save(), saved, "re-saving loaded mid-wave world must be byte-identical");
    assert_eq!(state_hash(&loaded), state_hash(&w), "initial loaded hash must match");

    for k in 0..60 {
        step(&mut w);
        step(&mut loaded);
        assert_eq!(
            state_hash(&loaded),
            state_hash(&w),
            "mid-wave continuation diverged at step +{k}"
        );
    }
}

#[test]
fn invalid_and_overflow_ground_waves_are_rejected() {
    use beam_core::ground_wave::MAX_GROUND_WAVES;
    let mut w = World::new();
    // Invalid kind, non-positive radius/speed, NaN.
    assert_eq!(apply_all(&mut w, &[cmd(CMD_ADD_GROUND_WAVE, 99, 1, [0.0, 0.0, 0.0, 2.0, 50.0, 0.2])]), 1);
    assert_eq!(apply_all(&mut w, &[cmd(CMD_ADD_GROUND_WAVE, WAVE_IMPACT, 1, [0.0, 0.0, 0.0, 0.0, 50.0, 0.2])]), 1);
    assert_eq!(apply_all(&mut w, &[cmd(CMD_ADD_GROUND_WAVE, WAVE_IMPACT, 1, [0.0, 0.0, 0.0, 2.0, 0.0, 0.2])]), 1);
    assert_eq!(apply_all(&mut w, &[cmd(CMD_ADD_GROUND_WAVE, WAVE_IMPACT, 1, [Real::NAN, 0.0, 0.0, 2.0, 50.0, 0.2])]), 1);
    assert!(w.ground_waves.is_empty());

    // Fill to MAX_GROUND_WAVES, then verify the 33rd is rejected deterministically.
    for i in 0..MAX_GROUND_WAVES {
        assert_eq!(
            apply_all(&mut w, &[cmd(CMD_ADD_GROUND_WAVE, WAVE_IMPACT, i as u32, [0.0, 0.0, 0.0, 2.0, 50.0, 0.2])]),
            0
        );
    }
    assert_eq!(w.ground_waves.len(), MAX_GROUND_WAVES);
    assert_eq!(
        apply_all(&mut w, &[cmd(CMD_ADD_GROUND_WAVE, WAVE_IMPACT, 999, [0.0, 0.0, 0.0, 2.0, 50.0, 0.2])]),
        1,
        "33rd simultaneous wave must be rejected"
    );
}
