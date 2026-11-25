---
type: EngineeringRecord
title: Mesh separation verification
description: Findings and decisions for the test plan that reproduces and measures faces stretched across separated pieces.
timestamp: 2026-11-25T12:00:00.000Z
plans: [/docs/plans/010_mesh_separation_verification.md]
tags: [visual, tear, skin, verification, headless, follow-up-9]
---

# ER 010: Mesh separation verification

Entries start with the plan's phases (10.0 onward). The scenarios, invariants and controls are in [Plan 010](/docs/plans/010_mesh_separation_verification.md).

## 2026-11-25 (planning)

- **[decision]** **Planning only, no renderer change.** The owner still sees long faces after 9.11 and 9.12 passed. Plan 010 builds the measuring tool first; the fix is a separate plan that starts from its failing invariants.
- **[decision]** **Test the drawn result, not the binding.** The oracle is a per-piece rigid fit of the node positions applied to each face corner's rest position, and every measure shades corners with `shadeVertexF32` over the page's `tearAttributes()` at lerp alpha 0, 0.5 and 1. It survives any change in how faces are bound.
- **[decision]** **Controlled lattices, closed forms.** Bars and slabs cut with `breakBeam` at a known step and pulled by the same force on every node (rigid translation `x0 + 0.5 a tau^2`); one, two and three pieces, a clean and a ragged cut with a surviving thread, a bent control, a bent cut and a twisted cut.
- **[decision]** **Negative controls without checkout.** A sensitivity gate (the layer-off, uncut binding must fail the scenario), synthetic attribute fixtures, and test-only options for `MAX_WEIGHT_SUM` and `STRETCH_HIDE` (defaults unchanged) that reproduce 9.11 in the current tree.
- **[finding]** **Why 9.11 and 9.12 missed it** (from reading `test/tear-vessels.test.ts`, `src/effects/tear.ts` and the earlier context brief): the test asserted no face bound across two vessels, which is a binding fact; edge slack was 1 m on 3x rest, sampled every 10 steps in f64 over step positions, not the f32 shader over the lerped positions the page draws; area checks cannot see slivers; hidden faces were excluded from every measure; the plane at the far camera is not comparable with earlier screenshots; and the live GPU path was never checked.
- **[finding]** **Hypothesis, unproven.** A thread of surviving beams keeps two far-apart pieces in one vessel, so a face spanning them is never rebound (vessel rule) and never stretch-checked (`#hideTorn` looks only at rebound faces). Scenario S3 is built to test this; 10.3 settles it.
- **[verified]** Nothing run. The plan is read-only reasoning over the code; no test, hash or source changed.
