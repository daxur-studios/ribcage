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

## 2026-12-22 — 40.0 Time a coast

- **[verification]** Cost of one step, one thread, queued exclusive, median of 7 runs. The coasts are 10 s falls from about 1000 m in vacuum, timed over the last 5 s. The climbs are Plan 029's rocket, timed from 4 s to 12 s. Every replay ended on its recorded hash.

| Scene | Substeps | Native: ms | WebAssembly in Node: ms | Steps per 12 ms (WebAssembly) |
|---|--:|--:|--:|--:|
| Tall rocket, no planet (rests) | 4 | 0.130 | 0.137 | 87 |
| Tall rocket, planet | 11 | 2.622 | 2.212 | 5 |
| Two-stage rocket, no planet (rests) | 4 | 0.064 | 0.086 | 140 |
| Two-stage rocket, planet | 15 | 1.635 | 1.512 | 7 |
| Hopper, no planet (rests) | 4 | 0.085 | 0.100 | 120 |
| Hopper, planet | 19 | 3.546 | 2.919 | 4 |
| Tall rocket climbing in air | 17 | 3.307 | 3.225 | 3 |
| Tall rocket climbing in vacuum, no planet (rests) | 4 | 0.110 | 0.138 | 87 |

- **[decision]** Go for 40.1. In WebAssembly the planet coast costs 16 (tall rocket), 18 (two-stage) and 29 (hopper) times the resting coast, against a stop line of 2. The saving is larger than the substep ratio because a resting craft also solves almost no beams.
- **[finding]** The runs were noisy: the native runs of one scene spread by 21% to 59%. The gap is far outside that.
- **[finding]** Climbing in air, the rocket's highest load is 0.083 of yield, against a sleep level of 0.25. The largest change is 0.019 a step, over the 0.005 quiet limit, but 99.9% of segment steps are quiet. So a steady climb looks able to rest most of the time. That is one craft with no wind, and 40.2 still has to show it does not chatter.
- **[finding]** No browser timing. `scripts/scale-browser.mjs` stopped with "the browser exited (0)" because Edge's launcher hands off to a child, the failure ER 038 records for other harnesses. ER 029 saw about 0.2 ms a step of extra cost there for the resting rocket. If that is a fixed cost, the tall rocket's gain in a browser is nearer 7 times than 16.
- **[verification]** To reproduce: `scripts/coast-cost.ts record`, then its `time` mode and `core/examples/m8_bench.rs --from 300` (240 for the climbs) on the recordings, all from a release build. The script typechecks. No test suite ran, because no engine or library code changed.
