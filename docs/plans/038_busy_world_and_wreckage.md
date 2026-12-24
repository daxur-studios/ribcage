---
type: Plan
title: Busy world and wreckage
description: One shared busy scene with a frame budget, a field covered in loose breakable pieces that wake when touched and park when left, and a wreckage policy each game chooses (keep and save forever, fade over time, or trim when busy), on a Rubble page with a narrated video.
timestamp: 2026-12-20T00:00:00.000Z
status: active
record: /docs/engineering-records/038_busy_world_and_wreckage.md
tags: [performance, sleep, parking, wreckage, debris, budget, api]
---

# Plan 038: Busy world and wreckage

**Status: proposed 2026-12-20. 38.0 done: a parked piece costs about 13.5 µs a step in WebAssembly, so 900 fill a frame. 38.2 done 2026-12-21: 900 resting blocks cost 1.73 ms a step in WebAssembly, under the 2 ms target, with no hash moved. 38.1 done 2026-12-22: the budget is set, and the blast and the crash's first contact miss it.** Evidence in [ER 038](/docs/engineering-records/038_busy_world_and_wreckage.md). No milestone number or weight until the owner places it.

**TL;DR.**
- **The busy scene.** Every feature so far has been timed alone. One repeatable scene puts them together: craft in the air, a crash, a blast, a crater, water, and a field covered in loose pieces. It sets the frame budget every later plan must stay inside. It replaces the two copies of this job in [Plan 034](/docs/plans/034_shared_air.md) (34.0) and [Plan 035](/docs/plans/035_heat_and_fire.md) (35.0a).
- **Resting pieces should cost almost nothing.** The owner expects a world covered in rocks and wreckage, each piece moving the moment something touches it and going back to rest when left. Parking (`setSleeping('park')`, ABI 37) already freezes a resting island whole and skips it. This plan measures how far that holds with hundreds of pieces, and fixes what does not.
- **Wreckage is the game's choice.** The engine gets one deterministic, recorded way to retire a piece, and the host gets ready-made policies: keep forever and save (the default, as today), fade a piece that has rested out of sight for a while, or trim oldest or farthest first when the scene is over budget.
- **Seen on a Rubble page** with a narrated video: drive or crash through a covered field, watch pieces wake, scatter and park again, and switch the wreckage policy.

## Owner intent (2026-12-20)

- Tackle the busy-scene budget and wreckage together.
- Games differ: some want wreckage to disappear over time or when things get busy, others keep it forever and save it. The engine must support both.
- The owner assumed wreckage costs very little once asleep, and wants that to be true: a scene where everything is covered in interactable objects (wreckage, rocks, other things) that move as soon as you touch them and go back to sleep once they stop.

Standing rules: honest numbers through the queue, misses written as misses; live destructible beams, never rigid stand-ins; numerics decided against performant, semi-realistic and deterministic, and logged.

## What exists (read before building)

- **Sleep** (Plan 005, 5.8): off unless a world sends `setSleeping`. `true` lets barely loaded segments go rigid; it still runs the per-step passes over every craft (15.12 measured 64 sleeping hoppers at 3.2 ms native, 7 ms browser, before parking existed).
- **Parking** (Plan 020, 20.3, ABI 37): `setSleeping('park')` freezes a grounded island at rest and skips it until a force, a throttle, a joint command, a touch or another command wakes it. Events `EVENT_PARK` (11) and `EVENT_UNPARK` (12). Wind, craters and blasts already wake parked craft in their reach.
- **Wrecks in saves** (Plan 024, 24.7): broken pieces are vessels and are saved and loaded.
- **Visual debris** (Plan 009): a bounded host-side particle pool, outside the core. Plan 009's open question ("should a later pass let the core retire a hand-off piece?") is this plan's 38.3.
- **No command removed a whole vessel** before 38.3. Only single nodes and beams could be deleted (`CMD_DELETE_NODE`, `CMD_DELETE_BEAM`).
- Cheap rigid shapes for rocks and scenery are [Plan 031](/docs/plans/031_rigid_solids.md). This plan uses node-beam pieces, so it does not wait for 031; 031 later makes each rock cheaper still.

## Build order and checks

