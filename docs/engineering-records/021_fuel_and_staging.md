---
type: EngineeringRecord
title: Fuel and staging
description: Evidence and decisions for Plan 021 - fuel in the core, mass that leaves at the local velocity, decouplers through break groups.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/021_fuel_and_staging.md]
tags: [milestone-15, fuel, staging, decoupler, rockets]
---

# ER 021: Fuel and staging

Append-only. Newest section last.

## 2026-12-05

- **[finding]** `CMD_SET_INV_MASS` on a node of a sleeping body rebuilds the whole rigid group (`body_node_changed` detaches the node, refreshes the body and re-makes the group). Per-step fuel drain needs an in-place mass, centre and inertia update instead.
- **[decision]** Plan 021 drafted ahead of the milestone, at the owner's request to plan everything possible now:
  - fuel in the core (tanks, feeds, flow by throttle), with mass leaving at the local velocity;
  - decouplers fired through a break group, with an explicit stated separation push;
  - the staging list in the craft file.

  Phase 21.0 re-reads the code when the milestone starts.
- **[decision]** External review taken: fuel drains before thrust, and a body is refreshed once per step after all feeds.

## 2026-12-09 - 21.0 re-read and ABI

- **[finding]** The plan's four facts still hold at ABI 41:
  - `CMD_SET_INV_MASS` (6) calls `segment_mass_changed` and then `body_node_changed`, which detaches the node and calls `make_rigid` on the whole group again.
  - Thrust is still plain force from tail and head at the step's start positions (`thrust.rs`, `apply_thrust` in `sim.rs` before the islands).
  - Break groups (37, 38) and `CMD_BREAK_BEAM` (18) exist.
  - The craft file has 17 part types at version 2 (`CRAFT_VERSION`).
- **[finding]** The in-place body update the plan asks for already exists as `refresh_body`. It recomputes mass, centre and inertia from the riders, keeps `ω`, and sets `V' = V + ω × (c' − c)`, so every rider keeps its velocity. That is exactly "mass leaves at the local velocity". It is O(nodes) per body, so it can be called once per changed body per step and does not need `make_rigid`. A drained rider changes only `inv_mass`; its offset is taken again by the refresh.
- **[decision]** Numbers. Commands: `CMD_ADD_TANK` = 54 and `CMD_ADD_FEED` = 55 in 21.1 (ABI 42, package 0.7.0), then `CMD_FIRE_DECOUPLER` = 56 in 21.3 (ABI 43, package 0.8.0). Events: `EVENT_FLAMEOUT` = 16 and `EVENT_STAGED` = 17, already reserved in `event.rs`. A world with no tank, feed or decoupler hashes as it does today, so no committed recording's hash moves; only their ABI field does, as in 24.1 and 24.7. Fuel and feeds go into the world save (`save.rs` fails to build until they do).
- **[decision]** 2026-12-09, numbers changed. The characters branch (Plan 028, not yet merged) already took commands 54 to 56, ABI 42 and package 0.7.0. Fuel takes the next free numbers so neither branch has to renumber on merge: `CMD_ADD_TANK` = 57, `CMD_ADD_FEED` = 58 and `CMD_SET_FUEL` = 59 (a valve or refuel, which the sleeping-tank check needs), ABI 43, package 0.8.0. `CMD_FIRE_DECOUPLER` becomes 60 in 21.3, with ABI 44. Events 16 and 17 are unchanged.
- **[decision]** A tank node's fuel-free mass is taken when it joins: its mass then, minus its share of the fuel held then. The host sets full masses as it already does, and only adds shares. Mass leaves at the node's own velocity. Thrust is already the force that pushes the craft, so a mass drop changes no velocity, and kinetic energy can only fall. The drain runs first in the step, before the sleep and park passes, so the step's thrust acts on the new mass. A feed that cannot get its whole draw burns what is left, and pushes that step at the share it got. Its throttle goes to zero after the thrust, and `EVENT_FLAMEOUT` carries that share as its value.
- **[result]** Phase 21.1: `core/src/fuel.rs`, the drain in `begin_step`, fuel in the state hash (only once a tank or feed exists) and in the world save. `core/tests/fuel.rs` has 9 tests, 0.01 s:
  - 75 kg at 7.5 kg/s empties in exactly 600 steps and flames out at step 601 with share 0. The head ends on its 20 kg dry mass.
  - 100 kg at 10 kg/s flames out at step 600 or 601 with a part share.
  - Feeds draw their tanks in list order.
  - A clamped column burning 100 kg in 5 s never rises above the kinetic energy peak of its first second. Its ringing dies away until the flameout at step 300, whose thrust cut is a new load.
  - A body with two burning tanks is refreshed once a step, not once per tank, and keeps its slot.
  - A valve dumping 6 kg from an asleep body keeps the slot, wakes nothing, and refreshes once. Its new momentum equals the new masses times the old point velocities to 1e-12, and its spin is unchanged.
  - Bad records are refused and leave the hash unchanged. A saved and loaded fuelled world runs on to the same hashes and events. A world without fuel is untouched.
- **[result]** On the TypeScript side: `addTank`, `addTankNodes`, `addFeed` and `setFuel` on the command batch, `EVENT_FLAMEOUT`, and `World.tankFuel`. `test/fuel.test.ts` runs the rocket through WebAssembly. The version-table row is 0.8.0 / 43. The 43 committed recordings had their ABI field moved from 41 to 43; their hashes are unchanged.
- **[result]** 21.1 gate, 2026-12-09:
  - Passed: wasm build, `test/fuel.test.ts`, the package and version tests, typecheck, and the whole release Rust suite.
  - TypeScript suite: 871 of 883 pass.
    - `recording.test.ts` still named ABI 41 as the newest; now fixed, so 43 is the newest and 44 the refused one.
    - The debug-view budget and the estimate cost missed under load. Run alone they pass.
    - The site check on `collision-browser.test.ts` fails because of an earlier edit (Plan 027, 23.5), not this phase.
- **[decision]** 2026-12-09: characters (Plan 028) reached master after fuel, through a merge on its own branch, and took ABI 44 and package 0.9.0. The decoupler phase (21.3) therefore takes ABI 45 and package 0.10.0; `CMD_FIRE_DECOUPLER` stays 60. The combined gate passed: the release Rust suite in full. The TypeScript suite fails only on the known checks: the debug-view budget under load, C4 on `collision-browser.test.ts`, and the K7 far todo results.
- **[result]** Phase 21.2: `fuelTallRocket` turns the tall rocket's five tank parts into five tanks, holding 60% of their own nodes' mass and shared by node mass, all feeding the engine. `runRocketBurn` burns 2 s on the clamp, then frees the clamp ring with air off, until the flameout 12 s in. `test/rising-acceleration.test.ts`, 1.3 s, compares the change of the vessel's centre-of-mass velocity over half a second with the mean of thrust along the engine line over that step's mass, plus gravity:
  - At t+1, 3, 5, 7 and 9 s the measured upward acceleration is 15.76, 17.75, 20.08, 22.85 and 26.17 m/s², at most 0.001% off. The plan's limit is 0.5%.
  - The mass falls from 6204 to 4392 kg over those times. The pad burn takes exactly its flow. No beam breaks.
