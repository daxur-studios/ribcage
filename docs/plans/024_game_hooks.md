---
type: Plan
title: Game hooks
description: Milestone 18 - a complete, documented event stream a consuming game can build sound, effects, damage and scoring on, with crash and splash events added in the core, byte-equal on every thread count and in WebAssembly, shown on an Events page with a narrated video.
timestamp: 2026-12-05T21:00:00.000Z
status: active
record: /docs/engineering-records/024_game_hooks.md
tags: [milestone-18, events, api, sound, effects]
---

# Plan 024: Game hooks

**TL;DR.** The core already sends events for yields, breaks, splits, breaches, joints, contacts starting (not stopping), sleep and parking, up to kind 12 ([inventory](../research/event-inventory.md)). A consuming game needs a few more and a clean layer to read them:
- **New in the core:** a crash event (an impact with its impulse, speed, place and the two sides) and a splash event (entering or leaving water, with speed).
- **New in TypeScript:** a typed event layer with subscribe-by-kind, filters by vessel and threshold, and documentation for every kind.

The stream must be byte-equal on 1, 2 and 8 threads and in WebAssembly, because a game will replay it. An example drives sound and sparks from it. The milestone ends on an Events page with a live event log and a narrated video.

Roadmap milestone 18. Drafted before the milestone started. If milestones 15–17 add events (staging, flameout, explosion, chute torn), 24.0 takes them into the inventory.

## Phases and acceptance

- [x] **24.0 Event inventory** (weight 10, **Opus**). Done 2026-12-07: [docs/research/event-inventory.md](../research/event-inventory.md); twelve kinds; gaps are impact, splash and contact ended in the core, and place and vessels on every event (derived in TypeScript, 24.2); detail goes in side tables with the 24-byte record unchanged; kinds 13 to 15 fixed here, 16 to 18 reserved for Plans 021 and 022; ABI 40 for 24.1. List every event kind, its fields and when it fires. Name the gaps a game needs. Fix the ABI numbers for the new kinds. *Observable:* the inventory table in a doc under `docs/`; one engineering-record line.
- [x] **24.1 Crash and splash events** (weight 20, **Opus**). Done 2026-12-08, ABI 40: `core/src/hooks.rs`, tests in `core/tests/game_hooks.rs` and `test/game-hooks.test.ts`. Impacts are one row per vessel pair (or vessel and ground) per island per step, not per contact (open question 1); a contact counts when its closing speed at the step start is at least 1 m/s; floors set by `rc_set_event_floors`, in no hash. A drop that the ground stops over two steps gives one impact on each, each equal to its step's momentum change (to rounding). Splashes are per vessel and direction, from each node's wet state.
  - `EVENT_IMPACT`: once per contact pair per step, when the contact impulse passes a stated threshold, carrying impulse, closing speed, point and both sides (node or vessel and ground or material).
  - `EVENT_SPLASH`: a node crossing the water surface at a speed above a stated floor, in or out.
  - `EVENT_CONTACT_ENDED` (kind 15): two vessels stopped touching, from the same `collide.touching` list kind 9 reads (added by 24.0).
  - Impact and splash detail (closing speed, place, both sides) goes in side tables read by `rc_impacts_ptr` and `rc_splashes_ptr`; the event's `index` is the row and `value` the size (24.0).
  - Both are collected per island, then capped in `finish_step` after the island results are merged in fixed island order (review, 2026-12-05), so the cap keeps the same events on any thread count. The overflow is counted.
  - *Observable:*
    - A drop test gives one impact with an impulse equal to the momentum change within 1%.
    - A boat launch gives splashes.
    - A world with no new events keeps its hash; event bytes are not hashed state.
