---
type: Plan
title: Roadmap gaps - round planets, parts from CAD, moving aero parts - and who plans and builds them
description: The work a consuming game needs that the roadmap does not hold (round-planet gravity and sleep first), where each piece goes, and which model plans and builds it.
timestamp: 2026-12-05T20:00:00.000Z
status: done
record: /docs/engineering-records/019_roadmap_gaps_and_model_allocation.md
tags: [roadmap, planning, gravity, planets, parts, aero, models]
---

# Plan 019: Roadmap gaps and who plans and builds them

**TL;DR.** Round-planet gravity was a founding requirement. A craft resting on a round planet must go to sleep, which the consuming game's previous rigid-body engine could not do. That engine's sleep knew only one "down", and a radial force pushed in from outside kept every body awake. The spec promises it ([spec](/docs/research/node-beam-engine-design-spec.md), "Gravity: a per-node function, so flat and spherical gravity are both supported with no special handling"). The code has the hook but returns a constant, and the 2026-12-05 reset (ER 017) put round gravity on the "Later" list. This plan corrects that and gathers the other undefined work, from Plan 018 and the consuming game's needs. It says where each piece goes on the roadmap and which model plans and builds it. It is a planning plan: its output is roadmap edits and briefs, not code.

## What is true today (read from the code, 2026-12-05)

1. **The hook exists, the behaviour does not.** `gravity_at(pos)` ([core/src/sim.rs](/core/src/sim.rs)) takes a position and returns `(0, -9.81, 0)` everywhere. Solver, bodies, contact margins, sleep and wheels already call it per node. That is the part the spec got right.
2. **Several places assume "down is −y".** Water and hulls take `-gravity_at(ZERO).y` ([core/src/water.rs](/core/src/water.rs), [core/src/hull.rs](/core/src/hull.rs)). The energy monitor uses `g.y · pos.y` ([core/src/sim.rs](/core/src/sim.rs)). The estimator samples gravity at the origin ([core/src/estimate.rs](/core/src/estimate.rs)). One solver path has `const G = 9.81` ([core/src/solver.rs](/core/src/solver.rs)). Air density uses height `y`, not distance from a planet centre ([core/src/aero.rs](/core/src/aero.rs)).
3. **Sleep reads only the size of gravity**, not its direction ([core/src/sleep.rs](/core/src/sleep.rs)). That is a good sign for sleeping on a round planet. It is not yet proven.
4. **Forces from the host wake sleepers.** A load pushed through `CMD_ADD_FORCE` wakes resting bodies, and a test asserts it (`core/tests/air_channel.rs`). That is the old engine's failure again, so round gravity has to live in the core. Faking it with host forces repeats the problem the library exists to fix.
5. **The ground is flat.** Terrain is a height map over a plane, and water is a plane with waves. A round planet needs a round surface to rest, roll and land on.
6. **Positions are `f64`.** A planet-centred frame at 600 km gives about 0.1 nm precision, so the numbers allow it. Far scenes are proven to 100 km from the origin (milestone 12), and four part types drift after a teleport at 1,000 km. The frame choice (planet-centred, or local origin with a gravity centre far away) is a design decision.

## The gaps and where each goes

| # | Gap | Exists today | Goes to | Plan with | Build with |
| --- | --- | --- | --- | --- | --- |
| G1 | Gravity toward a planet centre, per planet strength | The per-node hook | **New milestone 20, Round planets** | Design brief, then phase plan (see "Who plans") | Opus |
| G2 | A craft resting on a round planet sleeps, wakes on touch, never drifts awake | Sleep by gravity size | Milestone 20 | Same brief | Opus |
| G3 | Round ground: a sphere with height and materials; contact, ruts, wheels on it | Flat height map | Milestone 20 | Same brief | Opus for contact; Sonnet for the planet ground generator |
| G4 | Round water and air: buoyancy toward the centre, density by altitude above the surface | −y water and air | Milestone 20 | Same brief | Sonnet, Opus review |
| G5 | Every "−y" assumption removed (water, hull, energy, estimator, solver constant) | Listed above | Milestone 20, first phase | Opus | Sonnet, with a hash check that flat scenes are unchanged |
| G6 | A tiny-planet page: hoppers, a rover and a tower around a planet a few hundred metres across, all asleep at rest | None | Milestone 20, last check | Opus | Sonnet for the page and narrated video |
| G7 | Part contract, wheel family, catch tower from one definition, custom part ([Plan 018](/docs/plans/018_part_authoring_and_cad.md)) | Plan 018 drafted | **New milestone 21, Parts from CAD** | Opus (Plan 018) | Per Plan 018's phases (below) |
| G8 | Toggleable airbrake part (hinge plus aero plate, deploy action) | Plate element, no part | Milestone 17, new check | Opus (with 17) | Sonnet |
| G9 | Moving control surfaces: flaps, ailerons and body flaps that visibly hinge, with the aero strip following the hinge angle | Strips that do not move | Milestone 17, new check | Opus (with 17) | Opus for coupling the strip to the hinge; Sonnet for parts and scenes |
| G10 | Grid fins: a lattice aero element on a hinge | None | Milestone 17, new check | Opus (with 17) | Opus for the element; Sonnet for the part |
| G11 | Gimbal | Already milestone 17 | No change | | |
| G12 | Shared aero maths with the consuming game (lifting line, Mach curves, per-planet air), not its voxel model | Ribcage's own element aero | Milestone 21, consumer notes | Opus | Sonnet |
| G13 | Planet rotation, Mach regimes, heating | Later list | Stays Later | | |

