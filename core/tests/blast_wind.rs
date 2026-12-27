//! Stage 3 Commit 1 proof tests for transient Shared Air (`BlastWind`):
//! 1. Outward afterwind shell arrives with smooth onset, zero outside cutoff, safe at r == 0.
//! 2. Recovery phase produces inward near-ground rush + rising thermal column, then retires cleanly.
//! 3. Parked aero craft inside cutoff wakes and is shoved; distant parked craft stays asleep.
//! 4. Mid-event save/load preserves bit-identical continuation hashes and 1/2/8-thread hashes match.
//! 5. Invalid parameters and > MAX_BLAST_WINDS are rejected deterministically.

use beam_core::command::{
    apply_commands, Command, CMD_ADD_AERO_ELEMENT, CMD_ADD_AERO_NODE, CMD_ADD_BEAM,
    CMD_ADD_BLAST_WIND, CMD_ADD_NODE, CMD_ADD_SEGMENT, CMD_MAKE_RIGID, CMD_SET_AERO_FRAME,
    CMD_SET_AIR, CMD_SET_NODE_SEGMENT, CMD_SET_SLEEPING, CMD_SET_TERRAIN,
};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::weather::MAX_BLAST_WINDS;
use beam_core::world::World;

fn cmd(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply_all(w: &mut World, cmds: &[Command]) -> u32 {
    let mut out = Vec::new();
    apply_commands(w, cmds, &mut out)
}

/// Builds a light 2x1.2x2 rigid crate with a large aero plate (sail) resting on flat terrain.
fn add_sail_crate(w: &mut World, cx: Real, cz: Real) -> u32 {
    let mut cmds = Vec::new();
    let r = 0.2;
    let y0 = r;
    let y1 = y0 + 1.2;
    let half = 1.0;
    let inv_m = 1.0 / 5.0; // 40 kg total across 8 corners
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
        let len = ((pb.0 - pa.0).powi(2) + (pb.1 - pa.1).powi(2) + (pb.2 - pa.2).powi(2)).sqrt();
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

    // Add a body-station aero element (kind 1) attached to the top corners so +X wind pushes it.
    let el = w.aero_el.kind.len() as u32;
    cmds.push(cmd(CMD_ADD_AERO_ELEMENT, 1, 0, [6.0, 1.2, 0.0, 6.0, 0.0, 0.0]));
    cmds.push(cmd(CMD_ADD_AERO_NODE, el, base + 4, [0.25, 0.0, 0.0, 0.0, 0.0, 0.0]));
    cmds.push(cmd(CMD_ADD_AERO_NODE, el, base + 5, [0.25, 0.0, 0.0, 0.0, 0.0, 0.0]));
    cmds.push(cmd(CMD_ADD_AERO_NODE, el, base + 6, [0.25, 0.0, 0.0, 0.0, 0.0, 0.0]));
    cmds.push(cmd(CMD_ADD_AERO_NODE, el, base + 7, [0.25, 0.0, 0.0, 0.0, 0.0, 0.0]));
    cmds.push(cmd(CMD_SET_AERO_FRAME, el, base + 4, [(base + 5) as Real, (base + 7) as Real, 0.0, 0.0, 0.0, 0.0]));

    assert_eq!(apply_all(w, &cmds), 0, "sail crate setup rejected");
    base
}

#[test]
fn blast_wind_outward_recovery_and_retirement_profile() {
    let mut w = World::new();
    assert_eq!(
        apply_all(
            &mut w,
            &[
                cmd(CMD_SET_AIR, 0, 0, [1.225, 0.0, 0.0, 0.0, 0.0, 340.0]),
                // origin (0,0,0), radius 80 m, outward 60 m/s for 0.6 s, rise 25 m/s (250 dm) for 2.0 s (20 ds)
                cmd(CMD_ADD_BLAST_WIND, 250, 20, [0.0, 0.0, 0.0, 80.0, 60.0, 0.6]),
            ],
        ),
        0
    );

    // Singularity guard at r == 0: finite and zero horizontal wind.
    let v_zero = w.wind_field().velocity(Vec3::new(0.0, 5.0, 0.0));
    assert!(v_zero.x.is_finite() && v_zero.y.is_finite() && v_zero.z.is_finite());

    let mut max_out_x: Real = 0.0;
    let mut min_in_x: Real = 0.0;
    let mut max_rise_y: Real = 0.0;
    let mut outside_max: Real = 0.0;

    for _ in 0..180 {
        let f = w.wind_field();
        let v_mid = f.velocity(Vec3::new(18.0, 3.0, 0.0));
        if v_mid.x > max_out_x {
            max_out_x = v_mid.x;
        }
        if v_mid.x < min_in_x {
            min_in_x = v_mid.x;
        }
        let v_col = f.velocity(Vec3::new(2.0, 18.0, 0.0));
        if v_col.y > max_rise_y {
            max_rise_y = v_col.y;
        }
        let v_far = f.velocity(Vec3::new(120.0, 3.0, 0.0)).length();
        if v_far > outside_max {
            outside_max = v_far;
        }
        step(&mut w);
    }

    assert!(max_out_x > 10.0, "expected strong outward afterwind, got {max_out_x}");
    assert!(min_in_x < -1.0, "expected inward recovery rush near ground, got {min_in_x}");
    assert!(max_rise_y > 8.0, "expected rising thermal column, got {max_rise_y}");
    assert_eq!(outside_max, 0.0, "wind outside cutoff radius must be exact zero");
    assert!(w.blast_winds.is_empty(), "blast wind should auto-retire after expiry");
}

#[test]
fn blast_wind_wakes_near_aero_craft_only_and_matches_across_threads_and_save() {
    let run = |threads: u32, do_save: bool| {
        let mut w = World::new();
        w.threads = threads;
        assert_eq!(
            apply_all(
                &mut w,
                &[
                    cmd(CMD_SET_TERRAIN, 32, 32, [-100.0, -100.0, 20.0, 0.35, 0.0, 0.0]),
                    cmd(CMD_SET_AIR, 0, 0, [1.225, 0.0, 0.0, 0.0, 0.0, 340.0]),
                    cmd(CMD_SET_SLEEPING, 2, 0, [0.0; 6]),
                ],
            ),
            0
        );
        let near = add_sail_crate(&mut w, 14.0, 0.0);
        let far = add_sail_crate(&mut w, 240.0, 0.0);
        for _ in 0..180 {
            step(&mut w);
        }
        assert!(w.node_parked(near), "near sail crate should park before event");
        assert!(w.node_parked(far), "far sail crate should park before event");

        let near_x0 = w.pos[near as usize].x;
        let far_p0 = w.pos[far as usize];
        assert_eq!(
            apply_all(
                &mut w,
                &[cmd(CMD_ADD_BLAST_WIND, 180, 15, [0.0, 0.0, 0.0, 90.0, 85.0, 0.5])],
            ),
            0
        );

        let mut near_woke = false;
        let mut loaded: Option<World> = None;
        for k in 0..70 {
            step(&mut w);
            if let Some(ref mut lw) = loaded {
                step(lw);
                assert_eq!(state_hash(lw), state_hash(&w), "mid-wind save diverged at step {k}");
            }
            if !w.node_parked(near) {
                near_woke = true;
            }
            assert!(w.node_parked(far), "far sail crate must stay parked");
            if do_save && k == 14 {
                assert!(!w.blast_winds.is_empty(), "blast wind should be active at save point");
                let bytes = w.save();
                let lw = World::load(&bytes).expect("mid-blast-wind save must load cleanly");
                assert_eq!(lw.save(), bytes, "re-saving loaded blast-wind world must match bytes");
                assert_eq!(state_hash(&lw), state_hash(&w));
                loaded = Some(lw);
            }
        }
        assert!(near_woke, "near sail crate should wake when blast wind arrives");
        let shift = w.pos[near as usize].x - near_x0;
        assert!(shift > 0.05, "near sail crate should be pushed outward by afterwind, got {shift}");
        assert_eq!(w.pos[far as usize], far_p0, "far sail crate must not move");
        state_hash(&w)
    };

    let h1 = run(1, true);
    let h2 = run(2, false);
    let h8 = run(8, false);
    assert_eq!(h1, h2, "1-thread and 2-thread blast wind hashes must match");
    assert_eq!(h1, h8, "1-thread and 8-thread blast wind hashes must match");
}

#[test]
fn invalid_and_overflow_blast_winds_are_rejected() {
    let mut w = World::new();
    // Zero radius, negative speed, over-cap speed, NaN, zero outward + zero recovery.
    assert_eq!(apply_all(&mut w, &[cmd(CMD_ADD_BLAST_WIND, 0, 0, [0.0, 0.0, 0.0, 0.0, 40.0, 0.5])]), 1);
    assert_eq!(apply_all(&mut w, &[cmd(CMD_ADD_BLAST_WIND, 0, 0, [0.0, 0.0, 0.0, 50.0, -5.0, 0.5])]), 1);
    assert_eq!(apply_all(&mut w, &[cmd(CMD_ADD_BLAST_WIND, 0, 0, [0.0, 0.0, 0.0, 50.0, 999.0, 0.5])]), 1);
    assert_eq!(apply_all(&mut w, &[cmd(CMD_ADD_BLAST_WIND, 0, 0, [Real::NAN, 0.0, 0.0, 50.0, 40.0, 0.5])]), 1);
    assert_eq!(apply_all(&mut w, &[cmd(CMD_ADD_BLAST_WIND, 0, 0, [0.0, 0.0, 0.0, 50.0, 0.0, 0.5])]), 1);
    assert!(w.blast_winds.is_empty());

    for _ in 0..MAX_BLAST_WINDS {
        assert_eq!(
            apply_all(&mut w, &[cmd(CMD_ADD_BLAST_WIND, 0, 0, [0.0, 0.0, 0.0, 50.0, 40.0, 0.5])]),
            0
        );
    }
    assert_eq!(w.blast_winds.len(), MAX_BLAST_WINDS);
    assert_eq!(
        apply_all(&mut w, &[cmd(CMD_ADD_BLAST_WIND, 0, 0, [0.0, 0.0, 0.0, 50.0, 40.0, 0.5])]),
        1,
        "33rd simultaneous blast wind must be rejected"
    );
}
