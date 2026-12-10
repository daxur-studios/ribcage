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

## 2026-12-10 — 25.1 follow-up: self-collision cost cut (exact; intact row at B3's own cost)

- **[finding]** Where the self stage spends its time, from counts and timings per search stage (B3 one active part per craft, 1 thread): every vessel has an active part, so all 9,416 tagged features went to the self grid, 59,000 cell keys, 1.9 million box tries, 25,000 candidates and no pair. The grid took 12.5 ms, filter 1 5.4 ms (most of it building and sorting the live-link list) and the rest-overlap update 2.6 ms. On B3 with self-collision on and nothing active, the self grid was empty in 299 of 300 searches, but the live-link list was still built every search (about 1.7 ms at 4 threads): that was the whole "intact" overhead.
- **[fix]** Three changes in `core/src/collide.rs`, none of which changes the candidate list (every core test that reads the search passes, and every B3 replay ends on its recorded hash): (1) the live-link list is built only when a candidate is of one vessel; (2) filter 1 runs on the step's pool; (3) a coarse per-part level: per vessel and part, the box of its tagged features and of its active or new ones, and a feature goes to the self grid only if it can meet an active or new feature of another part. Tried and dropped: grouping a cell's features by part so one part's pairs are not tried (no gain; those tries were not the cost).
- **[measure]** New against old, alternating, 4 threads, 3 rounds of 5 runs, machine 37 to 41% busy (above Plan 015's 15%, so the ratios count, not the milliseconds): B3 with self-collision on, search 0.59 ms against plain B3's 0.54 to 0.62 (old 2.15 to 2.17); median 10.3 to 10.7 ms against plain 10.7 to 11.4. **The intact row is now B3's own cost (within the noise, under 1% by the search time).** One active part: search 11.7 to 13.1 ms against 13.9 to 15.6 (about 15% less); still about +110% here, **missed**.
- **[finding]** Why one active part stays costly: the broken beam's part lies in the middle of each craft, so its reach takes in most of the craft (the per-part level keeps 6,900 of 9,400 features), and the 25,000 candidates it makes are neighbours joined by a beam. Filter 1 drops them, but the rest-overlap table must see each one (16.2), so they are still found every search. Bringing this under 10% needs a design change, for example keeping linked pairs out of the grid and judging the rest table from its own entries; it moves no line by itself and is not done here.
- **[next]** Re-measure the intact row on a quiet machine for the record (`scripts/run-25-1-cost.sh`); the one-active-part row needs the design above or a re-stated line.

## 2026-12-10 — 25.1 re-measure after the self-collision cut

- **[measure]** `scripts/run-25-1-cost.sh` through the queue, exclusive; median of 5 from step 70, every replay ends on its recorded hash. 4 threads (11% busy at start, 42% at end): B3 9.59 ms, B3 with self-collision on 9.53 ms (search 0.53 against 0.55), one damaged part per craft 21.49 ms (search 12.25), the 16-craft self-collision scene 9.67 ms. 1 thread (busier, 70% at start): 33.8, 33.0, 50.7 and 33.1 ms. Browser, 4 pool workers (23% busy): 10.14 ms.
- **[decision]** The intact self-collision row (under 1%) is **met**: on, it costs what off costs. The one-damaged-part row (under 10%) stays **missed** at +124%, for the cause in the entry above; the roadmap check stays open on that row and on B3's own line.
- **[fix]** The C4 guard in `test/site.test.ts` failed because 5066dee edited `test/threads-browser.test.ts` (the browser's clean exit code 0 is no longer read as a death; no hash or check changed). Its baseline moves to 5066dee; the guard passes 13 of 13.
