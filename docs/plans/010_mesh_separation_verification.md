---
type: Plan
title: Mesh separation verification
description: A controlled, closed-form test family (bars and slabs cut and pulled apart) with invariants measured on what the shader draws, so a face stretched across the gap between separated pieces is reproduced, measured and caught by a test before any renderer fix.
timestamp: 2026-11-25T12:00:00.000Z
status: active
record: /docs/engineering-records/010_mesh_separation_verification.md
tags: [visual, tear, skin, verification, headless, follow-up-9]
---

# Plan 010: Mesh separation verification

This plan began as planning only (phases 10.0 to 10.3 change no renderer code): it made the bug reproducible and measurable so the fix had a test that failed first. Phase 10.3b is that fix, kept in this plan because its tests are this plan's.

**The bug.** Rendered faces (panels skinned to the node lattice, torn by `src/effects/tear.ts`, bound by `src/skin.ts`, fed by `src/fx-rig.ts`, drawn by `web/stage3d.ts`) still look stretched across the gap between physically separated pieces on the craft page, after 9.11 and 9.12 passed their tests.

## Why the earlier tests missed it

| Gap in 9.11 / 9.12 tests | Effect |
| --- | --- |
| Asserted "no triangle bound to nodes of two vessels" (a binding fact), not "no triangle drawn across a gap" | Binding can be clean while the drawn face is long |
| Vessels are connectivity components, so a thread of surviving beams keeps one vessel while the pieces are far apart | Such faces are never rebound, and `#hideTorn` only checks rebound faces (score above 0), so nobody checks them (hypothesis, tested in 10.3) |
| Edge slack 1 m on 3x rest, sampled every 10 steps, measured with the f64 `skinMesh` over step positions | A short-lived or sub-metre sliver passes; the page draws the f32 shader path over lerped positions |
| Area checks (within 10% of uncut) | Blind to slivers; "uncut" is itself stretched |
| Plane wing-break scene at the far follow camera | Hard to measure, a tiny speck on screen, and the old and new screenshots differ in step and camera |
| Hidden triangles are excluded from every measure | A rule that hides too much passes |
| The live GPU path was never checked | Page-only behaviour is unproven |

## Settled before building

- **Scenarios are lattices, not the plane.** A slab or bar of nodes at 0.5 m spacing (axis beams plus face diagonals), one closed outer surface bound with `bindMesh` through the page's `PanelBuilder` and `FxRig`, so the path under test is the page's path.
- **Known motion.** There is no velocity command, so a piece moves under the same `addForce` on every node each step (`m * a`, plus `m * g` upward if the core has no gravity switch; checked in 10.0). A rigid piece then sits at `x0 + 0.5 a tau^2` with `tau = (step - t0) / 60`. Pull `a = 0.5 m/s^2` per piece, so the gap is `a tau^2`: 0.5 m at step 120, 2 m at 180, 8 m at 300.
- **Known cut.** `breakBeam` on a listed set of beams at step `t0 = 60`; the cut location and the set are inputs, never discovered.
- **Oracle without the binding.** Rest geometry gives, per piece, a best rigid fit (Kabsch) of its nodes' current positions. A drawn corner is expected at `R_piece * p_rest + t_piece` for the piece its rest position lies in. In translation scenarios this equals the closed form; in bent and twisted ones it needs no closed form. The oracle reads nodes and beams only, so it survives any change of how faces are bound.
- **Data path.** Every measure shades each corner with `shadeVertexF32` over `packNodeTexture` of the page's own `rig.tearAttributes()` output, at lerp alpha 0, 0.5 and 1 (the page uploads lerped `drawn` positions). No test-only binding, no `skinMesh`.
- **A failing test is the deliverable.** If the bug is real the tests fail on today's code. They are committed as `todo` with the measured numbers in the record, and become required when the fix lands.

## Scenarios

All use `t0 = 60`, checkpoints at steps 59, 61, 75, 90, 120, 180, 300, and each is replayed twice and once with the layer off (all hashes must match; the wall of 9.0).

| id | Lattice | Cut | Motion | Closed-form expectation |
| --- | --- | --- | --- | --- |
| S1 | bar 12 x 1 x 1 m | all beams across x = 6 | ends pulled apart | two pieces at `x0 +/- 0.5 a tau^2`, gap `a tau^2` centred on x = 6 |
| S2 | bar 12 x 1 x 1 m | clean cut at x = 4 and x = 8 | ends out, middle still | three pieces, two gaps of `0.5 a tau^2` each |
| S3 | slab 12 x 4 x 0.5 m | ragged: a seeded 90% of beams across the cut, one surviving thread, thread broken by command at step 150 | ends pulled apart | one vessel until 150, two after; faces over the gap must not exist beyond the thread's support |
| S4 | slab, seam variant | cut exactly along a segment seam so the seam opens | as S1 | the 9.2 path (seam opens) and the vessel path (9.11) both agree with S1's numbers |
| S5 | bar, one end clamped (`setInvMass 0`) | none | far end pushed sideways | bent but unbroken: control, no violations, nothing hidden |
| S6 | bar | clean cut at the bend of S5 at step 120 | as S5 | bent pieces separating |
| S7 | bar | clean cut mid-length | one half twisted by a tangential force per node, then released | twisted pieces separating, expectation from the rigid fit |

