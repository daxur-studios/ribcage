---
type: EngineeringRecord
title: Game hooks
description: Evidence and decisions for Plan 024 - event inventory, crash and splash events, the TypeScript event layer.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/024_game_hooks.md]
tags: [milestone-18, events, api, sound, effects]
---

# ER 024: Game hooks

Append-only. Newest section last.

## 2026-12-05

- **[finding]** The core's event kinds stop at 10 (joint broken). There is no impact-with-impulse event and no water-crossing event.
- **[decision]** Plan 024 drafted ahead of the milestone:
  - crash and splash events in the core, capped per step in fixed order;
  - a typed TypeScript layer that never allocates per step;
  - the full stream byte-equal on every thread count and in WebAssembly.
- **[decision]** External review taken: event caps apply in `finish_step` after the island merge, so they are the same on any thread count.

## 2026-12-07 - 24.0 event inventory

- **[result]** [Event inventory](../research/event-inventory.md): twelve kinds at ABI 39, their fields, raisers and order in a step. The plan's draft said contacts "starting and stopping"; only starting exists.
- **[decision]** New detail goes in side tables (`rc_impacts_ptr`, `rc_splashes_ptr`); the 24-byte event record stays as it is, its `index` the table row and `value` the size. Follow-up records were rejected: five records per crash. Kinds fixed: 13 impact, 14 splash, 15 contact ended; 16 flameout, 17 staged (Plan 021) and 18 explosion (Plan 022) reserved. 24.1 takes ABI 40.
- **[decision]** Place and vessels on every event come from the TypeScript layer (24.2) reading existing views, not from the core. World save (24.7) is weighted 20 and must keep `collide.touching` so a loaded world sends no false contact-began.
- **[finding]** Ground-contact impulse per node is recorded only while the stress estimate is on; craft contacts keep only the in-vessel sum. 24.1 needs an always-on, read-off-only per-pair sum. The event list has no cap today.

## 2026-12-08 - 24.1 crash and splash events

- **[result]** ABI 40. Impacts (kind 13), splashes (14) and contact ended (15) in the core (`core/src/hooks.rs`), with side tables of 64-byte and 48-byte rows read by `rc_impacts_ptr` and `rc_splashes_ptr`, and `Core.impacts`, `Core.splashes`, `Core.eventOverflow`, `Core.setEventFloors` in TypeScript. 47 committed recordings had their ABI byte moved from 39 to 40 (none of their commands changed).
- **[decision]** One impact row per vessel pair (or vessel and ground) per island per step, rows sorted by key, islands in merge order, then capped at 256 keeping the largest; splashes one row per vessel and direction, also capped at 256; drops counted in `rc_event_overflow`. A contact counts toward an impact when its closing speed at the step start is at least 1 m/s, so a resting craft sends none. The impulse comes from the solver's normal impulses, now always recorded for craft contacts too (`Island::craft_jn`). Floors are host settings, in no hash and not recorded.
- **[finding]** A 2 kg node dropped 1.5 m is stopped by the ground over two steps (the push-out speed is capped), so the landing gives two impacts, 2.93 and 7.86 N·s, each equal to its own step's momentum change less `m g Δt` to five places. The plan's "one impact" holds per step; a cube landing flat gives one row summing its four corners.
- **[finding]** Splashes come from each node's wet state, tested only inside the band of the water level plus the waves' summed amplitude. A 1000 kg pontoon dropped from 3 m bobs and gives entering and leaving rows as its bottom ring crosses; events and both tables are identical on 1 and 8 threads, and zero or huge floors leave every step's hash unchanged.
- **[result]** Full gate: `cargo test --release`, `pnpm test`, `pnpm typecheck` (scripts/run-24-1-checks.sh). The first run broke five checks of mine, all fixed: three landing tests that wanted no events at all now allow impacts only, and the recording test's ABI range moved to 40. Left failing and not this phase's: the four K7 far cases its test already lists (15.8), the C4 guard on an earlier commit's edit to `collision-browser.test.ts`, and the debug page, where one scene's page did not report within 330 s on each of two runs (hopper, then b3, each passing on the other run and in its cost run), a headless-browser hang, not a hash difference.

## 2026-12-08 - 24.2 TypeScript event layer

