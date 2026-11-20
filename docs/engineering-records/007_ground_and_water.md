---
type: EngineeringRecord
title: Ground and water
description: Decisions, findings and verification evidence for milestone 7.
timestamp: 2026-11-20T12:00:00.000Z
plans: [/docs/plans/007_ground_and_water.md]
tags: [milestone-7, terrain, soil, deformation, water, buoyancy, flooding, sleeping]
---

# ER 007: Ground and water

Entries start with phase 7.1. The planning decisions and the chosen numbers are in [Plan 007](/docs/plans/007_ground_and_water.md), section "Settled before building".

## 2026-11-20 (phase 7.1)

Surface types and compliant contact. ABI 15: `CMD_SET_SURFACE` (24) and `CMD_SURFACE_CELLS` (25), mirrored in `src/commands.ts`, with the table rows in `src/surface.ts`; the recording decoder reads ABI 2 to 15.

**Choices.**

- **The table lives in `Terrain`** (`surf_stiffness`, `surf_damping`, `surf_friction`, `surf_bearing`, `surf_max_depth`, eight rows each, and `cell_material` beside `heights`, cell `i + j·(nx − 1)`). `CMD_SET_TERRAIN` resets the table and every cell to rock. Row 0 is rock and cannot be written; a row never written has stiffness zero and so also acts as rock. A point outside the grid takes the nearest cell, as the heights do.
- **`CMD_SET_SURFACE`:** `a` = row 1 to 7, `f` = `k_p` (above zero), `c_p`, friction, bearing, max depth (none negative, all finite). Rejected without a terrain.
- **`CMD_SURFACE_CELLS` packs 96 ids per record:** `a` = first cell, `b` = count (1 to 96), each of the six numbers holds 16 ids as base-8 digits, least significant first (whole numbers below 8^16 = 2^48, so exact in f64 and in JavaScript). A row of the landing field's grid fits in a few records instead of one per six cells.
- **The surface hash section** (the eight rows and every cell id) exists only once a surface command has run, so a world without one hashes as before.
- **Contact records the material with the plane**, from the same `locate` call at the step's start (`Terrain::surface_at`); `plane_at` keeps its arithmetic. The island copies the table's stiffness, damping and friction per row; rock's friction row is the terrain's own value, so the friction arithmetic on rock is unchanged.
- **Compliant branch: Macklin's damped XPBD form, not the plan's denominator.** `α = 1/(k h²)`, `γ = c/(k h)`, `Δλ_n = (d + γ (d − d0)) / ((1 + γ) w + α)`, pushed only when above zero (ground does not pull). The plan's `(w + α)` denominator lets the damping term grow without bound: on mud at 4 substeps `γ = c_p/(k_p h) ≈ 24`, and the push would overshoot the overlap many times over. With `(1 + γ) w` the push never exceeds the overlap. Stiffness zero takes the hard branch first, untouched.
- **No recovery on soft ground**, as planned: a soft contact rests at `m g / k` below the surface (exact in this form: the substep's push equals the gravity drop when `d = g h² + m g / k` before the push).

**Measurements** (`core/tests/surface.rs`, `test/surface.test.ts`). A 100 kg node, radius 0.1 m (`A = 0.0314 m²`):

| ground | rest depth (m g / k) | measured | slide deceleration (μ g) | measured | drop from 2 m: rebound, restitution |
|---|---|---|---|---|---|
| rock | 0 | 0 | 7.848 | (3.2) | 0 m, 0 |
| sand | 6.245 mm | 6.245 mm | 5.3955 | 5.3955 | 0.679 m, 0.58 |
| mud | 31.23 mm | 31.23 mm | 2.9430 | 2.9430 | 0 m, 0 |
| snow | 62.45 mm | 62.45 mm | 1.4715 | 1.4715 | 0.640 m, 0.57 |

- Rest depth and sliding match to the printed digits (well inside the 2% bands).
- Restitution: mud stops a drop dead (`ζ ≈ 0.9`); sand and snow return about a third of the drop height. That is bouncy for real sand and snow, but it is only the elastic part: from 7.2 the plastic stamp lowers the ground under any contact pressing above its bearing (a 2 m drop does, many times over), which takes the impact's energy there. Table kept; 7.3 re-checks the feel on the hopper and rover.
- 60 s at rest, the braced cube (eight 100 kg nodes): the energy held (the world's own plus `½ k d²` per soft contact) never rises above its start on sand, mud or snow and ends at rest (fastest node below 2e-12 m/s). On rock it ends 0.011 J (1.2e-6 of it) above its start; that is the 3.2 hard contact, unchanged, so the band is 1e-5 relative.
- Substeps: the cube and the hopper dropped at 4 m/s use the same substeps per step on every ground as on rock. The hopper is compared with sleeping off: with it on, the hopper settles into soft ground and falls asleep earlier (4 substeps from step 175 on soft ground, still 19 on rock at 3 s), which is the sleep rule doing its job, not the substep rule.
- Rock is bit for bit: a world whose cells are all written rock through the commands moves exactly as one with no surface command (positions compared as bits over 300 steps of a sliding cube); only the hash's new section differs. Every golden replays to its hash.
- Same run twice gives the same hash natively (the cube on each soft ground) and in WebAssembly (the hopper on each).
- `test/fixtures/plane-circuit.rcrd` stays as recorded at ABI 14: the circuit test now compares every byte but the header's ABI field (and requires the fixture's ABI not to be newer), which is the decoder's own promise that older recordings mean the same thing.
