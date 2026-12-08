---
type: EngineeringRecord
title: Landing gear and a full flight
description: Evidence and decisions for Plan 017 (milestone 14), and the record of the 2026-12-05 roadmap reset around visible results.
timestamp: 2026-12-05T12:00:00.000Z
plans: [/docs/plans/017_gear_and_full_flight.md]
tags: [milestone-14, gear, flight, roadmap-reset]
---

# ER 017: Landing gear and a full flight

Append-only. Newest section last.

## 2026-12-05 - roadmap reset

- **[decision]** The roadmap read 98% because it scored headless engine checks, while visible features were missing or never demoed (landing gear has tests and a pad scene but no flight and no video). New rule: every milestone ends in something visible in ribcage itself, a craft-page scene or a demo page plus a narrated video, and passing tests alone never finishes one. Nothing may need a consuming game to be seen.
- **[action]** Roadmap rewritten: the history-laden summary replaced by a short one (the history is in the milestone rows and the engineering records 013 to 016), a "Known flaky or failing tests" list added, version 1 redefined, milestones 14 to 19 added, and the overall percentage re-scored by ticked checks only. See the roadmap for the numbers.
- **[action]** Stale open questions cleared: the spec's Jolt question (never used), hosting and headers (islands go to workers as copies, Plan 008) and the performance budget (Plan 008) answered; the 2D bridge builder is a test bed (Plans 002, 003, 004 ticked); Plan 003's resting pile answered by 8.8; Plan 004's fuel question moved to milestone 15; Plan 013's hash question answered by 13.6; Plan 016's fold angle (10 degrees) and on-by-default questions answered. Wrecks in saves and planet rotation moved to milestone 19.
- **[action]** Plan 017 written for milestone 14. Phase weights total 100: 17.0 12, 17.1 18, 17.2 22, 17.3 18, 17.4 8, 17.5 12, 17.6 10.
- **[note]** Plan 016's L2 wing-fold proof and the fin-snap follow-up (ER 016, 2026-12-03) are now Plan 017's 17.3 and 17.0.
- **[decision]** Re-weighting, 98% to 57%: the old score counted headless engine checks, so milestones 14 to 19 were added (gear and a full flight 8, fuel and staging 7, explosions 7, control parts 6, game hooks 4, engine leftovers 6), the weights of milestones 0 to 11 were scaled to a combined 55 keeping their relative sizes, milestone 12 (weight 4) and 13 (weight 3) are scored by ticked checks only (2 of 4 and 0 of 3), and their open checks moved to 14 and 19, counted once where they were. Overall = (55 + 4 x 0.5 + 0) / 100 = 57%.
- **[decision]** Version 1 versus Later: time warp on rails and saving wrecks stay in version 1 (milestone 19); round-planet gravity and rotation, orbit propagation in the core, detail levels for distant craft, collision inside one part and threads inside one island go to Later.

## 2026-12-07 - 17.0 the fin

