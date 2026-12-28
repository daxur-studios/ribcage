---
type: EngineeringRecord
title: Megastructures
description: Measurements and decisions for coarse structures kilometres long.
timestamp: 2026-12-22T00:00:00Z
plans: [/docs/plans/041_megastructures.md]
tags: [scale, fracture, performance]
---

# ER 041 — Megastructures

Plan: [041](/docs/plans/041_megastructures.md).

## 2026-12-22, 41.1: the colony crash test

- **Shape.** 33 rings of 24 joints plus two hubs: 794 joints and 4,800 beams, each about 1 km long. 7.1 billion tonnes. The skin counts as 1 m of 1 GPa steel carrying 10 t/m². No engine change was needed.
- **Model scale.** Run at full size, every step covered 1/60 s and the beams were far softer than the solver needs. At 1/16 size with gravity unchanged one step covers 1/15 s. A crash with the same settings broke 3,006 beams against 3,123 at full size, and both came to rest within 30 s of release. A step costs about the same, so the crash costs a quarter as much.
- **Strength.** The first hull (break at 3% strain, light frames) fell to small pieces. Tougher welds (6%) and deeper ring frames keep larger sections. In every variant tried the wreck ended flat, a few hundred metres high at most.
- **Heaps.** Joints rest 25 to 625 m above the ground, by a fixed scatter, to stand for crushed hull. This is a stand-in until wreckage collides with wreckage (41.2).
- **Drawing only.** 13,000 plates, sparks and dust. They fall and settle but push on nothing. No air, and the ground does not dent.
- **Tests.** `test/colony-crash.test.ts`: spin up to 1 g and back with nothing broken, 8 g tears the hull, and a 500 m/s crash gives the same state hash twice.
- **Cost.** Alone on the machine, WebAssembly, one thread: median 6.0 ms a step while whole, 3 to 4 ms once wrecked, worst 7.4 ms. A step covers four 60 Hz frames, so 1.5 ms a frame on average, but the whole step lands in one frame unless it runs on a worker (`scripts/colony-cost.ts`).

## 2026-12-22 · 41.2 Wreckage against wreckage

- **Question.** Real contact, raised rubble ground, or a mix, in real time.
- **Contact search.** With 1 m cells nearly every beam (about 60 m in the model) passed the cell limit and was tried against all the others: 30 to 106 ms a step for at most 200 touches. The search now fits its cell to the features when their boxes average over 8 m. The pairs are the same, tested against brute force and against a 1 m cell. That alone took it to 11 to 20 ms.
- **Less to search.** Only hoop and lengthwise beams collide, and the search starts at the first ground touch.
- **Rubble.** A joint within 15 m of the ground and under 12 m/s for 0.8 s (or that slow for 3.2 s anywhere, so lying on other wreckage), whose live beams all lead to joints like it, is fixed in place. Its mass goes into the ground as mounds at most 120 m high each, at 300 kg/m³ (assumed: crushed hull with voids). It is deleted once nothing live is tied to it.
- **Two faults found on the way.** Resting joints were thrown up at 250 to 350 m/s. First, deleting a settled joint at once took away its neighbours' anchor, so falling hull squirted them out; hence fixed first, deleted later. Second, ground rising under a live joint or under the middle of a live beam throws it, even at 0.12 m a step; so the deposit waits until nothing live is above it, then rises 4 m a step. A few joints are still flung when a falling beam lands across a mound and works as a seesaw. That is kept.
- **Mix chosen.** Contact while it moves, ground once it rests. One run on a shared machine, median ms a step by 5 s window: 4.4 falling, 7.9 in the crash (worst step 12.9), 2.4 at 35 s, 0.6 at 55 s, 0.1 at 85 s with 793 of 794 joints settled. A step covers four frames.
- **Checks.** Energy never rises by more than 1% after impact, the ground never rises under a live joint, new ground weighs what the settled joints weighed, and two runs give the same hash. The suites that share the search passed: 77 Rust tests and 50 TypeScript tests, committed recordings included.
- **Plates.** A cell whose joints drift over 1.2 times their built distance drops all its plates. Before, they stretched like rubber.
- **Drawing only.** Lumps finer than 500 m, loose plates, dust.
- **Limits.** Settled wreckage cannot be woken or dug out. The rubble is a height field, so no caves or overhangs. The existing fine deformable patch only goes down and is 32 m wide, so it could not take the deposit.
- **Compare.** The page takes `?wreck=plain`, `hit` or `rubble`.

**2026-12-22, landing.** Look approved. Merged current master and rechecked: build and types, colony 4/4, contact search, site pages (two hash-test guards fail, as on master).

**2026-12-22, shared module and first tower (41.5).**

