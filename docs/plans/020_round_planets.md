---
type: Plan
title: Round planets
description: Milestone 20 - gravity toward a planet centre computed in the core, a cube-sphere ground with a fine patch for ruts, round water and air, and craft that sleep at rest anywhere on a small planet, shown on a Tiny planet page with a narrated video.
timestamp: 2026-12-05T21:00:00.000Z
status: planned
record: /docs/engineering-records/020_round_planets.md
tags: [milestone-20, gravity, planets, sleep, ground, water, air]
---

# Plan 020: Round planets

**TL;DR.** This is the library's first requirement: a craft resting on a round planet goes to sleep and stays asleep, with gravity computed by the core, never pushed in by the host. The design is the [round-planets design brief](/docs/research/round-planets-design-brief.md), decisions D1 to D10. In short:
- **Frame and gravity:** the local origin stays. A planet is a far-away centre point with inverse-square gravity, set by one new command.
- **Rigid bodies:** they sum gravity over their riders.
- **Sleep:** a parked tier freezes a grounded craft whole, joints included, and skips its solve; an ungrounded craft never sleeps on a planet.
- **Ground:** an exact sphere first, to prove sleep; then a curved cube sphere of radial heights, with a fine patch for ruts.
- **Water and air:** round, by distance from the centre, with gravity taken per compartment.
- **Flat scenes:** with no planet set, nothing changes, bit for bit.

The milestone ends on a "Tiny planet" page with hoppers, a rover, the catch tower and a raft asleep around a 250 m planet, a rover lap, a hop to the far side, and a narrated video.

