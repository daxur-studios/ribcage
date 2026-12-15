# ribcage roadmap

Last full test run (`pnpm test` and `cargo test --release`, see AGENTS.md *Which tests*): 2026-12-12, Plan 023 phase 23.3.

**Where we are (2026-12-12, milestone 19 at its own two checks; milestone 18 at three of five checks, milestone 21 at three of five, milestone 24 at two of four).** Overall **71%**, scored by ticked checks only. It rose from 48% on 2026-12-06 when milestone 20, round planets, finished, to 55% when the debug view's core writer passed its first check, to 58% when milestone 22, the debug view, finished, to 63% when milestone 14, landing gear and a full flight, closed on three of four checks (the gear cycle in the circuit is a miss), and back to 60% on 2026-12-09 when milestone 24, characters, was added (total weight 120 to 126). It rose to 61% the same day when milestone 18 ticked two of its five checks (event bytes equal across threads and WebAssembly, and the Events page running from the packed package), and stayed at 61% when its third check, saving wrecks, passed. It rose to 67% on 2026-12-10 when milestone 15, fuel and staging, finished on five of five checks, and to 70% the same day when milestone 21 ticked three of its five checks (the part contract, a custom part given as data, and the consumer notes). It rose to 73% on 2026-12-12 when milestone 19 ticked the drawn error and wrong-side guard (scored in 12), Plan 013's 13.7 and time warp on rails; B3 stays open. It fell to 71% the same day when milestone 25, physics warp, was added (total weight 126 to 129).
 It rose to 74% the same day when the characters branch joined, with two of milestone 24's four checks ticked (the walkers, and the googly eyes). It fell to 69% on 2026-12-13 when milestone 27, rigid solids, was added (total weight 129 to 137). It fell to 66% the same day when milestone 28, brittle ground and fracture, was added (total weight 137 to 143). It rose to 71% on 2026-12-14 when milestone 17, control parts, finished on seven of seven checks.