- **[action]** Roadmap "Where we are" refreshed first (it still read 55% and phase 26.2; milestone 22 is done and overall is 58%).
- **[finding]** Reproduced with `scripts/fin-probe.ts` (the L3 stand: flat rock, sleeping on, craft contact on, 600 steps): the reference plane breaks 22 beams with the first at step 279, the thin plane 25 from step 278, self-collision off and on alike. The gear plane yields 6 beams and breaks none. Before the snap the worst beam in the whole craft sits at 5% of yield for 278 steps, then nine fin beams pass yield in one step. No sleep, wake, freeze or contact event fires near it.
- **[finding]** **Cause: the plane was never standing on its wheels.** `placeCraft` (`src/landing.ts`), which `prepareDrop` uses to move a craft to its spot, rewrote the file's `place` as `{x, y, z, yaw}` and dropped `pitch`. The plane files carry `pitch: -1`, the quarter turn that lays the fuselage flat, so every drop spawned the plane in its build frame: upright on its nose, centre of mass 4.7 m up, engine at 8.9 m. It tipped like a pencil (tail speed 0.02 m/s at step 20, 6.6 m/s at step 278) and hit the rock fin first at step 279, at about 6.6 m/s downward. No beam was overloaded at rest, so it was neither a beam, a damping pass, a gear mount nor a break group; the fault was in the host's placement, not the craft file or the core.
- **[decision]** Fix in the host: `placeCraft` keeps the file's `pitch`. A move changes where a craft stands, never which way up it is. No core change, no ABI change. The probe's `nopitch` argument drops the pitch on purpose and still reproduces the snap.
- **[finding]** After the fix, 10 s on rock, self-collision off and on: plane, thin plane and gear plane all 0 yields, 0 breaks; the fin's worst beam peaks at 1.5 to 1.7% of yield, the whole craft's at 9% (a gear bracket). `test/self-collision-l3.test.ts` passes all 7 catalogue craft (the plane and thin plane rows were listed misses since Plan 016's 16.2): self impulse on 0 for both planes, no new yields or breaks, plane drift -98 J, thin plane +159 J (the same with it off; L3 compares on against off), off-run excess 3.7 mm and 41.1 mm.
- **[note]** The same bug touched every other pitched craft moved through `placeCraft` or `prepareDrop`: the raft (`pitch: 1`) and any page scene that drops a plane on the pad. Those scenes now spawn the right way up.
- **[finding]** Suite through the queue: `pnpm typecheck` passes; `pnpm test` 829 tests, 797 pass, failures only the four K7 far rows (15.8 result) and the page's `headon` scene in `collision-browser`, which printed nothing within 120 s under load and passes alone in 2.4 s (two rovers, no pitch; the same scene passed its hash in the next test). **No pinned hash or recording moved**: "the fixtures are what this build records" passes, so no committed scene had dropped a pitched craft through `placeCraft` into a pinned value. No Rust change, so `cargo test` was not re-run.
- **[note]** Roadmap milestone 14 check 1 stays unticked: the stand now holds, but the check also needs the "Plane on the runway" page scene and the video (17.5, 17.6). The L3 line left the known-failures list.
- **[note]** Seen in passing, not this phase's: in the L3 table the compact hopper's tail RMS is 2.5 m/s and the rover's 0.18 m/s on and off alike (they are not at rest after 10 s); the thin plane's off-run energy drift is +159 J.

## 2026-12-07 - pose guard (after 17.0)

- **[finding]** The 17.0 bug had been seen before and misread twice in Plan 016: first as the wing and tailplane flexing into each other ("a real touch"), then as the fin snapping. A cousin is Plan 014's catch arm, built upside down, which passed checks of height, speed and yields. The pattern: a wrong pose raises no error, the sim runs the wrong scene faithfully, and agents cannot see it, so it surfaces later as something structural.
- **[action]** `src/pose.ts`: `poseOf` (centre of mass and its height, size, lowest parts, support margin, tip angle), `poseText`, `assertStance` (throws `StanceError` with the pose) and `turnOf` (mass-weighted best-fit rotation between two poses, Horn's method; total turn and tilt, yaw on the ground excluded). `scripts/pose.ts [craft ...] [nopitch]` prints the spawn pose as `prepareDrop` places it. AGENTS.md has a line: check the pose before blaming a structure.
- **[decision]** `prepareDrop` checks the stance by default (option `stance`, on flat ground, so a rough spot does not count against it). `MIN_TIP_DEGREES` = 5, measured: the stock craft tip at 8.6 deg (tall rocket on its engine) to 58 deg (plane on its belly), the gear plane at 16.3; with the pitch dropped, the three planes stand on one nose node at -0.5 to -3.1 deg. The raft without its pitch lies stable on its side (29 deg), so the stance check alone does not catch every wrong pose; the end-pose check does. The assembly panel's stand height (a half-built craft) and the page's lone gallery parts pass `stance: false`. Host only, sends nothing: no setup, hash or recording changes.
- **[decision]** L3 asserts every craft ends within 5 deg of its spawn tilt, off and on. On its first run it caught one: the compact hopper ended 9.2 deg over, still moving at 2.5 m/s, because L3 never locked its folding struts (every scene locks them at step 0 through `legMech`). L3 now locks them: tilt 0.00 deg, tail RMS 108 mm/s (was 2539). This was the "compact hopper not at rest" noted at 17.0.
- **[finding]** `REST_EPS` (1 cm, Plan 016 16.2) was picked by L3 against the toppling planes. Re-checked with a 5 mm build in a separate copy of the core: L3 is identical at 5 mm and 1 cm on all seven craft (the upright planes make no self contact at rest), so L3 no longer picks the number. Kept at 1 cm: no measured reason to move it, and moving it would move hashes.
- **[finding]** Suite: typecheck passes; `pnpm test` 829, failures the four K7 far rows (15.8), the tp-tower page on EBUSY (the known browser lock flake), the scripted-hop page on a 120 s timeout (passes on rerun), and the stance throws the gallery and assembly panel then made; with those two exempt, the three files pass 22 of 22. No hash or recording moved.
- **[note]** Still not at rest at 10 s, out of scope: the rover (tail RMS 179 mm/s) and the compact hopper (108 mm/s), both upright.

## 2026-12-07 - 17.1 take-off and climb

- **[action]** `src/runway.ts`: `RUNWAY_LENGTH` 400 m, `runwayField` (flat rock, -100 to 700 m), `stanceSlope` and `prepareRunway`. A tail-dragger stance cannot be spawned level (it would rest on the main gear and fall onto the tail), so the craft is turned nose-up about x until the foremost and aftmost wheels touch together, lowered to touch, and checked with `assertStance`. Host only, `+ - * / sqrt`.
- **[action]** `src/takeoff.ts`: `runwayPlaneText` (the runway plane), `TakeoffPilot`, `recordTakeoff`; `test/takeoff.test.ts`; `scripts/takeoff-recording.mjs` writes `test/fixtures/takeoff.rcrd`. The pilot is host-side like the circuit pilot: it looks every 6 steps, rounds its outputs (0.5 deg surfaces, 50 N m brakes), sends a command only when one changes, and every command is in the recording, so the replay needs no pilot.
- **[action]** Gear parts gained `dragArea` (bracket, strut, carriage, wheel; `planeGear` sets 0.02, 0.04, 0.05, 0.06 m2) and a `mirror` flag (a leg on a bottom port of a side bay hinges the other way, so it folds outboard-up instead of into the fuselage). Drag areas moved the gear plane's setup, so `mech-gear.rcrd` was re-recorded: final hash b02dabd49c3f0cc3 to 380e1956b7ba3aa8, and the K7 teleport recording of the gear plane, `teleport-k7-gear.rcrd`, 4089e41048f77377 to 70560b35a6c0de21. No other recording moved.
- **[finding]** The stock gear plane cannot take off inside 400 m: 5 m wings on 3.6 t stall at the stance angle, and at 8 kN it does not reach flying speed. **[decision]** Retuned the craft, not the runway (the plan's rule), each change for a measured reason:
  - wings 14 m, untapered, 610 kg each: the stock wing lifts the geared plane only past the runway's end;
  - engine 12 kN (T/W 0.34): at 8 kN the roll passes 400 m;
  - tail 4 m in 5 bays with the tailplanes on its last bay (side-4-1 and side-4-3): on the 2.4 m tail the elevator arm was too short and the plane pitched up 30 to 45 deg after lift-off; heavy tailplanes (180 kg) on the long tail put the centre of mass behind the neutral point, so they stay at 100 kg;
  - fin 2.5 m in 3 bays, 2 control bays, on side-2-0 (a fin chord must equal the tail's 0.8 m bay spacing, or the join is refused);
  - main legs 1.6 m struts with 0.6 m wheels, tail legs on the tail's side bay 1 (side-1-2), both mirrored, 0.6 m wheels with a 2.4 m track on the tail pair.
  Refused on the way: a stiffer wing spar and skin (the wing aero rate budget), a 4.8 m tail in 6 bays (25 substeps), a 600 kg nose (ground loop).
- **[finding]** Elevator sign: a positive `elevator` deflection through the strip signs is nose up. Heading on the roll: the wheel contact pulls left; differential braking on the main wheels (1500 N m per degree of heading error plus its rate, capped at 4000, released at lift-off) holds the centre line.
- **[finding]** **Ailerons reverse on this plane.** +5 deg of aileron open loop rolls it right for a moment (+7 deg), then the adverse yaw of a 28 m span against a small fin rolls it left to -51 deg. Every aileron loop tried (gain 0.05 to 1.5, either sign, with and without rate damping) diverges; hands off it holds roll within about 20 deg. **[decision]** The pilot flies hands off the ailerons and holds heading with the rudder (1 deg per degree of heading plus its rate), which keeps heading within 19 deg to 150 m; without the rudder loop heading wanders to 50 to 90 deg. A plane that can bank is 17.2's job (a bigger fin or rudder, or aileron-rudder mixing).
- **[result]** The flight (`takeoff.rcrd`, 2114 steps, hash 4c63b4c5671514bb): stance 9.27 deg nose-up; throttle at step 120; **lift-off at step 964 after a 253.7 m roll at 35.7 m/s**; gear up at 30 m (step 1335); 150 m at step 2113 (35 s), where the recording ends, climbing at 12.2 deg and 56.3 m/s; 0 breaks, yields or broken joints; at most 23 substeps.
- **[answer]** Can the reference plane lift off inside 400 m? **Not as it is**; retuned as above, yes, in 254 m, with 146 m to spare.
- **[finding]** Retract in the climb:
  - Trim shift: the pitch moves at most 3.7 deg in the 6 s after the press, inside the pilot's own pitch-hold swing before it (in the open-loop probes the gear swing alone moved the pitch under 0.5 deg).
  - Drag change: none measurable. Kinetic plus potential energy at 30 and 32 s with and without the retract match within 0.3%, because `dragStation` drag is isotropic (`coef: [area, 1, 0, area/0.84, 0]`): a folded strut has the same area as one down. A drag cut on retract needs a direction-aware or stowed-off station; left to milestone 17 (control parts).
  - Self-collision of the driven joint: with the tail legs on the bottom face of bay 0 (side-0-2) the folded tail strut ends 1.5 to 2.3 cm inside the fuselage's node radii (no self-collision in this scene, so nothing stops it); on side-1-2 it clears by 13.8 cm, on side-2-2 by 26.9 cm. Side-1-2 is used: it lifts off 33 m sooner than side-2-2 (stance 9.3 against 8.0 deg).
- **[note]** For the owner of the wheel contact (`core/src/wheel.rs`, not changed here): a steady left pull on a straight roll, and a tyre instability above about 40 to 55 m/s on the ground. Neither stops 17.1 (lift-off is at 36 m/s), both will matter for 17.2's landing roll.
- **[finding]** Suite through the queue: typecheck passes; `pnpm test` 830 tests, `test/takeoff.test.ts` passes in 35 s (it records the flight, compares the fixture and replays it). Failures: the four K7 far rows (15.8 result), the scripted-hop page (120 s timeout under load, known), the selfleg page on EBUSY (the known browser lock flake), the effects layer's core-time check on the rover (0.46 against 0.38 ms under load), and K9's gear teleport recording, which moved with the gear drag areas and was re-recorded (K7 near then 16 of 16). `cargo test --release --test mech_scenes` 8 of 8 on the new `mech-gear.rcrd`, `teleport_matrix` 17 of 17 on the new gear teleport recording.

## 2026-12-07 - 17.2 circuit, approach and landing

- **[action]** `src/runway-flight.ts`: `FlightPlan`/`FLIGHT`, `FlightPilot` (phases roll, climb, upwind, turn1, downwind, turn2, final, flare, rollout, stopped) and `recordFlight`; `test/runway-flight.test.ts`; `scripts/flight-recording.mjs` writes `test/fixtures/flight.rcrd` (538 KB, the whole flight's step lists). Same pilot rules as 17.1: looks every 6 steps, rounded outputs, commands only on change, all recorded.
- **[decision]** Brakes: the wheel joints' rotor drive (the 17.1 take-off brakes) is the brake; no new part. Both main wheels 3000 N m from the touchdown (full above 10 m/s, falling with speed below it); steering adds up to 3000 N m to one wheel and takes as much from the other; **each wheel capped at 4500 N m**: one wheel braked past about 4500 yields the main-gear bracket's seam (beams 512 to 524).
- **[finding]** **Mains-first touchdowns bounce**: pitch went 7 to 17 deg with full down elevator. The flare now eases the sink to 0.6 m/s, then holds the wheels half a metre up until the speed falls to 33 m/s, so the plane lands tail-low on three points.
- **[finding]** **On the wheels the ailerons work**: after the touchdown the plane rolled onto one wing and ground-looped. The wheels resist the adverse yaw that makes the ailerons reverse in the air (17.1), so a wings-level aileron loop on the ground (0.5 deg per degree of roll, from 5 m/s up) holds it.
- **[finding]** Braking is weak at first: in the three-point attitude at 33 m/s the wings still carry about half the weight. The rollout elevator holds 3 deg under the touchdown pitch above 20 m/s to unload them, then the nose down.
- **[finding]** **Touchdown sink limit** (hold-off off, sink target varied): 0.87 and 1.21 m/s clean; 1.63 m/s yields 4 tailplane seam beams; 2.53 m/s 53 events. The gear's clean limit is about 1.2 to 1.5 m/s; the test bounds the sink at 1.2. Lateral: final and rollout aimed at x = +10 and -10 m both landed with 0 events, the stop 10 to 30 m off the aimed line.
- **[deviation]** **The gear stays down for the whole circuit.** With the gear folded the plane needs a steady left rudder (about 10 to 15 deg at 50 m/s) and with the gear cycle in (fold at 25 m, lower on the upwind leg) only one circuit of four landed clean; the others lost the turns or touched down off the runway. The retract and deploy code stays in the pilot (`retractHeight` Infinity in `FLIGHT`); G3's deploy half is not proven by this phase. The retract half is 17.1's.
- **[oracle-candidate]** How should a rudder-only pilot fly a 28 m span plane with reversing ailerons through a gear cycle and two turns: bank by rudder against a trim that changes with the gear, or change the plane (fin, rudder, aileron-rudder mix)?
- **[finding]** Test: `test/runway-flight.test.ts` passes alone in 132 s (flies, compares the fixture, replays it); typecheck passes. The full suite was not rerun: nothing else imports the new module.
- **[result]** The flight (`flight.rcrd`, 16324 steps, 272 s, hash c0555773440ea6f5): lift-off at step 964 after 253.7 m at 35.7 m/s; circuit at 60 m and 40 m/s; 2 deg glide path to z 150; **touchdown** at step 15072, z -11.1 m (centre of mass, wheels at the threshold), x -2.8 m, **sink 0.56 m/s**, 33.1 m/s; **gear stroke 0.029 m** deepest in the 3 s after the touchdown (0.096 m at rest; the wings still carry the weight at that speed; travel 0.3 m); **stopped** at step 16323, **310.4 m** after the touchdown, at z 299.3, x -10.2; 0 breaks, yields or broken joints; at most 23 substeps.

## 2026-12-07 - 17.3 crash cases

- **[decision]** Scope, agreed with the owner: 17.3 builds the gear plane's two new cases, a belly landing and a gear-snap hard landing. The wing-root crash already passes at the solver rate on Plan 016's reference plane (`self-wing.rcrd`, L2) and is not rebuilt on the gear plane; its 30 Hz half stays in milestone 19.
- **[action]** `src/runway-flight.ts`: `FlightPlan` gains `straight` (no circuit: climb, then a straight final at heading 0), `foldZ` (fold the gear at that z on the final) and `bodyClear` (flare on the craft's lowest point, not the wheels); `recordFlight` takes a terrain and reports `firstBadStep`, `badList` and `vessels`; `BELLY_LANDING`, `HARD_LANDING` and `crashField()` (a flat field 4 km long) are exported. `scripts/crash-recordings.mjs` writes `test/fixtures/plane-belly-landing.rcrd` and `plane-hard-landing.rcrd`; `test/crash-landing.test.ts` flies both, compares and replays them (44 s and 57 s).
- **[finding]** Folding the gear after the climb rolls the plane (both legs are mirrored and fold to one side) and it drifts to a 65 deg heading; a slow rudder trim made it worse and was removed. **[decision]** The belly landing folds the gear late, at z 1900 on a straight final aimed at z 2500.
- **[finding]** The aluminium gear never breaks: carbon brackets at the default area are stronger still. **[decision]** The main gear's bracket is a carbon fuse (`GEAR_FUSE_AREA` in `src/takeoff.ts`). Area 2e-4 breaks at rest, 3e-4 in a straight-in rollout, 4e-4 in the circuit flight's braked rollout (step 15493, three bracket beams), **5e-4** holds the take-off, the circuit flight and the belly landing with 0 events and breaks at a 6.2 m/s sink.
- **[finding]** Hard-landing sink: glide 6 deg (4.4 m/s at touchdown) breaks the bracket and the tail as well (145 events, 4 vessels); **glide 9 deg, no flare (6.2 m/s)** breaks only the main leg's bracket (13 events, 2 vessels) and is the scene.
- **[result]** Belly landing (`plane-belly-landing.rcrd`, 4274 steps, hash 1e657d7cfafcb2ed): touchdown at 37.3 m/s, sink 1.89 m/s; slides 164 m and stops 75 m right of the line; 0 events, 1 vessel; 23 substeps at most.
- **[result]** Hard landing (`plane-hard-landing.rcrd`, 5361 steps, hash 5cc1d5c432e872e9): touchdown at 43.1 m/s, **sink 6.21 m/s**; first event a break of gABracket-fuselage at step 4827; the leg leaves as **vessel 2**; the plane slides 147 m and stops; 13 events.
- **[finding]** The fuse moved the 17.1 and 17.2 recordings (re-recorded, tests pass): `takeoff.rcrd` 4c63b4c5671514bb to **947874c1dcd79636** (lift-off step 975 after 253.8 m); `flight.rcrd` c0555773440ea6f5 to **669fb210c820d0e9** (16625 steps, touchdown sink 0.59 m/s, stopped 303.6 m later at x -5.2, 0 events).
- **[note]** The flight result has no self-penetration figure; G5's penetration and wing-pose columns belong to the wing case, recorded in Plan 016.

## 2026-12-07 - 17.4 determinism and cost

- **[action]** `core/tests/flight_g6.rs` (modelled on `self_l6.rs`): each fixture replays on the six `self_l6` set-ups (1, 2 and 8 threads forward, 1 thread reversed, 1 and 8 threads permuted) with every command accepted, checking every checkpoint and the final hash. `scripts/flight-cost.ts` replays the three recordings in WebAssembly and times each phase. Both ran through the queue (`cargo test --release --test flight_g6`: 4 passed, 710 s).
- **[note]** The first launch of the queue job was started twice by mistake; the coordinator killed the second copy, and the two shared the log files, so `g6.log` was mixed while both ran. The count here is the surviving run's: `test result: ok. 4 passed` and a complete `cost.log`.
- **[result]** G6, native: every fixture ends on its recorded hash on every thread count and order, no divergence.
  - `flight.rcrd` (16625 steps) 669fb210c820d0e9; `plane-belly-landing.rcrd` (4274) 1e657d7cfafcb2ed; `plane-hard-landing.rcrd` (5361) 5cc1d5c432e872e9; `takeoff.rcrd` (2123) 947874c1dcd79636.
  - The wing-fold crash is `self-wing.rcrd`, already replayed on the same set-ups by `self_l6.rs`; not duplicated.
- **[result]** G6, WebAssembly: `test/runway-flight.test.ts`, `test/takeoff.test.ts` and `test/crash-landing.test.ts` already replay `flight.rcrd`, `takeoff.rcrd` and both crash recordings to their hash; no assertion added. `scripts/flight-cost.ts` also replayed all three in Node to their hash on every run. The headless-browser half of G6 waits for 17.5's page scenes.
- **[finding]** **Self-collision is off in all four recordings.** `runwayFlight` builds the craft without the `collide` option, so no `CMD_SET_SELF_COLLIDE` command is in any list (0 found) and the core's default is off. The plan's "self-collision on" cost row was therefore not measured. Not turned on and not re-recorded. The reference's plain row (2.1 ms) is also with it off, so the comparison is like for like on that point.
- **[result]** Cost, WebAssembly in Node, one thread, release build, ms per step, mean over each phase, median and fastest of 3 runs (phase boundaries from the pilot's marks; gear fold and deploy steps: none in `flight.rcrd`, whose gear stays down, so no retract or deploy phase exists there; the belly landing folds at step 3387, inside "final"):

| Recording, phase (steps) | median | fastest | vs 2.2 |
| --- | --- | --- | --- |
| flight, ground roll (975) | 6.74 | 6.02 | miss |
| flight, climb (484) | 6.39 | 5.83 | miss |
| flight, upwind (262) | 6.23 | 5.78 | miss |
| flight, turn 1 (3708) | 6.98 | 6.25 | miss |
| flight, downwind (3478) | 6.88 | 6.00 | miss |
| flight, turn 2 (3682) | 6.55 | 6.31 | miss |
| flight, final (1998) | 6.73 | 6.44 | miss |
| flight, flare (533) | 6.65 | 6.17 | miss |
| flight, rollout (1504) | 6.59 | 6.05 | miss |
| flight, whole (16625) | 6.82 | 6.34 | miss |
| belly, roll (975) | 6.26 | 6.00 | miss |
| belly, climb (484) | 5.98 | 5.86 | miss |
| belly, final incl. gear fold (2111) | 5.85 | 5.73 | miss |
| belly, flare (156) | 4.84 | 4.79 | miss |
| belly, rollout (547) | 5.08 | 4.99 | miss |
| belly, whole (4274) | 5.93 | 5.76 | miss |
| hard, roll (975) | 5.85 | 5.72 | miss |
| hard, climb (484) | 6.13 | 6.01 | miss |
| hard, final (3360) | 6.14 | 5.84 | miss |
| hard, rollout (540) | 5.07 | 4.83 | miss |
| hard, whole (5361) | 5.99 | 5.89 | miss |

  (One-step phases, "stopped" and the hard landing's flare, are in `artifacts/flight-17-4/cost.log` and are noise.)
- **[finding]** **Every phase misses 2.2 ms, at 4.7 to 7.0 ms.** The reference is ER 016's plane circuit (`scripts/self-plane-cost.mjs`): WebAssembly, one thread, release, 1500 steps, 2.1 to 2.2 ms with self-collision off or on-but-idle, 20 substeps at cruise. Like for like: WebAssembly, one thread, self-collision off. Not like for like: the craft. The reference plane has 103 nodes, 458 beams and no joints; the gear plane has **269 nodes, 950 beams and 8 joints** (two shock sliders, wheels, fold hinges), with wheel contact on and up to 23 substeps. That is 2.6 times the nodes and 2.1 times the beams for 3.1 times the time (0.021 against 0.025 ms per node), so the best-supported cause is size, not a regression. Not profiled; the split between beams, joints and wheel contact is unmeasured. The slowest phases are the circuit's turns (about 7 ms), probably from more substeps under load; not checked. The milestone's budget (ER 014: under 4 times the plain rover) does not cover this plane. **[decision]** Logged as a miss against the 2.2 ms reference with the size cause; no tuning in this phase.

## 2026-12-07 - 17.5 page scene

- **[action]** Added a Flight group to the craft page's scene picker: Runway flight, Fly it yourself, Gear-up landing, Hard landing, Wing fold. The scenes live in `src/flight-page.ts` (pure, unit-tested in `test/flight-page.test.ts`); `web/craft3d.ts` and `web/stage3d.ts` draw the runway strip, the chase camera and the flight line; `web/craft.html` lists the scenes and the shortcuts; `scripts/build-web.mjs` copies the four recordings into the page build.
- **[decision]** A recorded scene replays its `.rcrd` through the page's list player; the scenario supplies only the craft and the field to draw, so the hash is the recording's own. Wing fold is the soft crash of 16.x (`self-wing.rcrd`, 300 steps), shown with no chase camera.
- **[decision]** The status line reads `phase . speed . height . sink . gear` (and the touchdown sink once there is one). Phase of flight is judged on the host from height, speed and climb, because the recordings carry no pilot phases. The gear fraction is the mean strut angle over its stow angle, read from the joints.
- **[decision]** Fly it yourself wraps the existing `legMech` (Retract, Deploy) and adds Brake and Release (3000 N.m on each main wheel). Keys: the plane's throttle keys (z for full), g retracts or deploys the gear, b brakes on or off; the page names them under Keys and in the scene's text. Retract and Deploy are meant for the air; the page says so.
- **[result]** Headless browser (`test/flight-browser.test.ts`, one background script through the queue, logs under `artifacts/flight-17-5/`): every new scene ends with `data-errors="0"`.
  - Runway flight: 16625 steps, 669fb210c820d0e9. Gear-up landing: 4274 steps, 1e657d7cfafcb2ed. Hard landing: 5361 steps, 5cc1d5c432e872e9. Wing fold: 300 steps, 2c54ed0bc1690bfa. Each equals the recording's hash and Node's replay.
  - Fly it yourself has no recording; its hash (600 steps, brake pressed at step 100) equals a Node run of the same scenario, and the status line reads "phase at rest" and "gear down".
  - `test/craft-page.test.ts` still passes, and `pnpm typecheck` is clean.
- **[result]** By eye, in the browser pane (screenshots kept local in `artifacts/flight-17-5/`; the jump hook runs a scene straight to a step, so each shot is a still, not live playback):
  - Runway flight: at step 400 the plane is on the strip, rolling at 11.6 m/s, chase camera behind it with the runway ahead; at step 8000 it is in level flight at 57.6 m and 40 m/s, status "level flight, gear down"; at the end it is at rest on the strip, "at rest, gear down". Rolling, lifting off, flying and landing are therefore all seen, by stills, not as one continuous playback.
  - **The gear fold is not seen in the recorded flight.** That flight keeps its gear down the whole way (`retractHeight: Infinity`, the in-flight gear cycle being unstable, ER 017 17.2); nothing was changed to hide this.
  - Fly it yourself: with Retract pressed at step 60 on the ground the status line reads "gear up" at step 400. The strut fold is therefore measured on the page; the gear was not seen folding in the air, and no keyboard flight by a person was done by eye.
  - Gear-up landing ends on its belly, "gear up", nothing broken, beside the drawn apron strip rather than on it; hard landing ends "10 beams broken" with the strip out of view; wing fold ends with the wing folded, "2 beams broken".
- **[finding]** The circuit leaves the 800 m flat field: at step 8000 the plane is about 1.4 km east and 0.7 km south of the runway start, over nothing. The first chase camera looked halfway toward the runway and lost the plane at that distance (seen on screen, the plane was out of view). Fixed in `chaseCamera`: the look point stays within 0.4 of the camera's back distance of the plane (about 22 degrees), with a unit test that the plane stays within 25 degrees of the axis from 100 m to 3000 m out. Far from the runway the strip is then out of view; both cannot be in view at 1.5 km.
- **[finding]** After a `jump=1` run the chase camera used to stand where it began, because it glides frame by frame and a hidden pane draws no frames; the hook now places it at once. Live playback in the pane ran at a few steps a second (software rendering), so the 4.6-minute flight was not watched in real time.
- **[result]** G6's headless-browser half now holds for the four recorded scenes. G7 stays open for the video (17.6).
- **[deviation]** None against the plan's observable beyond what is stated: the gear folding is shown only through Retract in Fly it yourself, and only as a status line reading, not in flight.

## 2026-12-07 - roadmap reorder

- **[decision]** Order after milestone 14 changed so a consuming game can build on the library sooner: 18 game hooks, 15 fuel and staging, 21's contract and custom-part checks, 19's cost and warp checks, 17 (gimbal, RCS, chutes first), then 16, 13 and the remaining leftovers. Saving wrecks moved from 19 to 18 (Plan 025 25.5 becomes Plan 024 24.7). Milestone 14's wing-root crash check moved back to 13's check 1, which already counts it, so 17.6 closes 14 on four checks. No weights changed; overall stays 58%.

## 2026-12-08 - G3 gear cycle, one bounded attempt

- **[action]** `src/runway-flight.ts`: an opt-in integral rudder trim (`rudderTrim` in `FlightPlan`, integrating while the heading error is under 10 deg, capped at 20 deg, dropped on the wheels), for the steady left rudder the folded gear needs (17.2). Off in `FLIGHT` and the crash plans, so no recording moves. `scripts/gear-cycle-probe.mjs` flies one variant of the gear-cycle circuit; `scripts/run-gear-cycle-checks.sh` ran four through the queue (logs and recordings local in `artifacts/gear-cycle/`).
- **[result]** None of the four landed clean:
  - fold 25 m, deploy z 600, trim 0.15: touchdown z -158, x 64, sink 5.66 m/s, 80 bad events;
  - fold 25 m, deploy z 450, trim 0.15: the same flight (hash eadfb29dbc59e03b), because z 450 is already behind the plane at the fold;
  - fold 40 m, deploy z 600, trim 0.15: lands soft (sink 0.48 m/s, 0 bad events) but at x 161, off the runway;
  - fold 25 m, deploy z 600, trim 0.3: touchdown x 290, 80 bad events.
- **[finding]** **The swings themselves stay inside small bands**: within 6 s of each press, heading -1.9 to 7.3 deg, roll 0 to 9 deg, pitch 0 to 12.4 deg, height rising (25 to 56 m). What fails is the circuit after them: the downwind heading strays 13 to 24 deg from 180 (it held closer with the gear down and no trim), and the final lines up 60 to 290 m off the centre line. The trim's leftover after the gear is down is the likely cause; not isolated.
- **[finding]** **The plan's geometry barely folds the gear.** The climb passes the deploy point (z 600) before the fold height, so the gear lowers 35 to 170 steps (0.6 to 2.8 s) after it folds: the fold and the lowering are back to back, not a climb and an approach. A real G3 needs the lowering on the downwind leg or the final, which moves the pilot's deploy trigger.
- **[decision]** Bounded as agreed: no further tuning. The shipped flight keeps its gear down (`flight.rcrd` 669fb210c820d0e9 unchanged; `test/runway-flight.test.ts` passes on it). **G3 stays open**; the video (17.6) shows the fold through Retract in Fly it yourself and the gear-up landing.

## 2026-12-08 - 17.6 video

- **[action]** `scripts/explainers/gear-flight.demo.mjs` (the recipe) and `scripts/explainers/gear-flight.mjs` (narrate with local Kokoro, record, join, check audio) make the narrated gear-flight video: 163.3 s, landscape 1280x800, local in `artifacts/videos/gear-flight/gear-flight.mp4`. Each replay loads with `steps=N&jump=1` and plays the live page from there after Resume; no stand-ins.
- **[result]** Seven segments, in order:
  - take-off (25.5 s): Runway flight from step 240 at 1x, roll and lift-off;
  - circuit (29.9 s): from step 5200 at 2x, level flight; the narration says the gear stays down in this recording and why (G3 above);
  - landing (23.1 s): from step 14300 at 2x, final, touchdown and rollout to a stop;
  - Fly it yourself (23.4 s): live, flown by key presses: z, the down arrow to rotate, g to retract once clear, g again to deploy; the narration names z, g and b;
  - gear-up landing (23.3 s), hard landing that snaps a gear leg (20.6 s), wing fold (17.6 s), each replayed from a few seconds before the crash.
- **[result]** Audio: one AAC stream; volumedetect mean -23.6 dB, max -2.6 dB. Extracted frames (three or four per segment) show the plane in every segment; in the circuit it is small over the empty space beyond the field.
- **[finding]** The recorder caps one video at 120 s and counts the time between segments, so a scene that jumps thousands of steps before drawing fills the cap with loading. Each segment is therefore recorded on its own (loaded before capture) and the seven clips are joined by stream copy.
- **[finding]** The chase camera keeps the runway in view, so in a climb near the runway the plane sits at the top edge and leaves the picture above about 10 m. Fly it yourself is flown low (hold about 8 m) for that reason; the retracted gear shows at the top edge. Page code unchanged.
- **[decision]** G3 is shown only through Retract in Fly it yourself and the gear-up landing; the recorded flight keeps its gear down. 17.6 and the roadmap are not ticked here.

## 2026-12-08 - 17.6 wrap

- **[result]** Suite through the queue (`scripts/run-17-6-suite.sh`): `cargo test --release` 508 passed, 0 failed; `pnpm typecheck` clean; `pnpm test` 8 failing rows under load: the four known K7 far-teleport rows, the debug page's hopper scene and s2-16 timeouts, the debug view cost and the C4 guard on `collision-browser.test.ts`.
- **[result]** Rerun alone (`scripts/run-17-6-recheck.sh`, after `pnpm build:web`): the hopper and s2-16 scenes pass, so they were load. Two failures remain, both from other plans and outside this plan's files: C4 (`test/site.test.ts` checks that no hash test changed since 5e0246f, and Plan 027's phase 23.5 split `collision-browser.test.ts` into a lib and two files) and the debug view's write plus upload on B3 at 2.78 ms against its 2 ms budget (Plan 026). Left for their owners.
- **[decision]** Milestone 14 closes on three of four roadmap checks (fin, crash cases, one hash and replay), 75%, overall 58% to 63%. The circuit check stays open: **G3 not met** (see the bounded attempt above). G7 met by the 17.6 video. The roadmap's check wording names scenes as "Plane on the runway", "Take-off and landing" and "Belly landing"; on the page they are Runway flight, Fly it yourself and Gear-up landing.
