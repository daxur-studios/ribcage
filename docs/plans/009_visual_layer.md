---
type: Plan
title: Visual layer
description: Milestone 9 - a visual-only layer on top of the core's reads: meshes that tear along seams with particles over the gap, small wreckage handed to GPU debris, and ball-water splashes, wakes and dust that react to the craft, with a hard wall between it and the core's state.
timestamp: 2026-11-23T12:00:00.000Z
status: active
record: /docs/engineering-records/009_visual_layer.md
tags: [milestone-9, visual, seams, particles, debris, water, dust, headless]
---

# Plan 009: Visual layer

Evidence: [ER 009](/docs/engineering-records/009_visual_layer.md). Design: the [spec](/docs/research/node-beam-engine-design-spec.md) (Failure and breaking: seams and debris; GPU ball water and ball terrain; milestone 9), the [demo and media plan](/docs/research/demo-and-media-plan.md) (milestone 9: seam tearing, debris and splashes), and what milestone 8 left ([ER 008](/docs/engineering-records/008_collision_and_threads.md), "What milestone 9 should know").

**What this milestone adds.** What the player sees when a craft breaks and moves through its world. A mesh skinned to the nodes parts along a seam when the seam's beams are gone, and particles cover the opening. A wreck piece that no longer matters to play stops being simulated and becomes GPU debris. Water and ground react to the craft with splashes, wakes and dust, as a visual layer that never pushes back.

**Scope [assumption]:** the craft page and the scenes that already exist (hopper, rover, tall rocket, plane, raft, the collision scenes). No new part, no new command, no change to the core. If a phase finds it needs a core read that is missing, it adds one read-only export (as 8.12a did), logs it, and leaves the ABI's state and hash alone.

## What the code has today

Read against `master` at the start of the milestone; a builder re-checks these at the phase that needs them.

- `src/skin.ts` binds vertices to four nodes of a lattice cell and the page's shader places them; `src/panels3d.ts` skins floor, wall and deck panels. Nothing yet cuts a mesh.
- Segments and seams are in the core (milestone 5): a seam is the set of beams joining a child segment to its parent. `estimate.rs` already reads per-seam beams. A break is a core event (`Event { kind, index, value }`; for a break the index is a beam and its end nodes give the place).
- Craft pairs per step (`craftPairs`, 8.12a) give where two craft are pressed. A torn-off piece is its own vessel (`rc_vessel_*`).
- The page steps through `SimClient`; extra reads join the frame call only while asked for. `?jump=1` keeps everything on the page's thread (tests and demos use it). The render path is Three.js 0.187 with TSL, WebGPU first and WebGL 2 behind it.
- Water is a function of place and step, mirrored in TypeScript and in a 32-bit copy (`src/water-f32.ts`, about 3e-6 m from the core). The deform grid is readable and the page already uploads it.
- No particle system, no GPU compute path and no effect code exist yet.

## Settled before building

Numbers marked **[assumption]** were chosen for performant, semi-realistic and deterministic, and are re-checked by the phase named beside them.

### The wall (visual only)

- **One direction.** Effects read the core through the page's existing reads (positions, events, vessels, pairs, the deform grid, the water function). They never call a command, never write a buffer the core reads, and never feed a number back, not even a clamp.
- **A tripwire in the test, not a promise.** Every effect phase has a run of the same recording with the layer on and with it off, and the final state hash and the recording's checkpoint hashes must be equal. A hash that differs is a stop-and-log, not a fix: nothing is adjusted until the cause is written in the record.
- **No new state in the hash.** Effect state (particle pools, debris, seeds) lives in the page. It is seeded from the step number and ids, never from the wall clock or `Math.random`, so a replayed recording shows the same effect on any machine (headless-testable), though no test may ever treat it as physics.
- **Static check.** A test scans `src/effects/` for imports of command builders, `World` writers and the core's write exports, and fails on any.

### Tearing meshes

- **Cut in advance, opened on events.** The mesh is pre-cut along seams (spec). Each seam has a list of its beams; when every beam of a seam is broken the two sides stop sharing vertices, as a per-seam open flag. Interior breaks never cut (spec).
- **Opening is a gap, not a simulation.** Each side follows its own nodes (the skin already does); the gap is whatever the nodes do. Particles cover it for a fixed number of steps **[assumption: 90 steps, checked by eye in 9.1]**.
- **Where:** the seam's beam end nodes give the spawn line; the fed-in contact pairs add where it was pressed.

### Debris