- Works and has been shown: parts and assembly, aerodynamics, ground and water, craft-against-craft collision, the visual layer, mechanisms, scale and teleport, self-collision on the page, round planets with gravity toward the centre (the Tiny planet page), the debug view (the Debug page), fuel and staging (the Rockets group on the craft page), time warp on rails and structural damping (the Warp scene and Stability group on the craft page), the part contract with custom parts given as data (the Parts page), and control parts: gimbal, RCS, parachutes, airbrake, moving surfaces and grid fins (the Rockets, Control and Flight groups on the craft page).
- Not yet shown: a plane folding its gear in a flown circuit and landing clean; no explosions or game events exist.
- **Last finished: milestone 15, fuel and staging** ([Plan 021](docs/plans/021_fuel_and_staging.md)), on five of five checks: tanks burn to dry mass, a tall rocket accelerates as it lightens, a decoupler splits two stages with momentum kept, a two-stage flight stages at 400 m and the spent stage crashes, one hash on 1, 2 and 8 threads and in WebAssembly; the Rockets group on the craft page and a narrated video. Before that, milestone 14, landing gear and a full flight ([Plan 017](docs/plans/017_gear_and_full_flight.md)), on three of four checks: the gear plane takes off, flies a circuit and lands to a stop, a belly landing and a hard landing that snaps a leg off, one hash everywhere, the Flight scenes on the craft page and a narrated video; the gear cycle in the circuit (G3) is a miss, the recorded flight lands gear down. Before that, milestone 22, the debug view ([Plan 026](docs/plans/026_debug_view.md)).
- **Now: milestone 18, game hooks** ([Plan 024](docs/plans/024_game_hooks.md)): 24.0 to 24.2 done (event inventory, crash, splash and contact-ended events, the TypeScript event layer).
- Proposed (2026-12-13, API agreed the same day, 30.1 loads and compaction done in package 0.18.0, 30.2 erosion and 30.3 site restore and save in 0.19.0, 30.4 consumer guide and entry exports in 0.19.1, 30.5 presets tuned in 0.19.2, 30.6 ground pass cost inside the agreed budget in 0.19.4 (4 and 6 engines under 0.5 ms a step in WebAssembly, 36 engines 1.7 ms), 30.7 the craft page's Surface loads scene with a narrated video; no weight yet): surface loads and erosion for a consuming game's exhaust ([Plan 030](docs/plans/030_surface_loads_and_erosion.md)), a milestone 26 once its weight is set.
- Next (reordered 2026-12-07 so a consuming game can build on the library sooner; 19's warp done 2026-12-12, its B3 damaged-part row still open): 25 physics warp (added 2026-12-12; 17, control parts, done 2026-12-14); then 16 explosions, 24 characters (added 2026-12-09), 13 self-collision, the rest of 12, 19 and 21. Milestone 27, rigid solids ([Plan 031](docs/plans/031_rigid_solids.md), added 2026-12-13), goes straight after 17, so consuming games can move off a separate rigid-body engine. Milestone 28, brittle ground and fracture ([Plan 032](docs/plans/032_brittle_ground_and_fracture.md), added 2026-12-13), follows 27 and Plan 030's merge: rock that craters and throws real chunks, and rocks that split.
- Rule: every milestone ends in a page scene and a narrated video; passing tests alone never finish one. History: [ER 013 to 017](docs/engineering-records/index.md).

This page is the single answer to "what are we building, and how far along is it?". The design is the [spec](docs/research/node-beam-engine-design-spec.md). The detailed work for the current milestone lives in its plan.

## What we are building

A real-time node-beam physics engine for a KSP-like building game. Rockets, planes, rovers, buildings and bridges are built from parts, and they flex, bend and break under load. Rust core compiled to WebAssembly, drawn by Three.js in the browser.

**Version 1 is done when** a player can assemble a craft from parts, including moving ones (hinges, rotors, deployable legs and gear, wheels with suspension) and control ones (gimballed engines, RCS, parachutes, decouplers), fuel it, stage it, fly or drive it over ground and water, on flat ground or a round planet with gravity toward its centre, rest there asleep, take off and land on its gear, crash it into terrain or another craft, and watch it bend, tear apart along its seams or blow up. Humanoid and cat characters walk on their legs, kept upright by a capped balance assist, and get knocked down, thrown and torn apart by hits and blasts like everything else. The same inputs always give the same result, at a steady frame rate. A consuming game can hear about every break, crash, splash, explosion and staging through events. **Each milestone ends in something you can see in ribcage itself, on the craft page or its own demo page, plus a narrated video (local Kokoro voice, kept local).** Passing tests alone never finishes a milestone, and nothing needs a consuming game to be seen.

**Not in version 1:** multiplayer, heat damage, gameplay-driving ball fluids, the game around the engine (career, missions, UI beyond a test bed).

## Progress

Each milestone has a weight (its share of the whole) and a short list of checks. A check is something that can be seen or tested, never "code written". Milestone progress is ticked checks divided by total checks, never phase counts. Overall progress is the weighted sum divided by the total weight (143 since Plan 019 added milestones 20 and 21, Plan 026 milestone 22, Plan 027 milestone 23, the characters brief milestone 24, Plan 029 milestone 25, Plan 031 milestone 27 and Plan 032 milestone 28). A milestone's last check is always "seen on its page, with a narrated video kept local".

| # | Milestone | Weight | Done | Status |
| --- | --- | --- | --- | --- |
| 0 | Scaffold | 1 | 100% | done |
| 1 | Solver core and tools | 6 | 100% | done |
| 2 | 2D bridge builder | 4 | 100% | done |
| 3 | 3D on terrain in Three.js | 5 | 100% | done |
| 4 | Parts and assembly (first playable slice) | 6 | 100% | done |
| 5 | Rigid by default | 7 | 100% | done |
| 6 | Aerodynamics | 5 | 100% | done |
| 7 | Ground and water | 5 | 100% | done |
| 8 | Craft-against-craft collision and threads | 5 | 100% | done |
| 9 | Visual layer | 4 | 100% | done |
| 10 | UI cleanup and the growth video | 2 | 100% | done |
| 11 | Mechanisms, wheels and legs | 5 | 100% | done |
| 12 | Scale, far scenes and teleport | 4 | 75% | 3 of 4 checks; drawn error met in 19 (2026-12-12); the budget (B3) open in 19 |
| 13 | Self-collision inside a craft | 3 | 0% | 0 of 3 checks; rest moved to 14, cost and 30 Hz to 19; the wing-root fold is proved here again (moved back from 14 on 2026-12-07) |
| 14 | Landing gear and a full flight | 8 | 75% | 3 of 4 checks; done 2026-12-08 except the gear cycle in the circuit (G3, a miss: the recorded flight lands gear down); fin fixed, take-off, landing to a stop, belly and hard landings, one hash natively, in WebAssembly and in the browser; narrated video kept local; cost 4.7 to 7.0 ms per step, a miss |
| 15 | Fuel and staging | 7 | 100% | done 2026-12-10: 5 of 5 checks; the Rockets group on the craft page with per-tank gauges, one hash on 1, 2 and 8 threads and in WebAssembly, narrated video kept local |
| 16 | Explosions | 7 | 0% | in progress: 22.0 law fitted and 22.1 blast command done 2026-12-12 on a branch, ported onto master 2026-12-14 (ABI 55, package 0.20.0); 22.2 blast against structures done 2026-12-14 (no page yet); 22.2b travelling front and big yields done 2026-12-14 (ABI 56, package 0.21.0); 22.2c beams catch the blast done 2026-12-15 (ABI 57, package 0.22.0; a bare tower now comes down); 22.3 exploding tanks done 2026-12-15 (ABI 58, package 0.23.0; crash, chain and plane scenes in tests, no page yet); 22.3b craters done 2026-12-15 (ABI 59, package 0.24.0; a Glasstone and Dolan law in tests, no rim until Plan 032.3, no page yet); scope widened 2026-12-14: yields from 1 kg to a 1 kt nuclear bomb with a travelling front, fuelled tanks that burst or blast, craters, blasts into the fracture work |
| 17 | Control parts: gimbal, RCS, parachutes, airbrakes, moving surfaces, grid fins | 6 | 100% | done 2026-12-14: 23.1 gimbal, 23.2 RCS, 23.3 rope lines and 23.4 parachute (ABI 52, package 0.17.0) 2026-12-12, 23.5 airbrake, 23.6 moving surfaces and 23.7 grid fins (host only) 2026-12-13, 23.8 craft file version 5 and the scenes' replays, and 23.9 the craft page's Rockets, Control and Flight scenes with two narrated videos, 2026-12-14 |
| 18 | Game hooks: events and API | 4 | 60% | 3 of 5 checks (byte equality, the packed package and saving wrecks, 2026-12-09); explosion, staging, chute and boom events wait for 15 to 17; started beside 14's video: 24.0 event inventory, 24.1 crash, splash and contact-ended events (ABI 40), 24.2 the TypeScript event layer and guide, 24.3 byte equality (tests only; the check also needs the Events page), 24.4 the sound and effects example, 24.5 package 0.5.0 with the version rule and 24.6 the Events page and its narrated video, and 24.7 world save (ABI 41, package 0.6.0, Save world and Load world on the craft page; its check still needs a video) and its narrated video done; saving wrecks moved in from 19 |
| 19 | Engine leftovers | 6 | 50% | 3 of 4 checks ticked 2026-12-12 (drawn error and guard, 13.7, warp on rails), the first two scored in 12 and 13, so 2 of 4 count here; B3 open (one damaged part per craft, +124%); saving wrecks moved to 18 |
| 20 | Round planets | 8 | 100% | done (5 of 5 checks); 20.1 to 20.6 done: gravity toward a centre, the local up everywhere, craft park on an exact sphere and on hilly ground, a round sea a raft parks on, a rover lap with ruts and a far-side hop; 20.7 one hash on 1, 2, 8 threads and WebAssembly at 100 m to 1,000 km, cost within 5% ; 20.8 the Tiny planet page, its headless test and a narrated video (kept local) |
| 21 | Parts from CAD | 6 | 60% | 3 of 5 checks (the part contract, the custom grid fin and the consumer notes, 2026-12-10, each on the Parts page with a narrated video); [Plan 018](docs/plans/018_part_authoring_and_cad.md) active: 18.2, 18.5 and 18.6 done; 18.3 wheels and 18.4 catch tower wait |
| 22 | Debug view | 4 | 100% | done (3 of 3 checks); 26.1 the core writer (ABI 39), hash unchanged on every mask; 26.2 and 26.3 the Three.js adapter and its cost; 26.4 the Debug page (every category over six scenes, hash equal to Node with all on, B3 browser cost 1.6 ms a frame on the GPU backend) and a narrated video |
| 23 | Fast tests | 2 | 0% | In progress: 23.3 to 23.5 committed (landing hop shared, effects-wall replays, pages-scale and collision split). [Plan 027](docs/plans/027_fast_tests.md); Rust suite 774 s in release (debug over 55 min), TypeScript 854 s at the start; target 300 s each; can run beside 20 |
| 24 | Characters: humanoid walkers and cats | 6 | 50% | 2 of 4 checks (walking and parking, googly eyes; 2026-12-12); added 2026-12-09 after explosions; [design brief](docs/research/characters-design-brief.md) and [Plan 028](docs/plans/028_characters.md) drafted; 28.0 to 28.8 and 28.10 done (assist, get-up, walkers, cat, breaking pins, damage, seats, a parked crowd, googly eyes, the finished page and four narrated videos); 28.9 (blast) waits for Plan 022 22.1; the assist check still needs the shrug-off and the held push shown on the tiny planet |
| 25 | Physics warp | 3 | 0% | added 2026-12-12 after 17; [Plan 029](docs/plans/029_physics_warp.md) drafted: more 1/60 s steps per frame up to the measured ceiling, a host warp policy, burns on rails in vacuum |
| 27 | Rigid solids: shapes, static and kinematic bodies, meshes, queries | 8 | 0% | added 2026-12-13 after 17; [Plan 031](docs/plans/031_rigid_solids.md) proposed: shapes on rigid bodies colliding both ways with soft craft, static meshes, materials, layers, sensors, ray and overlap queries |
| 28 | Brittle ground and fracture: craters, rims, chunks, splitting rocks | 6 | 0% | added 2026-12-13 after 27; [Plan 032](docs/plans/032_brittle_ground_and_fracture.md) proposed: rock ground cracks and craters by a stated law, throws Plan 031 solids as chunks, rocks split with momentum kept; waits for Plan 030's merge and Plan 031 |
| | **Overall** | **143** | **71%** | (61 + 7 + 8 + 4 x 0.75 + 4 + 8 x 0.75 + 4 x 0.6 + 6 x 0.6 + 6 x 0.5 + 6 x 0.5) / 143 = 70.6, shown as 71 |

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
| 10 | UI cleanup and the growth video | Opus ([Plan 011](docs/plans/011_ui_cleanup_and_growth_video.md)) | Sonnet for the home page, picker, menus and storyboard; Haiku for the bar roll-out, titles, labels, retakes from existing recipes and stitching | Page work is judged by eye; most phases are mechanical once the bar and wording are fixed |
| 11 | Mechanisms, wheels and legs | planned (Opus, [Plan 014](docs/plans/014_mechanisms_wheels_and_legs.md)) | Opus for the craft-file joint format, the lock, the sliding joint, the wheel contact and the leg and gear feel; Sonnet for the rover port, the wing fix, wheel units, hinge and rotor parts and the pages; Haiku for re-records, ticks and indexes | The lock, slider and wheel contact are new numerics in the core that every moving part rests on; the generators and pages follow known patterns |
| 12 | Scale, far scenes and teleport | planned (Opus, [Plan 015](docs/plans/015_scale_far_scenes_and_teleport.md)) | Opus for the far-scene measurements, the teleport design and command, the decisions and any core fix or origin shift; Sonnet for the scale scenes, the sweep, the render origin's host paths and the pages; Haiku for re-records, ticks and indexes | Far-scene numerics and a move that must keep every joint and hash are costly to redo; the sweep and pages follow known patterns |
| 13 | Self-collision inside a craft | planned (Opus, [Plan 016](docs/plans/016_self_collision.md), reviewed by seven models in [C001](docs/consensus/C001_session-review.md)) | Opus for the part tag, filters, rest-overlap margin, activation and wrong-side guard; Sonnet for the reproductions, determinism runs, cost, page and demo; Haiku for re-records, ticks and indexes | The filters and margin decide whether seams stay quiet or jitter, and a mistake costs a re-record; the scenes and measurements follow known patterns |
| 14 | Landing gear and a full flight | Opus ([Plan 017](docs/plans/017_gear_and_full_flight.md)) | Opus for the fin snap, take-off and landing feel and the wing fold; Sonnet for the runway scenes, page and video; Haiku for re-records, ticks and indexes | The fin snap is a structural fault of unknown cause and landing feel is tuning; the scenes reuse the gear and plane |
| 15 | Fuel and staging | Opus ([Plan 021](docs/plans/021_fuel_and_staging.md)) | Opus for mass change without energy gain and the decoupler split; Sonnet for the parts, craft file fields, scenes, page and video; Haiku for re-records, ticks and indexes | Changing mass mid-step touches momentum, sleep and bodies; the parts follow known generators |
| 16 | Explosions | Opus ([Plan 022](docs/plans/022_explosions.md)) | Opus for the blast law, damage and hard-hit trigger; Sonnet for effects, the Explosions page and video; Haiku for re-records, ticks and indexes | A blast must give real, deterministic damage; the effects are visual only |
| 17 | Control parts: gimbal, RCS, parachutes, airbrakes, moving surfaces, grid fins | Opus ([Plan 023](docs/plans/023_control_parts.md)) | Opus for the parachute lines and opening, RCS momentum, the aero strip following a hinge and the grid-fin element; Sonnet for the gimbal, the airbrake and fin parts, scenes, page and video; Haiku for re-records, ticks and indexes | Lines under a sudden load and a strip coupled to a moving hinge are new numerics; the gimbal is a hinge on an engine |
| 18 | Game hooks: events and API | Opus ([Plan 024](docs/plans/024_game_hooks.md)) | Sonnet for the event layer, example, Events page and video; Opus if event order differs across threads; Haiku for docs index and ticks | Mostly API and pages over events the core already sends |
| 19 | Engine leftovers | Opus ([Plan 025](docs/plans/025_engine_leftovers.md); rails and save a pre-plan) | Opus for B3, the drawn error, the wrong-side guard, rails and world save; Sonnet for benchmarks, the energy monitor, pages and video; Haiku for re-records, ticks and indexes | Numerics and determinism, costly to redo; measurements follow known patterns |
| 20 | Round planets | [Brief](docs/research/round-planets-design-brief.md) and [Plan 020](docs/plans/020_round_planets.md) done (Opus) | Opus for the frame, gravity toward a centre, sleep on a sphere and round-ground contact; Sonnet for removing the "down is −y" assumptions, the planet ground generator, round water and air, the Tiny planet page and video; Haiku for re-records, ticks and indexes | Touches the solver, contact, sleep, water and air at once, like milestones 5 and 8; every flat scene must keep its hash |
| 21 | Parts from CAD | Opus ([Plan 018](docs/plans/018_part_authoring_and_cad.md)) | Sonnet for the part contract, the tower reconciliation and consumer notes; Opus for tyre contact and compliance and the custom part's validator; Sonnet for wheel presets, scenes and video; Haiku for re-records, ticks and indexes | The contract and pages follow known patterns; tyre contact and validating a part given as data are new rules in the core |
| 22 | Debug view | Opus ([Plan 026](docs/plans/026_debug_view.md)) | Opus for the core writer and record layout; Sonnet for the Three.js adapter, cost, page and video; Haiku for re-records and ticks | The layout is ABI and must stay stable for games; the adapter and page follow known patterns |
| 24 | Characters | Opus ([brief](docs/research/characters-design-brief.md) and [Plan 028](docs/plans/028_characters.md)) | Opus for the balance assist, knock-down and get-up and the gait feel; Sonnet for the character generators, eyes, page and video; Haiku for re-records, ticks and indexes | The assist is new numerics in the substep loop that must keep sleep and every hash; the generators reuse joints and capsules |
| 25 | Physics warp | Opus ([Plan 029](docs/plans/029_physics_warp.md)) | Sonnet for the cost sweep, the page warp and policy, page and video; Opus for burns on rails; Haiku for ticks | The sweep and page follow known patterns; packing a running engine touches mass change and the pack contract |
| 27 | Rigid solids | Opus ([Plan 031](docs/plans/031_rigid_solids.md)) | Opus for solid-against-solid manifolds, kinematic contact and wheels on solids, and the zero-node body; Sonnet for analytic shape tests, the mesh tree, queries, layers, host methods, the page and video; Haiku for re-records, ticks and indexes | Resting stacks that give the same bits everywhere are new numerics in the contact solve; the rest follows known collision patterns |
| 28 | Brittle ground and fracture | Opus ([Plan 032](docs/plans/032_brittle_ground_and_fracture.md)) | Opus for the crater law, the core shard cutter, splitting with momentum kept, the brittle ground pass and chunk launch; Sonnet for the scenes, cost sweep, page and video; Haiku for re-records, ticks and indexes | Order-free integer impact sums and a cutter that gives the same bits everywhere are new numerics; scenes and page follow known patterns |

Every milestone and every worthwhile slice also gets a demo: see the [demo and media plan](docs/research/demo-and-media-plan.md).

Planning has two stages. The costly-to-redo milestones (5 and 8) have an early design brief, and milestone 1 follows the [core layout rules](docs/research/core-data-layout.md) those briefs produced. Every milestone from 14 to 22 now has a phase plan, drafted ahead; each is re-read against the code in its first phase. No Fable planning remains nominated; a new nomination needs the owner's approval.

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
- Follow-up, not a check, now done ([Plan 009](docs/plans/009_visual_layer.md), 9.11 and 9.12): faces must not connect pieces that have separated. In the plane's hard pull, 188 of 1184 triangles at the tail and tailplanes are still bound to nodes of two vessels, because the cut follows fully broken seams and the core splits by connectivity (ER 009, 2026-11-24, wrap). Still reported stretched on screen, so [Plan 010](docs/plans/010_mesh_separation_verification.md) (10.0 done, the seven scenarios run on the page's rig and match the closed forms to 1e-9; 10.1 done, the invariants I1 to I7 and the cause classifier measure the shader's drawn corners and fail on the uncut binding; 10.2 done, negative controls and the sensitivity gate pass, and the 9.12 hiding rules are found inert in the unshared mesh; 10.3 done, the current tree measured: a thread-held cut draws long faces, every clean cut leaves 0.25 m stubs inside the gap, failing invariants committed as todo; 10.3b done, the fix: a face on a broken beam whose ends have parted, or a rebound face, is hidden while its binding would stretch it past 2%, so S1 to S7 hold every invariant and the todo tests are required; 10.3c done, the page checked against a camera fitted from its screenshots: no piece is culled or lost, the shapes missing with effects on were the faces stretched across the break, and a small piece now keeps its own faces) made the bug reproducible and measurable on controlled bars and slabs, then fixed it. Phases 10.4 to 10.6 are done too: a software rasteriser silhouette test and a headless-browser pixel count of the gap on the page's own shader now guard the fix.

### 10. UI cleanup and the growth video ([Plan 011](docs/plans/011_ui_cleanup_and_growth_video.md))

- [x] One home page, one navigation bar and one stylesheet on every page; `/` lands on the home page; every link resolves and no page is a dead end.
- [x] Each page has a title, one plain sentence and a quiet status line with engine numbers behind a details toggle; the pool-worker failure is a quiet note.
- [x] The craft page has a scene picker grouped by milestone, menus for Recording, Craft file and View, a readable hint and no horizontal overflow at 1024 and 390 px; developer check pages are labelled.
- [x] A narrated video of how ribcage grew, milestone 0 to 9, one voice, landscape, every clip with real speech (local only).
- All of it with no engine change and every hash unchanged.
- Follow-up, not a check, done ([Plan 012](docs/plans/012_installable_package.md)): the package installs from a packed tarball and steps the plane circuit to its recorded hash in Node and in an Angular (esbuild) app, workers and wasm included; tags `v0.1.0` and `v0.1.1`, no engine change and no percentage change.

### 11. Mechanisms, wheels and legs ([Plan 014](docs/plans/014_mechanisms_wheels_and_legs.md))

- [x] Joints and named actions are declared in the craft file; the rover built from a file drives the mud scene within 2% of the hand-wired rover's sinkage and speed. (Craft file version 2: hinge joins and a `throttle` action; on mud the file rover sinks 0.1758 m against 0.1764 m and drives 0.688 m/s against 0.695 m/s, `test/craft-joints.test.ts`, ER 014, phase 14.0.)
- [x] A locked hinge holds within 0.5° under 10 times the hopper's hard-landing torque with no energy gain, and lets go with an event past its break torque. (`CMD_SET_JOINT_LOCK`, ABI 27: a 400 kg arm locked at 0.5 rad holds within 0.028° under 1.125 MN·m, drifts 4e-7 rad with no energy gain over 10 minutes, and past a 100 kN·m break torque lets go in one step with one `joint_broken` event; `core/tests/joint_lock.rs`.)
- [x] A sliding joint's spring oscillates within 2% of `sqrt(k/m)`, gains no energy over 10 minutes and keeps momentum; a travel limit hit at 5 m/s gains none. (`CMD_ADD_SLIDER`, ABI 28: frequency within 0.07% on a body and 0.17% on a live carriage, no minute of 10 gains energy, a 5 m/s limit hit gains none; a free slide of two bodies keeps linear momentum to 2e-14 and angular to 5e-12, a loaded one keeps angular only to the step, about 1e-4 to 7e-4 of it, falling tenfold at a quarter of the substep; `core/tests/slider.rs`, ER 014, phase 14.2.)
- [x] A wheel rolls on flat rock at 10 m/s with its hub steady to 1 mm, brakes within 5% of `v²/(2μg)`, slides sideways at the friction limit, climbs a 15° slope and still leaves ruts on mud. (`CMD_ADD_WHEEL`, ABI 29: the wheel's body meets the ground as the true circle; hub range 0.000 mm at 10 m/s against the 24-node ring's 1.33 mm, brake within 1.3% of `v²/(2μg)`, a 3 m/s side slide within 1.1%, a 15° rock slope climbed at 120 N·m a wheel, ruts along both tracks on mud; `core/tests/wheel.rs`, ER 014, phase 14.3.)
- [x] A wing 12% thick at the root stands on a 0.6 m fuselage wall and flies the circuit; sweep moves its aerodynamic centre as the planform formula says; a wing carries an aileron and a flap. (A root adapter, thickness as a share of chord, sweep, dihedral, incidence and up to three control strips per wing; the plane with 12% wings on a 0.6 m wall flies the circuit (heading 363.5°, 24 substeps), the sweep moves the aerodynamic centre by the planform formula, the aileron and the flap each move alone; the reference plane and its circuit hash are unchanged; `test/wing-free.test.ts`, ER 014, phase 14.4.)
- [x] A compact leg deploys, locks and takes the hopper's 3 m/s landing within its stroke; the plane retracts and extends its gear and lands on it at 60 m/s. (Four part types, a bracket, a strut, a foot and a wheeled carriage, and `withCompactLegs` / `withGear` in `src/parts/legs.ts`; no core change, ABI stays 29. The hopper with four compact legs lands 3 m/s on the pad and five rough spots with no break and no yield, stroke at most 0.274 of 0.35 m; a folded 2.9 m strut and a crush bay do too; the plane retracts, extends and lands at 60 m/s on its gear, stroke 0.278 of 0.3 m. `test/legs.test.ts`.)
- [x] A rover on suspended wheel units steers round a stated circle within 5%, and an arm of three hinge parts lifts and holds a 20 kg block. (Wheel units of knuckle, sprung carrier and wheel, and hinge, link and rotor parts, all craft file joins and actions: the rover circles 7.947 m against the design 8.062 m on rock and 7.936 m on sand, 1.4% and 1.6% off, and drives sand straight; an arm of three servo hinges lifts the 20 kg block 1.54 m to its angles within 0.005 rad and the lock holds it within 0.6 mm; `test/wheel-units.test.ts`, `test/arm.test.ts`, ER 014, phase 14.6. The unit rover costs 3.3 times the plain one per step, so the cost half of the last check is open.)
- [x] Every new scene ends on one hash on 1, 2 and 8 threads, natively and in WebAssembly; the suspended rover's cost per step is measured and held to a stated budget, under 4 times today's rover. (J7: four mechanism scenes on the craft page replay to one hash on six thread and order set-ups, natively and in WebAssembly, phase 14.7. Budget, 2026-11-30, `test/wheel-units.test.ts` in WebAssembly on rock: a four-wheel rover on suspended wheel units costs 1.40 to 1.41 ms per step, against 0.40 to 0.43 ms for the plain rover, 3.3 to 3.5 times. The extra goes to 12 bodies and 12 joints against 4 and 4. See ER 014, 2026-11-30.)
- [x] The suspended rover costs under 1.5 times today's rover per step (J8). One wheel body and one joint per corner ([Plan 014](docs/plans/014_mechanisms_wheels_and_legs.md) phase 14.9, `CMD_ADD_WHEEL_UNIT`, ABI 30): 1.03 to 1.07 times in three measured sets (best of three runs each, WebAssembly, rock), against 3.3 to 3.5 times with the first form. The circle is still within 0.1% of the design radius.
- [x] A pinned tower with two hinged catch arms catches a 1.5 t booster dropped on the open arms, holds it 60 s with no yield and the tower standing, and rejects a lateral miss. (Rebuilt destructible 2026-12-01: live lattice tower, live truss arms on locked hinges, a crushable tank. `src/catch-scenes.ts`, `test/catch-tower.test.ts`, ER 014, phase 14.8: stock held 60 s with 0 yields; the full-scale 200 t booster caught and held 60 s with 0 yields, arm strain 0.0185 just under yield; an overload crushes the tank, a 24 MN shove buckles the tower. Ram added: a second live booster flung at the tower, a 200 t one at 60 m/s brings it down, a 1.5 t one is crushed against the stock tower and the caught booster survives; ER 014.)

### 12. Scale, far scenes and teleport ([Plan 015](docs/plans/015_scale_far_scenes_and_teleport.md))

Moved in the 2026-12-05 reset (counted once, here; proved there): the step-time budget check (B3) and the drawn-error check go to milestone 19.

- [ ] Step time is measured as scenes grow (craft, nodes, joints, wheels, contact pairs), custom-part scenes included, natively and in WebAssembly on 1 and 4 threads and in the browser, with one hash across thread counts at every point; every promised budget point is met by the median of 5 through the test queue, and every miss is stated with its cause.
- [x] A craft far from the origin behaves as the same craft at the origin, within stated tolerances or inside a one-ulp control spread, up to the decided range: the wheel-unit rover, the hopper on deployed legs, the catch tower holding a booster and the other joint scenes, with ground and water checked and the hash equal on 1, 2 and 8 threads and in WebAssembly. (Headless: to the promised 100 km every scene is within tolerance or inside the control spread, hashes equal natively on 1, 2 and 8 threads; ER 015, phases 15.2, 15.4, 15.5.)
- [x] What is drawn stays within 0.1 mm of the core's position for everything within 2 km of the render origin and within 1 mm out to 25 km from it, at every distance in the range (a render origin; reworded in 15.4 because half an f32 step is 1.2e-4 m at 2,048 m), and whether the core itself needs a floating origin is decided from the measurements, and built if it is. (Met in milestone 19, Plan 025's 25.2 and 25.6: the render origin snaps to 512 m, drawn error at most 7.5e-5 m at every distance, `test/render-origin.test.ts`; the 1000 km rover on the craft page, narrated video kept local.)
- [x] A whole vessel is teleported nearby and far by a recorded command, deterministic on every thread count and in WebAssembly, with no energy gain and no joint break, for every part type, a caught booster, a docked pair and a split vessel; the pages show it and a narrated demo is recorded. (ER 015, phases 15.7, 15.8, 15.13, 15.11. Known: at 1,000 km, outside the promised range, four part types drift beyond ten times the control spread after a teleport.)

### 13. Self-collision inside a craft ([Plan 016](docs/plans/016_self_collision.md))

Moved in the 2026-12-05 reset (counted once, here; proved there): check 1 to milestone 14 (the landing and 240 Hz half; moved back here on 2026-12-07, so 14 can close on its gear checks, with the Wing fold scene from 17.5 as the starting point) and 19 (the 30 Hz half, Plan 016 phase 16.4); check 2 to 14 (the plane fin that snaps at about step 280 blocks L3); check 3 to 19 (the two cost rows).

- [ ] A hopper leg hanging on by one beam does not fall through the belly, and a wing with a broken root folds against the fuselage, not through it, with the deepest self penetration under half a node radius at 30 Hz and 240 Hz.
- [ ] Every catalogue craft with every part forced to collide with itself stands 10 s with no self-contact impulse, energy drift or yield beyond the feature-off run; a seam with one of six beams cut loads the other five under 1% more.
- [ ] Every self-collision scene ends on one hash on 1, 2 and 8 threads and in WebAssembly; an intact craft adds under 1% to B3, one damaged part per craft under 10% (median of 5 through the queue); a narrated demo is recorded.

### 14. Landing gear and a full flight ([Plan 017](docs/plans/017_gear_and_full_flight.md))

The wing-root crash check moved back to milestone 13, check 1, on 2026-12-07; the reorder note is in ER 017.

Every check below is also seen on the named page, in a headless browser ending on Node's hash, and shown in the milestone's narrated video.

- [x] The plane stands 10 s on rock with no beam broken: the fin no longer snaps off at about step 280, and Plan 016's L3 passes on both planes. Seen on the craft page, Flight group, "Plane on the runway". Narrated video kept local.
- [ ] The plane starts at rest on its gear on a runway, takes off, retracts the gear, flies a circuit, deploys it and lands to a stop with nothing broken and the stroke inside its limit. Seen on the craft page, Flight group, "Take-off and landing", with Retract and Deploy buttons and a keyboard. Narrated video kept local. **Miss (2026-12-08):** the flight is recorded and lands to a stop, but with the gear down; one bounded attempt at the gear cycle in the circuit failed to land clean (ER 017), so this check stays open.
- [x] Gear crash cases: a hard landing snaps a gear leg, and a gear-up landing slides on the belly. Seen on the craft page, Flight group, "Hard landing" and "Belly landing". Narrated video kept local.
- [x] Every new scene ends on one hash on 1, 2 and 8 threads and in WebAssembly, and the recorded flight replays on the page from the Recording menu. Narrated video kept local.

### 15. Fuel and staging ([Plan 021](docs/plans/021_fuel_and_staging.md))

- [x] A tank holds fuel, an engine burns it at its stated rate, the tank mass falls to its dry mass within 0.1% and the engine stops when empty. Seen on the craft page, Rockets group, "Burn to empty". Narrated video kept local.
- [x] A tall rocket's acceleration rises as it burns, matching thrust over current mass within 0.5%, with no energy gain from the mass change. Seen on the craft page, Rockets group, "Tall rocket burn". Narrated video kept local.
- [x] A decoupler part joins two stages and fires by command or a staging list in the craft file; the stages become two vessels with masses summing to the whole and momentum kept to 1e-12. Seen on the craft page, Rockets group, "Two-stage rocket", with a Stage button. Narrated video kept local.
- [x] A two-stage rocket lifts off, stages in flight, the spent stage falls away and crashes and the upper stage flies on. Seen on the craft page, Rockets group, "Two-stage flight". Narrated video kept local.
- [x] The craft file saves fuel levels and the staging list and loads back byte for byte; every new scene ends on one hash on 1, 2 and 8 threads and in WebAssembly. Narrated video kept local.

### 16. Explosions ([Plan 022](docs/plans/022_explosions.md))

- [ ] A blast applies an impulse that falls with distance by a stated law, matching it within 2% on a test grid, for yields from 1 kg to a 1 kt nuclear bomb, with a front that reaches far things later and pushes longer for a bigger yield. Seen on its own demo page, "Explosions". Narrated video kept local.
- [ ] A blast near a structure breaks beams by the force it delivers and throws loose parts: a tower near a blast loses its near side, a farther one only sways. Seen on the Explosions page, "Blast near a tower". Narrated video kept local.
- [ ] A full tank or a running engine explodes on a hard hit above a stated speed, or by command; a fuelled rocket sometimes explodes and sometimes only bursts, the same on every replay, and a tank in a blast can set off the next. Seen on the craft page, Crashes group, "Rocket crash" and "Plane crash". Narrated video kept local.
- [ ] A blast near the ground cuts a crater by a stated law, which saves and loads with the ground, and a craft beside it settles into it. Seen on the Explosions page. Narrated video kept local.
- [ ] Explosions are deterministic on 1, 2 and 8 threads and in WebAssembly; the visual effects (flash, fireball, smoke, debris) leave the hash unchanged and stay inside the effects budget. Seen on the Explosions page with effects on and off. Narrated video kept local.

### 17. Control parts: gimbal, RCS, parachutes, airbrakes, moving surfaces, grid fins ([Plan 023](docs/plans/023_control_parts.md))

- [x] An engine gimbal swings within its limit by command and holds a rocket vertical in a side wind. Seen on the craft page, Rockets group, "Gimbal hold". Narrated video kept local. (`core/tests/gimbal.rs`, `test/gimbal-hold.test.ts`; Gimbal off lets the wind tip it; the Rockets video (`artifacts/videos/controls/rockets`); ER 023, phases 23.1 and 23.9.)
- [x] RCS thrusters push and turn a craft by stated impulses, momentum changing only by those; a pod turns 90° and stops. Seen on the craft page, Control group, "RCS turn". Narrated video kept local. (`core/tests/rcs.rs`, `test/rcs-turn.test.ts`; the Rockets video (`artifacts/videos/controls/rockets`); ER 023, phases 23.2 and 23.9. The page run parts from the recording by a rounding error, because the controller uses the browser's `Math.atan2`: see ER 023, 2026-12-14.)
- [x] A parachute deploys by command, opens over a stated time and pulls on its lines; the hopper's pod lands under it below 8 m/s, and a chute opened too fast snaps its lines. Seen on the craft page, Control group, "Chute landing" and "Chute torn". Narrated video kept local. (`core/tests/chute.rs`, `test/chute.test.ts`; the chutes and surfaces video (`artifacts/videos/controls/surfaces`); ER 023, phases 23.3, 23.4 and 23.9.)
- [x] An airbrake part deploys and stows by command and slows the plane by a stated amount, with its plate drag following the deploy angle. Seen on the craft page, Flight group, "Airbrake". Narrated video kept local. (`test/airbrake.test.ts`; the chutes and surfaces video (`artifacts/videos/controls/surfaces`); ER 023, phases 23.5 and 23.9.)
- [x] Flaps, ailerons and body flaps visibly hinge, and their lift follows the hinge angle within a stated tolerance; a flap torn off stops lifting. Seen on the craft page, Flight group, "Moving surfaces". Narrated video kept local. (`test/control-surface.test.ts`; the chutes and surfaces video (`artifacts/videos/controls/surfaces`); ER 023, phases 23.6 and 23.9.)
- [x] A grid fin on a hinge steers a falling booster to a stated side within a stated distance. Seen on the craft page, Rockets group, "Grid fin steering". Narrated video kept local. (`test/grid-fin.test.ts`; within 5 m of a point 40 m aside; the booster flies with its legs off, so it hits rather than lands; the Rockets video (`artifacts/videos/controls/rockets`); ER 023, phases 23.7 and 23.9.)
- [x] Every control part is in the craft file with its actions, and every new scene ends on one hash on 1, 2 and 8 threads and in WebAssembly. Narrated video kept local. (Craft file version 5, `test/craft-controls.test.ts`; `core/tests/control_scenes.rs`, `test/control-recordings.test.ts`, `test/control-page.test.ts`; both videos; ER 023, phases 23.8 and 23.9.)

### 18. Game hooks: events and API ([Plan 024](docs/plans/024_game_hooks.md))

- [ ] One documented event stream gives break, split, crash (with impulse), splash, explosion, staging and chute events, each with step, place, size and vessels, in a fixed order. Seen on its own page, "Events". Narrated video kept local.
- [x] The same recording gives the same event list on 1, 2 and 8 threads and in WebAssembly, byte for byte. Seen on the Events page replaying a crash twice. Narrated video kept local.
- [ ] A documented example drives sound and effects from the events (a sound per break, a thud per crash scaled by impulse, a splash, a boom). Seen and heard on the Events page. Narrated video kept local.
- [x] The consumer notes and package version list the events and fields; the Events page runs from the packed package. Narrated video kept local.
- [x] Saving wrecks (moved from 19 on 2026-12-07): a world with broken, bent and split craft and a dented ground saves and loads, and the loaded run ends on the same hash. Seen on the craft page, Recording menu, "Save world" and "Load world". Narrated video kept local. *Done 2026-12-09:* a head-on crash saved at step 20 and a rutted mud run at step 1400 each load and end on the unbroken run's hash (steps 300 and 2280).

### 19. Engine leftovers ([Plan 025](docs/plans/025_engine_leftovers.md); rails are a pre-plan; world save moved to 18 on 2026-12-07)

Carried from 12 and 13, scored there and not again here: B3 and the drawn error, the 30 Hz wing fold with the wrong-side guard (16.4) and the cost rows.

- [ ] B3 is met by the median of 5 through the test queue (6.0 ms native, 8.3 ms browser), or a new line is stated with its cause; self-collision adds under 1% on intact craft and under 10% with one damaged part per craft. Seen on the craft page, Scale group. Narrated video kept local.
- [x] What is drawn stays within 0.1 mm of the core within 2 km of the render origin at 1 km, and the wrong-side guard is proven (L2 under half a radius at 30 Hz; re-stated in Plan 025's 25.2: the core steps at one fixed 60 Hz, so the 30 Hz case is a doubled-speed stand-in bounded at 0.65 of a radius, and the guard is proven on the push itself). Seen on the craft page, Far and Self-collision groups. Narrated video kept local. [Seen 2026-12-12: ER 025, 25.2 and 25.6; drawn error at most 7.5e-5 m, L2 0.0771 m against 0.0845 m, the guard dormant in every scene; `artifacts/videos/engine-leftovers/`.]
- [x] Plan 013, 13.7: the damping benchmark, the debug energy monitor and the regression guards green. Seen on the stability check page, with the pinned wing and the tower before and after. Narrated video kept local. [Seen 2026-12-12: the craft page's Stability group (no separate page); 10 s after the knock the wing tip moves ±41.5 mm with damping off and ±0.005 mm on, the tower top ±28.4 cm and ±0.04 mm; the tower is a pinned lattice, since a tank stack rocks as a whole and damping leaves rigid motion alone; ER 025, 25.3 and 25.6; `artifacts/videos/stability/`.]
- [ ] Time warp on rails: a craft packs into one rigid body, the host moves it on its own path or warps at 10x to 1000x (a consuming game runs the rails; Plan 025, 25.4 narrowed the core to pack and unpack), and it unpacks with no energy gain, no joint break and its shape within 1e-6 m. Seen on the craft page, "Warp" buttons. Narrated video kept local. [Seen 2026-12-12: "Warp on rails" scene; unpacked 1.381 → 1.378 and 1.450 → 1.450 MJ/kg, no beam broken; shape within 5.9e-11 m in `core/tests/pack.rs`; ER 025, 25.4 and 25.6; `artifacts/videos/warp/`.]

### 20. Round planets ([Plan 020](docs/plans/020_round_planets.md); [design brief](docs/research/round-planets-design-brief.md))

The first requirement of the library: a craft resting on a round planet goes to sleep. Gravity comes from the core, never from a host force, because a host force wakes sleepers.

- [x] Gravity points at a planet centre with a per-planet strength, and nothing in the core assumes "down is −y" (water, hulls, energy, estimator, solver, air density); every flat scene keeps its recorded hash. Seen on its own page, "Tiny planet". Narrated video kept local. [Seen 2026-12-06: page `web/planet.html`, hash equal to Node in `test/planet-page.test.ts`; ER 020 phases 20.1 to 20.8.]
- [x] Hoppers, a rover and the catch tower rest at six places round a small planet (both poles and four points on the equator), all go to sleep within the flat-ground time and stay asleep 60 s; a knock wakes only the knocked craft. Seen on the Tiny planet page. Narrated video kept local. [Seen 2026-12-06: six craft park, a knock wakes only the rover; parked scene hash equal to Node; ER 020 phases 20.3 and 20.8.]
- [x] A rover drives once round a planet a few hundred metres across and leaves ruts, and a hopper lands on the far side on its legs. Seen on the Tiny planet page. Narrated video kept local. [Seen 2026-12-06: lap and hop scenes in the page test, hashes equal to Node and to the tapes (8eb1ab208795f159, aef12251f2c6ffa9); ER 020 phases 20.6 and 20.8.]
- [x] Water and air follow the planet: a raft floats on a round sea, and air density falls with altitude above the surface. Seen on the Tiny planet page. Narrated video kept local. [Seen 2026-12-06: raft scene in the page test, hash equal to Node (55fa6914b4c51f11); ER 020 phases 20.5 and 20.8.]
- [x] Every new scene ends on one hash on 1, 2 and 8 threads and in WebAssembly, for planet radii from 100 m to 1,000 km within the far-scene tolerances of milestone 12. Narrated video kept local. [Seen 2026-12-06: R9 in ER 020 phase 20.7; the page hashes equal Node for every scene it plays.]

### 21. Parts from CAD ([Plan 018](docs/plans/018_part_authoring_and_cad.md))

- [x] Every part generator returns its contract (parameters, datums, mass and centre of mass, contacts), read by a unit test per generator, with every hash unchanged.
- [ ] Four wheel kinds (aircraft gear, bicycle, racing slick, rover) differ in tyre section, grip and compliance, roll side by side on rock and sand, and pass a conformance test against the CAD wheel. Seen on the craft page, "Wheel kinds". Narrated video kept local.
- [ ] The catch tower is driven from one parameter set shared with its CAD program, and the conformance test passes at the limits and the defaults. Seen on the craft page, "Catch tower". Narrated video kept local.
- [x] A part handed over as data (a grid fin with its skeleton) loads, is refused when it breaks the budget or ring rules, and flies. Seen on its own demo page, "Parts", view "Custom part". Narrated video kept local.
- [x] The consumer notes give the contract, the conformance recipe and the checklist for adding a part family, and share the aero maths (lifting line, Mach curves, per-planet air) rather than a model.

### 22. Debug view ([Plan 026](docs/plans/026_debug_view.md))

- [x] One call per frame fills a reused buffer of what the physics sees, chosen per category (colliders, contacts, joints and limits, sleep tier, islands, forces, gravity and up, ground patch, effects), and every mask leaves the hash unchanged on 1, 2 and 8 threads and in WebAssembly.
- [x] A documented Three.js adapter draws it with no allocation per frame, exported from the package; off costs nothing measurable, and every category on adds under 1 ms natively and 2 ms in the browser for B3's 16 craft (median of 5 through the test queue).
- [x] Seen on its own page, "Debug view", with a checkbox per category over the landing, collision, rover, raft and planet scenes, ending on Node's hash. Narrated video kept local.

### 24. Characters: humanoid walkers and cats ([design brief](docs/research/characters-design-brief.md); [Plan 028](docs/plans/028_characters.md))

- [ ] A capped balance assist in the core (upright twist, hip-height hover and a forward push toward the local up, acting only while a foot touches and pushing back on what it stands on) keeps a character standing, shrugs off a push below its cap, falls when held at the cap and gets back up by its get-up ramp, on flat ground and the tiny planet; a world with no character hashes as before. Seen on its own demo page, "Characters", with an assist slider from ragdoll to stiff. Narrated video kept local.
- [x] A human, a humanoid robot (both on two hinged legs) and a cat on four walk, turn and stop by a gait in the core given a heading and a speed; idle ones park. Seen on the Characters page. Narrated video kept local.
- [ ] A shove, a crash and a blast knock characters over and throw them, each showing one thing: the human is hurt (a fall from a stated height leaves its legs limp, a side hit dislocates an arm that stays on), the robot loses limbs in a blast, and the cat is never hurt and always lands on its feet; with events; a seated character is thrown out of a crashing rover with its momentum. One hash on 1, 2 and 8 threads and in WebAssembly. Seen on the Characters page. Narrated video kept local.
- [x] Googly eyes roll and spin with the head's movement, drawn only and stepped at 60 Hz, the hash unchanged with them on and off. Seen on the Characters page. Narrated video kept local.

### 25. Physics warp ([Plan 029](docs/plans/029_physics_warp.md))

- [ ] A test measures one step's cost natively and in WebAssembly for a rover on terrain, the plane in flight, a rocket in air, the same rocket in vacuum, parked craft and a large craft, and gives each one's warp ceiling in a 12 ms frame budget. A run at N steps per frame hashes the same as at 1×.
- [ ] The craft page warps from 4× up to "Max", with the steps per frame set by measured cost rather than fixed at 8. A host warp policy, with a default a consuming game can replace, caps warp while touching ground or water or in thick air, and the status line says why warp is limited. Seen on the craft page for a rover, the plane and a rocket in vacuum.
- [ ] A long burn in vacuum, packed on rails at 100× or more, ends within 0.5% of the same burn in full physics in speed and fuel used, and unpacks with no energy gain, no beam broken and its shape within 1e-6 m. Seen on the craft page, Warp scene, "Long burn". Narrated video kept local.

### 27. Rigid solids: shapes, static and kinematic bodies, meshes, queries ([Plan 031](docs/plans/031_rigid_solids.md))

- [ ] Sphere, box, capsule and convex-hull solids, dynamic and static, fall, slide, stack and sleep: a 10-box stack stands 60 s with drift under 1 mm, a ball rebounds to its restitution height within 5%, and a level built from a static triangle mesh with a tunnel and an overhang carries a rover through it. One hash on 1, 2 and 8 threads and in WebAssembly; a world with no solid hashes as before. Seen on the Solids page.
- [ ] Solids and soft craft collide both ways and join: a plane with a rigid hull fuselage and live wings flies, crashes into a static rock, tears off a wing and bounces off it; a rigid, soft, rigid chain hangs and swings; a crate dropped on a craft loads its beams. Seen on the Solids page.
- [ ] A kinematic deck moving and turning carries a parked rover and a landed hopper with slip under 1 cm in 30 s; ray and overlap queries, layers and sensors work against solids, meshes, craft, terrain and water and leave the hash unchanged. Seen on the Solids page.
- [ ] 200 awake box and hull solids cost under 4 ms a step natively and 6 ms in WebAssembly, at least 5 times less than the same pile built from lattice boxes, with the separate engine's number on the same pile written beside it. Seen on the Solids page. Narrated video kept local.

### 28. Brittle ground and fracture ([Plan 032](docs/plans/032_brittle_ground_and_fracture.md))

- [ ] A hit on brittle rock below its strength changes nothing; above it, it cuts a crater whose volume sits inside the band stated from its source law, raises a rim and cracks the rock round it, and a second hit in the same place digs deeper. Contacts in any order give bit-identical ground, bedrock never changes, and every committed recording replays to its hash.
- [ ] A 500 kg boulder dropped from 20 m splits on rock above its threshold and not below it, with momentum kept across the split; the same drop on regolith only presses in. Same hash on 1, 2 and 8 threads and in WebAssembly.
- [ ] Craters throw real rock chunks (Plan 031 solids) under a per-world cap, chunk plus fines mass equals removed mass in the removed-material table, and settled chunks fold back into the ground; the hopper crash on rock stays within its stated cost natively and in WebAssembly.
- [ ] The boulder drop, the hopper crash-landing on rock and a rover driven into an outcrop at 15 m/s, each inside its crater, chunk and broken-beam bands, seen on the Rock and craters page. Narrated video kept local.

## Known flaky or failing tests

Listed so a red run is not a surprise. None is a new regression.

- Four K7 far rows (todo): at 1,000 km, outside the promised range, four part types drift beyond ten times the control spread after a teleport (Plan 015).
- The effects-all timing test (145): fails under load, passes alone.
- Browser page tests: an EBUSY lock on the browser's temporary profile, or a page that prints nothing within 120 s, under load; passes alone; they need `BROWSER_PATH` set to Chrome on this machine.

## How this page is kept

- When a check is proven, tick it and update the two percentages in the table, in the same commit as the work.
- Every milestone has its own plan and engineering record, possibly drafted ahead. When it starts, its first phase re-reads the code and fixes the plan; a vague part is marked pre-plan and gets a design phase first.
- A new idea goes to one of three places: a check in an existing milestone (it is part of version 1), the "Later" list (it is not), or it replaces something (say what it replaces). Weights are re-balanced only when a milestone is added or removed, with a one-line reason in the engineering record.
- Progress reports use the overall number from this page.

## Later (not in version 1)

- Multiplayer (the north star; no decision here should block it).
- Heat: strength falls with temperature, for re-entry and engine fires.
- Ball fluids that drive gameplay in small contained places.
- Detail levels for distant craft (the sleeping fleet already costs little, measured in 15.12).
- A sequencer controller part, and a walker that balances with no assist at all (tier T2 of the [characters brief](docs/research/characters-design-brief.md)); the assisted walker brain moved into milestone 24. A ball joint (cone and twist limits) for character hips and shoulders.
- Planet rotation in the local frame (version 1 has round planets that do not spin; a consuming game handles orbits on rails).
- Orbits about more than one body, and patched conics (a consuming game propagates packed craft on its own rails; the core packs and unpacks them, Plan 025).
- Collision inside one part (a tank crumpling into itself) and always-on self-collision.
- Solving inside one island on several threads.
- Wing interference and downwash, Mach regimes, ground effect, per-triangle pressure for heating and hypersonic flow.

## Open questions

Kept in the [spec](docs/research/node-beam-engine-design-spec.md#open-questions). Cleared 2026-12-05 (Jolt, hosting, performance budget, the bridge builder as a test bed: all answered). Still open:

- Can the reference plane lift off inside 400 m as it is? (Plan 017, 17.1.)
- Multiplayer model: after version 1, but it sets how strict determinism must stay.
- Wrecks in saves and planet rotation: decided as milestone 18 (wrecks in version 1, moved from 19 on 2026-12-07) and Later (rotation).
- Round-planet frame and planet sizes: decided in the [design brief](docs/research/round-planets-design-brief.md) (local origin, planet centre as a world point; radius 100 m to 1,000 km). Plan 020's own open questions remain.
