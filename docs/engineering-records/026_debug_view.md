---
type: EngineeringRecord
title: Debug view
description: Evidence and decisions for Plan 026 - the core debug writer, the Three.js debug adapter, its cost and its page.
timestamp: 2026-12-06T12:00:00.000Z
plans: [/docs/plans/026_debug_view.md]
tags: [milestone-22, debug, rendering, api, three]
---

# ER 026: Debug view

Append-only. Newest section last.

## 2026-12-06 (plan drafted)

- **[decision]** Debug view becomes its own milestone 22, weight 4, worked straight after milestone 20 (owner). Reason: the debug parts that exist are page wiring only (stress colours, contact arrows, `FxRig.debugLines`); a game has no API for them, and colliders, joints, sleep, islands and forces cannot be seen at all. Doing it early lets the Tiny planet page and every later milestone show what the physics sees.
- **[decision]** The core writes only what the host cannot read (collider radii, contacts, joint frames and limits, sleep tier, islands, forces, gravity, ground patch) into one reused f32 buffer chosen by a category bitmask, after the step and outside island solves. Mask 0 writes nothing, and no mask changes the hash.
