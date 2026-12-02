---
type: Plan
title: Scale, far scenes and teleport
description: Milestone 12 - measured scaling curves and budgets as scenes grow in craft, nodes, joints, wheels and contacts (custom parts included), measured floating-point behaviour from 1 km to 10,000 km and in a scene tens of kilometres across with a decided floating origin, and a deterministic recorded command that teleports a whole vessel nearby and far with every joint and part state kept consistent.
timestamp: 2026-12-01T12:00:00.000Z
status: active
record: /docs/engineering-records/015_scale_far_scenes_and_teleport.md
tags: [milestone-12, performance, benchmark, scaling, floating-point, floating-origin, teleport, determinism]
---

# Plan 015: Scale, far scenes and teleport

**TL;DR.** Before a KSP-like consuming game relies on ribcage, three things are proven with numbers: how the step time grows as scenes grow (more craft, nodes, joints, wheels and contacts, with the custom parts of milestone 11, not only hoppers and rovers), how the engine behaves far from the origin (1 km to 10,000 km, and a scene tens of kilometres across), and that a whole vessel can be teleported nearby and far without gaining energy, breaking a joint or losing determinism. The plan measures first (15.0 to 15.3), decides from the numbers (15.4), changes the core only where the numbers demand it (15.5 to 15.9, each change an ABI bump with recordings re-recorded once), then shows it on the pages and wraps with a narrated demo (15.10, 15.11). Failures at scale or at distance are results, written down with their numbers, not tuned away or hidden.

This is **roadmap milestone 12** (weight 8, added 2026-12-01); its checks are in the [roadmap](/ROADMAP.md), each proved by one or more of K1 to K9 below.