- **Shared.** `src/mega-crash.ts` holds the small-model scaling, breaking, contact switch-on and rubble. A structure gives joints, beams, weights, crushed thickness and rubble settings. The colony's end state hash is unchanged by the move. `web/wreck-view.ts` holds the shared rubble and dust drawing.
- **Tower.** `src/tower-crash.ts`: 1.6 km tall, 200 m square, 252 joints, 1,320 beams, model 1/4. It stands at 21% of yield. Cuts are the only trigger.
- **Rule change.** Only what has dropped from where it was built may settle. Without it, a leaning tower's standing storeys turned into ground.
- **Held back ground.** Rubble under something still live waits, so ground can weigh less than the settled joints until it clears.
- **Observed.** Cutting halfway up leaves the top folded over and hanging on the stump, still swinging at 90 s: there is no air to damp it.
- **Cost.** About 1 to 3 ms per step while falling (single runs, shared machine).


## 2026-12-22, tower landed (41.5)

The look was approved and the branch landed after merging master. Ran on the merged code: wasm build, typecheck, colony-crash 4/4, tower-crash 3/3, contact_search 11/11, site pages 140 of 142 (the effects-browser and separation-browser hash pages already failed on master). No full suites.

## 2026-12-22, mega bridge (41.6)

2 km main span, 450 m towers, cables and hangers cut short by their expected tension. Blast goes through the engine's beam blast with a set width per part, scaled by model size to the power 1.5. Standing: peak beam load 31%, no breaks over 64 s. Piled weight: first break near 160,000 t. A 40,000 t block brings the deck down and the cables hold. Charges are 60 kt on the deck and 30 kt at a pylon foot: the deck falls and the towers survive. Masses, steel strengths, charge sizes and blast widths are assumed; road slabs, containers, fire and dust are drawing only. Wind and water are not connected. The loose cladding panels moved into a class shared with the tower page. Ran: bridge-crash 5/5.

## 2026-12-23, mega bridge landed (41.6)

The look was approved and the branch landed after merging master. Ran on the merged code: wasm build, typecheck, colony-crash 4/4, tower-crash 3/3, bridge-crash 5/5, site pages 140 of 142 (the effects-browser and separation-browser hash pages already failed on master). No full suites.

## 2026-12-23, mega dome (41.7)

Single-layer lattice dome on rings of 24, 12 and 6 joints with a crown, over 29 plots' worth of braced buildings or fewer, about 590 joints and 1,700 beams. Standing: peak beam load 31%. Piled ash: first break a little past 130,000 t. The crown drops 200 to 330 m after a block or a charge and the foot ring stays up. Piling weight, standing up under its own weight and the parked falling block moved into the shared crash module; the bridge uses them too. The video's render stage now tolerates a frames folder that is already gone. Masses, steel strengths, charge sizes and blast widths are assumed; glass, walls, ash, fire and dust are drawing only. Ran: dome-crash and bridge-crash 10/10.

## 2026-12-23, mega dome landed (41.7)

The look was approved and the branch landed after merging master. Ran on the merged code: wasm build, typecheck, colony-crash 4/4, tower-crash, bridge-crash and dome-crash all passing, site pages 140 of 142 (the effects-browser and separation-browser hash pages already failed on master). No full suites.

## 2026-12-23, arcology (41.8)

Eight 80 m storeys in four tiers, 409 joints and about 1,600 beams. Standing: peak beam load 27%. Cutting the second storey pancakes the whole building in under 20 s; a 150,000 t block takes the upper storeys and the base holds. Charges are 15 kt inside and at a corner; either brings most of it down. Masses, steel strengths, charge sizes and blast widths are assumed; walls, slabs, fire and dust are drawing only. Ran: arcology-crash 5/5.

The look was approved and the branch landed. Ran: wasm build, typecheck, colony, tower, bridge, dome and arcology crash tests all passing, site pages 140 of 142 (the effects-browser and separation-browser hash pages already failed on master). No full suites. Seen and not yet fixed: collapsed wreckage can raise the rubble ground into tall, near-vertical spikes.

## 2026-12-23, rubble spikes (41.8)

Settled wreckage could stack rubble ground about 200 m high and near vertical. Rubble still to come up now slides to the lowest neighbour, and ground rises no steeper than 35 degrees; arcology heaps are now 55 to 70 m. Mass is still conserved, but more of it waits, held back beside wreckage that stays live, so heaps show less volume than before. Shared by every structure. Ran: typecheck, colony, tower, bridge, dome and arcology crash tests (22 passing). Landed on the local main branch on 2026-12-23.

## 2026-12-23, sky crane walker (41.9)

A four-legged walker on the shared crash module: legs are beam trusses with powered hinges, and it walks by setting their angles. A crane jib carries 8,000 t at the front against a 17,000 t counterweight, over a street of houses built of beams. Faster gaits skidded and twisted it, so one cycle of four steps takes 160 s and it goes 36 m. It walks straight only. It comes down when a leg is cut, when about 300 kt goes off at a knee (smaller charges only wreck the houses), or when weight is added to the hook until it tips forward. Sizes, masses and strengths are assumed. Ran: typecheck and the walker tests (5 passing). The look was approved.

