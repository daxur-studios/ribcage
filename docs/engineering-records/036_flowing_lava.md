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
