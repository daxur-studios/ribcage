---
type: Plan
title: Ground and water
description: Milestone 7 - rock, sand, mud and snow as surface types with compliant contact and a bearing strength, a deformable height grid that keeps ruts and craters, Gerstner waves, buoyancy per hull triangle, water drag through the aero element functions with water's density and a bounded rate, an afloat rule for sleeping, and compartments that flood when their hull breaks.
timestamp: 2026-11-20T12:00:00.000Z
status: done
record: /docs/engineering-records/007_ground_and_water.md
tags: [milestone-7, terrain, soil, deformation, water, buoyancy, flooding, sleeping]
---

# Plan 007: Ground and water

Evidence: [ER 007](/docs/engineering-records/007_ground_and_water.md). Design: the [spec](/docs/research/node-beam-engine-design-spec.md) (Environment: terrain, water; Collision stage 1), the [core layout rules](/docs/research/core-data-layout.md) (binding: rules 3, 4, 5, 7, 8 and the determinism list above all), and what milestone 6 left ([ER 006](/docs/engineering-records/006_aerodynamics.md), section "2026-11-19 (phase 6.13)": "What milestone 7 should know").

**What this milestone adds.** The world under the craft stops being one hard sheet. Each terrain cell has a surface type (rock, sand, mud, snow) with its own stiffness, damping, friction and bearing strength; soft ground resists with a force that grows with depth and speed, so things sink in. Where a node presses harder than the bearing strength, a deformable height grid near the action is lowered and stays lowered: ruts, skid trenches, craters. Water is an analytic sum of Gerstner waves. Buoyancy acts per hull triangle from the depth under the local wave surface; drag in water reuses the milestone 6 element functions with water's density and the wave's orbital velocity. Sealed compartments flood when their hull beams break. A craft at rest afloat may sleep; a craft in flight still never does.

**Scope [assumption]:** still a test bed. Existing parts and craft (the hopper, the rover, the tall rocket, the plane), one new reference float (a raft of tanks on a truss, a craft file, no new part generator), the craft page. No new skid part: the hopper's leg feet are the skids. No splash or spray (milestone 9, visual only), no slamming pressure term, no sloshing, no soil that flows back or piles into rims.

## Settled before building

Decided here and logged in this plan (the record starts at 7.1). A builder follows them; changing one is a logged decision with a reason. Every number marked **[assumption]** was chosen for performant, semi-realistic and deterministic, and is re-checked by the phase named beside it.

### Ground

- **Surface types are a small table plus a material id per terrain cell.** `CMD_SET_SURFACE` writes one row of a table of at most 8 materials (index 0 is rock); `CMD_SURFACE_CELLS` writes a `u8` material id per terrain cell, row after row like the heights. A terrain with no surface command is all rock. Contact reads the material under the node's position at the step's start, with the plane, and keeps it for the step. Storage per rule 3: `surf_stiffness`, `surf_damping`, `surf_friction`, `surf_bearing`, `surf_max_depth`, one array per field, and `cell_material` beside `heights`.
- **Rock keeps today's arithmetic, bit for bit.** Rock has compliance zero and the terrain's friction (`Terrain::friction`). The contact solve takes the existing hard branch of `push_ground_contact` when compliance is zero, so every committed recording replays to its hash and a world with no surface command hashes as before.
- **Soft contact is a compliant contact in the same function (rule 6).** `push_ground_contact` gains a compliance and a damping argument: `Δλ_n = -(C + γ · Ċ · h) / (w + α)` with `α = compliance / h²` in the XPBD form, `compliance = 1 / (k_p · A)` and the damper `c_p · A`, where `A = π · max(r, 0.05 m)²` is the node's footprint. Friction is the existing `ground_friction` with the material's coefficient, against the compliant normal impulse. The split recovery (old overlap removed without adding velocity) is kept for rock only; a soft contact never recovers, it sinks. The stress estimate keeps reading the contact impulse through the same output.
- **Numbers per material [assumption, checked in 7.1 and 7.3]:**

  | material | `k_p` (Pa/m) | `c_p` (Pa·s/m) | friction | bearing (kPa) | max depth (m) | elastic depth `bearing / k_p` |
  |---|---|---|---|---|---|---|
  | rock | hard (compliance 0) | none | terrain's | none (never deforms) | 0 | 0 |
  | sand | 5.0e6 | 2.0e4 | 0.55 | 50 | 0.5 | 1 cm |
  | mud | 1.0e6 | 1.0e5 | 0.30 | 14 | 1.0 | 1.4 cm |
  | snow | 5.0e5 | 1.0e4 | 0.15 | 15 | 1.5 | 3 cm |

  Bearings retuned in 7.3 (ER 007: the 200 kg rover wheels press only 40 to 70 kPa per node, under the first guess of 150, 40 and 20 kPa, so it left no rut on sand or mud). Chosen from textbook bearing pressures (dense sand 100 to 300 kPa, soft clay 25 to 50 kPa, fresh snow 10 to 30 kPa) and an elastic depth of a few centimetres so the plastic part dominates. Contact stiffness on a 0.1 m node is at most `5e6 · π · 0.01 ≈ 1.6e5 N/m`; on the lightest budget node that is `ω · h` well under the substep rule's `c = 1`, so soft ground adds no substeps (7.1 checks).