Landing check after merging the latest local main: wasm and page build, typecheck, walker and the other crash tests passing, site pages 140 of 142 (the same two browser hash pages that already fail on the main branch). No full suites. Landed on the local main branch on 2026-12-23.

## 2026-12-23, spin launcher (41.10)

A 150 m beam arm on a rotor hinge, on two A-frames, inside a double-walled casing 344 m across, on the shared crash module. The 100 t payload leaves at about 325 m/s through a sector with nothing across it. No air. Sizes, masses and strengths are assumed.

What had to be got right, each found by a probe: the two halves of the arm must be joined past the axle, or the hinge drives only one; the bearing frames must be very stiff, or a vibration grows at full speed; beams built crossing or nested at the axle are left out of collision, or wreckage collision shoves them apart; the release is timed to the step the cut takes effect. An early release only punches a small hole in the casing.

Ran: typecheck, page build and the spin tests (6 passing). Not landed.

Landing (41.10): clip accepted; merged local main; wasm and page build, typecheck and the spin, walker, colony, tower, bridge, dome and arcology crash tests pass; site page check 140/142, the two hash-page failures already on main (effects-browser, separation-browser edited since its baseline).

## 2026-12-24, mass driver (41.11)

A stand-in for the launch loop: a true loop is held up by a fast stream inside it, which the engine cannot simulate yet.
The coils are an equal and opposite force between each sled joint and its rail, limited in strength (9 MN) and reach (7 m).
A clean launch leaves the tip at about 480 m/s with nothing broken. Losing two pylons does not stop it: the girder spans the gap.
At the usual time step the light, stiff track slowly gathered energy after a launch and broke itself, so it runs at half
the step (about twice the physics time) and its ringing is damped only until the first break, so wreckage falls undamped.
Ran: typecheck, page build and the driver tests (5 passing). Bruno accepted the clip and asked to land it.

## 2026-12-24, wind and water (41.12)

Until now weather moved nothing: the engine pushes only on aero elements, and these structures had none. `MegaCrash.wind` and
`MegaCrash.flood` give each joint one loose-drag element, for half of every beam meeting there, the first time either is called,
so a calm structure keeps its old results. Areas come from a `sail` width per part, hand-sized to about the outline from the side.
In a 1/m model speeds fall by sqrt(m) and forces stay full size, so areas are m times larger; a test checks the push at m = 0.25, 1 and 4.
The engine's wind shear is not used: its 100 m layer does not scale with the model, and gave the 4x driver a different wind.

Peak load (1 = yield) or beams broken in 40 s, wind across the long side, gusts 30%:

| | 80 m/s | 160 m/s | 220 m/s | 60 m flood, 60 m waves |
|---|---|---|---|---|
| Arcology | 0.27 | 0.49 | 0.90 | 0.27 |
| Dome | 0.34 | 0.52 | 0.95 | 0.35 |
| Tower | 0.52 | 2.82 | 543 broken | 0.21 |
| Bridge | 0.70 | 7 broken | 152 broken | 0.31 |
| Walker | 0.08 | 56 broken | 65 broken | 0.09 |
| Spin launcher | 24 broken | 151 broken | 176 broken | 0.30 |
| Mass driver | 8.61, none broken | 425 broken | 418 broken | 29 broken |

The spin launcher's thin casing folds broadside, starting beside the exit gap. Waves carry little speed this deep, so floods do little.
Limits: joints catch the wind, not walls; nothing shelters anything; nothing floats; the sea has no current, so there is no tsunami.
Ran: typecheck, page build, the weather tests (6 passing) and all eight crash tests (38 passing). Clip accepted 2026-12-24; run again after merging master, before landing.

## 2026-12-24, cladding on the tower (41.13)

`src/cladding.ts` holds the tower's 3,888 panels (about 17 m by 20 m each) and takes over the push of the air on it. Each face cell
feels the wind pressure times +0.8 facing it to -0.5 behind and -0.7 along the sides and roof, half as much again in suction at corners.
A panel goes when the pressure across it passes its strength: 7 kPa on average, 30% either way. Each 80 m storey is one closed room: a hole lets
the outside pressure in over 1.5 s (assumed), and that pushes the other sides out. Where panels have gone, the frame drags with 0.7 of the
face it fills (assumed), but only as far as the storey has both a way in and a way out. Deep water breaks panels by its weight.
The engine's own drag elements now feel only water on a clad structure (air density 0). With no weather, results are bit for bit as before.

Wind across a face, gusts 30%, 45 s (peak load, 1 = yield):

