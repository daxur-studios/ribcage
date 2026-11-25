# ribcage roadmap

**TL;DR.** Overall progress: **100%**. Now: milestones 1 (solver core and tools), 2 (2D bridge builder) are complete, and so is milestone 3 (3D on terrain in Three.js): terrain, ground contact, a tower and a bridge that stand and collapse, the Three.js page with time controls, record and replay and panels skinned to the nodes (see [Plan 003](docs/plans/003_terrain_3d.md)). Milestone 4 (parts and assembly, [Plan 004](docs/plans/004_parts_and_assembly.md)) is complete: the hopper is assembled from parts, lifts off, and its hard landing snaps a leg on the craft page; the assembly panel puts it together by clicks to the same hash, and the demo is recorded. The first playable slice ends here. Milestone 5 (rigid by default, [Plan 005](docs/plans/005_rigid_by_default.md)) is complete, wrap and demo included (5.13): segments, seams, the assembly tree and rigid bodies are in the core, hinges, limits, servos and rotors work with a stalled servo adding no energy, a four-wheeled rover rolls on its rotors (headless), and a read-only stress estimate per seam is validated against the true beam stress and barely loaded segments sleep and wake under load, on by default in flight, telling the same story as all-live in the equivalence test; a craft cut in two becomes two vessels with the right total mass, and a tall rocket on a clamp sleeps into one body and wobbles less under thrust. Milestone 6 (aerodynamics, [Plan 006](docs/plans/006_aerodynamics.md)) is complete, wrap and demo included (6.13; the air pass takes under 1% of a step on the plane, the hopper and the tall rocket); the craft page now flies the plane by keyboard, draws lift and drag arrows per element from the core's own forces, shows airspeed, angle of attack, dynamic pressure, load factor and in-flight state, and shows a wing that comes off as its own vessel, with the scripted circuit and the hard pull ending on the same hashes in a headless browser as in Node): parts declare aero elements with automatic body stations, wing strips, plates and the wing part are in, air no longer wakes a sleeping craft while a craft in flight never sleeps, and a simple plane flies live and is steered round a scripted circuit (headless) that replays to the same hash natively and in WebAssembly; its carbon wing bends about 0.18 m per g, survives a 4 g turn and snaps off at the root in a hard pull above 6 g at 180 m/s, while the same pull at 70 m/s only stalls. Milestone 7 (ground and water, [Plan 007](docs/plans/007_ground_and_water.md)) is complete, wrap and demo included (7.11): terrain cells carry a material (rock, sand, mud, snow), soft ground is a spring and damper under each contact with its own friction, and rock is bit for bit as before (7.1); a deformable grid keeps what presses it, so a block above the ground's bearing sinks to the stated depth, leaves a dent that stays, and the rebound of a drop on sand or snow is mostly gone (7.2); the rover's sinkage, speed and ruts, the hopper's craters and the skid trenches of a sideways push tell rock, sand, mud and snow apart by numbers (7.3); the water surface is a function of place and step, up to four Gerstner waves with a folding refusal, periods snapped to whole steps and a height found by three Newton steps (within 0.5 mm of a brute-force search on four steep waves), mirrored in TypeScript to 1e-12 m, (7.4); tanks and the pod carry closed hulls the assembler checks (each compartment closes and its volume is within 2% of the generator's), and buoyancy acts on them per submerged triangle, so a sealed tank floats at its Archimedes draft within 0.01% and rights itself, a closed cube under still water feels the weight of the water it displaces to 1e-15, and a sleeping tank is not woken by rising water (7.5); water drag acts on the wetted fraction of each element with air on the dry rest, and the water was made stable: buoyancy reads positions one step ahead and a closed hull's uniform pressure is taken off, so a plucked tank's heave never gains energy and settles, a 20 m drop comes to its draft, and the lightest budget node entering at 15 to 150 m/s slows and floats with no energy gain at the budget's substeps (7.6); hull nodes under the surface ground a craft and clear its flight latch, so a raft sleeps afloat in still water and as one body in the reference waves (heave within 3 mm RMS of the live run), the hopper falling into water wakes once by its estimate and is quiet once calm, and a free climbing tall rocket was measured at 0.94 ms per step with nothing asleep, against 0.12 ms asleep on its clamp (7.7); a compartment whose hull triangle loses an edge beam to a break opens, emits one `compartment_breached` event in compartment order, and takes water at the orifice rate (within 1% of V / (0.6 A sqrt(2 g d)) at fixed depth), its buoyancy falling to nothing as it fills, so a hull with one side breached hangs on end with that side down and one with both breached sinks (7.8); a raft of four tanks and a pod, 3 t, floats at its Archimedes draft within 0.1%, heaves with the reference waves for 120 s (heave RMS within 3% of the waves', the centre within 0.2 m of the surface under it, drift at most 15 m), lists 0.36 rad toward a holed tank in still water and stays afloat on the other three, sinks past 100 m with three holed, and the hopper's pod falls 300 m on drag alone, enters at 68 m/s and floats, all headless, and the recorded script replays to the same hash natively and in WebAssembly (7.9). The craft page shows it (7.10): terrain shaded by material, the deform grid uploaded when it changes so the rover on mud leaves ruts along its wheels, the water drawn by a shader that holds the same steps as the core's waves (a 32-bit copy agrees with the core to about 3e-6 m), a raft scene with a breach button, and flooded fractions and the water drag cap on the status line (ABI 20); the rover-on-mud and raft-breach scenes end on the same hashes in a headless browser as in Node. The wrap (7.11) times it natively: soft ground adds 10 to 14% to a rover or hopper step (0.04 to 0.15 ms), the raft's water passes take 0.06 ms of a 0.15 ms step, and the plane's old ~17% cost was sleeping segments (about 3% once sleep is off), so nothing is left to chase; the narrated milestone demo is kept local. **Now:** milestone 8 (craft-against-craft collision and threads, [Plan 008](docs/plans/008_collision_and_threads.md)) is under way: island tasks run on threads and are proven identical to one thread, natively and in WebAssembly, every golden replaying to its hash on 1, 2 and 8 threads in any task order (8.1); each island task now makes its own ground-stamp requests and the merge applies everything in one fixed island order, so two rovers sharing a mud patch and two hoppers landing on one sand patch leave one deform grid on any thread count (8.2); every part now flags its skin nodes and beams, the assembler sends the flags and a coarse capsule per part (ABI 21), and every part and committed craft passes the gap rule, no opening in the skin at the 0.10 m probe diameter, by fitted surface radii alone (8.3); the contact search lists, each step and deterministically, every pair of surface features from different vessels that may touch, through vessel boxes, coarse capsules and a sorted cell-key grid, equal in order to a brute-force search on 200 random scenes (8.4); those pairs are now solved as push-only craft contacts after the ground in every substep, with friction and a recovery cap (`CMD_SET_CONTACT`, ABI 22), keeping linear and angular momentum to about 1e-13 relative, a riding end pushing its body as a node would, and a block sliding on a block stopping within 0.7% of μ (8.5); craft that touch are now joined into one island after the search, a sleeping craft touched by a live one wakes before the solve with its momentum kept, a `contact_began` event marks each new touch, and the test-only join is gone (ABI 23), so four rovers driven into each other in pairs and backed apart give one hash on 1, 2 and 8 threads in any order, natively and in WebAssembly (8.6); craft spawned deep inside each other are now moved apart whole at the recovery cap, positions only, so a tank half inside another clears in 0.5 s and a pod inside a tank in 0.8 s with no yield, clamp or freeze, and `CMD_DOCK` (ABI 24) welds two rings with beams at their current length, so a fresh dock carries no force, a dock at 0.3 m/s keeps the pair's momentum and undocking adds no energy (8.7); a tank resting on a tank on rock gains no energy for 10 minutes and creeps about 2e-11 m. A three-high stack stands a minute with one contact pass per substep. On mud the stack sinks to its bearing depth, with the dent under the lower tank only. The resting stack sleeps as one body, and a knock wakes both tanks. A rover parked on the raft rides it, and the raft floats within 0.03% of their summed draft (8.8). A 0.10 m probe of 1.851 kg fired at a tank, the pod and a wing at 5 to 200 m/s, at a face centre, an edge and a node, never gets in, with no triangle tests; it still stops up to 800 m/s, and clamped to the movement limit at 1000 and 1500 m/s (8.9). Craft now crash into craft and both show it (8.10): the hopper dropped 8 m on the rover breaks its legs and the rover's frame; two rovers meeting at 25 m/s each crumple at the front and stop within 0.3 m of the touch; the plane at 60 m/s loses its left wing to the tall rocket as its own vessel; a tank at 30 m/s holes the raft under the waterline and the compartment fills in about 2 s. The stated speeds (6 and 5 m/s) broke nothing: members are a tenth as stiff as real ones with real yield forces, so a hit needs about three times the real speed. On frictionless rock the head-on pair keeps its horizontal momentum to 1e-12 per step. Islands now solve on browser workers (8.11): a simulation worker owns the world and sends islands as byte copies to pool workers, merging the replies in island order, so a headless browser ends every thread scene and both collision recordings on the native hashes with 0, 1, 2 and 4 pool workers and on the page's thread; a dead or crashed pool worker stops the simulation loudly, and the copies cost 5.6 to 7.9% of a B3 step, so no shared memory is needed. The benchmark (8.13) and its follow-up meet B1, B2, B4 and B5; B3 now sits on its lines: native 5.07 to 6.88 ms against 6.0 and the browser 7.13 to 10.29 ms against 8.3, each met in some rounds and missed in others, so the last milestone 8 check stays open. Next: the remaining serial share (native union-find and estimate; the browser's begin and finish in the simulation worker), or a decision to judge B3 by the median on a quiet machine, then milestone 9 (visual layer). **Milestone 9 (visual layer, [Plan 009](docs/plans/009_visual_layer.md)) is complete, wrap included (9.10):** meshes tear along fully open seams with particles over the gap, small wreckage becomes pooled GPU debris, and splashes, wakes and dust react to the craft, all visual only, with every recording ending on the same hash with the layer on and off and the whole layer costing 0.03 to 0.44 ms a frame headless against a 2 ms budget (9.9); the effects are on the craft page's plane scene, headless and software-GL checked only (no GPU run yet) and the narrated demo is kept local. The follow-ups 9.11 and 9.12 are done (9.12 binds each rebound face whole to its own piece's nodes and hides the few it cannot hold, so the pieces keep their faces and none stretch): in the plane's break-up a face bound across two vessels is rebound whole to one of them when the vessels split (a vessel split counts as a cut for faces), so no rendered face connects separated pieces, with the layer still well under budget and the hashes unchanged.

This page is the single answer to "what are we building, and how far along is it?". The design is the [spec](docs/research/node-beam-engine-design-spec.md). The detailed work for the current milestone lives in its plan.

## What we are building

A real-time node-beam physics engine for a KSP-like building game. Rockets, planes, rovers, buildings and bridges are built from parts, and they flex, bend and break under load. Rust core compiled to WebAssembly, drawn by Three.js in the browser.

**Version 1 is done when** a player can assemble a craft from parts, fly or drive it over ground and water, crash it into terrain or another craft, and watch it bend and tear apart along its seams, at a steady frame rate, with the same inputs always giving the same result.

**Not in version 1:** multiplayer, heat damage, gameplay-driving ball fluids, the game around the engine (career, missions, UI beyond a test bed).

## Progress

Each milestone has a weight (its share of the whole) and a short list of checks. A check is something that can be seen or tested, never "code written". Milestone progress is ticked checks divided by total checks. Overall progress is the weighted sum.

| # | Milestone | Weight | Done | Status |
| --- | --- | --- | --- | --- |
| 0 | Scaffold | 2 | 100% | done |
| 1 | Solver core and tools | 12 | 100% | done |
| 2 | 2D bridge builder | 8 | 100% | done |
| 3 | 3D on terrain in Three.js | 10 | 100% | done |
| 4 | Parts and assembly (first playable slice) | 12 | 100% | done |
| 5 | Rigid by default | 16 | 100% | done |
| 6 | Aerodynamics | 10 | 100% | done |
| 7 | Ground and water | 10 | 100% | done |
| 8 | Craft-against-craft collision and threads | 12 | 100% | done |
| 9 | Visual layer | 8 | 100% | done, including follow-up 9.11 (faces follow their pieces) |
| | **Overall** | **100** | **100%** | |

## Who plans and builds what

A first guess, corrected as each milestone starts. "Plan" means writing that milestone's plan from the spec. Mechanical work in every milestone (ticking checks, indexes, test scaffolds, renames) goes to Haiku.

| # | Milestone | Plan with | Build with | Why |
| --- | --- | --- | --- | --- |
| 1 | Solver core and tools | planned (Fable) | Opus for the solver and cantilever; Sonnet for layout, hash, benchmark | Numerics that everything else rests on |
| 2 | 2D bridge builder | Sonnet | Sonnet | Known patterns: WebAssembly wiring and a small editor |
| 3 | 3D on terrain | planned (Opus) | Sonnet; Opus for ground contact and mesh skinning | Contact is reused by milestone 8; skinning is judged by eye; the rest is porting |
| 4 | Parts and assembly | Opus | Sonnet for generators; Opus to tune the hard landing | Many small generators, one feel-critical test |
| 5 | Rigid by default | [brief](docs/research/rigid-by-default-design-brief.md) done (Fable); phases by Opus | Opus | Hardest design: switching without adding energy, merging, splitting |
| 6 | Aerodynamics | Opus | Sonnet; Opus for flutter and stability | Formulas are known, stability is not |
| 7 | Ground and water | planned (Opus) | Sonnet; Opus for soft contact, water stability and afloat sleeping | Several independent, well-described features; stiff explicit water is not known to be stable |
| 8 | Collision and threads | [brief](docs/research/collision-and-threads-design-brief.md) done (Fable); planned (Opus) | Opus for contact and the threaded solve; Sonnet for flags, scenes, the page and the benchmark | Threads must give identical results; costly to redo |
| 9 | Visual layer | Sonnet | Sonnet | Visual only, judged by eye |

Every milestone and every worthwhile slice also gets a demo: see the [demo and media plan](docs/research/demo-and-media-plan.md).

Planning has two stages. The costly-to-redo milestones (5 and 8) have an early design brief, and milestone 1 follows the [core layout rules](docs/research/core-data-layout.md) those briefs produced. Every milestone gets its detailed phase plan when it starts. No Fable planning remains nominated; a new nomination needs the owner's approval.

## Milestone checks

### 0. Scaffold

- [x] Repository, Rust core crate and TypeScript host exist, and all test commands pass.

### 1. Solver core and tools ([Plan 001](docs/plans/001_bootstrap.md))

- [x] Nodes and beams live in flat arrays and step at a fixed 60 Hz.
- [x] The same inputs give an identical state hash on every run.
- [x] A cantilever's tip deflection matches the textbook formula within a stated tolerance. (Within 2% with enough substeps; at the rule's count softer by a measured `0.4 · c²`, see ER 001, phase 1.4.)
- [x] A beam loaded below yield returns to rest, even when the load arrives suddenly; past its yield force it stays bent and carries no more; past break it is flagged broken (it keeps its slot and stops carrying load) and reports an event. (Tests in `core/tests/failure.rs`; see ER 001, phase 1.5 and its damping fix.)
- [x] A resting structure gains no energy over ten simulated minutes. (After settling, rises stay at rounding level, 8e-14 J on 24 J; `core/tests/energy.rs`, see ER 001, phase 1.6.)
- [x] A bad number freezes the structure and reports, instead of spreading. (Per island; other islands stay bit-identical; `core/tests/guards.rs`.)
- [x] A benchmark scene reports beams, substeps and milliseconds per step. (`cargo run --release -p beam-core --example bench`: 11,136 beams, 17 substeps, roughly 6 to 10 ms per step natively on a noisy machine; see ER 001, phase 1.7. The core's own sine and cosine are in `core/src/maths.rs`.)

### 2. 2D bridge builder ([Plan 002](docs/plans/002_bridge_builder.md))

- [x] The core runs in the browser as WebAssembly, stepped from TypeScript. (The editor page loads it: `pnpm build:web`, then `pnpm serve`. In the browser the reported 11,136-beam scene ends at the native hash, 6.6 ms per step; see ER 002, phase 2.3.)
- [x] You can place nodes and beams, press run, and pause, single-step and slow down time. (`web/editor.ts`: node, beam, pin and delete tools, run, pause, step and five speeds; checked by hand in the browser, see ER 002, phase 2.3.)
- [x] A load rolls across the bridge and an under-built bridge breaks. (Headless, through the command buffer: `test/bridge.test.ts`; a strong truss carries the truck with no yield, a tenth as stiff yields then breaks; see ER 002, phase 2.2. Seen in the editor in 2.3: the same truss runs there and ends at the same hash as in Node.)
- [x] Beams are coloured by stress. (Blue in compression through grey to red at yield, purple once bent past yield, dashed when broken; `web/editor.ts`.)
- [x] A recorded run replays exactly. (`src/recording.ts`: the command list per step plus a hash every 60 steps. The committed weak-bridge recording replays to the same hash in Node (`pnpm replay`, `test/recording.test.ts`) and in the editor; a changed command is caught at the first checkpoint after it; see ER 002, phase 2.4.)

### 3. 3D on terrain in Three.js ([Plan 003](docs/plans/003_terrain_3d.md))

- [x] A tower and a bridge stand on height-map terrain with friction. (`src/terrain.ts`, `src/scenes3d.ts`, `test/scenes3d.test.ts`: both stand 20 s with no yield or break and come to rest, resting on the ground by weight and friction, not pinned; seen on the page in 3.5; see ER 003, phase 3.4.)
- [x] Both collapse believably when overloaded or knocked. (Headless tests in 3.4; seen on the page in 3.6: the tower tips over and lies flat under a knock aimed at a roof corner, the bridge fails under a 50 t truck at the middle of the span; the on-screen hashes equal Node's; see ER 003, phases 3.4 and 3.6.)
- [x] Meshes are skinned to the nodes and bend with them. (`src/skin.ts`, `src/panels3d.ts`, `test/skin.test.ts`: floor, wall and deck panels bound to four nodes of their cell, exact for rotation, movement and stretch, and the shader's 32-bit maths agrees with the reference; seen on the page under WebGPU and WebGL 2: the panels tilt and fall with the knocked tower and sag with the overloaded bridge; see ER 003, phase 3.8.)
- [x] The stress colours and time controls work in 3D. (Pause, single step, five speeds measured against their step rates, click-to-knock, the three action buttons; beams go from blue and grey to red and purple as load builds; `web/viewer3d.ts`, `test/live3d.test.ts`; see ER 003, phase 3.6.)

### 4. Parts and assembly (first playable slice) ([Plan 004](docs/plans/004_parts_and_assembly.md))

- [x] Tank, truss, landing leg, engine and pod are generated from parameters. (`src/parts/`: each part compiles, has its exact stated mass, is inside the budget, rests on flat ground for 10 s with no yield and is byte-identical run twice; the leg stays elastic below its crush force, crushes at about that force and then breaks in the crush bay; the engine and the pod carry the hopper's full thrust with no yield; see ER 004, phases 4.2 and 4.3.)
- [x] Parts join at attachment rings into one craft, saved and loaded as a craft file. (`src/parts/assemble.ts` welds rings and mount patches with a whole-step clock and refuses every bad join with a reason; `src/parts/craft-file.ts` saves one canonical text, so the committed hopper file loads and saves back byte for byte, compiles to the same command bytes as the hopper built in code and gives the same state hash after 600 steps; unknown fields, unknown part types, later versions, bad joins and non-finite numbers are refused with a reason; see ER 004, phases 4.4 and 4.5.)
- [x] Engines produce thrust and the craft lifts off. (Headless: `src/flight.ts` plays a throttle script on the landing field; at full throttle the hopper accelerates at thrust over mass minus gravity within 0.01%, level to under 0.02°, with nothing yielding; eased on just under hover it stays on the pad; the same script gives the same hash; see ER 004, phase 4.7. Seen on the page in 4.9: `web/craft.html` lifts off on full throttle.)
- [x] **Test of fun:** a hard landing on rough terrain snaps a leg and the craft tips over. (Bands in `test/landing.test.ts` pass, ER 004 phases 4.8 and 4.9; the snap is seen on the craft page: the scripted hop loses two legs, shows yielded beams in purple and tips the craft to about 100°, and the page's final hash equals Node's.)

### 5. Rigid by default ([Plan 005](docs/plans/005_rigid_by_default.md))

- [x] Rigid bodies with anchors carry engines, pods and wheels. (Headless: the hopper's engine and pod ride as bodies (ER 005, phase 5.4); the rover's four wheels are rigid bodies on rotor hinges, rest on the pad without creeping and roll at rotor speed times radius within 1% at 1 to 2 rad/s (`test/rover.test.ts`, ER 005, phase 5.6).)
- [x] Hinges, joint limits, servos and rotors work, and a stalled servo adds no energy. (Headless: `core/tests/joint.rs`; a servo stalled ten simulated minutes against a load twice its cap never gains energy, and the drive never exceeds its cap; see ER 005, phase 5.5.)
- [x] Segments go rigid when barely loaded and wake under load, with momentum conserved across every switch. (Headless: `core/src/sleep.rs` (ER 005, phase 5.8); `test/equivalence.test.ts` runs 16 hopper scenes sleeping on and all-live: the same breaks within one beam, the same legs lost, the tilt within 0.5°, and every switch keeps momentum and spin to 1e-12; on by default in flight from phase 5.9.)
- [x] Touching rigid segments merge into one body, and a tall rocket visibly wobbles less than with everything live. (Headless numbers: a 15 m, 7000 kg rocket on a clamp becomes one body from step 180; its tip moves 0.48 against 2.08 mm standing and 0.32 against 4.26 mm under full thrust; `test/tall-rocket.test.ts`, ER 005, phase 5.11. Seen on the page in 5.12: the rocket sits on the clamp with every segment asleep as one body, and a knock wakes the whole craft; the page tests are `test/segment-view.test.ts` and `test/browser.test.ts`.)
- [x] A craft cut in two becomes two vessels with the correct total mass. (Headless: a hopper leg cut off in the air becomes vessel 1, the masses add to 4600 kg within 3 ulp and the momentum changes only by gravity; cut asleep, the body is divided keeping momentum and spin to 1e-12 with no energy added; the hard landing reports the leg it tears off as its own vessel (`test/vessel.test.ts`, `core/tests/vessel.rs`, ER 005, phase 5.10).)

### 6. Aerodynamics ([Plan 006](docs/plans/006_aerodynamics.md))

- [x] Parts declare aero elements (wing strips, body stations, plates) tied to nodes; anything undeclared gets an automatic body station, so legs and struts always get drag.
- [x] Lift and drag act per element (strips with stall, stations with crossflow and body lift), and a simple plane flies and can be steered. (Headless: the reference plane, live with never-sleep wings, holds 300 m within +3.6/−0.2 m and heading within 0.14° for 60 s at trim, answers elevator, aileron and rudder with a damped Dutch roll, and flies a recorded circuit of four right turns that closes within 19 m and replays natively to the WebAssembly hash with no freeze, clamp or yield (`test/plane-flight.test.ts`, `core/tests/plane_flight.rs`, ER 006, phase 6.10).)
- [x] Air forces do not wake sleeping bodies by themselves, and a craft in flight never sleeps. (Headless: the hopper asleep on the pad in a 20 m/s wind has no wake in 20 s; launched at 30 m/s it wakes once on entering flight and nothing sleeps until contact; an air start in a crosswind has zero wakes and sleeps per second; the clamped tall rocket never counts as flying; `test/flight-sleep.test.ts`, ER 006, phase 6.7.)
- [x] A wing flexes under load and snaps in a hard turn.
- Later passes, not in this milestone: wing interference and downwash, Mach regimes, ground effect, per-triangle pressure for heating and hypersonic flow.

### 7. Ground and water ([Plan 007](docs/plans/007_ground_and_water.md))

- [x] Rock, sand, mud and snow feel different, and things sink into soft ground.
- [x] Wheels and skids leave ruts and craters that stay.
- [x] Craft float on waves with buoyancy and drag, and a breached hull floods.

### 8. Craft-against-craft collision and threads ([Plan 008](docs/plans/008_collision_and_threads.md))

- [x] Two craft collide and damage each other. (Headless: the hopper dropped on the rover, two rovers head-on, the plane into the tall rocket and a tank ramming the raft each damage both craft near the touch, the plane's wing comes off as its own vessel and the raft's compartment breaches and fills; three recordings replay to their hashes natively on 1 and 8 threads and in WebAssembly; see ER 008, phase 8.10.)
- [x] Docked or spawned parts never explode apart.
- [x] Islands solve on worker threads with the same result as single-threaded, with a single-thread fallback. (In a headless browser the 16-hopper scene, the join-and-separate scene and both collision recordings end on the native hashes with the simulation in a worker and 0, 1, 2 and 4 pool workers, and on the page's thread; a killed or crashed pool worker stops the simulation loudly; see ER 008, phase 8.11.)
- [x] The benchmark meets the performance budget (set in [Plan 008](docs/plans/008_collision_and_threads.md#the-performance-budget): the core in half a 60 Hz frame; 16 awake craft in at most 6 ms natively on 4 threads and 8.3 ms in the browser; one craft within 10% of its milestone 7 time). **Open after the 8.13 benchmark and its follow-up** (ER 008, phase 8.13 and 2026-11-23; native release, fastest of 5 runs, noise 1 to 44% between runs):

  | | budget | measured | |
  | --- | --- | --- | --- |
  | B1 one craft, collision on, 1 thread | within 10% of its 7.11 time | 0.1 to 5.6% over (hopper on sand 1.31 to 1.39 ms; the rest within 1%) | met |
  | B2 hopper on rover, 1 thread | at most 3.0 ms | 2.52 ms mean, 2.70 ms while touching | met |
  | B3 16 craft awake, 4 threads native | at most 6.0 ms, speed-up at least 2.5 | 4.56 ms mean of 5 runs through the test queue at 5 to 7% CPU busy (earlier rounds 5.07 to 6.88 on a busy machine), 1 thread 17.4 ms, speed-up 2.5 to 3.4 | met |
  | B3 in the browser, 4 pool workers | at most 8.3 ms | 5.61 to 5.78 ms (headless, five runs through the test queue at 4 to 6% CPU busy; copies 7 to 9%); earlier rounds on a busy machine 7.13 to 10.29 | met |
  | B4 chain, one island | at most the 1-thread B3 time plus 15% | 23.9 to 25.0 ms, about 0.98 times the 1-thread B3 time (a clamped row, one island, 79 pairs) | met |
  | B5 contact search | at most 10% of the B3 step | 0.49 ms, 7.5% on 4 threads (2.6% on 1) | met |
  | Fallback, B3 on 1 thread | stated | 17.4 ms per step (a 30 Hz step has 33 ms) | stated |

  After the B3 follow-ups and a retake on a quiet machine through the test queue (ER 008, 2026-11-23: persistent pool, longest island first, packing and the contact search on the pool, lane 0 last in the browser) every line is met: B3 4.56 ms natively against 6.0 and 5.6 to 5.8 ms in the browser against 8.3.

### 9. Visual layer ([Plan 009](docs/plans/009_visual_layer.md))

- [x] Meshes tear along seams when the seam beams break, with particles covering the gap. (`src/effects/tear.ts` cuts a mesh along its seams and opens it at the step the tracker opens the seam; `src/effects/gap-particles.ts` feeds a bounded pool along the open seam's line for 90 steps, seeded by step and seam id. On the plane's snapped wing seam 3 opens at step 318, the particles start that step, their box covers the gap line, and the gap is never bare; the CPU twin and the shader's 32-bit copy agree within 1e-3 m; the same recording gives the same particles twice and the hash is unchanged with the layer on; see ER 009, phases 9.1 to 9.3.)
- [x] Small wreckage becomes GPU debris. (`src/effects/debris.ts`: pieces chosen by 9.4 stop being read as simulation and become pooled instanced debris, 4096 chunks, oldest recycled first, starting at the piece centre and velocity and resting on the ground; the TSL version is `makeDebris` in `web/stage3d.ts`. Headless only: the shader has not run on a GPU. Proved in `test/debris.test.ts`.)
- [x] Ball-water splashes, wakes and dust react to the craft (visual only). (`src/effects/water-balls.ts` throws balls at a splash and along a wake; `src/effects/dust.ts` puffs dust from wheels and skids, a ring at a landing and a plume near soft ground, counts by material (sand and snow over mud, rock none); both bounded pools, seeded by step and node, CPU twin and 32-bit copy agree, hashes unchanged with the layer on. Headless only: neither shader has run on a GPU. See ER 009, phases 9.7 and 9.8.)
- Follow-up, not a check, now done ([Plan 009](docs/plans/009_visual_layer.md), 9.11 and 9.12): faces must not connect pieces that have separated. In the plane's hard pull, 188 of 1184 triangles at the tail and tailplanes are still bound to nodes of two vessels, because the cut follows fully broken seams and the core splits by connectivity (ER 009, 2026-11-24, wrap).

## How this page is kept

- When a check is proven, tick it and update the two percentages in the table, in the same commit as the work.
- When a milestone starts, it gets its own plan and engineering record; only the current milestone is planned in detail.
- A new idea goes to one of three places: a check in an existing milestone (it is part of version 1), the "Later" list (it is not), or it replaces something (say what it replaces). Weights are re-balanced only when a milestone is added or removed, with a one-line reason in the engineering record.
- Progress reports use the overall number from this page.

## Later (not in version 1)

- Multiplayer (the north star; no decision here should block it).
- Heat: strength falls with temperature, for re-entry and engine fires.
- Ball fluids that drive gameplay in small contained places.
- Detail levels for distant craft.
- Sequencer and walker-brain controller parts.

## Open questions

Kept in the [spec](docs/research/node-beam-engine-design-spec.md#open-questions). The ones with a deadline:

- Performance budget: set in Plan 008 and measured in 8.13 (table under milestone 8); B3 misses it, follow-up in ER 008.
- Is the 2D bridge builder a shippable mini-game or a test bed: needed at the start of milestone 2.
- Hosting and the headers threads need: no longer blocking; Plan 008 sends islands to workers as copies, which needs no special headers.
- Multiplayer model: after version 1, but it sets how strict determinism must stay.
