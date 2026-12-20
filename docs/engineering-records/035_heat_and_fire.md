---
type: EngineeringRecord
title: Heat and fire
description: Evidence and decisions for Plan 035 - node temperatures, hot strength, re-entry heating, heat shields, cook-off and fire, and how each uses a system that already exists.
timestamp: 2026-12-16T00:00:00.000Z
plans: [/docs/plans/035_heat_and_fire.md]
tags: [heat, re-entry, fire, melting, materials, aerodynamics]
---

# ER 035: Heat and fire

Append-only. Newest section last.

## 2026-12-16 — Plan proposed

- **[action]** Read the failure, aerodynamics, hull, fuel, explosion, estimate, sleep and park code, and the notes that set heat aside (Plans 006, 009, 019, 022, 030, ER 034). Wrote Plan 035. No engine code changed, no tests run. Number 034 is taken twice, by shared air here and by a plan on an unmerged branch, so this takes 035.
- **[finding]** The core has no temperature anywhere. The only fire is the town experiment's rule (`src/fracture.ts`): every 18 ticks a burning timber lights timber it touches. It has no temperature, and runs in that experiment's own worlds.
- **[decision]** Weaken through `yield_strain`. The solver already caps a yielding beam's force and lets its rest length flow, and `failure.rs` breaks it at total strain. A hot share on yield gives sag, then failure, with no new damage model. Carbon never yields, so its share goes on `break_strain`.
- **[finding]** The estimate and sleep read `yield_strain` straight from the world, apart from the copy in the island buffer. Both must see hot strength, or a rigid craft would never notice it had weakened.
- **[decision]** One temperature per node, not per part or per beam. Nodes already own mass and join beams, so conduction and shared joints come free. A part-wide temperature could not burn through on one side.
- **[decision]** Heat per face, not per aero element. Aero elements are strips, stations and plates placed for drag and lift. Hull triangles cover the skin and have an outward side.
- **[rejected]** Softening stiffness too (changes solver behaviour, little to see). Heat expansion (steel gives about 1% at 800 K of heating, and the stiffness scale of 0.1 would understate its force tenfold).
- **[finding]** Worked entry, a throwaway point-mass calculation outside the repository: exponential air (1.225 kg/m³, 8,500 m), mass over drag area 350 kg/m², stagnation convection `1.74e-4 · sqrt(density / nose radius) · speed³`, emissivity 0.85. Balance temperature is where radiation alone matches the peak. An estimate of size, not a check of the engine.

| World radius, entry speed, angle | Nose radius (m) | Peak heat (kW/m²) | Balance (K) | Peak load (g) |
| --- | ---: | ---: | ---: | ---: |
| 6,371 km, 7.8 km/s, 1.5° | 2 | 810 | 2,020 | 7.7 |
| 6,371 km, 7.8 km/s, 1.5° | 0.1 | 3,620 | 2,940 | 7.7 |
| 1,000 km, 3.05 km/s, 2° | 2 | 64 | 1,070 | 2.9 |
| 600 km, 2.35 km/s, 3° | 2 | 35 | 920 | 2.1 |
| 600 km, 2.35 km/s, 3° | 0.1 | 154 | 1,340 | 2.1 |

- **[finding]** Small worlds heat far less, as heat goes with speed cubed. At 600 km the balance temperature behind a blunt nose still reaches the melting range of aluminium (about 870 to 930 K) and the range where steel has lost about half its strength. Real numbers therefore work, with a world gain for games that want more drama.
- **[finding]** Plain explicit steps should be stable. By hand, the fraction of a temperature gap closed per 60 Hz step is at most about 3e-4 by conduction over 0.1 m, and about 0.035 by radiation from 1 mm of carbon at 2,500 K. Both are far below 1, so the heat pass needs no substeps. Water cooling is not worked out yet.
- **[question]** Strength tables, ablator and burn numbers in the plan are starting shapes from general knowledge, not sourced. 35.0 must source them.
- **[question]** Placement and weight on the roadmap are the owner's. Default: after explosions.

## 2026-12-17 — Hot worlds, lava, sunlight and lasers added

