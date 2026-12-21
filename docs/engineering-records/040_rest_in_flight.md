---
type: EngineeringRecord
title: Rest in flight
description: Evidence and decisions for Plan 040 - what a coasting craft costs today, why flight bans sleep, and which craft would gain from resting.
timestamp: 2026-12-21T00:00:00.000Z
plans: [/docs/plans/040_rest_in_flight.md]
tags: [performance, sleep, flight, planet, warp]
---

# ER 040: Rest in flight

Append-only. Newest section last.

## 2026-12-21 — Plan written after a performance audit

- **[finding]** With a planet set, `sleep_flight` counts every ungrounded vessel as in flight, so nothing on it sleeps even in vacuum (Plan 020, D4).
- **[verification]** Substep probe on six committed craft fixtures, in WebAssembly. Each craft was dropped by `prepareDrop` from about 1000 m with sleeping on (mode 1) and stepped 600 times. Substeps are the mean over the last 120 steps. The planet was 600 km in radius at 9.81 m/s². The air was sea-level standard with no wind and no planet.
  - Vacuum, no planet: hopper, tall rocket, two-stage rocket and raft 4 substeps, one body each. Plane 20 with 6 of 24 segments asleep. Rover 16 with none asleep.
  - Vacuum, planet: hopper 19, tall rocket 11, two-stage 15, raft 11, plane 20, rover 16. None asleep.
  - Air, no planet: the same counts as with the planet. None asleep.
  - Highest load reading in the last 2 s, as a share of yield: 0.000 for all craft in vacuum. In air: hopper 0.613, plane 0.085, tall rocket and raft 0.005, two-stage 0.004, rover 0.001.
- **[finding]** Lifting the flight rule alone would not lower the substep count of the plane or the rover. The plane's wings are flagged never to sleep and the rover is jointed, so both hold their count where sleep is allowed. The gain is for rockets, landers and similar craft with no live joints.
- **[finding]** Not measured: milliseconds, thrust, a climb, wind, tumbling, landings after a rest, and parking mode (2), which also keeps every jointed craft live. Phase 40.0 starts with the milliseconds.
- **[decision]** Airless coasts come first and air is a separate go or stop, because loads in vacuum read zero while air can load a craft between two steps.
- **[decision]** A new sleeping mode rather than a change to the old ones, so no recording or golden moves.
- **[decision]** Numbered 040: 037 is used by two plans on other branches, 038 is on master and 039 is on another branch.
