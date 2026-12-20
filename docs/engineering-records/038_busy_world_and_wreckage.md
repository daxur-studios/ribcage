---
type: EngineeringRecord
title: Busy world and wreckage
description: Measurements and decisions for the shared busy scene, resting pieces that park, and the wreckage policies a game chooses.
timestamp: 2026-12-20T00:00:00.000Z
plans: [/docs/plans/038_busy_world_and_wreckage.md]
tags: [performance, sleep, parking, wreckage, debris, budget]
---

# ER 038 — Busy world and wreckage

**TL;DR.** Started 2026-12-20 from a review of shortcomings. Parking already freezes resting pieces whole; the open question is how it holds with hundreds of pieces and what happens after they are disturbed.

## 2026-12-20

- **[decision]** The owner asked to tackle the busy-scene budget and wreckage together. Wreckage handling is the game's choice (keep and save forever, fade over time, trim when busy), so the engine supplies one retire command and the host supplies policies. Numbered 038 because 037 is taken on two other branches.
- **[finding]** The 15.12 figure (64 sleeping hoppers 3.2 ms native, 7 ms browser) was measured with plain sleep, before parking (ABI 37) existed. It is not the cost of a parked field.
- **[finding]** No command removes a whole vessel; only single nodes and beams can be deleted.
- **[finding]** Smoke run of `scripts/busy-field-cost.mjs` at 25 blocks (WebAssembly, one thread, not queued, not a budget figure): parked, 25 blocks and the rover cost 0.43 ms a step in total; plain sleep 1.44 ms. The rover launched at 8 m/s into the field stopped after about 6 m; while it ploughed, 7.3 ms a step; braked and resettled, 5.8 ms with only 20 of 26 islands parked again. Disturbed pieces are the cost, not resting ones.
- **[verification]** 38.0 sweep, `scripts/busy-field-cost.mjs`, queued exclusive, WebAssembly on one thread, park mode. Everything at rest, cost a step: 100 blocks 1.45 ms, 400 blocks 5.28 ms, 900 blocks 12.18 ms (mean; worst 15.35). That is about 13.5 µs per parked piece, linear in the count: **parked pieces are cheap but not free**, and 900 of them use a whole 60 Hz frame. Plain sleep (`true`) at 400 blocks costs 10.77 ms, twice parking.
- **[finding]** Re-parking works: after a rover is launched through the field and braked, 95 of 101, 396 of 401 and 899 of 901 islands are parked again within 6 s. Ploughing costs 4.0, 9.0 and 16.9 ms (worst 29.9 at 900). The rover stops within 2 to 5 m, so a launch disturbs only a few pieces; most of the extra cost while ploughing is the rover's contact with its neighbours.
- **[decision]** 38.2's first target is the per-parked-piece cost: the passes that still visit a parked island each step (contact search over vessel boxes, the stress estimate, island build and task set-up). The goal is a 900-piece resting field under 2 ms a step in WebAssembly. The probe's `awake` column reads the sleep view and means nothing in park mode; 38.1 should replace it with an awake-island count.