S3 gets its seed from `0x5EED0010 + scenario index` through a small integer generator, and the break order is sorted by beam index, so a replay is bit for bit.

## Invariants (all computed from drawn f32 positions, on non-hidden triangles unless stated)

1. **I1 Edge ratio.** Every edge of a drawn triangle whose three rest corners lie in one piece and whose nodes' beams are unbroken is at most `1.5 x` its rest edge. A hidden triangle is excluded from I1 only, never from I3.
2. **I2 One piece per face.** The three drawn corners of every triangle each lie within `eps = 0.15 m` of the oracle position of the same piece. A corner far from every piece's oracle is a failure of its own kind (extrapolation).
3. **I3 Accounting.** Total triangles = visible + hidden + `0 lost`. Hidden triangles are at most the rest triangles whose corners straddle the cut plus one ring; a hidden count above that fails (a rule that hides everything must not pass).
4. **I4 Area per piece.** Drawn area of each piece is within 5% of its rest surface area and at most 101% of it; the surface that only the cut exposes is excluded and reported separately.
5. **I5 Gap check.** The empty region between pieces is known in closed form (S1, S2) or as the part of the cut slab farther than `R = 0.4 x gap` from any unbroken beam (S3). Clip each drawn triangle against it, shrunk by 1 cm: the area inside is at most 1e-6 m^2, and the largest drawn triangle's longest edge on the gap axis is at most `1.5 x` its rest edge.
6. **I6 Support.** Sample each drawn triangle at its corners, edge midpoints and centroid; each sample is within `R` of an unbroken beam segment or of its piece's surface. A surviving thread supports faces only within `R`.
7. **I7 Page path.** I1 to I6 hold at alpha 0, 0.5 and 1, and the f32 and f64 corner positions differ by under 1e-3 m.

**Diagnostic, not an assertion:** every violating triangle is classified (one vessel, two vessels, one vessel with a torn tetrahedron, hidden, extrapolated with weight sum above 3, lerp-only) with counts in the record, so the fix chooses a cause with numbers.

## Negative controls (no checkout of old commits)

- **Sensitivity gate.** A scenario is admitted only if the same data with the layer off (the uncut binding, known stretched) fails I1, I2 and I5. A scenario that cannot fail is dropped.
- **Fixtures.** Hand-built attribute sets, made without the engine: one plate bound across the cut, one corner thrown to weight sum 20, one thread-spanning sliver, one hidden-everything set. Each invariant has a fixture that must make exactly it fail, and a good fixture (a whole bar) that must pass all.
- **Knobs.** The two numbers 9.12 added, `MAX_WEIGHT_SUM` and `STRETCH_HIDE`, become test-only constructor options on `TearMesh` (defaults unchanged, hashes unchanged): `Infinity` and "no hiding" reproduce the 9.11 behaviour in the current tree. Seam-only (9.2) is the same with the vessel read withheld. The layer off is uncut.
- Each control is a test that expects the failure and names the invariant.

## Headless render check

- A small software rasteriser in the test folder draws the drawn triangles (same f32 corners) orthographically side-on and from an oblique view to a 640 x 320 mask, and writes a PNG with Node's `zlib` into the gitignored `artifacts/separation/`. The truth mask is the union of rest triangles moved by their piece's rigid fit.
- **Long-face detector.** In the columns of the gap, the drawn mask has no pixels in rows where truth has none (XOR at most 0.1% of the image), and no connected drawn component bridges two pieces' truth masks. Run on the controls too: the detector must fail on the layer-off render.
- **Cross-check in a real browser.** The existing headless browser harness (software GL, as in `test/effects-browser.test.ts`) renders the page scene at the same steps; the pixels in the projected gap box are counted against the background. This also covers the live GPU path's shader, which a Node test cannot.

## What the owner looks at

**S1 (clean cut, bar pulled apart) on the craft page, orthographic side camera, steps 120, 180 and 300.** Expected: two solid bar halves with flat ends at the cut and a clear empty gap widening from 0.5 m to 2 m to 8 m, nothing drawn inside it. A face fanning over the gap, a spike or a stretched sliver is the bug. Then **S3 (ragged)**: one thin thread bridges the gap until step 150 and then nothing. Control **S5** must look like a smooth bent bar with no holes.

## Phases

