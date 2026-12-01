---
type: EngineeringRecord
title: Self-collision inside a craft
description: Evidence for Plan 016 (milestone 13) - damaged parts of one craft colliding with the rest of it, filters that keep seams quiet, and the cost.
timestamp: 2026-12-01T18:00:00.000Z
plans: [/docs/plans/016_self_collision.md]
tags: [milestone-13, collision, self-collision]
---

# ER 016: Self-collision inside a craft

Append-only. Newest section last.

## 2026-12-01

- **[action]** Design reviewed by seven models in [consensus C001](/docs/consensus/C001_session-review.md). All agreed on lazy activation, per-feature exclusion, and reuse of the different-vessel search inside the vessel's own island. The rest-overlap margin settles the disagreement over yes/no rest exclusions.
- **[finding]** The search's features are node spheres and beam capsules only, with no triangles (`core/src/collide.rs`). `pair_allowed` already drops shared-node pairs ("kept for self-collision later"). The touch pass, events, ghost pass and craft wake are keyed by vessel pair. Nodes carry no part id; the assembler knows each node's tree entry. The vessel split check runs after the solve (phase 5.10).
- **[action]** Plan 016 written as roadmap milestone 13 (weight 5): reproduce (16.0), part tag and filter spike (16.1), rest-overlap margin (16.2), activation (16.3), wrong-side guard (16.4), determinism and mechanisms (16.5), cost (16.6), page (16.7), wrap and demo (16.8). Phase weights total 100. Each phase names its builder: Opus for the core, Sonnet for scenes, measurements, page and demo, Haiku for re-records, ticks and indexes. No code changed.
- **[action]** Roadmap weights rebalanced to keep a total of 100 with milestone 13 at 5. The thirteen earlier weights were scaled to 95 by largest remainder (0:2, 1:9, 2:7, 3:8, 4:9, 5:11, 6:8, 7:8, 8:8, 9:6, 10:3, 11:8, 12:8). Overall progress now reads **87%** with milestones 12 and 13 at 0%.
