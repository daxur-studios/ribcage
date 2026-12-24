---
type: EngineeringRecord
title: Agent benchmarks
description: Decisions, implementation notes and test evidence for AI-agent telemetry and benchmark harnesses.
timestamp: 2026-12-24T00:00:00Z
plans: [/docs/plans/042_agent_benchmarks.md]
tags: [agents, benchmarks, telemetry, api]
---

# ER 042 — Agent benchmarks

Plan: [042](/docs/plans/042_agent_benchmarks.md).

## 2026-12-24 · Prototype start (42.1 and 42.2)

- **Scope chosen.** Start with design & build rather than embodied control, because ribcage already has every primitive design & build needs (`Craft.beams[i].part`, `Craft.tree`, `resolveBeam`, `poseOf`, `EventStream`, `Recorder`) without waiting for Plan 031's ray and overlap queries.
- **Core untouched.** No changes to `core/`; every readout is host-side TypeScript and never modifies simulation state or hashes.
- **Built & verified (42.1 and 42.2).** Added `src/agent-report.ts`, `src/benchmarks/lander-drop.ts`, `scripts/bench-lander.ts`, and `test/agent-benchmark.test.ts`.
- **Checks.** `test/agent-benchmark.test.ts` (4/4 passing): structured pre-flight errors and stance on `hopper.craft.json`, exact hash identity with `CraftObserver` on vs off, 3 m/s Lander Drop pass with bit-identical `.rcrd` replay (`0xbd338c2c5f1e33cd`), and 7 m/s rough-terrain failure attributed to leg parts. CLI output on `hopper.craft.json` at 3 m/s is ~180 tokens and reports per-part peak yield margins (89% on legs, 8% on tank).