## Who plans and builds what

These are the same rules as the roadmap's table, applied to the new work.

- **A design brief before the phase plan** for work that is costly to redo and touches the solver, contact or sleep. Milestones 5 and 8 had briefs like that. Round planets qualify: they touch gravity, contact, sleep, water, air and the far-from-origin numbers at once.
  - **Fable** wrote the earlier briefs. Fable is metered, so it is nominated here as an `[oracle-candidate]` in the record and runs only if the owner says so in chat.
  - **Default: Opus writes the brief.**
- **Opus** plans every milestone and builds new numerics: gravity direction, sleep on a sphere, round-ground contact, coupling a hinge to an aero strip, the grid-fin element, tyre contact, the custom-part validator.
- **Sonnet** builds generators, parts, scenes, pages, consumer notes and the work of removing the −y assumptions, once Opus has set what each piece must prove.
- **Haiku** does re-records, ticks, indexes and test scaffolds in every milestone.

| Work | Plan with | Build with |
| --- | --- | --- |
| 20 Round planets: brief | Fable if approved, else Opus | (brief only) |
| 20 Round planets: phases | Opus | Opus: gravity, sleep, round contact, frame. Sonnet: −y removal, planet ground generator, water and air, page, video. Haiku: re-records, ticks |
| 21 Parts from CAD (Plan 018) | Opus (drafted) | Sonnet: 18.2 contract, 18.4 tower, 18.6 notes. Opus: 18.3 tyre contact and compliance, 18.5 custom part. Sonnet: 18.3 presets, scenes, video |
| 17 additions (airbrake, moving surfaces, grid fins) | Opus, when 17 is planned | As in the table above |

## Proposed roadmap edits (apply after the owner's yes)

1. Version 1 sentence: "fly or drive it over ground and water" becomes "fly or drive it over ground and water, on flat ground or a round planet, and rest there asleep".
2. "Later" list: drop "Round-planet gravity"; keep "planet rotation in the local frame".
3. New milestone **20, Round planets**, weight 8, worked **now, ahead of 14** (owner, 2026-12-05: "spherical gravity is a number 1 requirement"). Checks:
   - [ ] Gravity points at a planet centre with a per-planet strength; every flat scene keeps its hash.
   - [ ] Hoppers, a rover and the catch tower rest at six places around a small planet (north pole, equator, south pole) and all go to sleep within the flat-ground time, with no wake in 60 s; a knock wakes only the knocked craft.
   - [ ] A rover drives once round a planet a few hundred metres across and leaves ruts; a hopper lands on the far side on its legs.
   - [ ] Water and air follow the planet: a raft floats on a round sea; density falls with altitude above the surface.
   - [ ] Every new scene ends on one hash on 1, 2 and 8 threads and in WebAssembly. Seen on its own page, "Tiny planet". Narrated video kept local.
4. New milestone **21, Parts from CAD**, weight 6, after 17. Checks are Plan 018's observables (contract on every generator, four wheel kinds on one page, tower conformance, a custom grid fin flying, consumer notes).
5. Milestone 17 gets three checks: a toggleable airbrake slows the plane by a stated amount; a flap visibly hinges and its lift follows the angle; a grid fin steers a falling booster.
6. Re-weighting: the total weight becomes 114; existing weights are kept and overall is divided by the total. Overall falls from 57% to **50%** (57 / 114). It is logged with a one-line reason, per the roadmap's rule.
7. Add rows to "Who plans and builds what" for 20 and 21. Add the 17 additions to the 17 row.

## Phases and acceptance

- [x] **19.1 Owner decisions** (weight 20). The open questions below are answered. *Observable:* answers logged in the record. Questions 1 and 4 answered 2026-12-05 (edits applied; round planets go first, ahead of 14). Questions 2 and 3 taken on their defaults the same day, when the owner asked to plan everything possible now: Opus wrote the brief, and planets run from 100 m to 1,000 km.
- [x] **19.2 Roadmap edits** (weight 30). The edits above are applied, with percentages recomputed and the ER 017 Later decision corrected in the record. *Observable:* the roadmap diff; overall is about 50%.
- [x] **19.3 Round-planet brief** (weight 40). The brief is written by the model chosen in 19.1, under `docs/research/`. It covers the frame, the gravity function, sleep on a sphere, round-ground contact, water and air, and the measurements that prove each. *Observable:* the brief, and the phase plan for milestone 20 drafted from it. Done: [brief](/docs/research/round-planets-design-brief.md) and [Plan 020](/docs/plans/020_round_planets.md).
- [x] **19.4 Plan 018 placed** (weight 10). Plan 018 is linked as milestone 21's plan, and its open questions are carried. *Observable:* links both ways.

## Open questions for the owner

1. **Apply the roadmap edits as proposed?** Default: yes.
2. **Who writes the round-planet brief: Fable (metered, needs your yes) or Opus?** Default: Opus.
3. **Planet sizes to support.** Default: radius 100 m (the demo planet) to 1,000 km, in a frame the brief picks, with the far-scene tolerances of milestone 12.
4. **Round planets before fuel and staging (15)?** Default: yes. This is why the library exists, and nothing in 15 depends on it, or it on 15.

## Rules this plan keeps

- Deterministic: own maths, fixed order, and every flat scene's hash unchanged by the gravity change.
- No consuming-game code or names in this repository; no edits to other repositories from here.