| | Panels that tear | Panels that cannot |
|---|---|---|
| 80 m/s | 7% gone, load 0.84 | load 0.88 |
| 130 m/s | 85% gone, load 1.15 | load 5.00, none broken |
| 160 m/s | 97% gone, load 2.10, none broken | breaks at 27 s and topples |
| 220 m/s | all gone by 20 s, breaks at 42 s | breaks at 12 s (measured before the through-flow rule below) |

So shedding the glass saves the frame at 160 m/s. First version let the wind drag on the frame through any hole; at 80 m/s that gave torn
glass a higher load (0.99) than whole glass, so the through-flow rule was added.
Limits: loose panels fall and drift with the wind but hit nothing, and their weight stays on the frame; panels do not stiffen the frame;
no blast pressure on panels; the water's push on them is not passed to the frame. Physics cost on the page 1 to 2 ms a frame.
Ran: typecheck, page build, the cladding tests (6), the weather tests (6) and all eight crash tests (38), all passing; site check 140 of 142, the same two failures as on master. Not landed.

### Same day: stronger glass, after review

The look was not accepted: at 160 m/s nearly the whole skin came off in one cloud and left an empty cage, like a tree losing its leaves.
Panels now hold 30 kPa on average, not 7. That is several times what real towers are glazed for, chosen for how it looks: the glass goes in
patches and the frame is what fails. Wind across a face, gusts 30%, 75 s:

| | Glass gone when the first beam broke | Frame |
|---|---|---|
| 80 m/s | none in 75 s | none broken, load 1.40 |
| 130 m/s | none by 50 s | first beam at 56 s, leaning at 75 s |
| 160 m/s | about 5% | first beam at 38 s, down by 70 s with 52% of the glass on |
| 220 m/s | about a quarter | first beam at 12 s, down by 40 s |

At 160 m/s, 15 kPa still lost two thirds of the glass, 20 kPa 40%, 35 kPa about 2% (first beam at 30 s). The page's "Windproof glass" button is gone.
Inner walls between opposite columns are now drawn, so a hole shows a building behind it. They are drawing only.
In the wind the holes are small and shaded, so those walls hardly show from a distance.
Ran: typecheck, page build, the cladding tests (7), the weather tests (6) and all eight crash tests (38), all passing; site check 140 of 142, the same two failures. Accepted 2026-12-24.
Merged master (ABI 73) before landing. Its engine changes act only with sleeping on, which these structures never switch on, so the tests were not run again after the merge.

## 2026-12-24, a city (41.14)

- **Question.** How many buildings run in real time? One step covers 33 ms.
- **Everything live.** N of the 1.6 km towers (252 joints, 1,320 beams each) in one world, WebAssembly, one thread, alone on the machine, median ms a step:

| Towers | Standing | One cut | All cut |
|---|---|---|---|
| 1 | 2.0 | 2.4 | 1.8 |
| 4 | 8.2 | 10.0 | 7.5 |
| 9 | 17.0 | 22.6 | 23.2 |
| 16 | 29.6 | 35.5 | 42.9 |
| 25 | 49.7 | 71.1 | 55.6 |

  From 9 up the cut runs hit a 15 s time limit and cover only the first 7 to 22 s of the fall. A tower nothing touches costs as much as a falling one.
- **The engine's parking, tried and not used.** With parking on, 16 standing towers fell from 39 to 2 ms, on a shared machine. Once one falls, each change to the rubble ground and each deleted joint wakes every parked tower, and steps went to 50 ms and more.
- **Decision: leave untouched buildings out.** `MegaCrash` takes `blocks`, runs of joints and beams that are one building each. One is put into the engine, in the pose it takes under its own weight, when a cut names it, a blast can reach it, or a joint or the middle of a colliding beam comes within 30 m, now or three steps ahead. One with no yield, no break and nothing near for 8 s is taken out again. Rubble does not rise inside a building that is out. The engine is unchanged; it uses freed slots again, so the host now maps joints and beams to slots.
- **Cost of the city.** 100 buildings, 9,840 joints, 47,520 beams, shared machine, median ms a step over 5 s stretches: standing 0.0; one felled at most 7; five felled at most 22 with 12 buildings in; a street of ten felled at most 39 with 27 in, slower than real time. Worst single steps 45 ms (five) and 118 ms (street, as ten go in at once).
- **Limits.** Damaged buildings that still stand stay in and keep costing about 1 to 2 ms a step each. No wind or water, which would reach every building at once. Panels are drawing only. One thread.
- **Ran.** Typecheck, page build, the city tests (3), all eight crash suites (38), weather (6), cladding (7), all passing; site check 140 of 142, the same two failures as on master. Look accepted 2026-12-24.

### Same day: the city again, with ordinary sleeping