- [x] **24.2 TypeScript event layer and docs** (weight 20, **Sonnet**). Done 2026-12-08: `EventStream` in `src/events.ts`, guide [docs/guides/events.md](../guides/events.md), tests in `test/events.test.ts`; no core or ABI change; breach and joint events carry no vessel or place yet (no compartment or joint node accessor). Typed events, `on(kind, fn)`, filters by vessel and minimum size, and an event ring that never allocates per step. Every kind is documented with an example. *Observable:* typecheck; tests for every kind; the consumer doc.
- [x] **24.3 Byte equality** (weight 10, **Sonnet**; **Opus** if bytes differ). *Observable:* the full event stream of five stated scenes is byte-equal on 1, 2 and 8 threads and in WebAssembly. Done 2026-12-09: `core/tests/event_bytes.rs` and `test/event-bytes.test.ts`, one digest per scene (weak-bridge, catch-ram-crush, raft-breach, teleport-k8-landing-split, mech-catch); no bytes differed.
- [x] **24.4 Sound and effects example** (weight 15, **Sonnet**). An example module plays thuds, scrapes, snaps and splashes scaled by the event size, and spawns sparks and dust. It is outside the core and never feeds back. *Observable:* the hash is unchanged with the example on and off; the example's cost per step is stated. Done 2026-12-09: `src/examples/game-fx.ts` with `test/game-fx.test.ts`; same state hash on and off in three recorded scenes; 3 to 35 µs per step.
- [x] **24.5 Package and consumer notes** (weight 10, **Sonnet**). The public exports and the version rule: an ABI change bumps the version, and old event kinds never change meaning. *Observable:* a consumer test that imports only the public package builds and runs a scene. Done 2026-12-09: package 0.5.0; the version rule and table in [consumer-api.md](../research/consumer-api.md), held by `test/package-version.test.ts`; `test/package.test.ts` runs an events scene from the installed tarball with the kinds pinned.
- [x] **24.6 Events page and video** (weight 15, **Sonnet**; ticks **Haiku**). *Observable:* an Events page with a live log, filters and sound on or off; a narrated video kept local, with audio checked; the roadmap's checks ticked. *Done 2026-12-09* (commit 1476d18): `web/events.html` replays catch-ram-crush, weak-bridge or raft-breach with a live log, filters, sound and a replay-twice digest, from source or from the packed package (`?pkg=1`); a 78 s narrated video, kept local. Two roadmap checks ticked; explosion, staging, chute and boom events do not exist yet, so the other two stay open.
- [x] **24.7 World save** (moved from [Plan 025](025_engine_leftovers.md), 25.5, on 2026-12-07; **Opus** for the format, **Sonnet** for the host; weight 20, set in 24.0; the plan's weights now total 120). The brief is 25.5's: a versioned snapshot of the full core state that holds wrecks (broken and bent beams, split vessels, the dented ground) and loads to the same hash; a design step first decides the format and how it survives an ABI bump. *Observable:* the roadmap check, milestone 18 "Saving wrecks", with "Save world" and "Load world" in the craft page's Recording menu. *Done 2026-12-09:* ABI 41, package 0.6.0. `World.save()`/`load()` and the simulation client's `saveWorld`/`loadWorld` save and restore the whole core state. Ten recorded scenes (wrecks, sleep, flooding, wheels, self-collision, teleport) loaded partway through match the unbroken run's hash and events at every later step on 1 and 8 threads. The craft page's Recording menu has Save world and Load world. The roadmap check also asks for a narrated video, which is not made yet.

## Open questions

1. **Impact events per contact or per vessel pair?** Decided in 24.1: per vessel pair (or vessel and ground) per island per step. A crash touches dozens of contacts at once; one row with the summed impulse, the fastest closing speed, the hardest-hit node on each side and the impulse-weighted place is what a sound or a damage score reads, and it keeps the cap of 256 far from a single crash.
2. **Sound files.** Default: generated tones in the example, with no assets added. Real sounds are the consuming game's.

## Rules this plan keeps

- Events never change the simulation. A world with events read or ignored hashes the same.
- Fixed order and caps keep the stream identical on every thread count.
