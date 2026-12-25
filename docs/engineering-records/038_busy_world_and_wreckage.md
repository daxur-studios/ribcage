---
type: EngineeringRecord
title: Busy world and wreckage
description: Measurements and decisions for the shared busy scene, resting pieces that park, and the wreckage policies a game chooses.
timestamp: 2026-12-20T00:00:00.000Z
plans: [/docs/plans/038_busy_world_and_wreckage.md]
tags: [performance, sleep, parking, wreckage, debris, budget]
---

# ER 038 — Busy world and wreckage

**TL;DR.** Started 2026-12-20 from a review of shortcomings. Parking already freezes resting pieces whole; the open question is how it holds with hundreds of pieces and what happens after they are disturbed.

## 2026-12-20

- **[decision]** The owner asked to tackle the busy-scene budget and wreckage together. Wreckage handling is the game's choice (keep and save forever, fade over time, trim when busy), so the engine supplies one retire command and the host supplies policies. Numbered 038 because 037 is taken on two other branches.
- **[finding]** The 15.12 figure (64 sleeping hoppers 3.2 ms native, 7 ms browser) was measured with plain sleep, before parking (ABI 37) existed. It is not the cost of a parked field.
- **[finding]** No command removes a whole vessel; only single nodes and beams can be deleted.
- **[finding]** Smoke run of `scripts/busy-field-cost.mjs` at 25 blocks (WebAssembly, one thread, not queued, not a budget figure): parked, 25 blocks and the rover cost 0.43 ms a step in total; plain sleep 1.44 ms. The rover launched at 8 m/s into the field stopped after about 6 m; while it ploughed, 7.3 ms a step; braked and resettled, 5.8 ms with only 20 of 26 islands parked again. Disturbed pieces are the cost, not resting ones.
- **[verification]** 38.0 sweep, `scripts/busy-field-cost.mjs`, queued exclusive, WebAssembly on one thread, park mode. Everything at rest, cost a step: 100 blocks 1.45 ms, 400 blocks 5.28 ms, 900 blocks 12.18 ms (mean; worst 15.35). That is about 13.5 µs per parked piece, linear in the count: **parked pieces are cheap but not free**, and 900 of them use a whole 60 Hz frame. Plain sleep (`true`) at 400 blocks costs 10.77 ms, twice parking.
- **[finding]** Re-parking works: after a rover is launched through the field and braked, 95 of 101, 396 of 401 and 899 of 901 islands are parked again within 6 s. Ploughing costs 4.0, 9.0 and 16.9 ms (worst 29.9 at 900). The rover stops within 2 to 5 m, so a launch disturbs only a few pieces; most of the extra cost while ploughing is the rover's contact with its neighbours.
- **[decision]** 38.2's first target is the per-parked-piece cost: the passes that still visit a parked island each step (contact search over vessel boxes, the stress estimate, island build and task set-up). The goal is a 900-piece resting field under 2 ms a step in WebAssembly. The probe's `awake` column reads the sleep view and means nothing in park mode; 38.1 should replace it with an awake-island count.
- **[finding]** 38.2 native profile (`core/examples/busy_field_profile.rs`, replaying the 900-block field saved by the probe with `BUSY_DUMP=1`): with every island parked, island building took about 70% of the step. Each parked island was copied whole into a solve buffer (positions, beams, contacts) and only then marked skipped.
- **[change]** 38.2 first pass: `build_islands_on` packs an island whose movable nodes are all parked, with no rigid body, as its node list alone. `park_islands` skips it before any task reads it, so nothing downstream sees the difference. Islands with a rigid body keep the full pack, because the fracture scene's rest check reads their body state first. No result moves: the 900-block field's native hash is the same before and after (b2ecd0a68f7e4519), and no ABI bump.
- **[verification]** Field probe, queued exclusive, WebAssembly on one thread, park mode, all at rest: 100 blocks 0.58 ms (was 1.45), 400 blocks 2.05 ms (was 5.28), 900 blocks 4.91 ms (was 12.18; p95 5.89, worst 7.69). That is about 5.4 µs per parked piece, down from 13.5. Ploughing at 900 blocks: 6.69 ms (was 16.92, worst 10.93), resettled 5.87 ms. Re-parking is unchanged (899 of 901). The 2 ms target is not met yet.
- **[verification]** Checks, queued: `pnpm typecheck`; `cargo test --release` for parked, sleep, threads, collide_scenes, mech_scenes, pack, world_save, crowd, planet_threads, decoupler, teleport and control_scenes (75 passed, replay hashes included); TS sleep, flight-sleep, recording, control-recordings and threads (20 passed, WebAssembly hashes on every thread count).
- **[finding]** What remains at 900 parked pieces is split about evenly over four passes, natively: forces and the estimate's start (about 1.3 ms), the contact search (1.4), the island build's list passes over every node and beam (1.7), and the end-of-step passes (1.2). Each still walks every node or beam. Reaching 2 ms needs those passes to skip parked vessels as a group, not one more local fix.
- **[change]** 38.2 second pass, all exact (the 900-block field's native hash stays b2ecd0a68f7e4519, no ABI bump):
  - A group of nodes that stayed parked whole is left out of the island build. `park_remember` keeps the groups; `park_mark_groups` checks each step that nothing links a group to a movable node outside it. These groups are derived, never hashed or saved.
  - The search's vessel boxes take each surface node once, and the search makes no features when no vessel box overlaps another.
  - Sleep caches the ground plane under each node. The cache is checked against a bit-for-bit copy of the terrain, so a test that writes the terrain directly still sees the new ground.
  - The estimate's seam gather is skipped with no seams, and its in-segment test is worked out once per node.
  - The island build works out once per node whether that node is movable.
  - The group check skips any beam whose ends are both inside groups or both outside.
- **[verification]** Native profile, 900 parked: about 1.35–1.57 ms per step under heavy load from other programs (the first pass's split summed to about 5.6). WebAssembly probe, queued exclusive, with the machine about 77% busy with other programs: 100 blocks 0.90 ms, 400 blocks 1.53, 900 blocks 3.09. Even the 100-block field ran 2.5× its quiet figure (0.36 on an earlier quiet run, after this pass's first changes; 900 was 2.52 then). The 2 ms browser target still needs a quiet-machine probe.
- **[verification]** Checks, queued: `pnpm typecheck`. `cargo test --release` for parked, sleep, threads, collide_scenes, mech_scenes, pack, world_save, crowd, planet_threads, decoupler, teleport, control_scenes, terrain, deform, ground, planet_ground, estimate and segment (119 passed, replay hashes included). TS sleep, flight-sleep, recording, control-recordings and threads (20 passed).
- **[verification]** Quiet-machine WebAssembly probe after the second pass: 100 blocks 0.36 ms, 400 blocks 1.02, 900 blocks 2.43 (p95 3.04). Still above the 2 ms target. A native single-thread split at 900 parked showed the craft search at about 0.48 ms (all of it vessel boxes, with no vessel pair), the sleep passes at about 0.45 and the estimate at about 0.18.
- **[change]** 38.2 third pass. None of these changes results:
  - The craft search works out node speeds while taking surface points, and makes the full per-node speed list only when some vessel makes features.
  - Sleep's ground test skips a node still at rest where its last test was: same position, radius and plane memo, zero velocity, flat gravity and an unchanged `near`. The memo holds what it needs, so it stays derived: never hashed or saved.
  - The estimate passes over any beam whose ends are not both in segments with a parent or a child before it looks for a seam (the scene has 905 segments and 4 seams), and skips its load passes when there are no seams.
- **[verification]** Native profile, 900 parked: hash b2ecd0a68f7e4519 unchanged on three runs. The machine was about 58% busy with other programs, so the timings are noisy; the seam gather fell from about 0.115 to 0.045 ms. A WebAssembly probe in the same conditions was disturbed (400 blocks 1.82 ms against 1.02 quiet), so it doesn't count. Checks, queued: `pnpm typecheck`, the same 18 Rust binaries (119 passed, replay hashes included) and the same 5 TS files (20 passed).
- **[verification]** Quiet-machine WebAssembly probe of the third pass: 100 blocks 0.30 ms mean (0.34 p95), 400 blocks 0.82 (1.00), 900 blocks 1.73 (2.34). The 2 ms target for 900 resting pieces is met, so 38.2 and its check are ticked. Whether a block resting on an awake craft should park stays open; the probe's field has no such piece.
- **[change]** 38.3: `CMD_RETIRE_VESSEL` takes the vessel holding a node out of the world (`core/src/retire.rs`), and the coming step sends `EVENT_VESSEL_RETIRED` with its id and node count. ABI 65, package 0.30.0, no dependency change. The save layout and every older hash are unchanged; the 50 committed recordings that name the current ABI had that header word patched from 64 to 65.
- **[decision]** The command names any node of the piece, as packing does, because a host knows its nodes and vessel ids change as things break. Craft held by a live joint are one vessel and go together, so the plan's "refused for a joint to another vessel" has no case left.
- **[decision]** Deleting a node wakes every parked piece in the world, which would make each removal cost a whole awake field. Retiring wakes only parked nodes and beams whose box comes within 0.1 m of the piece's. The box comes from saved state, not from the last step's contact list, which a loaded save does not have.
- **[finding]** Freed node and beam slots are used again at once, and four things held a slot number with no generation beside it: thruster throttles (a lost engine's kept a new parked piece awake), coarse collision shapes, chute beams, and the "already in a tank" check, which refused a new tank on an old tank's slots. All four are cleared or checked now.
- **[verification]** `core/tests/retire.rs` (6 tests): only the block that leaned on the removed one wakes, falls and parks again, and its neighbours do not move a bit; a 6 m plank whose ends are far off wakes; refusals leave the hash alone; a new piece takes the slots and nothing else; a save between the command and its step runs on to the same hashes and events on 1 and 8 threads; and every vessel of 11 recorded scenes is removed mid-run, with a loaded twin on the same hashes. `test/retire.test.ts` checks the host side in WebAssembly.
- **[verification]** Queued: `pnpm typecheck`; 34 Rust binaries for the changed modules (260 passed) and 18 that replay recordings or saves (115 passed); 66 TypeScript files that replay, save, package or check the ABI (327 passed, 1 skipped).
- **[fix]** 21 of those browser tests first failed with "exited (0)": Edge's launcher hands off to a child and exits 0 (Plan 025 found this for `threads-browser`). The shared browser helper and seven test files now fail only on another exit code.
- **[verification]** Queued exclusive: the three timing test files (debris, debug page, warp page) pass, 31 tests.
- **[finding]** Removing a piece is not cheap yet. In the parked 900-block field (WebAssembly, one thread, queued exclusive, 60 removals) one command takes 2.59 ms mean, worst 6.52, against 2.43 ms for a resting step in the same run (1.73 on the quiet run, so the machine was loaded). The step after it takes 2.81 ms. The command walks the whole world several times, and works out the connected pieces twice. Ten in one step would cost about 26 ms, so 38.4 has to make this cheaper or spread removals over steps.
- **[change]** 38.4, core: consecutive `CMD_RETIRE_VESSEL` records share one pass over the world (`World::retire_vessels`). A piece that goes changes no other piece's connections, so the pieces are worked out once for the run. A test holds the answers, events and later hashes equal to one record at a time. No ABI change.
- **[verification]** Removal cost, old and new core in one queued exclusive run (WebAssembly, one thread, 900 parked blocks): ten in a batch 19.44 → 1.78 ms mean (worst 22.62 → 2.15); a single one 2.38 → 2.22 ms (worst 5.94 → 5.91); a resting step 2.07 and 2.12 ms. Almost all of a single removal is the fixed pass, so it hardly gained.
- **[fix]** Each split filled a table of segments times every vessel id ever used. Ids are never reused, so each break would have cost more the longer a world ran. It now keeps only the vessels a segment is in, with the same sums and tie rule.
- **[change]** 38.4, host: `Wreckage` (`src/wreckage.ts`) with `fadeAfter`, `capPieces` and `trimWhenBusy`; keeping everything is the default. Looks every 15 steps, takes at most 8 pieces a look. Package 0.30.1, no dependency change.
- **[decision]** Wreckage is a piece joined by a beam that broke in that step or the one before to what it came off, or whatever comes off wreckage. "Something broke in that step" was tried first and counted freshly built blocks. A fired decoupler sends no break event, so a dropped stage is not wreckage. A broken joint does not name its pieces, so any split in its step or the next counts; `guard(node)` protects craft that matter.
- **[decision]** `trimWhenBusy` may take a piece in view, but only after all those out of sight.
- **[verification]** Queued: `pnpm typecheck`; `test/wreckage.test.ts` (6 tests); 34 Rust binaries (261 passed) and 18 that replay recordings or saves (115 passed); 67 TypeScript files (332 passed, 1 skipped) and the three timing files alone (31 passed). One more failed at first: the version rule wants a patch number when the ABI stays, so 0.31.0 became 0.30.1.

## 2026-12-22

- **[change]** 38.1, the busy scene (`src/busy-scene.ts`, 1,800 steps, 7,843 nodes, 23,980 beams) and `scripts/busy-scene-cost.mjs`. One hash (`8578f305f6272201`) in Node, in the browser on the page's thread and with 0, 1, 3 and 5 pool workers, and natively on 1, 2, 4 and 8 threads.
- **[finding]** At first no block ever rested: a piece on soft ground never parked, and any steering or wheel command woke every parked piece in the world. Both changed (ABI 66).
- **[decision]** The slow rest: an island whose nodes have all crept under 20 mm/s for five seconds parks. Wreckage leaning on other pieces sinks through the pile at 2 to 7 mm/s, even without friction, and would stay awake. Not for a character, a hull node under water, or a driven joint. The creep itself is an open finding.
- **[change]** A resting pile is cheaper: vessel pairs that both lie still keep the last search's contact pairs, parked groups of rigid bodies are left out of the island build, and the self-contact link list covers only the vessels asked about. The last two took the "after" window from 18.3 to 9.4 ms natively on a shared machine. The scene's hash did not move.
- **[fix]** An older fault: moving a planet's fine patch to another cube face could drop over 90% of a dent narrower than the two grids' offset. Each new vertex now takes the deepest dent under all the new cells around it, so a dent keeps its depth and may widen by about two cells. Found because the rover of the round-the-planet test now parks before it drives and so takes a slightly different line.
- **[decision]** Re-recorded: the crowd's hash and the tapes `planet-hop-vacuum`, `planet-hop-air` and `planet-raft`. With the slow rest switched off the crowd and both hops give their old hashes, and the raft does with the creep count off. The raft moves the same to the last bit; the count is part of the hashed state.
- **[change]** A blast that would slide a parked node under a millimetre leaves it asleep, judged by each node's own mass, never for a craft in water. No gain in this scene: its blocks catch enough to be shoved out to the field's corners.
- **[finding]** Tried and dropped: keeping weakly blasted pieces rigid. Blast window 42.6 ms mean natively, 37.4 at the loosest limit (1 m/s a step).
- **[finding]** Browser, ms a step, mean / worst, queued exclusive:

  | Window | Page's thread | Worker alone | + 1 pool | + 3 pool | + 5 pool |
  |---|---|---|---|---|---|
  | Calm | 3.5 / 3.8 | 4.6 / 6.1 | 4.3 / 6.3 | 4.1 / 6.1 | 4.2 / 9.9 |
  | Crash | 13.7 / 54.7 | 16.8 / 84.5 | 12.8 / 85.4 | 9.2 / 75.2 | 12.5 / 78.9 |
  | Blast | 30.0 / 76.8 | 43.5 / 99.6 | 32.0 / 74.2 | 25.5 / 65.4 | 23.3 / 54.9 |
  | Settling | 9.2 / 12.9 | 13.5 / 24.2 | 11.1 / 16.9 | 8.5 / 14.5 | 7.5 / 13.0 |
  | After | 6.7 / 12.3 | 10.4 / 19.2 | 8.9 / 17.9 | 6.4 / 14.9 | 6.1 / 13.8 |

  The page's thread was timed in an earlier run, so compare that column with care. The field alone, all resting: 1.2 mean, 2.1 worst.
- **[finding]** The three largest costs, by leaving one out (page's thread): the blast takes its window from 14.1 to 30.0 ms, the crash its own from 3.1 to 13.7, the plane adds 1.5 ms to a calm step.
- **[decision]** The budget is 10 ms mean in each window and 16.7 worst, in a worker with 3 pool workers. The blast misses both. The crash misses the worst: at first contact one step lists 11,896 contact pairs among five islands.
- **[verification]** On the branch merged with master, queued: `pnpm typecheck`; Rust, 412 tests in the changed modules' binaries and 116 that replay recordings or saves; TypeScript, 484 tests in 8 groups (6 skipped) and the 31 timing tests alone. All pass. No full suite was run. The budget check run again with 3 pool workers: the blast 18.8 ms mean, 48.6 worst, the crash 9.2 and 57.7, the other windows inside. Runs differ by a quarter or so with the machine; the misses do not go away.

## 2026-12-22: the Rubble page (38.5)

- **[change]** `web/rubble.html`: 900 rocks and blocks and 24 crates, a rover to drive, a crash, a blast, sleep colours, the step's cost and a wreckage picker, with the physics in a worker. `WreckageFeed` lets `Wreckage` run on a `SimClient` frame of several steps.
- **[finding]** Clean-up failed on exactly what it is for. Damaged crates that fall asleep touching become one rigid body (Plan 008, 8.8), and `retireVessel` refused a vessel on a shared body, so the cap left 16 pieces instead of 5.
- **[change]** `retireVessel` now divides that body into one for each piece first, with the same code a break uses (`divide_body`). It still refuses a rigid segment lying partly in another vessel.
- **[decision]** Package 0.33.1, ABI still 68 (master's): no saved format changes, no committed recording holds a removal, and the version that refused was never pushed.
- **[finding]** After a drive through the field three tangled rocks were still awake 40 seconds later, so the check "park again within a stated time" stays open. Blasts of 50 and 150 kg broke nothing; they only throw pieces.
- **[verification]** Queued: wasm, web and package builds, `pnpm typecheck`; Rust, 285 tests in the changed modules' binaries and 116 that replay recordings or saves, all pass. TypeScript: 394 of 401 passed at first. Four failures were a wrong scene in the new `wreckage-worker` test (splits are tracked only with segments or collisions on) and pass since its fix; the warp page's cap check failed on a busy machine and passes alone. Two C4 site checks still fail: they object to an earlier commit's edit of two browser tests, not to this phase. No full suite was run.
- **[finding]** Merged with engine wind (Plan 034, 34.8). A retired engine's throttle goes to zero and its nodes are dead, so its wind stops. Known gap: a wind names its own craft as a range of node slots, so a new piece built in slots that a broken-off part of that craft left behind does not feel that craft's engines.

## 2026-12-23: where the blast's time goes

- **[finding]** Measured natively, exclusive, 4 threads, with timers in a scratch copy (the baseline runs give the recorded hash `8578f305f6272201`). From step 4 of the blast all 900 pieces are awake as live structure and a step costs 34 to 37 ms on average, half of it in the solve and the rest in the search, the island build and the merge.
- **[finding]** They barely move. Over the 320 steps after the blast the median piece shifts 11 mm, three quarters under 40 mm, the furthest 0.41 m; the median last tops 20 mm/s 10 steps after the blast. Each stays live for 60 steps or so (`QUIET_STEPS`), and about 400 then stay awake as rigid bodies for 60 more.
- **[finding]** Going rigid saves little by itself: an awake rigid piece costs nearly what a live one does, over a third of it in the parking friction passes. This is why keeping weakly blasted pieces rigid (dropped 2026-12-22) gained so little.
- **[finding]** Trial, `QUIET_STEPS` and `PARK_STEPS` at 15 instead of 60, for every craft: blast window 13.0 ms mean against 18.6 and 20.9 in the two baseline runs, and a step under a frame 30 steps after the blast instead of more than 100. The worst step does not move (44 against 43 and 46). Dropping the extra friction passes as well gained nothing more.
- **[finding]** Spreading the wake over more steps would not help the peak much: a piece is awake for 25 steps at best, so a wave slow enough to matter would take a second to cross the field.

## 2026-12-23: loose pieces rest by their own rules (38.6)

- **[change]** `CMD_SET_SLEEPING` in modes 2 and 3 takes two numbers for loose pieces: the still steps they need (10 to 60) and the slide a blast must beat to wake one (to 0.1 m). A loose piece is a vessel of at most 64 nodes with no thruster, wheel, character, hull or working joint, found again at every step's start. ABI 69, package 0.34.0. Saves carry both; they are hashed only while set.
- **[decision]** Off unless a game asks, so no recorded hash moved; only the recordings' ABI word was patched. The busy scene and the Rubble page ask for 15 steps and 40 mm.
- **[finding]** The nudge rule guesses long, by about four times: it takes the ground's grip as 0.3 and counts the whole impulse. Native, worst step in the blast window: 40 ms with no settings, 39 to 45 at 0 and 10 mm, 29 at 20 mm, 23 at 40 mm. Pieces left asleep at 40 mm: 357 of 901; with the usual rules they slid 5.3 mm in the middle case, 8.9 at the 90th percentile, 12.2 at most. At 70 mm the most is 30 mm, at 100 mm 44.
- **[finding]** Browser, worker with 3 pool workers, exclusive, each run twice in turn, mean / worst ms in the blast window: 20.8 / 50.3 and 19.9 / 42.7 with the usual rules, 11.9 / 35.0 and 11.7 / 39.5 with the scene's. Steps over a 60 Hz frame in the whole scene: 130 and 129, then 40 and 44. The new hash (`885b7a563514b0cb`) is the same in the browser and natively.
- **[finding]** Still over budget. The worst step comes while the pieces the blast really shoves are all awake; the crash's first contact is untouched by this.
- **[verification]** Queued: wasm, web and package builds, `pnpm typecheck`; Rust, 296 tests in the changed modules' binaries and 116 that replay recordings or saves, all pass; TypeScript, 546 pass and 1 skipped. The 2 failures are the C4 site checks already failing on master. No full suite was run.

## 2026-12-23: automatic slow motion (38.7) and what a simpler rock would save

- **[change]** `src/pace.ts` decides when a page asks for steps and how far through them it draws. It keeps up to three finished steps ahead of the picture (at most 50 ms of delay), slows the picture to 90% of the pace the machine manages, and slows further as the lead runs out. It asks for one step at a time: asking for two doubles the wait and froze the picture.
- **[finding]** Step times measured on the Rubble page alone (exclusive, worker with 3 pool workers, no drawing between steps), replayed through the pace at 60 Hz. Blast: 35 frames stood still without it, none with it, slowest 39% speed, 1.6 s under 90%. Crash: 39 frames against none, slowest 53%, 2.6 s under 90%.
- **[finding]** The first version timed the wait for the worker, not the steps, so a page that drew a few frames a second slowed an idle world to 12%. It now takes the core's own step times and keeps more steps ahead when frames are long; a test covers 15, 20 and 30 frames a second.
- **[limit]** A floor such as "never under 40%" cannot be kept by pacing: the machine sets how slow it gets. A game that wants a floor has to give the step less to do.
- **[finding]** Simpler loose pieces, the same field and blast in Node on one thread, first 30 steps mean / worst ms: rocks as they are (8 nodes, 24 beams) 28.8 / 44.7 and 23.6 / 32.1 in two runs; the same without beam collision 23.9 / 32.4, inside that spread; four-node rocks (6 beams) 8.0 / 11.2; single-node balls 4.2 / 8.1. The awake peaks differ (231, 231, 103, 469, sampled every tenth step), so part of the four-node gain is fewer pieces waking. A single node has no spin. Swapping a piece for a simpler one while it runs does not exist in the core.
- **[decision]** Rigid solids (Plan 031) landed first with ABI 69 and package 0.34.0, so the loose pieces' rest rules are ABI 70 and package 0.35.0. Entries above that say 69 mean this change. The recordings' ABI word is patched again; no hash moved.
- **[change]** The merge joins two edits of the still count: `next_still` takes the steps a thing needs, the loose piece's own or `PARK_STEPS`. A solid of shapes alone always uses `PARK_STEPS`; the loose settings do not reach it yet.
- **[change]** The Rubble page test asked for the page's root before the page had one, and failed once. It now waits.
- **[verification]** Merged with master (regional air, parked warp, the arcology, rigid solids), queued: builds and `pnpm typecheck`; the changed modules' Rust binaries with the solids' own, the ones that replay recordings or saves, and the library's; the TypeScript groups of 38.6 with the air, crash, pace and solid tests. All pass but the two C4 site checks already failing on master. The explosion effect's frame budget was run alone. No full suite was run.

## 2026-12-23: rocks as rigid solids

- **[finding]** The Rubble field's 900 loose pieces as they are (8 nodes, 24 beams), as four-node ones, and as solids (Plan 031): the convex hull of the same corners, a box, a ball. Node, one thread, exclusive, each kind twice, ms a step. A solid takes a speed only when it is made, so the 231 pieces the blast throws (median 0.63 m/s) were made at the blast with the speed measured on today's pieces. The 24 crates stay lattice in every run.

  | Pieces | Blast, first 30 steps | Blast, worst | All 900 tossed, steps 30 to 90 | Toss, worst |
  |---|---|---|---|---|
  | as they are | 15.5, 29.0 | 23.0, 41.5 | 75.2, 94.0 | 125, 140 |
  | four nodes | 8.5, 7.1 | 13.4, 10.5 | 31.5, 38.3 | 68, 68 |
  | hull | 8.0, 7.7 | 12.0, 9.5 | 19.3, 20.9 | 39, 30 |
  | box | 8.8, 9.4 | 12.2, 13.6 | 18.9, 21.7 | 36, 63 |
  | ball | 4.2, 3.0 | 8.8, 4.2 | 11.3, 9.7 | 19, 13 |

- **[finding]** Today's pieces differ by nearly two between their own runs, so read the ratios loosely: a hull is about four times cheaper in the toss and two to four in the blast. A hull costs what a box does, so a rock can keep its shape. The four-node blast is flattered: 103 pieces woke, not 231.
- **[finding]** Hulls end where today's pieces do: 90th percentile and furthest 0.06 and 1.40 m against 0.07 and 1.41. Four-node ones do not (0.01 and 0.34).
- **[finding]** The rover, 8 s through the field: 46.5 m through today's pieces, 40.2 through hulls; mean step 9.4 and 2.6 ms (shared machine).
- **[limit]** Missing before a game can use them as rubble: blasts do not push solids; the loose pieces' rest rules do not reach them, so the blast's hulls take 182 steps to rest against 55; they never break.

## 2026-12-23: blasts push solids (38.8)

- **[decision]** Each face of a box or hull that looks at the blast takes it as a one-sided wall does, at its own middle, so an uneven rock turns as it is thrown. Balls and capsules have the same pressure summed exactly. Saves carry what a live front has given each solid, so ABI 71 and package 0.36.0; hashes without solids hold.
- **[decision]** A solid of shapes alone is always a loose piece: `settleSteps` and `nudge` apply to it.
- **[finding]** Solid rocks do not make the Rubble page's blast cheaper. Exclusive, Node, one thread, 900 pieces of which 611 are rocks, each kind twice:

  | Rocks | First 30 steps, mean ms | Worst ms | Rocks woken | Furthest thrown |
  |---|---|---|---|---|
  | breakable | 21.9, 23.4 | 31.3, 34.0 | 65 | 0.32 m |
  | solid | 27.9, 25.2 | 38.3, 32.8 | 234 | 1.16 m |

  A breakable rock catches a blast only at eight 5 cm nodes, a solid one on its real faces, so more fly and farther. The 166 breakable crates it wakes are about half of either bill (13 of 26 ms on a shared machine), and a moving solid rock costs about a third of a breakable one (0.05 against 0.17 ms, rough).
- **[correction]** The comparison above threw both kinds at the same speeds and had no crates in it. Its savings hold for tumbling and driving, not for this blast.
- **[limit]** On sand, some solid rocks rock by a millimetre or two for seconds before they rest: the field settles in 231 steps against 57, and 50 of 234 are still awake a second after the blast. The soil's damping is set for a node's load. Not changed here: it is every solid's ground contact.
- 2026-12-23: 38.8 affected suites passed (TypeScript groups; Rust modules 262, air and solids 81, recordings 116, lib 33; explosion timing 9, exclusive); only the two known C4 site checks fail, as on master. Narrated side-by-side video recorded locally (49 s, sound and sampled frames checked). Landing and the page default wait for review.

## 2026-12-24: solids rest on soft ground (38.9)

- **[finding]** The wobble was the soil's damper: `cp` times one node's footprint, 157 N·s/m on sand, against the 1,500 and more that stops a 130 kg rock on its corners. It gave a twentieth to a tenth of critical damping, less for heavier rocks.
- **[decision]** A solid's corner takes the larger of the material's damper and the critical one for the mass it carries, `2·sqrt(k/w)`. Real soil carries a footing's rocking away as waves in proportion to its size, so a damper that grows with the load is nearer the truth than a fixed one. Light solids on mud, already past critical, are unchanged. Nodes are not touched.
- **[finding]** One rock dropped 1 m (15 still steps to park), before and after:

  | Ground, mass | Steps to rest | Rebound, m/s | Peak, m/s² |
  |---|---|---|---|
  | sand, 8 kg | 53, 44 | 0.56, 0.00 | 177, 132 |
  | sand, 130 kg | 145, 54 | 1.98, 0.19 | 99, 72 |
  | sand, 1,800 kg | 602, 91 | 2.00, 0.29 | 38, 36 |
  | mud, 1,800 kg | 371, 214 | 1.86, 0.10 | 18, 17 |
  | snow, 130 kg | 277, 88 | 2.00, 0.30 | 43, 51 |
  | snow, 1,800 kg | 1,392, 245 | 2.00, 0.00 | 20, 12 |

  Half the critical damping still let the rocks bounce at up to 1 m/s and rest later.
- **[finding]** Rubble page field, solid rocks: 17 of 611 awake after 110 steps of settling before, none after 50 now; a second after the blast 53 before, 4 now.
- **[decision]** The fix moves hashes of solids on soft ground, which a patch version may not do, so it joins 0.36.0 (not yet pushed) instead of a 0.36.1.
- Affected checks, 2026-12-24: Rust `solid`, `solid_contact`, `solid_blast`, `park_wakes`, `planet_ground`, `stream`, `afloat` (61 pass); TypeScript `solid`, `air-regions` (16), the Rubble, wreckage, host, busy-scene and package group (59, and the version rule after the change above); site checks as on master, two known C4 failures.

## 2026-12-24: what a crate costs in the blast

- **[finding]** The Rubble page's blast wakes 166 crates and hurts none of them, solid rocks beside them. Native, one thread, first 30 steps, mean ms a step, the runs of one round side by side:

  | Crates | Exclusive | Shared machine |
  |---|---|---|
  | as now, live once woken | 17.4, 13.9 | 25.5, 12.7, 13.6 |
  | the same frames held rigid | not run | 13.8, 9.4, 10.7 |
  | rigid frame with a skin | not run | 15.9, 13.3, 15.8 |
  | rigid solids of the same corners | 11.7, 6.7 | 10.0, 7.0, 11.8 |
  | none | 5.6, 4.8 | 4.5, 4.5, 8.0 |

  Held rigid, a crate can still be let go to break, and the blast costs about a quarter less in the two steadier rounds. A skin costs more than the bare frame, since the corners' own contacts are no dearer than a hull's.
- **[correction]** A first try only set `SEG_NEVER_LIVE` on the crates' segments. That does not make a body, so they stayed live and the saving looked like nothing.

## 2026-12-24: pieces kept whole until hurt (38.10)

- **[decision]** A third state between asleep and live: rigid, awake, a body of its own. `CMD_SET_SLEEPING`'s `f[2]` turns it on for loose pieces, so craft and every world that leaves it at zero keep their hashes. Rigid solids for crates would save more, but swapping one for a frame at the hit needs a second model of each piece.
- **[decision]** It goes live before the solve when a hit's closing speed, or the uneven part of the outside force on a node, could load its weakest beam past half of yield less what it already carried; after a step, when the estimate reads that. The speed limit takes the whole piece stopped by one beam, so it errs towards live: 0.4 to 1.7 m/s for the page's crates.
- **[finding]** Most pieces park before they have been quiet long enough to sleep (both take 15 steps here), so they woke live and only 25 of 166 were kept. With the setting on, a parked piece that carried little falls asleep where it is.
- **[finding]** A piece both parked and asleep is unparked only when the islands are built, after the touch wakes, so it met its first hit rigid: 0 beams bent at 8 m/s against 22. With the setting on, touched loose pieces unpark first. Then 200 crate-on-crate hits from 1 to 20 m/s bend the same number of crates by the same number of beams as with it off.
- **[limit]** The same late wake is in the usual rules: a test crate put to rest parked and asleep takes 3, 5 and 8 m/s hits with nothing bent. The code path is every craft's. Not changed here; the fix moves hashes.
- **[finding]** The Rubble page's blast, exclusive, one thread, mean ms over the first 30 steps, off then on. Native, solid rocks: 19.5, 18.5, 17.0 against 13.8, 12.7, 13.4 (28% less). Wasm, last two of three rounds: solid rocks 18.7, 18.5 against 13.5, 12.9; breakable rocks 18.5, 20.9 against 14.0, 14.3. The first wasm round was disturbed and is left out: there solid rocks read 21.6 against 24.2 with a 50 ms step, breakable 24.5 against 14.6. Worst step about 26 against 20 ms. Nothing bent either way; fastest node 1.31 against 1.23 m/s.
- Affected checks, 2026-12-24: TypeScript recordings, sleep, flight, scenes, rubble, wreckage, package (222 pass); Rust sleep, parking, blasts, solids, saves, contact, threads (all pass; two strengths in the new file were mistuned, corrected and rerun).

## 2026-12-24: the first hit bends what is asleep (38.11)

- **[finding]** A parked craft that also slept met its first hit as one rigid body, because the touch wakes skip parked craft and the islands unpark them after the bodies are settled. A 160 kg crate thrown at a tank, its beams made five times weaker once at rest, beams bent or broken (of them broken):

  | Craft, speed | Live | Asleep, before | Asleep, now |
  |---|---|---|---|
  | tank, 10 m/s | 9 (0) | 5 (0) | 9 (0) |
  | tank, 20 m/s | 25 (15) | 11 (3) | 25 (15) |
  | stack, 8 m/s | 2 (0) | 0 (0) | 2 (0) |
  | stack, 15 m/s | 12 (4) | 12 (0) | 12 (4) |

  At 25 m/s the two still differ slightly (stack 52 against 48).
- **[finding]** The legged hopper and the wheel-unit rover never fell asleep once parked: they rest live, so their first hit was always right.
- **[decision]** A pair closing faster than `CONTACT_WAKE_SPEED` (0.25 m/s) on a sleeping, parked craft unparks it before the touch wakes. Gentler touches keep the old path, so a nudge changes no hash. This replaces 38.10's rule for loose pieces alone, which it keeps for any touch while that setting is on.
- **[decision]** It can move the hash of a scene with such a hit, so it joins 0.37.0, which is not pushed. No committed recording moved.
- Affected checks, 2026-12-24: Rust sleep, parking, blasts, solids, saves, contact, threads, `whole` (215 pass); TypeScript recordings, sleep, flight, scenes, craft contact, planets, weather, rubble, wreckage, package (274 pass).

## 2026-12-24: where the crash's first contact goes

- **[finding]** The busy scene natively, one thread, exclusive: steps 550 and 551 (the head-on rovers meeting) take 42 and 63 ms. In the worst, the search is 10 ms and the island tasks 48, of which one island is 43, so more threads barely help (50 ms on 4).
- **[finding]** With timers in the solver: that island has 232 nodes and lists 11,892 contact pairs, and only 14 of them push at any of its 16 substeps. The pair loop is 53 of its 55 ms (timed build). The margin is the relative speed times the step, so a fast closing lists nearly every pair of the two craft.
- **[limit]** Not changed. A skip that keeps every hash would pass over a pair in a substep while its nodes have not moved far enough to close its gap, counting the pushes made earlier in the same substep.

## 2026-12-24: craft pairs out of reach are passed over (38.12)

- **[decision]** Per substep, a pair is skipped when the boxes round its two sides at the substep's start are further apart than the radius and what their nodes have moved since, pushes of the same substep included. Its points are then not worked out. Self pairs are never skipped (their guard can push a far one), nor anything in an island with a character (it reads every pair's points).
- **[finding]** The first version left out islands with rigid bodies, and so did nothing here: the rovers' island has 8. A push on a riding node now updates every node its body carries.
- **[verification]** A temporary build worked out every skipped pair as well, with the skip on from the first pair: none would have pushed, over 116 tests of contact, stacks, sleep, parking, blasts, solids and saves. The busy scene keeps hash `9a1cd5330b70233f`, natively and in WebAssembly.
- **[finding]** The skip passes over 95 to 97% of the pairs in the two first-contact steps.
- **[finding]** Native, one thread, exclusive, old and new alternating, three rounds: step 550 53, 41, 38 ms against 28, 32, 26; step 551 69, 51, 50 against 44, 40, 29. The machine was uneven, so the worst step of a window in WebAssembly (old 58 to 90 ms, new 43 to 66, four runs each) is only a rough guide.
- **[limit]** Still over the 16.7 ms budget at first contact. The contact search (about 10 ms of the worst step) is untouched.

## 2026-12-24: a far collapse leaves sleepers alone (38.13)

- **[problem]** With the city of Plan 041 held wholly in the engine and parked, one collapse woke all hundred towers whenever rubble raised the ground or a joint was deleted. Those two commands fell to the "wakes everything" rule.
- **[decision]** A deleted node wakes both ends of each beam and joint that went with it, whatever shares its body, and parked pieces within 0.1 m of it or those beams. A changed height wakes parked nodes, beams and wheels over the cells around that point; writing the same height wakes nothing. A run of either is one pass over the world. With any solid of shapes in the world all still wake, as when a vessel is cleared.
- **[finding]** That alone left a step at 414 ms with five towers falling: about 97% was the contact search, which found nothing. The megastructures use `SELF_FORCED`, which searched every craft against itself, asleep or not, and turned off the reuse of a resting craft's search.
- **[decision]** A craft parked whole, unchanged since the last search, keeps its own pairs and rest overlaps. A world made to search afresh every step stays equal in pairs and state hash over 1,500 steps, a ball waking one of two craft included. `SELF_ON` would also be fast but lets only 8 parts a craft collide, which would change how towers crumble.
- **[finding]** All 100 towers in the engine (9,840 joints), five felled, WebAssembly, one thread, alone on the machine, median ms a step (engine alone in brackets):

  | Seconds into the fall | Both changes | Without the wake change | Buildings left out by the host |
  |---|---|---|---|
  | 0-5 | 15.5 (14.2) | 12.1 (11.1) | 13.1 (11.9) |
  | 10-15 | 27.6 (20.5) | 25.2 (18.8) | 19.8 (17.6) |
  | 15-20 | 33.0 (21.7) | 98.9 (91.7) | 20.0 (17.8) |
  | 20-25 | 35.7 (21.2) | 109.3 (100.9) | 23.4 (20.6) |

  Standing, all asleep: 3.5 ms.
- **[limit]** The first search after everything changes at once still takes 0.4 to 1 s in this city.
- Affected checks, 2026-12-24, with both changes in: 36 Rust and 31 TypeScript suites, all passing (parking, sleep, contact, self-collision, threads, terrain, soft ground, planets, solids, blasts, weather, saves; all eight crash suites and the city, cladding, wreckage, flight rest, mixed craft). The package test was skipped: no package was built.