- With Plan 038's 38.13 the engine can hold all 100 towers asleep: 3.5 ms standing, and 11 to 24 ms with five falling, about what it costs with buildings left out (12 to 21).
- **Leaving buildings out stays for now.** The whole step is still over 33 ms in 378 of 1,200 steps with five falling and 688 of 1,050 with a street of ten, against 25 and 2 of 1,200. Two causes: `MegaCrash` walks every joint each step, asleep or not (up to about 16 ms at five towers, more for the street), and single steps of 0.4 to 1 s when the fall starts.
- Next: make `MegaCrash` walk only what is awake and remove that first spike, then measure again and drop `blocks` if it holds.

## 2026-12-25, a colony with its contents (41.15)

- **Question.** Can one way of carrying loose material work both in space and on a world, so that a wreck moves its water and soil to where it lands?
- **How.** Three states, and mass only ever moves between them. *Aboard*: a depth of water on each of 12,288 squares of hull, driven by what the hull itself feels (spin, falls, blows), and soil; both weigh on the joints. *In flight*: up to 16,384 lumps that keep the mass and momentum they left with, push the hull they hit, and slowly freeze. *On the ground*: water runs downhill over the rubble; soil and ice raise the ground.
- **Orbit, 60 s, spun up until it breaks.** 498 beams broken; 87% of the water in flight, 1.5% boiled off, 76% of the soil still aboard; the whole drifts at under 1 m/s. The break-up depends on the moment the motors start: another run had 77% out only after about four minutes.
- **Moon, 60 s, dropped at 400 m/s.** 2,496 beams broken; 99% of the water and of the soil on the ground, as a lake along the wreck, over 100 m deep at its deepest.
- **Engine unchanged.** Moon gravity goes in through the moving-frame step. `MegaCrash` gained `gravity`, `relief`, `cargo`, `carry` and `bury`; without them it does what it did.
- **Found on the way.** Motors that keep turning a torn hull drive the pieces to hundreds of m/s, so here they stop after 20 breaks. The older colony page still has solid ground at height 0 in its space scene, which pieces reach after about 50 s. This scene sits 200 km up; the older page is unchanged. Dropping the colony sets its speed at once; the water took that for a blow, a third of it left the floor, and the sloshing broke beams before impact. A drop now moves the contents too, and has a test.
- **Assumed.** Freezing takes 300 s; how lumps scatter; how deep the soil is.
- **Limits.** No Coriolis force on the water inside. Lumps never touch each other. No tides, no curved ground, no crater, no water flashed to steam on impact. Lakes on the Moon neither freeze nor boil away. Air is only a total that leaks and pushes on nothing. Mist, dust and drop sizes are drawing only.
- **Step cost, on a shared machine.** Median over 10 s stretches 11 to 15 ms in orbit and 4 to 21 ms on the Moon; one step covers 67 ms. Worst single step 64 ms. Not yet measured alone on the machine.
- **Accepted.** The owner saw the narrated video and approved landing it on 2026-12-26.

### Waking near changed ground: far things passed over

- Measured on a task branch where the city sleeps in the engine; the city here leaves buildings out and gains less. Profile of the late fall: finding the parked pieces near a change was nearly 90% of the command cost, a large part of it `Real::min` and `max`, which are calls in WebAssembly. `each_parked` now marks each node with the sides of the box it is past, and a beam with both ends past one side is dropped. Worked out fresh on each call, so there is no cache to go stale (boxes kept per building were considered and not needed).
- Same decisions: a unit test compares it with a box for every node and beam over 200 random worlds, and the final hashes of both 30 s falls are unchanged.
- Command cost, median ms a step from 15 s after the start, alone in the queue. Five towers, two runs each: 1.6 to 2.4 before, 0.1 to 0.4 after. Street of ten, one run each: 1.4 to 2.4 before, 0.3 to 0.4 after.
- Whole-step times do not settle it: the machine drifted by up to twice between identical runs. Steps over 33 ms of 900, five towers: before 28 and 4, after 1 and 18, left out 0 and 21; street: before 50, after 332, left out 75. The saving is just under the 2 ms set beforehand as the mark for dropping the left-out code, so that code stays on the main branch.
- Ran: the new unit test; Rust park_wakes, parked, retire, terrain, surface_load, crater, commands, whole, flight_rest, sleep, deform, activate, threads, world_save; 20 TypeScript files (crash suites, wreckage, weather, saves, recordings and replays). All passing.


### Self-contact filter skipped when every part is active

