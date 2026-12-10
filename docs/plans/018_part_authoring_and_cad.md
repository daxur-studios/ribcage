---
type: Plan
title: One part definition for CAD shapes and simulated structure
description: How a consuming game's procedural CAD (B-Rep) parts and ribcage's simulated parts come from one definition, so wheels, towers, legs, gear and rocket parts stop being built twice, plus a path for parts that have no generator.
timestamp: 2026-12-05T18:00:00.000Z
status: active
record: /docs/engineering-records/018_part_authoring_and_cad.md
tags: [parts, cad, brep, consumer, wheels, design]
---

# Plan 018: One part definition for CAD shapes and simulated structure

**TL;DR.** A consuming game draws its parts from B-Rep CAD programs (exact solids, tessellated for drawing). Ribcage simulates parts from its own parametric generators (nodes, beams, panels, ports). Today the two sides are built separately, with different dimensions and different structure, and the only bridge is a per-part converter that maps a few numbers. That bridge works for wings and fuselages and does not exist for towers, legs, gear, wheels or rockets. This plan makes the two sides share one part definition: the same named parameters, the same named datums (mount patches, hinge axes, contact points), checked against each other by a test. It adds, for one-off parts with no generator, a way to hand ribcage a part as data. It starts with wheels, because they are small and are the question that raised this.

This is the plan for roadmap milestone 21, Parts from CAD (placed by [Plan 019](/docs/plans/019_roadmap_gaps_and_model_allocation.md)). It is a design plan: its first phase produces the decision, not code. The owner decides the open questions at the end before phase 18.2 starts.

## Why: what is wrong today

Facts, read from the code and the records of both sides on 2026-12-05.

1. **Two builders for one part.** The consuming game's catch tower is a B-Rep program: an 80 m braced mast with chevron rows, a lift carriage and mirrored arms with rail pads, in millimetres, Z-up, baked to GLB. Ribcage's `catchTower` ([src/parts/catch.ts](/src/parts/catch.ts)) is a square column of rings and bays with a head, two hinge axles and arms, sized from its own numbers. They share a name and no dimensions. The same split exists for legs, gear and the rocket body.
2. **The bridge maps numbers, not shapes.** The consuming game's mapping works for a wing, a fuselage as tank sections, a pod, a nose and an engine. Decouplers, legs, gear, wheels and rovers have no converter. Every loss is listed in a note, which is honest, but each new part kind needs a new converter written by hand against a generator that may not fit it.
3. **Ribcage cannot take a shape.** The craft file knows exactly 17 part types, a closed list ([src/parts/craft-file.ts](/src/parts/craft-file.ts), `CraftPartSpec`). A part that is not one of them cannot be simulated, whatever its CAD looks like.
4. **A wheel is the same story.** The generator takes a rim node count, a radius, an axle length, a mass and a member area, and the core takes a rolling radius, a footprint patch, rolling resistance and two grip gains. There is no tyre section (width of rubber, sidewall height, profile), no hub or rim kind and no tyre preset, so a bicycle wheel, a racing slick, an aircraft gear wheel and a rover wheel are only different numbers on one generic wheel, and a CAD wheel cannot tell the simulation anything the simulation uses.
5. **Adding a part is already a long checklist** on the consuming side (about a dozen files, two collider paths that fail silently if one is skipped). A second hand-built path to ribcage makes it longer.

## Principle

A part is **one definition with two realizations**.

