//! Stage 3 Commit 2 integration proof: a Large meteor strike on a craterable `Terrain` combining
//! `CMD_BLAST` (carving a real `crater.rs` bowl), `CMD_ADD_GROUND_WAVE` (continuous moving-ground
//! contacts), and `CMD_ADD_BLAST_WIND` (outward afterwind + recovery thermal column).
//!
//! Verifies:
//! 1. Real crater bowl is excavated at the impact site while distant terrain is untouched.
//! 2. Near parked sail crate wakes and moves; far parked crate outside cutoff stays parked.
//! 3. Mid-event save/load taken *after* excavation while both ground wave and blast wind are
//!    active runs to bit-identical continuation hashes through retirement.
//! 4. 1-, 2-, and 8-thread runs produce identical final state hashes.

use beam_core::command::*;
use beam_core::ground_wave::WAVE_IMPACT;
use beam_core::real::Real;
use beam_core::sim::{state_hash, step};
use beam_core::terrain::GRID_N;
use beam_core::world::World;

const SAND: [Real; 5] = [5.0e6, 2.0e4, 0.55, 150e3, 0.5];
const K_DRY: Real = 0.3568;
const SAND_CRATER: [Real; 4] = [K_DRY, 0.5, 100.0, 1600.0];
const CORNER: Real = -16.0;
const CENTRE: usize = 64 + 64 * GRID_N;

fn cmd(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply_all(w: &mut World, cmds: &[Command]) -> u32 {
    let mut out = Vec::new();
    apply_commands(w, cmds, &mut out)
}

fn add_sail_crate(w: &mut World, cx: Real, cz: Real) -> u32 {
    let mut cmds = Vec::new();
    let r = 0.2;
    let y0 = r;
    let y1 = y0 + 1.2;
    let half = 1.0;
    let inv_m = 1.0 / 10.0;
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

    let el = w.aero_el.kind.len() as u32;
    cmds.push(cmd(CMD_ADD_AERO_ELEMENT, 1, 0, [5.0, 1.2, 0.0, 5.0, 0.0, 0.0]));
    for k in 4..8u32 {
        cmds.push(cmd(CMD_ADD_AERO_NODE, el, base + k, [0.25, 0.0, 0.0, 0.0, 0.0, 0.0]));
    }
    cmds.push(cmd(CMD_SET_AERO_FRAME, el, base + 4, [(base + 5) as Real, (base + 7) as Real, 0.0, 0.0, 0.0, 0.0]));
    assert_eq!(apply_all(w, &cmds), 0, "crate setup rejected");
    base
}

#[test]
fn large_meteor_crater_ground_wave_and_blast_wind_save_load_and_threads() {
    let run = |threads: u32, do_save: bool| {
        let mut w = World::new();
        w.threads = threads;
        assert_eq!(
            apply_all(
                &mut w,
                &[
                    cmd(CMD_SET_TERRAIN, 4, 4, [-100.0, -100.0, 200.0, 0.6, 0.0, 0.0]),
                    cmd(CMD_SET_SURFACE, 1, 0, [SAND[0], SAND[1], SAND[2], SAND[3], SAND[4], 0.0]),
                    cmd(CMD_SURFACE_CELLS, 0, 1, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
                    cmd(CMD_SET_DEFORM_GRID, 0, 0, [CORNER, CORNER, 0.0, 0.0, 0.0, 0.0]),
                    cmd(CMD_SET_CRATER, 1, 0, [SAND_CRATER[0], SAND_CRATER[1], SAND_CRATER[2], SAND_CRATER[3], 0.0, 0.0]),
                    cmd(CMD_SET_AIR, 0, 0, [1.225, 0.0, 0.0, 0.0, 0.0, 340.0]),
                    cmd(CMD_SET_SLEEPING, 2, 0, [0.0; 6]),
                ],
            ),
            0,
            "terrain + crater setup rejected"
        );

        let near = add_sail_crate(&mut w, 18.0, 0.0);
        let far = add_sail_crate(&mut w, 260.0, 0.0);
        for _ in 0..180 {
            step(&mut w);
        }
        assert!(w.node_parked(near), "near crate should park before meteor strike");
        assert!(w.node_parked(far), "far crate should park before meteor strike");
        let near_x0 = w.pos[near as usize].x;
        let far_p0 = w.pos[far as usize];

        // Large meteor impact at origin: blast (carves crater) + ground wave + Shared Air blast wind
        assert_eq!(
            apply_all(
                &mut w,
                &[
                    cmd(CMD_BLAST, u32::MAX, 0, [0.0, 0.0, 0.0, 1000.0, 80.0, 0.0]),
                    cmd(CMD_ADD_GROUND_WAVE, WAVE_IMPACT, 1, [0.0, 0.0, 0.0, 6.0, 90.0, 0.16]),
                    cmd(CMD_ADD_BLAST_WIND, 220, 20, [0.0, 0.0, 0.0, 90.0, 70.0, 0.7]),
                ],
            ),
            0,
            "large meteor commands rejected"
        );

        let mut loaded: Option<World> = None;
        let mut near_woke = false;
        let mut crater_depth: Real = 0.0;
        for k in 0..160 {
            step(&mut w);
            if let Some(ref mut lw) = loaded {
                step(lw);
                assert_eq!(
                    state_hash(lw),
                    state_hash(&w),
                    "mid-event crater+wave+wind save diverged at step {k}"
                );
            }
            if !w.node_parked(near) {
                near_woke = true;
            }
            assert!(w.node_parked(far), "far crate outside cutoff must stay parked at step {k}");

            if k == 4 {
                // After crater excavation, while ground wave AND blast wind are both active!
                let t = w.terrain.as_ref().expect("terrain present");
                let g = t.grid.as_ref().expect("deform grid present");
                crater_depth = g.removed[CENTRE];
                assert!(crater_depth > 0.5, "expected real crater excavation at epicentre, got {crater_depth}");
                assert_eq!(g.removed[0], 0.0, "far corner of deform grid should stay unexcavated");
                assert!(!w.ground_waves.is_empty(), "ground wave should be active at save point");
                assert!(!w.blast_winds.is_empty(), "blast wind should be active at save point");

                if do_save {
                    let bytes = w.save();
                    let lw = World::load(&bytes).expect("mid-event save must load cleanly");
                    assert_eq!(lw.save(), bytes, "re-saving mid-event world must be byte-identical");
                    assert_eq!(state_hash(&lw), state_hash(&w));
                    loaded = Some(lw);
                }
            }
        }

        assert!(crater_depth > 0.5, "crater was excavated");
        assert!(near_woke, "near crate should wake from combined impact");
        let shift = w.pos[near as usize].x - near_x0;
        assert!(shift > 0.1, "near crate should shift outward from impact, got {shift}");
        assert_eq!(w.pos[far as usize], far_p0, "far crate must stay untouched");
        assert!(w.ground_waves.is_empty(), "ground wave should retire by step 160");
        assert!(w.blast_winds.is_empty(), "blast wind should retire by step 160");
        state_hash(&w)
    };

    let h1 = run(1, true);
    let h2 = run(2, false);
    let h8 = run(8, false);
    assert_eq!(h1, h2, "1-thread and 2-thread combined meteor hashes must match");
    assert_eq!(h1, h8, "1-thread and 8-thread combined meteor hashes must match");
}