- `self_reach` tried each feature against each part box of its vessel. In a megastructure every joint is a part, so that grew with the square of a piece, and it dropped at most 7 of about 2,800 to 4,700 features at the median. With self-collision forced it is now skipped; the grid after it finds the same candidates. With activation (ordinary craft) nothing changes.
- Same result: the old and new engines, stepped in turn in one process, had equal candidate and pair counts at each of 900 steps and equal final hashes, for five towers left out, the street left out and the street asleep.
- Median saving a step, first and second 15 s: five towers left out 1.1 and 1.5 ms (14.0 to 12.6, 20.0 to 18.5); street left out 1.1 and 1.8 (15.8 to 14.5, 27.0 to 25.1); street asleep 0.9 and 1.6. Steps over 33 ms of 900: 11 to 13, 31 to 3, 191 to 140. One run each, alone in the queue.
- Ran, all passing: Rust self_collide, self_l6, self_mechanisms, park_wakes, parked, collide, contact_search, collide_scenes, craft_contact, solid_contact, threads, activate, whole, world_save; 28 TypeScript files (self-collision, threads, crash suites, wreckage, weather, saves, recordings and replays). Page build and full suites not run.

## 2026-12-26, a cargo ship that falls (41.17)

- **Question.** Do the loose materials of 41.15 carry from high above a world down into its ground, with small things burning on the way?
- **How.** A 360 m frame of 104 joints and 548 live beams, with 17,000 t of water, soil and metal riding on the joints. A joint that loses a third of its beams lets its load go as pieces, each a lump or a cloud of fragments of one size (1 cm to 3 m). Drag and heating use an exponential atmosphere and the Sutton-Graves estimate, less what a hot surface radiates.
- **Shared ground.** The water and heaps on the ground moved from `ColonySpill` into `LooseGround`; the colony spill tests pass unchanged.
- **With air, 400 s from 90 km at 7.5 km/s.** About 94% of the load lands, 3% burns, the rest is still falling or left the map.
- **No air (Moon).** Nothing burns; all of it lands.
- **Found on the way.** At 3.5 km/s nothing burnt. The first map was too short and 90% of the load flew off its far edge. Spread over kilometres the ground rises by millimetres, so the page draws each heap far larger than life.
- **Assumed.** Fragment sizes, the heat that burns a kilogram, and each joint facing the wind with 150 m².
- **Limits.** Flat world with one gravity at every height, so this is a fall, not an orbit. The frame never melts. Pieces never touch each other or the frame. No craters.
- **Changed 2026-12-27.** The load no longer rides on the joints as a number. It is 192 containers in twelve holds, held by the [shared interior](046_vessel_interiors.md), and leaves through torn sides. The ship starts further back so all of it lands on the map. After 400 s about 84% has landed, 4.5% burnt and 12% is still falling, along 34 to 210 km of track.

## 2026-12-27, a liner that floats (41.16, first part)

- **Question.** Does a 269 m ship sit steadily on the engine's own water at megastructure scale?
- **How.** `ShipCrash` on `MegaCrash`: 120 joints, 514 beams, 320 hull panels, 16 watertight rooms, 53.7 kt. `MegaCrash` gained `floats` (level, rooms, panels). At 1/m size, volumes shrink by m³ and masses do not, so water and air density go up by m³ and drag areas down by m². Without `floats` the values are as before.
- **Still water.** Settles at its designed 10.5 m draught along its length, heel under 0.3°, highest beam load 0.18 of breaking.
- **Pushed over.** Rolls about 13° each way with a period of about 24 s, dying away. The first weight layout gave about 50 s; the weight was moved lower.
- **Swell.** 12 m by 250 m from ahead: pitches up to about 5°, highest load 0.42, nothing breaks. 6 m from the side: heel 2.4° at most.
- **Torn side.** Rooms 1 and 2 flood and the bow goes down.
- **Step cost, alone in the queue, 40 s.** Median 4.3 ms still and 4.6 ms in waves; worst single steps 51 and 49 ms, over the 33 ms one step covers. The cause of those is not looked into.
- **Assumed.** How the weight and steel are spread, and the simplified hull lines.
- **Limits.** Water does not pass between rooms or gather at the low end; a room loses lift evenly. No page yet.
- **Ran.** Typecheck, the ship tests (5) and the 13 other test files that use the shared crash code or hulls, all passing.

### Same day: an iceberg (41.16, collisions)

