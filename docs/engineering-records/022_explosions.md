---
type: EngineeringRecord
title: Explosions
description: Evidence and decisions for Plan 022 - blast law, delivery, exploding parts and effects.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/022_explosions.md]
tags: [milestone-16, explosions, blast, damage, effects]
---

# ER 022: Explosions

Append-only. Newest section last.

## 2026-12-05

- **[finding]** The core has no blast, impulse or explosive concept. Its events stop at kind 10 (joint broken). Wake reasons are `sleep::WAKE_*` numbers, so a new reason is a new constant, not a layout change.
- **[decision]** Plan 022 drafted ahead of the milestone:
  - Hopkinson-Cranz scaled impulse with a fitted curve, frozen in 22.0;
  - delivery as a one-step velocity change through the environment channel, waking with its own reason;
  - damage only through the solver, with no shielding in version 1;
  - tanks and engines explode on a contact faster than a stated speed, or by command;
  - effects visual only.
- **[decision]** External review taken: `ln` and `cbrt` added to `maths.rs` (they are missing), the blast goes through `add_env_force` as `J/Δt` for one step, weighted by facing area and clipped to `max_speed`.

## 2026-12-12

- **[decision]** 22.0, the law. Source: the Kingery-Bulmash positive-phase impulse for a hemispherical surface burst, in Swisdak's 1994 piecewise form. Fit: `ln i_s = Σ c_j (ln Z)^j`, degree 7, 801 points over `Z` 0.96 to 40, `i_s` in Pa·s/kg^(1/3) (`scripts/fit-blast-law.mjs`; the plot stays local in `artifacts/blast-law/`). Frozen coefficients c0..c7: 5.4640477095507007, −0.25394766576291106, −1.8162639743583375, 2.2107579683770848, −1.3708208935799315, 0.45368486101224076, −0.076596704910444319, 0.0051882148733644164.
- **[finding]** Fit error: at most 1.986%, at `Z` = 2.381. That is the source's own 2.40% step between two of its pieces; at the spot values Z 0.96, 1, 2, 5, 10, 20 and 40 the fit is within 0.4%. Below `Z` 0.96 the source dips (a near-field hump), so the law holds its value at the floor and a nearer node never takes less. Beyond `Z` 40, and beyond the command's radius, a node takes nothing.
- **[finding]** The Swisdak coefficients were transcribed from memory, not checked against the paper. Spot values (236 Pa·s/kg^(1/3) at `Z` 1, 31 at `Z` 10) fit the usual published curves, but a check against the source table is still open before 22.2 tunes damage against it.
- **[decision]** 22.1, the command. `CMD_BLAST` 73 (centre, yield in kg of TNT, cut-off radius, vessel id), `WAKE_BLAST` 13, `EVENT_EXPLOSION` 18. A node's share is `J = I · π·max(radius, 0.05 m)²` along the ray from the centre, delivered as `J/Δt` for one step through `add_env_force`, so the solver, rigid bodies and stress take it like any force. The speed change is clipped to `max_speed` and the clip counted. Weighting by facing area is left to 22.2, where structures need it. A pinned, dead, packed or frozen node takes nothing.
- **[decision]** The event is queued for the coming step, like the decoupler. Its `index` is the blast's row in that step's blast list (`rc_blast_count`, `rc_blast_ptr`: 12 numbers per row, `BLAST_REALS` on the host), and its `value` is the yield. Each segment with a node reached wakes with `WAKE_BLAST`; the rest of the craft then wakes with the neighbour reason as usual. A parked node reached unparks.
- **[decision]** `maths.rs` gains `ln` and `cbrt`, built from `+ − × ÷` and `sqrt`. Both are within 2 ulps of the library on a fixed grid (`core/tests/maths.rs`). The lint test still keeps the library's versions out of the rest of the core.
- **[finding]** ABI 50 → 51, package 0.15.0 → 0.16.0. The blast struct is saved in the world save. A world with no blast steps and hashes as before. The 43 recordings in `test/fixtures/` had their header word patched 50 → 51 (the 47 → 49 precedent in ER 023); their content is unchanged. On this branch ABI 51 may clash with a number the master branch takes meanwhile; the merge renumbers.
- **[finding]** Suites run (scoped, through the queue): the wasm build and `pnpm typecheck`; `cargo test --release` for blast, maths, world_save, decoupler, sleep, parked, event_bytes and teleport (all pass); the TS files recording, world-save, package, package-version, events, event-bytes, wasm, sleep, teleport and teleport-k8 (62 pass, 1 skipped; 4 failed in events.test.ts because its fake core had no `blastsView`; fake fixed, the file rerun 9/9). The full suites have not run since; the next milestone-end run covers them.

## 2026-12-14: ported onto master

- **[decision]** 22.0 and 22.1 sat on an unmerged branch built at ABI 51, which master had since passed (rebasing and planet meshes took 51 and command 73; parachutes, surface loads and erosion took 52 to 54). Ported by replaying the commit onto master and renumbering: `CMD_BLAST` 73 → 81 (the number Plan 030 left for it), `WAKE_BLAST` 13 → 14 (13 is `WAKE_GROUND`), ABI 55, package 0.20.0. `EVENT_EXPLOSION` stays 18, which master had kept reserved. The blast law, its code and its tests are unchanged. The world save carries the blast struct after the surface loads. 50 committed recordings had their ABI header word moved 54 → 55; the five at ABI 26 and 27 were left as they were.