- **[decision]** The owner asked for landing on very hot worlds, lava, orbiting too close to a star, and space lasers. Added as 35.4b and 35.4c, after re-entry and before fire, as they reuse its faces and shadow grid. Added a dented tank that fails only when heated to 35.5. No engine code changed, no tests run.
- **[finding]** One temperature for the surroundings was wrong for orbit: a craft would radiate into a 288 K room. The plan now has an air temperature and a sky temperature.
- **[finding]** The core holds one liquid per world (`water.rs`: a level or a sea radius, a density, waves). Lava reuses it, so water and lava cannot share a world without a larger change.
- **[decision]** The host gives the light's direction and strength. Orbits and stars stay out of the core. A laser is the same light limited to a spot.
- **[finding]** Worked balance temperatures for a black surface facing the light in vacuum, from 1,361 W/m² at Earth's distance. "One side" has an insulated back, "both sides" is a thin plate radiating from each. An estimate, not a check of the engine.

| Light | kW/m² | One side (K) | Both sides (K) |
| --- | ---: | ---: | ---: |
| Sun at 1 of Earth's distance | 1.4 | 394 | 331 |
| Sun at 0.5 | 5.4 | 557 | 468 |
| Sun at 0.2 | 34.0 | 880 | 740 |
| Sun at 0.1 | 136.1 | 1,245 | 1,047 |
| Laser, 100 kW over 1 m² | 100.0 | 1,152 | 969 |
| Laser, 1 MW over 1 m² | 1000.0 | 2,049 | 1,723 |

- **[finding]** By the draft strength table, 737 K leaves steel about 83% of its strength, aluminium about 19% and carbon fibre none. Not sourced yet (35.0).

## 2026-12-17 — Light push, priorities and a speed gate

- **[decision]** The owner asked for one beam to serve as weapon and tool. A light now heats and pushes, with separate gains, and a game chooses. This replaces "a laser gives no push". By hand: force is `2 · power / c` on a perfect mirror, 6.7 N for 1 GW, and about 9 µN/m² for sunlight at Earth's distance, so real values alone would not be playable.
- **[decision]** The owner wants speed and fun ahead of realism and strict determinism, with features kept real time as they add up. Added 35.0a, a busy scene with a budget, before any heat code, and a rule that each later phase must stay inside it. Existing determinism stays, as tests and replays use it.
- **[finding]** Costs so far are per feature (ER 015, 022, 029, 030, 033). I found no record that times craft, blast, broken pieces and water in one scene, so their sum is unknown.
- **[decision]** Hot air and hot ground move ahead of re-entry in the order: they need no shadow pass. Thin-film sails go to North Star.
- **[decision]** Flowing and setting lava leaves North Star for its own [Plan 036](/docs/plans/036_flowing_lava.md), in parallel. This plan keeps the heat rule and the still lava sea.

## 2026-12-18 — Standalone trial, and one tank fire moved forward

- **[decision]** The owner gave the go-ahead for a trial on its own branch, ahead of 35.0a, and asked for a tank that can burn slowly without exploding. Added 35.2b, after hot air and ground. Spreading fire stays at 35.6.
- **[action]** Built `core/experiments/heat.rs`: node temperatures, conduction, radiation, air, a hot list and strength tables. It writes hot strengths into an ordinary live world between steps. No file under `core/src` changed, so no ABI, save or recording is touched. Checks in `core/tests/heat_trial.rs`, timing in `core/examples/heat_cost.rs`.
- **[verification]** `heat_trial`, 8 of 8 pass, native release:

| Check | Result |
| --- | --- |
| Insulated bar, 10 minutes | total heat kept within 1e-9 |
| Bar held hot at one end | within 0.001 of the textbook curve at three distances |
| Plate in sunlight in vacuum, three strengths | 331.0, 740.0 and 1,046.7 K, equal to the worked values |
| Hanging load on one beam, steel and aluminium, three loads | starts to flow within 1 K of the table's temperature, parts 9 to 21 K later at 5 K/s |
| Steel truss over a burner | sags 0.47 m, first beam breaks at 28.8 s; the unheated copy does not move |
| The same truss and load in 737 K air | aluminium breaks at 69 s; steel stands at 736 K for 270 s |
| Energy while the truss heats | no rise above rounding before the first break |