- **[result]** `EventStream` in `src/events.ts`, exported from the package root, with a consumer guide in [docs/guides/events.md](../guides/events.md) that covers every kind with an example. `pull()` after each step reads the records and both tables, adds vessels, node, size, speed and place per kind, writes a ring of typed arrays (default 4096) and calls `on(kind | ANY_EVENT, fn, { vessel, minSize })` listeners with one reused `GameEvent`. No core or ABI change. `Core` gained live views (`eventsView`, `impactsView`, `splashesView`, `positionsView`, `beamEndsView`, `nodeVesselView`, `segmentVesselView`), cached like `writeDebugView`, so a steady scene allocates nothing per step.
- **[decision]** Beam ends and vessel lists are O(N) fills, so they are taken only on a step that has a beam, node or segment event, once each. Every other view is taken after those fills, and a fill whose view a memory growth detached is redone once: the refill reuses the Vec's capacity, so it cannot grow memory again. Listeners run per event as it is written, so a step with more events than the ring still reaches every listener. A breach and a broken joint carry no vessel or place yet, because the core exposes no compartment or joint nodes; this is noted in the guide as a gap.
- **[result]** `test/events.test.ts`, 9 tests, 0.4 s. A fake core over one hand-made buffer checks all fifteen kinds' fields, the filters, removal inside a call, the ring's wrap and the lazy fills. WebAssembly scenes check the live views against the copying reads: a ground drop, a beam pulled to yield and then to break at its midpoint, a float splashing in, and two craft touching and parting (began and ended name the same pair). Reading the stream leaves the hash unchanged.
- **[result]** Gate (scripts/run-24-2-checks.sh): typecheck clean; `pnpm test` fails only the five checks 24.1 already listed as not this plan's (the C4 guard on `collision-browser.test.ts` and the four known K7 far cases). The debug page passed on this run.

## 2026-12-09 - 24.3 byte equality

- **[result]** Five recordings (weak-bridge, catch-ram-crush, raft-breach, teleport-k8-landing-split, mech-catch) give one event-stream digest each on 1, 2 and 8 threads natively (`core/tests/event_bytes.rs`, 5.5 s) and in WebAssembly (`test/event-bytes.test.ts`, 4 s). The digest is FNV-1a 64 over every step's counts, event records, impact rows and splash rows, as the host reads them. No byte differed on the first run, so the Opus fallback was not needed.
- **[finding]** Together the five send 11 of the 15 kinds. None of the committed recordings freezes a beam, breaks a joint or parks a vessel (kinds 3, 10, 11, 12), so those four are not covered by this check. The roadmap check stays open until the Events page shows a crash replayed twice (24.6).

## 2026-12-09 - 24.4 sound and effects example

- **[result]** `GameFx` in `src/examples/game-fx.ts` (not exported from the package; a file to copy) listens for impacts, breaks, yields and splashes. It queues thud, scrape, snap, creak and splash tones whose gain is size/(size+half) per kind and whose pitch falls as gain rises. It plays the six loudest per step and spawns sparks, dust and spray into a 2048-slot pool. `webAudioSink` plays the tones with oscillators and one generated noise buffer. `test/game-fx.test.ts` (2.4 s) replays weak-bridge, catch-ram-crush and raft-breach with the example on and off. The replay matches the recording and the final state hash is equal both ways. Cost of `pull()` plus `update()` per step: weak-bridge 16 µs (15 snaps, 21 creaks), catch-ram-crush 35 µs (14 thuds, 15 snaps, 41 tones dropped by the per-step cap), raft-breach 3 µs (24 splashes).
- **[finding]** No scene made a scrape: every impact over 5 N·s closed at 1 m/s or more. A sliding craft (a landing skid) would be the scene to tune it on. The browser sink was typechecked, not heard; the Events page (24.6) is where it plays.

## 2026-12-09 - 24.5 package and consumer notes

- **[decision]** Package 0.5.0 for ABI 40. The version rule lives in `docs/research/consumer-api.md`: an ABI change bumps the minor version (while 0.x) and adds a row to a version table; an event kind never changes meaning and new events take new numbers; a minor version may move hashes, a patch never does. `test/package-version.test.ts` fails when the table's last row does not name `ABI_VERSION` and package.json's minor version. The table starts at 0.5.0; earlier versions predate it.
- **[result]** `test/package.test.ts` now also runs an events scene from the installed tarball, importing only `ribcage`. A node dropped on the ground gives ground impacts, a pulled beam breaks, and kinds 1 to 15 keep their numbers and names. The consumer typecheck file uses `EventStream`, `GameEvent` and `EventFilter`. Gate (`scripts/run-24-5-checks.sh`): both files pass, 24 s. `pkg/` was built from the existing release wasm, not rebuilt, because another session has a change in the core's working tree.
- **[finding]** A beam pulled past its break strain in one step sends a break with no yield first, so the package scene checks for the break only.

