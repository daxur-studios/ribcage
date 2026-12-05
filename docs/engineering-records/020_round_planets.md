---
type: EngineeringRecord
title: Round planets
description: Evidence and decisions for Plan 020 - gravity toward a planet centre, round ground, sleep on a sphere, round water and air.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/020_round_planets.md]
tags: [milestone-20, gravity, planets, sleep, ground, water, air]
---

# ER 020: Round planets

Append-only. Newest section last.

## 2026-12-05

- **[finding]** `gravity_at(_pos)` is a free function with no access to the world, so it cannot read a planet. A planet has to reach it through the island settings, and through `wire.rs`'s task bytes for pool workers.
- **[finding]** The ground is looked up by `(x, z)` in `contact.rs`, `sleep.rs` and `wheel.rs`. Rigid bodies take gravity at their centre (`body.rs`), which on a 100 m planet is off by about 3° and 10% across a 10 m craft.
- **[finding]** `CMD_SET_MOVE` plus `CMD_MOVE_VESSEL` already rotate a vessel, so the host can stand a craft on any point of a sphere with no new command.
- **[decision]** Brief written by Opus on Plan 019's default (Q2) after the owner asked to plan everything possible now: [round-planets design brief](/docs/research/round-planets-design-brief.md). The decisions are:
  - D1: local origin, with the planet centre as a world point.
  - D2: inverse-square gravity by `CMD_SET_PLANET`, flat bits unchanged.
  - D3: rigid-body gravity summed over the riders.
  - D4: no new sleep rule.
  - D5: a cube sphere of radial heights with gnomonic face coordinates, plus a fine patch.
  - D6 and D7: round still sea and altitude-based air.
  - D9: radii 100 m to 1,000 km, with a 250 m page planet.

  Plan 020 is drafted from the brief.
- **[decision]** External review taken (brief, "Review changes"): curved radial surface, parked tier with joints, no sleep ungrounded on a planet, three-axis shift, south-pole fix, seam overhang and corner ownership, buoyancy per compartment, one active site. Phases reordered: sleep proven on an exact sphere (20.3) before ground height (20.4); `wire.rs`, thread and WebAssembly checks move into 20.1. The review's cost figures are estimates, measured in 20.7.