- **Iceberg.** 80 joints and 397 beams of ice, 288 kt, afloat on 36 closed cells of its own. A deeper, narrower first shape rolled over by itself.
- **Drag by panel.** A floating structure's outside now drags as plates, so it slips along and resists sideways. The old drag, equal in every direction, would have stopped the ship in seconds. Propellers push at the stern until the first break; it holds 11.3 m/s (22 knots).
- **Plating strength decides.** With plating at the frame's strain limits (yield 0.005, about 1,000 MPa) a side blow opened two rooms. Riveted plating is now set to yield at 0.002 (about 400 MPa) and part at 0.006 (assumed). It still rides the 12 m swell with nothing broken, highest load 0.68.
- **Side blow, 45 s.** Riveted: 74 hull beams torn, 11 rooms open, stern lifted out, sunk. Strong plating: two rooms open and still afloat after a minute.
- **Head-on.** The riveted ship tears 158 beams, breaks its back and sinks.
- **Step cost, alone in the queue, 45 s.** Side: median 3.6 ms, 99th percentile 8.8, worst 62. Head-on: 6.1, 17 and 36. One step covers 33 ms; the single long steps are not looked into.
- **Limits.** One broken beam opens a whole 17 m panel, so it sinks in about a minute, against over two and a half hours in 1912. No ice beam has broken in these runs. The outcome is sensitive to course and strength. Water still does not pass between rooms.
- **Drawing only.** Funnels, masts, the ice's fine shape, smoke and spray.
- **Ran.** Typecheck, page build, the ship tests (9) and the 13 other files using the crash code or hulls, all passing. Look not yet accepted.


### Same day: water inside, and breaking in the middle (41.16)

- **Question.** Can the side-hit ship fill from the bow, lift its stern and break in the middle with nothing scripted?
- **Engine, opt-in (ABI 74, 0.39.0).** `core/src/pool.rs`: each compartment's water has a level square to gravity and presses from inside. It flows at C_d·A·sqrt(2gΔh), either way, through cracks (`setCrack`: broken edge length times a width) and passages (`addPassage`). A torn shared wall joins the two rooms, not the sea. A room not closed, half or more torn, or stretched past 1.5 times its volume counts as open sea. Its weight is felt, its inertia is not, and air always escapes. Worlds that do not use it step and hash as before.
- **Ship.** Both diagonals in every hull panel (with one, it sheared at the third room). Plates near bow and stern at 0.55 strength, for the iron-riveted ends; midships at 0.4, set so it parts about where the Titanic did. Crack width 0.6 m at full size; water crosses each bulkhead 14 m up. Ice overlaps the side by 15 m.
- **Side blow.** 9 beams torn, four rooms open. Water spills aft for about two minutes; the hull parts in the tenth of sixteen rooms at about 140 s with the bow 10° down. The stern falls back almost level, the bow hangs from the keel, then the stern tips up and is under by about 200 s.
- **How firm.** Middle parted in all six scan runs where the ice opened four rooms (ends 0.55 to 0.6, middle 0.3 to 0.4, crack 0.4 to 0.6). In two runs with stronger ends (0.65, 0.7) only two beams tore and it was still afloat at 330 s. With a strong middle and hand-made cuts it sank in one piece. An equally strong hull has no tears and stays dry.
- **12 m swell.** Nothing breaks, but the load reads about 2.2: the weak middle bends for good. A little water enters the end rooms by the hatches.
- **Step cost, alone in the queue.** Side, 170 s: median 9.6 ms, 99th percentile 17.9, worst 96.7. Head-on, 45 s: 9.3, 14.4 and 79.3. One step covers 33 ms. The machine was slower than at the last entry; in one process the old ship took 8.8 ms and the new 10.4 before the crash, mostly the extra bracing. Water is under 3%. The single long steps are not looked into.
- **Page.** The camera travels with the ship; a first recording had it drift out of frame before it broke.
- **Ran, all passing.** Typecheck, page and package builds; Rust pool (7, new), flood, hull, afloat, water, water_drag, raft, round_sea, ffi, commands, world_save; the ship tests (10) and 44 other TypeScript files (water, hull, saves, recordings, package, crash and craft scenes). After that, local master was merged (TypeScript 7, no engine change): typecheck and page build again. Full suites not run. Look not yet accepted.
- **Accepted and landed.** The owner accepted the look the same day. On the code merged with local master, the same Rust and TypeScript files as above passed again (Rust 11 files, TypeScript 45), then a later master commit (rocket fuel trial only) was merged with typecheck and page build.
- **The rare long steps, looked into.** They are not the simulation's work. The side blow is deterministic (three 175 s runs broke the same beams on the same steps), so real work would be slow on the same step every time. On a shared machine 81, 47 and 180 of 5,250 steps ran over 33 ms, none of them in all three; best of three, no step after the first took more than 18.4 ms, the snap included. Alone in the queue, twice each in one process: side 50 s had 3 and 22 such steps, head-on 30 s had 1 and 0, and only the first step was long for a reason. The time was in the engine call; garbage collection coincided with one of the listed steps, for 4 ms. The first step of a page is long (94 to 151 ms) because the browser engine compiles the WebAssembly on first use: 24 ms when compiled up front. No code changed. Measured in Node, not in a browser, and only for the ship.

## 2026-12-27, a base hung from bags of gas (41.18, first part)

