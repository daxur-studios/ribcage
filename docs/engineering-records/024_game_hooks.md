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
