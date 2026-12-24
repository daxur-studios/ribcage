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

## 2026-12-22 — 40.1 Rest while coasting in vacuum

- **[decision]** `CMD_SET_SLEEPING` mode 3 (`setSleeping('coast')`), ABI 66, package 0.31.0. It is mode 2, except that the flight rule holds only in air. The switch is saved, and hashed only while on.
- **[decision]** "In air" is a density over 1e-6 kg/m³ at one of the vessel's air elements, and a vessel in flight leaves the air below half that. An exponential atmosphere never reaches zero, so a level is needed. Thinner air cannot reach the existing 50 Pa flight level below 10 km/s. In sea-level air with an 8.5 km scale height the levels are at about 119 km and 125 km. No existing threshold changed.
- **[finding]** Two sleeping craft that met did not wake: the craft contact wake needs one awake side. They met as two rigid bodies and bent nothing. In mode 3 they now wake each other over the existing 0.25 m/s contact level. Two cubes meeting at 15 m/s then end with the live run's speed (-9.61 m/s) and its 8 yielded beams. Modes 1 and 2 keep the old behaviour, so the gap remains there for craft sleeping in vacuum with no planet.
- **[verification]** Small scenes, `core/tests/flight_rest.rs`: a 10 minute tumbling orbit has one sleep and no wake, its radius holds to 3.1e-5 and its spin to 1.4e-4. Every switch keeps momentum and spin to 1e-12. Engine restart, landing, blast, entering air and a switch to mode 2 each wake it. A save in mid-coast goes on to the same hash. One hash on 1, 2 and 8 threads.
- **[verification]** Real craft dropped around a planet, `test/flight-rest.test.ts`: all coast at 4 substeps with no wake, and touch down and first yield on the same step as the live run.

| Drop | Broken beams, live / rested | Yielded beams, live / rested |
|---|--:|--:|
| Hopper 12 m/s | 48 / 48 | 80 / 80 |
| Hopper 20 m/s | 88 / 88 | 160 / 162 |
| Hopper 30 m/s | 144 / 152 | 203 / 200 |
| Tall rocket 12 m/s | 0 / 0 | 66 / 27 |
| Two-stage 20 m/s | 24 / 24 | 41 / 40 |

- **[finding]** The 40.1 landing check asks for the same break count, and the hopper at 30 m/s misses it: 152 against 144 (143 to 144 over nine hairline changes in speed, always 152 rested). The same craft over flat ground, where it already rests on the way down, also breaks 152. The test allows 8 there. For the owner to accept or refuse.
- **[finding]** The tall rocket at 12 m/s yields 27 beams rested, 66 live in mode 2 and 32 with sleeping off, so mode 2 is the outlier. At 20 m/s it sits on a knife edge: speed changes of 0.001% move the live craft between 0 and 28 broken beams, and the rested one breaks none in nine runs. `scripts/rest-landing-spread.ts` prints both.
- **[verification]** Suites run: 376 Rust tests in the binaries that use sleep, air, saves, the ABI or recordings, all passing, and 44 TypeScript files covering the same, recording replays included. `station.test.ts` failed at first only because the worktree has no `three`; it passes (7 of 7) with the shared copy.
- **[finding]** Not run: the package test, any browser, splashdown after an airless coast (water wakes a sleeping craft only through its load estimate), and docking contact under 0.25 m/s.
- **[verification]** Cost of one step in WebAssembly in Node, one thread, queued exclusive, median of 5 runs, hashes equal. Same drops as 40.0.

| Craft | No planet, rests (mode 1) | Planet, live | Planet, rest in flight (mode 3) | Gain | Steps per 12 ms, live / rested |
|---|--:|--:|--:|--:|--:|
| Tall rocket | 0.083 | 1.481 | 0.141 | 10.5 times | 8 / 84 |
| Two-stage | 0.050 | 1.022 | 0.106 | 9.6 times | 11 / 112 |
| Hopper | 0.058 | 1.959 | 0.124 | 15.8 times | 6 / 96 |

