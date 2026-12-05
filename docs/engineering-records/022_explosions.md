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
