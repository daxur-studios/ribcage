---
type: Plan
title: Fast tests
description: Milestone 23 - cut the full Rust and TypeScript test runs to a stated wall time by building tests with optimisation, stopping runs when their condition holds, sharing replays, and running test files side by side, with every hash and pass assertion unchanged.
timestamp: 2026-12-06T22:30:00.000Z
status: planned
record: /docs/engineering-records/027_fast_tests.md
tags: [milestone-23, tests, performance, tooling]
---

# Plan 027: Fast tests

**TL;DR.** The test suites are too slow to run often. Measured on 2026-12-06 (audit tables in [ER 027](/docs/engineering-records/027_fast_tests.md)):
- **Rust:** debug `cargo test` ran past 55 minutes and was stopped. Release took 774 s; its three slowest binaries are 216 s, 94 s and 67 s.
- **TypeScript:** `pnpm test` took 854 s, builds not counted.
- **Both:** several tests run a fixed 20 s of sim time to prove a condition that holds in a few seconds, and the same recordings are replayed by several files.

The plan fixes the cheap, safe things first (profile, runner), then the tests one family at a time. Nothing a test asserts changes: every determinism hash, recorded fixture and pass mark stays as it is.

Roadmap milestone 23, weight 2. It can run beside milestone 20, except phase 23.4, which waits until 20.7 and 20.8 have landed their tape tests.

## Targets

| Measure | Today | After 23.2 | After 23.6 |
| --- | --- | --- | --- |
| `cargo test --no-fail-fast`, all binaries | over 3,300 s debug, 774 s release | 774 s or less, release as the default | 300 s or less |
| `pnpm test`, builds excluded | 854 s | 600 s or less | 300 s or less |
| Inner loop, one test file | minutes in debug | seconds in release | unchanged |

Numbers come from the same queued exclusive run, median of 3 for the final targets.

## Phases and acceptance

- [ ] **23.1 Release for Rust tests** (weight 15, **Sonnet**).
  - `scripts/test-times.mjs` runs `cargo test --release --no-fail-fast` and prints one `{"type":"progress",...}` line as each step starts.
  - Decide how plain `cargo test` gets optimised: an `opt-level` in `[profile.test]` or `[profile.dev]` (say whether debug assertions stay on), or a `--release` rule in `AGENTS.md`. Release drops overflow checks and debug assertions, so first run the full suite both ways once and compare the pass lists.
  - Done 2026-12-06: `test-times.mjs` runs release with progress lines, and `AGENTS.md` names `cargo test --release`; no profile change, so nothing else rebuilds. Open: the debug pass list for the comparison (a debug full run is over an hour; the 20.7 run's per-binary debug results can serve), then tick.
  - *Observable:* same pass list in both profiles; one queued run reports the new total; `AGENTS.md` names the command.
- [ ] **23.2 Run test files side by side** (weight 10, **Sonnet**).
  - Check what `node --test` really runs at once on this machine and set `--test-concurrency` explicitly.
  - Tests that time something (`effects-all`: mean cost under 2 ms, and any benchmark) go in a second, serial pass, so side-by-side runs cannot move them.
  - The queue injects its own reporter, and an extra `--test-reporter=tap` makes `node --test` refuse to start; take the reporters from one place.
  - *Observable:* `pnpm test` at or under 600 s; no result changes; timing tests still run alone.
- [ ] **23.3 Stop when the condition holds** (weight 25, **Sonnet**, one test family per commit).
  - A fixed-length run that asserts "at rest at the end" can run until at rest plus the window the assertion needs. A run compared to a recorded hash cannot stop early.
  - Candidates from the audit: `landing.test.ts` (1,200 steps per drop, touchdown inside the first second, rest window the last 2 s; the "creep" test keeps its long window), `strands.test.ts` (measurement only: fewer spots by default, all 35 behind an env flag), `self-collision-l3`, `afloat.rs` (3,600 steps), `flood.rs`, `self_l6.rs`, `structural_damping.rs`, `legs`, `catch-tower`.
  - `watch` and `runScene` gain an optional `until(step)`; each early end says in a comment what window it keeps.
  - *Observable:* per changed test, the pass result and every asserted number are unchanged in a before and after run, and the file's total sim steps drop by the stated amount.
- [ ] **23.4 Replay each recording once** (weight 20, **Sonnet**).
  - `effects-wall.test.ts` replays every committed recording three times in WebAssembly. The teleport and mechanism recordings are replayed again by `teleport_matrix.rs`, `threads.rs`, `mech_scenes.rs` and four teleport test files, and `landing.test.ts` records the same hop four times.
  - First write the table "recording × test that replays it". Then decode once per process, run the second layer-on pass (the stub's own determinism) on a few representative recordings, and let one test own each native thread-count check.
  - Wait for Plan 020 phases 20.7 and 20.8: their tape tests join the table.
  - *Observable:* the table before and after; each recording still ends on its hash in WebAssembly once and natively on 1, 2 and 8 threads.
- [ ] **23.5 Browser tests: fewer launches** (weight 15, **Sonnet**).
  - `pages-scale-browser`, `threads-browser`, `self-scenes-browser`, `collision-browser`, `plane-browser` and `separation-browser` launch one headless browser per scene on software rendering and step to a fixed count.
  - Check that the page steps faster than real time when `stopat` is set, and whether one launch can run several scenes.
  - *Observable:* the browser files fall by half or more; each page test still ends on Node's hash.
- [ ] **23.6 Keep it fast** (weight 15, **Haiku**).
  - A budget of seconds per test file; `pnpm test:times` flags a file over its budget. `AGENTS.md` says a new test over 30 s needs a reason in its header, and a fixed-length run needs an `until`.
  - *Observable:* the final targets in the table, from the queued exclusive run, median of 3; a narrated video of the times table before and after, kept local.

## What must not change

- Every hash constant, committed `.rcrd` fixture and pass mark. A phase that needs one to change stops and logs it in the ER.
- A run compared to a recorded hash keeps its recorded number of steps.
- Determinism tests keep every thread count they run today.
- Tests that measure time keep measuring time, and run alone.
- Failures found on the way (see the ER) are logged, not fixed here, unless the cause is test speed.

## Risks

- Release may hide an overflow or debug assertion. 23.1 compares pass lists before changing the default, and a debug `cargo test` stays available for a pre-release check.
- Side-by-side runs may move a timing assertion. 23.2 puts those in a serial pass.