| Phase | What | Done |
| --- | --- | --- |
| 10.0 | Scenario builder for S1 to S7 on the page's rig; confirm gravity handling, the rigid-fit oracle and the closed forms against the core's positions to 1e-9 | [x] |
| 10.1 | Invariant library I1 to I7 on `shadeVertexF32` over `tearAttributes()`, with the cause classifier | [x] |
| 10.2 | Fixtures and the knob options; sensitivity gate; every control fails as named | [x] |
| 10.3 | Run on the current tree; record the numbers; commit the failing invariants as `todo`; settle the thread hypothesis | [x] |
| 10.3b | The renderer fix: no face drawn across the gap (stretch rule on every frame: a face on a broken beam whose ends have parted, from its pre-cut binding, and a rebound face, from its own; beam flags read from the page; score array sized at construction; the plane test's area floor lowered because the faces over a break are now hidden); the `todo` invariants become required and pass, the pinned failing set is deleted | [x] |
| 10.3c | The page check: the WebGPU page at step 600 of the hard pull showed fewer pieces with effects on. Measured, not guessed: the page camera fitted from the screenshots and a software render of the page path match both views, so nothing is culled or left unbound (the panel mesh is not frustum culled, `rebindPanels` uploads every copy). The two "pieces" that effects off draws are the long faces stretched across the body-tail break, which 10.3b hides; the real tail and nose are 180 m and 254 m from that camera, specks of 12 by 7 px and 1 px. One real loss found on the way: the five-node nose pod drew a quarter of its own faces, because no tetrahedron near its skin fits under the weight-sum cap, so they hung on the body and were hidden. Fix: a face whose corners all lie nearest nodes of one piece is rebound to that piece first, with a weight sum up to `HOME_WEIGHT_SUM` (8), and hidden only by the per-frame stretch rule. A per-piece test on the page path (each piece draws at least 80% of its own faces, none away from its nodes) fails on 10.3b (nose 0.10 of 0.40 m^2) and passes now | [x] |
| 10.4 | Software rasteriser, silhouette test, long-face detector, PNGs in `artifacts/separation/` (`test/separation/raster.ts`, `test/separation-raster.test.ts`): passes on the page's rig for S1 to S4, S6, S7 side-on and oblique; fails on the layer-off control and on a hand-built plate; S5 draws the same mask with the layer on and off | [x] |
| 10.5 | Page scene for S1, S3, S5 (`web/separation.html`, `web/separation3d.ts`) and a headless-browser pixel cross-check (`test/separation-browser.test.ts`): layer on draws 0 px in the projected gap box, layer off fills it; S5 draws the same picture on and off; pictures in `artifacts/separation/page/` for the owner's look | [x] |
| 10.6 | Hand-over (below): what the checks now guard; 9.12's plane test is kept as a regression | [x] |

## Test and done-when

`pnpm test` runs 10.1 to 10.4 headless in under a minute with no GPU; the browser cross-check (10.5) runs in headless software GL and skips without a browser or a built page. `cargo test` is unaffected and no hash changes (the page-path and layer-off hashes are part of every scenario). Done when the failing invariants (or a recorded proof that none fail) are in the record with numbers per scenario and step, every negative control fails as expected, the S1 render shows the bug or its absence in a PNG, and the owner has seen S1 and S3 on screen.

## Hand-over (10.6)

**What guards the fix now.** Nothing from the original failing set is left: 10.3b made them required and they pass.

- **I1 to I7** (`test/separation-invariants.test.ts`, `test/separation-current.test.ts`): on every scenario and step, no drawn face is stretched past 1.5 x its rest edge, no face spans two pieces, no triangle is lost, the gap holds no drawn area, thread-supported faces stay within reach of a beam, and the same holds at lerp alpha 0, 0.5 and 1 on the f32 shader path.
- **Negative controls** (`test/separation-controls.test.ts`): each invariant has a fixture that must fail exactly it, and the layer-off render must fail I1, I2 and I5. A change that makes the invariants blind fails these.
- **Raster detector** (`test/separation-raster.test.ts`): silhouette against a rigid-fit truth, side-on and oblique, so a long face that the numeric invariants somehow miss still shows up as pixels in the gap. It fails on the layer-off control and on a hand-built plate.
- **Page pixel count** (`test/separation-browser.test.ts`): the live skinning shader in a real browser draws nothing in the projected gap box for S1 and S3, and draws the same picture with and without the layer for S5.
- **Kept regression:** 9.12's plane test, the hard pull in `test/tear-vessels.test.ts` (with 10.3c's per-piece check, each piece draws at least 80% of its own faces). It is the only check on a real craft rather than a lattice, so it stays even though the scenario tests are stricter.

**If a check fails after a renderer change.** Run `node --test test/separation-*.test.ts`; the failure names the scenario, the step and the invariant. For a picture, run the raster test and open `artifacts/separation/raster/`, or run the browser test and open `artifacts/separation/page/` (both gitignored, regenerated on each run).

**Follow-ups, not part of this plan.**

- About 14 m^2 of the plane's body faces are hidden by the stretch rule where the body bent (10.3c); they may read as holes up close.
- The browser plane hard-pull test ("page did not print a hash") fails now and then in a loaded full run, with older tear code too; an environment follow-up. The separation browser test is also software GL and can stall under load, so it retries once and is best run alone.
- The browser scenes cover S1, S3 and S5; S2, S4, S6 and S7 are covered by the Node invariants and the raster detector only.