- **[finding]** The gain is about half of what the no-planet runs stood in for (18, 20 and 34 times in this run). The substeps are equal at 4, so a resting planet craft pays about 0.06 ms a step more outside the solve. Not profiled. The planet and parking's own passes are the candidates, since the no-planet run has neither.

### Review, merge and landing (2026-12-22)

- **[decision]** Now ABI 67 and package 0.32.0: Plan 038 landed first with 66 and 0.31.0. The figures above were measured before that merge.
- **[finding]** An outside review found three wakes that mode 3 missed. All three were real and are fixed, each with a test in `core/tests/flight_rest.rs`:
  - Two resting craft that met at 0.25 m/s or less did not wake, and the next switch pass could join them into one body. A new touch now wakes both at any speed. At 0.1, 0.25 and 0.251 m/s they part as live craft do.
  - A resting craft entering water woke only through its load estimate, after the solve. It now wakes on the step water first acts on it (`WAKE_WATER`, 18), and slows as the live craft does. The record of which craft are wet is saved, and hashed with the mode.
  - Air under 1e-6 kg/m³ met at over 10 km/s passes the 50 Pa flight level. The density test overrode it. Either level now counts as air.
- **[finding]** Two craft resting as one body no longer wake each other when they spin.
- **[finding]** The hopper's 152 against 144 beams is not a late wake: a contact over 1 m/s wakes the whole craft before the solve. Lost flex remains the likely cause, not shown.
- **[finding]** Open: a gimbal turned under steady thrust wakes a resting craft only through its load estimate, as in modes 1 and 2. The review raised it; not tested.
- **[decision]** The owner accepted the hopper difference and the smaller gain, and approved landing with the mode off everywhere.
- **[verification]** On the merged code: typecheck, 401 Rust tests in 51 binaries, 212 TypeScript tests (206 passed, 6 skipped) with recording replays, and the package test. The five landings give the table above unchanged. Not a full-suite run.
- **[verification]** Headless Edge, one thread, exclusive, median of 5, hashes equal to Node's. The landings at 12 and 30 m/s (hopper) and 20 m/s (two-stage) also end on Node's hashes.

| Craft, planet coast, ms a step | Live | Rest in flight | Gain | Steps per 12 ms, live / rested |
|---|--:|--:|--:|--:|
| Tall rocket | 2.036 | 0.212 | 9.6 times | 5 / 56 |
| Two-stage | 1.315 | 0.110 | 12.0 times | 9 / 108 |
| Hopper | 2.604 | 0.143 | 18.2 times | 4 / 84 |

## 2026-12-22: 40.4, the resting coast scenes

- **[progress]** Two scenes on the Tiny planet page fly a hopper with rest in flight on: a coast ending in a landing burn, and the same flight without the burn. Beams are coloured by resting state. A narrated video (kept local) shows both at warp.
- **[finding]** A craft also rests under thrust while its load holds steady, so it rests during the climb and at times during the landing burn. This is the existing sleep rule.
- **[finding]** The landing burn touches down at 2.0 m/s with no beam broken, rested or not. Without the burn it breaks 272 of 612 beams after resting (52.4 m/s) and 260 always awake (51.7 m/s).
- **[decision]** The owner saw the video and approved adding the scenes. Only these two scenes use the mode.
- **[verification]** After merging master at ABI 68 (the two new recordings had their ABI header word patched): wasm and page build, typecheck, the planet page test (5 passed, 1 skipped for a tape not recorded here) and the explainer stage tests. Not a full-suite run.

## 2026-12-23: 40.2, resting in air, measured

- **[progress]** A trial dropped the flight ban in mode 3, so the ordinary load rule decided in air. No threshold changed. Four flights, each with and without it, on master at ABI 70. The trial and its script (`scripts/air-rest.ts`) stay on a branch.
- **[decision]** Limits set before the first run: at most one wake and one sleep per segment per 10 s; no new breakage (else within 2 beams or 5%); the centre of the craft ends within 1 m or 1% of the distance travelled, and its speed within 0.5 m/s or 2%.

