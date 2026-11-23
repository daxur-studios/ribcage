---
type: Plan
title: Collision and threads
description: Milestone 8 - islands solved on worker threads with the same bits as one thread, a fixed-order merge of everything islands write, surface flags and coarse shapes from the generators, a deterministic three-level contact search, push-only craft-against-craft contacts through the one distance function, islands joined by contact, spawning and docking that never fling parts apart, and a performance budget the benchmark must meet.
timestamp: 2026-11-21T12:00:00.000Z
status: active
record: /docs/engineering-records/008_collision_and_threads.md
tags: [milestone-8, collision, contact, islands, threads, determinism, benchmark]
---

# Plan 008: Collision and threads

Evidence: [ER 008](/docs/engineering-records/008_collision_and_threads.md). Design: the [collision and threads brief](/docs/research/collision-and-threads-design-brief.md) (the source for everything below), the [core layout rules](/docs/research/core-data-layout.md) (binding: rules 4 to 9 and the determinism list above all), the [spec](/docs/research/node-beam-engine-design-spec.md) (Collision; Threads; open questions on hosting and the performance budget), and what milestone 7 left ([ER 007](/docs/engineering-records/007_ground_and_water.md), section "2026-11-21 (phase 7.11)": "What milestone 8 should know").

**What this milestone adds.** Two craft can hit each other, bend and break where they touch, and come apart or tangle; a part spawned or docked overlapping another separates gently. Islands, which today are always one per connected structure, are joined for one step when craft touch, and every island is solved as its own task on any thread, with the same state hash on 1, 2 and 8 threads and on the single-thread path. In the browser the simulation runs in a worker with a small pool beside it. The benchmark gets a budget in numbers and meets it.

**Scope [assumption]:** still a test bed. Existing parts and craft (the hopper, the rover, the tall rocket, the plane, the raft), the craft page and one new benchmark scene of many craft. No self-collision inside one vessel (a craft folding onto itself), no new part generator, no docking port part (docking is a command that welds two rings), no continuous collision, no vector instructions inside an island.

## What the code has today

Read against commit `bdbfe1c` before planning; a builder re-checks these at the phase that needs them.

- `core/src/island.rs`: `build_islands` is a union-find over movable nodes, bodies and joints, roots by lowest index, rebuilt every step. Two separate structures are already two islands.
- `core/src/sim.rs`, `step_inner`: one loop over islands that finds ground contacts, picks substeps, solves and joins events in island order; then `copy_back`, `breach_pass`, `stamp_ground`, `flood_pass`, `vessel_after_solve`, the estimate and sleeping, all on one thread. `stamp_ground` already reads every island after the loop and applies one `min` per vertex.
- `core/src/solver.rs`: `Endpoint` already has `Node`, `Fixed`, `Point(a, b, t)` (a point on a beam, from phase 3.3) and `Riding(body, local)`. A craft contact needs no new endpoint kind.
- `core/src/contact.rs`: ground contacts only, found per island from the island's own buffer and the terrain. Margin `|v| Δt + ½ |g| Δt² + 0.01 m`.
- `core/src/vessel.rs`: vessels are connected pieces, but ids exist only after the first split (`Vessel::ever`); two craft spawned apart are both "vessel 0" until a check runs.
- Generators (`src/parts/`): each node has a `radius`; each part emits one coarse `capsule` that the assembler places in the craft and nothing sends. No surface flag on nodes or beams. Tanks and the pod emit closed hull triangles (7.5).
- `ABI_VERSION` is 20; command kinds run to 31. The page talks to the core through `src/core.ts` on the main thread; there is no worker and the local server sends no cross-origin isolation headers.

## Settled before building

Decided here and logged in this plan (the record starts at 8.1). A builder follows them; changing one is a logged decision with a reason. Numbers marked **[assumption]** were chosen for performant, semi-realistic and deterministic, and are re-checked by the phase named beside them.

### Threads and the merge