## 2026-12-14: 22.2, blast against structures

- **[decision]** Surfaces catch the blast. A live aero plate (its area scaled by the deploy fraction) or wing strip with a full frame takes `I · A · |n · r̂|` at its weighted point, along its frame normal away from the centre, split over its nodes by weight. This is the plan's "share weighted by facing area": a wall square on takes its whole area, one edge on nothing, and nodes behind one face do not each take it. Each node still takes its own footprint share. The row's node count counts each node once. No ABI change.
- **[decision]** Plate coefficient slot 2 = `BLAST_ONE_SIDED` (1) makes a plate take a blast only on the side its normal points to, so a closed building's back walls are not hit through its front. The air ignores slot 2; the default 0 keeps a plate two-sided. Slot 2 already travelled in commands, the hash and saves.
- **[finding]** Tuning, scene "Blast near a tower" (`src/blast-scenes.ts`, `scripts/blast-tower-sweep.ts`). With walls only at the frame's corners, a blast that broke anything threw or bent the whole tower: the braced frame shares a wall's push with the whole tower, so the near side never failed on its own (near tower at 3 to 6 m, 100 to 800 kg, standard and weaker members, feet loose or pinned). Giving each storey's wall a node of its own in the middle, carrying the wall's mass and plate and tied to its four corners, fixed it: the walls facing the blast tear off and the frame and other walls hold.
- **[decision]** The scene's numbers, all **[assumption]**s of a test bed: the standard tower (6 storeys of 3 m, 4 m square) and member, feet pinned (a foundation); walls 50 kg/m², hung by ties of the frame member; 400 kg of TNT at 1 m height, x = 0; the near tower centred 6 m away, the far one 80 m. The ties are the frame member, unchanged: weaker ties (EA 5e7, break 0.4%) also tore the far tower's walls.
- **[finding]** Result: the near tower loses 3 of its 6 blast-facing walls fully (14 of 24 ties), breaks no tie on another face and no frame beam; the far tower breaks nothing and its roof sways 0.08 m. Thresholds in `test/blast-scenes.test.ts`: at least 3 near walls off, nothing else broken on either tower, far sway between 0.01 and 0.15 m, one hash on two runs. At 100 kg the near tower loses 2 walls, at 25 kg none.
- **[finding]** The Swisdak coefficient check is still open: the DTIC copy of the 1994 report could not be fetched on 2026-12-14 (the site answered 403 and showed a maintenance page). The tuning above stands on the frozen law as it is.
- **[decision]** Bruno asked for travelling shockwaves (a big blast's front reaching far things later). Added to Plan 022 as phase 22.2b (weight 10, taken from 22.5 and 22.6): pending fronts held in the world, a frozen arrival-time curve, and the front's radius for the shock ring in 22.5.
- **[finding]** Suites run (scoped, through the queue): the wasm build and `pnpm typecheck`; `cargo test --release` for blast, blast_surfaces (new), aero_plate, aero_strip and aero_station (39 pass); `test/blast-scenes.test.ts` (new, passes). Worlds with no plate in a blast step as before, so no recording moves. The full suites have not run since; the next milestone-end run covers them.

## 2026-12-14: scope widened

- **[decision]** Bruno widened the milestone: yields from a vehicle up to a nuclear bomb, fuelled rockets that explode only in some crashes, craters in the ground, and blasts that work with the fracture work (Plan 032).
  - Phase 22.2b now also covers big yields. The positive-phase duration `t_d(Z)·W^(1/3)` spreads a node's impulse over the steps its push lasts. A nuclear blast is taken as half its yield in TNT, an **[assumption]**.
  - 22.3 now covers a burst or a blast: propellant TNT equivalence, times a mixing share by impact speed, with a spread hashed from step and part. It also covers chain explosions and tanks torn in flight.
  - New phase 22.3b covers craters: a cube-root crater law, removed material plus a rim, clipped to the 32 m patch.
  - New weights: 22.2b 12, 22.3 14, 22.3b 8, 22.4 4, 22.5 8, 22.6 9. The done phases are unchanged, and the total is 100.
  - Roadmap milestone 16 gains a crater check (now five checks, still 0%, so the overall percentage is unchanged), and checks 1 and 3 name the yield range and the burst-or-blast spread.
- **[decision]** The plan gained a *Destruction together* section, with a pointer line in Plan 032. Every target takes one impulse law, a front reaches each thing once, a blast counts toward a breakable solid's split threshold, and the host forwards blasts to the fracture experiment's per-site worlds until fracture lives in the main world.
- **[finding]** The pressure-held tank and implosion idea (Bruno's North Star) is scoped under *Later* and not scheduled.
  - Hull compartments with a live volume, breach detection, a load on each triangle, rope beams and yield already exist.
  - What is missing is a gas pressure for each compartment, pushing on the hull triangles, a leak on breach or vent, and a skin that is weak in compression. That is about one spike-sized phase.
