---
type: EngineeringRecord
title: Characters
description: Evidence and decisions for Plan 028 - the balance assist, gait, damage, pin break, seats, crowd and googly eyes.
timestamp: 2026-12-09T12:00:00.000Z
plans: [/docs/plans/028_characters.md]
tags: [milestone-24, characters, balance-assist, gait, ragdoll, damage]
---

# ER 028: Characters

Append-only. Newest section last.

## 2026-12-09

- **[decision]** Plan 028 drafted from the characters design brief, checked against the code: eleven phases (28.0 to 28.10), the blast phase last before the page and blocked on Plan 022 22.1; rest by parking only, the assist as capped XPBD corrections on the torso with the reaction on the support, its own work counter since the energy monitor is not built, character commands waking one island (`WAKE_CHARACTER = 12`), new events from 19, and the pin break built by extending `joint_dead` to hinges.
- **[result]** 28.0: ABI 42, package 0.7.0 (commands 54 to 56, event 19, `WAKE_CHARACTER = 12`, the character section of the hash and save only once a character exists). Golden hashes, wire, save and ffi tests unchanged; the 43 committed recordings had their ABI field moved from 41 to 42, hashes unchanged. Six native tests plus three WebAssembly tests pass. Two `pnpm test` failures are not from this phase: a browser test hit a locked temp file, and `site.test.ts` C4 complains `collision-browser.test.ts` was edited since a commit.
- **[decision]** The assist is in `solve_island`, after the joints and before ground contacts; work counted as true work, load from the last substep's contact impulses (substep 1 uses weight); `sleep.rs` untouched; a fallen character stays down in this phase.
- **[result]** 28.0 owed checks closed: energy balance (a shove's gain stays within the declared shove plus assist work, 0.5 J slack), a character walking at 1 m/s on a 500 kg pedestal on frictionless ground (0.85 m walked, pedestal 5 cm back, centre of mass held to 0.1 %), and event 19 in the TypeScript event layer (`EVENT_KIND_MAX` 19, kinds 16 to 18 named empty). Still open: a recorded-tape replay on 1, 2 and 8 threads in WebAssembly (only the native thread test exists).
- **[result]** 28.0 merged with master's fuel (21.1): ABI 44, package 0.9.0; commands 54-56 (characters) and 57-59 (fuel), events 16 (flameout) and 19 (fell); the 43 recordings only had their ABI field moved to 44. Checks: character 8, fuel 9, threads 20, planet threads, game hooks, wire and save, ffi, package all green; `pnpm test` fails only C4 and the four K7-far todo cases already listed as not ours.
- **[result]** 28.1: ABI 45, package 0.10.0 (event 20, `EVENT_CHARACTER_STOOD`; state 2 rising; a step timer in the character record, hashed and saved only with a character; the 43 recordings had their ABI field moved to 45). Get-up on flat ground and at three places on the tiny planet ends upright within 180 steps of the fall with one fell and one stood event; a zero dial stays down; a 300 kg slab across the lying body keeps it down for 20 s with no stood event; one hash on 1, 2 and 8 threads; the event through WebAssembly. Tuning: hover cap 0.5 times and scaled by how upright the torso is (1.5 times launched it), stood only when spin and speed are under 0.4 (else it re-fell), twist ramp 20 steps to fit the 3 s. The TypeScript default human had weaker caps than the plan (twist 300, hover 2500, push 400, 0.7 rad) and could not get up; set to the plan's 620, 1400, 350 and 60°. `pnpm test` fails only C4, the four K7-far cases and one browser test hitting a locked temp file (EBUSY), none from this phase. Still open: a recorded-tape replay on 1, 2 and 8 threads in WebAssembly.
- **[result]** 28.2: ABI 46, package 0.11.0 (command 60, events 21 and 22, generators human and robot; gait state hashed and saved only with a character; the 43 recordings had their ABI field moved to 46). Seven gait tests pass natively, the wasm walking test passes. Decided numerics: human stride 1.35 m, hip 0.72, knee 0.9, cap 1500; robot stride 1.7 m, hip 0.7, knee 0.8, cap 6000, rate 8. Hover follows the lowest foot for walkers only (a capsule keeps its nearest foot; the heavy-box pin test caught this). **[deviation]** Human walks about 1.1 m/s and robot about 0.7 m/s against 1.2 commanded; slope climbs are slow; line holding needs the caller to steer; footsteps are clock-based. Full TypeScript suite and recording replays were not run for this phase.
- **[result]** Preview page `web/characters.html` (early part of 28.10, before the cat, to judge the walk by eye): both walkers on flat ground and a 15° slope with turn, nudge and knock-down; drawn from the simulated nodes. Checked in the browser pane, desktop and phone width: walking, footsteps, fall and get-up, no console errors. **[deviation]** 28.2 was ticked without the free arms or a head its scope lists. On the slope both report stuck while still creeping, because the climb is near the 25 % threshold.
- **[result]** Gait fix after watching the preview page (feet caught on the way forward, slow on the slope). Cause: the foot is fixed to the shin, so a bent knee pointed the long flat toe into the ground; the flat-ground swing foot touched it 32 % (human) and 59 % (robot) of the swing. Changes: the thigh comes forward early in the swing (`leg_angles`), knee bend 1.5 rad, toe 0.14 m and 2 cm above the heel, hover height 1.03 of the straight-leg reach, strides 1.55 m and 1.95 m. Measured: flat 1.3 to 1.4 m/s at 1.2 commanded, 15° slope from about 0.15 to 0.6 m/s, no falls on lumps up to 18 cm or rocks up to 20 cm (new test `crosses_rough_ground_and_rocks`). **[open]** The slope is still half speed and there is no ankle; rocks are part of the heightfield, not loose bodies.
- **[result]** Ankles (ABI 47, package 0.12.0): each foot is its own body on a third hinge; the servo (cap 0.05 of the leg cap) holds it level and lifts the toe 0.3 rad in the swing. Ankles alone did not change the slope speed. Walking, the hover height is now measured from the feet in stance, not the lowest foot (uphill that was the trailing one): 15° slope about 0.65 to 0.85 m/s (human) and 0.7 to 0.9 m/s (robot) at 1.2 commanded; flat 1.4 and 1.36 m/s; no falls on the rough and rock courses.
- **[result]** 28.3 Cat (ABI 48, package 0.13.0): `src/parts/cat.ts` and `core/tests/character_cat.rs` (about 5.6 kg, trot, no ankles, no beams). Command 62 sets the balance (level with the ground, air twist cap); the gait command moved from 60 to 61 because master uses 60. Walks 10 m in about 15 s at 1.0 m/s commanded (steered to the line), turns and stops; 20 of 20 upside-down drops from 2 m and 20 of 20 tumbling throws from 20 m land paws first and stay up; on a 20° slope within 1° of the ground's normal, drifting 3 cm or less in 5 s; one hash on 1, 2 and 8 threads, and a walk gives the same hash in WebAssembly. Character, ffi, world save and recording tests pass; the full suites were not run.
- **[decision]** The declared cheat: in mid-air the cat's torso is turned feet-down by a capped twist with no reaction on anything. Without it 0 of 20 drops land on their feet.
- **[decision]** Three more helps the cat needed, only for a character that levels with the ground or has the air twist: no knock-down for 1.5 s after being airborne (a 5 m/s skid held the assist at its caps and counted as a fall); an implicit spring-damper upright twist (4 N·m per radian per N·m of cap), because a twist scaled to the small torso could not roll the whole cat off one side's paws; and parking's extra friction passes on its island, without which the paws crept 26 cm in 5 s on the slope (this also adds rolling resistance to other ground contacts in that island).
- **[open]** `move_vessel` (teleport) moves only part of a walker or the cat: with no beams, a character is not one vessel, and a shared torso can be split. The cat tests move every node and body by hand. Needs a fix before a game teleports characters. The cat on the preview page reported stuck once on the rock course.

## 2026-12-10: heads, arms and one cat fix

- The human and robot have a head (one node welded to the torso body) and two arms of two pieces on free shoulder and elbow hinges, no servo. The upper-body mass is split between trunk, head (11%) and arms (16%), so totals are unchanged; the hover height rises by the head's share of the torso body's centre. No core change for this.
- Walker tests pass with arms (walk, turn, slope, stop, footsteps, rough ground and rocks, threads), plus two new ones: hands swing and stay below the shoulders, and both get up after a knock-down from four sides. Getting up takes 170 to 234 steps (2.8 to 3.9 s); one baseline run before the arms took 151 to 183.
- Fixed from 28.3: a knocked-down cat that left the ground was set to standing with no stood-up event, so a host kept it as down. It now sends the event (`character_cat.rs`, `knocked_over_reports_standing_again`). State hashes unchanged.
- Run: the four character test files in Rust, `test/character.test.ts`, type check, and the page by eye on flat ground. Not run: the full suites; arms on the slope, rough ground and rocks by eye.

## 2026-12-10: 28.4 pin break (ABI 49, package 0.15.0)

- Plan 022 is unstarted and had no changes in `joint.rs`, `solver.rs`, `vessel.rs`, `park.rs` or `sleep.rs`, so nothing was shared.
- A hinge takes a pin-force threshold (`CMD_SET_JOINT_PIN_BREAK`, 63; none by default). The force is the length of the summed pin corrections of a step over h squared times the substep count, checked at the end of the step. Past it the joint is `joint_dead` and sends the joint-broken event with the threshold as its value. Hinges only.
- Vessel splitting, park grouping, sleep and teleport now skip dead joints, so a dead unit joint splits its vessel too. Worlds with no threshold and no dead joint hash as before.
- On the page, human and robot shoulders break at 4,000 N (scaled by weight) and "Pull off an arm" pulls at 6,000 N. At 2,000 N an ordinary knock-down tore arms off.
- A torn-off leg gets no special handling yet: the gait and assist do not know about it (28.5).
- Recordings only had their ABI field moved from 48 to 49.

## 2026-12-11: 28.5 damage (ABI 50, package 0.16.0)

- Generic per-joint numbers in the core, the three profiles a host table (`src/parts/damage.ts`): `CMD_SET_JOINT_HURT` (64: pin-force threshold, limit widening, servo-cap factor) and `CMD_SET_CHARACTER_DAMAGE` (65: landing speed that counts, speed that hurts the legs). Events 23 joint-hurt, 24 limb-lost (beside joint-broken, for a hurtable joint), 25 hard-landing (value: the speed). The cat gets no table, so it is never hurt or torn. Worlds that set none hash as before.
- Hurt reuses the 28.4 pin force: a step whose mean pin force passes the threshold hurts the joint once (limits widen, servo cap scaled), and a hurt leg joint limps because `drive_legs` scales its cap. A landing is the downward torso speed falling to under half its peak; one event per fall, with a 120-step hold so a limp body folding afterwards is not a second fall.
- Thresholds **[guess]**, tuned in `core/tests/damage.rs`: human arms hurt at 700 N (400 to 600 N hurt four joints from the jolt; 850 N hurt none) and never tear; robot arms hurt at 2,000 N and tear at 4,000 N (6,000 N and up did not tear at 15 m/s); landing counts at 4 m/s; legs hurt at 6 m/s (human) and 12 m/s (robot). Legs widen 0.5 rad and keep 0 of their cap; arms widen 0.8 rad and keep 0.2. A cap factor of 0.3 did not slow the gait at all; 0 did.
- Measured: 1 m drop, one landing at 4.25 m/s, nothing hurt; 3 m drop, one landing at 7.5 m/s, all six leg joints hurt (both shoulders too, from the jolt); a 200 kg block at 6 m/s hurts one shoulder and leaves it on; the robot at 15 m/s is hurt in both shoulders and one elbow and loses one arm (one limb-lost, one broken), at 6 m/s nothing; the hurt human walks 5 m in 309 steps against 244 healthy. One hash on 1, 2 and 8 threads, repeated, and after a save and load. In WebAssembly: a human dropped from 3 m has all six leg joints hurt and one landing; the cat dropped from 20 m has none hurt.
- The thrown block needs `collide.contact` and node collide flags set, or it passes through a walker.
- Run: `damage`, `character_*`, `pin_break`, `joint_lock`, `unit_joint`, `joint`, `threads`, `test/character.test.ts`, events and recording tests, type check. Not run: the full suites; the cat hit by a 15 m/s block (the cat has no hurtable joints, so only its landing is checked); the page has no drop or hit buttons yet (28.10).

## 2026-12-12: 28.6 seat and ejection (ABI 51, package 0.17.0)

- Seating makes all of a character's segments (found through its live joints) one rigid body with `make_rigid`, then ties it to three nodes of the rover with six beams (seat node to torso corners 0, 1 and 2; reference 0 to corners 0 and 1; reference 1 to corner 2; rest lengths as they are, no compliance, strain limits never reached). So its mass and momentum join the rover's through the solver with no new mass code, and the character's own logic is left out of the island while seated. `CMD_SEAT_CHARACTER` (66) and `CMD_EJECT_CHARACTER` (67) only set a request; `World::seat_pass` (`core/src/seat.rs`, from `begin_step`) acts at the start of the next step, so event steps are exact.
- Ejection deletes the beams, releases the body and gives each node the seat's velocity plus the spin it had times its offset; the pieces become separate bodies again. By command the seat's velocity is the current one; on an impact (the seat node's velocity changing by more than the character's limit in one step) it is the one from the step before, so the ragdoll flies on at the speed it had. Events 26 seated and 27 ejected (value: speed). Seat fields are in the character record, hashed and saved only once a seat is asked for.
- Measured in `core/tests/seat.rs` (a 200 kg rigid box and a robot at 200 m, flying at 10 m/s): seated mass and centre of mass match the masses within 1e-6; a stop of the box (its velocity set to zero, **not a real wall contact**) throws the robot out with its momentum within 1% of mass times the seat's earlier velocity; seating and ejecting by command keep the momentum of the whole to 0.1% apart from gravity; a 1 m/s bump under a 3 m/s limit does not eject; one hash on 1, 2 and 8 threads, repeated, and after a save and load. In WebAssembly: seat and eject by command with both events.
- `Rover.seat` names chassis corners 4, 5 and 6 (top face). The impact limit (3 m/s per step) is a **[guess]**; no scene yet drives a real rover into a wall, which the plan's check names, so the check stays open until 28.10 or a rover scene.
- Run: `seat`, plus the type check, wasm tests for characters, events and recordings. Not run: the full suites; other character test files (nothing they use changed except the record's new fields and the island's character filter).

## 2026-12-12: 28.6 wall check on the real rover

- `src/seat-scenes.ts`: the ground-scenes rover with a robot on its roof, seated on `Rover.seat`, driven by its wheels into a 2 m terrain wall 40 m away. One batch of commands, written to `test/fixtures/seat-wall.cmds` by `scripts/seat-wall-fixture.mjs`.
- Measured (`test/seat-wall.test.ts`): the seat reaches 9.955 m/s, the robot is thrown out once at 9.919 m/s (0.4% under, limit 1%), moving +x. Not thrown while accelerating. This replaces the "not a real wall contact" gap above.
- One hash natively on 1, 2 and 8 threads (`core/tests/seat.rs`) and in WebAssembly.
- Seen, not looked into: the rover rebounds off the wall at about 8 m/s and rolls 10 m back, with no beam broken. That is much springier than a real crash; it comes from the rover and the terrain contact, not the seat.
- The 3 m/s per step ejection limit is still a **[guess]**; it has been tried on this one crash only.

## 2026-12-12: 28.7 crowd and rest (package 0.17.0, ABI 51)

- `src/crowd-scenes.ts`: humans, robots and cats in rows 3 m apart on flat ground, parking on. One batch, six of them written to `test/fixtures/crowd.cmds` by `scripts/crowd-fixture.mjs`.
- First run, 50 characters: only the cats parked. Free arms are undamped pendulums (hands about 3 mm/s after 11 s), and a standing body on the assist sways 1 to 2 mm for seconds, past the 1 mm rest rule.
- **[decision]** Arms: `restArms` (opt-in host helper) holds shoulders and elbows with a servo (target 0, rate 1, cap 4). Joint friction instead parked walkers only at 5 to 10 s. `addHuman` and `addRobot` are unchanged, so earlier hashes stand.
- **[decision]** Rest rule: an island whose characters all stand, told to stand, uses 4 mm over the 60-step window instead of 1 mm; an island with a character down or rising never parks (the get-up wait is as long as the park window, so one could have frozen lying there). Islands without characters are unchanged. `Park.rest` is rebuilt every step, neither hashed nor saved.
- Cost, 50 characters, WebAssembly on one thread, median of 5 (`scripts/crowd-cost.mjs`, run exclusive): walking 14.16 ms per step, parked 0.93 ms (6.6% of walking, limit 10%). No falls.
- Time to park: from spawn, human 2.37 s, robot 1.95 s, cat 1.02 s. After walking 3, 5 and 8 s and stopping: human 7.3, 3.8, 4.4 s; robot 4.9, 4.2, 4.8 s; cat about 2 s. **Miss:** the 3 s of the plan holds for a standing crowd and for cats, not for a human or robot that has just walked.
- A move command wakes only its character. One hash on 1, 2 and 8 threads (`core/tests/crowd.rs`) and in WebAssembly (`test/crowd.test.ts`).
- Fixed on the way: the version table had two rows for ABI 48, so `test/package-version.test.ts` had failed since 0.14.0; the 0.14.0 text now sits in the 0.13.0 row.
- Run: `parked`, `sleep`, `crowd`, `seat`, `damage`, `character_*`, `world_save`, `event_bytes`, `threads`, `planet_threads`, the matching TypeScript files and the type check. Not run: the full suites.

## 2026-12-12: 28.8 googly eyes (host only)

- `src/googly.ts`: a pupil is a point in the disc's plane, pushed by gravity less the eye's acceleration (second difference of its centre over the last three steps), stepped four times a sim step, drag 3 per second, bounce 0.6 off the rim and none under 0.1 m/s so that a standing head's pupils come to rest. It reads node positions only. The sizes and constants are **[guess]**, picked by look.
- Walkers carry the eyes on the head node; the cat has no head node and carries them on the front of its torso.
- `test/googly.test.ts`: same hash with and without eyes; the same pupil trace at 30, 60 and 144 frames a second; standing 0.000 m/s, knocked 2.2 m/s.
- Seen on the Characters page (checkbox "Googly eyes"), standing and knocked down. No video yet (28.10).
- Run: the new test and the type check. Not run: the full suites.

## 2026-12-12: 28.10 page, videos and package exports

- `src/character-scenes.ts` holds the five scripted scenes (shove, drop, crash, rover, crowd) for Node and the page alike; all five end on the same hash in a headless browser (`test/characters-page.test.ts`). Crowd: about 15 ms per step on the page.
- The package entry exports the character parts, `restArms`, damage and googly eyes (0.17.0, not yet released).
- Page fix: the assist dial turned back to full was never sent, so a ragdoll stayed one.
- **[correction]** of the 28.6 wall check: the rover does not rebound at 8 m/s. The bounce is about 2.5 m/s; the motors, still driving, then yaw it away. The page cuts the throttle on ejection.
- Four narrated videos (assist, walking, injury, eyes) under `artifacts/videos/characters/`, local only.
- Run: the two new test files, the package entry and version tests, the type check. Not run: the full suites.

## 2026-12-12: eyes rest in the middle

- [correction] to 28.8, on the owner's call: with gravity in the push the pupils hung at the bottom and the faces always seemed to look down. The push is now the eye's acceleration alone, reversed, with a soft spring to the middle (`PULL` 120 per second squared **[guess]**, drag unchanged). A still head's eyes are centred however it is tilted; in a fall they float up. `GooglyEyes.step` no longer takes gravity.
- `test/googly.test.ts`, 3 pass: standing 0.001 m/s and centred within 2 mm, knocked 2.19 m/s and out past 17 mm of the 19 mm room. Hashes unaffected. Eyes video re-recorded.
- Stiffer on the owner's call: `PULL` 120 to 240, `DRAG` 3 to 4 **[guess]**. Eye tests 3 pass (standing 0.001 m/s, knocked 2.17 m/s), type check clean; eyes video re-recorded.

## 2026-12-12: master merged in

- Master (Plans 018, 021, 023, 025) had taken ABI 45 to 48 and command kinds 60 to 64. The character work is now one step, ABI 49, package 0.14.0, and its commands move to 65 to 71; the ABI numbers 45 to 51 in the entries above are the branch's own. `crowd.cmds` and `seat-wall.cmds` regenerated; the shared recordings are master's. Roadmap: 74%.
- The shared recordings were then stamped from ABI 47 to 49 (the version word only). Run on the merge: full `cargo test --release` passes; the TypeScript failures of the first full run were rerun and pass (page rules 126 of 126, Characters page 5 of 5).
- Master then added rope lines (Plan 023, 23.3) as ABI 49, command 65 and package 0.14.0. The character work is renumbered again: ABI 50, commands 66 to 72, package 0.15.0; recordings stamped 50 and the two command fixtures regenerated. Run on this merge: type check, full `pnpm test` (967 pass, 0 fail, 10 skipped, 4 todo) and full `cargo test --release`, all pass.

## 2026-12-13 — Foot and paw placement on slopes

- **[action]** 28.2–28.3 follow-up. Sample the plane under each foot during island preparation and solve the bent leg in its hinge plane. The prepared servo targets go through the existing worker packet. Shorten the stance stroke, reduce biped hover height and resist drift within the existing grip cap. Added downhill and traverse to the Characters playground.
- **[finding]** At 1.2 m/s commanded on a 15° descent, over 360 steps after 120 moving steps, the share with every foot sphere more than 1 cm clear fell from 41% to 3% for the human, 30% to 7% for the robot and 34% to 0% for the cat. Trade-off: the shorter step slowed the human uphill from 0.71 to 0.62 m/s. Biped hinges cannot roll across the hill, so a shoe can still stand on one edge.
- **[verification]** WebAssembly build, type check, 46 release tests (character_assist, character_cat, character_gait including ramp hashes on 1/2/8 threads, character_getup, crowd, damage, seat), 42 Node tests (character-slopes, character, character-scenes, googly, recording, replay3d), five Characters page hashes in Chrome. All passed. Checked the three 15° playground slopes through step 567 in Edge with no falls.

## 2026-12-16 — Blast (28.9)

- **[action]** Added the blast scene (300 kg buried 1 m under the middle; human, robot and cat each 3 m off) to `src/character-scenes.ts` and the page, and a segment flag `SEG_BLAST_OWN_RADIUS` (4) that drops the 5 cm footprint floor for a flagged segment's nodes; the cat sets it with `blastBodySize`. **[finding]** Floored, the cat caught 0.50 m², ten times its side, and flew 7 to 90 m/s; at its own radii (0.047 m²) it is thrown about as fast as the human. A charge on or above the ground only skids the cat (touch tilt 34° to 77°); buried 1 m it flies 1.15 m up and lands paws first 1.4° from upright, steady from 250 to 350 kg and from 2.5 to 3.5 m. Each body is thrown within 2% of a same-mass crate of its area. **[verification]** `scripts/run-28-9-checks.sh`: type check, wasm build, character-blast (hash cd2d8e206012e0ba), its native replay on 1, 2 and 8 threads, Rust blast, segment, character_cat and damage, Node segment, blast-threads, character-scenes, character, crowd, index and package-version, all pass; the Characters page blast hash first failed for a missing camera view, fixed, then passed; the five other scenes passed in the first run.

## 2026-12-25: trial of a breakable limb (spike, not landed)

Question: can a character's rigid, jointed pieces turn into node-beams when hit, without losing walking or speed? Code: `core/examples/breakable_limb.rs` (branch `claude/breakable-limb-trial`), arguments `behave` and `cost`, using the walker of `core/tests/support/walker.rs`. Thighs, shins and upper arms each get eight flesh nodes, weak flesh beams and stiff bone beams between the hinge nodes, with the same mass as before. All numbers are **[guess]**.

- **[finding]** It works with no engine change. A beam inside one rigid body is not solved, so the mesh is inert until `release` (command 14, `CMD_RELEASE_RIGID`), and the hinges work on loose nodes. With thighs, or thighs and shins, live the human walks 10 s with no fall.
- **[finding]** Damage shows. A side blow on a live thigh's flesh at 30 and 60 m/s leaves it dented 4 and 11 cm, with 1 and 8 broken beams. `make_rigid` on the hit thigh keeps the dent, the walker keeps walking and the substeps return from 19 to 4.
- **[finding]** Broken beams do not make the walker limp: the gait still drives the hinges. A limp needs the joint's hurt state.
- **[finding]** Cost, native release, one thread, run exclusive, median ms a step over 240 steps:

| Walkers | Plain | Meshed, all rigid | One thigh live | Both thighs live | Thighs, shins and upper arms live |
| --- | --- | --- | --- | --- | --- |
| 1 | 0.47 | 0.51 | 2.32 | 2.92 | 5.68 |
| 50 | 19.7 | 20.1 | 102 | 100 | 162 |

  A live piece raises its whole walker from 4 substeps to 19 (thighs) or 30 to 32, so the cost goes by walkers with anything live, about 1.6 to 2 ms each for thighs. The mesh costs almost nothing while rigid. The brief's "about ten times" for a soft body is about right for a mostly live one (8 to 12 times).
- **[finding]** Four times softer beams halve the substeps (10) but break while only walking, and at 30 m/s and over the limb comes apart. Softer needs its own strength tuning.
- **[finding]** A release from the host after a hit comes a step late: the rigid piece has already taken the blow. For the hit itself to dent, the core must release before the solve, as sleep's contact wake does.
- Not checked: release by a real impact or a blast, joint hurt and pin break on a live piece, WebAssembly, thread counts, saves, drawing the dented mesh.
- **[decision]** Owner, 2026-12-25: **not pursued**, because soft pieces do not perform well enough. Characters stay rigid pieces (the 2026-12-09 choice stands) and no engine work follows. If it is taken up again, the shape to try is: release only the hit piece, from the core before the solve, make it rigid again once it settles, and cap how many characters are soft at once. The example stays so the numbers can be rerun.

## 2026-12-26 · 28.5 damage after the hinge correction

- **[finding]** All three damage cases passed at `20c00c96` and first changed at `d454d9b9` (ER 014). The corrected hinge pivot removes off-axis torque and changes the reaction loads at the pins. A trace of the mean forces used by the solver showed separate threshold crossings. No change to the solver, profiles, block, speeds or settling time.
- **[result]** Human, 6 m/s block. The near shoulder took 724 N and the other 703 N on consecutive steps, then the near elbow took 739 N, all above 700 N. Both arms stay on and the walker still walks 5 m. The 3 m drop still lands once at 7.52 m/s and hurts both shoulders and all six leg joints. An elbow later takes 716 N, the ninth injury. The 1 m drop hurts nothing.
- **[result]** Robot, 15 m/s block. The shoulders took 8,170 N and 5,855 N at 40 and 58 steps after launch, both above 4,000 N. Exactly one hand is detached between those steps and both are detached at the end, with both elbows intact. At 6 m/s both hands stay attached. Release `damage` and `pin_break` passed.

## 2026-12-28 · 28.10 the crash block went between the arms

- **[finding]** The `crash` scene first stopped tearing the robot's arm off at `d454d9b9` (the hinge pivot, ER 014). The scene was a lucky hit before that too: at 15 m/s an arm came off, at 16, 17, 18 and 22 m/s none did. The thrown block collided only at its eight corner nodes, so at some speeds it passed almost straight through the robot (torso pushed to 0.3 m/s by a 200 kg block at 16 m/s).
- **[change]** Each block now carries a box skin (`addShapes`), the cube the page draws. Speed and damage thresholds are unchanged. Of 12 speeds from 6 to 24 m/s, none tears an arm off up to 13 m/s and all do from 14 m/s; the human loses nothing.
- **[verification]** `character-scenes`, `character-blast`, `character` and `characters-page` tests pass, and the page ends on Node's hash. The blocks in `core/tests/damage.rs` still have bare corners.
