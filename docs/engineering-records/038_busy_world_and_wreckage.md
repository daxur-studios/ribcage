---
type: EngineeringRecord
title: Busy world and wreckage
description: Measurements and decisions for the shared busy scene, resting pieces that park, and the wreckage policies a game chooses.
timestamp: 2026-12-20T00:00:00.000Z
plans: [/docs/plans/038_busy_world_and_wreckage.md]
tags: [performance, sleep, parking, wreckage, debris, budget]
---

# ER 038 — Busy world and wreckage

**TL;DR.** Started 2026-12-20 from a review of shortcomings. Parking already freezes resting pieces whole; the open question is how it holds with hundreds of pieces and what happens after they are disturbed.

## 2026-12-20

- **[decision]** The owner asked to tackle the busy-scene budget and wreckage together. Wreckage handling is the game's choice (keep and save forever, fade over time, trim when busy), so the engine supplies one retire command and the host supplies policies. Numbered 038 because 037 is taken on two other branches.
- **[finding]** The 15.12 figure (64 sleeping hoppers 3.2 ms native, 7 ms browser) was measured with plain sleep, before parking (ABI 37) existed. It is not the cost of a parked field.
- **[finding]** No command removes a whole vessel; only single nodes and beams can be deleted.
- **[finding]** Smoke run of `scripts/busy-field-cost.mjs` at 25 blocks (WebAssembly, one thread, not queued, not a budget figure): parked, 25 blocks and the rover cost 0.43 ms a step in total; plain sleep 1.44 ms. The rover launched at 8 m/s into the field stopped after about 6 m; while it ploughed, 7.3 ms a step; braked and resettled, 5.8 ms with only 20 of 26 islands parked again. Disturbed pieces are the cost, not resting ones.
- **[verification]** 38.0 sweep, `scripts/busy-field-cost.mjs`, queued exclusive, WebAssembly on one thread, park mode. Everything at rest, cost a step: 100 blocks 1.45 ms, 400 blocks 5.28 ms, 900 blocks 12.18 ms (mean; worst 15.35). That is about 13.5 µs per parked piece, linear in the count: **parked pieces are cheap but not free**, and 900 of them use a whole 60 Hz frame. Plain sleep (`true`) at 400 blocks costs 10.77 ms, twice parking.
- **[finding]** Re-parking works: after a rover is launched through the field and braked, 95 of 101, 396 of 401 and 899 of 901 islands are parked again within 6 s. Ploughing costs 4.0, 9.0 and 16.9 ms (worst 29.9 at 900). The rover stops within 2 to 5 m, so a launch disturbs only a few pieces; most of the extra cost while ploughing is the rover's contact with its neighbours.
- **[decision]** 38.2's first target is the per-parked-piece cost: the passes that still visit a parked island each step (contact search over vessel boxes, the stress estimate, island build and task set-up). The goal is a 900-piece resting field under 2 ms a step in WebAssembly. The probe's `awake` column reads the sleep view and means nothing in park mode; 38.1 should replace it with an awake-island count.
- **[finding]** 38.2 native profile (`core/examples/busy_field_profile.rs`, replaying the 900-block field saved by the probe with `BUSY_DUMP=1`): with every island parked, island building took about 70% of the step. Each parked island was copied whole into a solve buffer (positions, beams, contacts) and only then marked skipped.
- **[change]** 38.2 first pass: `build_islands_on` packs an island whose movable nodes are all parked, with no rigid body, as its node list alone. `park_islands` skips it before any task reads it, so nothing downstream sees the difference. Islands with a rigid body keep the full pack, because the fracture scene's rest check reads their body state first. No result moves: the 900-block field's native hash is the same before and after (b2ecd0a68f7e4519), and no ABI bump.
- **[verification]** Field probe, queued exclusive, WebAssembly on one thread, park mode, all at rest: 100 blocks 0.58 ms (was 1.45), 400 blocks 2.05 ms (was 5.28), 900 blocks 4.91 ms (was 12.18; p95 5.89, worst 7.69). That is about 5.4 µs per parked piece, down from 13.5. Ploughing at 900 blocks: 6.69 ms (was 16.92, worst 10.93), resettled 5.87 ms. Re-parking is unchanged (899 of 901). The 2 ms target is not met yet.
- **[verification]** Checks, queued: `pnpm typecheck`; `cargo test --release` for parked, sleep, threads, collide_scenes, mech_scenes, pack, world_save, crowd, planet_threads, decoupler, teleport and control_scenes (75 passed, replay hashes included); TS sleep, flight-sleep, recording, control-recordings and threads (20 passed, WebAssembly hashes on every thread count).
- **[finding]** What remains at 900 parked pieces is split about evenly over four passes, natively: forces and the estimate's start (about 1.3 ms), the contact search (1.4), the island build's list passes over every node and beam (1.7), and the end-of-step passes (1.2). Each still walks every node or beam. Reaching 2 ms needs those passes to skip parked vessels as a group, not one more local fix.
- **[change]** 38.2 second pass, all exact (the 900-block field's native hash stays b2ecd0a68f7e4519, no ABI bump):
  - A group of nodes that stayed parked whole is left out of the island build. `park_remember` keeps the groups; `park_mark_groups` checks each step that nothing links a group to a movable node outside it. These groups are derived, never hashed or saved.
  - The search's vessel boxes take each surface node once, and the search makes no features when no vessel box overlaps another.
  - Sleep caches the ground plane under each node. The cache is checked against a bit-for-bit copy of the terrain, so a test that writes the terrain directly still sees the new ground.
  - The estimate's seam gather is skipped with no seams, and its in-segment test is worked out once per node.
  - The island build works out once per node whether that node is movable.
  - The group check skips any beam whose ends are both inside groups or both outside.
- **[verification]** Native profile, 900 parked: about 1.35–1.57 ms per step under heavy load from other programs (the first pass's split summed to about 5.6). WebAssembly probe, queued exclusive, with the machine about 77% busy with other programs: 100 blocks 0.90 ms, 400 blocks 1.53, 900 blocks 3.09. Even the 100-block field ran 2.5× its quiet figure (0.36 on an earlier quiet run, after this pass's first changes; 900 was 2.52 then). The 2 ms browser target still needs a quiet-machine probe.
- **[verification]** Checks, queued: `pnpm typecheck`. `cargo test --release` for parked, sleep, threads, collide_scenes, mech_scenes, pack, world_save, crowd, planet_threads, decoupler, teleport, control_scenes, terrain, deform, ground, planet_ground, estimate and segment (119 passed, replay hashes included). TS sleep, flight-sleep, recording, control-recordings and threads (20 passed).
- **[verification]** Quiet-machine WebAssembly probe after the second pass: 100 blocks 0.36 ms, 400 blocks 1.02, 900 blocks 2.43 (p95 3.04). Still above the 2 ms target. A native single-thread split at 900 parked showed the craft search at about 0.48 ms (all of it vessel boxes, with no vessel pair), the sleep passes at about 0.45 and the estimate at about 0.18.
- **[change]** 38.2 third pass. None of these changes results:
  - The craft search works out node speeds while taking surface points, and makes the full per-node speed list only when some vessel makes features.
  - Sleep's ground test skips a node still at rest where its last test was: same position, radius and plane memo, zero velocity, flat gravity and an unchanged `near`. The memo holds what it needs, so it stays derived: never hashed or saved.
  - The estimate passes over any beam whose ends are not both in segments with a parent or a child before it looks for a seam (the scene has 905 segments and 4 seams), and skips its load passes when there are no seams.
- **[verification]** Native profile, 900 parked: hash b2ecd0a68f7e4519 unchanged on three runs. The machine was about 58% busy with other programs, so the timings are noisy; the seam gather fell from about 0.115 to 0.045 ms. A WebAssembly probe in the same conditions was disturbed (400 blocks 1.82 ms against 1.02 quiet), so it doesn't count. Checks, queued: `pnpm typecheck`, the same 18 Rust binaries (119 passed, replay hashes included) and the same 5 TS files (20 passed).
- **[verification]** Quiet-machine WebAssembly probe of the third pass: 100 blocks 0.30 ms mean (0.34 p95), 400 blocks 0.82 (1.00), 900 blocks 1.73 (2.34). The 2 ms target for 900 resting pieces is met, so 38.2 and its check are ticked. Whether a block resting on an awake craft should park stays open; the probe's field has no such piece.
