---
type: EngineeringRecord
title: Fast tests
description: Evidence and decisions for Plan 027 - the 2026-12-06 audit of Rust and TypeScript test times, why each slow test is slow, and what each phase changes.
timestamp: 2026-12-06T22:30:00.000Z
plans: [/docs/plans/027_fast_tests.md]
tags: [milestone-23, tests, performance, tooling]
---

# ER 027: Fast tests

Append-only. Newest section last.

## 2026-12-06 (audit)

How it was measured: one exclusive queued run, `cargo test --release --no-fail-fast` in `core`, then `pnpm test`, one after the other. The planned `pnpm test:times` was not used: it runs the debug build, which another session had already seen pass 55 minutes. The Rust ran while the Plan 020 files were still uncommitted, so the planet binaries are as of that moment. Full logs stay local in `artifacts/test-times-audit/`.

- **[measurement]** Rust, release: **774 s** in all. TypeScript: **854 s** wall, 813 tests, 787 passed, 3 failed. The per-file times below add up to more than the wall time because files run side by side.
- **[measurement]** Rust, debug, from the 20.7 run: stopped after 55 minutes; `self_l6` 324 s, `structural_damping` 136 s, `teleport` 71 s, still on `teleport_matrix`.

### Rust binaries, release, slowest first

"Why" is read from the source and is a reading, not a profile; each phase re-measures before changing a file.

| s | binary | why it is slow | idea | phase |
|---:|---|---|---|---|
| 216.2 | `teleport_matrix` | replays every part type's teleport recording and the K8 catch recordings step for step, with checkpoints | the same recordings are replayed by `threads.rs` and four TS files | 23.4 |
| 93.8 | `threads` | every golden recording on 5 thread/order configs, plus 16 hoppers for 600 steps on each | the configs are the point; share decode and the hopper run | 23.2, 23.4 |
| 67.4 | `mech_scenes` | replays the mechanism recordings, then records again to compare bytes | reuse the replay world | 23.4 |
| 57.8 | `planet_drive` | rover lap and far-side hop (Plan 020, uncommitted) | leave to Plan 020 | none |
| 56.0 | `self_l6` | self-collision level 6, long fixed runs (debug 324 s) | stop when settled where the assertion is a rest state | 23.3 |
| 54.9 | `structural_damping` | long ring-down runs (debug 136 s) | the ring-down length is measured; check the window | 23.3 |
| 38.6 | `afloat` | rafts to sleep, one run of 3,600 steps | stop once asleep plus the checked window | 23.3 |
| 24.6 | `flood` | a hull flooding for 60 s and more | stop once flooded and the heel window is read | 23.3 |
| 18.7 | `ground_shift` | 600 + 300 step landings | not read | 23.3 |
| 18.7 | `parked` | parked-craft sleep runs (Plan 020, uncommitted) | leave to Plan 020 | none |
| 16.4 | `flutter` | 10 s runs of several wings | not read | 23.3 |
| 14.8 | `seam_dump` | planet seam dump | not read | 23.4 |
| 14.0 | `teleport` | teleport scenes | not read | 23.4 |
| 13.6 | `plane_flight` | the scripted circuit, compared to a recorded hash | cannot stop early | none |
| 13.5 | `stability_guard` | not read | | 23.3 |

Every other binary is under 10 s. Ignored tests (`cantilever`, `energy`, the `flutter` reports) are not in the default run.

### TypeScript test files, per-file seconds, slowest first

