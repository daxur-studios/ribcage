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

## 2026-11-20 (phase 7.3)

Ruts, craters and the feel of each ground. Headless scenes in `src/ground-scenes.ts`, tests in `test/ground-scenes.test.ts` (12, WebAssembly). No new command kind, so the ABI stays 16.

**Added.** Two read-only exports so the host can read the grid: `rc_deform_grid_ptr` and `rc_deform_grid_corner` (`core/src/ffi.rs`), `Core.deformGrid` and `World.deformGrid` (a copy of the 128 × 128 heights and the corner, or null). The scenes turn it into a dent map (how far each vertex is below the base terrain). Every scene lays the same terrain, one material on every cell (none for rock) and the grid over the whole 32 m field (corner = the terrain's corner, so nothing needs moving).

**Tuning (table change, logged).** The first guess of the bearings (sand 150, mud 40, snow 20 kPa) never yielded under the rover: its 340 kg chassis and four 30 kg wheels press 40 to 70 kPa per rim node, so sand and mud left no rut, and mud ran faster than snow. Only the bearing column was changed; stiffness, damping, friction and max depth are as planned.

| ground | bearing before | bearing now |
|---|---|---|
| sand | 150 kPa | 50 kPa |
| mud | 40 kPa | 14 kPa |
| snow | 20 kPa | 15 kPa |

Mud at 17 to 18 kPa gave a gappy rut (the pressure hovers at the bearing and some stations never yield); 14 kPa gives a continuous one. 7.2's tests state their own numbers, not the table's, and all pass unchanged. The 7.1 and 7.2 figures above were measured with the old bearings: the drop restitution of 7.2 (sand 0.12) was with 150 kPa and will be a little lower now; not re-measured.

**The rover** (`ROVER_PARAMS`, 20 m, rotor speed 2 rad/s, settle 3 s, drive 25 s, rest 10 s; sinkage is the mean chassis height over the last 10 s of the drive below the rock run's):

| ground | sinkage | speed (last 10 s) | rut depth, mean (least station) | trouble |
|---|---|---|---|---|
| rock | 0 | 0.795 m/s | none | 0 |
| sand | 0.027 m | 0.789 m/s | 0.02 m (0.015) | 0 |
| snow | 0.165 m | 0.726 m/s | 0.10 m (0.071) | 0 |
| mud | 0.176 m | 0.664 m/s | 0.18 m (0.090) | 0 |

Ranks as planned (sand's lead over rock is small, 0.006 m/s, but the run is deterministic). Bands in the test: speed rock 0.75 to 0.85, sand 0.74 to 0.80, snow 0.68 to 0.77, mud 0.60 to 0.70; sinkage sand 0.01 to 0.06, mud and snow 0.10 to 0.25 and within 0.03 of each other; mean rut sand 0.01 to 0.06, mud 0.10 to 0.30, snow 0.05 to 0.20, least station above 5 mm in both tracks. Ruts are the same 10 s later: no vertex rises (the ground never recovers). Fastest node about 1.7 m/s. About 0.4 ms per step.

**The hard landing** (4.8's hop script on the landing field, all of it covered with the material):

| ground | legs lost | deepest foot | crater under each foot (leg 0 to 3) |
|---|---|---|---|
| rock | 2 (legs 0 and 3) | 0 | none |
| sand | 1 (leg 0) | 0.52 m | 0.50, 0.29, 0.17, 0.40 m |
| mud | 1 (leg 0) | 0.49 m | 1.00, 0.28, 0.20, 0.42 m |
| snow | 1 (leg 0) | 1.14 m | 0.67, 0.45, 0.38, 0.60 m |

Fewer legs lost on soft ground, as expected. The craters are deep because the hopper's feet are 0.05 m nodes (16 of them, under 8e-3 m² each): even at rest the craft presses about 360 kPa per foot node and sinks 0.14 m into sand and 0.49 m into snow. That is the footprint rule (`A = π · max(r, 0.05)²`) and the 0.25 m grid, as logged in 7.2, not a table problem. Mud's crater under leg 0 hits the 1.0 m floor and sand's 0.5 m (the foot node itself is 0.02 m below at most, held by the compliant spring). Bands: every foot sank and left a crater above 0.1 m, no vertex below its floor, no foot more than 0.1 m below it, no freeze, fastest node under 100 m/s (it reaches 19 m/s).

**The sideways push.** The hopper stands on the pad, settles 3 s, and a speed-holding push (0.5 m/s, a proportional and a summed term, 40 kN cap) shoves its 16 foot nodes along the bisector of legs 0 and 1 until its body has moved 3 m, then 5 s rest. The shove is at the feet: pushed at the tank it tips the craft over on every ground, rock included, and a fixed force either sticks (6 to 8 kN, the feet plow) or runs away at 10 m/s (10 kN and over) once it breaks free. The direction is worked out from the craft's own feet, so legs 0 and 3 share one trench and legs 1 and 2 the other, 3.4 m apart. Snow: both trenches continuous, 0.31 to 0.50 m deep, nothing between them (under 2 cm); the same on sand (0.12 to 0.19 m) and mud (0.36 to 0.54 m); rock leaves none. Fastest node 2.1 m/s on snow and mud. Yields: the hopper's own legs yield 8 beams just standing on snow (feet half a metre down); logged, not banded.

**Verified.** `cargo test`, `pnpm typecheck` and `pnpm test` pass (327 tests, 325 pass, the rest skipped); the committed goldens replay, including in the new test file; the same script on snow gives the same hash twice for the rover, the hop and the push.

**Left for later.** The hopper's feet are too narrow for the 0.25 m grid and soft ground: craters are far deeper than a real foot pad would leave. A wider foot pad on the hopper (a craft change, not a table change) would make the landing scenes tamer; 7.10 may want it before the demo.

## 2026-11-20 (phase 7.4)

The water surface. `core/src/water.rs`: `CMD_SET_WATER` (28: level, density, clears the waves) and `CMD_ADD_WAVE` (29: direction, wavelength, amplitude, steepness; the result is the wave's index), up to four Gerstner waves, height, normal and orbital velocity at a place and depth (`rc_water_sample`). Mirrored in `src/water.ts` and `src/commands.ts` (`setWater`, `addWave`). Nothing acts on nodes. ABI 17; the recording decoder reads ABI 2 to 17 (`test/recording.test.ts`: rejects 18, accepts 16 and 17). Tests: `core/tests/water.rs` (9) and `test/water.test.ts` (4, WebAssembly).

**Change from the plan: three Newton steps, not three fixed-point passes.** A fixed-point pass contracts the error by at most the summed `Q k A` (`S`). On the four reference waves (wavelengths 20, 35, 60, 100 m, directions 0, 0.7, 1.9, 3.0 rad, steepness 1) at the refusal limit `S = 0.9` plain fixed point left 0.18 m after 3 passes, 84 mm after 4, 24 mm after 6 and 1.8 mm after 10. Stopped and asked; Bruno chose Newton with the same count. Each step uses the exact 2 by 2 Jacobian `I - Σ Q k A (d dᵀ) cos θ`, which is invertible whenever `S < 1`. Fixed count, no branch on convergence. A plain pass first and Newton after was worse (2.9 mm at three steps), so it is pure Newton.

| Reference waves, 5 steps x 625 places | 3 Newton steps | 4 Newton steps |
| --- | --- | --- |
| S = 0.9 (limit) | 0.43 mm | 1.3e-8 m |
| S = 0.6 | 1.0e-6 m | 8e-14 m |
| S = 0.3 | 1.3e-11 m | 1.2e-14 m |
| four waves all along +x, S = 0.9 | 4.1 mm | not measured |

Error is against a brute-force reference: 400 plain fixed-point passes with the standard library's sin and cos (independent of the core's own). So the 1 mm target holds on the reference waves, with a thin margin at the limit (0.43 of 1 mm); with every wave aligned at the limit the error is 4.1 mm, asserted under 5 mm, not 1 mm. A fourth step costs one more sin and cos per wave if 7.5 needs it near the limit.

**Choices.**
- Folding refusal uses the sum `Σ Q k A ≤ 0.9`, the exact bound on the Jacobian, not the plan's `Q k A · count` (same for equal waves). Exactly 0.9 is allowed.
- Period snap: `P = round(2π / √(g k) / Δt)` steps, `ω = 2π / (P Δt)`, phase `ω · (step mod P) · Δt`; a wave whose natural period rounds outside 2 to 2^24 steps is refused. The surface repeats bit for bit after the least common period (tested, 3 offsets).
- Depth is metres below the local surface; zero or less uses the surface motion (factor 1). Velocity at one wavelength down is `e^(-2π)` of the surface's, to 1e-12.
- A negative density, a non-finite number, a zero direction, a wavelength at or below zero and a negative amplitude or steepness are refused; a wave before any water is refused. A refusal leaves the water untouched (tested).
- Hash: level, density, wave count and each wave's numbers enter both hashes only once `CMD_SET_WATER` has run, so a world with no water hashes as before and the goldens replay.
- `rc_water_sample` returns NaN height, an upward normal and zero velocity with no water.
- The mirror uses `Math.sin`, `Math.cos` and `Math.exp`; core and mirror agree to 1e-12 on height, normal and velocity at S = 0.3, 0.6 and 0.9 (tested through WebAssembly).

**Left for later.** 7.5 asks for the water at node places each step; at three Newton steps this is six sin and cos pairs per wave per node (cheap), but the aligned-wave 4 mm error may matter for a hull near the limit. The reference waves (in the tests and here) are the ones to use there too.

## 2026-11-20 (phase 7.5)

Hull triangles and buoyancy. `core/src/hull.rs`: `CMD_ADD_COMPARTMENT` (31, `f[0]` is the rest volume) and `CMD_ADD_HULL_TRI` (30: nodes `a` and `b` in the record, the third node in `f[0]` and the compartment in `f[1]`, `-1` for none, because the TypeScript writer keeps `reserved` at 0). Triangles keep the generation of their three nodes, so a triangle on a replaced node is inert. The pass `hull::apply_buoyancy` runs in `step_inner` after the air and before `take_forces`, in ascending triangle order, through `add_env_force`. Mirrored in `src/commands.ts` (`addHullTri`, `addCompartment`, `NO_COMPARTMENT`). ABI 18; the recording decoder reads ABI 2 to 18. The hull enters both hashes only once a compartment or triangle exists, so every golden replays unchanged. Tests: `core/tests/hull.rs` (14) and `test/hull.test.ts` (7, WebAssembly).

**The method.** For each compartment triangle: sample the water at its centroid (height and up normal, three Newton steps), take each corner's depth along that normal, clip to depth above zero (Sutherland-Hodgman, at most four corners, fanned into at most two pieces), and give each piece `F = -rho g d_c S` with `d_c` the mean corner depth and `S` the outward vector area. The force is shared to the three nodes by the barycentric weights of the piece centroid. Depth is linear over a flat piece, so the force is the exact pressure integral on flat water; the torque is exact to the piece's own pressure variation.

**Measured.**
- Closed cube (12 triangles, centrally symmetric), fully under, six orientations: lift error 7.8e-16 of `rho g V`, sideways force 9e-16, torque 1e-15 of weight times half-side. Half under: lift is `rho g V / 2` to 1e-9. Hand values for the clip (one, two, three corners under) hold to 1e-9. A centrally symmetric triangulation is what makes the torque vanish; the tank's fan caps are not symmetric.
- Free sealed tank (12-gon prism, radius 2 m, height 2 m, mass for a 0.5 m draft), dropped 0.1 m high and 3 degrees off upright, light drag per node: draft 0.50001 m after 10 s and unchanged to 50 s (target 1%), tilt 0.0084 degrees at 8 s and 0.0001 degrees at 50 s. It rights itself, so the fan caps' torque error does no harm.
- Stiffness bound `k_b = rho g A_n`, `A_n` one sixth of the area of every compartment triangle the node is in: worst `sqrt(k_b / m) dt` is 0.166 for the test tank, 0.172 for the hopper and 0.298 for the tall rocket, against the budget 0.5. Nothing was loosened.
- Closure: the hopper has 2 compartments and 122 triangles, the tall rocket 6 and 346; each compartment closes and its volume matches the stated one far inside 2%. A deleted triangle, a reversed one and a volume 3% off are each refused; 1% off passes.
- Sleeping tank on a pad: asleep at step 59; the water then jumps 0.5 m in one step (3.2 node weights of lift on one node, which the force-jump rule would have turned into a wake); no wake in the next 300 steps.

**What the three Newton steps cost buoyancy** (12-gon tank half under, 3 steps against 40; error as a fraction of the displaced weight; torque of that times the radius):

| Waves | Force | Torque |
| --- | --- | --- |
| reference directions, S = 0.6 | 6.7e-7 | not recorded |
| reference directions, S = 0.9 (limit) | 4.1e-5 | 6.0e-6 |
| four waves all along +x, S = 0.9 | 1.7e-2 | 3.9e-3 |

On the reference waves it does not matter. With every wave aligned at the fold limit the surface is off by 4.1 mm and the net force by 1.7% of the displaced weight; the test holds it under 2%. A fourth step would bring that to the level of the reference case; not added because no scene reaches that field. Say so if one should (7.6 may).

**Choices.**
- Open shells give no buoyancy: the engine's bell has compartment `-1` and fills with water.
- Hull emission is opt-in: `compileCraft(batch, craft, { hull: true })`. Sending it always changed every recorded command stream, so the goldens would hash differently. Water scenes turn it on. The closure check runs at assembly either way.
- The volume sent to the core is the one the triangles enclose; the generator's stated volume is only the check.
- Depth is measured along the water's normal, not straight down.
- The truss has no hull.

**Verified.** `cargo test` passes; `pnpm typecheck` passes; `pnpm test` runs 338 tests, 333 pass, 2 skipped; the three headless-browser page tests in `test/browser.test.ts` fail in this shell for the same environmental reason as before (the page prints no hash). Goldens replay.

**Left for later.** Flooding (7.8) will scale a compartment's force by `1 - flooded`. Drag and the stability of the explicit water are 7.6. The craft page and `src/craft-page.ts` do not yet send hulls. Torque quality of the fan caps is covered only by the upright-settling test.

## 2026-11-21 (phase 7.6)

Water drag and the stability of explicit water. `core/src/aero.rs`: each element has a wetted fraction `f` (the share of its nodes' depth below the local surface); air acts on `1 - f`, water on `f`, with water's density 1025, sound speed 1480 m/s and no base drag, against the velocity relative to the orbital velocity of the waves at the element. `apply_water_drag` runs after `apply_buoyancy`, in ascending element order, through `add_env_force`. The impulse cap is `|F| dt <= m_e |u| / 2` (`m_e` the element's reduced mass); each capped element adds one to `water_drag_capped` (reset each step, not hashed). No new command and no ABI change: ABI 18, recording decoder untouched; no new hashed state, so every golden replays unchanged. TypeScript: `waterDragRate(part)` in `src/parts/aero.ts` (`rho_w * 15 m/s * C A * dt / m_e`, C A the element's largest face: station `max(C_A A_front, eta C_dc A_plan)`, strip `a(0) S`, plate `1.2 A`) is reported in the part budget and never refused, because the core caps it. Hopper 10.11, tall rocket 1.36. Tests: `core/tests/water_drag.rs` (6, plus `#[ignore]` reports), one new test in `test/hull.test.ts`.

**What pumped, measured before any fix.** A sealed 12-gon tank (7.5's) plucked in heave, no drag: explicit buoyancy grows the heave 48.7, 57.6 and 63.6 times in 30 s at 8, 16 and 32 forced substeps; with drag it holds a limit cycle of about 0.2 m peak to peak. More substeps do not help: the gain is from reading depth at the start of the step. A light tank held 16 m under and released left the water at 302 m/s; at 64 m it sank and kept accelerating. The deep load cancels over the closed hull only at the read instant; with lag, a tumbling light hull gets a net torque that grows with depth.

**Fixes, in the plan's order, and what each cost.**
- Lower stiffness margin (candidate 1): not needed. The 0.5 margin is confirmed and kept; forcing 8 substeps (rate above 0.5) gains energy everywhere below, so the bound is a real limit.
- Buoyancy from predicted positions (candidate 2), chosen: depth is read at `x + v lead dt`, `BUOYANCY_LEAD = 1.0`. The step determinant is `1 + w^2 h^2 (1 - c - lead)`, so lead 1 damps by about `w dt / 4`, 1.8% of critical for the tank. That stands in for radiation damping, which the model lacks. Heave ratio over 30 s: lead 0.5 gives 0.567, 0.752 and 0.868 (neutral, still rings 3.2 cm at 60 s with drag); lead 1 gives 0.0129, 0.0074 and 0.0079. Cost: no extra pass, one multiply per corner.
- Not in the list, needed for depth: each closed compartment has the uniform pressure `rho g d_ref` taken off, with `d_ref` its shallowest corner depth (0 if any corner is dry). A uniform pressure on a closed surface has no net force or torque, so this changes nothing exactly and removes the large cancelling loads that lag turns into spin. Closure is |sum of vector areas| <= 1e-9 of the total area; a compartment with a dead triangle or one that is not closed keeps the full pressure (so 7.5's open-shell test is unchanged). Cost: a second pass over triangles and two per-compartment arrays; deep water no longer squeezes a hull (crush at depth is not modelled in this milestone). After it, release from 16 m exits at 57.9 m/s against an ideal 59.4, and from 64 m at 117.4 against 118.7: losses only.
- Per-node water damping (candidate 3): not needed.
- Also fixed: 7.5 shared each piece's force by the barycentric weight of its centroid, which leaked a yaw torque on a still tank. Corner `j` now gets `(sum d + d_j) / (4 sum d)`, the centre of pressure, so still-water buoyancy is exactly the gradient of `rho g int d dV`.

**Measured after the fixes** (rule substeps unless stated; "rise" is the largest energy rise over the running minimum, energy counting kinetic, gravity, the hydrostatic potential and the beams).

| Case | Result |
| --- | --- |
| Heave pluck 0.1 m, 60 s | E0 602.6 J; worst rise 0; last 2 s heave 0.71 mm; capped 0 |
| Heave pluck 0.3 m, 60 s | E0 5427 J; worst rise 0; last 2 s heave 1.1 mm |
| Drop from 1 m | entry 3.4 m/s; draft 0.50003 m (7.5's 0.5); heave 1.34 mm; capped 0 |
| Drop from 20 m | entry 19.3 m/s; deepest bottom 2.44 m under; draft 0.49925 m; heave 1.77 mm; capped 0; no freeze or clamp |

The lightest budget node: a light tank of node mass 1.851 kg, element reduced mass 29.6 kg, water drag rate 4.89 at 15 m/s.

| Entry speed | E0 | Rise | Capped (element-steps) | Broken |
| --- | --- | --- | --- | --- |
| 15 m/s | 3.55e3 J | 8.6e-4 J | 2 | 0 |
| 60 m/s | 5.35e4 J | 8.4e-4 J | 22 | 0 |
| 100 m/s | 1.48e5 J | 8.5e-5 J | 48 | 0 |
| 150 m/s | 3.33e5 J | 0 | 80 | 0 |

Every run floats at a draft of 0.0409 m with |vy| at or below 1e-9 m/s. Onset against forced substeps: 16 gives rises of 0.1 to 0.16 J (1e-6 of E0), 8 gives about 17 J at every speed, so the onset is below the budget's substeps. Lead 0 for comparison: 18 to 45 J at the rule's substeps and 486 J at 8. Buoyancy alone (no drag) gives 0 at 16 and at the rule's substeps and 203 J at 8. Deep holds (released from 4 to 64 m): rises of 10 to 28 J, all in the first steps (the start transient of a held body), and 2.9e3 J at 8 substeps.

**The stated range.** Water adds no energy from rest to 150 m/s entry, 1.5 times the highest speed the plan asked for, and at any depth tried, at the budget's substeps (buoyancy rate at most 0.5). The cap keeps drag rates up to about 49 stable (the light node's rate at 150 m/s); past it the cap holds the force and counts it. The budget's buoyancy bound is the limit that matters, and `waterDragRate` is reported so a part can see how hard it leans on the cap.

**Tests.** The heave energy never rises over 60 s and decays below 1e-3 of E0 with the last 2 s under 5 mm; the dropped tank (1 m and 20 m) comes to its draft within 1% at rest without freeze or clamp; the lightest node at 100 m/s enters, slows and floats with rise under 1e-6 of E0 and 48 capped; a station towed through still water at three velocities matches the station formula with water's density within 1e-9 relative; an element half wet feels half the air formula plus half the water formula within 1e-9; two runs give the same hash; the goldens replay.

**Verified.** `cargo test --release` passes, goldens included; `pnpm typecheck` passes; `pnpm test` 337 pass, 0 fail. In the full run, the headless-browser "hard pull" test in `test/plane-browser.test.ts` hit its 300 s timeout under load; run alone it passes in 82 s and ends on the wing-snap hash.

**Left for later.** Flooding (7.8) still scales a compartment's force by `1 - flooded`; a breached compartment already keeps full pressure, so flooding needs no change to the subtraction. Per-triangle water drag and slamming stay in the later passes. The craft page does not yet draw water drag.

## 2026-11-21 (phase 7.7)

- **[action]** 7.7 done at ABI 18, with no new command. In `core/src/sleep.rs`, a hull-triangle corner node below the water surface (`water.sample` at its x, z for the step) counts as grounded for the 6.7 flight rule. So a craft afloat is never in flight, and entering water clears the latch. `World::sleep_afloat_nodes` lists those nodes. A per-segment `afloat` count is kept for reading and is not hashed. The flight pass's early return now also needs "no water was ever set", so a world without water does no extra work and its bits are unchanged. In TypeScript, `FlightOptions.hull` (default false) passes hull triangles through `prepareFlight`, so every earlier flight compiles to the same bytes. The goldens replay, and the recordings are byte-identical.
- **[action]** Tests are in `core/tests/afloat.rs` (4 raft cases) and `test/afloat.test.ts` (2 hopper cases). The timing script is `scripts/climb-timing.mjs`. Its raw output stays in the gitignored `artifacts/`.
- **[decision]** **The raft.** It has four sealed pontoon tanks (8 sides, radius 1 m, height 1.2 m, 1000 kg each) at (±2.5, ±2.5). Each tank is its own segment in a tree with parents [none, 0, 0, 1]. Each seam joins every node pair across it, and each tank has one body station. The beam yield is 1e-4. At 2e-5 the still-water reading was 0.277, over the 0.25 sleep level, so the stiffer seam is what makes it a sleepable raft; this is not a tuning of the rule. The reference sea is the four Gerstner waves of 7.4 at 0.3 of the folding limit.
- **[finding]** **Still water.** All four tanks sleep at step 60 with no wake in 20 s. The raft is one body for 1140 of 1200 steps. The worst reading is 0.056, and the heave equals the rest draft, 0.25507 m.
- **[finding]** **The reference waves, 60 s.** The tanks sleep at steps 187 to 197 with no wake, and the raft is one body for the remaining 3403 steps. The worst live reading is 0.248, and the worst asleep reading is 0.144. The live run heaves 1.057 m RMS and rolls 0.061 rad RMS. From step 600, asleep differs from live by 0.0027 m RMS in heave and 0.00029 rad RMS in roll. The test bands are 0.01 m and 0.001 rad, and the test also requires the motion to be large (over 0.5 m and 0.02 rad), so riding the waves is real. **Nothing afloat is kept awake by waves alone.**
- **[finding]** **Splashdown asleep, vacuum, tilted 15°, from 12 m.** The raft is asleep at step 59 and has no wake at any point. The seams read at most 0.031 asleep on entry: water is no contact, buoyancy is no host force, and a symmetric splash puts little load across the seams. While rigid it bounces briefly out of the water, then ends asleep and afloat at its draft. With the default air (no `CMD_SET_AIR`), the same fall is in flight (q over 50 Pa): nothing sleeps on the way down, the latch clears in the water, and it sleeps at step 245 with no wake.
- **[finding]** **The default air makes any falling craft with aero elements "in flight".** `aero_dynamic_pressure` reads the world's default air, so a free fall past about 9 m/s is in flight without any air command. Tests that want sleep in free fall set a vacuum (`CMD_SET_AIR` with rho0 = 0).
- **[finding]** **The hopper (hull on) released 20 m over 15 m of water above the pad, 60 s.**
  - Vacuum: all eight sleepable segments are asleep before entry. On entry (step 121) the tank wakes by its estimate (reading 1.23), and five neighbours wake with it, each once. Nothing wakes before the water, and nothing wakes by contact, force or flight at any point.
  - Afloat it rocks and drifts (the pod moves 2 m sideways over 30 s). Segments that sleep early in that motion are woken again by the estimate: 17 settling wakes, the last at step 2003 (33 s). There are none after that, through 7200 steps.
  - Through air it is in flight for 71 steps, the latch is clear afloat, nothing sleeps before entry, and there are 6 settling wakes, the last at step 752.
  - Every switch keeps momentum and spin within 7e-16.
- **[finding]** **The hopper's legs stay live afloat on their own load.** The legs hang in the water at 27 to 35% of yield, over the 25% sleep level, so they never sleep. On the pad they read 19.4%. A leg at or over the 30% wake level keeps waking the tank, its sleeping neighbour, by the existing neighbour rule. At the end five segments in vacuum and three in air are asleep. The test asserts the rule rather than a count:
  - every segment under the sleep level is asleep, except segments 4 and 5, which never sleep in this run, and the tank when a leg is at the wake level;
  - no wake of any kind from 40 s on.
  This is standing load in still water, not waves. A later craft with stiffer or buoyant legs would sleep whole.
- **[decision]** **"Wakes once" is asserted on entry, each segment at most once at the entry step.** The settling wakes that follow are logged, not asserted away. They are the estimate correctly seeing changing load (readings 1.33 and 1.49 on the tank and a leg) while the hopper rolls. A sleep rule that waits longer before sleeping would cut them, but no threshold in `sleep.rs` is tuned in this milestone.
- **[finding]** **The climbing rocket.** The tall rocket of 5.11 (147 nodes, 17 segments) stands 10 s, then runs at full thrust for 60 s. Node/WebAssembly, fastest of 3, per 10 s window:

  | run | standing | climbing (each 10 s window) |
  | --- | --- | --- |
  | free, sleeping | 11.0 substeps, 0.689 ms, 6.1 asleep, 1.10 sleeps/s | 11.0 substeps, 0.934 to 0.943 ms, 0 asleep, 0 sleeps/s; one flight wake of the 6 asleep (1.10 wakes/s in the first window), in flight 93% then 100% |
  | free, all live | 11.0, 0.903 ms | 11.0, 0.885 to 0.893 ms |
  | clamped, sleeping (6.13's stack) | 6.0 / 11, 0.307 ms, 12.2 asleep | 4.7 then 4.0 substeps, 0.212 then 0.119 ms, 15 of 17 asleep; 1.50 sleeps/s and 1.50 wakes/s in the first thrust window, then 0 |
  | clamped, all live | 11.0, 0.989 ms | 11.0, 0.986 to 1.003 ms |

  - The rocket tops out at about 8.4 km near 55 s. With no guidance it then tips and loses height under thrust.
  - Flying with sleeping on costs about 5% more than all-live (0.94 against 0.89 ms): the estimate and sleep checks run but can sleep nothing.
  - The free rocket on the pad sleeps less than on the clamp (6.1 against 12.2 segments). It stands on its engine, not on a pin.
- **[decision]** **Recommendation: keep the 6.7 in-flight rule.** A climb pays the all-live cost, 7.8 times the clamped stack and about 6% of a 60 Hz frame for this rocket. That is affordable for one craft. Releasing barely loaded segments in flight waits until a scene with several craft in flight is over budget. The cheap first step then is to skip the sleep checks on a vessel in flight, which wins back the 5%. No rule is changed in this phase.
- **[verified]** `cargo test --release` passes, goldens included. `pnpm typecheck` passes. `pnpm test` gives 342 tests with 341 passing. The headless-browser "scripted hop" test timed out at 60 s while `cargo test` ran at the same time; run alone, it passes. 5.9's equivalence test and 6.7's flight tests pass.

## 2026-11-21 (phase 7.8)

- **[decision]** **Edge beams travel as beam index plus one in `f[2..5]` of `CMD_ADD_HULL_TRI`.** Zero, which every earlier recording has there, means "no beam", so ABI 3 to 18 recordings decode and replay unchanged. The TypeScript `compileHull` finds the lowest-numbered beam between each pair of nodes; a missing one sends none. The core refuses a beam that is not an alive slot, a negative number or a fraction.
- **[decision]** **The hash gains a section only when some triangle declares an edge beam.** Then it mixes each triangle's edge slots and generations, and per compartment the opened flag and the flooded fraction. Worlds without edges, and the goldens, hash as before. A test runs the same raft with and without declared edges and gets identical positions and velocities to the last bit, with different hashes.
- **[decision]** **Order in a step:** the breach test runs after the break pass (after `copy_back`), the flood update after the islands and the deform stamp. A triangle is breached when any edge beam is not alive or its generation changed. A compartment opens on the first step that has one, never closes, and emits `EVENT_COMPARTMENT_BREACHED` (8; `index` the compartment, `value` the opening area in m2), once, in ascending compartment order.
- **[decision]** **Flooding.** `flooded += 0.6 A sqrt(2 g d) dt / V`, capped at 1, never falling. `A` is the area of the compartment's live triangles that have a broken edge; `d` is the depth of their area-weighted centroid below the surface at the step just taken. Nothing happens when `d <= 0`, so a breach above the water waits. A compartment's buoyancy is scaled by `1 - flooded`; at 1 it is skipped. An unflooded compartment takes the old multiplication, so it is bit-identical (asserted beside a half-flooded and a fully flooded neighbour). The water that floods in adds no mass: only the lost lift is modelled.
- **[finding]** Orifice time at fixed depth (two pinned tanks, 1.5 m under, 1.53 m2 opening, V 11.31 m3): expected 2.2707 s, measured 2.2833 s, +0.56%, inside the 5% target.
- **[finding]** **Angle band.** Two tied tanks of 2000 kg, one breached at the keel: it fills in 9.1 s, the hull sinks to 1.7 m below the surface and hangs on end with the breached tank down, heel 89.3 to 90.0 degrees over the last 10 s (89.6 mean); asserted 80 to 90. A flooded tank gives no lift, so the dry one can only carry the hull from straight above. My first guess of 5 to 60 degrees was wrong for this geometry. With both breached both fill and the hull sinks past 100 m in 60 s.
- **[finding]** A wall breach on a floating hull is above the waterline here (draft 0.17 m of a 1 m tank), so it does not flood. The "above the waterline" test uses it, and raising the sea over it starts the flood. The below-the-line tests breach the floor edge.
- **[decision]** `rc_compartment_flooded` and `World.compartmentFlooded` read the fraction (ABI 19). The recording decoder reads ABI 2 to 19.
- **[open]** The roadmap check "float on waves with buoyancy and drag, and a breached hull floods" stays unticked: the plan puts it in 7.9, the raft on waves.
- **[verified]** `cargo test --release` passes, goldens included, with 9 new tests in `core/tests/flood.rs`.


## 2026-11-21 (phase 7.9)

- **[decision]** **No truss frame: the four tanks are welded wall to wall, and the pod sits on one tank's end ring.** The plan's frame is a part the library does not have, and a truss would add mass and joints for nothing the tests judge. Each tank is a flat octagonal tube (radius 0.6 m, length 1.8 m, two rings), so the raft is a row four tanks wide. `test/fixtures/raft.craft.json`: 61 nodes, 302 beams, 3000 kg (tanks 670, 700, 700 and 730 kg, the pod 200 kg), inside the budgets. A tank length of 2.4 m was tried first and did not sink with three holed (the surviving tank and pod still displaced about 3.0 t); 1.8 m leaves about 2.4 t, so three holed sinks.
- **[decision]** **The assembler joins a patch that faces outward on the child as well as on the parent.** A child's port is its own attachment port, and the old patch join only handled a child patch facing inward (a leg mount). A tank wall faces outward, so two tanks side by side could not be joined. When the child patch faces away from the child's centre, the child is turned half way round about the joint (`frameMove`, tube axes kept parallel) and the four nodes are welded with the quad paired the other way (`swap = [1, 0, 3, 2]`). An in-plane patch is refused (`patch-shape`). The inward path is the old code, so the hopper, rover, plane and goldens come out the same: `weak-bridge`, `tower-collapse`, `hard-landing`, `hard-landing-rigid` and `plane-circuit` replay unchanged. Test in `test/assemble.test.ts`: three tanks welded in a row (node count three tanks less two welds of four, no overlap, a row three octagons wide, same direction) and a bad join refused. An Opus subagent was asked first; its answer was this change, kept backward compatible.
- **[decision]** **Tank and pod take an optional `turn` (whole ring steps).** With `turn` 3 (22.5°) an octagon has a flat facing +x (patch `side-0-7`) and one facing -x (`side-0-3`), so the walls meet flat. Default 0 gives identical bits, so the existing craft files and goldens are untouched. Both are in the craft-file schema.
- **[decision]** **The scenes start the craft on the surface.** The four reference waves are in phase at step 0, a crest of up to 2.5 m at `SEA` 0.3, and the raft placed for level water started buried in it and was thrown up at 5.7 m/s. `atSurface` lifts the root by the surface height under the craft's centre. A breach is `CMD_BREAK_BEAM` on a keel beam of a tank (a wall edge of a floating tank is above the waterline and does not flood, 7.8).
- **[decision]** **A yaw-free attitude.** My first tilt (the angle of the line between tank groups, `atan2`) read 180° once the raft had turned about the vertical, which it does in waves. Roll is now the elevation of the tank 0 to tank 3 line, pitch the elevation of the tank 1 to pod line, and tilt the angle of the raft's up (their normal) from vertical, 0 to pi, so a capsize past a quarter turn still shows.
- **[finding]** **Still water.** Draft 0.4546 m against the analytic 0.4545 m (test band 0.44 to 0.47 m); tilt at most 0.016 rad, no drift, fastest node 0.19 m/s.
- **[finding]** **The reference waves, 120 s** (`SEA` 0.3: the 100 m wave is 1.19 m high; wave RMS 1.02 m). After the first 10 s: heave RMS 1.048 m against the waves' 1.022 m, ratio 1.025 (band 0.95 to 1.1); the centre rides 0.013 to 0.192 m above the surface under it (mean 0.116, band -0.05 to 0.3), correlation 1.000; tilt at most 0.25 rad (band 0.4). The raft drifts at most 15.2 m from where it was put (band 25 m), 8.1 m at the end, and turns about the vertical; it gains no speed, the fastest node over the run being 4.06 m/s. Nothing floods, freezes or yields. 0.15 ms per step in Node.
- **[finding]** **One tank holed.** In still water, tank 3 broken at step 0: it floods fully and lists -0.361 rad (20.7°) toward it (tilt 0.364 settled, 0.54 at most on the way), the centre at -0.18 m, drift 0.35 m. In the waves, holed at step 600: the mean roll after 60 s is -0.50 rad toward the hole, but it rolls hard: the tilt reaches 1.41 rad (81°) at step 1408 and 1.12 rad after the 60 s mark. It stays afloat, never goes past a quarter turn and never rolls more than 0.25 rad the other way. I assert tilt under pi/2; the margin is thin (1.41 against 1.571), so one tank holed is close to capsizing in this sea. The centre rides -0.24 m about the surface on average (lowest -0.65 m).
- **[finding]** **Three holed sinks.** Still: under -5 m by step 278 and at -158.9 m after 120 s. Waves (holed at step 600): -135.0 m. Flooded fractions are 1 for the three and 0 for tank 0 and the pod.
- **[finding]** **The pod's splashdown.** Released 300 m up with drag only, it enters at step 489 (8.2 s) at 68.5 m/s, the fastest any node goes (the clamp is 1000 m/s), and floats: its centre stays between 0.36 m under and level with the surface for the last 20 s. **Yield count 0**, because the pod is a never-live rigid body and cannot yield, so the entry load on its beams is not judged here. It floats **inverted**: its wide end, which led the fall, is above its narrow end at the end of the run. Nothing is asserted about that beyond floating; a pod meant to float upright would need ballast or another shape.
- **[finding]** **Recorded script.** `scripts/raft-recording.mjs` writes `test/fixtures/raft-breach.rcrd`: the raft in the reference waves for 60 s with tank 3 broken at step 600, 58188 bytes, final hash `0170f668ef89f186`, at most 11 substeps, 0.18 ms per step in Node. `core/tests/raft.rs` replays it natively to every checkpoint and the final hash, with no frozen node, no speed clamp, no water drag cap, no yield and only the scripted beam broken; `test/water-scenes.test.ts` re-records it in WebAssembly and gets the same bytes.
- **[open]** Whether the raft sleeps in the waves in these scenes was not measured (it sleeps as one body in 7.7's reference run); the scenes run with sleeping on and nothing here depends on it. A holed raft rolling to 81° in the reference sea deserves a look on the page (7.10) before the one-breach case is called comfortable.
- **[verified]** `cargo test --release` passes, goldens included, with the new `core/tests/raft.rs`. `pnpm typecheck` passes. `pnpm test` gives 352 tests with 350 passing and 2 skipped; on the first run the headless-browser "scripted hop" test printed no hash while the machine was busy, and it passes alone and on the rerun (the same load flake as logged in 7.7).

## 2026-11-21 (phase 7.10)

- **[decision]** **`water_drag_capped` is exposed as ABI 20** (`rc_water_drag_capped`, `World.waterDragCapped()`), so the status line can show it. The recording file format and the goldens are unchanged; the raft fixture was re-recorded only because the ABI number is part of it (`test/fixtures/raft-breach.rcrd`).
- **[decision]** **The shader's maths has a CPU copy.** `src/water-f32.ts` (`packSea`, `surfaceF32`) runs the three Newton steps and the wave sum with every operation rounded by `Math.fround`; `web/stage3d.ts` builds the water vertex shader from the same steps (TSL), a 160 m grid of 320 cells that follows the camera target snapped to 0.5 m, four wave slots (unused ones have no height or steepness). Wave phase is set per frame at the drawn step, fractional while playing.
- **[decision]** **Soft ground is its own mesh.** The 128 x 128 deform grid (0.25 m) is drawn as a mesh uploaded only when its heights changed, coloured by ground (sand, mud, snow) and darkened up to 50% where it sits below its corner height by 0.12 m; it hides the base terrain mesh while shown. Sea scenes with no ground hide the 2 x 2 stub terrain.
- **[decision]** **Scenes and hooks.** Buttons: Rover on mud (settle, drive, rest, then stops), Raft (afloat at the surface, sleeping on), Breach (holes tank 3 as the recorded scene does). URL hooks: `scene=mud|raft`, `ground=sand|mud|snow`, `breachat=N`; the status line adds flooded fractions per compartment and the drag cap count.
- **[finding]** **Mirror against the core.** The 32-bit surface height equals the core's within about 3e-6 m at the sample points on the reference sea (test bound 2e-5), normals within 1e-5.
- **[finding]** **Hashes.** In a headless browser the rover-on-mud scene ends on the hash `runRover(MUD)` gives in Node, and the raft breach scene on `0170f668ef89f186`, the recorded final hash; no page errors in either.
- **[finding]** **By eye.** The rut follows the wheels (two dark tracks behind the rover). The raft rides the waves; after the breach tank 3 reads 100% flooded, goes under the surface (seen through the water, drawn at 0.88 opacity) and the raft rolls toward it. **The 81° roll of a one-tank-holed raft in the reference sea looks plausible**: one of four tanks is lost, the 200 kg pod and heavy hub sit off centre and the waves are 2.5 m crests on a 3 m craft. There is no reference to measure it against, so this is a judgement, not a check; physics was not changed. The raft is still close to capsizing there (7.9 margin 1.41 against 1.571 rad).
- **[open]** The card's own sin/cos output is not read back by any test: Node shows the formula is right, and the picture looks right, but the GPU's rounding of sin/cos is not measured.
- **[verified]** `pnpm build:wasm`, `cargo test --release`, `pnpm typecheck` pass. `pnpm test` first run: one failure among 360 (a headless-browser test under load, the known flake); the rerun passed in full. Demo narrated with local Kokoro (4 clips, mean volume -26 dB, AAC stream present), kept local under `artifacts/videos/`.

## 2026-11-21 (phase 7.11)

- **[decision]** **No physics change.** The phase adds `core/examples/m7_share.rs` (native timing, a variant of `aero_share.rs` that also times buoyancy and water drag, with `--water0`, `--air0`, `--nosleep` and `--steps N`) and `scripts/m7-recordings.mjs` (records the rover on rock and mud, the hopper on sand and rock, and the free climbing rocket to a gitignored folder; the raft and the plane use their existing fixtures). Every replay with no flag ends on its recorded hash, so timing the passes changed nothing.
- **[finding]** **Timing, native release build, ms per step (each pass fastest of three runs, mean over the run):**

  | scene | nodes | beams | aero | hull tris | mean / max substeps | step | air | buoyancy | water drag |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | rover on rock (2280 steps) | 116 | 328 | 0 | 0 | 16.0 / 16 | 0.37 | - | - | - |
  | rover on mud | 116 | 328 | 0 | 0 | 16.0 / 16 | 0.41 | - | - | - |
  | hopper landing on rock (1320) | 123 | 612 | 10 | 0 | 18.6 / 19 | 1.28 | 0.002 | - | - |
  | hopper landing on sand | 123 | 612 | 10 | 0 | 18.6 / 19 | 1.43 | 0.002 | - | - |
  | raft in waves, one tank holed (3600) | 61 | 302 | 5 | 142 | 4.1 / 11 | 0.14 to 0.15 | 0.029 | 0.058 | 0.005 |
  | plane circuit (5999) | 103 | 458 | 24 | 0 | 20.0 / 20 | 1.1 to 1.3 | 0.005 | - | - |
  | climbing rocket, free (4200) | 147 | 808 | 17 | 0 | 11.0 / 11 | 1.13 | 0.004 | - | - |

  Run to run the step time moves by up to about 10% on this machine (the plane read 1.09 to 1.34 ms in three runs), so only larger differences mean anything.
- **[finding]** **Water passes.** On the raft, buoyancy plus drag take 0.063 ms of 0.15 ms (41% of a step) and the air pass, which also finds the wetted fractions, another 0.029 ms. Together that is about 0.09 ms of a 16.7 ms frame (0.5%). The raft is cheap because it sleeps in the waves (4.1 substeps on average); all live it costs 0.48 to 0.53 ms and the water passes are 12% of that.
- **[finding]** **Ground share, by difference.** The ground pass runs inside the island solve and the deform stamp after it, so it cannot be timed alone from outside the core. The same scene on soft ground against rock: rover on mud +0.04 ms (+10 to +14%, about 0.25% of a 60 Hz frame); hopper on sand +0.15 ms (+12%). The 128 x 128 deform grid's stamp and lookup are inside those figures, so the grid is well under any share worth a pass of its own.
- **[finding]** **The plane's ~17% (6.13) is the sleep state, not the loaded wings.** With sleeping on, the plane with air zero (`--air0`) costs 0.95 to 0.98 ms against 1.1 to 1.25 ms with air, the old gap. With air zero 5.3 of its segments are asleep on average; with air on, the in-flight rule keeps none asleep. Turn sleeping off for both and the gap is about 3% (1.11 to 1.13 ms against 1.14 ms). The cost is segments that can sleep once forces vanish, not an environment-force cost.
- **[finding]** **Water.** The raft with water density zero cannot be compared with sleeping on: with no buoyancy it falls and is a different run (11.0 substeps, 0.39 ms). With sleeping off in both, the raft costs 0.48 to 0.53 ms with water and 0.38 ms with density zero; the 0.1 ms is the buoyancy and drag passes (0.063 ms) plus the wetting inside the air pass. So the pattern does not show: nothing on any scene has an unexplained cost over 10% of a step, and no `[oracle-candidate]` is recorded.
- **[finding]** **Demo.** The milestone demo is six narrated segments (about 62 s): intro, the rover driving on mud, its ruts, the raft in the waves, the breach and the native numbers. One local Kokoro clip per segment (7.6 to 11.5 s, `af_heart`), each passed as the segment's `audio:`. Encoded HEVC with AAC mono; the audio stream is present and the mean volume is -22.7 dB (max -2.8 dB). Kept local under `artifacts/videos/`. The hopper's craters are not on the craft page, so the narration says they were measured headless.
- **[decision]** Milestone 7 is closed. Its three roadmap checks were ticked from 7.3, 7.9 and 7.10; 7.11 adds the numbers above and this section.

### What milestone 8 should know

- **Contact materials and the stamp under threads.** Soft contact reads the material of the terrain cell under a node and writes its stamp into one shared deform grid. The stamp takes the deepest dent, so it does not depend on order, and it must stay deterministic when islands solve on worker threads: keep contact order inside an island fixed and apply the stamps after the islands join in ascending node order, or give each island its own copy of the cells it touches and merge by the same maximum. Nothing in the core takes a lock today.
- **Body-against-body contact on soft ground.** Soft ground is a compliant spring and damper per contact with bearing capacity, against the ground only. A craft resting on another craft that rests on sand puts two kinds of contact in one island, and milestone 8's node-against-hull contact will be rigid. Their mix needs a stated rule for who takes the load (a stack on mud is the test), and the stamp should come from the node that touches the ground, not through the upper craft.
- **Water on colliding craft.** Buoyancy and drag are per node and per hull triangle, applied before the islands, with no knowledge of other craft. Two hulls in the same water each get their own lift, so nothing double counts, but a craft inside another's compartment (a docked pod) would get lift for volume already displaced. Compartment flooding keys on a named edge beam breaking, so a collision that tears a hull must go through the same break pass.
- **The wetted air cost.** The air pass includes the wetting of elements for water (0.03 ms on the raft); do not count it as air cost alone when budgeting many craft.
- **Sleep with many craft.** A craft in flight never sleeps and costs what all live costs (about 1.1 ms for the climbing rocket, about 7% of a frame). Several craft in flight will cost that each; the sleep rule is the first thing to revisit if the benchmark is over budget.
- **Numbers to beat.** Native, per step: rover 0.4 ms, hopper 1.3 to 1.5 ms, plane 1.1 to 1.3 ms, free rocket 1.1 ms, raft 0.15 ms asleep and 0.5 ms live.

### Later passes (carried from the plan)

- Soil that piles up: rims round craters, berms beside ruts, flow back; compaction that stiffens snow.
- Slamming and dynamic pressure on hulls; planing hulls; per-triangle water drag.
- Sloshing and a free surface inside a compartment; draining a compartment above water.
- Currents and wind-driven waves set by the host; shallow-water waves near shore.
- Splashes, wakes, spray and dust (milestone 9, visual only).
- Left open from 7.9 and 7.10: a one-holed raft rolls to 81 degrees in the reference sea and the pod floats inverted; the card's own sin and cos output is not read back by a test.

## Spinning cylinders

- **[decision]** 2026-12-20. Reuse the moving frame. The instantaneous sea lives only during the step. Positive depth is outward, pressure uses the inward normal at each compartment and the surface centrifugal acceleration. Wetted stations see wall-relative flow. Flooding, cooling, splash direction and afloat checks read the same geometry. See the [consumer guide](../research/consumer-api.md#water-inside-a-spinning-cylinder).
- **[scope]** A uniform channel uses one face of the valley virtual pipe rule at 30 Hz, with fixed depth and replenishment. No changing bed, waves, variable spin, feedback from hull displacement or worker path. Keep flow speed with the host state. No save or recording byte layout changes.
- **[verification]** Release Wasm, package and web builds, typecheck and [cylinder-water](../../test/cylinder-water.test.ts), cylinder-wind, valley-river, station, water, water-scenes, heat, game-hooks, recording, package-version and world-save passed. Native release water, water_drag, hull, flood, raft, moving_frame, world_save, game_hooks, heat, sleep, planet and weather passed. All 59 recordings matched after using the planet reader to restore omitted terrain in compressed fixtures. The opposite-wall float stayed up, moved with either sign of current and resumed from the saved frame. Full suites and individual cylinder damage and cooling cases remain unchecked.

## 2026-12-26 · 7.3 rover speeds after the hinge correction

- **[finding]** In a release WebAssembly build of `27ac9d9c`, changing only the drive pivot back to the old pair of endpoints in `turn_joint` lowered mud speed from 0.714556 to 0.695422 m/s. The reference band predates the hinge correction in `d454d9b9` (ER 014). Current speeds in m/s are rock 0.794581, sand 0.789326, snow 0.729839 and mud 0.714556.
- **[decision]** Narrow the mud band from 0.60–0.70 to 0.71–0.72 m/s. Keep the four-way ranking, require snow to lead mud by over 0.01 m/s and check full drive distance too (17.519 vs 17.391 m). No material or physics change.
- **[verification]** Compared all four `runRover` results before and after 31.4, excluding only elapsed host time. Every position, dent map and final hash matched. The ground scenes passed including sinkage, rut continuity, landings, pushes and five recording replays.

## Rocking decks on a planet

- **[finding]** 2026-12-27. A consuming game drew a ship's deck as a planet mesh and uploaded a tilted copy every step. Contact knows where such a mesh is but not that it turns, so friction let craft creep: a four-legged lander 11 m off the middle of a deck rocking 0.54° slid 0.20 m in two minutes at a friction of 0.85, and every upload woke it.
- **[decision]** Ride with the deck instead, as inside a spinning cylinder. `Frame` now accepts a planet. The planet keeps its own gravity and `residual` adds to it. The host holds the deck still and uploads it once. Flat worlds are unchanged bit for bit.
- **[verification]** The same lander holds within 1 mm for a minute at 0.85 and slides at 0.004, below the 0.01 the slope needs. With a frame at rest a planet world hashes the same as an ordinary step. Release moving_frame, planet, planet_ground, planet_drive, planet_mesh and planet_threads passed, with typecheck and the package build.
- **[finding]** A 147 t rigid rocket, mass 28 m up on four small feet, still walked 0.4 mm/s under a steady lean of half a degree. Four times the friction passes changed nothing. Friction tips a tall body, so a foot sinks a micrometre each substep. Split recovery then digs it out by turning the body, which swings the feet sideways, and moves the start pose too, so friction never saw that slide.
- **[decision]** With parking on, a body's corners take the recovery's slide back first, within `mu` times their push, on every pose the recovery moved. What that spends is taken from the substep's ordinary friction. Bodies outside parking and loose nodes are unchanged.
- **[verification]** The recorded rocket crept 0.04 mm in 30 s instead of 12 mm. `a_tall_rigid_rocket_does_not_walk_under_a_steady_lean` fails on the old solver (0.43 mm in 10 s, limit 0.1 mm) and still slides when grip is below what the lean needs.
- **[scope]** A changing motion still wakes parked craft each step. Resting through gentle rocking needs a rule for how large a change matters.
- **[action]** 2026-12-28. Re-recorded what this moves: the pinned hash in `character-blast.test.ts` and the tapes `planet-hop-vacuum`, `planet-hop-air` and `planet-coast-hit`. The scenes behave as before. Both hops land whole and park, and the blast costs the robot its arms and leaves the cat unhurt. Every saved planet tape gives one hash on 1, 2 and 8 threads.
- **[verification]** On the merge with local dev, the affected Rust tests (`flight_g6` included), all timing tests and the TypeScript groups pass, except four failures this branch did not cause: `character-scenes` crash and the 10× `valley-village`, which also fail on plain dev, and two edited-file checks in `site.test.ts`.
