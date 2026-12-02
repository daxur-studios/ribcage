---
type: EngineeringRecord
title: Scale, far scenes and teleport
description: Evidence for Plan 015 (milestone 12) - scaling curves and budgets with custom parts, floating point from 1 km to 10,000 km and the floating-origin decision, and a deterministic recorded whole-vessel teleport.
timestamp: 2026-12-01T12:00:00.000Z
plans: [/docs/plans/015_scale_far_scenes_and_teleport.md]
tags: [milestone-12, performance, benchmark, scaling, floating-point, floating-origin, teleport, determinism]
---

# ER 015: Scale, far scenes and teleport

Append-only. Newest section last.

## 2026-12-01 (planning)

- **[action]** Plan 015 written as roadmap milestone 12 (weight 8): measure scaling (15.0, 15.1), measure far from the origin (15.2), design teleport and its checker (15.3), decide (15.4), then change the core only where the numbers demand (15.5 far-scene fixes, 15.6 render origin, 15.7 teleport command, 15.8 teleport tests, 15.9 core origin shift if needed), then pages (15.10) and a narrated wrap (15.11). Phase weights total 100. No code changed.
- **[action]** Roadmap weights rebalanced so they still total 100 with milestone 12 at 8: the eleven earlier milestones scaled to 92 by largest remainder (0:2, 1:10, 2:7, 3:9, 4:10, 5:12, 6:8, 7:8, 8:8, 9:6, 10:3, 11:9). All earlier milestones stay at 100%, so overall progress reads **92%**, milestone 12 at 0%.
- **[finding]** `Real` is `f64` (`core/src/real.rs`); the render buffer `rc_write_render` writes `f32` positions relative to the world origin, and `core/src/ffi.rs` already marks this as an assumption that holds "until a scene is large enough to need" a floating origin. The host has further f32 copies: contact-pair drawing, skinned panels, effects and the water shader's copy.
- **[finding]** The core's own sine and cosine (`core/src/maths.rs`) return NaN for `|x| > 1e6`. The water phase uses the absolute position (`k (d · x) − ψ` in `core/src/water.rs`), so a 50 m wave fails past about 8,000 km and a 10 m wave past about 1,600 km; shorter waves earlier. The time part of the phase is already exact (step modulo the period).
- **[finding]** Contact search cell keys clamp at `±(2^20 − 1)` cells (`core/src/collide.rs`, 1 m default cell): beyond about ±1,048 km features share edge cells. Results stay correct; the cost can grow toward all pairs. A cost cliff, not a wrong answer.
- **[finding]** Terrain is one grid of at most 257 points a side, flat (edge height) outside it; a scene tens of kilometres across needs a cell of 160 m or more. The deform grid moves only by whole cells (`CMD_MOVE_DEFORM_GRID`).
- **[finding]** No command moves a vessel. Commands are 16 bytes plus six `Real`s, kinds run to 45, `ABI_VERSION` is 30; the next free kinds are 46 and 47. Vessel ids exist only after the first vessel check and change with splits.
- **[finding]** Earlier plans deferred the floating origin on the grounds that scenes stay within a few hundred metres (Plans 003, 004, 005). The consuming game's KSP-like scale breaks that ground, so milestone 12 decides it with numbers.
- **[finding]** B3 sits on its line: 4.56 ms native and 5.6 to 5.8 ms in the browser only on a quiet machine through the test queue; 5.07 to 6.88 ms and 7.13 to 10.29 ms on a busy one (ER 008). Custom-part costs known from ER 014: plain rover 0.37 to 0.42 ms, wheel-unit rover 1.03 to 1.07 times it (one pass), stock catch tower with booster about 2.6 ms, full scale 3.7 to 4.1 ms, one thread.
- **[decision]** Budgets are judged by the **median of 5** through `daxur queue run`, with the fastest and the machine load reported beside it. B3 keeps 6.0 ms native and 8.3 ms browser and is not tightened; headroom work (serial share, colouring inside an island, sleeping in flight) goes to Later.
- **[assumption]** Extended budget, fixed or changed in 15.4: 32 craft within 16.6 ms (30 Hz); 16 wheel-unit rovers within 6.0 ms native and 8.3 ms browser; 64 sleeping legged hoppers within 1.0 ms native; 4 stock catch towers with boosters within 8.3 ms native; time per node, joint and wheel within 25% from the smallest to the largest point; contact search at most 25% of the step on a 400-piece pile. 64 craft and single islands above 5,000 nodes are stated, not promised.
- **[assumption]** Predicted spacing: f64 1.1e-13 m at 1 km to 1.9e-9 m at 10,000 km; f32 6.1e-5 m at 1 km, 9.8e-4 at 10 km, 7.8e-3 at 100 km, 6.3e-2 at 1,000 km. Prediction to test in 15.2: the f64 core holds every distance to 1,000 km, the f32 render path fails first, then the sine limit, then the key clamp.
- **[decision]** Far runs are compared to the origin run with the offset removed and judged against a control spread (eight one-ulp perturbations at the origin), because a far run cannot be bit-equal and chaotic scenes would blame distance for chaos. Each far scene must still have one hash across 1, 2 and 8 threads and WebAssembly at its distance.
- **[decision]** The floating origin is split into a render origin (host origin subtracted in f64 before the f32 cast; no core state change) and a core origin shift (moves the world; built only if 15.2 shows f64 itself fails within the needed range, and only after teleport, reusing its inventory).
- **[decision]** Teleport design, open to change in 15.3: `CMD_SET_MOVE` (46) stages translation and a rotation vector; `CMD_MOVE_VESSEL` (47) applies it to the vessel holding node `a` about a pivot, `b` choosing velocities rotated, zeroed or kept. A group moves together by several moves in one step. Pinned nodes and riding bodies move; part-relative state is unchanged; world-frame caches are moved or cleared; terrain, deform grid, water and other vessels stay. Refused with nothing changed if a live link crosses the moved set. An overlap at the destination is left to the 8.7 recovery, and tested. Internal energy (strain plus kinetic in the vessel frame) must not rise past a stated rounding bound; `m g Δy` is reported apart. Only worlds that send a move force the vessel check, so old recordings keep their hashes.
- **[decision]** Each core phase bumps `ABI_VERSION` by one in landing order, the decoder keeps every earlier ABI, and moved hashes are listed old to new with recordings re-recorded once.
- **[note]** Open for the owner, with defaults 15.4 uses if unanswered: the consuming game's largest scene (default 1,000 km from the origin, 50 km across) and whether the render origin is always on (default yes, moved in power-of-two steps).

