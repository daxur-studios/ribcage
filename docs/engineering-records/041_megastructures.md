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
- **Rubble.** A joint within 15 m of the ground and under 12 m/s for 0.8 s, whose live beams all lead to joints like it, is deleted. Its mass goes into the ground as a mound at most 120 m high, at 300 kg/m³ (assumed: crushed hull with voids). The ground rises at most 4 m a step.
- **Mix chosen.** Contact while it moves, ground once it rests. One run on a shared machine, median ms a step by 5 s window: 6.5 falling, 8.9 at the worst of the crash, 1.1 a minute after the drop. Without either, 8.8 falling and 4.6 at the end on a busier machine, so compare the shape and not the exact figures. A step covers four frames.
- **Checks.** Energy never rises by more than 1% after impact, new ground weighs what the settled joints weighed, and two runs give the same hash.
- **Drawing only.** Lumps finer than 500 m, loose plates, dust.
- **Limits.** Settled wreckage cannot be woken or dug out. The rubble is a height field, so no caves or overhangs. The existing fine deformable patch only goes down and is 32 m wide, so it could not take the deposit.
- **Compare.** The page takes `?wreck=plain`, `hit` or `rubble`.
