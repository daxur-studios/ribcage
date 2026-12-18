---
type: Plan
title: Flowing lava
description: Proposed - lava as a second liquid on the flowing water solver. A volcano pours, lava runs down, forms rivers and lakes, and a steady river sleeps at almost no cost while still looking and acting as if it flows. Starts without heat; cooling, setting into rock and melting craft join through Plan 035.
timestamp: 2026-12-17T00:00:00.000Z
status: proposed
record: /docs/engineering-records/036_flowing_lava.md
tags: [lava, volcano, fluid, rivers, heat, open-world, performance]
---

# Plan 036: Flowing lava

**Status: proposed 2026-12-17. Nothing built.** Evidence in [ER 036](/docs/engineering-records/036_flowing_lava.md). Builds on the flowing water experiments ([ER 033](/docs/engineering-records/033_flowing_water.md)) and joins [Plan 035](/docs/plans/035_heat_and_fire.md) for heat. No milestone or weight on the roadmap yet.

**TL;DR.**
- **One flow solver, two liquids.** Lava is the water grid with other numbers: denser, much thicker, and able to stop on a slope.
- **It starts without heat.** Phases 36.1 to 36.3 need nothing from Plan 035, so the two can run in parallel.
- **Permanent lava is cheap.** A river that has settled goes to sleep. Its flow is kept, not recomputed, and is still drawn moving.
- Heat joins later in two places: lava cools into rock, and lava melts craft.

## What exists and what is missing

| Already shown for water (experiments) | Still missing |
| --- | --- |
| Virtual pipes flow on a 128 m grid, about 0.3 ms an update | It is a standalone lab, not part of the engine's World |
| A steady river sleeps, wakes for a flood, and sleeps again | Sections are straight and flow one way only |
| 16 linked sections, 2 km: 4.6 ms an update running, under 0.002 ms asleep (on an unmerged branch) | Loading and unloading sections as the player moves |
| Floods break houses and carry cars | Liquid that reshapes the ground |

Everything in the right column is needed by rivers too. It is built once, in the shared solver, never in a lava copy.

## Design

- **Liquid as data.** A row holds density, thickness (viscosity), yield strength, and later its heat numbers. Water's row keeps today's results bit for bit.
- **Thick flow.** The pipe flow gains strong drag, worked out inside the same update so it stays stable: deep lava runs, thin lava crawls.
- **Stopping on a slope.** Below a set push, lava does not move. This gives steep fronts and banks that build their own channel.
- **Slower updates.** Most lava creeps, so it can update less often than water. 36.1 measures the safe rate. Deep, runny lava needs the shorter step.
- **Volcano.** A vent is a metered source: a rate, a place, and a schedule of steady flow and eruptions. Flying lava bombs are an effect first.
- **Every permanent river needs an end:** a lava lake with an outlet, the sea, or a hole. Without one, lava piles up forever and never settles.
- **Sleeping rivers.** A settled section keeps its depth and current. It is drawn moving, pushes what falls in and gives off heat from those stored numbers. A change in supply, in the ground or a large blockage wakes it, and then its neighbours. Permanent rivers are settled when the world is built and shipped asleep.
- **Beside water.** Lava and water are two layers on one bed, so one world can have both. This replaces Plan 035's "water or lava" limit once the flow grid is in the World. Where they meet, lava sets and steam is drawn.
- **Open world.** Only sections that are awake or near the player are worked on. Far ones are drawn from stored data. Planet-wide oceans of lava use the existing still sea, made hot.

## Where heat joins (Plan 035)

- **Cooling:** lava carries a temperature along with it. Colder is thicker, and cold enough becomes ground: the bed rises by what set. This needs a temperature per cell, not Plan 035's node heat.
- **Melting craft:** a node in lava takes heat by 35.4b's rule, reading the flow grid or the hot sea. This needs 35.1 and 35.2.
- Until then, a game can treat touching lava as instant damage.

## Phases

- [ ] **36.1 Lava in the valley lab** (weight 2, **Opus**). Liquid rows, thick drag, stopping on a slope, the safe update rate, in the existing experiment.
  - *Observable:* flow down an even slope matches the hand sum within 5%; a pour stops on a slope at the depth its yield strength predicts; volume kept within 0.1 m³ over 30 s; water's hashes unchanged; cost beside water's in one table.
- [ ] **36.2 Volcano** (weight 2, **Sonnet**, **Opus** for sleep). A cone, a vent, a channel to a lava lake with an outlet, and an eruption button. Glow and crust drawn from speed and age. A narrated video.
  - *Observable:* lava finds its own way down, joins a river and settles; asleep it costs under 0.01 ms an update and still looks moving; an eruption wakes it, overflows into a new path and it sleeps again; a dug gap diverts it.
- [ ] **36.3 Shared flow in the World** (weight 4, **Opus**). With the river work: sections that join, branch and bend, flow pushed back upstream, both liquids, saves, loading and unloading. Floating, drag and current for craft.
  - *Observable:* a 2 km lava river and a 2 km water river in one world, both asleep, cost under 0.05 ms a step together; a raft drifts on either; a section unloaded and reloaded keeps its volume; inside the busy scene's budget (35.0a).
- [ ] **36.4 Cooling into rock** (weight 2, **Opus**). Temperature in lava, thickening, setting, raised ground, lava meeting water.
  - *Observable:* a starved flow crusts and stops, and its rock diverts the next one; a fed river stays open; liquid plus rock equals what the vent poured, within 0.1%; settled rivers still sleep.
- [ ] **36.5 Lava meets craft** (weight 1, **Sonnet**, after 35.4b's heat rule). A craft, a bridge and a house in the path.
  - *Observable:* a steel craft outlasts an aluminium one; a bridge loses its legs to a river and falls; one that leaves in time survives.

## Risks

- **Two efforts on one solver.** River work is under way on another branch. 36.1 starts after it lands, or in its own files, and 36.3 is one shared job.
- **Setting never settles.** Slow cooling can keep a river awake. Changes below a small limit count as still.
- **Height grid limits.** No lava falls as a free sheet, tubes or caves. Falls are drawn as effects.

## Out of scope

- Melting existing rock, underground magma, gas and ash clouds, lava tubes, and planet-wide flow.
