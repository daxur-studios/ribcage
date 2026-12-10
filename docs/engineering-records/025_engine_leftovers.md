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
- **[decision]** Bruno's go-ahead on 2026-12-10 ("proceed", with the default offered): the one-damaged-part row stays missed with its cause, and the redesign (linked pairs kept out of the grid, the rest table judged from its own entries) goes to later work. 25.1 is left as judged; work moves to 25.2.

## 2026-12-10 — 25.2 drawn error

- **[change]** `RENDER_ORIGIN_SNAP` halves from 1,024 m to 512 m (`src/render-origin.ts`): the origin is zero while the camera target is within 512 m of the world origin on every axis, else the target rounded to a multiple of 512 m. Still a power of two, so origins and shifts stay exact; the core, its state and every hash never see it. Plan 015's ER named this cure (15.6): the effect and skin kernels do several 32-bit operations relative to the origin and land near twice the cast's half-step, 1.1e-4 m at 1 km with the origin still zero.
- **[verify]** New test in `test/render-origin.test.ts`: debris, dust and skin drawn near the camera target, at the rule's worst spots (just inside and outside the zero zone, half a snap from a rounded origin) and at 1, 10, 100 and 1,000 km. Worst: debris 5.5e-5, dust 5.5e-5, skin 7.5e-5 m, all under 0.1 mm. With the old 1,024 m snap put back the same test fails (debris 1.07e-4 m). The file passes 6 of 6; `pnpm typecheck` clean. Only this file and `scripts/far-runs.mjs` read the snap; no page test pins an origin value.
- **[limit]** Effects and skin drawn well away from the camera (over about 1 km from the render origin) can still read just over 0.1 mm; they stay inside K5's 1 mm wide line. The by-eye look on the craft page's Far group is left to 25.6's video.

## 2026-12-10 — 25.2 rest-overlap margin and wrong-side guard (phase done)

- **[verify]** `scripts/run-25-2-checks.sh` through the queue (parallel), logs in `artifacts/25-2/`: render origin 6 of 6; seam L4 and L5 4 of 4 (L4 0.000% more with self-collision forced on; L5 stops at 0.0100, 0.0100 and 0.0267 m excess at 2, 5 and 20 times weight, within m0 plus 2 cm); L3 1 of 1, every catalogue craft on rock 10 s; guard 6 of 6 (L1 0.0100 to 0.0126 m against 0.025; L2 0.0629 and 0.0604 m at 60 Hz against 0.065, 0.0771 and 0.0673 m at the stand-in against 0.0845; fold sweep 0 crossings to 40x).
- **[decision]** Plan 016's 16.2 is ticked: its observable (L3 with every part forced active, L4, L5) holds on today's tree. The L3 plane misses that kept it open were the nose-down pose Plan 017's 17.0 fixed, not the margin.
- **[decision]** Plan 016's 16.4 is ticked as re-stated. The core steps at one fixed 60 Hz (4 to 32 substeps), so no host runs it at 30 Hz; the doubled-speed stand-in measures a crash with four times the energy, and L2 there stays bounded at 0.65 of a radius, as decided in ER 016. A scene cannot show the guard: each substep pushes along the pair's direction at its start, which undoes a crossing inside the substep, and guard on and off end on one hash in every scene up to 40x. So the guard is proven where a crossing is given: `solver::tests::wrong_side_guard_pushes_back_to_the_recorded_side` puts a sphere 2 cm past a capsule's centre line with the recorded side above; the guard pushes it back to 0.1 m above, without it the push sends it 0.1 m below, and a pair on its own side is pushed bit for bit the same either way (`cargo test --release --lib wrong_side_guard`, 1 of 1). The roadmap check's wording carries the re-statement; it stays unticked until 25.6 shows it on the page with the video.
