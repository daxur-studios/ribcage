---
type: Plan
title: Agent benchmarks
description: Token-efficient structural telemetry, part-attributed failure reports, and headless benchmark harnesses for AI agents designing, building and operating craft in ribcage.
timestamp: 2026-12-24T00:00:00Z
status: active
record: /docs/engineering-records/042_agent_benchmarks.md
tags: [agents, benchmarks, telemetry, api]
---

# Plan 042: Agent benchmarks

**TL;DR.** Make ribcage easy for AI agents to use as a deterministic physics benchmark without touching the Rust core or changing any state hash. Start with a **design & build** slice: a read-only TypeScript report module that maps raw events and beam strains back to part IDs, plus a headless Lander Drop benchmark runner that takes a craft file and returns a compact Markdown or JSON report and an optional `.rcrd` replay. Record: [ER 042](/docs/engineering-records/042_agent_benchmarks.md).

## Why

- **Headless, deterministic, fast.** Ribcage already runs headlessly in Node/WASM with bit-exact hashes, instant `world.save()` / `world.load()` snapshots, `.rcrd` replays, 35 typed events and validated JSON craft files.
- **What agents lack today.** Raw `positions()`, `beamStrains()` and 60 Hz event streams burn context tokens and report beam/node indices rather than part names (`leg0`, `tank`). An agent redesigning a failing craft needs part-named failure causes, peak strain margins on passing runs, and pre-flight stance feedback (`poseOf`).

## Phases

- [x] **42.1 Part-attributed report module (`src/agent-report.ts`).** Read-only TypeScript layer over `Craft`, `poseOf`, `EventStream` and `world.beamStrains()`:
  - Pre-flight check: total mass, part count, `partBudget`, and `poseOf` stance (centre of mass, clearance, lowest parts, tip-over margin), or structured validation refusal.
  - Step observer: tracks per-part yield/break counts (split by internal vs seam beams), peak compression/tension strain, peak strain ratio against yield and break limits, vessel splits, impacts and freezes.
  - Coalesced timeline and compact Markdown formatter (~200–400 tokens per run).
  - Zero changes to `core/`; state hashes unchanged.
- [x] **42.2 Lander Drop benchmark (`src/benchmarks/lander-drop.ts`, `scripts/bench-lander.ts`).** Headless starter benchmark taking any `craft.json`:
  - Runs a deterministic drop suite (flat pad + rough terrain spots at a target touchdown speed, default 5 m/s or configurable) with optional `.rcrd` replay output.
  - Evaluates clear pass/fail checks: valid craft, upright stance at spawn, zero broken beams, zero freezes, stays upright (`tilt <= maxTiltDeg`), settles at rest, and stays within mass budget.
  - Scores passing designs by lowest total mass (kg) and prints the compact Markdown or JSON report.
- [ ] **42.3 Additional design & build tasks.** Reuse `agent-report.ts` for bridge/truss span, tower stability and fuelled rocket hop challenges.
- [ ] **42.4 Embodied control loop (after Plan 031 queries).** Event-driven "step until horizon or trigger event" runner and compact spatial sensor digest (ray casts and overlaps) for characters, rovers and drones.

## Rules

- **Core untouched.** Everything in phases 42.1–42.3 lives in TypeScript; no ABI bump and no hash change.
- **One truth.** Part-to-beam attribution reads `Craft.beams[i].part` and `Craft.tree` directly, and strain limits come from `resolveBeam`.
- **Reproducible scoring.** Every benchmark run reports its final `stateHash` and can emit a `.rcrd` recording that replays bit-identically in Node or the browser.
