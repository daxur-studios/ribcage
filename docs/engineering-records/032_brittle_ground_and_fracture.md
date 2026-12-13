---
type: EngineeringRecord
title: Brittle ground and fracture
description: Evidence and decisions for Plan 032 - rock that cracks and craters, chunks and fines through the removed-material table, one deterministic shard cutter in the core, and solid objects that split in the main world.
timestamp: 2026-12-13T00:00:00.000Z
plans: [/docs/plans/032_brittle_ground_and_fracture.md]
tags: [ground, terrain, fracture, crater, debris]
---

# ER 032: Brittle ground and fracture

Append-only. Newest section last.

## 2026-12-13 — Plan proposed

- **[finding]** Before this plan the ground reacted in two ways: soft rows press down (Plan 007) and loose rows erode (Plan 030). Rock (row 0) never changes. Nothing lets the ground fracture.
- **[finding]** The fracture experiment (uncommitted at the time of writing) builds a separate world for each damaged site, with its own flat floor (`src/fracture.ts`). Its pieces can never meet a craft, the real ground or a planet. Its convex cutter (`src/split-solid.ts`) uses plain JavaScript floats, outside the core's determinism rules.
- **[decision]** The ground stays a height patch. Brittle ground is a third material reaction on the same patch (crater, rim, damage, chunks and fines), not a lattice of nodes and beams. Reason: a 32 m patch of rock as nodes would cost thousands of nodes, and only the loose pieces need to be bodies.
- **[decision]** Every piece lives in the main world, and one cutter moves into the core with deterministic maths and integer seeds. Rock chunks from the ground and shards of a thrown boulder use the same cutter.
- **[decision]** Removed rock goes through Plan 030's removed-material table, so one report covers exhaust and impacts. Chunks are a bounded share of it, and settled chunks fold back into `deposited` to bound the body count.
- **[decision]** Row 0 stays unbreakable bedrock, so committed recordings keep their hashes. Brittle rock is a new row with strength columns.
- **[decision]** The patch channels this plan needs (`deposited` for rims and settled debris, `damage` for cracked rock) went into Plan 030 before 30.2, so the patch and save format change once (ER 030, same date).
- **[assumption]** The crater law will be energy-based strength-regime scaling (crater volume proportional to impact energy over a specific crater energy). Its source and numbers are fixed in 32.0 before any tuning.
- **[decision]** Renumbered from 031 to 032 the same day: a parallel session proposed Plan 031, rigid solids, at the same time. Its convex-hull shapes on always-rigid bodies are what chunks and shards should be (solid faces, one contact feature each, instead of corner nodes with hollow faces), so this plan builds them as Plan 031 solids and falls back to corner-node segments only if 32.2 starts first.
- **[decision]** Superseded the same day: Plan 030's 30.2 to 30.7 had already finished on their branch (ABI 54, package 0.19.4) without the two channels, so the amendment was taken back out of Plan 030 and 32.3 adds `deposited` and `damage` itself, with one ABI and save bump. Plan 032 went on the roadmap as milestone 28, weight 6, after milestone 27 (rigid solids), whose convex hulls it needs.
