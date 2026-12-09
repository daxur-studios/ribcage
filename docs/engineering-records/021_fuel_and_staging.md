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
