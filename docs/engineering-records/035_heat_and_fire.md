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

## 2026-12-17 — Hot worlds, lava, sunlight and lasers added

- **[decision]** The owner asked for landing on very hot worlds, lava, orbiting too close to a star, and space lasers. Added as 35.4b and 35.4c, after re-entry and before fire, as they reuse its faces and shadow grid. Added a dented tank that fails only when heated to 35.5. No engine code changed, no tests run.
- **[finding]** One temperature for the surroundings was wrong for orbit: a craft would radiate into a 288 K room. The plan now has an air temperature and a sky temperature.
- **[finding]** The core holds one liquid per world (`water.rs`: a level or a sea radius, a density, waves). Lava reuses it, so water and lava cannot share a world without a larger change.
- **[decision]** The host gives the light's direction and strength. Orbits and stars stay out of the core. A laser is the same light limited to a spot.
- **[finding]** Worked balance temperatures for a black surface facing the light in vacuum, from 1,361 W/m² at Earth's distance. "One side" has an insulated back, "both sides" is a thin plate radiating from each. An estimate, not a check of the engine.

| Light | kW/m² | One side (K) | Both sides (K) |
| --- | ---: | ---: | ---: |
| Sun at 1 of Earth's distance | 1.4 | 394 | 331 |
| Sun at 0.5 | 5.4 | 557 | 468 |
| Sun at 0.2 | 34.0 | 880 | 740 |
| Sun at 0.1 | 136.1 | 1,245 | 1,047 |
| Laser, 100 kW over 1 m² | 100.0 | 1,152 | 969 |
| Laser, 1 MW over 1 m² | 1000.0 | 2,049 | 1,723 |

- **[finding]** By the draft strength table, 737 K leaves steel about 83% of its strength, aluminium about 19% and carbon fibre none. Not sourced yet (35.0).

## 2026-12-17 — Light push, priorities and a speed gate

- **[decision]** The owner asked for one beam to serve as weapon and tool. A light now heats and pushes, with separate gains, and a game chooses. This replaces "a laser gives no push". By hand: force is `2 · power / c` on a perfect mirror, 6.7 N for 1 GW, and about 9 µN/m² for sunlight at Earth's distance, so real values alone would not be playable.
- **[decision]** The owner wants speed and fun ahead of realism and strict determinism, with features kept real time as they add up. Added 35.0a, a busy scene with a budget, before any heat code, and a rule that each later phase must stay inside it. Existing determinism stays, as tests and replays use it.
- **[finding]** Costs so far are per feature (ER 015, 022, 029, 030, 033). I found no record that times craft, blast, broken pieces and water in one scene, so their sum is unknown.
- **[decision]** Hot air and hot ground move ahead of re-entry in the order: they need no shadow pass. Thin-film sails go to North Star.
- **[decision]** Flowing and setting lava leaves North Star for its own [Plan 036](/docs/plans/036_flowing_lava.md), in parallel. This plan keeps the heat rule and the still lava sea.