- [x] **38.0 Field probe** (**Sonnet**). `scripts/busy-field-cost.mjs`: a flat field of N one-bay truss blocks (8 nodes, 24 live beams, each its own vessel), park mode, WebAssembly on one thread. Rows: everything at rest, a rover launched through the field, then braked and resettled. N = 0, 100, 400, 900, and 400 with plain sleep for comparison. *Observable:* the numbers in ER 038 and the cost per resting piece.
- [x] **38.1 The busy scene and its budget**. `src/busy-scene.ts`: 900 breakable blocks on rock and sand, a plane, a raft on a pond, a head-on crash, a rover ploughing into the field, a hopper falling on it, a blast with a crater. `scripts/busy-scene-cost.mjs` times it in Node or a browser, with a feature left out at a time or with pool workers. ABI 66, package 0.31.0.
  - [x] Pieces rest on soft ground and in creeping piles, and a command wakes only the craft it names. Before, none of the 900 blocks ever rested here.
  - [x] **The budget:** the simulation runs in its own worker with 3 pool workers. A step takes at most 10 ms on average in each window of the scene and never more than one 60 Hz frame (16.7 ms). The page's thread keeps its own frame: 10 ms for drawing, 6.7 for the game.
  - [ ] **Missed, 2026-12-22:** the blast (25.5 ms mean, 65 worst) and the crash's first contact (9.2 mean, 75 worst). The rest is inside: calm 4.1 mean, settling 8.5, after 6.4, worst 14.9.
- [x] **38.2 Resting pieces near free** (**Opus**). Fix what 38.0 and 38.1 find expensive, for example pieces that are slow to park again after being touched, or per-step work that still visits parked islands. Keep every existing hash where possible; a change that moves results gets an ABI bump and re-recorded fixtures, logged.
  - [x] First pass: a parked island is packed as its node list alone. 900 resting blocks 12.18 → 4.91 ms a step in WebAssembly, no hash moved (ER 038).
  - [x] Second pass: the force, contact search, island list and end-of-step passes skip parked vessels as a group (4.91 → 2.43 ms).
  - [x] Third pass: the search, the sleep ground test and the estimate skip work for pieces at rest. 900 resting blocks take 1.73 ms mean, 2.34 p95, in WebAssembly on a quiet machine (ER 038).
- [x] **38.3 Retire a piece** (**Opus**). `CMD_RETIRE_VESSEL` (103, `batch.retireVessel(node)`) removes a whole vessel when the command is applied: its nodes, beams, bodies, joints and contacts go, and the coming step sends `EVENT_VESSEL_RETIRED` (35). Recorded, saved and hashed. Refused for a vessel holding a character or a seat one is taking, and for a packed one. Craft held by a live joint are one vessel, so they go together instead of being refused. Only parked pieces close to it wake. ABI 65, package 0.30.0.
- [x] **38.4 Wreckage policies** (**Sonnet**). `Wreckage` in `src/wreckage.ts` lists what broke off and asks the game's policies, all going through 38.3's command so replays match: none (keep, the default), `fadeAfter(seconds, { outOfSight })`, `capPieces(n, 'oldest' | 'farthest')` and `trimWhenBusy(ms)`, driven by the measured step cost. What each takes and in what order is in the [wreckage guide](/docs/guides/wreckage.md). Package 0.30.1.
  - [x] The cost of a removal: records next to each other share one pass over the world. Ten in one batch take 1.78 ms instead of 19.44 at 900 pieces in WebAssembly; one takes 2.22 (ER 038).
  - [x] It works through `SimClient` (physics in a worker) with `WreckageFeed`, and takes single pieces out of a sleeping pile (38.5, package 0.33.1).
- [x] **38.5 Rubble page and video** (**Sonnet**; ticks **Haiku**). A Rubble page: a field covered in blocks and rocks, a rover to drive through it, a crash and a blast, the debug view's sleep colours (awake, rigid, parked), a step-time readout, and a policy picker. A narrated video (local Kokoro, one clip per segment), kept local.
- [x] **38.6 A cheaper blast.** Loose pieces rest by their own rules when a game asks: `setSleeping('park', { settleSteps, nudge })`. ABI 70, package 0.35.0.
  - [x] Settle sooner: rocks, crates and wreckage rest after 15 still steps instead of 60 in the busy scene and on the Rubble page.
  - [x] Sleep through a nudge: a blast that would barely slide a resting piece leaves it alone. On the busy scene's field the pieces it leaves asleep would have slid 5 mm in the middle case and 12 at most.
  - [x] Browser, 3 pool workers: the blast window 20.4 → 11.8 ms mean, 130 → 42 steps over a frame in the whole scene. The budget is still missed: 10 ms mean, 16.7 worst; the worst step is 35 to 40 ms.
  - [x] Narrated side-by-side video, kept local (`node scripts/explainers/run.mjs rubble-blast`).
