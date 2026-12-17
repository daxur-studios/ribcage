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
