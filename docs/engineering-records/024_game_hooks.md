---
type: EngineeringRecord
title: Game hooks
description: Evidence and decisions for Plan 024 - event inventory, crash and splash events, the TypeScript event layer.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/024_game_hooks.md]
tags: [milestone-18, events, api, sound, effects]
---

# ER 024: Game hooks

Append-only. Newest section last.

## 2026-12-05

- **[finding]** The core's event kinds stop at 10 (joint broken). There is no impact-with-impulse event and no water-crossing event.
- **[decision]** Plan 024 drafted ahead of the milestone:
  - crash and splash events in the core, capped per step in fixed order;
  - a typed TypeScript layer that never allocates per step;
  - the full stream byte-equal on every thread count and in WebAssembly.
- **[decision]** External review taken: event caps apply in `finish_step` after the island merge, so they are the same on any thread count.

## 2026-12-07 - 24.0 event inventory

- **[result]** [Event inventory](../research/event-inventory.md): twelve kinds at ABI 39, their fields, raisers and order in a step. The plan's draft said contacts "starting and stopping"; only starting exists.
- **[decision]** New detail goes in side tables (`rc_impacts_ptr`, `rc_splashes_ptr`); the 24-byte event record stays as it is, its `index` the table row and `value` the size. Follow-up records were rejected: five records per crash. Kinds fixed: 13 impact, 14 splash, 15 contact ended; 16 flameout, 17 staged (Plan 021) and 18 explosion (Plan 022) reserved. 24.1 takes ABI 40.
- **[decision]** Place and vessels on every event come from the TypeScript layer (24.2) reading existing views, not from the core. World save (24.7) is weighted 20 and must keep `collide.touching` so a loaded world sends no false contact-began.
- **[finding]** Ground-contact impulse per node is recorded only while the stress estimate is on; craft contacts keep only the in-vessel sum. 24.1 needs an always-on, read-off-only per-pair sum. The event list has no cap today.
