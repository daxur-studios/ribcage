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

## 2026-11-20 (phase 7.2)

The deformable grid and plastic sinking. ABI 16: `CMD_SET_DEFORM_GRID` (26) and `CMD_MOVE_DEFORM_GRID` (27), mirrored in `src/commands.ts`; the recording decoder reads ABI 2 to 16 (`test/recording.test.ts` updated: rejects 17, accepts 15). Tests: `core/tests/deform.rs` (13) and `test/deform.test.ts` (3, WebAssembly).

**Choices.**

- **The grid:** 128 × 128 absolute heights at 0.25 m (a 32 m square), with the base terrain's triangle split, so under rock-free ground it gives the same plane as the base until a vertex is dented. Placed by `CMD_SET_DEFORM_GRID` (`f[0..2]` = corner x, z): rejected without a terrain, for a number that is not finite, a corner off the 0.25 m lattice measured from the terrain's own corner, or a grid not wholly inside the terrain. A new `CMD_SET_TERRAIN` drops the grid.
- **`CMD_MOVE_DEFORM_GRID`** (`f[0..2]` = whole-cell shifts, each below 1e9): vertices still covered keep their height (a dent stays at its world place), uncovered ones are sampled from the base. Rejected for a fraction, a non-number, a grid that would leave the terrain or no grid.
- **Lookup:** inside the grid `surface_at` takes the plane from the grid's triangle (`plane_at` too); the material still comes from the base cell. Outside it nothing changed, so a world with no grid takes the old path.
- **The stamp runs after `copy_back`,** from the contacts' post-solve places. The solver now also sums each contact's normal impulse over the step (`contact_jn`, `beam_contact_jn`; output only, never fed back), so the solve is untouched.
- **Pressure and the rule.** `p = J_n / (Δt · A)` on `A = π · max(r, 0.05)²`. The plan's literal rule (target = bottom + bearing/k) caps the contact force at `bearing · A`, so a block above the bearing never reaches equilibrium and goes to the floor. So the bearing rises with embedment like a footing's: `q = bearing · (1 + z / (2 r_f))`, `z` = how far the sphere's bottom is below the base ground. If `p ≤ q` nothing happens; else the vertex target is `bottom + q / k_p`, which keeps the contact at the pressure `q` it yielded at. Loaded slowly the node stops where `p = q`, at `z* = 2 r_f (m g / (A · bearing) − 1)`.
- **Stamp order:** each vertex takes the minimum target asked of it over all stamps (a commutative `min` into a scratch array), then drops by at most 0.05 m per step toward it, floored at the base height there minus max depth. Which stamp came first cannot matter. Vertices within the footprint radius of the contact are the ones stamped (a footprint holding no vertex dents none, and one holding a single vertex dents that one).
- **Hash:** the grid (corner and every height) is mixed in only once a grid exists, so a world without one hashes as before.
- **Narrow nodes dig a spike.** A node narrower than one cell (0.1 m against 0.25 m) dents one vertex, and the pit's slopes tilt the contact normal, so the vertical force is a bit under the weight: a 200 kg node on mud sank 9% short of `z*` (0.102 m against 0.112 m). The stated-depth tests therefore use footprints wider than a cell (radius 0.4 m). Left as is: it is the grid's resolution, and a craft's feet are wider.

**Measurements** (`core/tests/deform.rs`, radius 0.4 m, loaded slowly over 30 s then held 15 s):

| ground | load | stated depth z* | measured | dent under it (z* minus the elastic `q/k`) |
|---|---|---|---|---|
| snow | 2000 kg | 0.7613 m | 0.7625 m (+0.2%) | 0.684 m |
| mud | 3000 kg | 0.3710 m | 0.3709 m (0.0%) | 0.312 m |
| sand | 10000 kg | 0.2409 m | 0.2431 m (+0.9%) | 0.204 m |

- Below the bearing (100 kg, radius 0.1 m, sand and mud) the grid is bit for bit untouched over 15 s. Lifted off and held 2 s clear, the dent is bit for bit unchanged. Rock, and a soft row with max depth zero, never change the grid (5000 kg dropped from 3 m).
- The floor holds: an overload of 1000 kg on snow and 3000 kg on sand never takes a vertex below the base minus max depth (sand reaches exactly 0.5 m). Snow's lowest vertex ends at 1.3 m, not the 1.5 m floor: the plane stays `q/k` above the node's bottom, and the node itself is held by the compliant spring below it, so it does not need the floor. No vertex ever drops more than 0.05 m in one step, and the limit is hit on a 20 t load.
- Moving by (8, −5) cells leaves 42 probes of the ground (the dent and flat parts) where they were within 1e-12 m (a different corner changes the rounding of the cell fraction by about 1e-16, not the dent), the uncovered strip is the base, and moving back restores the probes.
- The stamp order test applies 13 overlapping stamps forward, reversed and permuted, once and 20 more rounds: the terrains are equal (`==`) every time, and floor at 0.5 m holds for the 3 m request.
- A world with no grid hashes as before (`a_world_without_a_grid_hashes_without_the_section`), and a grid under rock moves every node identically (positions equal, hash differs by the section). Every golden replays. Same run twice gives the same hash natively and in WebAssembly.

**Does the stamp tame the 7.1 bounce? Yes, a lot.** A 100 kg node dropped from 2 m, radius 0.1 m, the same drop with the grid and without it:

| ground | rebound without grid (7.1) | restitution | rebound with grid | restitution (7.2) |
|---|---|---|---|---|
| rock | 0 m | 0 | 0 m | 0 |
| sand | 0.679 m | 0.58 | 0.026 m | 0.12 |
| mud | 0 m | 0 | 0 m | 0 |
| snow | 0.640 m | 0.57 | 0 m | 0 |

The impact presses far above any bearing (about 1 MPa against 20 and 150 kPa), so the plane is stamped down the same step it arrives and the elastic energy never comes back. Sand keeps a little (0.12) because its bearing is the highest. The 7.1 note that the bounce is "only the elastic part" holds. 7.3 re-checks the feel on the hopper and rover.