- **The deformable grid holds absolute heights, near the action.** `CMD_SET_DEFORM_GRID` places a square grid of `128 × 128` vertices at 0.25 m spacing (32 m square, 128 KB at 64-bit) **[assumption]** with its corner on a base terrain vertex multiple; its heights are sampled from the base terrain when placed. Inside the grid, `plane_at` and the material lookup use the grid's own triangles (same split as the base); outside, the base. `CMD_MOVE_DEFORM_GRID` shifts it by whole cells: vertices still covered keep their heights (ruts stay in world coordinates), new ones sample the base. The grid enters the state hash once it exists; the renderer reads the same heights.
- **Plastic sinking is a commutative stamp after the solve.** After every island has been solved, for each soft contact with normal pressure `p = |J_n| / (Δt · A)` above the bearing: `target = node bottom (y − r) + bearing / k_p`, floored at `base height − max depth`, and every grid vertex within the node's footprint radius (at least the nearest vertex) is set to `min(current, target)`. Beam-midpoint contacts stamp the same way. `min` is order-independent, so the result does not depend on island order or, in milestone 8, on threads. A per-step sink limit of `0.05 m` per vertex **[assumption]** stops a single bad impulse from digging a well. Ground never rises: no rims, no flow back (later pass).
- **Sleeping on soft ground.** Riders already get contacts through their body; their stamps count the same way. A body asleep on mud keeps sinking through the contact solve until it reaches the bearing depth; no rule changes in `sleep.rs` for ground.

### Water

