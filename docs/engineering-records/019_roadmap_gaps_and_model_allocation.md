---
type: EngineeringRecord
title: Roadmap gaps and who plans and builds them
description: Evidence and decisions for Plan 019 - round-planet gravity restored as a version 1 requirement, other undefined work placed, model allocation.
timestamp: 2026-12-05T20:00:00.000Z
plans: [/docs/plans/019_roadmap_gaps_and_model_allocation.md]
tags: [roadmap, planning, gravity, planets, parts, aero, models]
---

# ER 019: Roadmap gaps and who plans and builds them

Append-only. Newest section last.

## 2026-12-05

- **[finding]** The spec promises flat and spherical gravity through a per-node function. `gravity_at(pos)` exists and is called per node by the solver, bodies, contact, sleep and wheels, but returns a constant `(0, -9.81, 0)`. Water, hulls, the energy monitor, the estimator, one solver constant and air density assume "down is −y".
- **[finding]** Sleep reads only the size of gravity, which is promising for sleeping on a sphere but not proven. A force pushed through `CMD_ADD_FORCE` wakes sleepers (`core/tests/air_channel.rs`), so round gravity cannot be faked from the host without repeating the previous engine's failure.
- **[correction]** ER 017 (same day, roadmap reset) put round-planet gravity on the Later list. The owner states it was a founding requirement: vessels must sleep on a round planet. Plan 019 proposes milestone 20, Round planets, worked after 14.
- **[decision]** Gaps placed: round planets as a new milestone 20; Plan 018 as a new milestone 21, Parts from CAD; airbrake part, visibly moving control surfaces and grid fins as new checks in milestone 17; the consuming game's voxel aero is not ported, only shared maths. Planet rotation, Mach regimes and heating stay Later. Awaiting the owner's yes before the roadmap is edited.
- **[decision]** Owner, 2026-12-05: "spherical gravity is a number 1 requirement". Roadmap edited (19.2): milestone 20 Round planets is now the current milestone, ahead of 14, which pauses at its first phase; milestone 21 Parts from CAD added with Plan 018 as its plan (19.4); three checks added to 17 (airbrake, moving surfaces, grid fins); round-planet gravity removed from Later, rotation stays there. Total weight 100 to 114, existing weights kept, overall 57% to 50% = (55 + 4 x 0.5) / 114.
- **[oracle-candidate]** Round-planet design brief (frame, gravity, sleep on a sphere, round-ground contact, water and air). It is the same class as the milestone 5 and 8 briefs. It runs only on the owner's yes; the default writer is Opus.
- **[decision]** Owner, 2026-12-05: "plan all the areas we can, or just a pre-plan if it's vague". Questions 2 and 3 taken on their defaults: Opus wrote the round-planet brief, so the oracle candidate above is withdrawn, and planets run from 100 m to 1,000 km. 19.1 and 19.3 are ticked and the plan is done. Plans 020 (round planets), 021 (fuel and staging), 022 (explosions), 023 (control parts), 024 (game hooks) and 025 (engine leftovers) were drafted ahead. Part B of 025 (rails, world save) is a pre-plan.
- **[decision]** Owner, 2026-12-09: "lets add it after explosions". Milestone 24, Characters (humanoid walkers and cats), added with weight 6, worked after 16; total weight 120 to 126, existing weights kept, overall 63% to 60% = 75 / 126. Design in the [characters brief](/docs/research/characters-design-brief.md), revised after an Opus review; hinge-only legs, the ball joint Later.