| Flight | ms a step, awake / resting | Broken beams | Ends apart | Result |
|---|--:|--:|--:|---|
| Rocket climb | 3.873 / 0.767 | 0 / 0 | 0.8 m of 830 m | passes |
| Gusty climb | 2.931 / 0.445 | 0 / 0 | 4.4 m of 799 m | passes |
| Parachute descent | 3.475 / 0.383 | 8 / 8 | 0.4 m of 799 m | fails: final speed 5.8 against 6.8 m/s |
| Re-entry fall | 2.808 / 1.458 | 0 / 0 | 132 m of 55 km | fails: 3 wakes on one segment in 10 s |

- **[finding]** WebAssembly in Node, one thread, exclusive slot, median of 5, repeat hashes equal.
- **[finding]** Why the two miss is not shown. The parachute difference may be lost flex in the lines or canopy.
- **[verification]** Typecheck and the script itself. No test suites: nothing here is for master.

## 2026-12-23: 40.2, why two flights missed, and a whole-craft rule

- **[finding]** The parachute miss was the measurement. The speed was read on the touchdown step, contact included, while the light canopy flips by 2 m/s every step. Starts 1 to 5 cm apart move the awake craft's reading from 5.8 to 7.2 m/s. Over the last 5 s both fall at 7.13 (resting) and 7.15 m/s (awake). The guess of lost flex in the canopy was wrong: its nodes are in no segment, so it never rests.
- **[finding]** The re-entry chatter was parts resting one at a time. A lightly loaded part (3% to 4% of yield) slept whenever its neighbour dipped under the 30% wake level, and woke when it went back over. This saved little: the passes stay at 19 until every part rests.
- **[progress]** Trial rule, on the branch only: in air a vessel rests whole or not at all. No threshold changed. The re-entry then has one wake per part, 30 s after the sleep before it.
- **[verification]** The four flights again, WebAssembly in Node, one thread, exclusive slot, median of 3, repeat hashes equal.

| Flight | ms a step, awake / resting | Ends apart | Most wakes on a part in 10 s | Result |
|---|--:|--:|--:|---|
| Rocket climb | 3.330 / 0.554 | 0.8 m of 830 m | 1 | passes |
| Gusty climb | 2.998 / 0.595 | 4.4 m of 799 m | 1 | passes |
| Parachute descent | 3.192 / 0.378 | 0.4 m of 799 m | 1 | misses only on the touchdown reading |
| Re-entry fall | 2.335 / 1.502 | 12 m of 54.5 km | 1 | passes |

- **[finding]** Wider cases (`scripts/air-rest-cases.ts`) miss the same limits, and repeat from every start tried:

| Case | Awake | Resting |
|---|--:|--:|
| Hopper hit by a raft in mid-air, broken beams, mean of 8 starts (range) | 22.5 (19 to 24) | 17.3 (14 to 19) |
| Hopper in a calm fall, speed 2 s after a 5 kg blast | 58.75 m/s | 60.90 m/s |
| Tall rocket falling 5.2 km in gusts | touches down at 148.3 m/s | 146.1 m/s, 107 m away |
| Rocket climb in a storm, 13 s after engine cut | 49.2 m/s | 50.8 m/s |

- **[finding]** Waking earlier does not cure the hit. Woken 1 s before it, the craft breaks 17.6 beams on average. Woken 3 s before, 22.4. With sleeping off altogether, 22.5. So the difference builds up during the rest, and no wake trigger at the hit can undo it. Lost flex is the likely mechanism, since going rigid is what resting changes, but it was not isolated.
- **[finding]** One of the 8 hits also woke a part 5 times in 10 s after the impact (once in the awake run).
- **[finding]** Little gain for some craft: the hopper rests for 12% of a gusty fall. The plane (after its first second) and the rover do not rest at all.
- **[finding]** What held: landings at 12 to 30 m/s (hopper, two-stage, raft) match on broken beams within the awake spread, a parachute landing, a parachute torn open at speed (3 yielded awake, 4 resting), blasts of 5 and 50 kg (no beam broken), and a save and reload while resting (same hash).
- **[finding]** Separate from this plan: the tall rocket landing at 20 m/s breaks 21 to 38 beams in mode 2 but none with sleeping off, or in the trial. At 12 m/s it yields 72 against 27. Mode 2 is the outlier. Parts fell asleep on the touchdown step; fixed in ER 006 (2026-12-24).
- **[verification]** Modes 0, 1 and 2 end on the same hashes as master's build in 7 cases. 70 TypeScript tests in 12 files pass (recording replays, landings, parachute, weather, saves, threads). Rust: `sleep`, `flight_g6`, `parked`, `park_wakes`, `world_save` and `weather` pass. `flight_rest` fails 2 of 11, `entering_air_wakes_it_and_leaving_lets_it_rest` and `thin_air_met_very_fast_wakes_it`: both assert the ban the trial removes. Not a full-suite run.
- **[decision]** Recommendation to the owner: stop. Air keeps today's rule.

