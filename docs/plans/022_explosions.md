---
type: Plan
title: Explosions
description: Milestone 16 - a blast command with a stated impulse law, damage that comes from the solver breaking beams, tanks and engines that explode on a hard hit or by command, and effects that never touch the hash, on an Explosions page with a narrated video.
timestamp: 2026-12-05T21:00:00.000Z
status: planned
record: /docs/engineering-records/022_explosions.md
tags: [milestone-16, explosions, blast, damage, effects]
---

# Plan 022: Explosions

**TL;DR.** A blast is one core command: a centre, a yield and a cut-off radius. At the start of a step it gives every node in range an impulse by a stated law of distance and the node's exposed area. It wakes what it reaches. There is no separate damage model: beams break because the impulse loads them past their break strain, as in any crash. A tank or engine explodes on a contact faster than a stated speed, or by command, with a yield set by its fuel, which comes from milestone 15. Flash, fireball, smoke and debris are visual only. The milestone ends on an Explosions page and in the Crashes group of the craft page, with a narrated video.

Roadmap milestone 16. Weight 7. It comes after milestone 15, because yield follows fuel. Drafted before the milestone started.

## Decisions taken here

- **The law.** Hopkinson-Cranz scaling, with the scaled distance `Z = r / W^(1/3)` (`W` in kg of TNT equivalent).
  - The impulse per unit area is a fitted curve `i(Z)`, a short polynomial in `log Z` over `Z` from 0.5 to 40, with a floor radius `r_min` below which `i` is held at its value there.
  - The node's impulse is `i · A_node` along `(p − centre) / r`, where `A_node` is the node's footprint area (radius², as contact uses) or its aero area when it has one.
  - Only the core's own maths is used, with fixed coefficients. `maths.rs` has no `ln` or `cbrt` today (review, 2026-12-05): phase 22.1 adds both, written from `+ − × ÷` and `sqrt` with a stated error and a unit test against `f64` on a fixed grid.
  - Phase 22.0 fits and freezes the coefficients against a published table. They are then a constant in the code, and the check "within 2% on a test grid" is against that frozen curve.
- **No shielding in version 1.** A node behind a wall gets the same impulse as one in the open. This is stated on the page; line of sight is Later.
- **Delivery.** The impulse goes in through `add_env_force` as a force `J / Δt` for exactly one step (review, 2026-12-05), so it uses the existing environment channel, rigid bodies take it like any other force, and it is never counted as a host force jump.
  - A node's share is weighted by its area facing the blast, so a stack of thin nodes behind one face does not take the blast many times.
  - The resulting speed change is clipped to the core's `max_speed`, and a clip is counted. Every segment with a node in range wakes with a new `WAKE_BLAST`. A pinned node takes nothing.
- **Trigger.** A tank or engine tagged explosive explodes when a contact on one of its nodes closes faster than its stated speed, or when `CMD_EXPLODE` names it. Its yield is a part constant plus its fuel share. It then breaks all its own beams, and the blast acts from the next step. `EVENT_EXPLOSION` carries the centre, yield and vessel.

## Phases and acceptance

- [x] **22.0 Fit the law** (weight 10, **Opus**). Pick the source table (a public scaled-impulse curve), fit `i(Z)`, and state the fit error. *Observable:* the coefficients and the fit error in the engineering record; a plot kept local.
- [x] **22.1 The blast command** (weight 20, **Opus**). `CMD_BLAST`, `WAKE_BLAST`, `EVENT_EXPLOSION`, the hash. *Observable:*
  - Free nodes on a grid at 30 distances receive impulses within 2% of the frozen law.
  - Momentum given equals the sum of the impulses.
  - A world with no blast hashes as before.
- [x] **22.2 Blast against structures** (weight 15, **Opus** for tuning, **Sonnet** for the scenes). *Observable:*
  - "Blast near a tower": the tower near the blast loses its near side, and one farther away only sways, with no break.
  - The thresholds are stated.
  - One hash on two runs.
- [ ] **22.2b Travelling shock front** (weight 10, **Opus**; added 2026-12-14 at Bruno's request). Today every node in range takes its impulse in the step the blast is sent; a real front reaches far things later. *Observable:*
  - A frozen arrival-time curve `t_a(Z)·W^(1/3)` from the same published source as 22.0, with its fit error stated.
  - A blast is held in the world as a pending front (centre, yield, cut-off, start step) until its cut-off radius is passed. Each step, a node or surface takes its impulse in the step its arrival time falls in, by the same law as now, so the total momentum is unchanged.
  - A node at 60 m from 100 kg takes its impulse about a tenth of a second later than one at 6 m, within one step of the curve.
  - Pending fronts go into the hash and the save; ABI bump. A world with no blast hashes as before.
  - `EVENT_EXPLOSION` also gives the front's radius per step while it travels, so 22.5 can draw the shock ring from it.
- [ ] **22.3 Exploding parts** (weight 15, **Opus**). *Observable:*
  - The explosive tag on tanks and engines.
  - "Rocket crash": a full tank hitting the ground at the stated speed explodes, and one at half that speed does not.
  - "Plane crash": the plane flown into terrain explodes at its engine.
  - `CMD_EXPLODE` works on a resting rocket.
- [ ] **22.4 Determinism** (weight 5, **Sonnet**; **Opus** if a hash differs). *Observable:* every blast scene gives one hash on 1, 2 and 8 threads and in WebAssembly.
- [ ] **22.5 Effects** (weight 10, **Sonnet**). *Observable:*
  - Flash, fireball, a shock ring at the front's radius (22.2b), smoke column and thrown debris, driven by `EVENT_EXPLOSION`, from bounded pools seeded by step and vessel.
  - The hash is unchanged with effects on and off.
  - The effects stay inside the milestone 9 effects budget.
  - The CPU twin agrees with the shader within 1e-3 m.
- [ ] **22.6 Explosions page and video** (weight 15, **Sonnet**; ticks **Haiku**). *Observable:*
  - A new page, "Explosions": blast near a tower, a yield slider, effects on and off.
  - The craft page's Crashes group has "Rocket crash" and "Plane crash".
  - A narrated video kept local, with audio checked.
  - The roadmap's four checks ticked.

## Open questions

1. **Is the scaled-impulse fit, with no shielding, real enough?** Default: yes for version 1. Shielding is Later, and it is named on the page.
2. **A blast on the Tiny planet?** Default: no extra work. Blasts read positions only, and one scene can reuse the planet if it helps the video.

## Rules this plan keeps

- Deterministic: own `exp` and `log`, frozen coefficients, nodes visited in ascending order.
- Damage only through the solver: no beam is broken by the blast code itself, except an exploding part's own beams.
- Effects never feed back into the simulation.