Roadmap milestone 20. Weight 8. It is worked now, ahead of milestone 14 (owner, 2026-12-05). Its checks are the five in the [roadmap](/ROADMAP.md#20-round-planets-plan-020).

## Before starting

- Read the brief whole. It has the code facts table, and every phase below cites its decisions.
- Run the full suite once and keep its hashes. R1, "every flat hash unchanged", is checked against that run after every phase.
- ABI is 35 today. This milestone takes 36 for the planet, 37 for the parked mode of `CMD_SET_SLEEPING` in 20.3, and 38 if 20.4's patch command changes the layout.
- Phase order follows the external review (brief, "Review changes"): sleep is proven on an exact sphere (20.3) before the ground gets height (20.4).

## Phases and acceptance

Order revised after the external review (brief, "Review changes"): the requirement, sleep on a sphere, is proven on an exact sphere before the ground has any height, so ground bugs and sleep bugs never mix. Sizes and threads are checked from the first phase, not only at the end.

- [x] **20.1 Gravity toward a centre, placement and the shift** (weight 16, **Opus**).
  - **Change:**
    - Add `Planet` (centre, `μ`, ground radius, sea radius, `R_min`) and `World.planet: Option<Planet>`.
    - Add `CMD_SET_PLANET` (ABI 36). It refuses a radius that is not finite or not above zero, and a surface gravity below zero.
    - `gravity_at(planet, pos)` per brief D2, passed in the island settings and packed by `wire.rs`.
    - Rigid-body gravity summed over the riders once per step on a planet (D3).
    - Energy monitor potential `−μ m / r` (D8).
    - Estimator gravity per node.
    - `CMD_SHIFT_GROUND` moves the planet centre on all three axes, in exact 1,024 m steps, with or without flat terrain (D1).
    - `set_move` accepts an angle of exactly π, and the composed rotation is normalised (D10).
    - The planet is hashed from the first set.
  - *Observable:*
    - R1: every recorded hash unchanged.
    - R2: fall time within 1e-6 of the analytic value; orbit radius within 0.1% over 10 orbits; no energy gain over 10 minutes; at radii 100 m, 10 km and 1,000 km.
    - R3: the milestone 5 switch test passes on a 100 m planet.
    - The `wire.rs` reply test covers the planet, and R2 gives one hash on 1, 2 and 8 threads and in WebAssembly.
    - A craft placed at the south pole stands upright.
    - One engineering-record line with the measured numbers.
- [x] **20.2 No more "down is −y"** (weight 10, **Sonnet**, Opus reviews the diff).
  - **Change:** two helpers, `up_at(planet, p)` and `altitude(planet, p)`. With no planet they return `+y` and `p.y` with today's exact arithmetic. They replace:
    - `−gravity_at(ZERO).y` in `water.rs` and `hull.rs`, which becomes `|g(p)|` along `up_at`, taken once per compartment at its centroid (D6);
    - the `y` in aero density, `aero.rs` (D7), and wind in the local tangent frame;
    - the `p.y < height` afloat test in `sleep.rs`;
    - the `p.y + patch` wheel stamp offset;
    - the remaining `.y`-as-height reads that a grep for `\.y\b` in `core/src` finds.

    With a planet, an ungrounded vessel never sleeps, whatever the dynamic pressure (D4). The water and ground lookups stay flat in this phase.
  - *Observable:*
    - R1: every recorded hash unchanged.
    - A unit test per helper.
    - On a planet with no air, a hopper coasting after engine cut stays awake until it lands.
    - The grep list is logged, with every remaining `.y` justified (bounding boxes, render output).
- [x] **20.3 Parked craft on an exact sphere** (weight 20, **Opus**).
  - **Change:**
    - The ground is option A first: an exact sphere with materials, `surface_at(p: Vec3)` for both kinds of ground, `Ground { Flat(Terrain), Planet(PlanetGround) }`, with every caller moved to the 3D lookup.
    - The parked tier (D4): park rule, frozen nodes, skipped islands, the wake list, a new mode of `CMD_SET_SLEEPING`. Joints may park.
    - Put the six test craft (two hoppers with legs, the wheel-unit rover, the catch tower holding its booster, a stack of two crates, a lone tank) at the six places of the 250 m planet with the staged transform (D10).
  - **Measure:** R5 and R6 on the exact sphere, at 100 m, 250 m and 1,000 km. A parked craft woken passes the milestone 5 switch test.
  - *Observable:* R5 and R6 pass, with the table of numbers in the engineering record. This is the requirement, so this phase is not ticked on a partial pass.
- [x] **20.4 Ground with height** (weight 20, **Opus** for the curved surface, seams, patch and stamp, **Sonnet** for the planet ground generator and the TypeScript twin).
  - **Change:**
    - Face grids of up to 129 by 129 radial heights with gnomonic face coordinates, the curved surface `q = c + (R + h) · dir`, canonical edge vertices, corner ownership and world-order normalising (D5).
    - The fine patch: placed and moved by command, overhanging its face edge, stamps lower radial heights.
    - A host generator for planet heights (smooth hills from a seed, a flat landing zone at each of the six test places).
    - `src/terrain.ts` mirrors the lookup.
  - *Observable:*
    - R1: every recorded hash unchanged.
    - R4: no surface step above 1e-9 m at every face edge and corner; a ball and a 0.4 m wheel cross them with no wake.
    - R6's sag check at 100 m, 10 km and 1,000 km, away from any grid vertex.
    - R5 repeated on the hilly ground's landing zones, cell centres and cell corners.
    - The twin matches the core within 1e-9 on 10,000 random points.
    - A rut stamped across a patch edge and across a face seam stays continuous.
- [x] **20.5 Round water and air** (weight 8, **Sonnet**, Opus reviews).
  - **Change:**
    - A round still sea with depth along the local up (D6).
    - Buoyancy, water drag, flooding and the afloat test read it.
    - Altitude-based air density (D7).
    - Optional slice, only if the rest passes early: waves in a local tangent frame.
  - *Observable:*
    - R8: the raft's draft within 2% of flat at the same local g.
    - The raft parks afloat.
    - A sealed tank held under water gains no net spin.
    - Density at five altitudes matches the formula to 1e-12.
- [x] **20.6 Driving round and landing on the far side** (weight 10, **Opus** for the feel and the patch-following rule, **Sonnet** for the scenes).
  - **Change:**
    - The rover drives a great circle on the 250 m planet, crossing four seams, with the host moving the fine patch ahead of it.
    - A hopper on compact legs hops to the far side and lands, with air and without.
  - *Observable:*
    - R7: the rover is back within 5 m of its start, with ruts continuous across seams.
    - The hop never sleeps in flight and lands with no break, its stroke inside its limit.
    - One hash on two runs.
- [x] **20.7 Determinism, sizes and cost** (weight 4, **Sonnet**; **Opus** if a hash differs).
  - *Observable:*
    - R9: every new scene gives one hash on 1, 2 and 8 threads, natively and in WebAssembly, for radii 100 m, 10 km and 1,000 km.
    - R10: planet mode adds under 5% to B3, and a parked fleet of 16 costs less than the same fleet in rigid sleep, median of 5 through the test queue.
- [x] **20.8 The Tiny planet page and video** (weight 12, **Sonnet**; re-records, ticks and indexes **Haiku**).
  - **Change:**
    - A new page, "Tiny planet":
      - the cube-sphere mesh drawn with the render origin subtracted, the patch drawn over it and the camera up following the local up;
      - the six resting craft;
      - a knock button, the rover lap, the far-side hop and the raft on the sea;
      - a "parked" overlay, and the hash shown and equal to Node's.
    - A narrated video, with a local Kokoro voice per segment and the audio stream checked, kept in `artifacts/videos/round-planets/`.
  - *Observable:* the page in a headless browser ends on Node's hash; the roadmap's five checks are ticked with evidence; the video has a non-silent audio stream.

Weights add up to 100. Tick a phase only when its observable is seen.

## Consumer follow-up, outside the original score

- [x] **20.9 Local terrain and atomic rebasing.** A host can replace nearby indexed triangle
  windows between steps and keep the planet underneath. Reject incomplete uploads and invalid
  frame shifts without moving the craft. Keep remote sites parked. Run a two-node drop across
  a rebase on 1, 2 and 8 threads and WebAssembly with the same hash. Compare a moving rover
  with an unshifted control during a window handoff on 600 km and 6,371 km radius worlds.

## Open questions

1. **Is the page planet 250 m in radius right?** Default: yes. It is small enough to see the curve and big enough that gravity at the tower top is still 0.57 g.
2. **Waves on a round sea in this milestone?** Default: no. A still sea meets the check, and waves are the optional slice of 20.5.
3. **Should the core move the fine patch itself?** Default: no, the host moves it, as it moves the deform grid today. Answered in 20.6: no. The host follows the craft; the core only adds a carry flag (b = 1 of `CMD_SET_DEFORM_GRID`) so a re-anchor onto the next face keeps the ruts.
4. **Does the parked tier help flat scenes too?** Default: not in this milestone. It is switched on only with a planet, so flat hashes stay unchanged; a later plan may offer it to flat scenes as an opt-in.

## Rules this plan keeps

- Deterministic: only `+ − × ÷` and `sqrt` (no trig) in the new ground and gravity code, a fixed face order and a fixed iteration order.
- Every recorded flat hash stays unchanged. R1 runs after every phase.
- Gravity is never a host force.
- A parked craft wakes on contact, a command, a joint or a ground change, never by drift.
- No rendering code in `core/`.
