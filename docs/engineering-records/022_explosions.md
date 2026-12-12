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