- **Which pieces.** A vessel with at most `N` nodes **[assumption: 12 nodes and under 40 kg, set in 9.4]**, not touching a larger vessel's island, once it has settled or left the scene. The wreck's mass, centre and velocity come from `rc_vessel_props`.
- **Handing over is one-way.** A piece becomes debris in the renderer only. The core keeps its vessel as it is (the wall above); the renderer simply stops reading its nodes, draws instanced debris, and the page's debris moves by its own cheap rules (ballistic, ground height, no craft contact). A piece still in play keeps its mesh.
- **Pool:** a fixed-size instance pool **[assumption: 4096 pieces]**, oldest recycled first, so the cost is bounded.

### Ball water and dust

- **First use only (spec):** visuals, balls pushed by the craft, never pushing it. Splashes, wakes, spray and dust.
- **GPU first, a CPU twin for tests.** Each effect is written once as a plain-number update (headless-testable) and once as the TSL version, the way `skin.ts` pairs with the shader, with a test that the two agree.
- **Inputs:** node speeds and positions near the surface, the water function, the ground height and the deform grid. Spawns happen where a node crosses water or ground fast enough (the thresholds are the effect's own numbers, not the core's).

### Measuring

- **The headless harness, not the in-app pane.** All frame costs and effect counts are measured through `test/threads-browser.test.ts`'s approach (a headless browser, real workers, timings through the machine's test queue), because the in-app pane is hidden and throttled (ER 008). A number from the pane does not count.
- **Budget [assumption]:** the visual layer adds at most 2 ms per frame on the reference scenes in the headless harness with 4 pool workers, and zero to the core's step (which it never touches). Set by the machine the budget was set on; re-stated, not moved, if it misses.
- **Run through the machine's test queue.** Every timed or heavy run goes through it, with the CPU share at the start recorded next to the result.

## Phases

Each phase ends with passing tests (`cargo test --release`, `pnpm test`, `pnpm typecheck`), every golden replaying to its hash with the layer off and on, ticks the matching roadmap check if it proves one, and logs a dated section in the record. "Build with" is the model for the session; mechanical follow-ups go to Haiku. The headless tests and the debug tool come first in each effect.

Order: 9.0 → 9.1 → 9.2 → 9.3 → 9.4 → 9.5 → 9.6 → 9.7 → 9.8 → 9.9 → 9.10, then 9.11 and 9.12 (follow-ups found at the wrap).