## 2026-12-09 - 24.6 Events page and video

- **[result]** Built by a Sonnet subagent, commit 1476d18. The Events page (`web/events.html`, `web/events.ts`) replays catch-ram-crush, weak-bridge or raft-breach with a live log, kind, vessel and size filters, `GameFx` sound (off until switched on) and a replay-twice digest check. It runs from the compiled source or from the packed package (`?pkg=1`; only `examples/game-fx.js` is imported by file path, because the package root does not export it). `test/events-browser.test.ts` (3 tests, 6.8 s) gets the native digests both ways, from source and from the package, including raft-breach at 3600 steps and 29 events.
- **[result]** Narrated video `scripts/explainers/events.demo.mjs`: 78 s, 7 Kokoro clips, AAC audio at -22.3 dB mean and -0.5 dB max, kept local in `artifacts/videos/events/`. Roadmap 18: the byte-equality check and the packed-package check are ticked. The event-stream and sound checks stay open, because explosion, staging and chute events, and the boom, wait for milestones 15 to 17.
- **[finding]** Site suite: 107 of 108; the one failure is the C4 hash-test guard on `collision-browser.test.ts`, already listed in 24.1 and not from this phase. Two of the three queued video runs were wasted, one on a demo step that paused the replay and one on a quoting bug that made skipped steps print "ok". Another session's builds also emptied `dist/` mid-run, so the video script now rebuilds the site before each step that needs it.

## 2026-12-09 - 24.7 world save

- **[decision]** One format, `core/src/save.rs`: a 20-byte header (magic `RCWS`, save format 1, the core ABI, the state hash), then every `World` field in declaration order, little-endian, lengths checked against the bytes left. Only the replay tape, the task order and the thread pool are left out; they are rebuilt. A save loads only into a build of the same ABI. A save from another ABI is refused with a message naming both ABIs and pointing to the version table, so an older save is loaded with the package that wrote it. Converting old saves would need a reader per ABI, and nothing needs that yet.
- **[decision]** Completeness is checked when the code compiles, not by a test. Each struct's codec takes it apart with an exhaustive pattern (no `..`) and builds it again with a struct literal. A field added to the world and not to the save is therefore a build error. A test that parsed the source for fields would be weaker than that. After loading, the state hash is computed again and must equal the header's; a damaged save fails there.
- **[result]** `core/tests/world_save.rs`: ten recordings (weak-bridge, catch-ram-crush, raft-breach, teleport-k8-landing-split, mech-catch, tower-collapse, plane-hard-landing, rebase-landed, self-fold, teleport-k8-legs-sleep). Each was saved at a third and two thirds of the way on one thread and halfway on eight, then loaded into a fresh world. Saving the loaded world gave the same bytes. Both worlds then ran on with the same commands and matched on hash, events, impacts and splashes at every step, and saved the same bytes at the end. Saves run from 5 KB (self-fold) to 377 KB (rebase-landed, a big deform grid). Another ABI, a short save and a flipped position byte are each refused.
- **[result]** ABI 41 (`rc_save`, `rc_save_ptr`, `rc_load`; a save or load during a begun step is refused), package 0.6.0 with its version-table row and a World save section in `docs/research/consumer-api.md`. Hashes and commands are unchanged; the 43 committed recordings had their ABI field moved from 40 to 41. `test/world-save.test.ts` (5 tests, 1.9 s) does the same through WebAssembly, including through the worker host's calls.
- **[finding]** On the craft page, the first Load world stopped the run on its next frame with "a frame did not return its checkpoint hashes". The recorder still counted the steps from before the load while the world's step counter had moved back. A loaded run now gets a fresh recorder that is never saved, and live frames count checkpoints from the recorder's own steps. Checked in the browser: saved at step 34, loaded back to the same hash, resumed to step 58.
- **[result]** 2026-12-09, 24.7 video: `scripts/explainers/world-save.demo.mjs` (run by `scripts/run-24-7-video.sh`) saves a head-on crash at step 20 and a rutted mud run at step 1400 from the Recording menu, runs on, loads, runs again to the same step (a `stopAt` test hook on the craft page), and refuses to finish unless both runs end on one hash: 0x7c1856b902bbd83a at step 300 and 0xbd86b61f5d324ed1 at step 2280. Narrated, audio checked. Ticks roadmap 18's saving-wrecks check (3 of 5).
- **[later]** The demo videos carry no event sound: the recorder captures frames and the narration clips, not the page's WebAudio. Once the boom exists, synthesize the sounds offline from the event log and mix them under the narration.