- **[finding]** 10 Hz is as good as 60 Hz here: the truss broke 0.05 s apart, the single beams within 1 K. Use 10 Hz in 35.1 unless a faster source needs more.
- **[finding]** Cost, native, one thread, exclusive, median of nine: 74 µs a tick for 1,000 hot nodes, 824 µs for 10,000, 9 µs for 100 hot nodes in either craft, about 0.01 µs when nothing is hot. With every node hot that is under 0.8% of the step at 60 Hz and 0.13% at 10 Hz. The step here is a fully live lattice (10.2 ms for 1,000 nodes), so the share will be larger on a mostly rigid craft. Not measured in WebAssembly, and no faces or shadows are included.
- **[finding]** The solver reads a yield of 0 as "never yields", so a melted beam would become unbreakable by flow. Melting must be a break. The trial sets a break limit below zero, which sends the ordinary event.
- **[finding]** A craft in vacuum never settles if it cools towards a 3 K sky, so it would never leave the hot list. Cooling now stops at an idle temperature.
- **[finding]** The trial's aluminium table, from memory of the Eurocode 9 fire values, leaves about 4% at 737 K, against 19% by the plan's draft. Steel keeps about 86% (Eurocode 3, also from memory). A web search on this date did not confirm either table. 35.0 still has to source them.
- **[limitation]** Both trusses use one stiffness and node mass, so the 737 K result compares strength and heat numbers only. The air exchange rate (100 W/(m²·K)) is a guess. Rigid, sleeping and parked craft, saves and threads are untested: the estimate and sleep code must still learn to read hot strength.
- **[decision]** Wire into the engine after the wind branch merges, as both change the same shared files.

## 2026-12-19 — Narrated video of the 737 K check

- **[action]** Added the `heat` explainer: `core/examples/heat_frames.rs` records both trusses from the live solver, `web/explainers/heat.html` replays them side by side, and `scripts/explainers/heat.demo.mjs` records the page. Build the web pages first, then run the exporter, then the explainer.
- **[verification]** The exporter repeats the trial: aluminium first breaks at 69.3 s, last at 87.7 s, 17 beams broken; steel 0 broken and unmoved at 736 K after 270 s. At the first break the aluminium is at 589 K with 24% of its strength, while the steel is hotter, at 686 K with 97%. Final clip 56.6 s; sound level and stills of each segment checked. No test suite was run, as no engine or lab code changed.
- **[limitation]** The wall is only drawn. The scene has no wall or ground to hit, so the aluminium wreck swings through the wall and then falls out of view.

## 2026-12-19 — Standalone trial of the small tank fire

- **[action]** Built the 35.2b rules in the heat lab: `core/experiments/tank_fire.rs` (leak, light, burn, run dry, cook-off) and `core/experiments/burning_craft.rs` (a live craft standing on its belly tank, 160 kg at each end). It reads the engine's hits and breaks, and acts through `set_fuel` and `explode_tank`. No file under `core/src` changed. Checks in `core/tests/tank_fire_trial.rs`; timing added to `core/examples/heat_cost.rs`.
- **[verification]** `tank_fire_trial`, 6 of 6 pass, and `heat_trial`, 8 of 8, native release. The fuel is 12 kg unless given:

| Check | Result |
| --- | --- |
| Dropped at 2, 3.5, 5 and 12 m/s | holds; leaks; leaks and burns; bursts |
| 3 kg of fuel | burns out at 50 s, no beam broken, stands |
| 12 kg of fuel | first beam breaks at 65 s, the ends drop 1.36 m, the craft parts at 154 s; the tank never bursts |
| The same leak in vacuum | never lights, no beam broken, stands |
| Vacuum, fuel with its own oxidiser | burns |
| Cook-off at 600 K, 6 and 12 kg | bursts at 62 and 86 s |
| No leak, with the lab and without it | same state hash after 600 steps |
| The long fire run twice | same state hash |

- **[finding]** 15 of the 21 beams broken at the parting had no strength left; the other 6 were overloaded. So the craft fails by both melting and load.
- **[finding]** Folding is the usual end, not parting. In the last tuning scan all nine craft with 12 kg of fuel broke their backs, but only one parted within 180 s: the flame has to reach the top beams as well as the bottom ones. The scene uses that one. A game that wants more craft to part needs a taller or wider flame, or a moving craft.
- **[finding]** An aluminium tank's wall loses its strength before 900 K, the default cook-off limit, so there the craft breaks first. The cook-off check lowers the limit to 600 K.
- **[finding]** Cost, native, one thread, exclusive, median of nine: one fire adds 1.6 µs a tick with 1,000 nodes and 17 µs with 10,000, at most 0.004% of a step at 10 Hz. It looks at every node each tick, so a craft with many fires should search near the leak only.
- **[limitation]** Leak, spark, flame and cook-off numbers are tuned for play, not sourced: 0.06 kg/s, with 5% of the heat landing on the craft. The leak rate does not depend on the size of the hole. A leak under water still burns, thin air is only air or no air, and an engine nearby lights a leak only if the caller says so. There is no smoke or flame to see. Not measured in WebAssembly.
- **[decision]** 35.2b stays open: the engine wiring, the page and the video remain.