- **Surface: up to 4 Gerstner waves, periods snapped to whole steps.** `CMD_SET_WATER` sets the still level and density (1025 kg/m³ default, sea water) and clears the waves; `CMD_ADD_WAVE` adds direction, wavelength `L`, amplitude `A` and steepness `Q` (refused if `Q · k · A · count > 0.9`, which would fold the surface). Deep-water dispersion `ω = sqrt(g k)`, then `ω` is snapped so the period is a whole number of steps `P`, and the phase uses `(step mod P) · Δt`. Time is an integer, the phase never loses precision, and a wave field repeats exactly. Own `sin`, `cos`, `exp` from `core/src/maths.rs`.
- **Height at a point by three Newton steps (changed in 7.4 from three fixed-point iterations).** Gerstner moves surface points sideways, so the height under `(x, z)` needs the undisplaced point: three Newton steps from `(x, z)` with the exact 2 by 2 Jacobian. Plain fixed point left 0.18 m after three passes at the refusal limit, so Bruno chose Newton; measured 0.43 mm worst case on the reference waves (ER 007, phase 7.4). The same function returns the local surface normal and the orbital velocity at depth `d`, scaled by `exp(-k d)`. `src/water.ts` mirrors it in TypeScript for the page and the shader, and a test holds the two to 1e-12 m.
- **Hull triangles are declared by generators, not taken from the render skin.** The render skin (`src/skin.ts`) is tetrahedra for drawing, not a closed surface. Each generator that has a hull (tank, pod, engine bell as an open shell with no compartment) emits `hull` triangles on its own nodes with outward winding and a compartment id; the assembler sends them with `CMD_ADD_HULL_TRI`. Storage: `hull_a`, `hull_b`, `hull_c`, `hull_compartment`, `hull_edge_beams[3]` (the beams along its edges, for breaches). Compartments: `CMD_ADD_COMPARTMENT` with its rest volume, computed in the assembler from its triangles by the divergence theorem; the assembler refuses a compartment whose triangles do not close (signed volume differs from the part's stated volume by more than 2%).
- **Buoyancy per triangle, clipped at the local surface.** Once per step, after `apply_aero`, in ascending triangle order: the water plane at the triangle's centroid (height and normal), the triangle clipped against it into at most two submerged sub-triangles, each giving `F = -ρ g d_c A n̂` (hydrostatic pressure at its centroid depth along the outward normal). Each sub-triangle's force goes to the three nodes by the barycentric weights of its centroid, through `World::add_env_force`, so it never trips the force-jump wake (the 6.1 contract). Hydrostatic only: no slamming or dynamic pressure term **[decision]**; impact loads come from drag and the hull's own inertia.
- **Drag in water reuses `station_force`, `strip_force` and `plate_force`.** Each element gets a wetted fraction `f = Σ w_i · clamp(d_i / (2 r_i) + ½, 0, 1)` from its nodes' depths. The element is evaluated with water (density, flow relative to the orbital velocity, speed of sound 1480 m/s so the Mach stub never acts) scaled by `f`, and with air scaled by `1 − f`; both only when non-zero. Strips in water are keels and hydrofoils with no new code. Base pressure is off in water.
- **A rate bound for water, enforced by a cap.** The 6.8 bound (aero rate 0.5 at 150 m/s) fails in water by the density ratio: `ρ V` is about 80 times larger at 15 m/s in water than at 150 m/s in air, so most existing light nodes would fail a budget. Two guards instead **[decision]**: (1) **an impulse cap per element**: water drag over one step never removes more than the element's momentum relative to the water, `|F_w| · Δt ≤ ½ · m_e · |u|`, scaled down along its own direction when it would; a world counter `water_drag_capped` counts capped elements per step (no event), like `aero_mach_clamped`; (2) **a buoyancy stiffness bound in the part budget**: each hull node's buoyancy spring `k_b = ρ g A_n` (its share of waterplane area) must keep `sqrt(k_b / m) · Δt ≤ 0.5`, the same margin as the air rate. The water drag rate at 15 m/s is reported by the budget, not refused. 7.6 measures both on the lightest budget node, as 6.8 did for air.
- **Flooding is a fraction per compartment.** A compartment is breached once any beam in any of its triangles' `hull_edge_beams` is broken; its opening area is the sum of those triangles' areas. Each step, with `d` the opening's centroid depth below the local surface (zero if above), the flooded fraction rises by `C_d · A_open · sqrt(2 g d) · Δt / V_c` with `C_d = 0.6` **[assumption]**, capped at 1, and never falls (no draining) **[decision]**. The compartment's triangles give buoyancy times `1 − flooded`: water inside cancels water displaced, so a flooded compartment below the surface adds no lift and its hull's own weight sinks it. Flooded fractions enter the hash once a compartment exists.

### Sleeping and the in-flight rule

- **Afloat is its own state, and it ends flight.** A vessel is **afloat** when any of its hull nodes is below the local surface this step. Afloat counts as grounded for the 6.7 rule: entering water clears the flight latch, and a craft that is afloat and not in flight may sleep under the usual estimate rule. Buoyancy and water drag go through the environment channel, so neither wakes a body by the jump trigger; a splashdown wakes it through the estimate reading, as a landing does. A body asleep in waves moves as one rigid body under its riders' summed buoyancy (the island packing already sums rider forces). **No threshold in `sleep.rs` is retuned.**
- **The climbing rocket is measured, not changed.** The in-flight cost on a free climbing rocket is measured in 7.7 (substeps, ms per step, against the clamped run). A rule that lets provably barely loaded segments sleep in flight stays undecided; 7.7 states the cost, and a change is a later logged decision.

### Determinism and goldens

- New command kinds from 24: `CMD_SET_SURFACE` (24), `CMD_SURFACE_CELLS` (25), `CMD_SET_DEFORM_GRID` (26), `CMD_MOVE_DEFORM_GRID` (27), `CMD_SET_WATER` (28), `CMD_ADD_WAVE` (29), `CMD_ADD_HULL_TRI` (30), `CMD_ADD_COMPARTMENT` (31). `ABI_VERSION` (14 today, `core/src/ffi.rs` and `src/core.ts`) becomes 15 in 7.1, 16 in 7.2, 17 in 7.4, 18 in 7.5 and 19 in 7.8; each mirrors the kinds in `src/commands.ts` and keeps the recording decoder accepting every earlier ABI.
- Surface table, cell materials, deform grid, water settings, waves, hull triangles and flooded fractions enter the state hash only once they exist. The committed recordings (`weak-bridge.rcrd`, `tower-collapse.rcrd`, `hard-landing.rcrd`, `hard-landing-rigid.rcrd`, `plane-circuit.rcrd`) send none of the new commands and replay to their hashes at every phase; this is part of every phase's tests. A recording that changes is re-recorded deliberately and logged with its new hash.
- Passes run in a fixed order in `step_inner`: thrust, air, water (buoyancy then drag), the estimate's `take_forces`, islands with contacts, then the deform stamp and the flood update after every island. Elements, triangles and compartments are visited in ascending index order.

## Phases

Each phase ends with passing tests (`cargo test`, `pnpm test`, `pnpm typecheck`), the goldens replaying to their hashes, ticks the matching roadmap check if it proves one, and logs a dated section in the record. "Build with" is the model for the session; mechanical follow-ups go to Haiku. 7.1 to 7.9 are headless; the page comes in 7.10.

Order: 7.1 → 7.2 → 7.3 and 7.4 (side by side: 7.3 adds no command kinds) → 7.5 → 7.6 → 7.7 → 7.8 → 7.9 → 7.10 → 7.11.

Roadmap checks (a third of the milestone each): "rock, sand, mud and snow feel different, and things sink into soft ground" in 7.3; "wheels and skids leave ruts and craters that stay" in 7.3; "craft float on waves with buoyancy and drag, and a breached hull floods" in 7.9.

- [x] **7.1 Surface types and compliant contact.** Build with: **Opus** (compliance and damping inside the contact push, friction against a soft impulse, the bit-identical rock path).
  The material table, `cell_material`, `CMD_SET_SURFACE` and `CMD_SURFACE_CELLS`; contact records the material with the plane; the compliant branch of `push_ground_contact` from "Settled", the hard branch untouched; friction per material. ABI 15.
  **Test:** every golden replays and a world with no surface command hashes as before; a 100 kg single-node block on sand settles at `m g / (k_p A)` below the surface within 2%, on mud and snow likewise; dropped from 2 m it rebounds less on mud than on sand (stated restitution per material); pushed sideways it slides at the material's friction within 2%; substep counts on the hopper unchanged on each material; no energy gain over 60 s of rest on each material; same run twice, natively and in WebAssembly, gives the same hash.
  Done when: four materials resist differently and rock is bit-identical.
  Demo: skip.

- [x] **7.2 The deformable grid and plastic sinking.** Build with: Sonnet (a grid, a stamp and a lookup on the 3.1 pattern).
  `CMD_SET_DEFORM_GRID`, `CMD_MOVE_DEFORM_GRID`, the grid's triangles in `plane_at` and the material lookup, the stamp after the solve, the per-step sink limit, the floor at max depth, the grid in the hash. ABI 16.
  **Test:** a block pressing below the bearing leaves the grid untouched; above it, the block sinks until its pressure falls to the bearing (stated depth within 5%) and the dent stays when it is lifted off; rock never changes the grid; the floor holds at max depth; moving the grid by whole cells keeps a dent at its world place; two islands stamping one vertex give the same grid in either order (a test that runs the stamp lists reversed); the goldens replay; same hash twice, natively and in WebAssembly.
  Done when: ground keeps what pressed it.
  Demo: skip.

- [x] **7.3 Ruts, craters and the feel of each ground.** Build with: Sonnet (measurements on existing craft; hand the material numbers back to Opus only if a band cannot be met by the table alone).
  Headless scenes in `src/ground-scenes.ts`: the rover driving 20 m at a fixed rotor speed over rock, sand, mud and snow; the hopper's hard landing (4.8's script) on each; the hopper pushed sideways 3 m on snow (its feet as skids). Material numbers tuned within the table if a band fails, each change logged. Ticks the roadmap checks "rock, sand, mud and snow feel different, and things sink into soft ground" and "wheels and skids leave ruts and craters that stay".
  **Test:** the rover's sinkage ranks rock < sand < snow ≈ mud and its speed at the same rotor drive ranks rock > sand > snow > mud, with stated bands; it leaves a continuous rut on every soft ground, with stated depth bands, that is still there 10 s after it passed; the hard landing leaves a crater under each foot on soft ground and none on rock, and the legs-broken count per material is stated (expected: fewer on soft ground); the sideways push leaves two trenches; nothing freezes or clamps; the same script gives the same hash; the goldens replay.
  Done when: each ground is told apart by numbers, and its marks stay.
  Demo: skip (shown in 7.10).