- **An island task is a pure function.** `solve_island_task(&mut Island, &Shared) -> IslandOut`, where `Shared` is read-only for the whole solve phase: terrain (with the deform grid as it was at the step's start), surface table, water, materials, world settings. `IslandOut` holds the island's events, its ground-stamp requests, its contact impulses and its counters (clamped nodes, substeps, contact counts). Nothing in a task writes to `World`. This is a refactor of today's loop body, not new physics; every golden must replay to its hash.
- **Native threads with no new dependency.** `std::thread::scope` over a fixed pool size set by `World::threads` (default 1; not in the state hash, since it must not change results). Islands are handed out by an atomic counter in island order; outputs are stored by island index, never by completion order. **[decision]** No rayon: it adds a dependency for a 20-line pool and its work stealing is harder to reason about in a test that forces orders.
- **A test-only order shuffler.** A debug setting runs island tasks in reversed or a fixed permuted order on one thread. Combined with 1, 2 and 8 real threads it is the proof that no task reads another's output.
- **One merge, in island order, on one thread.** After every task: copy back, events joined, contact impulses added to the estimate, stamp requests applied, then the existing breach, flood, vessel, estimate and sleep passes, unchanged. **The stamp requests are made inside the task** from the island's own buffer (today they are made after copy-back from `world.pos`), so the merge only applies them; the grid still takes the `min` per vertex, which is order-free, and the requests are applied in island order anyway so the arithmetic is the same on every run.
- **Fast mode stays off in deterministic mode.** Nothing here touches the substep rule.

### Collision shapes and flags

- **Surface flags come from the generators.** Each `PartNode` and `PartBeam` gains `surface: boolean`. A generator marks the nodes and beams of its outer skin (for a part with a hull, exactly the hull triangles' nodes and edge beams; for legs, trusses and wings, the outer rails and their nodes). Interior bracing never collides. New `CMD_SET_COLLIDE` sends the flag per node and per beam as two bit arrays (`node_collide`, `beam_collide`, rule 3). A world that never sends it has no craft collision and hashes as before.
- **One coarse capsule per part, now sent.** New `CMD_ADD_COARSE_SHAPE` (part id, two node indices that carry it, radius): the capsule's ends ride two of the part's own nodes, so it moves with the part with no pose of its own. The assembler picks the two nodes nearest the capsule's ends and grows the radius until every surface node of the part is inside. Storage: `shape_a`, `shape_b`, `shape_radius`, `shape_vessel`.
- **The gap rule.** No opening in a part's surface net is wider than the smallest surface sphere in the game, the **probe diameter**, 0.10 m **[assumption, checked in 8.3 and 8.9]**. Measured by the part budget on every hull triangle and every surface quad: the largest circle inside it that touches no node sphere and no beam capsule must have a diameter below the probe's. A part that fails gets larger surface radii from its generator; if that makes a shape too fat by eye, 8.9 adds triangle tests against the hull triangles that already exist.

### Finding contacts

Once per 60 Hz step, after commands and before islands are built, on one thread to start (`core/src/collide.rs`):

1. **Vessel against vessel:** an axis-aligned box per vessel over its surface nodes' spheres, grown by the margin. Overlap by sort and sweep on the x axis over boxes sorted by `(min x, vessel id)`.
2. **Part against part:** coarse capsules of the two vessels, capsule-against-capsule distance under the margin.
3. **Surface against surface:** spheres and capsules of the overlapping parts. A uniform grid of cell size 1 m **[assumption, checked in 8.4]**, each item keyed by an integer cell key `(ix, iy, iz)` packed into a `u64`, the key list sorted, neighbours found by walking it. No hash map anywhere.

- **Pairs are sorted before use** by `(kind, lower feature index, higher feature index)`, duplicates removed. A sphere against a capsule that has that sphere's node as an end is dropped; a capsule against a capsule sharing a node is dropped.
- **Margin:** gap under `|Δv| · Δt + 0.01 m` (relative speed of the two features at the step's start, plus the same skin as ground contacts). Thin fast objects can pass through; the movement clamp bounds how far.
- **Same vessel never collides with itself.** Vessel ids must exist for every node at every step: the first `CMD_SET_COLLIDE` forces a vessel check, and every spawn command that adds an unconnected structure marks the vessel check pending. **[decision]** Self-collision is a later pass.

### The contact constraint

- **A push-only distance constraint through `solve_distance`'s maths** (rule 6), with `Endpoint::Node`, `Endpoint::Point` or `Endpoint::Riding` on each side. The pair's features, the parameter along each beam and the normal are fixed for the step; the depth is re-measured each substep from current positions along the fixed normal. A push only: a separating pair gets no pull.
- **Friction:** after the push, sideways slip at the contact during the substep is cancelled up to `μ` times the push, the same function as ground friction (`ground_friction`) with a moving second end. One craft-on-craft coefficient, `μ = 0.5` **[assumption]**, a world setting.
- **No bounce.** Craft are structures; restitution zero.
- **Recovery speed cap 2 m/s** **[checked in 8.7: kept]**: overlap present at the step's start is removed no faster than 2 m/s · h per substep, split from the velocity as the rock contact already does, so old overlap never becomes speed.
- **Rigid against rigid only.** Craft contacts are hard (compliance zero) whatever ground the craft stand on. **Who takes the load in a stack on soft ground:** the upper craft pushes on the lower through a hard contact, the lower one on the ground through its compliant one; only ground contacts stamp the grid, so the dent comes from the node that touches the ground, never through the upper craft. **[decision]**
- **Solve order inside a substep:** beams, joints, ground contacts (as today), then craft contacts in sorted pair order. One pass per substep (the small-steps form); 8.8 adds a second contact pass only if the resting test fails.
- **Waking:** a contact pair touching a sleeping segment wakes it and its neighbours before islands are built, through the existing wake path, with the momentum checks of 5.8.
- **Events:** `contact_began` per vessel pair the first step they touch (rule 8 order: ascending lower vessel, then higher), for the page and for tests. No event per feature pair.

### Islands joined by contact

- After contacts are found, a union-find over vessels joins any two vessels with a contact pair or a live beam between them (docked). Then `build_islands` runs as today on the joined groups; an island's root stays its lowest movable node. Pinned and static ground never join islands.
- Contacts are fixed for the step, so islands cannot start interacting mid-step: solving them separately is exact. Each island keeps its own substep count; two joined craft take the larger.

### Spawning and docking

- **Spawn overlapping:** ~~no special code~~ **[changed in 8.7]** two vessels that first meet already overlapping deeper than one step's recovery (`recovery · Δt`, 3.3 cm at 2 m/s) are *ghosted*: their pairs are dropped (no contact, no island join) and each step the two are moved apart level, across gravity, by `recovery · Δt` in all, split inversely to mass, positions only, until no pair of theirs overlaps. Local contacts lock crossed hollow walls and yield beams (ER 008, phase 8.7). Shallower spawned overlap is left to the contacts.
- **Docking is a command.** New `CMD_DOCK` (ring A nodes, ring B nodes): beams between matched ring nodes with each new beam's rest length set to its current length, so a weld starts with no stored force; the two vessels become one at the next vessel check. Undocking is `CMD_BREAK_BEAM` on those beams (exists).

### Water on colliding craft

- Buoyancy stays per hull triangle with no knowledge of other craft: two hulls in one sea each get their own lift. A craft inside another's compartment (a docked pod) would get lift for volume already displaced; **[decision]** not handled here, listed as a later pass, and the raft collision scene avoids it.
- A collision that tears a hull breaks beams through the ordinary break pass, so `breach_pass` sees it with no change. 8.10 tests it.

### Browser threads

- **The simulation moves into a worker.** `src/core.ts` keeps its API; a new `src/sim-worker.ts` holds the core and a thin message layer (step, commands, read buffers). The page code does not change beyond the wrapper (the brief's milestone 2 requirement).
- **Island tasks travel as copies, not shared memory [decision, re-checked in 8.11].** The simulation worker packs each island to bytes, sends it to one of `k` pool workers that each hold their own core instance, and merges the returned buffers in island order. This needs no shared memory, no cross-origin isolation headers, no nightly Rust and no atomics target, so it works on any host and leaves the spec's hosting question open without blocking. The cost is the copy; 8.11 measures it, and if copies exceed 25% of the solve on the benchmark scene, the shared-memory build (nightly, atomics, the two isolation headers) is planned as a follow-up, not built here. Current Rust and browser documentation is read at 8.11, as the brief asks.
- **Single-thread fallback** is the same simulation worker with a pool of zero: it solves islands itself in island order. If workers cannot start at all, the page falls back to the main-thread core of today.

### Determinism and goldens

- New command kinds from 32: `CMD_SET_COLLIDE` (32), `CMD_ADD_COARSE_SHAPE` (33), `CMD_DOCK` (34), `CMD_SET_CONTACT` (35: craft friction, recovery cap). `ABI_VERSION` 20 becomes 21 in 8.3, 22 in 8.5, 23 in 8.6 (the test-only join export removed) and 24 in 8.7; each mirrors the kinds in `src/commands.ts` and keeps the recording decoder accepting every earlier ABI.
- Collide flags, coarse shapes and contact settings enter the state hash only once sent. The committed recordings (`weak-bridge.rcrd`, `tower-collapse.rcrd`, `hard-landing.rcrd`, `hard-landing-rigid.rcrd`, `plane-circuit.rcrd`, `raft-breach.rcrd`) send none of the new commands and replay to their hashes at every phase, on 1 and 8 threads from 8.1 on.
- `step_inner` order from 8.6: commands; sleep before solve; thrust, air, water, `take_forces`; vessel ids if pending; **find craft contacts; wake touched segments; join vessels**; build islands; **island tasks (any thread)**; **merge in island order**; breach, stamp, flood, vessel split, estimate, sleep.

## The performance budget

The roadmap's open item, set here **[decision]**. The core gets half of a 60 Hz frame (8.3 ms); the other half is the renderer's. Measured natively in release, as 7.11 did (`core/examples/m7_share.rs` grows into `core/examples/m8_bench.rs`), on the development machine with 4 threads; the browser number is the WebAssembly build in a headless browser with 4 pool workers.

Baseline, 7.11 per step, native, one thread: rover 0.37 to 0.41 ms, hopper landing 1.28 to 1.43 ms, plane 1.1 to 1.3 ms, free climbing rocket 1.13 ms, raft 0.15 ms asleep and 0.5 ms live.

| scene | what it is | budget per step |
| --- | --- | --- |
| B1 one craft | each 7.11 scene, collision on, 1 thread | within 10% of its 7.11 time (no single-craft regression) |
| B2 two craft colliding | the hopper landing on the rover (8.10) | at most 3.0 ms native, 1 thread |
| B3 many craft | 8 hoppers and 8 rovers awake on the landing field, apart, plus 40 loose wreck pieces (about 1,900 nodes, 7,700 beams) | at most 6.0 ms native on 4 threads; at most 8.3 ms in the browser on 4 pool workers; speed-up over 1 thread at least 2.5 |
| B4 chain | the same 16 craft parked touching in a row (one island) | at most the one-thread B3 time plus 15% (it cannot be parallel; trap 1 and 6) |
| B5 contact search | the craft contact search alone on B3 | at most 10% of the B3 step |
| Fallback | B3 with threads off, native | stated, not budgeted (about 15 ms expected: 30 Hz, acceptable as a fallback) |

The roadmap check "the benchmark meets the performance budget" is B1 to B5 all met. If B3 fails only because craft in flight never sleep (ER 007's note), the sleep rule is the first thing revisited, as a logged decision, not inside this milestone.

## Phases

Each phase ends with passing tests (`cargo test`, `pnpm test`, `pnpm typecheck`), the goldens replaying to their hashes (from 8.1 on, on 1 and 8 threads), ticks the matching roadmap check if it proves one, and logs a dated section in the record. "Build with" is the model for the session; mechanical follow-ups go to Haiku. 8.1 to 8.10 are headless; the browser comes in 8.11.

Order: 8.1 → 8.2 → 8.3 → 8.4 → 8.5 → 8.6 → 8.7 and 8.8 (side by side: neither adds what the other needs; 8.7 adds `CMD_DOCK`, so 8.8 takes the next ABI if it needs one) → 8.9 → 8.10 → 8.11 → 8.11a → 8.12a → 8.12 (8.13's benchmark half can run beside it) → 8.13.

Roadmap checks (a quarter of the milestone each): "two craft collide and damage each other" in 8.10; "docked or spawned parts never explode apart" in 8.7; "islands solve on worker threads with the same result as single-threaded, with a single-thread fallback" in 8.11; "the benchmark meets the performance budget" in 8.13 (with "(budget still to be set)" replaced by the table above in this phase's first commit).

- [x] **8.1 Island tasks on threads, identical to one thread.** Build with: **Opus** (the refactor must change no bit, and the test is the guarantee every later phase leans on).
  `solve_island_task` and `IslandOut` from "Settled"; `Shared` built once per step; the native pool on `std::thread::scope` with `World::threads`; the test-only order shuffler; outputs stored by island index. Ground contacts are still found inside each task. No collision yet. A new scene in `core/tests/threads.rs`: 16 hoppers dropped apart on sand with sleeping on (16 islands).
  **Test:** every golden replays to its hash on 1, 2 and 8 threads and with tasks reversed and permuted; the 16-hopper scene gives one hash for every thread count and order over 600 steps, natively and in WebAssembly (1 thread there); a grep test that `solve_island_task` and everything it calls take no `&mut World`; the maths scan test passes.
  Done when: thread count and task order provably cannot change a result.
  Demo: skip.

- [x] **8.2 The fixed-order merge, stamps first.** Build with: **Opus** (ground writes are the one place two islands share state).
  Stamp requests made inside the task from the island's own buffer (positions after its last substep, not `world.pos` after copy-back); the merge applies outputs in island order: copy back, events, estimate impulses, stamps. A counter of stamp requests per step in `StepStats`. Two rovers driving through the same patch of mud side by side, and two hoppers landing on one patch of sand, as headless scenes.
  **Test:** the stamp requests made in the task are bit-identical to today's for every milestone 7 scene (the goldens and 7.3's ground scenes replay unchanged); the two-rover and two-hopper scenes give the same deform grid (its hash) and the same state hash on 1, 2 and 8 threads, reversed and permuted; a unit test applies one step's requests in every one of the 24 orders of four islands and gets one grid.
  Done when: everything islands write is merged in one fixed order, and shared ground is proven order-free.
  Demo: skip.

- [x] **8.3 Surface flags, coarse shapes and the gap rule.** Build with: Sonnet (generator work on the 4.2 pattern; hand back to Opus only if a part cannot meet the gap rule by radii alone).
  `surface` on `PartNode` and `PartBeam` in every generator; `CMD_SET_COLLIDE` and `CMD_ADD_COARSE_SHAPE` sent by the assembler; storage and hash in the core; the gap rule added to the part budget with the probe diameter. ABI 21. The craft file format is unchanged (flags and shapes are derived from part parameters).
  **Test:** every part and every committed craft passes the gap rule, or the generator's surface radii are changed and each change is logged with the part's new mass and substeps (budgets of ER 004 still met); every coarse capsule contains all its part's surface spheres; interior nodes are unflagged (counted per part, stated); the hopper file still loads and saves byte for byte; the goldens replay; a world with no `CMD_SET_COLLIDE` hashes as before.
  Done when: every craft knows its skin and every part has a coarse shape.
  Demo: skip.

- [x] **8.4 The contact search.** Build with: **Opus** (determinism of the grid and pair order, and the margin).
  `core/src/collide.rs`: vessel boxes and sort and sweep, coarse capsule pairs, the sorted cell-key grid for surface features, pair kinds and sorting from "Settled", the same-vessel rule and the vessel id guarantee. Pairs are listed only (a debug dump, `World::craft_pairs()`), not solved. Search timing added to `StepStats`.
  **Test:** on 200 random scenes of 2 to 8 craft (seeded in the test, not the core), the pair list equals a brute-force all-pairs search exactly, including order; a pair whose gap is just under and just over the margin is in and out; no pair inside one vessel; spawn order changed gives the same pairs up to index renaming; cell size 0.5, 1 and 2 m give the same pairs (cell size changes only speed; the chosen size is logged with its search time on B3's layout); the goldens replay.
  Done when: the engine knows, deterministically, which features may touch this step.
  Demo: skip.

- [x] **8.5 The craft contact constraint.** Build with: **Opus** (push-only, friction with two moving ends, riding ends, the recovery cap).
  Pairs become constraints solved after ground contacts in every substep, through `solve_distance`'s maths with `Node`, `Point` and `Riding` ends; friction through the ground friction function; the recovery cap; `CMD_SET_CONTACT`; contacts in empty space only (islands still per vessel, so this phase puts both test craft in one island by a test-only beam-free join flag). ABI 22.
  **Test:** sphere-sphere, sphere-capsule and capsule-capsule hand cases (depth, direction, the parameter along each beam, the push split by inverse mass); two craft colliding head-on and off-centre in empty space keep total linear and angular momentum to 1e-12 relative; a contact with a riding end pushes the body as a node would (the 5.3 riding test pattern); a block sliding on a block stops at `μ` within 2%; no pull on a separating pair; ground contacts alone are bit-identical to before (goldens replay); deterministic hash natively and in WebAssembly.
  Done when: two craft push on each other where they touch, with momentum kept.
  Demo: skip.

- [x] **8.6 Islands joined by contact.** Build with: **Opus** (step order, waking, and the thread proof with islands that change every step).
  The union-find over vessels after the search, the test-only join flag removed; waking of touched sleeping segments before islands are built; `contact_began` events; the step order from "Settled". The 8.1 harness extended to a scene where craft join and separate: four rovers driven into each other in pairs and backed apart.
  **Test:** two craft never touching give the same hash as each run alone (islands independent); the join-and-separate scene gives one hash on 1, 2 and 8 threads and every order, over 1,200 steps, natively and in WebAssembly; a sleeping craft touched by a live one wakes before the solve, with momentum kept to 1e-12 across the switch; the joined island's substep count is the larger of the two; 5.9's equivalence test and 6.7's flight tests pass; the goldens replay.
  Done when: touching craft are solved together and apart craft are not, on any thread count.
  Demo: skip.

- [x] **8.7 Spawning and docking without explosions.** Build with: **Opus** (the recovery cap's number and the weld at rest).
  `CMD_DOCK` with rest lengths at current length; the vessel check after a dock; the recovery cap measured. Scenes: a tank spawned half inside another; a pod spawned inside a tank; two tanks docked ring to ring while drifting at 0.3 m/s relative; a docked pair undocked. ABI 24. Ticks the roadmap check "docked or spawned parts never explode apart".
  **Test:** a spawned overlap separates with relative speed never above the cap plus gravity's share (stated), no yield, no clamp, no freeze; the deepest overlap tried (a pod fully inside a tank) still separates without flinging (stated time); a fresh dock carries zero beam force on its first step (to rounding) and the docked pair keeps momentum; undocking adds no energy; the cap at 1, 2 and 4 m/s is measured for separation time and the 2 m/s choice confirmed or changed and logged; deterministic hash; the goldens replay.
  Done when: nothing spawned or docked is ever thrown apart.
  Demo: skip.

- [x] **8.8 Stacks at rest, and craft on soft ground.** Build with: **Opus** (creep and jitter in resting piles; two contact kinds in one island).
  Scenes: a tank resting on a tank on rock for 10 simulated minutes; a three-high stack of tanks; the same two-high stack on mud; a rover parked on the raft's deck in still water. If the resting test fails, the cures in order: a second contact pass per substep for craft contacts only, a larger skin; the choice and its cost logged.
  **Test:** the resting stack gains no energy over 10 minutes (rises at rounding level, as 1.6's test) and creeps less than 1 mm; the three-high stack stands 60 s; on mud the stack sinks to the bearing depth of its total weight over the lower tank's footprint (within 5%), the grid's dent lies only under the lower tank, and the upper tank's contact stamps nothing; sleeping: the resting stack sleeps and a knock wakes both; the rover on the raft rides it and the raft floats at the draft of their summed mass (within 1%); deterministic hash on 1 and 8 threads; the goldens replay.
  Done when: piles of craft rest without creeping, on any ground.
  Demo: skip.

- [x] **8.9 Tunnelling and the probe.** Build with: **Opus** (whether radii alone meet the gap rule, or triangle tests are needed).
  A probe (one surface node of the probe diameter, the lightest budget mass) fired at a tank's hull, the pod and a wing at 5, 20, 50, 100 and 200 m/s, at a face centre, an edge and a node; a stated speed limit up to which nothing passes through. If a face lets the probe through below 50 m/s, add sphere-against-hull-triangle pairs (a `Point`-style end with three weights, still through the one function) and log the change.
  **Test:** at every speed up to the stated limit, at every aim point, the probe ends outside the hull; above the limit, what happens is stated (passes, clamps, or stops) and nothing freezes; the gap rule's measured largest opening per part is logged; deterministic hash; the goldens replay.
  Done when: there is a stated speed below which nothing passes through a craft.
  Demo: skip.

- [x] **8.10 Two craft collide and damage each other.** Build with: Sonnet (scenes and measurements; hand the bands back to Opus if a scene breaks believability).
  `src/collision-scenes.ts`: the hopper dropped from 8 m onto the parked rover (B2); two rovers driven head-on at 6 m/s; the plane flown into the tall rocket on its clamp at 60 m/s; the raft rammed by a tank at 5 m/s in still water, holing a compartment. Recordings committed for the first two. Ticks the roadmap check "two craft collide and damage each other".
  **Test:** in every scene beams yield and break on both craft near the contact and nowhere far from it (stated per scene: the break locations lie within 1.5 m of the first contact point); the hopper on the rover loses legs, the rover's frame yields; the head-on rovers stop within a stated distance and keep momentum to 1e-12 before ground friction acts (run with friction zero); the plane's wing comes off as its own vessel; the rammed raft's compartment emits `compartment_breached` and floods; nothing freezes or clamps; the recordings replay to their hashes natively and in WebAssembly, on 1 and 8 threads natively.
  Done when: craft crash into craft and both show it.
  Demo: skip (shown in 8.12).
  Outcome: done, with the speeds and bands changed by decision (ER 008, phase 8.10): the stated speeds break nothing at the core's stiffness scale, so the head-on rovers meet at 25 m/s each and the tank rams at 30 m/s, riding low; damage is measured on each craft from where it was touched, within 1.0 m and nothing beyond a band per craft; the rebound keeps linear momentum to 1e-12 per step and angular momentum only to the substep.

- [x] **8.11 Threads in the browser, and the fallback.** Build with: **Opus** for the worker design and the copy protocol; Sonnet for wiring once it passes.
  Read current Rust and browser documentation first and log what changed since the brief. `src/sim-worker.ts` and the pool workers; islands packed to bytes and back; the merge in island order in the simulation worker; `src/core.ts` keeping its API; the fallback to a pool of zero and to the main thread. The copy cost measured on B3. Ticks the roadmap check "islands solve on worker threads with the same result as single-threaded, with a single-thread fallback" (the native half proven since 8.1).
  **Test:** in a headless browser the 16-hopper scene, the join-and-separate scene and both committed collision recordings end on the same hashes with 0, 1, 2 and 4 pool workers as in Node; the main-thread fallback gives the same hashes; killing a pool worker mid-run fails loudly, not silently (a test); the copy share of a B3 step is stated, and if over 25% the shared-memory follow-up is written up in the record as an `[oracle-candidate]` or a plan item; the existing page tests pass with the simulation in a worker.
  Done when: the browser solves islands on several workers to the same bits as one.
  Demo: skip.
  Done (see ER 008, phase 8.11): `web/threads.html` and `test/threads-browser.test.ts` prove the hashes, the fallbacks and the loud failures; B3's copy share is 5.6 to 7.9% in the browser and 8.2% in Node, so shared memory is not needed. The pages themselves still step on their own thread; moving them is 8.11a.

- [x] **8.11a The pages step through `SimClient`.** Build with: Sonnet (plain wiring; the protocol and its tests are done).
  The craft page (`web/craft3d.ts`) and the other pages call `World` synchronously in their frame loop (`stepOnce`/`advance`, `scenario.bind(world)`, `planeStatus(world)`, the load meter's `look(world)` per step, `Recorder`/`Player`). Move them onto `SimClient` (`src/sim-client.ts`): one `steps(lists)` call per frame with the frame's command lists, reads gathered into one call after it (add a batched `read` to `SimHost` if a frame needs several), the recorder fed from the lists the page sends, and a `?pool=` query (default `min(4, hardwareConcurrency - 2)`, 0 allowed) with the main-thread fallback when workers fail. Keep a frame from sending a step while the last is still out.
  **Test:** the existing page tests (`test/browser.test.ts` and the plane and water page tests) pass unchanged with the simulation in a worker and with `?pool=0`; the status line names where the simulation runs and the pool size.
  Done (see ER 008, phase 8.11a): the craft, terrain and editor pages step through `SimClient` (`frame`/`reads` calls, `?pool=`, `?main=1`); the page tests' `?jump=1` runs on the main thread because virtual time cannot cover worker latency, and worker mode was checked in real time.

- [x] **8.12a A read for the step's craft pairs.** Build with: **Opus** (a core change; small, same pattern as 8.11's exports).
  `World::craft_pairs()` is Rust-only: nothing in `core/src/ffi.rs`, `src/core.ts` or `SimHost` returns the pairs, and the `contact_began` event only marks new touches. Add one read-only export that returns the last search's sorted pairs (kind, a, b, gap, and the two contact points), a `Core`/`World` wrapper, and a `craftPairs` read in `SimHost` that a `frame` call can gather. No command, no state change, no wire-format change: ABI stays 24.
  **Test:** in Node, after each of several steps of a collision scene, the read equals `World::craft_pairs()` (same order, same bits); the same read in a worker equals the main-thread one; no golden or hash moves.
  Done when: the page can ask for the step's contact pairs.
  Done (see ER 008, phase 8.12a): `rc_craft_pair_count`/`rc_craft_pairs` (10 reals a row: kind, a, b, gap, then the two points), `Core.craftPairs`/`World.craftPairs` returning a `CraftPairView` (an array per field), and `craftPairs` in `SimHost`'s reads; the points are the nearest centre-line points the search measured the gap between, now kept in `CraftPair`. The read for 8.12: `frame` with `after: [['craftPairs']]`. The hopper scene's pair reads fold to one digest natively, in Node (pool 0 and 2) and on the threads page (worker and main thread).

- [x] **8.12 Collision on the page.** Build with: Sonnet. Needs 8.12a. Ticks no roadmap check (milestone 8's last check is 8.13's), so it moves no percentage.
  Craft page: the hopper-on-rover and head-on rover scenes, the docking scene, a "drop a tank" button that spawns a tank over whatever is under the cursor; contact points drawn for the step (a debug toggle); the thread count in use and the per-step time in the status line. The frame loop is async: never send a frame while the last is out, and gather the pair read into the frame call.
  **Test:** in Node, the contact points the page draws equal `World::craft_pairs()` for the step (through the 8.12a read); in the headless browser both collision scenes end on Node's hashes (page tests use `?jump=1`, main thread; check worker mode in real time too and note it in the record); no page errors. By eye: the hopper crumples onto the rover, the rovers crush their fronts, the dropped tank lands and stacks. Hand back to Opus if a page test's hash changes in a worker.
  Demo: the hopper landing on the rover and a dropped tank stacking (the slice demo), narrated with local Kokoro as AGENTS.md says, kept local.
  Done (see ER 008, phase 8.12): `?scene=collide|headon|dock|stack` and four buttons on the craft page, a `contacts` toggle drawing the step's craft pairs (red where closed, amber where open) from the 8.12a read gathered into the frame call, a Drop-a-tank button and `D` key that spawn a tank over the ground under the cursor, and the contact pair count, thread setup and per-step time on the status line. Node (`test/collision-page.test.ts`) and a headless browser on the main thread (`test/collision-browser.test.ts`) both end on the recorded hashes. No roadmap change.

- [x] **8.13 The benchmark against the budget, and the wrap.** Build with: Sonnet (measurement; hand back to Opus only if B3 misses its budget for a reason other than flight sleeping).
  `core/examples/m8_bench.rs` with B1 to B5 and the fallback from "The performance budget"; the browser B3 number from 8.11's harness; the budget table in the roadmap replacing "(budget still to be set)". Ticks the roadmap check "the benchmark meets the performance budget" if B1 to B5 are met; if not, the miss and its cause are logged and the check stays open with a follow-up. The milestone demo from the [demo plan](/docs/research/demo-and-media-plan.md), narrated with local Kokoro one clip per segment, audio stream checked non-silent, kept local; roadmap percentages; the record closed with what milestone 9 should know (contact points and break locations for tearing meshes, wreck pieces as small vessels for GPU debris, the worker and buffer layout the renderer reads).
  **Test:** B1 to B5 each reported against the budget, fastest of three runs, with machine noise stated (7.11 saw about 10%); every golden and both collision recordings replay on 1 and 8 threads.
  Done when: a fresh session can start milestone 9 from the files.
  Done: B1, B2, B5 and the fallback met or stated; B3 missed (6.56 ms on 4 threads native against 6.0, 10.7 to 17.8 ms in a headless browser against 8.3); B4 not measurable (the row of craft does not stay one island). The roadmap check stays open; follow-up and measurements in ER 008, phase 8.13. Milestone demo kept local.
  B3 follow-up (ER 008, 2026-11-23): persistent pool, longest island first and island packing on the pool; B3 native 7.70 ms on 4 threads on a loaded machine (speed-up 3.18, about 5.5 ms scaled to 8.13's machine state, to be retaken quietly), browser 9.5 to 10.5 ms against 8.3 (still missed); B4 met with a clamped row (0.98 times the 1-thread B3 time). The budget stays; the check stays open.
  B3 serial share (ER 008, 2026-11-23): the contact search runs on the pool natively and the browser's lane 0 takes islands last; B3 native 5.07 to 6.88 ms fastest of 5 over six rounds (under 6.0 in three), browser 7.13 to 10.29 ms over five runs (under 8.3 in two). Both sit on the line within machine noise, so the check stays open.

## Later passes (listed, not planned)

- Self-collision inside one vessel (a craft folding onto itself, a torn piece still joined by one beam).
- Solving non-touching beams side by side inside one island (graph colouring); vector instructions. A deliberate, versioned change of results.
- Shared-memory WebAssembly threads with the isolation headers, if the copy cost in 8.11 calls for it.
- Continuous collision for thin fast objects.
- Buoyancy of a craft inside another's compartment (no double lift for a docked pod).
- A docking port part with alignment and soft capture; undocking impulse.
- Sleeping provably barely loaded segments in flight (ER 007's open note), if B3 needs it.
- Per-material craft friction and contact compliance (rubber tyres against metal).
- [x] A tall sleeping body walks on rock (ER 008, 8.8). Cured: a rigid body with three or more corners on hard ground takes one shared push, at the mean of their fresh overlaps and sized so no corner overshoots, before the per-corner pushes. The sleeping stack now rests (0.7 µm in a sleeping second, was 3.6 mm); the rigid hop recording was re-pinned on purpose (ER 008, the 8.8 walk cured).
- A per-node recovery cap: the cap is per contact, so a node in many contacts (a 2 cm spawned overlap lists 137) drains it many times and the pair pops apart at the cap rather than at the overlap's own pace (ER 008, phase 8.7).

## Not in this milestone

- Rendering of tearing, debris and splashes (milestone 9).
- Retuning sleep thresholds in `core/src/sleep.rs`.
- Multiplayer; the hosting decision itself (the copy design does not need it).

## Open questions

- [ ] Is the probe diameter (0.10 m) the right smallest thing that must never pass through a craft, or should wreck pieces be smaller (8.3 and 8.9 measure what it costs in surface radii)? 8.9: at 0.10 m nothing gets in at any speed tested, up to and past the 1000 m/s movement clamp, with 8.3's radii and no triangle tests, so the cost is 8.3's radii alone (ER 008, phase 8.9). Whether wreck pieces should be smaller stays open.
- [x] Is 2 m/s the right recovery cap (8.7 measures 1, 2 and 4 m/s)? Kept: a half-inside tank clears in 0.97, 0.50 and 0.27 s at 1, 2 and 4 m/s with no yield at any; 2 m/s is half a second for the worst spawn and below a gentle walking pace (ER 008, phase 8.7).
- [x] Does one pass per substep hold a three-high stack without creep (8.8)? Yes: no cure was needed. Live on rock, the three-high stack creeps at most 1.4 nm in 60 s and the two-high about 2e-11 m in 10 minutes, energy at rounding level. Asleep, a stack once slid apart. Two bodies held apart by one pass met the ground's speed-free recovery, and the stack is now joined into one body. That tall body walked about 3.6 mm/s on rock (ER 008, phase 8.8) until a shared push per body on hard ground cured it.
- [x] Is copying islands to workers cheap enough, or is shared memory needed (8.11)? Cheap enough: the copies are 5.6 to 7.9% of a B3 step in the browser, under the 25% line; see ER 008, phase 8.11.
- [x] The performance budget is set above (half a 60 Hz frame for the core, B3 at 6 ms on 4 threads, development machine as the target) as a decision against the stated goals, not an owner question.

## Open risks

- **The thread refactor changes bits.** Moving stamp requests into the task reads positions from the island buffer instead of `world.pos`; they must be the same bits after copy-back. 8.1 and 8.2 are Opus for this, and every golden replays on 1 and 8 threads from then on.
- **Gaps in the net.** Surface radii large enough for the gap rule may make parts fat or heavy enough to break ER 004's budgets. 8.3 logs every radius change; 8.9 has triangle tests as the fallback. Not needed: the radii and the search's speed margin keep the probe out at every aim and speed tested (ER 008, phase 8.9).
- **Resting piles creep or jitter** with contacts solved once per substep (brief trap 5). 8.8 owns it. Live piles hold (8.8). A tall sleeping body walked a few mm/s on rock; a shared push per body on hard ground cured it (ER 008, the 8.8 walk cured).
- **Many craft in flight do not sleep** and cost all-live each (ER 007: about 1.1 ms per craft). B3 is parked craft, so it does not test this; a scene of craft in flight may miss the budget. Measured in 8.13, decided later.
- **The browser copy cost** may eat the gain on small islands. 8.11 measures; the fallback is one thread, which is correct, only slower.
- **Big islands from small touches** (trap 6) cannot be made parallel. B4 states the cost.
- **Vessel ids before the first split.** Collision needs vessel ids on every step; forcing a check may change hashes of scenes that never split. Only worlds that send `CMD_SET_COLLIDE` force it, so the goldens do not move.
