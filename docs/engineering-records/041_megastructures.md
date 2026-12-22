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
