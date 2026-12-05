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