## 2026-12-02 (15.0 scale scenes and runners, 15.1 sweep measured)

- **[action]** 15.0 built, no core change (ABI 30 unchanged): `src/scale-scenes.ts` and `src/scale-merge.ts` (S1 to S8 from existing craft and parts, merged with command indices renumbered), `scripts/scale-recordings.mjs` (54 points to `.rcrd`), `core/examples/m12_scale.rs` (native, `--threads --runs --from --collide`), `scripts/scale-wasm.mjs` (Node WebAssembly), `scripts/scale-browser.mjs` with `web/threads.ts` extended (simulation worker plus 4 pool workers, headless, one row posted per point), `scripts/scale-sweep.mjs` (resumable, one bounded command per slow run) and `scripts/scale-report.mjs`. Rows are JSON in local `artifacts/scale/`.
- **[verified]** All 54 points end on one hash on native 1, 2 and 8 threads and in WebAssembly, and every native 1, native 4, WebAssembly and browser row has `hash_equal` true. Every slow run went through `daxur queue run` (benchmarks exclusive, tests parallel).
- **[decision]** Scene deviations, stated: S2 beyond the B3 mix stands on flat rock, not the 32 m deform patch (the patch would make cost depend on terrain size); S8 is a chain of unit rovers joined by 6 stiff beams per neighbour pair, so it is one island by construction; S4 has three variants (awake and asleep on compact legs, and `asleep-std`, the same hoppers on standard legs).
- **[finding]** Hoppers on compact legs do not sleep: 3 of 18 segments asleep at the end of S4. So "S4 asleep" on compact legs costs about the same as awake (n4 78.0 against 81.4 ms at 64 craft). `asleep-std` is the honest sleeping row. Cause not chased (15.4).
- **[action]** Measurement rules: median and fastest of 5 per row; machine busy share (`cpu_busy_pct`) read for about 1 s before each point and kept in its row. Points measured above 40% load were run again at 4 to 15% and the newer row wins. The one exception is S4-32-awake on 4 threads, which stayed at 31 to 45% load but repeated at 41.66, 42.23 and 41.65 ms.
- **[finding]** Browser harness: the first pass never reported (30 min page timeout) because errors were not posted and the copy-share call needs a pool-0 client. Fixed (rows posted as they arrive, errors posted, copy share from its own pool-0 client). The 1,800 s page limit still cut one pass at 52 of 54; the last two points were run separately.
- **[finding]** Scaling, median ms per step (n1 native 1 thread, n4 native 4 threads, w WebAssembly 1 thread in Node, b browser; µs per node on 1 thread):

  | scene (axis) | smallest | largest | n1 | n4 | speed-up 1→4 | b | µs/node smallest → largest |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | S1 (craft, 360 → 23,040 nodes) | 1 | 64 | 4.56 → 254.4 | 3.52 → 87.5 | 1.3 → 2.9 | 4.13 → 82.1 | 12.7 → 11.0 |
  | S2 (craft, 287 → 8,928 nodes, 4 → 128 wheels) | 2 | 64 | 2.76 → 95.7 | 1.90 → 35.9 | 1.5 → 2.7 | 2.42 → 41.1 | 9.6 → 10.7 (13.1 at 32) |
  | S3 (unit rovers, 496 → 7,936 nodes, 16 → 256 wheels) | 4 | 64 | 1.62 → 29.5 | 0.47 → 9.96 | 3.5 → 3.0 | 0.97 → 11.3 | 3.3 → 3.7 |
  | S4 awake (compact hoppers, 604 → 9,664 nodes) | 4 | 64 | 17.6 → 319.4 | 4.20 → 81.4 | 4.2 → 3.9 | 5.65 → 74.5 | 29.2 → 33.1 |
  | S4 asleep-std (492 → 7,872 nodes) | 4 | 64 | 0.30 → 4.71 | 0.19 → 3.55 | 1.5 → 1.3 | 0.55 → 6.97 | 0.60 → 0.60 |
  | S5 stock towers (2 → 16 craft) | 1 | 8 | 1.59 → 13.65 | 1.54 → 6.03 | 1.0 → 2.3 | 2.11 → 7.11 | 11.9 → 12.7 |
  | S6 (136 → 2,176 nodes, 16 → 256 joints) | 4 | 64 | 0.45 → 7.34 | 0.14 → 2.08 | 3.1 → 3.5 | 0.37 → 3.64 | 3.3 → 3.4 |
  | S7 pile (25 → 400 pieces, 106 → 3,005 pairs) | 25 | 400 | 3.41 → 99.5 | 1.37 → 87.1 | 2.5 → 1.1 | 2.67 → 106.7 | 11.2 → 20.7 |
  | S8 one island (992 → 19,840 nodes) | 8 | 160 | 4.97 → 106.7 | 6.11 → 105.9 | 0.8 → 1.0 | 6.10 → 122.0 | 5.0 → 5.4 |

  Time is linear in nodes on one thread for S1, S3, S4, S6, S8 (spread at most 14%). Worse than linear: S7, from 11 to 21 µs per node as pairs grow 28 times for 16 times the pieces (pile contact work, not the search, see K2). S2-32 sits 22% above its neighbours on 1 thread (58.4 ms; its WebAssembly row is 48.7) at 16% load; one outlier, not repeated. S4 awake: 4 threads give 3.9 to 4.2 times, the best speed-up of the sweep. Speed-up of S1, S2, S3, S6 settles at 2.7 to 3.5; S5 and S7 are limited by their joined islands; S8 gets none (one island, as stated in the plan).
