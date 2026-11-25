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

## 2026-11-25 (10.0, scenarios and oracle)

- **[done]** **10.0.** `test/separation/{lattice,oracle,scenarios}.ts` and `test/separation-scenarios.test.ts` (9 tests, about 15 s): S1 to S7 as lattices through the page's `PanelBuilder` and `FxRig`, with the closed forms and the rigid-fit oracle checked against the core's positions. Layer on twice and layer off give one hash per scenario; no core or renderer file changed.
- **[finding]** **The core splits vessels only in a world with segments.** `vessel_after_solve` returns at once when there are no segments (and no collide data), so a bare lattice never reports a second vessel however far the pieces fly. Every scenario therefore has one root segment holding all nodes (S4 has two, split at the cut, so its seam opens); the page's craft always has segments, so this is the page's case. A cut inside one segment is the 9.11 vessel path.
- **[finding]** **Motion and gravity.** The core runs 24 substeps a step and gravity cannot be switched off, so every free node gets `m g` upward each step and the pull `m a` on top; a driven rigid piece then sits at `a h^2 (n^2 / 2 + n / 48)`, `n` the steps driven. Measured against the core: zero drift before the cut, and error 2.6e-10 m at step 120 (1e-9 through the plan's checkpoints), growing with the square of the steps driven to 8e-9 m at step 300 (f64 rounding in the velocity); the tests follow that curve. Gap at 120, 180, 300 is 0.5, 2.0, 8.0 m (plus the 1/48 term, 1.5 mm at 300).
- **[decision]** **Lattice shifted a quarter metre in x** (nodes at 0.25 + 0.5 i, bar 24 x 3 x 3 nodes of 0.5 m, slab 24 x 9 x 2), so the cuts at x = 4, 6, 8 fall between node planes and break one layer of 33 beams (bar) or 68 (slab); the skin quads of that layer straddle the cut as they do on a real break. A cut on a node plane would split no quad.
- **[decision]** **S3's thread** is a seeded axis beam of the cut layer away from the slab's border rows, soft (compliance 1, so it carries no load: pieces follow the closed form to 2e-4 m, rigid to 7e-7) and broken by command at step 150. S4 is the slab with two segments split at the cut, so the seam opens at step 60.
- **[decision]** **Adaptations of S5, S6 and S7 within the plan's intent.** S5: the far end pushed up by 1.2 kN a node, ramped over 60 steps (tip deflection 0.06 to 0.08 m, rigid-fit residual 1e-2). S6: S5 until step 120 (identical positions), cut at x = 3, then the load is released and the far piece pulled out at 0.5 m/s^2 so the pieces separate (2.5 m apart at step 300). S7: the two halves pulled apart as in S1 and the far half given a tangential force about the bar axis for 30 steps (0.4 rad/s^2), then released: rigid to 5e-8 m, turning 0.85 rad by step 300, the angle matching the closed form to 2%.
- **[verified]** `node --test test/separation-scenarios.test.ts` and `pnpm typecheck` pass; each scenario's hash is the same with the layer on twice and off.

