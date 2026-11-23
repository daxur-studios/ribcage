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