- **Question.** Can a deck with a runway hang from balloons on the shared crash module, and break up by itself when some tear?
- **Bags.** `src/gas-bags.ts`, no engine change. Each panel of a closed net feels the pressure inside less outside at its own height, so lift, the pull in the fabric and a limp bag's shape follow. A torn edge opens a gap that lets gas out at the speed its pressure gives; gas above a hole stays. The joints carry the gas and half the displaced air as mass, not weight. `MegaCrash` gained `gas`, and beams a `rope` flag.
- **Base.** 512 joints, 1,862 beams, 1/9 size. Twelve bags 128 m tall and 92 m wide, 422,000 m³ and about 574 t of lift each, 6,900 t in all. Air 1.5 kg/m³ at one bar and 75 °C, gravity 8.87. Strengths of steel, cable and fabric are assumed, and it weighs what the bags lift.
- **Staying level.** Letting gas out of high corners was tried first and dropped: nothing brings it back, and an untouched base went on to shed ballast. Now a fan at each mount pushes up to 8% of a bag's lift, and ballast goes only where that is not enough.
- **One corner bag.** Dips about 80 m at that end and tips 10°, sheds about half its ballast, and hangs 2 to 3° off level after 50 s. Only fabric tears.
- **Four over the middle.** The keel parts there within 5 s and the deck folds, over 80 m deep. **Four on one side.** It rolls to about 70° and the deck tears up.
- **Limits.** Terminal speed is about 8 m/s, set by an assumed drag. The fans have no power budget. Air does not leak into a limp bag. Domes, houses, plating and clouds are drawing only.
- **Drawing.** Clouds are heaps of painted lumps that face the camera, sorted far to near. Runway marks, domes and houses vanish with the piece of deck under them.
- **Checks.** Typecheck, page and package builds. 21 TypeScript files, 105 tests, all pass: cloud, ship, tower, city, bridge, dome, arcology, walker, spin, driver and colony crashes, colony spill, mega-weather, cladding, sky base, balloon base, index, weather, world save, package and package version. No Rust file changed, so no Rust tests. Three step medians were 6 to 8 ms of the 50 ms step on a shared machine.
- **Accepted.** The owner accepted the look on 2026-12-28. Landed on local master, which had not moved since the checks above. Planes come next.
- **On dev.** Merged with local dev, where the cargo fall keeps 41.17. On the merged code: typecheck, wasm, page and package builds, and 23 TypeScript files with 117 tests, all pass: those above plus cargo ship and interior. No full suites.

## 2026-12-28, planes at the cloud base (41.18, second part)

- **Question.** Can a plane land on, take off from and crash into a base that floats freely, with forces only?
- **Plane.** `src/plane-crash.ts`: 53 joints, 231 beams, 40 t, 40 m span, on six wing strips of the engine's own air forces. A simple pilot on the host sets flaps, thrust and brakes from where the runway is now. It is a `later` part of `MegaCrash`: not in the engine until it arrives. Without it the base moves exactly as before (largest difference 0 over 21 s with a popped bag).
- **Contact.** The engine's contact is between beams, and a deck's are tens of metres apart. `src/skins.ts` lets a joint touch the faces between them. Each push is taken from the face's three corners. A face gives way at a set force, its edges are cut, and the gas code does the rest. No engine change.
- **Land.** Touches down some 90 m past the threshold, brakes, stops about halfway, and stays put on a level or tilted deck. The base dips about 1 m. **Take off.** Leaves the deck 50 to 100 m before its end. Nothing breaks in either.
- **Into a bag.** At about 96 m/s it goes in one side and out the other, losing 12 or so body beams. The bag keeps about 40% of its gas, above the holes. The base sinks about 10 m, leans 3°, and is back within 1 m and about 1° after 40 s. Only fabric tears on the base.
- **Unplanned.** With a parked plane and four bags gone on one side, the deck tilts until the plane slides off.
- **Faults on the way.** Wheels without static grip crept down a slope. Grip measured along the body, not the deck, tipped it on its nose. Main wheels under the centre of mass let it sit on its tail. Hitting a row of bags head on tore six.
- **Cost.** A step of 50 ms took 9 ms alone and 14 with a plane on a shared machine. The rest is the solver working on the plane's beams, not the contact.
- **Limits.** Strengths of skins, tyres and plane are assumed. Joints touch faces, beams between them do not. The plane meets the deck and the bags, not cables, domes or houses. The pilot was not tried in strong wind. Windows, propellers and paint are drawing only.
- **Checks.** Typecheck and page build. 22 TypeScript files, all pass: the four new plane tests, and cloud, ship, tower, city, bridge, dome, arcology, walker, spin, driver and colony crashes, colony spill, mega-weather, cladding, sky base, balloon base, cargo ship, index, weather, world save and interior. No Rust file changed, so no Rust tests. Package build, package and package version tests also pass. The owner accepted the narrated video on 2026-12-28.
- **On dev.** Merged with local dev, which had only a record line more, so the code is the code checked above. Typecheck and the four plane tests again pass on the merge. Not pushed.
