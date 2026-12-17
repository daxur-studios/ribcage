---
type: EngineeringRecord
title: Heat and fire
description: Evidence and decisions for Plan 035 - node temperatures, hot strength, re-entry heating, heat shields, cook-off and fire, and how each uses a system that already exists.
timestamp: 2026-12-16T00:00:00.000Z
plans: [/docs/plans/035_heat_and_fire.md]
tags: [heat, re-entry, fire, melting, materials, aerodynamics]
---

# ER 035: Heat and fire

Append-only. Newest section last.

## 2026-12-16 — Plan proposed

- **[action]** Read the failure, aerodynamics, hull, fuel, explosion, estimate, sleep and park code, and the notes that set heat aside (Plans 006, 009, 019, 022, 030, ER 034). Wrote Plan 035. No engine code changed, no tests run. Number 034 is taken twice, by shared air here and by a plan on an unmerged branch, so this takes 035.
- **[finding]** The core has no temperature anywhere. The only fire is the town experiment's rule (`src/fracture.ts`): every 18 ticks a burning timber lights timber it touches. It has no temperature, and runs in that experiment's own worlds.
- **[decision]** Weaken through `yield_strain`. The solver already caps a yielding beam's force and lets its rest length flow, and `failure.rs` breaks it at total strain. A hot share on yield gives sag, then failure, with no new damage model. Carbon never yields, so its share goes on `break_strain`.
- **[finding]** The estimate and sleep read `yield_strain` straight from the world, apart from the copy in the island buffer. Both must see hot strength, or a rigid craft would never notice it had weakened.
- **[decision]** One temperature per node, not per part or per beam. Nodes already own mass and join beams, so conduction and shared joints come free. A part-wide temperature could not burn through on one side.
- **[decision]** Heat per face, not per aero element. Aero elements are strips, stations and plates placed for drag and lift. Hull triangles cover the skin and have an outward side.
- **[rejected]** Softening stiffness too (changes solver behaviour, little to see). Heat expansion (steel gives about 1% at 800 K of heating, and the stiffness scale of 0.1 would understate its force tenfold).
- **[finding]** Worked entry, a throwaway point-mass calculation outside the repository: exponential air (1.225 kg/m³, 8,500 m), mass over drag area 350 kg/m², stagnation convection `1.74e-4 · sqrt(density / nose radius) · speed³`, emissivity 0.85. Balance temperature is where radiation alone matches the peak. An estimate of size, not a check of the engine.

| World radius, entry speed, angle | Nose radius (m) | Peak heat (kW/m²) | Balance (K) | Peak load (g) |
| --- | ---: | ---: | ---: | ---: |
| 6,371 km, 7.8 km/s, 1.5° | 2 | 810 | 2,020 | 7.7 |
| 6,371 km, 7.8 km/s, 1.5° | 0.1 | 3,620 | 2,940 | 7.7 |
| 1,000 km, 3.05 km/s, 2° | 2 | 64 | 1,070 | 2.9 |
| 600 km, 2.35 km/s, 3° | 2 | 35 | 920 | 2.1 |
| 600 km, 2.35 km/s, 3° | 0.1 | 154 | 1,340 | 2.1 |

- **[finding]** Small worlds heat far less, as heat goes with speed cubed. At 600 km the balance temperature behind a blunt nose still reaches the melting range of aluminium (about 870 to 930 K) and the range where steel has lost about half its strength. Real numbers therefore work, with a world gain for games that want more drama.
- **[finding]** Plain explicit steps should be stable. By hand, the fraction of a temperature gap closed per 60 Hz step is at most about 3e-4 by conduction over 0.1 m, and about 0.035 by radiation from 1 mm of carbon at 2,500 K. Both are far below 1, so the heat pass needs no substeps. Water cooling is not worked out yet.
- **[question]** Strength tables, ablator and burn numbers in the plan are starting shapes from general knowledge, not sourced. 35.0 must source them.
- **[question]** Placement and weight on the roadmap are the owner's. Default: after explosions.
