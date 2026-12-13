---
type: EngineeringRecord
title: Surface loads and erosion
description: Evidence and decisions for Plan 030 - the surface load API asked for by a consuming game, compaction kept apart from removal, the erosion report, site restore and their numbers.
timestamp: 2026-12-13T00:00:00.000Z
plans: [/docs/plans/030_surface_loads_and_erosion.md]
tags: [ground, terrain, erosion, game-hooks, api]
---

# ER 030: Surface loads and erosion

Append-only. Newest section last.

## 2026-12-13 — API proposed

- **[finding]** A consuming game asked for a generic distributed surface load for its exhaust work. Its own plan's "Proposed Ribcage work" section asks for: position, footprint, normal and tangential force for one fixed step. The load must be deterministic and order-free. Overlapping loads must be combined before any threshold. Compaction and erosion must be separate, with removed material reported so the game can spawn bounded debris. Save, patch moves and face seams come later.
- **[finding]** Ribcage already has a 0.25 m deform grid on flat ground and a patch on a planet face (Plans 007 and 020). Soft contacts lower them with a commutative `min` stamp, capped at 0.05 m a step and at `max_depth`. Nothing removes material, nothing reports ground change, and no command writes patch heights back, so a site cannot be restored yet.
- **[finding]** Numbers on 2026-12-13: master ends at command 80, event 28, ABI 52 and package 0.17.0. The blast branch (Plan 022 phases 22.0 and 22.1) uses command 73 and ABI 51, which master already took (`CMD_REBASE` = 73, ABI 52), so it must renumber on merge. Its `EVENT_EXPLOSION` = 18 matches master. This plan's numbers (commands 82 to 85, event 29, wake reason 13) leave command 81 for the blast and are provisional.
- **[decision]** One load record: centre and force vector in the world frame, radius in whole millimetres in `a`. Reason: position (3) and force (3) fill the six numbers. Ribcage, not the game, splits the force against its own dented ground normal, which the game does not know exactly. An integer radius is exact everywhere.
- **[decision]** Per-vertex sums are integers (whole millipascals), so any order of loads gives bit-identical ground. A canonical sort before a float sum was the alternative; integers cost less and cannot be broken by a later change of order.
- **[decision]** A load's force is divided over the vertices it covers (`k · A_v`), not over `πr²`, so force is kept exactly and two half loads equal one full load up to one millipascal of rounding.
- **[decision]** Compaction reuses the contact stamp's footing law and its `min` and sink cap, so wheels and loads share one rule per vertex. Removal is a new per-vertex `removed` depth with a loose-depth floor; only removal is reported as mass. Reason: the game's rule that a pressed rut cannot supply flying stones.
- **[decision]** Scour stress adds magnitudes, `|T| + κ N`, so a straight-down jet (no net tangential force per share) still erodes, and opposed jets both scour. The tangential vector is summed separately, and only for the reported throw direction.
- **[decision]** The report is one row per 1 m tile and material (at most 1,024 tiles on a 128-vertex patch), not one row per load or per vertex. Reason: bounded, independent of how the game split its jets, and enough to place debris.
- **[decision]** Restore through two commands that write compaction and removed depths after a fresh patch is placed. This answers the game's open question about restoring changed cells after the patch moves. A whole-site save format is left to the game.
- **[assumption]** `MAX_ERODE_PER_STEP` 0.01 m, the starting erosion numbers per material in the plan, and the 0.5 ms budget for 432 loads of 2 m radius. They are checked in 30.5.
- **[decision]** Not implemented until the API is agreed (phase 30.0). Roadmap weights and percentages are unchanged until then; the milestone is proposed as 26.

## 2026-12-13 — API agreed (30.0)

- **[decision]** The consuming game agreed the API with no further approval needed. Agreed: the force is a world vector that ribcage splits against its own (dented) normal; the radius is whole millimetres in the record and metres in the TypeScript call; compaction and erosion stay apart; the erosion report and the restore commands stand.
- **[decision]** Its five notes, each folded into the plan: (1) a footprint over the patch edge counts `k` on the unbounded lattice, so the vertices left on the patch take only their own share; (2) a vertex touching a hard cell (a pad) never moves and keeps its share to itself, so a pad never pushes its load onto the soil beside it; (3) a zero throw direction is a valid row, the game supplies a radial one; (4) 30.5 times 432 loads a step (36 engines × 12 samples) in WebAssembly, and 30.1 takes a first timing; (5) order determinism (bit-identical) and half-load equivalence (within rounding) are separate tests.
- **[decision]** Ownership as agreed: ribcage owns ground deformation, material removal, the restore primitives and collision response; the game owns exhaust distribution, shielding, debris allocation and launch speeds, gameplay damage, visuals and keeping sites.
- **[decision]** `EVENT_GROUND_CHANGED` goes after the splashes, not before: the ground changes in the stamp pass, which already runs after the hooks' impact and splash events. `WAKE_GROUND` moves into 30.1 for parked craft over a pressed footprint; a sleeping body is still a rigid body under gravity and follows the ground down to the existing contact wake.