- [ ] **38.7 Automatic slow motion, a prototype.** `src/pace.ts` on the Rubble page: while steps cost more than the machine can keep up with, the picture eases into smooth slow motion and comes back. A switch turns it off. Host only: the core, the step length and every hash stay as they are.
  - [x] Pace module with its tests, the page's switch and speed readout, and a page test that ends on Node's hash.
  - [x] Narrated side-by-side video, kept local (`node scripts/explainers/run.mjs rubble-slowmo`).
  - [ ] Bruno's word on how it feels to play.
  - [ ] Export it from the package once the feel is settled.
- [ ] **38.8 Solid rocks.** A rock that need not break can be one rigid solid of the same shape (Plan 031) instead of a node-beam body. ABI 71, package 0.36.0.
  - [x] Blasts push solids by the faces that look at them (`core/src/blast_solid.rs`), and the loose pieces' rest rules reach solids of shapes alone.
  - [x] The Rubble page has a rock switch, breakable or solid (`?rocks=solid`), with a page test that ends on Node's hash.
  - [x] Narrated side-by-side video, kept local (`node scripts/explainers/run.mjs rubble-solid`).
  - [ ] Bruno's word on which rocks the page should start with.
- [x] **38.9 Solids rest on soft ground.** A solid's corner on soft ground has at least the critical damping of the mass it carries (`core/src/solid_contact.rs`). Part of package 0.36.0, which was not yet released; same ABI.
  - [x] Heavy rocks dropped on sand rest soon and do not bounce (`core/tests/solid_contact.rs`), and the Rubble page's solid rocks sleep within a second of a blast but for a few.
  - [x] Narrated before-and-after video, kept local, and Bruno's word on it.
- [x] **38.10 Pieces stay whole until hurt.** With `whole: true` a sleeping loose piece made of beams that is pushed stays one rigid body, awake, and goes live before a hit, push, load or heat that could hurt it (`core/src/whole.rs`). Off by default. ABI 72, package 0.37.0.
- [x] **38.11 The first hit bends what is asleep.** A craft asleep where it is parked goes live before a hit faster than 0.25 m/s is solved, not a step after, so it is hurt as a live one is (`park_touched` in `core/src/park.rs`).
- [x] **38.12 The solver passes over craft pairs out of reach.** In an island with 64 or more craft contacts and no character, a pair whose two sides have not moved far enough to close their gap is skipped in that substep. Results are bit-identical.
- [x] **38.13 Only what is near wakes, and what sleeps is not searched.** A deleted node or a changed terrain height wakes the craft it belonged to and what stands on or against it, not every parked craft (`core/src/near.rs`, shared with 38.3). With every part colliding (`SELF_FORCED`), a craft parked whole keeps its last search instead of being searched against itself each step; results are bit-identical.
  - [x] It bends and breaks as a live one does, on the ground, under another craft and in a blast; it rests again; threads and saves change nothing (`core/tests/whole.rs`).
  - [x] The Rubble page's blast costs about 28% less over its first 30 steps, timed alone.
  - [x] Narrated side-by-side video, kept local, and Bruno's word on it. On by default on the Rubble page (`?whole=0` compares).

### Checks (become the milestone's checks once placed)

- [x] A field of 900 resting pieces costs under a stated time a step in the browser (target set from 38.0, then met in 38.2): under 2 ms, measured 1.73 ms mean (2026-12-21).
- [ ] Pieces a craft disturbs wake, move and park again within a stated time after they stop, with no piece left awake creeping.
- [ ] The busy scene stays inside its budget, average and worst, in the browser.
- [x] Each wreckage policy retires what it says, replays to one hash, and `keep` survives save and load with every piece.
- [x] Seen on the Rubble page, with a narrated video kept local.

## Open questions

- [x] Is a piece that never parks because it rests on an awake craft (a block on a rover's deck) a bug or expected? Expected (38.1): it has to follow the craft. In the busy scene the block parks together with its rover once the rover rests.
- [ ] How should a blast over a dense field stay inside a frame? Every block in reach really is shoved, and all 900 awake cost 75 to 100 ms a step on one native thread. Choices: fewer loose pieces near a blast, slow motion for a moment, or cheaper loose pieces ([Plan 031](/docs/plans/031_rigid_solids.md)).
- [ ] A crash's first contact lists up to 12,000 contact pairs among five groups of touching pieces, and a group cannot be split over workers. Can the search list fewer without changing what a crash does?
- [x] Should `trimWhenBusy` be allowed to retire a piece the player can see? Built (38.4): yes, but last. It takes pieces out of sight first and only then the farthest in view.
