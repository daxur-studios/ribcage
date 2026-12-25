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

## 2026-12-24 · Live trial & telemetry refinements

- **Live trial.** A fresh agent (no access to ribcage source) iterated on `hopper.craft.json` against `scripts/bench-lander.ts` at 5 m/s over 5 runs, moving from the failing 4,600 kg baseline (37 broken beams, 95.5° tilt on rough terrain) to a passing 775 kg lander (0 broken beams, max 0.8° tilt across all three spots, hash `0x3448e462b5f0e602`).
- **Four gaps fixed from the trial:**
  1. **Payload floor:** `LanderDropOptions.requiredParts` now defaults to `{ type: 'pod', minMassKg: 1200 }` (`--min-pod-mass` on the CLI) so agents cannot game mass by shrinking the payload.
  2. **Break margin alongside yield:** `formatReportMarkdown` now reports `peak X% yield / Y% break`, which matters for ductile crush bays that yield intentionally.
  3. **Multi-part pre-flight & schema discovery:** `inspectCraft` now evaluates every part independently on failure (returning all `partErrors` plus `validParts` and `substepBottleneck`), shows `substeps N/24` on passing runs, and `describePartTypes()` / `--describe-parts` exposes `PartContract` limits directly.
  4. **Per-spot hashes:** Every spot line in `formatLanderBenchmarkMarkdown` now prints its state hash.
- **Visual demo & updated live trial (2026-12-24):** Ran a fresh agent trial against the updated Lander Drop (5 m/s, 1,200 kg pod floor, `--describe-parts`). The agent converged in 5 attempts from the 4,600 kg baseline crash (37 broken beams, 95.5° tilt) through two pre-flight rejections (invalid leg geometry and a 31/24 substep steel engine) and one soft-leg failure (22 broken beams) to a clean 2,650 kg pass (0 broken, 1.9° max tilt, 19/24 substeps). Added an interactive split-screen demo page (`web/agent-bench.html`, `web/agent-bench.ts`, `web/agent-bench-data.json`) and stepped explainer recipe (`scripts/explainers/agent-bench.demo.mjs`, `scripts/explainers/shorts/agent-bench.mjs`) to replay the 5-turn loop in 3D alongside the agent reasoning and Markdown telemetry.