- [x] **7.4 The water surface.** Build with: Sonnet (known formulas, own maths).
  `core/src/water.rs`: `CMD_SET_WATER`, `CMD_ADD_WAVE` with the folding refusal and the period snap; height, normal and orbital velocity at a point and depth; `src/water.ts` mirrored. Nothing acts on nodes yet. ABI 17.
  **Test:** still water is flat at its level; one wave's height by fixed point is within 1 mm of a brute-force search on the reference waves (four waves, steepness up to the refusal limit) and the error is stated; the surface repeats exactly after the least common period; orbital velocity at the surface and at one wavelength's depth against the formula; TypeScript matches the core to 1e-12 m; a world with no water hashes as before; the maths scan test passes; the goldens replay.
  Done when: the sea is a function both sides agree on.
  Demo: skip.

- [x] **7.5 Hull triangles and buoyancy.** Build with: Sonnet (clipping and distribution are standard; the generators are the bulk).
  `CMD_ADD_HULL_TRI`, `CMD_ADD_COMPARTMENT`; tank and pod emit closed hulls, the engine an open shell; the assembler's volume check; the buoyancy pass from "Settled" through `add_env_force`; the buoyancy stiffness bound added to the part budget. ABI 18.
  **Test:** clipping against hand values (one, two and three vertices under); a closed cube held fully under still water feels `ρ g V` up within 0.5% and no net sideways force or torque at every orientation tried; a free sealed tank floats at the draft `m / (ρ A_wp)` within 1% and upright; every hull compartment of the hopper and the tall rocket closes; every part passes the stiffness bound; the env channel test of 6.1 holds for buoyancy (a sleeping tank on the pad with water rising round it is not woken by the jump trigger); deterministic hash; the goldens replay.
  Done when: a sealed tank floats where Archimedes says.
  Demo: skip.

