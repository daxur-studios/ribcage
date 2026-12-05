---
type: EngineeringRecord
title: Engine leftovers
description: Evidence and decisions for Plan 025 - open phases of earlier plans, rails and time warp, world save.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/025_engine_leftovers.md]
tags: [milestone-19, cleanup, time-warp, rails, save]
---

# ER 025: Engine leftovers

Append-only. Newest section last.

## 2026-12-05

- **[finding]** Open phases elsewhere:
  - Plan 013: 13.7 (cost, guards and the demo).
  - Plan 015: the drawn error, and B3.
  - Plan 016: 16.2 (rest-overlap margin) and 16.4 (wrong-side guard).
- **[decision]** Plan 025 drafted ahead of the milestone:
  - Part A collects those phases.
  - Part B, rails with time warp and the world save, is a pre-plan: a design brief comes first, then the build phases are written. Following the roadmap's Later list, the orbit path stays in the host; the core packs, carries and unpacks.
- **[decision]** External review taken, reversing the earlier host-path choice: Kepler propagation moves into the core (universal variable, periapsis check, `CMD_STEP_WARP`); physics warp is several 1/60 s steps; the save covers every persistent field, checked by a field-list test. Roadmap Later line updated.