- [x] **9.0 The visual-only wall and the headless harness.** Build with: Sonnet.
  `src/effects/` with a frame input type (positions, events, vessels, pairs, step number) and nothing else; the layer-off versus layer-on hash test over every committed recording; the static import scan; the headless frame-cost harness (the thread test's pattern) with a stub effect to prove the cost is measured outside the in-app pane.
  **Test:** every recording ends on its recorded hash with the layer off and with a stub effect on; the scan fails on a planted command import and passes on the tree; the harness prints per-frame effect milliseconds for a stub.
  Done when: no effect can change the core, and a frame cost can be measured headless.
  Demo: skip.

- [x] **9.1 Seam tables and a tear debugger.** Build with: Sonnet.
  Per seam, the beams it holds and its two vessels' vertex sets (`src/effects/seams.ts`), built from the craft's segment and seam data the page already has; a debug view that colours each seam by broken fraction and marks fully open seams, and a headless dump of `{seam, open_step}` for a scene.
  **Test:** on the hopper's hard landing, the dump lists the same seams as the core's own broken beams say (a seam is open exactly when all its beams are broken); an interior break leaves its seam closed; the dump is equal run twice and on 1 and 8 threads.
  Done when: the page knows, from events alone, which seams are open and when.
  Demo: skip.

- [x] **9.2 Meshes tear along open seams.** Build with: Sonnet; Opus only if the skin maths needs a split binding. Ticks nothing yet.
  Panels and the craft's skinned meshes are pre-cut at seams (each vertex belongs to one side); an open seam stops sharing the seam row's vertices, so the sides move apart on their own nodes. Plain-number reference first (`shadeVertex` per side), then the shader.
  **Test:** a closed seam's two sides give the same positions as the uncut mesh to 1e-12 (reference) and the shader's 32-bit copy agrees within the skin test's bound; after the seam opens, each side equals its own nodes' skinning; no vertex is on both sides after the cut; layer off and on gives one hash.
  Done when: a mesh opens exactly where its seam opened, by the numbers.
  Demo: skip.

- [x] **9.3 Particles over the gap.** Build with: Sonnet. Ticks "Meshes tear along seams when the seam beams break, with particles covering the gap."
  A bounded particle pool (CPU twin and TSL) spawned along an opened seam's line for 90 steps, seeded by step and seam id; debug tool shows spawn lines and particle counts.
  **Test:** on the hard landing and the plane's snapped wing, a seam's open step starts its spawn within one step, the count is bounded by the pool, the particles' bounding box covers the seam's gap line at the open step (the gap is never seen bare), the CPU twin and the shader agree, the same recording gives the same particles twice, and the hash is unchanged with the layer on.
  Done when: tearing is seen with the gap covered, and the numbers say so.
  Demo: segment 1 of the milestone demo (the hard landing and the wing, slowed).

- [x] **9.4 Debris selection and its debug view.** Build with: Sonnet.
  The rule from "Debris" as a pure function of vessel props and island contact; a debug overlay marking pieces chosen, and a count per step.
  **Test:** on the collision scenes the chosen set is what the rule says by hand; a large vessel never qualifies; a piece touching a large craft does not qualify until it separates; a hand-off is one-way (a piece does not return); the rule is equal run twice.
  Done when: which pieces become debris is decided and visible.
  Demo: skip.

- [x] **9.5 Small wreckage becomes GPU debris.** Build with: Sonnet. Ticks "Small wreckage becomes GPU debris."
  Instanced debris from the pool, starting from the piece's mass, centre and velocity at hand-off, moving by ballistic rules and resting on the ground, with the mesh of the piece no longer read after the hand-off.
  **Test:** on the plane into the tall rocket and the hopper on the rover, the number of simulated nodes the page reads falls by the pieces' node count at the hand-off; debris starts within a node radius of the piece's centre and at its velocity; the pool stays bounded under 10,000 spawn attempts and recycles oldest first; the CPU twin and the shader agree; layer on gives the recorded hashes; headless cost per frame is stated against the budget.
  Done when: wreck pieces leave the simulation's draw and appear as debris with the same start.
  Demo: segment 2 of the milestone demo.

- [x] **9.6 Splash and dust triggers and their debug view.** Build with: Sonnet.
  The trigger rules from "Ball water and dust" as pure functions of the frame input (a node crossing the water surface or ground fast enough; a wheel or skid on soft ground), a debug overlay of triggers and the raft's wake line.
  **Test:** the hopper's pod entering water at 68 m/s fires a splash at the entry point within a step of the crossing; the rover on mud and sand fires dust only on soft ground and rock fires none; a resting raft fires no splash; triggers are the same twice and on 1 and 8 threads.
  Done when: it is known, from reads alone, where and when water and ground are disturbed.
  Demo: skip.

- [x] **9.7 Ball-water splashes and wakes.** Build with: Sonnet; Opus if the ball update cannot stay one-way and bounded.
  Balls on the CPU twin first, then the GPU: pushed by node motion near the surface, returned to the water function by their own spring, never read by the core.
  **Test:** a splash's ball count and the height it reaches grow with entry speed (monotonic over 10, 30 and 68 m/s); a wake behind the raft lies along its track; the balls never exceed the pool; the twin and the shader agree; hashes unchanged with the layer on; headless cost per frame.
  Done when: water answers a craft, visibly and measurably, and the craft cannot feel it.
  Demo: segment 3 of the milestone demo.

- [x] **9.8 Dust and ground effects.** Build with: Sonnet. Ticks "Ball-water splashes, wakes and dust react to the craft (visual only)" together with 9.7.
  Dust balls from wheels, skids and the hopper's engine plume on sand and snow, tied to the deform grid's changes; rock throws none.
  **Test:** dust counts follow surface material (sand and snow more than mud, rock none); the hopper's landing throws a ring; the layer's hash test over every recording; the twin and the shader agree.
  Done when: ground answers a craft, and rock stays clean.
  Demo: segment 4 of the milestone demo.

- [x] **9.9 Everything together, measured headless.** Build with: Sonnet.
  All effects on in the reference scenes (the hard landing, the plane and rocket, the raft entry, the rover on sand) in the headless harness with 4 pool workers, through the machine's test queue; the layer on versus off over every recording.
  **Test:** frame cost against the 2 ms budget, stated per scene with the CPU share at each start; zero change to the core's step time within noise; every recording's hash equal with the layer on and off; no page error.
  Done when: the layer meets its budget and the wall holds, on the same evidence.
  Demo: skip.

- [x] **9.10 Milestone wrap and demo.** Build with: Sonnet.
  Tick the three roadmap checks the phases proved, update the two percentages, close the plan. The milestone demo: five narrated segments (the tear and its particles, the debris, the splash and wake, the dust, and the numbers: the hash equal with the layer on and off and the frame cost). One local Kokoro clip per segment (`af_heart`), each passed as the segment's `audio:`, never narration off; check the encoded file has an audio stream that is not silent. Videos stay local under `artifacts/videos/`.
  **Test:** the demo file has audio of the video's length and a mean volume above silence; the tree is committed with only the edited files.
  Done when: milestone 9 is 100% and the demo is recorded.
  Demo: the milestone demo. (Recorded earlier and kept local; the wrap did not record another.)

- [x] **9.11 Pieces that separate take their faces with them.** Build with: Sonnet for the rule and the test; Opus only if the re-binding cannot stay one-way. Ticks nothing (the three milestone 9 checks stand).
  Found at the wrap: 9.2 cuts a mesh only along a seam whose beams are **all** broken, but the core separates pieces by connectivity, and a plane's break-up (the hard pull page scene) cuts through the tail and both tailplanes along partly broken seams and inside segments. There 188 of 1184 triangles (432 of 3132 vertex copies) are still bound to nodes of two vessels, 100 m apart, and drawn as stretched grey faces across the gap (see ER 009, 2026-11-24, wrap). The spec says interior breaks never cut; this phase decides, with the owner, whether a vessel split counts as a cut.
  Plan: the mesh is already cut per triangle, so add a second, event-driven cut key: a vertex copy whose bound nodes lie in more than one vessel (from the vessel read the page already holds) is re-bound to the nearest nodes of one vessel, the side taking the majority of its weight, as 9.2 does for a seam. Read-only, bounded, no core change.
  **Test:** on the plane hard pull at its end, no triangle has a vertex bound across two vessels; before any split nothing changes (closed mesh equals the uncut mesh to 1e-12); the cut equals the vessel division after a second split; layer off and on gives one hash; the layer's cost stays under the 2 ms budget (9.9's scenes, measured again).
  Done when: no rendered face connects two vessels.
  Done: a vessel split counts as a cut for faces only (`TearMesh.sync` takes the vessel read; one copy per triangle corner in the rig); see ER 009, 2026-11-25.
  Demo: skip.

