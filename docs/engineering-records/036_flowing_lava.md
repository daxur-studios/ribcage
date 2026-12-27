---
type: EngineeringRecord
title: Flowing lava
description: Evidence and decisions for Plan 036 - lava as a second liquid on the flowing water solver, volcanoes, sleeping lava rivers, and how cooling and craft damage join Plan 035.
timestamp: 2026-12-17T00:00:00.000Z
plans: [/docs/plans/036_flowing_lava.md]
tags: [lava, volcano, fluid, rivers, heat, open-world, performance]
---

# ER 036: Flowing lava

Append-only. Newest section last.

## 2026-12-17 — Plan proposed

- **[decision]** The owner wants lava prioritised, sharing both the flowing water and the heat work, with a volcano feeding rivers that can flow permanently in a large open world. Plan 035 had flowing lava as North Star; it moves here as near-term work.
- **[finding]** Read ER 033, `core/experiments/valley.rs` and the unmerged river sections branch. The virtual pipes solver keeps a flow per cell face, so lava needs a drag term, a yield test and a liquid row rather than a new solver. No code changed, no tests run.
- **[finding]** Sleep is what makes permanent lava affordable. ER 033 on that branch records a 2,048 m steady river at 4.593 ms per 30 Hz update running and under 0.002 ms asleep.
- **[finding]** Worked speed on a 10% slope for density 2,700 kg/m³, mean speed `ρ g h² s / 3μ`, and the step limit of a plain explicit update at 1 m cells, `dx² · 3μ / (4 ρ g h³)`. Laminar sums, so the fastest rows overstate the speed.

| Thickness (Pa·s) | Depth (m) | Speed (m/s) | Step limit (s) |
| ---: | ---: | ---: | ---: |
| 1,000 | 0.5 | 0.22 | 0.23 |
| 1,000 | 1 | 0.88 | 0.028 |
| 1,000 | 2 | 3.5 | 0.004 |
| 10,000 | 1 | 0.09 | 0.28 |
| 10,000 | 2 | 0.35 | 0.035 |

- **[finding]** So slow updates suit thick or shallow lava only. Deep runny lava passes the 30 Hz step limit, and 36.1 must show whether drag inside the update plus the solver's outflow cap holds it, or whether it needs coarser cells.
- **[finding]** A yield strength of 2,000 Pa stops a flow on a 10% slope at about 0.76 m deep (`τ / ρ g s`).
- **[decision]** Lava starts without heat. Cooling needs a temperature in the flow grid, which does not depend on Plan 035's node temperatures; only melting craft does.
- **[question]** Liquid numbers are from general knowledge, for feel, and not sourced.

## 2026-12-17 — Review against the connected river experiment

- **[finding]** In the connected river experiment, `River.tick` requires the original supply to sleep and a sleeping section returns that fixed supply. The outlet also assumes water's normal depth. A closed vent, a different steady rate or stopped lava on a slope needs a different equilibrium. The six-second surge alone cannot test this.
- **[finding]** The 2,048 m water trial saved 53% over a single flood and skipped 58% of section updates. It retained 2.38 m³ above baseline versus 0.85 m³ always running. Every grid remained allocated. This motivates separate checks for repeated cycles, memory and wake cost. It gives no lava timing.
- **[decision]** Learn each section's balanced throughflow, including zero. Account for signed differences until applied. Use scheduled simulation ticks for source changes, even off screen. Test a sustained high flow, return to background, full shutoff, a closed basin and restart before integration into the World.
- **[decision]** Keep the water calculation intact and compare lava on the same slope. The earlier step estimate describes a different, explicit approximation. Check actual pipe stability and front travel against shorter steps before reducing update frequency.
- **[decision]** Store one liquid in ordinary cells. Resolve competing transfers only at contact, first with a closed boundary and later with a local reaction agreed with the heat work. Avoid paying for a second grid on an entire planet. Preserve both materials and count rock and vapour separately.
- **[decision]** Separate unloading steady sections from routing distant changes. Measure both before extending to planetary networks. A deferred change needs a due tick even if no player visits.
- **[verification]** Checked the plan and record links, roadmap reference, both index entries and their checksums. Preserved unrelated index rows. Planning only, no engine tests or lava measurements.

