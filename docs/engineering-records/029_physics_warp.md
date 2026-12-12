---
type: EngineeringRecord
title: Physics warp
description: Evidence and decisions for Plan 029 - step-cost ceilings per kind of craft, warp on the craft page, the host warp policy and burns on rails.
timestamp: 2026-12-12T18:00:00.000Z
plans: [/docs/plans/029_physics_warp.md]
tags: [milestone-25, warp, performance, rails]
---

# ER 029: Physics warp

Append-only. Newest section last.

## 2026-12-12 — Milestone added

- **[decision]** Added with the owner as milestone 25, weight 3, after milestone 17. Total weight goes from 126 to 129 and the overall score from 73% to 71%. Reason: the owner wants warp above 2× for long burns, with a ceiling that differs by situation. Nothing measured or allowed it.
- **[decision]**
  - Physics warp is more ordinary 1/60 s steps per frame, never a longer step, so a warped run hashes the same as 1×.
  - Situation caps (ground, thick air) are a host policy, because they only shape play.
  - A long burn in vacuum goes on rails as one rigid body.
