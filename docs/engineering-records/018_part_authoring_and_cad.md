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

## 2026-12-10

- **[decision]** The owner's agreed order of 2026-12-07 takes roadmap 21 checks 1, 4 and 5 first (phases 18.2, 18.5, 18.6), which answers open question 3 (path C is wanted in version 1); the other open questions take their defaults. Wheels (18.3) and the catch tower (18.4) wait, 18.3 for the core wheel work in flight elsewhere. Recorded in the plan's Decisions section.
- **[decision]** The checks are seen on a new demo page, "Parts" (`web/parts.html`), one view per check, not on the craft page.
- **[decision]** The contract is computed on the host from the part a generator already returns (`src/parts/contract.ts`, `generatePart(spec)` returns `{ part, contract }`), so no generator, compiled byte or recorded hash moves. Datums come from what the part already names: rings give a centre, axis and radius; patches a centre, an outward normal (pointing away from the centre of mass) and a diagonal; axles their first node, unit axis and length; wheels the axle midpoint and rolling radius; thrusters the tail-to-head axis and the maximum thrust. Parameters are declared per type beside the craft file's field list, and the declaration table throws on a field it does not declare, so a new craft-file field cannot slip past the contract.
- **[finding]** Only parts with no joint inside pass the mass-ratio budget alone. The wheel, decoupler, leg bracket, strut, foot and carriage and the rotor hub report `withinBudget: false`, as they did before: their joints are budget-free by design and are judged on the assembled craft. The contract reports the budget, it does not refuse on it.
- **[done]** 18.2: every one of the 18 generators returns its contract; `test/part-contract.test.ts` reads each one (declarations match the craft file, limits refused, mass, centre of mass, datums, contacts, budget) and pins each type's compiled bytes, which are unchanged. The Parts page view "Part contract" draws the datums and centre of mass on the structure, with the sheet beside it, and `test/parts-page.test.ts` checks the page's contracts equal Node's for all 18 types. Narrated video `scripts/parts-videos/run.mjs contract` (7 segments, 78 s, kept local): every segment drawn, the page reported every datum in the picture, audio mean -22.8 dB. Ran: wasm and web build, `pnpm typecheck`, part-contract, parts-page, site and craft-file tests (149 of 150; the one failure is site.test's "C4 hashes unchanged" guard on `test/collision-browser.test.ts`, edited in 45a5f5d before this work, not by it). Roadmap 21 check 1 ticked; overall 62%.