## 2026-12-19 — Narrated video of the small tank fire

- **[action]** Added the `fire` explainer: `core/examples/fire_frames.rs` records three copies of the craft from the live solver for 180 s, `web/explainers/fire.html` replays them side by side, and `scripts/explainers/fire.demo.mjs` records the page. Build the web pages first, then run the exporter, then the explainer.
- **[verification]** The exporter repeats the trial. All three leak and light at the landing.

| Craft | Ending |
| --- | --- |
| 3 kg of fuel | fire out at 50.2 s, no beam broken, stands |
| 12 kg of fuel | first beam breaks at 65.3 s, parts at 153.6 s, 21 beams broken, no burst |
| 12 kg, cook-off at 600 K | first beam breaks at 65.3 s, tank bursts at 90.2 s, 63 beams broken |

- **[verification]** Final clip 61.1 s; sound level of each segment and stills every 2.5 s checked against the narration. No test suite was run, as no engine or lab code changed.
- **[finding]** The parting is hard to see: the folded left half stays standing behind the right half. The page outlines the parted piece and labels it.
- **[limitation]** Flames, smoke and the burst puff are drawn by the page, not simulated. The burst at 90.2 s is later than the 86 s in the cook-off check because that check uses lighter ends, 20 kg each.
- **[decision]** 35.2b stays open: the engine wiring and a live page remain.

## 2026-12-19 — Temperature and weakening in the engine (35.1 and 35.2)

- **[action]** Built 35.1 and 35.2 in the core and the host: node temperature, spreading, cooling by air, water and radiation, weakening, melting, commands 92 to 98, event 31, saving and hashing. ABI 61, package 0.26.0, no dependency change. A Heat page plays a fire at a craft's foot beside a cold twin, and a hot world. Committed recordings had their ABI header word patched from 60 to 61.
- **[decision]** Heat ticks at 10 Hz, just before parking. Hot nodes are kept on a list, every node is swept once a second, and a node leaves the list within 1 K of balance with its surroundings.
- **[decision]** Conduction moves at most 1/32 of the smaller end's heat capacity per tick, and the surroundings close at most half the gap per tick. This keeps it stable at any setting.
- **[decision]** Heat multiplies a beam's yield strain, or its break strain if it never yields. At zero strength it breaks, with a melted event before the break event. Aluminium does not regain lost strength on cooling. Joint break loads are not heated yet.
- **[decision]** A sleeping or rigid craft wakes when a hot beam nears its weakened limit, and can park live below 0.9 of it. Melting always wakes it. Frozen and packed craft hold their heat until they return.
- **[decision]** Nothing enters the hash until the first heat command, so older worlds keep theirs.
- **[finding]** Steel parted at 881 K against 863 K from its table, at half its cold load; aluminium at 548 K against 533 K. Live, rigid and parked stacks first failed on the same step, 3533. A heated truss sagged 0.485 m before its first break at 28.8 s. Energy gained: 5.7e-11 J. A bar heated at one end read 0.4797 against 0.4795 from the textbook.
- **[finding]** Page fire, rocket: at 20 MW the first beam breaks at 21.1 s and the top is 3.2 m lower by 42 s; at 8 MW it breaks at 53 s; at 2 MW nothing breaks in 60 s. The cold twin never changes.
- **[finding]** Hot world with thick air at 464 °C, the surface temperature of Venus: the hopper's legs give way at 31.9 s. The rocket falls to about 4% strength at its weakest beam and still stands after 180 s. It comes down at 520 °C (132.8 s), 560 °C (80.6 s) and 600 °C (62.9 s). So the page starts the hot world with the hopper.
- **[finding]** The first Heat page video showed the 600 °C rocket shrinking from 15 m to a 2 m stub: the scene had not sent the collision surface, so wreckage passed through itself. It now compiles with `collide`. First-break times did not move; the 600 °C rocket now comes apart ring by ring, with pieces 5 to 8 m from its axis.
- **[finding]** Cost, ten live rockets, 1,470 nodes and 8,080 beams, median per step: 20.5 ms with heat off, 20.8 ms on and cold, 20.9 ms with every node hot. The difference is inside the spread between runs. Ten fully live rockets are over a 60 Hz step with or without heat.
- **[limit]** The material tables are still drafts (35.0). The page's fire is a fixed power shared over the lowest fifth of the craft, not a flame, and it does not spread. The hot world's air exchange, 1,000 W/m²K, is a chosen value.
- **[test]** Passed: the Rust heat suite (12 tests) and the Rust suites that use the changed modules (22 result groups), the TypeScript suites for recordings, saves, package, events, sleep, threads, weather, parts and the site (594 tests, 6 skipped; one page subtitle failure, fixed and rerun), and the Heat page ending on Node's hash in a browser, and the two Heat scenes. Not run: the full suites.

