---
type: EngineeringRecord
title: Visual layer
description: Decisions, findings and verification evidence for milestone 9.
timestamp: 2026-11-23T12:00:00.000Z
plans: [/docs/plans/009_visual_layer.md]
tags: [milestone-9, visual, seams, particles, debris, water, dust, headless]
---

# ER 009: Visual layer

Entries start with the plan's phases (9.0 onward). The decisions, numbers and budget are in [Plan 009](/docs/plans/009_visual_layer.md), section "Settled before building".

## 2026-11-23 (planning)

- **[decision]** **The milestone is planned from the spec and ER 008, not from a brief.** Milestone 9 is visual only, so no early design brief was written. Plan 009 has 11 phases (9.0 to 9.10), each effect preceded by its headless test and debug tool.
- **[decision]** **A hard wall between the layer and the core.** Effects read what the page already reads (positions, events, vessels, craft pairs, the deform grid, the water function) and write nothing back. The proof is a run of every committed recording with the layer off and on ending on the same hashes, plus a static scan for command or writer imports in `src/effects/`. A hash that changes is a stop-and-log, not a fix.
- **[decision]** **Debris is a renderer hand-off only.** The core keeps a torn-off piece as a small vessel; the renderer stops reading its nodes and draws pooled instances from the piece's mass, centre and velocity. Retiring such vessels in the core would break the wall and is left as an open question.
- **[decision]** **Measurement uses the headless harness, not the in-app pane** (the pane is hidden and throttled, ER 008). Every timed or heavy run goes through the machine's test queue with the CPU share recorded at its start. Budget, an assumption to re-judge in 9.9: the layer adds at most 2 ms per frame on the reference scenes with 4 pool workers.
- **[decision]** **Each effect is a plain-number twin plus a shader**, as the skin is, so Node can test it and check the shader's maths against it. Effect seeds come from step numbers and ids, never the wall clock.
- **[finding]** **What the core already gives** (from ER 008, "What milestone 9 should know"): break events with beam ends for the tear location, craft pairs for where craft press, vessels with mass, centre and velocity for debris, and one world position buffer read once per frame. Nothing in the core needs to change; if a phase finds a missing read it adds one read-only export and logs it.
- **[finding]** **The design spec has no section numbered 9**; the milestone is item 9 of its milestone list, and its content sits in "Failure and breaking" (seams, particles, debris) and "GPU ball water and ball terrain" (first use: visuals only).
- **[finding]** **Open before 9.0:** the worker path was never checked in a visible window (ER 008, 8.12); the layer's real-time cost in the app is therefore not claimed, only the headless numbers.
- **[verified]** Nothing built yet: this entry is the plan. No test was run for it and no hash was touched.

## 2026-11-23 (phase 9.0: the visual-only wall and the headless harness)

- **[decision]** **`src/effects/` holds the layer and nothing that writes.** `FrameInput` (`frame-input.ts`) is frozen, read-only data: step number, positions, events, vessels, craft pairs. `Effect` and `EffectLayer` (`layer.ts`; `enabled = false` is "layer off" and does no work) and a `StubEffect` (`stub.ts`: folds every part of the input into a hash and advances a 256-slot seeded pool from the step number, no clock, no `Math.random`). The only code that reads a world for the layer is `src/effect-feed.ts`, outside the folder on purpose, through read calls only.
- **[decision]** **The static scan** (`test/effects-scan.test.ts`) fails on any import under `src/effects/` of a command builder, world, simulation client or host, workers, the recording player, or a package, on value imports of `core.ts` (type imports are allowed), and on writer names (`CommandBatch`, `applyCommands`, `rc_*` set, apply, step, free, new or write calls, `new World`, `new Core`). It passes on the tree and fails on nine planted sources (command import, world, core value, client, re-export, dynamic import, writer name, core export, package).
- **[verified]** **The wall holds on every recording.** `test/effects-wall.test.ts` replays all nine committed recordings with the layer off and with the stub on, reading the frame input after every step: each ends on its recorded final hash, passes every checkpoint, refuses no record, off and on agree, and the stub's fold and pool are identical on a second run. No hash changed.
- **[verified]** **Frame cost measured headless** (`web/effects.html`, `web/effects.ts`, `test/effects-browser.test.ts`; Chrome, simulation in a worker with 4 pool workers, run through the machine's test queue, CPU 15% busy at the start): the stub's update takes 0.001 to 0.009 ms per frame on average and the input build 0.002 to 0.004 ms (collide-hopper, collide-head-on, hard-landing-rigid), against a 2 ms budget; wall time per frame is 2.9, 1.2 and 1.8 ms with the layer on and 3.0, 1.4 and 1.7 ms off, and all six runs end on the recorded hashes. Note: headless Chrome rounds `performance.now` to 0.1 ms, so single frames read 0 or 0.1 ms and only the mean over hundreds of frames means anything; real effects (9.3 on) need to be measured as means.
- **[decision]** **The budget stays at 2 ms for the whole layer**, re-judged in 9.9. The harness uses the page's frame call (`after` reads of positions, vessels and craft pairs, events on) as the page does.
- **[verified]** `cargo test --release` passes, `pnpm typecheck` is clean, `pnpm test` ran 411 tests: 407 pass, 2 skipped, 2 fail, both in the craft-page browser suites that ER 008 already records as stalling in the full parallel run; run alone with Chrome the raft page, the plane circuit and the hard pull pass, and the rover page passes (the plane circuit failed once alone under load and passed in the earlier lone run). Phase 9.0 ticks no roadmap check, so no percentage moves.