| s | file | why it is slow | idea | phase |
|---:|---|---|---|---|
| 753 | `landing` | 1,200 steps per drop: 30 + 30 scatter drops, 6 rough, 6 air-off/on pairs, pad cases, and the hop recorded four times | stop at rest plus the 2 s window; hop tests keep their length | 23.3, 23.4 |
| 603 | `effects-wall` | every committed recording replayed three times: layer off, layer on, layer on again | decode once; second layer-on pass on a few recordings | 23.4 |
| 572 | `pages-scale-browser` | one headless browser launch per scene on software rendering, plus a Node twin | one launch, several scenes | 23.5 |
| 493 | `strands` | measurement only, nothing asserted beyond finishing: 35 hopper drops at two rates | fewer spots by default, all 35 behind a flag | 23.3 |
| 369 | `sim-host` | 16 hoppers for 600 steps on 0, 1, 2 and 4 pool lanes in one test (205 s) | one test per lane count, run side by side | 23.2 |
| 317 | `threads-browser` | worker threads in a browser, fallback, loud failure | see 23.5 | 23.5 |
| 306 | `planet-r9` | Plan 020, uncommitted, failing | leave to Plan 020 | none |
| 266 | `equivalence` | each scene run twice (sleeping on and off) to full length | check scene lengths | 23.3 |
| 249 | `separation-controls` | 120-step scenarios, then checks at several checkpoints | not read | 23.3 |
| 245, 244, 233, 223 | `teleport-k7-near`, `teleport-k7-far`, `teleport-check`, `teleport-k8` | the same part set replayed in four files | share the replays | 23.4 |
| 209 | `legs` | many 3 m/s landings of the leg hopper | stop at rest | 23.3 |
| 202 | `catch-tower` | 900-step scenes and ram scenes | not read | 23.3 |
| 181 | `assembly-panel` | not read | not read | audit open |
| 174 | `self-collision-repro` | hard landings at two to four speeds | stop at rest | 23.3 |
| 133, 132, 131, 130 | `teleport`, `ground-scenes`, `self-collision-l3`, `self-scenes-browser` | not read except l3 (10 s per craft) | | 23.3 to 23.5 |

### Answers to the audit questions

- **Fixed step counts that could stop early:** `landing` (`STEPS = 1200` per drop, touchdown inside the first second, only the last 2 s asserted), `strands` (no assertion), `afloat`, `flood`, `self-collision-l3`. Not stoppable: anything compared to a recorded hash.
- **Sim time longer than the assertion needs:** the 30-spot scatter claims read a count at 20 s; a run at rest sooner can end sooner. The "creep" test deliberately reads a long window and keeps it.
- **Debug where release would do:** the whole Rust suite. Debug did not finish in 55 minutes; release took 13.
- **Scenes replayed more often than needed:** `effects-wall` (three replays per recording); teleport and mechanism recordings (native in `teleport_matrix`, `threads`, `mech_scenes`; WebAssembly in four teleport files and others).
- **Duplicated work:** `landing` records the hop four times; each browser test builds a Node twin of the page scene.

### Other findings

- **[finding]** `pnpm test` failed 3 tests in this run, none obviously from speed, none touched here: `effects-all` (a "mean cost under 2 ms" timing assertion, run beside other files), `planet-r9` (uncommitted, in progress) and `self-collision-l3` ("every catalogue craft stands 10 s on rock with self-collision on"). Four K7-far "within ten times" tests are marked `todo` and print as failing by design.
- **[finding]** The queue injects its own `node --test` reporter, so an extra `--test-reporter=tap` makes `node --test` refuse to start (found by the implementation session). Phase 23.2 takes the reporters from one place.
- **[finding]** `scripts/test-times.mjs` runs the debug `cargo test`; phase 23.1 changes it to `--release` with progress lines.
- **[decision]** Weights and phase order are a first guess. Milestone 23, weight 2, can run beside milestone 20; 23.4 waits for 20.7 and 20.8.

## 2026-12-06 (phase 23.1, first half)

- **[decision]** Release is the rule, not a `[profile.test]` change: `AGENTS.md` now names `cargo test --release`, and `scripts/test-times.mjs` runs `--release` and prints a progress line as each step starts. A profile edit would rebuild every test binary under the Plan 020 work in progress, for no gain over the rule.
- **[open]** The debug against release pass-list comparison is not done; a full debug run is over an hour. 23.1 stays unticked until it is, using the 20.7 run's debug per-binary results where they exist.

## 2026-12-07 (phases 23.2 and 23.3, first cuts)

- **[decision]** `pnpm test` now runs `scripts/run-ts-tests.mjs`: reporters and `--test-concurrency` live in that one file (default three quarters of the cores, 12 here; `RIBCAGE_TEST_CONCURRENCY` overrides). Pass 1 runs every file side by side except four timing files (`debris`, `dust`, `effects-all`, `wheel-units`, the ones that assert a measured cost); pass 2 runs those alone. The old glob `test/**/*.test.ts` matched 122 files; the script finds the same set. The script prints one progress line per pass.
- **[decision]** `strands.test.ts` (measurement only) runs the five rough spots and the first 6 of the 30 scatter spots by default; `RIBCAGE_STRANDS_ALL=1` runs all 30 (`scatterSpots(6)` is a prefix of `scatterSpots(30)`). No assertion changes.
- **[open]** No new totals yet: the queued `pnpm test` run that measures 23.2 and the strands cut has not been done, so neither phase is ticked. Next: 23.3 on `landing`, `sim-host` split per lane count, then 23.4 and 23.5.