## 2026-12-19 — Hot metal crumples, and wreckage stops sliding away

- **[action]** Hot steel and aluminium now crumple before they part and keep the shape when they cool. The host reads each beam's length change with `beamStrains()`, and the pages draw a squashed beam as a curve and a stretched one thinner. ABI 62, package 0.27.0, no dependency change. Committed recordings had their ABI header word patched from 61 to 62.
- **[decision]** A hot metal beam may strain up to 0.35 more than a cold one before it breaks, in step with the strength it has lost. On cooling the allowance shrinks only to the part already used, so a crushed beam does not snap as it cools. The simulated beam stays straight: the curve is a picture, and a game picks its own.
- **[finding]** A burning rocket's foot shot out sideways at 4.5 m/s. Its halves overlapped where the beams had melted, and the pass that separates overlapping craft slid them apart at a fixed speed. Pieces that part at a hot beam now keep the overlap they had as their rest distance.
- **[finding]** Replay tests caught a first version that did this for every tear: it broke docking and moved three recordings. It now applies only to pieces that part at a hot beam.
- **[finding]** The rocket then stood about 1 m above its foot. Two causes: nodes that had lost every beam still held craft up, and hull nodes have large collision radii to seal the gaps between them.
- **[decision]** A node whose beams have all broken, at least one below half strength, stops touching craft and still touches the ground. Both ends of a melted beam shrink to a 0.1 m collision radius at most.
- **[finding]** Broken beams, before and after: burning rocket 72 and 24 at 24 s; hopper on the hot world 60 and 8; rocket at 600 °C 416 and 48. Fastest sideways speed after the first break: 4.5 and 0.1 m/s for the burning rocket, 6.9 and 5.0 m/s for the 600 °C rocket.
- **[finding]** With the air cooled 63 s into the 600 °C run, the rocket stays up with a crushed lower section: 8 beams broken and its top 0.5 m lower at 75 s, against 303 broken and 12.5 m without crumpling.
- **[limit]** The allowance is one number for both directions, so a beam crushed 30% hot also stretches that much further once cold. Fully melted beams still vanish. Collisions follow the straight line, not the curve.
- **[test]** Passed: the Rust heat suite (14 tests) and the Rust suites that use the changed modules (33 result groups, none failed), and the TypeScript suites for recordings, saves, package, events, collisions, sleep, threads, parts, the pages and the Heat scenes (625 tests: 619 passed, 0 failed, 6 skipped). Not run: the full suites. Not measured: speed since crumpling was added.
- **[finding]** Cost of crumpling, the build before it against this one, interleaved, median of five runs. Ten live rockets: 21.8 and 23.1 ms a step with heat off, 22.2 and 23.7 ms all hot. Single runs spread from 19 to 26 ms, so a difference that size is not resolved. One burning rocket over 90 s: 1.36 and 1.90 ms a step, a real rise (the ranges do not overlap), likely because more of the craft stays joined and live. One rocket at 600 °C: 1.63 and 1.70 ms, no clear difference. The busiest second stays under 8 ms for both single-rocket scenes.
- **[finding]** Drawing the Heat page in headless Chrome, main-thread time per frame, one run each: 1.1 and 1.4 ms for the burning rocket at 40 s, 0.6 and 1.5 ms for the 600 °C rocket at 80 s. The cold rocket also read higher, 0.9 and 1.4 ms, so part of the rise is not the curves.

## 2026-12-19 — Tank fires on any craft (35.2b)