## 2026-12-17 — 36.1, first valley comparison

- **[decision]** At `web/valley.html?liquids`, run three independent 128 × 128 m pours on one 30 Hz clock. Switch with 1–3, scrub or change the breach. Use the water pipe calculation for the control. On lava faces remove yield loss from the magnitude of the pressure impulse plus prior discharge and divide by `1 + 3 μ Δt / (ρ h²)`. Keep the donor limit and sealed walls. The bright streaks follow current. There is no heat transfer or mixing in this trial.
- **[trial]** Both lava presets use 2,700 kg/m³. At 2,500 Pa·s and 450 Pa the runny front outran water at 10 s, 48 m against 44 m. Choose 9,000 Pa·s and 1,100 Pa for runny lava, 45,000 Pa·s and 3,200 Pa for thick lava. These are gameplay settings. Compare the farthest 2 cm front from the dam, maximum downstream depth, volume-weighted speed and remaining reservoir. The comparison measures each solver separately. All three share drawing time in the page FPS.
- **[result]** Centre breach, 10 m wide. At 10 s water reached 44 m, runny lava 29 m and thick lava 14 m. At 30 s the fronts were 75, 54 and 23 m. The 120 Hz lava trials reached the same distances as 30 Hz at both times.
- **[verification]** WebAssembly, web build and type check passed. The test matrix, browser checks and timings are pending. Reproduce with `node --test test/valley*.test.ts` and, separately in an isolated timing slot, `node scripts/valley-cost.mjs --liquids` after the web build. The experiment leaves the shipped World and package ABI unchanged.

## 2026-12-18 — 36.1, solver timings and review

- **[timing]** Exclusive queue slot, 95% mean system CPU use. After a warm-up per liquid, rotate starting order over three 30 s runs, 2,700 timed updates per liquid. Same 128 × 128 grid and 10 m centre breach. No drawing, replay snapshots, debris or heat. Use the command above after building the page.

| Liquid | Mean ms/update | p95 ms/update | Range of run means in ms | Volume past dam at 30 s |
| --- | ---: | ---: | ---: | ---: |
| Water | 0.616 | 0.831 | 0.579–0.686 | 6,344 m³ |
| Runny lava | 0.624 | 0.871 | 0.588–0.643 | 4,435 m³ |
| Thick lava | 0.524 | 0.696 | 0.499–0.546 | 1,536 m³ |

- **[finding]** Runny lava averaged 1.3% above water, within the variation between runs. Thick lava averaged 15% below water while covering less ground. This measures the cost of these pours. A fully flooded map could give different results. Each run reproduced its 10 s and 30 s front positions. Absolute final volume drift stayed below 0.0011 m³.
- **[review]** The switchable valley preview was accepted. The benchmark finished before the verification process stopped. Resume the remaining tests and narrated capture separately.

- **[verification]** 36.1 complete. All 23 tests in the valley, liquid, river and village suites passed, including the pre-change water hash, yield and restart, balance and 15–120 Hz sweeps. Keep 30 Hz. Runny lava's peak sampled depth fell from 5.16 m at 30 Hz to 4.56 m at 15 Hz despite equal final reach. Desktop and phone browser checks passed. The narrated 25 s comparison passed audio and frame checks. Local only, regenerate with the staged explainer for `liquids`.

## 2026-12-26 — Lava in the packaged flow

- **[decision]** `FlowWater` takes an optional `lava` material, with the two 36.1 presets exported as `RUNNY_LAVA` and `THICK_LAVA`, so a consuming game can pour lava with the same solver. A source is the vent. No scheduled eruptions, sleep, heat or craft contact yet, so 36.2 stays open.
- **[verification]** `test/flow-water.test.ts`, 6 pass, and `pnpm typecheck`.