- **Parameters.** One declared set of named, bounded numbers. The CAD program and the ribcage generator read the same set (same names, units, limits).
- **Datums.** Named frames both sides must agree on: mount patches, hinge axes, slider axes, contact points, centre of mass, rolling radius. These are what a join, a joint or a contact uses, so they are the contract. A shape can be as detailed as the artist likes as long as the datums hold.
- **Realizations.** The CAD program produces the shape. The ribcage generator produces the structure, the mass distribution and the contacts. Neither is derived from the other by guessing.
- **A conformance test** builds both from the same parameters at the limits and the defaults and compares datums within a stated tolerance (the consuming side already does this for the catch tower's mounting, pad centres and rail plane). A part passes only when the two agree.

Ribcage stays deterministic and small: no CAD kernel, no mesh processing, no floating-point surprises enter the core. Anything that turns a solid into numbers runs on the host and hands ribcage plain data.

## Options considered

| Option | What it is | For | Against |
| --- | --- | --- | --- |
| **A. Shared definition, a generator per family** | The principle above, with a ribcage generator for each part family (wheel, tower, leg, tank...) | Small core, deterministic, parts stay light, reuses everything built so far | Each new family needs a generator; a one-off part has nowhere to go |
| **B. Structure from geometry** | A host step turns a solid into nodes and beams (voxel, skeleton or edge graph) | Any CAD part simulates, no generator needed | The result is heavy and arbitrary, hits the node mass-ratio budget and ring-count rules, and loses the intended load path; needs section areas and joints guessed |
| **C. Annotated CAD, structure as data** | The CAD program also emits a small skeleton (named points, members with section areas, ports, segments) that ribcage takes as a `custom` part | Any part, with the structure the author meant; no kernel in ribcage | The author writes the skeleton; ribcage must validate it as strictly as a generator's output |

**Recommendation: A for every family that recurs (wheel, tower, leg, gear, tank, engine), C as the escape hatch for one-offs, B not at all.** B guesses the structure, and structure is what decides how a part bends and breaks. C reuses A's contract, so a one-off part that recurs can later be promoted to a generator without changing its datums.

## Decisions (2026-12-10)

The owner's agreed order of 2026-12-07 (roadmap, "Next") takes the contract, custom-part and consumer-note checks (roadmap 21 checks 1, 4 and 5) first, which answers open question 3: path C is wanted in version 1. The other questions take their defaults: ribcage declares the parameters, wheels come before the tower when 18.3 starts, and each repository edits its own files.

- **Order.** 18.1, 18.2, 18.5, 18.6 now; 18.3 (wheels) and 18.4 (catch tower) later, 18.3 after the core wheel work in flight elsewhere lands.
- **Where it is seen.** A new demo page, "Parts" (`web/parts.html`), not the craft page: one view per check (Part contract, Custom part, Consumer recipe). The craft page stays as it is.
- **No core change.** The contract is computed on the host from the part a generator already returns, so no generator, no compiled byte and no hash moves. The custom part compiles to the same `Part` a generator returns and goes through the same `compilePart`, so it needs no ABI or layout change (checked against `docs/research/core-layout.md` in 18.5).

## Phases and acceptance

- [ ] **18.1 Inventory and decision** (weight 10). List every part kind the consuming game has or plans (rocket body, tank, engine and nozzle, decoupler, capsule, landing leg, aircraft gear, wheel, grid fin, catch tower, helmet), and for each: ribcage generator (exists, partial, none), CAD program (exists, none), and the path (A, C, or neither). Write the datum list for each family. *Observable:* one table in the engineering record, and the owner's answer to the open questions below.
- [x] **18.2 The contract** (weight 15). A `PartContract` shape in ribcage (parameter declaration, datums, mass and centre of mass, contacts) that a generator returns beside its part, and a written reading guide for the CAD side. No core change. *Observable:* every existing generator returns its datums, a unit test per generator reads them, nothing else changes (the circuit hash and all recorded hashes stay). Shown on the Parts page, "Part contract": pick a generator, see its parameters with units and limits, its datums drawn on the structure, its mass and centre of mass. Narrated video kept local.
- [ ] **18.3 Wheel family** (weight 25). Add what a wheel needs to be more than a generic ring: tyre section (width, sidewall height, profile), hub or rim kind, per-tyre footprint, grip and rolling resistance presets for four named kinds (aircraft gear, bicycle, racing slick, rover), the section reaching the contact (the footprint patch and the lateral grip follow the width, a taller sidewall adds compliance). Datums: axle axis, rolling radius, contact patch. The CAD side draws the rim and tyre from the same parameters. *Observable:* a craft-page scene that rolls the four wheels side by side on rock and sand and shows how each differs, a conformance test against the CAD wheel, and a narrated video kept local.
- [ ] **18.4 Catch tower reconciliation** (weight 15). Drive ribcage's `catchTower` and the CAD tower from one parameter set (height, mast width, arm length, pad length and width, arm gap), with the datums the booster pin contacts depend on. *Observable:* the conformance test passes at the limits and the defaults; the two towers have the same pin planes and hinge axes; scene and video.
- [ ] **18.5 Custom part (path C)** (weight 25, **Opus**). A `custom` part type in the craft file: named points, members with section area and material, mass, ports, segment flags, panels, validated at load with the same refusals a generator makes (mass-ratio budget, ring rules, gap rule). One CAD one-off (a grid fin) is authored with its skeleton and flies on the page. Needs a core-layout check and an ABI check before it starts. *Observable:* the grid fin as a custom part, a craft-file round trip, hashes unchanged for every existing craft, the Parts page view "Custom part" (the fin loads, three broken copies are refused with their reasons, a rocket with four fins flies) and a narrated video kept local.
- [ ] **18.6 Consumer notes** (weight 10). Update the consumer API note with the contract, the conformance test recipe, and the checklist for adding a family (what ribcage does, what the consuming side does). *Observable:* the note, an example converter in ribcage that reads only the contract (the consuming game's own converter changes in its own repository), and the Parts page view "Consumer recipe" running the conformance check on a matching and a mismatched CAD datum list. Narrated video kept local.

Weights are a first guess; tick a phase only when its observable is seen. Per the roadmap rule, a phase that changes what a user sees ends with a page scene and a narrated video (local Kokoro voice, no silent video).

## Open questions for the owner

1. **Which side owns the parameter declaration?** Default: ribcage's generator is the source and the CAD program imports the declaration, because ribcage must refuse bad parameters anyway and its limits come from the node budget.
2. **First slice: wheels (18.3) or the catch tower (18.4)?** Default: wheels, since it is the smaller proof and answers the first question that was asked.
3. **Is a one-off part (path C) wanted in version 1, or is a generator per family enough?** Default: build 18.1 to 18.4 first and decide 18.5 from the inventory.
4. **Who edits what?** Ribcage changes come from ribcage plans, never from a consuming-game session (the consuming side's own rule); the CAD programs and converters change in their own repositories under their own plans.

## Rules this plan keeps

- Deterministic: no new floating-point path in the core, own sin and cos, fixed iteration order, replay hashes unchanged for any craft that does not use a new field.
- No CAD, mesh or rendering code in `core/`. A host step may read a solid; ribcage reads numbers.
- Never edit another repository from here; raise the matching plan on its side.