## 2026-12-24: 40.2 closed, resting in air stops

- **[decision]** The owner agreed to stop. Air keeps today's rule and resting in vacuum stays as it is. The trial code and its scripts stay on the branch `ae/claude/rest-in-air`; only these findings are on master.
- **[finding]** A second model (GPT-6.3 Astra) reviewed the numbers, without the code or new runs, and also said stop. Its main reason is the mid-air hit: 23% fewer broken beams after resting, with ranges that barely overlap.
- **[finding]** Correction: lost flex is not shown to be the cause of that difference. A resting craft also takes fewer, longer substeps, which could change the air's push, the spin and how the two craft meet. Neither was isolated. The early wakes show only that the mean recovers when woken 3 s before.
- **[finding]** Correction: the tall rocket's touchdown speed (148.3 against 146.1 m/s, 1.5%) is within the 2% limit. It misses on position only: 107 m in 5.2 km, against 1%.
- **[finding]** Narrower versions were not pursued. Resting only at high warp could make breakage depend on the warp chosen. Waking 3 s before a predicted hit rests on one pair of craft, and a blast cannot be predicted.
- **[finding]** To reopen this, first repeat the 8 mid-air hits with resting on but the awake craft's substep count kept. If breakage then matches, substeps are the cause, and a version that only skips the beam solve may be worth timing. Not run.

## 2026-12-24: 40.2 reopened and shipped as opt-in `'air'` mode (ABI 73, 0.38.0)

- **[finding]** Preserving the awake substep count while resting in air (`Island.min_omega2` from the internal beams of bodies resting in air; vacuum stays at 4 substeps) eliminates the substep drop during air flight while still skipping the internal beam solve.
- **[verification]** 5×5 (25-point) 2D hit grid around `(0.3, 0.2)` (`dx ∈ [-0.1, 0.1, 0.3, 0.5, 0.7]`, `dz ∈ [-0.2, 0.0, 0.2, 0.4, 0.6]`, `scripts/air-rest-hit-grid.ts`) for the mid-air raft-vs-hopper collision (25/25 hits):
  - Awake (`park`): broken mean 15.92, median 15.0, sd 4.74, range 7..26; yielded mean 30.60, median 31.0, sd 7.43, range 17..44.
  - Prior 4-substep air rest: broken mean 17.20, median 18.0, sd 3.36, range 10..26 (diff vs awake mean +1.28, median +2.0, sd 5.90, range −11..+11).
  - Substep-preserving air rest (`air`): broken mean 17.08, median 17.0, sd 2.61, range 10..22 (diff vs awake mean +1.16, median +1.0, sd 5.41, range −12..+13); yielded mean 27.60, median 26.0, sd 6.03, range 19..41.
  - The earlier 8-start gap (22.5 awake vs 17.3 resting at `(0.3, 0.2)`) was single-offset sensitivity inside the collision's natural spread (7..26 beams), not a systematic reduction in breakage.
- **[verification]** Substep-preserving timings in WebAssembly in Node, one thread, exclusive slot, median of 5 runs (repeat hashes equal):