- [x] **9.12 Rebinding stays near its nodes.** Build with: Sonnet.
  Found after 9.11: `#rebind` accepted any non-flat tetrahedron, so rebound copies were extrapolated up to about 20x (weights summing to 20) and flew with a lever arm: 96 of 1184 triangles still stretched more than 10x at step 600 of the hard pull, with no unbroken beam stretched.
  Done, after a follow-up: a first clamp (negative weights to zero) removed the stretch but squashed the wing and tail plates into thin hulls, so the wreck lost its wings. Now no weight is changed. A rebound triangle is bound whole, all three corners to one tetrahedron of its own piece's nodes; the search widens (8, 16, 24 nearest nodes) until a tetrahedron holds every corner with weight magnitudes summing to at most `MAX_WEIGHT_SUM` (3), avoiding tetrahedra already torn apart. A vessel split gives the triangle to the vessel that holds it best. A triangle nothing holds, or one later drawn with an edge over `STRETCH_HIDE` (3) times its rest length because its piece tore inside, is hidden (a crack, not a spike). At step 600: area 141.4 of 142.2 m² uncut, no triangle over 3x its rest edges (136 before), 69 of 1184 hidden, longest edge 14.8 m to 2.7 m.
  **Test:** `test/tear-vessels.test.ts` after the first split: largest weight sum at most 3, no rendered edge more than 1 m over three times its rest length, no unbroken beam stretched over 1.5x, and the area at step 600 within 10% of the uncut area; `test/tear.test.ts` allows an opening to move only hidden triangles (under a quarter). Layer and hashes unchanged, 2 ms budget holds (plane 0.34 ms mean).
  Demo: skip.

## Roadmap checks and where they are proved

| Roadmap check | Proved in |
| --- | --- |
| Meshes tear along seams when the seam beams break, with particles covering the gap | 9.1 to 9.3 |
| Small wreckage becomes GPU debris | 9.4, 9.5 |
| Ball-water splashes, wakes and dust react to the craft (visual only) | 9.6 to 9.8, with 9.0 and 9.9 holding the wall |

## Not in this milestone

- Two-way ball fluids that drive gameplay, and anything that moves the core's state from the renderer (spec: later).
- Heat glow, re-entry effects, fire.
- Detail levels for distant craft.
- Sound.

## Open questions

- [x] Is 2 ms per frame the right budget for the whole layer, or do the effects need a per-effect line? Kept at 2 ms for the whole layer; re-judged in 9.9: measured 0.03 to 0.44 ms with every effect on, so 2 ms stands as one line for the whole layer, no per-effect lines (see the 9.9 record).
- [ ] Does debris keep a vessel in the core forever (a cost for crowded wrecks, the B4 problem), or should a later pass let the core retire a hand-off piece? That would be a core change and break the wall; not for this milestone, but 9.5 measures how many pieces it leaves.
- [ ] Which of WebGPU and WebGL 2 the debris and ball passes need as a minimum; checked in 9.5 and 9.7 under both, as 3.8 did for the skin.

## Open risks

- The effect update drifting out of step with the core under time controls (pause, single step, slow motion): effects are driven by the core's step number, not frames, and 9.3 and 9.7 check pause and single step.
- A visual change that someone later "improves" by reading a core buffer it should not: the static scan in 9.0 and the on and off hash test are the guard.
- Headless timings are noisy; every cost is the median of several runs through the test queue with the CPU share stated.
