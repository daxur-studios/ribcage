---
type: EngineeringRecord
title: Surface loads and erosion
description: Evidence and decisions for Plan 030 - the surface load API asked for by a consuming game, compaction kept apart from removal, the erosion report, site restore and their numbers.
timestamp: 2026-12-13T00:00:00.000Z
plans: [/docs/plans/030_surface_loads_and_erosion.md]
tags: [ground, terrain, erosion, game-hooks, api]
---

# ER 030: Surface loads and erosion

Append-only. Newest section last.

## 2026-12-13 — API proposed

- **[finding]** A consuming game asked for a generic distributed surface load for its exhaust work. Its own plan's "Proposed Ribcage work" section asks for: position, footprint, normal and tangential force for one fixed step. The load must be deterministic and order-free. Overlapping loads must be combined before any threshold. Compaction and erosion must be separate, with removed material reported so the game can spawn bounded debris. Save, patch moves and face seams come later.
- **[finding]** Ribcage already has a 0.25 m deform grid on flat ground and a patch on a planet face (Plans 007 and 020). Soft contacts lower them with a commutative `min` stamp, capped at 0.05 m a step and at `max_depth`. Nothing removes material, nothing reports ground change, and no command writes patch heights back, so a site cannot be restored yet.
- **[finding]** Numbers on 2026-12-13: master ends at command 80, event 28, ABI 52 and package 0.17.0. The blast branch (Plan 022 phases 22.0 and 22.1) uses command 73 and ABI 51, which master already took (`CMD_REBASE` = 73, ABI 52), so it must renumber on merge. Its `EVENT_EXPLOSION` = 18 matches master. This plan's numbers (commands 82 to 85, event 29, wake reason 13) leave command 81 for the blast and are provisional.
- **[decision]** One load record: centre and force vector in the world frame, radius in whole millimetres in `a`. Reason: position (3) and force (3) fill the six numbers. Ribcage, not the game, splits the force against its own dented ground normal, which the game does not know exactly. An integer radius is exact everywhere.
- **[decision]** Per-vertex sums are integers (whole millipascals), so any order of loads gives bit-identical ground. A canonical sort before a float sum was the alternative; integers cost less and cannot be broken by a later change of order.
- **[decision]** A load's force is divided over the vertices it covers (`k · A_v`), not over `πr²`, so force is kept exactly and two half loads equal one full load up to one millipascal of rounding.
- **[decision]** Compaction reuses the contact stamp's footing law and its `min` and sink cap, so wheels and loads share one rule per vertex. Removal is a new per-vertex `removed` depth with a loose-depth floor; only removal is reported as mass. Reason: the game's rule that a pressed rut cannot supply flying stones.
- **[decision]** Scour stress adds magnitudes, `|T| + κ N`, so a straight-down jet (no net tangential force per share) still erodes, and opposed jets both scour. The tangential vector is summed separately, and only for the reported throw direction.
- **[decision]** The report is one row per 1 m tile and material (at most 1,024 tiles on a 128-vertex patch), not one row per load or per vertex. Reason: bounded, independent of how the game split its jets, and enough to place debris.
- **[decision]** Restore through two commands that write compaction and removed depths after a fresh patch is placed. This answers the game's open question about restoring changed cells after the patch moves. A whole-site save format is left to the game.
- **[assumption]** `MAX_ERODE_PER_STEP` 0.01 m, the starting erosion numbers per material in the plan, and the 0.5 ms budget for 432 loads of 2 m radius. They are checked in 30.5.
- **[decision]** Not implemented until the API is agreed (phase 30.0). Roadmap weights and percentages are unchanged until then; the milestone is proposed as 26.