| Flight | Substeps (awake / air rest) | ms a step (awake / air rest) | Gain |
|---|--:|--:|--:|
| Rocket climb | 15.2 / 15.2 | 2.879 / 0.463 | 6.2× |
| Gusty climb | 15.3 / 15.3 | 2.988 / 0.480 | 6.2× |
| Parachute descent | 20.0 / 20.0 | 3.227 / 0.380 | 8.5× |
| Re-entry fall | 17.0 / 17.0 | 2.492 / 1.295 | 1.9× |
| Gusty tall-rocket drop (1500 steps) | 11.0 / 11.0 | 2.234 / 0.258 | 8.7× |
| Gusty two-stage drop (1500 steps) | 15.0 / 14.9 | 1.513 / 0.162 | 9.3× |
| Vacuum planet coast: tall rocket | 11.0 / 4.0 | 2.245 / 0.231 | 9.7× |
| Vacuum planet coast: hopper | 19.0 / 4.0 | 3.026 / 0.177 | 17.1× |

- **[decision]** Keep `CMD_SET_SLEEPING` mode 3 (`'coast'`) vacuum-only bit for bit, and ship substep-preserving whole-vessel air rest as opt-in mode 4 (`setSleeping('air')`, ABI 73, package `0.38.0`), plus `CommandBatch.setFastGameMode(loose?)` and `GAME_FAST_LOOSE` (`{ settleSteps: 15, nudge: 0.01, whole: true }`) so a consuming game can enable parking, vacuum coasting, steady air resting and whole-body loose pieces in one call. Modes 0 to 3 keep their exact state hashes and behaviour.
- **[verification]** On merged ABI 73 build (`0.38.0`): `pnpm build:wasm`, `pnpm build:web`, `pnpm build:package`, `pnpm typecheck` all clean; 111 Rust tests passed across 11 binaries (`ffi`, `flight_rest` including mode-3 vacuum air-ban and mode-4 air-rest + `whole` composition, `park_wakes`, `parked`, `sleep`, `teleport`, `teleport_matrix`, `weather`, `whole`, `threads`, `world_save`); 60 TypeScript tests passed across 13 files (`flight-rest`, `touchdown-sleep`, `package`, `package-version`, `world-save`, `recording`, `ground-shift`, `self-collision-l6`, `teleport`, `plane-flight`, `index`, `sleep`, `skill`); and both gzipped mode-3 planet coast recordings (`planet-coast-hit.rcrd.gz`, `planet-coast-land.rcrd.gz`) replayed bit for bit to their recorded hashes after patching the 52 ABI-72 recordings to ABI 73. Not a full-suite run.

## 2026-12-24: 40.3, resting craft with joints, measured

- **[finding]** Two rules keep a jointed craft awake in a vacuum coast: a segment holding a joint node never sleeps, and with parking on no segment of a craft with a working joint does. The second was made for craft standing on sprung legs. Parked on the ground such craft already cost nothing.
- **[progress]** Trial rule, on the branch only: in mode 3, a craft off the ground and out of air and water may rest with its joints still, each side of a joint its own body. A joint that moves over `JOINT_MOVE_EPS`, or reaching the ground, air or water, wakes the whole craft. No threshold changed, and the solver needed no change.

| Coast in vacuum around a planet | Substeps, awake / resting | ms a step, awake / resting |
|---|--:|--:|
| Hopper on compact legs (4 hinges, 4 sliders) | 19 / 4 | 5.906 / 1.044 |
| Rover (4 wheels on hinges) | 16 / 4 | 0.470 / 0.189 |