- [x] **7.6 Water drag and the stability of explicit water.** Build with: **Opus** (whether explicit buoyancy and 800 times denser drag pump energy on light nodes is not known).
  The wetted fraction, drag with water's density against the orbital velocity, air on the dry fraction, the impulse cap and `water_drag_capped`. Then measurement, as 6.8 did for air: a tank dropped into still water from 1 m and from 20 m (splashdown at about 20 m/s); a floating tank's heave plucked and its decay measured; the lightest budget node entering water at 15, 60 and 100 m/s; the onset of energy gain, if any, against 8 to 32 forced substeps. If a gain is numerical below 1.5 times the highest speed tested, fix it (candidates in order: a lower stiffness margin in the budget, buoyancy from predicted positions, a per-node water damping applied through the one door each substep) and log the choice and its cost.
  **Test:** a floating tank's heave energy never rises over 60 s and decays to rest; the dropped tank comes to its 7.5 draft without freeze or clamp; the lightest node at 100 m/s enters, slows and floats with no growth, and the capped count is stated; a station towed through still water feels the station formula with water's density within 1e-9 relative; an element half wet feels half of each; deterministic hash; the goldens replay.
  Done when: there is a stated speed range where water adds no energy, and the cap and budget match it.
  Demo: skip.

- [x] **7.7 Afloat and asleep; the climbing rocket measured.** Build with: **Opus** (touches the in-flight rule and the wake pass).
  The afloat rule from "Settled" in `sleep.rs`: hull nodes below the surface count as grounded, entering water clears the flight latch. Then a free climbing tall rocket (no clamp, full thrust from the pad through 60 s of ascent) measured with the in-flight rule as it is: substeps, ms per step and sleeping segments per second, against the clamped run of 6.13.
  **Test:** a sealed raft afloat in still water goes to sleep and stays asleep; in the reference waves it sleeps as one body and rides them (heave and roll match the live run within stated bands); buoyancy never trips the jump trigger; the hopper falling into water from flight wakes once by the estimate on entry and may sleep once afloat and calm; momentum across every switch to 1e-12; 5.9's equivalence test and 6.7's flight tests pass; the climbing rocket's numbers are logged with a one-line recommendation (no rule change in this phase); the goldens replay.
  Done when: nothing afloat is kept awake by waves alone, and the ascent cost is a number.
  Demo: skip.

