---
type: EngineeringRecord
title: One part definition for CAD shapes and simulated structure
description: Evidence and decisions for Plan 018 - sharing one part definition between a consuming game's CAD parts and ribcage's simulated parts.
timestamp: 2026-12-05T18:00:00.000Z
plans: [/docs/plans/018_part_authoring_and_cad.md]
tags: [parts, cad, brep, consumer, wheels, design]
---

# ER 018: One part definition for CAD shapes and simulated structure

Append-only. Newest section last.

## 2026-12-05

- **[finding]** The wheel generator takes a rim node count, radius, axle length, member area, mass, rim mass share and node radius, and the core wheel takes a rolling radius, footprint patch, rolling resistance and two grip gains. There is no tyre section (width, sidewall, profile), hub kind or tyre preset, so a thick racing wheel, a thin bicycle wheel, an aircraft gear wheel and a rover wheel are the same generic wheel with different numbers (`src/parts/wheel.ts`, `core/src/wheel.rs`).
- **[finding]** The craft file holds a closed list of 17 part types (`src/parts/craft-file.ts`, `CraftPartSpec`). A part that is none of them cannot be simulated.
- **[finding]** A consuming game's parts come from B-Rep CAD programs (exact solids, millimetres, Z-up, baked to metres, Y-up) and its tower, legs and gear differ in shape and size from ribcage's generators of the same name. Its mapping to ribcage covers a wing, a fuselage as tank sections, a pod, a nose and an engine; decouplers, legs, gear, wheels and rovers are unmapped.
- **[decision]** Plan 018 drafted: one parameter set and one set of named datums per part family, a conformance test between the CAD realization and the ribcage realization, a `custom` part type as an escape hatch, wheels first. Recommendation: generator per recurring family, annotated-skeleton custom part for one-offs, no structure guessed from geometry. Awaiting the owner's answers to the four open questions in the plan.