## 2026-12-07 (phase 23.2 measured)

- **[measurement]** Queued exclusive `pnpm test`, builds not counted: pass 1 (side by side, 12 files at once) 518 s, 829 tests, 769 pass, 0 fail; pass 2 (four timing files alone) 49 s, 23 of 23 pass. Total about 567 s against 854 s before, under the 600 s target. The only ✖ lines are the four K7-far `todo` tests, as before. `effects-all` now passes (it failed beside other files before), and `planet-r9` and `self-collision-l3` passed in this run. This includes the strands cut, so the two are not separated. One run, not a median of 3. Log local in `artifacts/test-times-23/`.

## 2026-12-07 (23.3, Rust per-recording split)

- **[decision]** `self_l6`, `teleport_matrix` and `mech_scenes` now have one `#[test]` per recording (macro-generated), so libtest runs them side by side. Each recording still runs on all six thread/order configs and asserts the same checkpoints and final hash; the catch test became three tests with the same asserts. No hash, fixture or threshold changed.
- **[measurement]** Queued exclusive `cargo test --release --no-fail-fast`: every binary ok, none failed; test time summed over binaries **380 s** (was 774 s; the 774 s may have included contention from uncommitted Plan 020 work, so the gain is not all from the split). Per binary: `self_l6` 56 to 13 s, `mech_scenes` 67 to 15 s, `teleport_matrix` 216 to 61 s. Slowest now: `threads` 62, `teleport_matrix` 61, `planet_drive` 41, `structural_damping` 32, `afloat` 24. Log local in `artifacts/test-times-23/`.
- **[open]** 23.3 stays unticked: `landing` and `sim-host` (TypeScript) and the stop-at-rest cuts are not done. Rust target of 300 s is within reach by splitting `threads` and `teleport_matrix`'s catch recordings.

## 2026-12-07 (23.3, configs side by side)