- [x] **7.8 Compartments flood.** Build with: Sonnet (the formula from "Settled" and its tests).
  `hull_edge_beams` sent with each triangle, the breach test after the break pass, the flood update after the islands, buoyancy scaled by `1 − flooded`, flooded fractions in the hash, a `compartment_breached` event per compartment the step it opens (rule 8 order: ascending compartment). ABI 19.
  **Test:** a two-compartment hull with one compartment breached below the waterline by `CMD_BREAK_BEAM` floods in the orifice time `V / (C_d A sqrt(2 g d))` within 5% (held at fixed depth), then settles lower and trimmed to the side of the breach (stated angle band); a breach above the waterline does not flood until the hull is pushed under; both breached, it sinks; an unbreached compartment's buoyancy is unchanged to the last bit; deterministic hash; the goldens replay.
  Done when: a broken hull loses what it held.
  Demo: skip.

- [x] **7.9 The raft on waves, and splashdown.** Build with: Sonnet (an assembly and measurements).
  `test/fixtures/raft.craft.json`: four tanks laid flat and welded wall to wall with the pod on a tank's end ring, about 3 t, inside the budgets (no truss frame: the tanks are the frame; see ER 007, phase 7.9). `src/water-scenes.ts`: the raft in the reference waves for 120 s; the raft with one tank breached; the hopper's pod splashing down from 300 m with drag only. Ticks the roadmap check "craft float on waves with buoyancy and drag, and a breached hull floods".
  **Test:** the raft floats at its stated draft, heaves with the waves within a stated band of the wave height and drifts by less than a stated distance (no free energy from the waves); with one tank breached it lists toward it and stays afloat on the other three; with three breached it sinks; the pod splashes down, floats, and its yield count is stated; nothing freezes or clamps; the same script gives the same hash natively and in WebAssembly; the goldens replay.
  Done when: a craft floats, rides waves, and sinks when holed, all headless.
  Demo: skip (shown in 7.10).

- [x] **7.10 Ground and water on the page.** Build with: Sonnet.
  Craft page: terrain shaded by material; the deform grid uploaded each frame it changes and drawn as the terrain's height near the craft; the water surface drawn by a shader from `src/water.ts` (32-bit, the same waves); the rover on mud, the raft in waves and a breach button as scenes; flooded fractions and `water_drag_capped` in the status line.
  **Test:** in Node, the rendered surface heights equal the core's at the sample points within 32-bit rounding; in the browser (headless), the rover rut scene and the raft breach scene end on the same hashes as Node, no page errors. By eye: the rut follows the wheels, the raft rides the waves, the holed tank goes under.
  Demo: the rover leaves ruts in mud and the raft floods (the slice demo), narrated with Kokoro as AGENTS.md says, kept local.

