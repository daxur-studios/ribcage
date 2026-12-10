---
type: EngineeringRecord
title: Engine leftovers
description: Evidence and decisions for Plan 025 - open phases of earlier plans, rails and time warp, world save.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/025_engine_leftovers.md]
tags: [milestone-19, cleanup, time-warp, rails, save]
---

# ER 025: Engine leftovers

Append-only. Newest section last.

## 2026-12-05

- **[finding]** Open phases elsewhere:
  - Plan 013: 13.7 (cost, guards and the demo).
  - Plan 015: the drawn error, and B3.
  - Plan 016: 16.2 (rest-overlap margin) and 16.4 (wrong-side guard).
- **[decision]** Plan 025 drafted ahead of the milestone:
  - Part A collects those phases.
  - Part B, rails with time warp and the world save, is a pre-plan: a design brief comes first, then the build phases are written. Following the roadmap's Later list, the orbit path stays in the host; the core packs, carries and unpacks.
- **[decision]** External review taken, reversing the earlier host-path choice: Kepler propagation moves into the core (universal variable, periapsis check, `CMD_STEP_WARP`); physics warp is several 1/60 s steps; the save covers every persistent field, checked by a field-list test. Roadmap Later line updated.

## 2026-12-10 — 25.1 B3 and self-collision cost (measured; the roadmap check stays open)

- **[action]** `scripts/run-25-1-cost.sh` through the queue (`--exclusive`): web build, the C4 guard, the m8 recordings (`b3`, `b3-self-on`, `b3-self-one`, `b16-self-on`), `m8_bench` from step 70, 5 runs, on 4 and 1 threads, then the threads page in the browser. `m8_bench` now prints the median of its runs beside the fastest, since budgets are judged on the median (Plan 015). Every replay ends on its recording's hash. Logs in `artifacts/25-1/` (local).
- **[measure] B3, native, 4 threads: median 9.84 ms at 9.4% busy (9.18 to 9.33 in three later rounds), against the 6.0 line: missed.** 1 thread: median 22.45 ms (4.4% busy). Profile on 4 threads: serial share about 1.5 ms (search 0.46, build 0.42, after 0.36, forces 0.14, merge 0.07), the same as 15.12; tasks 7.63 ms with a task sum of 30.4 ms against 20.1 ms on one thread, so each thread's work grows 1.5 times when four run together (15.12 saw no growth).
- **[finding] Not a code regression.** Phase 15.12's commit (e7a2500), built in a separate worktree and replayed alternating with today's code on its own B3 recording (same final hash, 1b84df63ee383a2c), read 8.95 to 8.99 ms fastest against today's 9.03 to 9.16: within 2%. The 6.3 to 6.6 ms of 15.12 was the machine on that day. The native number follows this laptop's 4-thread scaling, which moves between days; the code's own causes stand (Plan 013's two-pass sweep, ER 015).
- **[measure] B3 in the browser, 4 pool workers: 8.93 ms against 8.3, missed** (0 pool 21.9, 1 pool 18.5, 2 pool 12.7; copy share 5.7%). Better than the stated 10.6 ms.
- **[decision] B3 re-stated: the consuming game is told 9.2 ms native and 8.9 ms browser** (`consumer-api.md`), with the note that the native number varies with the machine. The 6.0 / 8.3 lines stay as targets; headroom (solving inside one island in parallel, sleeping in flight) stays under Plan 015's Later.
- **[measure] Self-collision, 4 threads (medians, quiet):** on with no part forced, 11.0 ms against B3's 9.84 (**+12%, line under 1%: missed**), the search 1.68 ms against 0.51; one damaged part per craft 16.9 ms (**+72%, line under 10%: missed**), the search 9.5 ms of it. 1 thread: +22% and +77%. The 16-hopper break-up: 9.67 ms (no contact work). Cause of the first: B3's hoppers break on landing and activate their parts (ER 016), so this row is not an intact craft; a scene with no breakage is needed to judge "intact". Cause of the second: the self stage has no coarse per-part level, so one slow, dense active part tests its features against each other (ER 016).
- **[fix]** The C4 guard (`test/site.test.ts`) failed since 45a5f5d, which split `collision-browser.test.ts` over three files with its checks unchanged (diffed). The guard now watches `collision-browser-2.test.ts` and `collision-browser-lib.ts` too, from baseline 45a5f5d. C4 passes (13 of 13).
- **[fix]** `test/threads-browser.test.ts` failed with "the browser exited (0) before the page reported": Edge 158's launcher now hands off to a child and exits 0. The test now fails only on a non-zero exit; the page still has its 540 s limit, and it closes over DevTools as before. It passes, with no headless Edge left behind. Three leftover headless trees from the failed runs were stopped.
- **[next]** 25.1's numbers leave the roadmap check open on the self-collision rows. To meet them: a no-breakage B3 variant for the intact row, and the coarse per-part level for the one-active-part row, kept exact so no hash moves.