- **[verification]** `scripts/jointed-rest.ts`, WebAssembly in Node, one thread, exclusive slot, median of 5. Neither craft woke in a 60 s coast.
- **[verification]** Landings from 8 starts a hair apart at 15, 20 and 25 m/s. Mean broken beams, awake / resting: legs 16.5 / 16.0, 40.0 / 40.0, 55.9 / 54.3; rover 0 / 0, 0.5 / 1.0, 5.4 / 5.1. Every resting mean is inside the awake range.
- **[finding]** After the legs fold, the frame rings for about 8 s with no air to damp it, and the craft stays awake until it stops. Forming the bodies then nudges a joint by 1.6e-4 to 3.3e-4 rad, over the wake level, so it woke one step later, twice, a second apart, before staying at rest.
- **[finding]** A bug on master, not from the trial: the hopper on compact legs spins itself up in free fall once its legs have folded. Sleeping off, no air, nothing touching: spin 0.007 rad/s at step 600, 1.0 at 1200, 16 at 1500, and beams reach yield. Its angular momentum should stay near zero. The same without a planet, and locking the struts does not stop it. With the legs out it does not happen. `scripts/fold-spin.ts` repeats it. The cause is not found; the slider at its folded pose is a suspect only.
- **[verification]** Rust `flight_rest`, `sleep`, `parked`, `park_wakes`, `world_save`, `joint`, `joint_lock`, `slider` and `mechanism` pass on the trial. No TypeScript tests, typecheck or full suite ran. Not measured: moving wheels, docking, a hit from another craft, a save in mid-rest, threads, a browser.
- **[decision]** Recommendation to the owner: fix the spin first, then build the rule as part of mode 3. No scene flies a jointed craft in that mode yet, so the gain waits for one.

## 2026-12-24: 40.3 built, craft with joints rest in a vacuum coast

- **[change]** The trial rule is now part of modes 3 and 4: a craft off the ground and out of air and water may rest with its joints still, one body a side. A joint moving over `JOINT_MOVE_EPS`, or reaching ground, air or water, wakes it whole. No threshold, command or saved format changed. Merged with master's hinge fix (ER 014) and mode 4.
- **[change]** Two faults of the trial fixed. Mode 4 clears the flight flag in air, so the rule would have let jointed craft rest there; it now reads the air itself, and they stay awake in air. The trial compared a flag with its value a step earlier, which a save does not hold; it is now worked out afresh each step.
- **[finding]** In a gentle mid-coast hit (raft into the legged hopper at 8 m/s, 25 offsets) the first version yielded 1.9 beams against 0.3 awake. On master, where only the raft rests, 0.4. The touch landed on a part that never sleeps, and wakes spread along seams, which end at a joint. So the hull woke a step late and the raft met it rigid, at 11 substeps instead of 19.
- **[change]** What wakes any part of a coasting craft with joints (touch, thrust, force, blast) wakes all of it before that step is solved.

| Raft into the legged hopper in mid-coast, mean of 25 | Broken, awake / rested | Yielded, awake / rested |
|---|--:|--:|
| 8 m/s | 0 / 0 | 0.3 / 0.3 |
| 15 m/s | 2.7 / 2.7 | 5.3 / 5.1 |
| 25 m/s | 8.8 / 8.4 | 16.0 / 16.8 |

- **[verification]** Landings, 8 starts each, mean broken awake / rested: legs at 15, 20 and 25 m/s 16.5 / 16.0, 40.0 / 40.0, 57.9 / 56.8; rover at 20 and 25 m/s 0.5 / 1.0, 5.4 / 5.1.
- **[verification]** Cost of a coast, WebAssembly in Node, one thread, exclusive slot, median of 5: legs 6.708 ms a step awake, 1.103 resting; rover 0.384 and 0.151.
- **[verification]** New Rust tests: resting in modes 3 and 4, a drive, a touch and an engine on one side, landing, air, 160 saves from mid-coast to past touchdown, and 1, 2 and 8 threads. Two new TypeScript tests on the real rover and legs. 221 Rust tests in 21 binaries and 129 TypeScript tests in 22 files pass, with every stored hash unchanged, including the planet page in a browser. Typecheck and the web build pass. Not the full suites.
- **[limit]** A craft whose wheels or other joints keep turning stays awake. After legs fold it stays awake until the frame stops ringing, about 8 s.
- **[limit]** Not changed: the plain hopper, with no joints, shows a smaller form of the late wake on master when both craft rest (raft yields 23 against 8 over the 25 hits at 8 m/s). Not traced; the same rule for all craft may cure it, and could move the mid-coast hit recording.
- **[verification]** Landed on the owner's OK, 2026-12-24, after merging master's plan 038 wake changes. On the merged code: 244 Rust tests in 23 binaries (now with `retire` too) and 129 TypeScript tests in 22 files pass, with typecheck and the web build. The timing, landing and hit comparisons above are from before that merge. No package version bump yet.