- [x] **7.11 Milestone wrap.** Build with: Sonnet.
  Timing (nodes, beams, elements, hull triangles, substeps, ms per step, and the ground and water passes' own share, natively as in `core/examples/aero_share.rs`): the rover on rock and mud, the raft in waves, the hopper's landing on sand, the plane, and the climbing rocket from 7.7. **Re-measure the plane's unexplained ~17% Node cost with loaded wings** (6.13) against water: the raft with water density as recorded and set to zero; if the same pattern shows (cost only when environment forces are non-zero, not from the pass) and it exceeds 10% of a step on any scene, name the cause from a profile or record it as an oracle candidate, but do not fix it here. The milestone demo from the [demo plan](/docs/research/demo-and-media-plan.md), narrated with local Kokoro one clip per segment, audio stream checked non-silent, kept local; roadmap percentages; the record closed with what milestone 8 should know (contact materials and the stamp under threads, body-against-body contact on soft ground, water on colliding craft) and the later passes below.
  Done when: a fresh session can start milestone 8 from the files.

## Later passes (listed, not planned)

- Soil that piles up: rims round craters, berms beside ruts, flow back; compaction that stiffens snow.
- Slamming and dynamic pressure on hulls; planing hulls; per-triangle water drag.
- Sloshing and a free surface inside a compartment; draining a compartment above water.
- Currents and wind-driven waves set by the host; shallow-water waves near shore.
- Splashes, wakes, spray and dust (milestone 9, visual only).

## Not in this milestone

- Retuning the sleep thresholds in `core/src/sleep.rs`; sleeping loaded segments in flight (measured in 7.7, decided later).
- Craft-against-craft contact and threads (milestone 8); the stamp is already order-free for them.
- A skid part, boat hull or propeller part; the owner's aero fixture from 6.9.

## Open questions

- [x] Is three-iteration fixed point enough for the wave height on the steepest allowed waves? No: 0.18 m at the limit. Three Newton steps are (0.43 mm on the reference waves; 4.1 mm with every wave aligned), logged in 7.4.
- [x] Does explicit per-step buoyancy pump heave on the lightest budget node, and is the 0.5 stiffness margin right (7.6 decides)? Yes, it pumped: explicit heave grew about 50 times in 30 s, and deep loads spun a light hull up. Fixed by buoyancy from predicted positions (one step ahead) and by taking off a closed compartment's uniform pressure; the 0.5 margin is kept, and no per-node damping was needed (ER 007, phase 7.6).
- [x] Is the in-flight cost on a free climbing rocket large enough to warrant releasing barely loaded segments in flight (7.7 measures; a later decision)? Not yet. The climb costs what all-live costs: 11 substeps and 0.94 ms per step with nothing asleep, against 0.89 all-live and 0.12 for the same rocket asleep on its clamp. That is about 6% of a 60 Hz frame for one 147-node rocket. Keep the rule, and revisit only when a scene with several craft in flight is over budget (ER 007, phase 7.7).
- [x] Does the plane's ~17% cost with loaded wings recur with loaded hulls, and what is it? No. It is the sleep state: with air zero 5.3 plane segments sleep on average, and with sleeping off the gap is about 3%. The raft shows no unexplained cost (ER 007, phase 7.11).

## Rotating frame follow-up

- [x] Support a steady cylindrical free surface, a wall-relative current and a floating hull on the far wall. Compare with still water and reversed flow. See [ER 007](../engineering-records/007_ground_and_water.md#spinning-cylinders).
- [x] Let the moving frame ride a planet, so a rocking deck stays still in the solver and parked craft hold on it. See [ER 007](../engineering-records/007_ground_and_water.md#rocking-decks-on-a-planet).

## Open risks

- **Explicit water on light nodes.** Measured and resolved in 7.6: with buoyancy one step ahead, the uniform pressure of closed compartments taken off and the drag impulse cap, water adds no energy from 0 to 150 m/s entry at the budget's substeps (buoyancy rate at most 0.5). Below the budget's substeps (8 forced) it gains, so the budget bound is a real limit. Costs: about 1.8% implied heave damping, and deep water no longer squeezes a hull (it matters only for crush, not in this milestone).
- **Compliant contact and the rock path.** The soft branch must not change rock's bits, and friction against a soft impulse must not creep or pump. 7.1 is Opus for this; every golden replays at every phase.
- **The plane's unexplained ~17% cost with loaded wings** (6.13: only when air forces are non-zero, not the air pass). If the cause is the estimate or sleep checks seeing loaded segments, loaded hulls in water may show it too. Resolved in 7.11: it is segments sleeping once forces vanish, about 3% with sleep off; no oracle candidate.
- **The in-flight sleeping cost on a freely climbing rocket.** Measured in 7.7: a climb pays the all-live cost (7.8 times the clamped stack), plus about 5% for sleep checks that cannot sleep anything. It is acceptable for one craft. It becomes a risk again with many craft in flight.
- **Hull closure.** Generators must emit closed, outward-wound hulls; a gap gives free buoyancy. The assembler's 2% volume check is the guard, and 7.5 checks every existing part.
- **Feel bands.** The material table is a first guess; 7.3 may need retuning, which shifts every soft-ground number after it. Logged per change.
- **Deform grid cost.** The stamp and the grid lookup run per contact per step; a 32 m grid is small and was measured in 7.11: soft ground adds 10 to 14% to a rover or hopper step (0.04 to 0.15 ms), the stamp included.