- **[action]** Any tank can now leak, burn, go out and cook off. Commands 99 to 101 tag a tank, set its flame and open a leak; events 32 to 34 say it leaked, caught fire and went out. The host has `tagTankFire`, `leakTank`, `clearTankFire` and `world.tankFire(tank)`. The Heat page gains a Burning tank scene with a lit craft beside a leaking twin that is never lit. ABI 63, package 0.28.0, no dependency change. Committed recordings had their ABI header word patched from 62 to 63.
- **[decision]** A tank leaks when it is hit above `leakSpeed` or loses a beam, and lights when hit above `sparkSpeed` or when its wall reaches the fuel's ignition temperature. The flame stands above the leak and its heat lands on the nodes within its reach. Fuel still in the tank keeps the wall cool. Fire ticks at 10 Hz with the rest of heat.
- **[decision]** A fuel-only leak needs air and goes out in vacuum; a tank with its own oxidiser burns there too. Neither burns under water. Nothing enters the hash until the first tank is tagged.
- **[finding]** One craft dropped at rising speeds: 2 m/s holds, 3.5 m/s leaks, 5 m/s leaks and burns, 12 m/s bursts.
- **[finding]** The trial's endings hold in the engine. With 3 kg of fuel the fire runs dry at 50.1 s and the craft stands with nothing broken. With 12 kg the first beam breaks at 65.6 s and the craft's back goes without a burst. With cook-off at 600 K the tank bursts at 62.0 s, and a fuller one at 94.2 s.
- **[finding]** Page scene, unlit twins unchanged throughout:

| Craft and leak | First beam breaks | Tank bursts |
| --- | --- | --- |
| Rocket, 2 kg/s | 11.2 s, then the top falls off | 55.8 s |
| Rocket, 5 kg/s | 4.5 s | 22.5 s |
| Rocket, 10 kg/s | 2.2 s | 11.7 s |
| Hopper, 0.5 kg/s | none in 120 s | none |
| Hopper, 2 kg/s | 67.1 s | 84.6 s |
| Hopper, 8 kg/s | 16.7 s | 21.1 s |

- **[decision]** The page's leak stops at 10 kg/s, because at 20 kg/s the fire also bent the unlit twin 14 m away. The leak faces away from the twin, so a falling top lands clear of it.
- **[finding]** Putting the hopper's fire out at 20 s saves it: it still stands at 60 s.
- **[limit]** Fire does not spread from one tank to another, flames are drawn by the page, and the fire table and material tables are drafts (35.0).
- **[test]** Passed: the Rust tank fire suite, the Rust suites that use the changed modules and the library tests (194 tests, none failed), and the TypeScript suites for recordings, saves, package, events, sleep, parts, pages and the Heat scenes (689 tests: 681 passed, 0 failed, 8 skipped). Not run: the full suites.
- **[finding]** Cost, interleaved, median of five runs, with a wide spread between runs. Ten live hot rockets: 35.2 ms a step on the build before tank fires (29.0 to 42.2), 31.3 ms on this one (28.9 to 40.5), and 29.4 ms with a tank burning on each (29.1 to 47.1). No added cost shows, but a difference of a few ms would be hidden. The Burning tank scene averages 4.1 ms a step over a minute, its busiest second 8.1 ms. With the tanks shut it averages 0.6 ms, because both craft park.
- **[test]** The leak was moved to the far side from the twin while those checks ran, so the Heat scene and page tests were run again afterwards and passed.
- **[action]** Added the `tank-fire` explainer, recorded from the live Heat page, 69 s with local narration. The page freezes while it jumps ahead between scenes and the recorder kept those waits under the narration, so `scripts/explainers/trim-waits.mjs` cuts them and pairs each clip with its live picture. Sound level and one still a second were checked against the narration.
- **[change]** Merged the storm work from master. Storms keep command 99, so the fire commands are now 100 to 102 (an earlier line here says 99 to 101). The joint engine is ABI 64 and package 0.29.0; the ABI word of the 50 recordings at 63 was patched to 64. No dependency changed.
- **[test]** After the merge: wasm, page and package builds and typecheck passed. TypeScript, 78 files: 674 tests, 672 passed, 0 failed, 2 skipped. Rust, the library and 49 suite runs including fire, heat, weather, saves, teleport and self-collision: 0 failed. A new test burns a tank in a moving storm, saves it and reloads it to the same hash. Not run: the full suites, and any timing of fire and storm together.
- **[test]** A second merge from master (smoke drift and wash, no engine change) passed typecheck, the builds and 16 files of wash, explosion, effect, Heat, site, package, weather and harbour tests: 203 passed, 0 failed. Merged into master.
- **[decision]** The owner parked spreading fire (35.6): it needs ground that burns, buildings of mixed materials and a fast nearby lookup, listed under 35.6 in the plan. The owner also asked for no full suite runs for now; focused tests only.