- **[finding]** Where the time goes at the largest point, ms per step (forces / search / touch / build / tasks / task_sum / task_max / merge / after; WebAssembly has no profile):
  - S2-64, 1 thread: 0.55 / 2.75 / 0.00 / 2.91 / 84.18 / 84.16 / 2.17 / 0.32 / 1.91 (median 95.7). 4 threads: 0.56 / 2.04 / 0.00 / 1.67 / 26.02 / 103.87 / 2.63 / 0.24 / 1.92 (median 35.9). The tasks are 88% of one thread; the serial rest (search, build, after) is about 5.6 ms, the floor under 4 threads.
  - S3-64, 1 thread: 0.00 / 0.56 / 0.00 / 1.23 / 25.85 / 25.84 / 0.51 / 0.09 / 0.02 (median 29.5). 4 threads: 0.00 / 0.19 / 0.00 / 0.60 / 6.33 / 24.89 / 0.46 / 0.04 / 0.01 (median 9.96).
  - S8-160, 1 thread: 0.00 / 1.27 / 0.00 / 2.21 / 98.53 / 98.53 / 98.53 / 0.10 / 0.05 (median 106.7). 4 threads: 98.65 in tasks of which task_max is 98.65: one island, one task, so extra threads do nothing.
- **[finding]** Browser copy share (simulation worker alone, pool 0): S3-4 9.5% of a step, S2-64 7.3%. The browser against native 4 threads: 0.9 to 1.5 times at 8 or more craft on S1, S2, S4 and S8; up to 2.1 times on small and cheap scenes (S3 below 32 craft, S6) where the fixed copy and message cost shows.
- **[finding]** B1 to B5 re-measured by the median (native, queue exclusive, hashes equal where a recording applies):
  - B1 (collision on against off, same craft): climb 1.212 against 1.281 ms, hopper on rock 1.176 against 1.442, hopper on sand 1.052 against 1.308, rover on mud 0.417 against 0.414 (+0.7%), rover on rock 0.384 against 0.375 (+2.4%). All within 10%. The hopper rows are faster with collision on because the trajectory differs (`--collide` is a different run, so its hash does not apply); not chased.
  - B2 (collide-hopper, 1 thread): median 2.72 ms against at most 3.0. Met.
  - B3 (8 hoppers, 8 rovers, 40 pieces), native 4 threads: median 8.90 ms (fastest 6.39) against at most 6.0. **Missed by the median.** 1 thread median 22.0 (fastest 21.4); 2 threads 17.0. Speed-up by the median 22.0 / 8.90 = 2.47 against at least 2.5, **missed by 1%**; by the fastest 3.35. The 4-thread median is above ER 008's rounds (5.07 to 6.88); the 1-thread value 22.0 is above its 17.4. Why they differ from ER 008 is not established here (load was not recorded for the B rows). The 1-thread fallback (B3 on 1 thread, stated): 22.0 ms. Browser B3 was **not re-measured** (the browser pass covered the S scenes only).
  - B4 (16-craft chain, one island): 4 threads 21.27 ms against at most the 1-thread B3 time plus 15% (25.3). Met; its 1-thread time 22.08.
  - B5 (craft contact search against the B3 step): 0.298 of 8.90 ms is 3.3%, 0.478 of 22.0 on 1 thread is 2.2%, at most 10%. Met.