Evidence: [ER 015](/docs/engineering-records/015_scale_far_scenes_and_teleport.md). Builds on: the performance budget and B1 to B5 ([Plan 008](/docs/plans/008_collision_and_threads.md#the-performance-budget), ER 008 phase 8.13 and 2026-11-23), the joints, wheel units, legs and catch tower of [Plan 014](/docs/plans/014_mechanisms_wheels_and_legs.md), the [core layout rules](/docs/research/core-data-layout.md) (binding for every core change), and the floating origin that Plans [003](/docs/plans/003_terrain_3d.md), [004](/docs/plans/004_parts_and_assembly.md) and [005](/docs/plans/005_rigid_by_default.md) deferred because scenes stayed within a few hundred metres of the origin.

## Owner intent

The owner (2026-12-01) asked for three checks that the engine works as intended and performs before a consuming game builds on it, "especially with joints and custom parts":

1. **Scale-up performance tests.** Budgets measured as the core and the browser pages grow, with curves, not one number.
2. **Floating point in very large scenes.** What happens far from the origin, and whether a floating origin is needed, decided with evidence.
3. **Teleporting an entire vessel**, nearby and far, with joints and custom parts kept intact.

Standing rules from the owner that this plan follows: **honest numbers** (fastest and median, machine load stated, misses written as misses); **destructible live-beam scenes**, never rigid or never-live stand-ins made to pass a check (the 14.8 catch tower was reopened for exactly this); a failure at scale or at distance is **reported as a result**; numerics are decided here against the stated goals (performant, semi-realistic, deterministic) and logged, not handed back as questions.

## What exists (read before building)

Read against commit `4cea295`; a builder re-checks what their phase touches.

- **Numbers.** `Real` is `f64` (`core/src/real.rs`); nothing outside it names `f32` or `f64` except the output buffers. The render buffer is `f32` node positions **relative to the world origin** (`core/src/ffi.rs`, `rc_write_render`; the module comment marks this "[assumption] ... the floating origin until a scene is large enough to need one"). The host also builds `Float32Array`s for beam ratios, contact-pair drawing (`src/collision-page.ts`), skinned panels (`src/skin.ts`), the water shader's copy (`src/water-f32.ts`) and the effects layer.
- **Own sine and cosine** (`core/src/maths.rs`): a three-part π/2 reduction, and **NaN for `|x| > 1e6`** (`LIMIT`). The water phase is `k (d · x) − ψ` with `x` the absolute position (`core/src/water.rs`), so a wave of wavenumber `k` returns NaN past `1e6 / k` metres: about 8,000 km for a 50 m wave and 1,600 km for a 10 m wave, earlier for shorter waves. Time in the phase is already exact (`(step mod P) Δt`).
- **Contact search keys** (`core/src/collide.rs`): cell coordinates are clamped to `±(2^20 − 1)` cells and packed 21 bits each. With the default 1 m cell that is about ±1,048 km; beyond it every feature shares an edge cell. Correct (clamping keeps order and the exact test still runs) but the candidate list can grow toward all pairs.
- **Terrain** (`core/src/terrain.rs`): one height grid of at most 257 points a side from a corner `(x0, z0)`; outside the grid the height is the edge's (flat). A scene tens of kilometres across needs a cell of 160 m or more, or tiles (not in the core). The deform grid moves only by whole cells (`CMD_MOVE_DEFORM_GRID`, 27).
- **Benchmarks.** `core/src/bench.rs` (the milestone 1 column scene, `BenchSpec`), `core/examples/bench.rs`, `core/examples/m8_bench.rs` (B1 to B5 replayed from recordings made by `scripts/m8-recordings.mjs`, `--threads N`), the browser harness in `test/threads-browser.test.ts`. B3 (16 awake craft, about 1,900 nodes) met its 6.0 ms native and 8.3 ms browser lines only on a quiet machine through the test queue (4.56 ms native, 5.6 to 5.8 ms browser); on a busy machine it read 5.07 to 6.88 ms and 7.13 to 10.29 ms (ER 008). It sits on its line.
- **Custom-part costs known.** Plain rover 0.37 to 0.42 ms per step natively; the wheel-unit rover 1.03 to 1.07 times that in WebAssembly (14.9, one pass); the stock catch tower with a caught 1.5 t booster about 2.6 ms, the full-scale one 3.7 to 4.1 ms, both one thread (ER 014).
- **No teleport.** No command moves a vessel. Commands are 16 bytes plus six `Real`s (`core/src/command.rs`, `COMMAND_BYTES`), kinds run to 45, `ABI_VERSION` is 30. Vessels are connected pieces through unbroken beams and live joints (`core/src/vessel.rs`); ids exist only after the first vessel check. Islands are rebuilt every step. Rigid bodies keep a centre, a unit quaternion, linear and angular velocity (`core/src/body.rs`); nodes keep `pos` and `vel` (`core/src/world.rs`).
- **Deferred so far.** Plan 003 ("Scenes stay within a few hundred metres of the world origin, where 32-bit render positions are still finer than a tenth of a millimetre"), Plan 004 ("No floating origin. Hops stay within a few hundred metres") and Plan 005 (time warp, on-rails orbits and a floating origin out of scope).

## Settled before building

Numbers marked **[assumption]** are first guesses chosen for performant, semi-realistic and deterministic; the phase named beside each measures it, and 15.4 fixes or changes it as a logged decision.

### Measuring

- **One runner, one format.** Every timing goes through `daxur queue run` so runs never overlap, and reports per scene and scale point: nodes, beams, bodies, joints (by kind), wheels, islands, craft pairs, substeps, and ms per step as the **median and fastest of 5 runs**, with CPU busy share at the start. **[decision]** A budget is judged on the median through the queue; the fastest is reported beside it. This replaces judging B3 by whichever round was quiet.
- **Four targets per point:** native 1 thread, native 4 threads, WebAssembly in Node 1 thread, and the browser with the simulation worker and 4 pool workers (headless, as 8.11). A curve that only exists natively is half a result.
- **Same hash across thread counts at every point.** Each scale scene ends on one hash on 1, 2 and 8 threads natively and in WebAssembly; a scale run that breaks determinism is a bug, not a timing.
- **Awake and asleep are separate rows.** A field of landed craft that sleeps proves sleeping, not the solver; both variants are measured and labelled.

### Scale scenes (all live, destructible parts)

Built from the existing generators and craft files, nothing rigid or never-live that is not so in the game (wheels and bodies are as Plan 014 made them). Scale points double: 1, 2, 4, 8, 16, 32, 64 where the scene allows.

| id | scene | what grows | awake? |
| --- | --- | --- | --- |
| S1 | bench columns (`BenchSpec`, 360 nodes each) | nodes and beams only, 1 to 64 islands | awake (pinned, gusted) |
| S2 | B3 pattern: hoppers and rovers on the landing field, half each, plus loose wreck pieces at B3's ratio | craft count (16 is B3) | awake |
| S3 | rover fleet on wheel units (14.9), driving circles on rock and sand | rovers: 4 to 64; joints and wheels 4 per rover | awake |
| S4 | field of hoppers on compact legs (14.5), deployed and locked | hoppers: 4 to 64 | landing together (awake), then settled (asleep) |
| S5 | catch towers (14.8, destructible), each with a caught stock booster; one full-scale | towers: 1, 2, 4, 8 | awake while settling, then as it falls out |
| S6 | arms of three hinge parts holding 20 kg blocks, plus rotor parts spinning | arms: 4 to 64 (joints 3 to 4 each) | awake |
| S7 | contact pile: tanks and wreck pieces dropped into a heap | pieces: 25 to 400; craft pairs grow | awake, then resting |
| S8 | one giant connected craft: a long truss with N wheel units (one island) | nodes in one island, 1,000 to 20,000 | awake |

S8 is the case threads cannot help (Plan 008 trap 1); it shows the single-island ceiling.

### The performance budget, extended [assumption until 15.4]

The core keeps half a 60 Hz frame (8.3 ms) at the B3 point; beyond it the plan states what it promises and what it only measures.

| scale point | native, 4 threads | browser, 4 pool workers | promise |
| --- | --- | --- | --- |
| B1, B2, B4, B5 | as Plan 008 | as Plan 008 | kept; re-measured by the median rule |
| S2 at 16 (B3) | at most 6.0 ms | at most 8.3 ms | kept, judged by the median; headroom is not promised |
| S2 at 32 | at most 16.6 ms (30 Hz) | at most 16.6 ms | promised as the 30 Hz fallback |
| S2 at 64, S8 above 5,000 nodes | stated | stated | measured only |
| S3 at 16 unit rovers | at most 6.0 ms | at most 8.3 ms | promised: the consuming game's convoy case |
| S4 at 64 asleep | at most 1.0 ms | at most 2.0 ms | promised: a settled base costs almost nothing |
| S5 at 4 stock towers with boosters | at most 8.3 ms | stated | promised for stock; full scale stated |
| S1, S3, S6 per unit of growth | time per node, per joint and per wheel within 25% from the smallest to the largest point on 1 thread | same | promised: no superlinear term |
| S7 contact search | at most 25% of the step at 400 pieces | stated | promised |

**What this plan will not promise:** headroom on B3 (it stays at 6.0 and 8.3 ms, judged by the median, and is not tightened); 60 Hz above 16 awake craft; threading inside one island (S8); any number on a GPU browser (none is measured). **What would have to change to give B3 headroom**, listed under Later, not done here: the serial share (union-find, estimate and the browser's begin and finish in the simulation worker), solving inside one island in parallel (graph colouring, a versioned change of results), and sleeping barely loaded segments in flight. If 15.1 finds a scaling term worse than linear, finding its cause is in scope; fixing it is a phase added by 15.4 with its own weight.

### Far from the origin

- **Distances:** 0, 1 km, 10 km, 100 km, 1,000 km and 10,000 km along `+x`, along a diagonal `(x, z)`, and on `−x`; and altitude (`y`) 1 km to 100 km for a craft in flight. 10,000 km is past both known cliffs (the sine limit and the key clamp) on purpose, to show where they are.
- **Same scene moved, not rebuilt differently.** A scene is moved by `D` in the host before its commands are sent: every node, the terrain corner, the deform grid corner and every stamp. The water is moved by a whole number of wavelengths along each wave's direction where that is exact, or compared in still water with the waves tested apart; the choice is logged per scene.
- **Not bit-equal; compared against a control spread [decision].** A craft at `D` cannot end on the same bits as at the origin: `x + D` rounds differently in another binade. So each far run is compared to the origin run with the offset taken off, and judged against a **control**: the same scene at the origin with one-ulp perturbations of its start positions (eight seeds). Non-chaotic scenes (resting, rolling, holding, oscillating) must stay within a stated tolerance; chaotic ones (a landing that breaks, a ram) must fall inside the control's spread of outcomes (breaks, legs lost, tilt), as the 5.9 equivalence test does.
- **Bit-equal where it must be.** At every distance the scene's own hash is the same on 1, 2 and 8 threads and in WebAssembly.
- **Predicted spacing, to be measured [assumption].** f64 spacing at 1 km is 1.1e-13 m, at 10 km 1.8e-12, at 100 km 1.5e-11, at 1,000 km 1.2e-10, at 10,000 km 1.9e-9; f32 spacing is 6.1e-5 m, 9.8e-4, 7.8e-3, 6.3e-2 and 1.0 m. The prediction is that the f64 core holds every distance to 1,000 km with drift and jitter far under anything a player sees, and that the f32 render path is the first failure (visible millimetre jitter by 10 km, centimetres by 1,000 km), then the sine limit and the key clamp. 15.2 measures whether that is true; nothing is built on it before.
- **Floating origin has two possible layers, decided separately.** A **render origin** (the host picks an origin, `rc_write_render` subtracts it in f64 before the f32 cast, and the host's other f32 paths use it too) and a **core origin shift** (the world itself is moved toward the origin). The render origin is cheap and changes no core result; the core shift moves every hash and is built only if 15.2 shows f64 itself drifts or jitters past tolerance within the range the game needs.

### Teleport

- **One recorded command family, applied with the commands at the start of a step [decision, 15.3 may refine].** Commands carry six `Real`s, so a move is two records: `CMD_SET_MOVE` stages a rigid transform (translation `f[0..3]`, rotation vector `f[3..6]`, axis times angle, turned into a quaternion with the core's own sine and cosine) and `CMD_MOVE_VESSEL` applies it to **the vessel that holds node `a`** about a pivot `f[0..3]`, with `b` the velocity mode: 0 rotate velocities and spins with the vessel, 1 zero them, 2 keep world velocities. Several `CMD_MOVE_VESSEL` in one step with one staged transform move a group together. A node handle, not a vessel id, because vessel ids change with splits and the host always knows a node of each craft. The command forces a current vessel check, as collision does; worlds that never send it keep their hashes.
- **What moves, exactly.** Every live node of the vessel (positions, and velocities per the mode), pinned nodes included (a pinned tower moves with its pins), and every rigid body riding on it (centre, rotation, velocity, spin). Everything stored relative to the parts (hinge angles, servo and spin targets, lock angles, slider positions, rest lengths, yield, break groups, estimates, sleep state, compartment flooding) is unchanged by construction. Everything stored in world coordinates for that vessel is moved or cleared; 15.3 writes that inventory field by field from `World` before any code.
- **What does not move.** Terrain, the deform grid and its ruts, water, other vessels. Ground and craft contacts are found again next step; a `contact_began` fires if the destination touches something.
- **Refusals.** Result 0 and nothing changed if node `a` is dead, the staged transform is not finite or its rotation is not below π, or a live beam, joint, lock or dock joins a moved node to an unmoved one (it cannot: a vessel is its connected set; the check guards the group form). A destination inside another craft or the ground is not refused: it is resolved by the 8.7 recovery cap, as a spawn is, and that is tested.
- **Energy and breaks.** Internal energy (strain plus kinetic energy in the vessel's frame) must not rise past the rounding bound stated in 15.3; potential energy changes by `m g Δy`, which is the host's intent, and is reported apart. No beam yields and no joint or lock breaks because of a move.

## Acceptance, decided now

- **K1 Scaling curves.** S1 to S8 measured at every scale point on all four targets, each point's hash equal across thread counts, the curves (time per step against nodes, craft, joints, wheels and pairs) in the record and a page.
- **K2 Budget.** Every "promised" row of the extended budget met by the median through the queue; every "stated" row stated; a miss is logged with its cause and the roadmap check stays open.
- **K3 Origin against far, f64.** For each custom-part scene below at every distance to the decided range: the offset-subtracted state within tolerance (non-chaotic) or inside the control spread (chaotic); energy gain no larger than at the origin; no freeze, clamp or NaN; hash equal on 1, 2, 8 threads and WebAssembly at that distance. Scenes: the wheel-unit rover driving its circle, the hopper landing on deployed compact legs, the plane's gear landing, the catch tower holding a caught booster for 60 s, the arm holding its block under lock, a slider oscillating 10 minutes, a locked hinge under load, the raft in waves, a resting tank stack 10 minutes, the head-on rover crash.
- **K4 Ground and water far away.** Terrain sampling, the deform grid (ruts and craters), wave height, buoyancy and flooding at each distance agree with the origin within stated tolerances; where they do not, the distance where they stop is stated.
- **K5 Render far away.** The error of what is drawn (f32 position minus f64 position) and the frame-to-frame jitter of a resting node are measured at each distance, and after 15.6 stay under 0.1 mm within the decided range.
- **K6 A wide scene.** A scene about 40 km across (craft at its corners and centre, terrain at a coarse cell) runs with the contact search cost no worse than the same craft close together, and its hash equal across threads.
- **K7 Teleport, every part.** A vessel of each kind (hinge arm, slider, wheel-unit rover, deployed leg hopper, plane on gear, rotor, the catch tower with arms, a docked pair) moved nearby (10 m, rotated 90°) and far (1,000 km, and to the far edge of the decided range): no yield, no joint break, internal energy within the bound, joint angles, lock and slider states, servo targets, sleep state and flooding equal before and after, and the craft behaves afterwards as at its start (control-spread rule). Moved there and back, every node within two ulps of the destination's spacing.
- **K8 Teleport, the hard cases.** A caught booster: the tower moved alone drops the booster; tower and booster moved together in one step keep it caught for 60 s. A docked pair moves as one vessel. A vessel split into pieces: moving one piece leaves the others. Moving a sleeping vessel keeps it asleep (velocities zeroed) or as it was (kept). Moving into another craft or into the ground resolves at the recovery cap with no explosion. Contact pairs, islands and `contact_began` events after the move equal a fresh scene's.
- **K9 Teleport is deterministic and recorded.** Every teleport scene ends on one hash on 1, 2 and 8 threads, in any task order, natively and in WebAssembly, and replays from its recording; every earlier recording still replays to its hash (old ABIs accepted).

## Phases

Every phase finishes the usual way: run the tests, tick it here, tick any roadmap check it proves and update the two percentages, one record line, commit only the files it edited. Each core change bumps `ABI_VERSION` by one in the order phases land, mirrors new kinds in `src/commands.ts`, keeps the recording decoder accepting every earlier ABI, and lists every hash it moves old to new; recordings it moves are re-recorded once, by Haiku, in the same phase.

**Measure (harness first).**

- [x] **15.0 Scale scenes and the sweep runner** (weight 10, **Sonnet**; Opus reviews the measurement rules). Generators for S1 to S8 in `src/` (scale scene builders using existing craft files and parts), a recording script beside `scripts/m8-recordings.mjs`, `core/examples/m12_scale.rs` (or `m8_bench` grown with `--sweep`) for native, a Node WebAssembly runner, and the browser harness extended from `test/threads-browser.test.ts`. One JSON row per scene, point and target in `artifacts/scale/` (local). No core change. *Observable:* each scene builds at its smallest and largest point, passes the craft budget or the refusal is logged, ends on one hash on 1, 2 and 8 threads natively and in WebAssembly; a dry sweep runs end to end through `daxur queue run`. **Done 2026-12-02 (ER 015): all 54 points on one hash on 1, 2 and 8 threads, natively and in WebAssembly; no core change.**
- [x] **15.1 Scaling curves and the budget measured** (weight 10, **Sonnet**; hand to **Opus** if a curve is worse than linear and the cause is not obvious). The full sweep through the queue, median and fastest of 5, CPU load stated; B1 to B5 re-measured by the median rule; curves (time against nodes, craft, joints, wheels, pairs; speed-up 1 to 4 threads; browser copy share) as a small table per scene in the record and plotted on a local page. Where the time goes for the largest point of S2, S3 and S8 (solve, joints, contacts search, contact solve, union-find, estimate, sleep, copies). *Observable:* K1, and K2 judged row by row (met, missed with cause, stated). **Done 2026-12-02 (ER 015): K1 measured (the plot page is left to 15.10); K2 not met: S2 at 16 and 32 and S4 at 64 asleep missed, B3 missed by the median (8.90 ms, speed-up 2.47); 15.4 decides.**
- [x] **15.2 Far-from-origin harness and measurements** (weight 12, **Opus**). A host helper that moves a scene by `D` (nodes, terrain and grid corners, stamps, waves by whole wavelengths or still), the control-spread runner (eight one-ulp seeds at the origin), and comparisons per step: offset-subtracted positions, joint angles, slider positions, contact counts and depths, energy (internal and total), yields, breaks, freezes, clamps. Runs the K3 scenes at every distance and direction, the K4 ground and water checks, the K5 render error (f32 cast now, against f64) including the water shader's f32 copy and the effects layer, and K6's wide scene. Expected to find the sine limit in the water phase and the key clamp; it must find **where** each starts and whether anything else gives first (inertia sums, hull volumes, the estimate, sleep thresholds, the deform grid's whole-cell moves). No core change. *Observable:* a table per scene and distance in the record; every failure with the distance it starts at; the f32 error table. **Done 2026-12-02 (ER 015): non-chaotic scenes hold to 1 mm to about 1,000 km (the rover and gear fail at 10,000 km); the core water phase goes NaN silently between 3,000 and 4,000 km along a wave's axis; render f32 passes 0.1 mm only to about 2 km; chaotic crashes stay inside the control spread at their distance; K6 met; all native hashes equal; the deform grid was not exercised.**
- [x] **15.3 Teleport design and its checker** (weight 8, **Opus**). The world-frame inventory: every field of `World` and its parts, marked relative (unchanged by a move), world-frame (moved), cached per step (cleared or rebuilt) or global (not touched), with a reason each. The command's final encoding and refusals, the rounding bound on internal energy for a move, and the group and split rules. An invariant checker in the host (before and after a move: internal energy, joint states, locks, sliders, wheel units, servo targets, break groups, sleep, islands, pairs, flooding) and a reference oracle (the same craft built fresh at the destination where its state allows: a freshly assembled craft at rest). No core change. *Observable:* the inventory and design in the record; the checker passes on a "move" done by rebuilding the scene at the destination, and fails, as a negative control, on a deliberately wrong move (positions moved, a body's centre not). **Done 2026-12-02 (ER 015): inventory, encoding, refusals, rounding bound and group rules recorded; `src/teleport-check.ts` passes the arm, legs and raft rebuilt 10 m away (turned 90° for the arm) and 1,000 km away, against a control spread at both places, and fails both negative controls; the hopper at 1,000 km leaves its home run past the spread after its legs cycle (left to 15.2).**

**Decide.**

- [ ] **15.4 Decisions from the numbers** (weight 6, **Opus**). From 15.1: the extended budget fixed (rows kept, moved or dropped with a reason), B3's status by the median rule, any superlinear cost turned into a phase or a Later item. From 15.2: the range the core must hold (the consuming game's largest scene), whether the render origin is needed (expected yes) and at what distance it switches or whether it is always on, whether the core origin shift is needed and at what distance, and which far-scene fixes 15.5 makes. From 15.3: the teleport design frozen. Weights of 15.5 to 15.9 may be moved between them with a reason; a phase found unneeded is closed with its evidence and counts as done. *Observable:* every decision in the record with the number it rests on; this plan's "Settled" section updated; the roadmap checks unchanged or re-worded with a reason.

**Change the core (only what 15.4 decided).**

- [ ] **15.5 Far-scene fixes** (weight 8, **Opus**). Expected from the reading, confirmed or dropped by 15.2: the water phase reduced exactly before the sine (the position along each wave taken modulo its wavelength, or the phase kept in whole cycles plus a fraction), so waves hold at any distance; contact search keys taken relative to the search's own lowest cell so the clamp never binds inside the decided range; anything else 15.2 found. Chosen to keep every existing recording's bits where the scene is near the origin (the reduction only where it changes nothing nearby), and if a hash must move it moves once, listed. ABI bump if a command or read changes. *Observable:* the 15.2 failures that this phase owns pass at every distance in the decided range; every earlier recording replays (or is re-recorded once, listed).
- [ ] **15.6 Render origin** (weight 6, **Opus** for the read and its contract, **Sonnet** for the host paths). `rc_write_render` and the other position reads take a host origin in f64 and subtract before the f32 cast; `SimHost`, the craft page, skinned panels, effects, contact-pair drawing and the water shader's f32 copy all draw relative to it; the host moves it (by a whole power-of-two step, so shifts are exact) when the camera's target is past a stated distance from it. The core's state and hashes do not change. ABI bump for the read. *Observable:* K5 under 0.1 mm at every distance in the range; the shader and CPU water copies still agree; every recording ends on its hash with the layer on.
- [ ] **15.7 Teleport command** (weight 14, **Opus**). `CMD_SET_MOVE` and `CMD_MOVE_VESSEL` as designed in 15.3/15.4, the forced vessel check, the inventory applied (moved, cleared, unchanged), the staged transform in the state hash only once sent, `sendMove` in the host and in recordings. ABI bump. *Observable:* K9 on a single-craft move; the checker passes on every K7 part type nearby; every earlier recording replays to its hash.
- [ ] **15.8 Teleport tests per part, group and split** (weight 8, **Opus** for the caught booster, split and overlap cases; **Sonnet** for the per-part matrix). The K7 matrix (each part type nearby and far, three velocity modes, there and back) and K8's hard cases as tests in `core/tests/` and `test/`, each with a recording replayed on 1, 2 and 8 threads and in WebAssembly. *Observable:* K7, K8, K9.
- [ ] **15.9 Core origin shift, only if 15.4 needs it** (weight 6, **Opus**). A whole-world move toward the origin by a power-of-two multiple (exact for every node it brings closer), reusing 15.7's inventory for every vessel plus the terrain corner, the deform grid, stamps and the water phase; recorded as a command, hashed, applied at a stated distance by the host. If 15.4 found the core holds the needed range in f64, this phase is closed with that evidence and does nothing. *Observable:* if built, K3 holds past the distance where it failed before, and a shift mid-run changes the outcome no more than the control spread; else the 15.4 evidence.

**Pages and wrap.**

- [ ] **15.10 Pages** (weight 6, **Sonnet**). The craft page gains a "Scale" group (S2, S3, S4, S5 at a few points, the step time and per-part counts on the status line), a "Far" group (the same craft at 0, 10, 100 and 1,000 km with the render origin on and a toggle to show the old f32 jitter), and teleport buttons (nearby, far, there and back, move tower with booster) that send recorded commands. A local scaling-curves page reads the 15.1 rows. *Observable:* in a headless browser every new scene ends on Node's hash; no page errors; by eye the far craft does not jitter with the origin on and does with it off.
- [ ] **15.11 Wrap and demo** (weight 6, **Sonnet**; re-records and ticks **Haiku**). The suite green (`cargo test --release`, `pnpm test`, `pnpm typecheck`, through the queue), the roadmap checks ticked by what was proven, the package minor version, `docs/research/consumer-api.md` (teleport, render origin, the stated budgets and the range), and a narrated demo: the scale fleet with its step time, the same rover at the origin and 1,000 km, the f32 jitter and its cure, a teleported tower with its booster, and a destructible scene breaking after a move. Kokoro, one clip per segment, audio stream checked non-silent, kept local. The record closed with what the consuming game should know. *Observable:* all of K1 to K9 met or logged as missed.

Weights total 100.

## Traps

1. **Chaos is not drift.** A landing that breaks a leg or a ram can end differently from a one-ulp change at the origin. Comparing a far run to one origin run would blame distance for chaos; compare to the control spread (15.2).
2. **Timing on a busy machine.** B3 moved 25% between rounds. Every timing through `daxur queue run`, median and fastest of 5, load stated; no polling loops, one background script per sweep.
3. **Sleep hides the solver.** A parked fleet costs nothing because it sleeps. Measure awake and asleep separately and say which.
4. **Stand-ins.** A scale scene made cheap with rigid or never-live parts proves nothing (14.8). Use the destructible builds; the craft budget's refusals (node-mass ratio, substeps) are reported, not dodged with a lighter stand-in.
5. **NaN past the sine limit looks like a freeze.** The guards freeze an island on a bad number; far water scenes that "freeze" may be the sine returning NaN, not physics. Check the cause before blaming the solver.
6. **The key clamp is a cost cliff, not a wrong answer.** Past ±1,048 km (1 m cells) contacts stay correct but the search can go quadratic; measure cost, not only correctness.
7. **Off the terrain is flat.** A craft moved 100 km with the terrain left at the origin sits on the edge's flat extension and tests nothing about sampling. Move the terrain corner and grid with the scene.
8. **Waves move under a moved scene.** Shifting by `D` puts the craft on a different part of the wave. Shift by whole wavelengths along each wave or compare in still water.
9. **f32 hides in more than one place.** The render buffer is the obvious one; skinned panels, effects, the water shader copy and the contact drawing also cast. The render origin must cover all of them, or the jitter moves instead of going.
10. **A move is not exact.** `x + d` rounds; there and back is not the identity. Bound it (two ulps at the destination) instead of asserting bit equality.
11. **Stale world-frame state.** Anything a vessel keeps in world coordinates across steps (contact anchors, soft-ground spring state, cached wheel planes, aero frames, last pairs) must be moved or cleared, or the first step after a move yanks the craft back. 15.3's inventory is the cure; build nothing before it.
12. **A partial move tears a craft.** Moving some nodes of a connected set would stretch beams to breaking; the command moves whole vessels and refuses a group that is not closed.
13. **Forcing a vessel check moves hashes.** Only worlds that send the move force it, as collision did; old recordings must replay untouched.
14. **Potential energy is not a gain.** Moving a craft up adds `m g Δy` by intent; judge the move by internal energy.
15. **WebAssembly in Node is not the browser.** Both are measured and labelled; the browser number includes the worker copies.
16. **A core origin shift is a teleport of everything.** Build it after the teleport and reuse its inventory, never before.

## Not in this milestone

- Terrain tiles or a planet: the terrain stays one grid; a wide scene uses a coarse cell.
- Orbits, time warp and on-rails vessels.
- Threading inside one island, graph colouring, vector instructions.
- A GPU browser measurement.
- Detail levels for distant craft (roadmap Later).

## Later (listed, not planned)

- B3 headroom: the serial share (union-find, estimate, the browser's begin and finish), solving inside one island in parallel, sleeping barely loaded segments in flight.
- Terrain tiles that stream with the floating origin.
- Teleport with a soft arrival (velocity matched to a moving target, docking-style capture).

## Open questions

- [x] What is the largest scene the consuming game needs: the distance from the origin a craft may reach, and the width of one simulated scene? **Answered 2026-12-01 from the owner's research of the consuming game:** full physics runs within about 25 km of a local origin, and that origin is rebased when the controlled craft passes 20 km; planets, orbits and far bodies are handled outside the physics window (planet radius up to 6,371 km, bodies out to 1.5e11 m), so the engine's hard requirement is a stable, jitter-free scene within 25 km of the origin, with the origin shifted often and the controlled craft and nearby craft (within about 5 km) moved with it. The 100 km, 1,000 km and 10,000 km far runs stay as stress margins and to find where precision first fails, not as the requirement. Also from that research, to treat as phase 15.3 and 15.8 inputs: the game's current relocation sets position, rotation and velocity but does not clear wheel, leg or contact caches; a teleport of static bodies bypassed continuous collision and jittered; vessels never sleep; docked craft are merged into one body, not jointed; and the physics frame can be a spinning body-fixed frame, so a frame velocity may be added to every craft when the origin moves.
- [ ] Should the render origin be always on, or switch on past a distance? (Default: always on, moved in power-of-two steps; 15.4 decides from 15.2.)