## 2026-12-13 — Loads and compaction (30.1)

- **[result]** `CMD_SURFACE_LOAD` (82), `EVENT_GROUND_CHANGED` (29), `rc_ground_changed`, `WAKE_GROUND` (13) and the TypeScript `CommandBatch.surfaceLoad`, `World.groundChanged` and `ground-changed` event ship in package 0.18.0, ABI 53. Loads are summed per vertex in whole millipascals (i128) and press through the contact stamp's footing law and its 0.05 m a step sink limit, on the flat grid and the planet patch. A world that never sent a load hashes as before; 43 committed recordings had their ABI header word moved from 52 to 53 and replay to their hashes.
- **[result]** Tests (`core/tests/surface_load.rs`, 14): two half loads equal one full load within 1.33e-8 m on flat sand, at a pad edge, on a 20° slope and after a rebase, and exactly on the planet patch; three orders of twelve loads give the same bits and hash; soil beside a pad matches a pad-free world bit for bit while the pad stays put; a disk over the grid edge reaches 29 of 49 points and the vertices left take exactly the heights a centred disk gives them; below bearing, rock, off the grid, sideways, pulling up and on a pad change nothing and send no event; the changed rectangle is `[60,60,68,68]` for a centred 1 m disk; rebase, save round trip, and 1, 2 and 8 threads agree; a parked ball beside the planet patch wakes with `WAKE_GROUND` when the patch edge is pressed, a far one stays parked.
- **[decision]** Half-load tolerance is 1.5 mPa of rounding times `2r / bearing`, 2e-8 m for 1 m in sand, not 1e-9 m: each load's per-vertex share is rounded to the millipascal on its own, so two halves can differ from one whole by one rounding step a vertex.
- **[result]** First WebAssembly timing (`test/surface-load.test.ts`): 432 loads of 0.5 m a step (36 engines × 12 samples) on the flat grid cost about 0.64 ms a step including building the batch, against 0.002 ms for the same world with none. 30.5 retimes with 2 m radii.
- **[result]** Checks run (`scripts/run-30-1-checks.sh`, queued exclusive): Rust `surface_load`, `deform`, `planet_ground`, `terrain`, `ground`, `planet`, `sleep`, `parked`, lib, `world_save`, `ffi`, `event_bytes`, `pack`, and the recording replays `ground_shift`, `teleport`, `teleport_matrix`, `flight_g6`, `self_l6`, `collide_scenes`, `mech_scenes`, `plane_flight`, `planet_drive`, `raft`, `seam_dump`, `structural_damping`, `threads`, `planet_threads`; web build, package and its two tests, typecheck, and TypeScript `surface-load`, `recording`, `world-save`, `event-bytes`, `events`, `ground-shift`, `far-shift`, `teleport`, `teleport-k8`, `threads`, `aero-plate`, `self-collision-l6`, `ground-scenes`. All passed. Clippy with `-D warnings` fails on about 230 findings that were already there; the new module is clean (its NaN-safe `!(x > 0)` tests are allowed with a reason, as `solver.rs` does).
- **[decision]** The roadmap weight for milestone 26 is still unset (the plan says it is set with the owner); 30.1 only updates the proposed line.

## 2026-12-13 — Channels reserved for brittle ground (amendment before 30.2)

- **[decision]** The patch gains two more per-vertex channels beside `removed`: `deposited` (material laid on the base, so height is `base − compaction − removed + deposited`) and `damage` (0 to 1, strength lost). It also gains their reads (`rc_patch_deposited_ptr`, `rc_patch_damage_ptr`) and restore commands (`CMD_PATCH_DEPOSITED` 86, `CMD_PATCH_DAMAGE` 87, provisional). They are hashed only under a `relief_ever` flag. Reason: Plan 032 (brittle ground: crater rims, settled chunks, cracked rock) writes them. Adding them now changes the patch and save format once, in 30.2 and 30.3; adding them later would mean another ABI bump and changing saved sites. This plan never writes them, so its own loads and erosion still only lower the ground.
- **[decision]** Withdrawn the same day: 30.2 to 30.7 had already finished on their branch without these channels, so the plan text is back as it was and Plan 032's 32.3 adds them (ER 032).