- **[decision]** `threads.rs` (`replay_on`) and `teleport_matrix.rs` (`replay`) now run their six configurations as scoped threads (the first still feeds the probe in `teleport_matrix`). Same worlds, same asserts. Alone, `threads` went 62 to 35 s and `teleport_matrix` 61 to 45 s.
- **[measurement]** Second queued `cargo test --release --no-fail-fast`: all binaries ok, sum of test times **381 s**, no better than the first (380 s). Per binary: `planet_drive` 51, `teleport_matrix` 44, `structural_damping` 43, `threads` 41, `afloat` 26, `flood` 20. Binaries read slower than in the first run (`structural_damping` 32 to 43, `planet_drive` 41 to 51) while the other session was working in the tree, so these numbers are noisy and the 300 s target is not met. Splitting a test into side-by-side parts stops helping once the cores are busy; the remaining cost is real sim work.
- **[finding]** `afloat` and `flood` compare logs over the full run length (live against sleeping, max readings), so an early stop would change asserted numbers; left as they are.
- **[open]** To reach 300 s: `structural_damping` ring-down lengths (checked window not yet read), `planet_drive` (Plan 020's), and fewer thread configs repeated across `threads`, `teleport_matrix` and `mech_scenes` (23.4, which waits for 20.7 and 20.8).

## 2026-12-07 (23.3, landing stops when asleep)

- **[decision]** `landing.test.ts` `watch` gets `untilAsleep`: the run ends once every segment is asleep (after step 20). A sleeping craft cannot move, break, yield or freeze until woken and nothing wakes it in a drop, so the skipped steps hold no information; `steps` stays nominal so the rest-window checks read as before. Used by the pad 0 and 2 m/s, 3 m/s rough, 7 m/s rough and both 30-spot scatter families; the air on/off creep test, the pad 7 m/s case and the hop recordings keep their full length. `LANDING_FULL=1` runs every step.
- **[measurement]** Same file run both ways: all 18 tests pass in both and the test output (every diagnostic line, ignoring heartbeats and times) is identical. Wall time 383 s early against 500 s full (file alone). Less than hoped: many drops do not sleep inside 20 s.

## 2026-12-07 phase 23.4, first cut: effects-wall in four files

- **[verified]** `test/effects-wall.test.ts` was one test of 417 s (48 recordings, three replays each). Node runs tests inside one file one after another, so the recordings are now dealt over four files (`effects-wall.test.ts`, `-2`, `-3`, `-4`) from `test/effects-wall-lib.ts`, longest in steps first to the lightest shard. A guard test checks the shards cover every recording exactly once.
- **[verified]** The third replay (the stub's own fold twice) now runs on every 8th recording by name (6 of 48), as the plan allows. Layer off and layer on still replay every recording and end on its hash.
- **[measured]** Four files side by side: 267 s for the slowest (two runs on a busy machine: 329 s then 267 s; shards 130–267 s), against 417 s. Shard 1 stays the longest, so it is not yet even. All 6 tests pass; no hash changed.
- **[open]** Still to do in 23.4: the "recording × test" table for the native and WebAssembly teleport and mechanism replays, and the `landing` hop recorded four times.

## 2026-12-07 phase 23.4, landing hop shared

- **[verified]** `landing.test.ts` ran the scripted hop (watch plus recording) five times; it is a pure function of (rigid, aero), so `recordHop` now caches per pair and the five tests share three runs. All 18 tests pass. The saving is small (file 383 s to 374 s, noisy): the hop is about 10 s of the file; the time is in the drops.
- **[measured]** The teleport files (`teleport`, `teleport-check`, `teleport-k8`, `teleport-k7-near`, `teleport-k7-far`) mostly run fresh checker scenes at home and at the destination; only `teleport-k8` and `-k7-near` also replay their own recording, and `mech-scenes` replays the mechanism fixtures once. So there is little replay to share there; the cost is the checker's runs. Left as is, and logged here so it is not re-audited.

## 2026-12-07 phase 23.5, first cut: browser tests split over files

- `pages-scale-browser` (202 s, 18 page checks run one after another in one file) is now three files that deal the cases round-robin from `test/pages-scale-lib.ts`. Same assertions, same hashes. Wall time is measured once the queue runs it.
- `collision-browser` (two scenes) is two files from `test/collision-browser-lib.ts`.
- `threads-browser` is left as it is: one page runs all 20 pool runs, the fallback and the kill checks inside a single browser, so there is nothing to split from the test side. Cutting it would mean changing the page, which is `src/` territory (another session's).

## 2026-12-07 phase 23.4/23.5, planet-r9 in four files and the browser splits measured

- **[verified]** `planet-r9` (one test, every saved planet tape replayed in WebAssembly) is now four files from `test/planet-r9-lib.ts`, tapes dealt longest in steps first to the lightest shard, plus a guard that the shards cover every tape once. Same replay, same hash check; all 15 tapes end on the same hashes as the 20.7 log.
- **[measured]** One queued exclusive run, each group's files side by side: `planet-r9` x4 60 s wall (was 208 s in the suite, about 141 s alone); slowest shard 60 s holds `hop-air` (46 s alone), so that tape is the floor. `pages-scale-browser` x3 68 s wall, 18 of 18 pass (was 202 s). `collision-browser` x2 6 s, 2 of 2 pass (first real run after the split; before only type-checked). Logs local in `artifacts/test-times-23/`.
- **[finding]** Steps are a poor proxy for cost here (`drive-lap` 12k steps in 9 s, `hop-air` 8.5k in 46 s), but the floor is one tape either way, so the deal stays by steps.
- **[finding]** A queued `bash -c "..."` with `;` and `|` is broken by the Windows shell; run a script file instead. The queue adds its own node test reporter, so an extra `--test-reporter` needs its own `--test-reporter-destination`.

## 2026-12-12 — Hand the queue back between full suites

- **[change]** When a full run is due, start `node scripts/run-full-suites.mjs` directly. It queues `pnpm test` and `cargo test --release` in separate exclusive turns with stable labels. It waits for the first turn to return before requesting the second. An ordinary test failure still collects the other result. A timeout, interruption or changed checkout stops the run. The runner compares HEAD and local changes at suite boundaries and keeps each run's logs in its own folder under `artifacts/full-suites/`. The full-run cadence and scoped checks are unchanged.
- **[verified]** Isolated queue with small substitute commands. An already waiting short test ran between the two exclusive suites. Checked separate logs, progress, both failure orders, timeout, simulated edit and nested launch rejection. No full test run or change to the last-pass date.

## 2026-12-14 — Queue boundaries for phase checks

- **[guidance]** Extend the full-suite handoff pattern to independent phase groups. One background script can queue compatible functional checks separately from heavy suites and timings. A continuous comparison or steps that need the same mutable build stay together. Preserve prerequisites, failure reporting, logs, progress and the existing full-suite cadence.
- **[review]** Checked the phase 30.1, 30.2–30.3, 30.5 and 30.6 scripts. The latter two include two cost measurements among eight steps. Updated the slow-run instructions for future batches. No physics or suite changes and no full run.

## 2026-12-15 — Separate explainer jobs

- **[change]** [Explainer stages](../../scripts/explainers/README.md) let the machine's test queue share preparation and offline encoding. Only continuous capture runs exclusively. A take gets a snapshot of the built page, scripts and narration. It checks the returned recording and MP4 paths. A failed render retains the frames for retry. The speech cache uses voice and text. No change to the simulation or the full-suite cadence.
- **[finding]** The Threads intro is a four-column diagram. The 3D scene crop marked the first sample empty at 1.9% because it missed the outer columns. The intro now measures the least drawn of four narrow flight paths at the same 3% threshold. Checked the actual sample visually. Blanking the frame and hiding just one column each failed the check.
- **[verification]** Ran the explainer stage tests and checked the recipe mappings for all 20 short names with substitute audio metadata. The real Threads page recorded from an isolated copy. Preparation shared the machine for 150.9 s, recording ran alone for 48.3 s and successful offline encoding and checks shared it for 29.6 s. The first render failed the original crop check. Reusing the same capture passed all 25 samples and the audio check (five clips, peak -1 dB, 43.93 s). No live pass of the other recipes or manual speech review.

## 2026-12-15 — Share functional work during a full pass

- **[finding]** A recent full run held the machine for 1,333 s of TypeScript and 1,296 s of Rust. TypeScript spent 1,207 s in its concurrent pass and 84 s in its serial pass. Six files outside the serial pass also asserted wall time. Rust spent 630 s replaying four recordings in `flight_g6`. Each recording has its own complete set of thread counts, task orders and hash checks.
- **[change]** Start [the full runner](../../scripts/run-full-suites.mjs) as before. It takes one copy of the checkout, local replay inputs and optional page data for its own builds. It uses the installed dependencies. It submits one group at a time, keeps each log and `results.jsonl` in a fresh folder under `artifacts/full-suites/`, retains generated reports and removes its temporary build. Checkout changes, interruption and queue timeouts prevent a pass. Ordinary failures still allow independent tests to run. A failed web or package build skips the dependent TypeScript tests.
- **[scheduling]** [Group selection](../../scripts/suite-groups.mjs) caps shared TypeScript work at four Node files or two headless browser files at once. Ten files with timing assertions run alone, including the newly identified debug page, plane browser, estimate, surface load, water balls and effects rig. The debug page keeps its scene measurements and budget check together. Release Rust uses two build jobs and one test at a time per binary. The debug view binary runs exclusively for its cost assertion. Each flight replay gets its own shared turn, discovered from the harness with exactly one pass required. Engine worker counts, assertions and fixtures are unchanged.
- **[scope]** This is queue fairness work. Shared durations are diagnostic. Use the isolated measurement protocol in [Plan 027](../plans/027_fast_tests.md) for performance targets. The full-run cadence and last-pass date are unchanged.
- **[verification]** Seven runner tests passed, covering discovery (182 TypeScript files and 94 Rust integration binaries), replay counts, ordinary failures, a failed prerequisite, checkout drift, interruption, timeout and nested launch rejection. A small fixture used the real queue in isolation with two exact replays, concurrent shared work and exclusive timing groups. A reduced checkout initially lacked the separation helpers, which blocked the web build and skipped dependent TypeScript tests while Rust still ran. With the helpers restored, the web and package builds passed, as did 14 assembly tests, 31 library tests and 11 maths tests. Two Rust tests were ignored, no doc tests were present. Four of five shared turns overlapped other jobs. No complete run, browser timing evidence or claim about total speedup.

## 2026-12-19 — Two failures from a full pass: an outdated flag check and a shared timing

- **[result]** A full pass finished with 36 of 38 groups passing. `air_channel` failed in the first Rust integration group, and the `warp-page` rover measured a 17.4 ms median frame against its 16.7 ms limit (cap 26) in a shared browser group. Neither is an engine regression.
- **[finding]** `air_channel` failed the same way every time. It used segment flag 4 as its example of an unknown flag, and phase 28.9 (`05f0a2b`) deliberately gave 4 a meaning (`SEG_BLAST_OWN_RADIUS`). The engine is right and the test was out of date.
- **[change]** The test now accepts the blast flag and checks that every single bit outside `SEG_FLAGS_KNOWN` is refused, so it follows the next new flag too. No engine change.
- **[measured]** Rover median frame on 16 cores in one exclusive turn, six runs each, current against `b670b45` (the commit that added the test). Quiet: 11.6 to 15.1 ms against 12.8 to 13.8 ms, means about 13.6 and 13.3, all 12 pass. With 8 busy processes: 5 of 6 against 6 of 6. With 16: 1 of 6 on both. Most failures under load were the cap check (cap 2 to 5), with some medians over the limit, up to 34.0 ms and 21.6 ms. The exact 17.4 ms at cap 26 was not recreated. The timing depends on machine load in both versions, with no sign of a slowdown.
- **[change]** `warp-page` asserts wall time but was missing from the timed list in [group selection](../../scripts/suite-groups.mjs), so the full runner shared the machine with it. It now runs alone. The 16.7 ms limit is unchanged.
- **[finding]** The first run of `warp-page` alone failed its two page tests with "Chrome exited before it opened its debugging port (code 0)". The shell had the Windows variable `__COMPAT_LAYER` set. Edge relaunched itself as a new process (`--edge-skip-compat-layer-relaunch`), and the helper was watching the first one. With the variable cleared for that run, both pass. The helper is unchanged, so a shell with this variable can still hit it and leave headless browsers running.
- **[verification]** Through the machine's test queue: `air_channel` 6 of 6 (5 of 6 before the change), `segment` 7 of 7, suite runner tests 7 of 7, `warp-page` alone 9 of 9 (rover 13.6 ms, cap 20). No full run, and the last-pass date is unchanged.

## 2026-12-22 — Parallelize config replays in four Rust integration binaries

- **[change]** `flight_g6.rs`, `control_scenes.rs`, `mech_scenes.rs` and `self_l6.rs` now decode each recording once per test and run their six `(threads, TaskOrder)` configurations side by side in `std::thread::scope` (matching `threads.rs` and `teleport_matrix.rs`). Test names, fixtures, checkpoints and hashes are unchanged; no core or ABI change.
- **[verification]** Queued parallel (`cargo test --release --test control_scenes --test mech_scenes --test self_l6 --test flight_g6 -- --test-threads=1`, shared slot; timings are diagnostic): 27 of 27 passed (`control_scenes` 7/7 in 15.19 s, `flight_g6` 4/4 in 319.02 s vs 810.5 s in the 2026-12-18 full run, `mech_scenes` 8/8 in 16.60 s, `self_l6` 8/8 in 16.06 s). No isolated timing run or full suite; the last-pass date is unchanged.

## 2026-12-22 — Split three slow TypeScript test files for parallel execution

- **[change]** Split three of the slowest single-file TypeScript suites so `node --test` runs their independent cases side by side across files (Plan 027, phases 23.2 and 23.5):
  - `landing.test.ts` → `landing.test.ts` (pad, rough, air-creep, hops) + `landing-scatter-3.test.ts` + `landing-scatter-7.test.ts`, sharing `landing-lib.ts`.
  - `flight-browser.test.ts` → `flight-browser.test.ts` (`flightrun`) + `flight-browser-2.test.ts` (`gearup`, `hardland`, `wingfold`, `flyit`), sharing `flight-browser-lib.ts`.
  - `sim-host.test.ts` → `sim-host.test.ts` (unit tests and smaller scenes) + `sim-host-hoppers.test.ts` (16 hoppers on 0 and 1 pool lanes) + `sim-host-hoppers-2.test.ts` (16 hoppers on 2 and 4 pool lanes), sharing `sim-host-lib.ts`.
  No assertion, hash, fixture, or core/host code changed.
- **[verification]** `pnpm typecheck` exited 0; `node scripts/build-web.mjs` built `dist/web`; queued parallel GPU run (`RIBCAGE_TEST_CONCURRENCY=4`, shared slot; timings are diagnostic) of all 8 split test files passed **34 of 34** (0 failed, 0 skipped, 547.1 s wall under shared load). No isolated timing run or full suite; the last-pass date is unchanged.