- **[finding]** Extended budget, judged by the median (K2):

  | row | measured | budget | verdict |
  | --- | --- | --- | --- |
  | S2 at 16, native 4 threads | 9.42 ms | 6.0 | missed: 24.3 ms on 1 thread (10.9 µs per node) divided by a speed-up of 2.6; the same cost and the same serial floor as the B3 miss |
  | S2 at 16, browser | 10.58 ms | 8.3 | missed, same cause |
  | S2 at 32, native 4 threads | 18.78 ms | 16.6 | missed by 13%; one-thread row is the S2-32 outlier above, so the miss may shrink on a repeat |
  | S3 at 16 unit rovers, native 4 threads | 1.80 ms | 6.0 | met |
  | S3 at 16, browser | 3.54 ms | 8.3 | met |
  | S4 at 64 asleep, compact legs, native 4 threads | 78.0 ms | 1.0 | missed: the compact-leg hoppers do not sleep (finding above) |
  | S4 at 64 asleep, standard legs, native 4 threads | 3.55 ms | 1.0 | **missed even where everything sleeps**: 74 µs per craft on 1 thread (4.71 ms); 4 threads are slower per craft than 1 (speed-up 1.3). Not broken down yet; the fixed per-craft work (search, estimate, step overhead) is the suspect |
  | S4 at 64 asleep, standard legs, browser | 6.97 ms | 2.0 | missed, same cause |
  | S5 at 4 stock towers, native 4 threads | 2.83 ms | 8.3 | met |
  | S1 time per node, smallest to largest, 1 thread | 12.68 → 11.04 µs | within 25% | met (-13%) |
  | S3 time per joint and wheel, 1 thread | 3.26 → 3.72 µs per node (+14%) | within 25% | met (peak +18% at 32) |
  | S6 time per node, 1 thread | 3.28 → 3.37 µs (+3%) | within 25% | met |
  | S7 contact search at 400 pieces | 11.4 of 99.5 ms on 1 thread (11.5%), 8.6 of 87.1 on 4 (9.9%) | at most 25% of the step | met |
  | S2 at 64 | 35.9 ms native 4 threads, 41.1 browser | stated | stated |
  | S8 above 5,000 nodes | 41.8 ms at 7,936 nodes, 105.9 at 19,840 (5.4 µs per node, no speed-up) | stated | stated |

- **[decision]** K1 is met on its measurements: S1 to S8 at every point on all four targets, hashes equal. Its "plotted on a local page" part is not made: the curves are the tables above plus `scripts/scale-report.mjs` (local markdown); a page belongs to 15.10. **K2 is not met**: four promised rows are missed (S2 at 16 on both targets, S2 at 32, S4 at 64 asleep on both targets) and B3 stays missed by the median. The roadmap check stays open. Nothing was tuned here; 15.4 decides what to fix, state or move.
- **[finding]** Causes worth 15.4's attention, in order of cost: (1) the serial share under 4 threads (about 5.6 ms at S2-64; not broken down at S2-16) caps speed-up near 2.6 to 3; (2) fixed per-craft cost in sleeping scenes (74 µs per craft) is 4 to 6 times the budget; (3) compact legs not sleeping; (4) S7's per-node cost doubling with pairs; (5) S8's single island, already stated as not promised.
- **[verified]** `cargo test --release`, `pnpm test` and `pnpm typecheck` after these changes: see the last line of this section.
- **[verified]** `cargo test --release` all ok; `pnpm typecheck` clean; `pnpm test` 657 of 662 passed, 4 skipped, 1 failed (`test/effects-all.test.ts`, a core-step-time ratio test, failed while run in parallel with other jobs) and passed alone through the queue (exclusive).
