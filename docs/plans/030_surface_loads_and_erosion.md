---
type: Plan
title: Surface loads and erosion
description: Active - a generic distributed load on the ground for one step (position, footprint radius, force), summed without order effects, that compacts soft ground and erodes loose material separately, and reports removed material per 1 m tile so a consuming game can spawn debris. API agreed 2026-12-13; 30.1 done (package 0.18.0, ABI 53); 30.2 and 30.3 done (package 0.19.0, ABI 54); 30.4 done (package 0.19.1), 30.5 next.
timestamp: 2026-12-13T00:00:00.000Z
status: active
record: /docs/engineering-records/030_surface_loads_and_erosion.md
tags: [ground, terrain, erosion, game-hooks, api]
---

# Plan 030: Surface loads and erosion

**Status: active. The consuming game agreed the API on 2026-12-13 (notes folded in below); 30.1 done 2026-12-13 (package 0.18.0, ABI 53); 30.2 and 30.3 done 2026-12-13 (package 0.19.0, ABI 54); 30.4 done 2026-12-13 (package 0.19.1); 30.5 done 2026-12-13 (package 0.19.2); 30.6 done 2026-12-13 (package 0.19.4; 0.19.3 halved the cost first); 30.7 done 2026-12-13 (the craft page's Surface loads scene and its narrated video, no package change).** Evidence and decisions in [ER 030](/docs/engineering-records/030_surface_loads_and_erosion.md).

**TL;DR.**
- A consuming game computes rocket exhaust itself. It wants ribcage to own the ground's side: take a load on the ground each step, deform and erode it by material, and say how much material came loose and where.
- One new command, `CMD_SURFACE_LOAD`, puts a force spread over a disk on the ground for one step. It knows nothing of rockets, nozzles or rendering. Many loads may overlap. They are summed in integers, so the result never depends on the order they arrive in.
- Two ground changes stay apart: **compaction** (ground pressed down, no material lost; the existing rut law) and **removal** (loose material scoured off, reported as mass). A pressed rut never produces flying stones.
- After the step the host reads a table of removed material per 1 m tile (mass, place, throw direction) and the rectangle of patch vertices that changed. Ribcage spawns no debris; the game does.
- Only the fine ground patch (the flat deform grid, or the planet patch) changes. Loads elsewhere are accepted and change nothing.
- New: 4 commands, 1 event, 1 table, 5 material fields, a per-vertex `removed` array in the patch and in saves. One ABI bump and one package minor version.

## The request

A consuming game's own exhaust plan ("Proposed Ribcage work") asks for:

- a generic surface load each fixed step: position in the active physics frame, footprint radius, normal and tangential force in newtons;
- deterministic, recordable and independent of engine count, fuel and graphics quality;
- overlapping loads combined **before** any material threshold; two half loads must equal one full load, including across a pad boundary, on a slope and after a patch move; depth must never change with input order;
- compaction and erosion as separate rules, with removed material returned separately so the game can debit a site once and spawn a bounded share as collidable debris;
- start with direct loading and changed cells, then erosion; later, leaving and returning, save and load, a face seam.

The game keeps: thrust, nozzle pose, plume shape, shielding by its own parts (it applies those as ordinary node forces), fine dust, light, sound, vapour and what the player sees.

## What exists today

- `core/src/terrain.rs`: the flat height map with a material id per cell and an 8-row table (`surf_stiffness`, `surf_damping`, `surf_friction`, `surf_bearing`, `surf_max_depth`; row 0 is rock). The deform grid is 128 × 128 vertices at 0.25 m (32 m square) holding absolute heights; ground only goes down.
- Contacts on soft ground ask for **stamps** after the solve (`Terrain::contact_stamp`): above the bearing strength `q = bearing · (1 + z / 2r)`, every vertex in the footprint takes the lowest target asked of it (a commutative `min`), floored at `max_depth` below the base, at most `MAX_SINK_PER_STEP` (0.05 m) a step. `core/src/sim.rs` applies them once a step.
- `core/src/planet_ground.rs`: the same patch idea on a planet face (`PATCH_N` = 128, spacing `du`), moved with `CMD_MOVE_DEFORM_GRID` and re-anchored across a face seam with its dents (phase 20.6).
- The host reads heights with `rc_deform_grid_ptr` / `World.deformGrid()`. There is **no** command to write patch heights back, so a cleared site cannot be restored yet (the game's open question Q1).
- Nothing removes material, and nothing reports ground change.

## The proposed API

Numbers are **provisional**. Master ends at command 80, event 28, ABI 52 and package 0.17.0. The blast branch (Plan 022, not yet merged) used command 73 and ABI 51, both already taken on master, so it must renumber when it merges, most likely to command 81 and ABI 53. This plan takes the numbers after that. Whichever lands first takes the next free ones and the other renumbers. **The game should code against the TypeScript names, not raw numbers.**

### Frames and units

- Positions are in the world frame of the simulation, which is the game's active physics frame (after any rebase). Metres, newtons, kilograms, seconds, pascals.
- "Normal" is the ground's own normal under the load's centre, as the step starts (the current dented surface, so a crater wall tilts it). On flat ground that is the patch triangle's normal; on a planet the patch's tangent plane.
- A load lasts for **one step** only, like `CMD_ADD_FORCE`. Send it again every step it acts.

### Commands

**`CMD_SURFACE_LOAD` (82).** A force on the ground spread evenly over a disk.
- `f[0..3]` = centre (m). `f[3..6]` = the force the gas puts on the ground (N), world frame.
- `a` = footprint radius in **whole millimetres**, 1 to 1,000,000 (1 mm to 1 km). The record has only six numbers; an integer radius also keeps the footprint exact on every platform. `b` must be 0 (kept for later).
- Ribcage splits the force against the ground normal `n`: normal part `N = max(0, −F·n)` (pressing in; a part pulling away counts as zero), tangential part `T = F − (F·n) n` (kept whole).
- Rejected when a number is not finite, the radius is out of range, `b` is not 0, or there is no ground. **Result:** how many patch vertices it reaches (0 when it misses the patch, which is not an error).
- Does nothing to any node. Thrust reaction, and pressure on the craft's own parts or a shield, stay ordinary node forces the game sends.

**`CMD_SET_EROSION` (83).** The erosion columns of material row `a` (1 to 7; row 0 is rock and never erodes).
- `f[0]` loose depth (m): how much can be scoured before harder ground. 0 = never erodes (a pad).
- `f[1]` bulk density (kg/m³) of the loose layer as it lies.
- `f[2]` scour threshold `s_c` (Pa).
- `f[3]` erosion rate `k_e` (m per second per pascal above threshold).
- `f[4]` pressure share `κ` (no unit, 0 to 1): how much normal pressure counts as scour, so a straight-down jet with no net tangential force still erodes.
- Rejected for a row out of range or a number not finite or below zero, or `κ` above 1. A row never written does not erode. **Result:** 1.
- Compaction keeps the existing columns from `CMD_SET_SURFACE` (stiffness, damping, friction, bearing, max depth).

**`CMD_PATCH_COMPACTION` (84)** and **`CMD_PATCH_REMOVED` (85).** Restore a site.
- `a` = first patch vertex (`i + j · 128`), `b` = count 1 to 6, `f[0..b]` = compaction depths, or removed depths, in metres.
- The vertex height becomes `base − compaction − removed` at once, before the step.
- Rejected, nothing written, if there is no patch, the run goes past the last vertex, or a value is negative, not finite, or past its material's max depth (compaction) or loose depth (removed). **Result:** 1.
- Use after `CMD_SET_DEFORM_GRID` puts a fresh patch back over a site the game saved.

### Event, table and reads after a step

**`EVENT_GROUND_CHANGED` (29).** One per step in which any patch vertex moved, sent only on worlds where a surface load or erosion command has ever run (older scenes keep their event bytes). `index` = rows in this step's erosion table; `value` = total removed mass this step (kg). After the island events, the impacts and the splashes: the ground changes in the stamp pass, which runs after them.

**The erosion table** (`rc_erosion_count`, `rc_erosion_ptr`; 80-byte rows). One row per 1 m tile (4 × 4 patch vertices, tiles fixed to the patch's lattice) and material with mass above zero, in ascending `j`, then `i`, then material order:

| field | type | meaning |
| --- | --- | --- |
| `tile_i`, `tile_j` | u32 | tile in the patch as the step ended |
| `material` | u32 | material row |
| `vertices` | u32 | vertices that lost material |
| `mass` | f64 | kg removed this step (`volume · density`) |
| `volume` | f64 | m³ removed this step |
| `point` | 3 × f64 | mass-weighted place on the new surface, world frame |
| `throw` | 3 × f64 | unit direction of the summed tangential stress there, world frame; zero when it cancels (a valid row: the game throws it radially) |

Compaction never enters this table. The sum of `mass` over the rows equals the step's removed volume times density exactly as summed in the core (a test checks it).

**Changed region** (`rc_ground_changed`): the smallest rectangle of patch vertices `i0, j0, i1, j1` that moved this step, from loads, erosion and contact stamps alike, or empty. The game redraws only that part.

**Patch state**: `rc_deform_grid_ptr` (heights, as today), and new `rc_patch_removed_ptr` and `rc_patch_compaction_ptr` (one f64 per vertex each). Enough to save a site before the patch leaves it and restore it with the two commands above.

### TypeScript host

- `CommandBatch.surfaceLoad(centre: Vec3Like, force: Vec3Like, radiusMetres: number): number` (any `{ x, y, z }`). Takes the radius in metres, rounds it to whole millimetres for the record and rejects one out of range.
- `CommandBatch.setErosion(row, looseDepth, density, scourThreshold, erosionRate, pressureShare): number`.
- `CommandBatch.patchCompaction(first, values)` and `CommandBatch.patchRemoved(first, values)`. `World.restorePatch({ compaction, removed })` batches whole arrays, skipping zero runs.
- `World.erosion(): ErosionRow[]`, `World.groundChanged(): { i0, j0, i1, j1 } | null`, `World.groundPatch(): { heights, removed, compaction, …corner }`.
- `events.ts`: a `ground-changed` event carrying `{ mass, rows }`.
- `EROSION_PRESETS` in `src/surface.ts` beside the existing material rows: regolith, sand, soil, snow, mud, gravel, pad. Starting numbers only, tuned in 30.5.

### What happens in a step

1. Commands, including this step's loads, are checked and kept in a per-step list.
2. The step solves as today. Loads change no node.
3. After the solve, where stamps are applied today, for every load in **any** order and every patch vertex within its radius (measured in the ground's tangent plane at the load's centre; the nearest vertex when none is inside). `k` counts the footprint's lattice points **as if the patch went on forever**, so a footprint hanging over the patch edge puts only its own share on the vertices that remain and the rest of its force is lost, never piled onto the edge:
   - per-vertex normal stress `p += N / (k · A_v)` and scour stress `s += (|T| + κ N) / (k · A_v)`, where `k` is the load's vertex count and `A_v` the vertex's ground area (0.0625 m² on flat ground; the patch's own area on a planet). Dividing by `k · A_v`, not `πr²`, keeps each load's force exactly on the vertices it covers.
   - the tangential stress vector `τ += T / (k · A_v)` (only for the throw direction).
   - All four sums are **integers**: each share is rounded to whole millipascals (vector parts likewise) before it is added. Integer sums do not depend on order, so a permuted load list gives bit-identical ground.
4. **Compaction** uses the existing footing law per vertex with the summed `p` and a pressure-weighted footprint radius: above `bearing · (1 + z / 2r)`, the target is pressed to where it holds, `z* = 2r (p / bearing − 1)`, never deeper than `max_depth` below `base − removed`. The target joins the contact stamps' `min`, so loads and wheels share one sink limit per vertex per step. **A vertex that touches a hard cell** (any of the four patch cells around it rock, stiffness 0 or max depth 0, such as a pad) **never moves**, and its share is not handed to its neighbours: a footprint across a pad edge presses the soil side with the soil's own share only.
5. **Erosion** per vertex with loose material left: removed depth `Δe = min(k_e · max(0, s − s_c) · Δt, MAX_ERODE_PER_STEP, loose_depth − removed)`. `removed += Δe`, height drops by `Δe`. Mass `Δe · A_v · density` goes into its tile's row.
6. A parked island with a node over a load's footprint that changed the ground wakes with the new reason `WAKE_GROUND` (13), so a craft never hangs over ground that left (from 30.1 for compaction, 30.2 adds erosion). A sleeping segment needs no new trigger: it is a rigid body still under gravity, so it follows the ground down and the contact wake fires as before.
7. The event, the table and the changed rectangle are written. Contacts see the new ground next step.

**[assumption]** `MAX_ERODE_PER_STEP` = 0.01 m (60 cm/s), the same idea as the 0.05 m sink cap: one bad load cannot dig a well in a step. Checked in 30.5.

**Resolution.** The patch is 0.25 m. A footprint smaller than a cell lands on its nearest vertex and is spread over that vertex's area. The game's shares are 0.25 m or larger in practice. Loads outside the patch are accepted, change nothing and are not reported.

### Determinism, saves and the ABI

- Integer per-vertex sums (above), fixed vertex order, the core's own maths only (`+ − × ÷`, `sqrt`, `floor`). Same bits on 1, 2 and 8 threads and in WebAssembly.
- New state: per-vertex `removed` in `DeformGrid` and `PlanetPatch`, five erosion columns per material table (flat and planet), and a `load_ever` flag. Moving the patch moves `removed` with the heights; a face re-anchor carries it like the dents; a ground shift (rebase) leaves it alone.
- State hash: the new fields enter only once `load_ever` is set, so every committed recording replays to its hash.
- The per-step load list is scratch, empty between steps, so a save taken between steps holds no loads.
- Saves: the codec gains the new fields (save format changes). ABI and package minor version went up in 30.1 (ABI 53, 0.18.0) and again in 30.2 and 30.3 together (ABI 54, 0.19.0), when the erosion and restore commands and the patch depths joined the wire and the save; committed recordings get the new ABI header word as AGENTS.md says.

### Starting material numbers [assumption, tuned in 30.5]

| row | loose depth (m) | density (kg/m³) | threshold `s_c` (Pa) | rate `k_e` (m/s/Pa) | pressure share `κ` |
| --- | --- | --- | --- | --- | --- |
| regolith (lunar) | 0.30 | 1500 | 2 | 2.0e-6 | 0.3 |
| sand | 1.00 | 1600 | 5 | 1.0e-6 | 0.2 |
| soil | 0.20 | 1300 | 50 | 2.0e-7 | 0.1 |
| gravel | 0.30 | 1800 | 200 | 1.0e-7 | 0.1 |
| snow | 1.50 | 300 | 10 | 2.0e-6 | 0.2 |
| mud | 0.30 | 1700 | 100 | 5.0e-8 | 0.05 |
| pad (concrete) | 0 | — | — | — | — |

The pad is rock (row 0) or a hard row with loose depth 0: it takes loads and never changes. A row with soft compaction and loose depth 0 ruts but never throws material. 30.5 checks the regolith row against a stated band for a lunar-lander-sized load (of the order of a tonne scoured over a final descent; source and band written into the ER before tuning).

## Phases and acceptance

- [x] **30.0 Agree the API** (no code). Agreed 2026-12-13 with five notes (ER 030). The consuming game reads this plan and either agrees or asks for changes, each logged in the ER. Done when the owner says the API is agreed.

- [x] **30.1 Loads and compaction.** Done 2026-12-13: `core/tests/surface_load.rs` (14 tests) and `test/surface-load.test.ts`; 432 loads a step cost about 0.64 ms in WebAssembly (ER 030). Build with: Opus (integer sums, the split against the dented normal, sharing the stamp's sink limit).
  `CMD_SURFACE_LOAD`, the per-step list, integer accumulation, compaction through the stamp path on the flat grid and the planet patch, `load_ever`, the hash rule, `rc_ground_changed`, `EVENT_GROUND_CHANGED` (index 0 until erosion), `WAKE_GROUND` for parked craft, the TS `surfaceLoad`, `groundChanged` and event. ABI and package bump. A first WebAssembly timing of 432 loads a step.
  **Test:** two half loads at one place give the same ground as one full load within the rounding of one millipascal a load (a separate test from order), on flat sand, across a pad edge, on a 20° slope and after a `CMD_MOVE_DEFORM_GRID`; a load list in three orders gives bit-identical heights and hash (exact, no tolerance); a footprint half over the patch edge presses the edge no deeper than the same footprint wholly inside; a footprint across a pad edge leaves the pad and presses the soil as soil alone; a parked craft over a pressed footprint wakes; rock and a pad never change; a load below bearing changes nothing; loads off the patch return 0 and change nothing; a world with no load command hashes as before and every committed recording replays; same hash on 1, 2, 8 threads and in WebAssembly.
  Done when: loads press the ground the same way in any order.

- [x] **30.2 Erosion and the report.** Done 2026-12-13: `core/tests/surface_load.rs` (erosion tests) and `test/surface-load.test.ts`; one hash natively and in WebAssembly (ER 030). Build with: Opus.
  `CMD_SET_EROSION`, the `removed` array, the scour law and caps, the erosion table, `WAKE_GROUND`, the TS `setErosion`, `erosion()` and presets.
  **Test:** a load that only compacts (soft row, loose depth 0) writes no erosion row; a zero throw is a valid row; Σ row mass equals removed volume × density; erosion stops at loose depth; a straight-down load erodes only through `κ`; opposite tangential loads still erode (scour adds magnitudes) and their throw cancels to zero; permuted loads give bit-identical tables; a parked craft beside a scoured hole wakes when the ground under its foot drops; table and event bytes equal on 1, 2, 8 threads and in WebAssembly.
  Done when: removed material is reported once, apart from compaction.

- [x] **30.3 Leave, return and save.** Done 2026-12-13: restore bit for bit on the flat grid and the planet patch, across a face seam and through a save (ER 030). Build with: Sonnet.
  `CMD_PATCH_COMPACTION`, `CMD_PATCH_REMOVED`, `rc_patch_removed_ptr`, `rc_patch_compaction_ptr`, `World.groundPatch()`, `World.restorePatch()`, the save codec, `removed` through move, re-anchor and rebase.
  **Test:** scour a site, read the patch, move the patch away and back with a fresh patch, restore: heights and `removed` bit-identical to before; save mid-erosion, load, run 300 steps: same hash as without the save; a re-anchor across a face seam keeps `removed`; the save and package tests and every recording ABI header test pass.
  Done when: a cleared site survives leaving, returning and a save.

- [x] **30.4 Consumer notes and package.** Done 2026-12-13: the "Surface loads and erosion" section of `docs/research/consumer-api.md`, its sample type-checked by the packed-package test; `EROSION_PRESETS`, `setErosionRow` and `ErosionMaterial` exported from the entry; package 0.19.1 (ER 030). Build with: Sonnet.
  A section in the consumer guide: units, frames, one-step semantics, what the game owns, how to debit a site and spawn a bounded share of the table as debris, restore after a patch move. Package release notes.
  **Test:** the docs' code samples typecheck; `pnpm typecheck`.
  Done when: a game can use the API from the guide alone.

- [x] **30.5 Tune and cost.** Done 2026-12-13: every preset inside its bands (`core/tests/erosion_bands.rs`, ER 030); 432 loads of 2 m cost 10.4 ms natively and 10.9 ms in WebAssembly, about 20 times the 0.5 ms budget, with where the time goes in ER 030. Build with: Opus for the bands, Sonnet for the sweep.
  Per preset: a fixed scripted load (a disk descending from 10 m to 1 m over 20 s, and a fixed launch load for 5 s) over each material; state removed mass, crater depth and radius bands. Cost: 1, 12 and 432 loads of 2 m radius per step (432 = the game's worst fixture, 36 engines × 12 footprint samples), native and WebAssembly. **[assumption]** budget 0.5 ms per step natively for 432 such loads.
  **Test:** each material inside its stated bands; same scripts give the same hash; cost stated and against the budget.
  Done when: each ground erodes differently by stated numbers, at a stated cost.

- [x] **30.6 Ground pass cost.** Build with: Opus. Done 2026-12-13 (package 0.19.4; first pass 0.19.3). Budget agreed with the consuming game: 0.5 ms a physics step for the whole ground pass; 48 loads (4 engines × 12 samples) must meet it, 72 (6 engines) should, 432 (36 engines) must run, with any sample reduction keeping total force, its spread and replay, and never tied to graphics settings. Measured on the game's real footprints (12 samples of R/√12 under a plume of radius R): in WebAssembly, 4 vacuum engines (R 4.2 m, the largest) 0.24 ms, 6 engines 0.36 ms, 36 engines 1.74 ms; at sea level (R 2.07 m) 0.09, 0.13 and 0.83 ms. Every hash kept; no sample cap needed (ER 030).
  30.5 measured 432 loads of 2 m at 10.4 ms natively against the 0.5 ms budget (ER 030 has where the time goes). Keep each grid vertex's material and base height (rebuilt only when the grid moves or the terrain is set) instead of looking them up twice a vertex a step; sum in `i64` and count `k` in the footprint pass; then re-measure with `core/examples/surface_cost.rs` and `scripts/surface-cost.mjs`. Settle the budget with the owner: per 432 two-metre loads, or per engine.
  **Test:** `surface_load`, `erosion_bands` and `test/surface-load.test.ts` keep every hash; the recording replays that cross the ground pass; cost stated against the budget, native and WebAssembly.
  Done when: the cost is inside the agreed budget, or the gap and the remaining route are stated and agreed.

- [x] **30.7 Page scene and narrated video.** Build with: Sonnet. Done 2026-12-13: the craft page's "Surface loads" scene (`?scene=exhaust`, `src/surface-scene.ts`), its headless test, and a 75 s narrated video kept local (ER 030).
  A "Surface loads" scene: a scripted load disk lands on regolith, across a pad edge and on sand beside a parked craft; the page turns erosion rows into a bounded number of ordinary small nodes as debris; the changed rectangle redraws the ground. Narrated video (local Kokoro), kept local.
  Done when: seen on the page with a narrated video.

## Not in this plan

- Material piling up again (rims, berms, ejecta landing). Ground only goes down; the game's debris is ordinary nodes.
- Two distant sites at full resolution at once. One patch; the game saves and restores sites with 30.3.
- Heat, melting, fluid flow of the plume, dust, light, sound and vapour.
- Loads on craft parts: those are ordinary node forces.

## Roadmap

Proposed as a new milestone (26, "Surface loads and erosion") once the API is agreed: four checks (loads in any order give one ground; compaction and removal reported apart; a site survives leaving, returning and a save; seen on its page with a narrated video). The weight and the place in the order are set with the owner at 30.0; until then the roadmap's weights and percentages do not change.
