# ribcage

Repository instructions for AI coding agents.

<!-- ae-managed:start id="ae-standards" sha256="3b4faa5773e78bf17c7f90ee44ee1af4bffc857afb370304acdcdf9d5251b13b" -->
## Æ workspace conventions

- **CLI:** Use `ae` (not legacy `iae`) for worktrees (`ae wt`), environments (`ae env`), and repo checks (`ae repo check`).
- **Plans & Engineering Records:** Pair active plans in `docs/plans/NNN_slug.md` with append-only Engineering Records in `docs/engineering-records/NNN_slug.md` (`docs/runbook/` is legacy only).
- **Git safety:** Multiple agents may share this tree. Never run `git stash`, `git reset`, `git clean`, or `git push --force`; commit only files you edited.
- **Public repository:** everything committed is world-readable, including docs, plans, engineering records, commit messages and history. Never commit personal details, local machine paths, emails, tokens, keys or session transcripts. Never name private repositories, products or their paths; use generic wording such as "a consuming game". Regenerable output (screenshots, renders, benchmark dumps) stays local in a gitignored `artifacts/` folder.
<!-- ae-managed:end -->

## This repo

Real-time node-beam physics engine for a KSP-like building game: Rust core (`core/`, crate `beam-core`) compiled to WebAssembly, with a TypeScript host (`src/`) that Three.js reads. The design is [docs/research/node-beam-engine-design-spec.md](docs/research/node-beam-engine-design-spec.md); the work order is [Plan 001](docs/plans/001_bootstrap.md).

- **Starting a session:** read, in this order, the top of [ROADMAP.md](ROADMAP.md) (what is being built, overall progress, current milestone), the current milestone's plan (first unticked phase is the next step), and the last dated section of its engineering record. Before milestone 1 work, also read the [core layout rules](docs/research/core-data-layout.md); they are binding.
- **Finishing a phase:** run the tests, tick the phase in the plan, tick any roadmap check it proves and update the two percentages, log one engineering-record line, and commit only the files you edited. A fresh session must be able to continue from the files alone.
- **Tests:** `cargo test` (Rust core, headless) and `pnpm test` / `pnpm typecheck` (TypeScript).
- **Slow runs (full test suites, benchmarks, sweeps): start once, then end your turn.** Run them as one background command that runs its steps one after another, writes full output to a file under `artifacts/`, and prints one summary line per step; run it through the machine's test queue. After starting it, do other useful work only if you have some; otherwise end the turn with one line saying what is running. The harness wakes you when the command exits, so then read the summary and continue. While it runs, never poll: no `sleep`, no `until … do sleep` loops, no Monitor on test output, no `tail`/`cat` of the log, no queue-status checks, and no reply to a wake-up that carries no result. Do not start a second heavy run on top of it. Give subagents the same instruction: start the script, end the turn.
- **Test times:** `pnpm test` records how long each TypeScript test file (and any single test over 5 s) takes into `artifacts/test-times/test-times.md`, slowest first, with no extra step. `pnpm test:times` measures the Rust binaries too. Check the list before adding a slow test, and fix or flag a test that shows up near the top.
- **Progress in slow tests:** a test or file that takes more than about 30 s imports `test/progress.ts` so a watcher can tell it is working. Use `Checkpoints` (or `checkpoint`) for named milestones from a known list, about 5 per test (spots, scenes, speeds, parts), and `heartbeat(simSeconds)` inside step loops (it prints at most once per 10 s). Never count raw sim steps as progress, and keep the helper's output the only effect. Check the file's pass result and hash assertions are unchanged after wiring. Leave tests alone when their loops live in shared helpers unless every caller can take the change.
- **Rules from the spec:** deterministic by default (fixed iteration order, no frame-time dependence, own sin/cos); no rendering or browser code in `core/`; build the debug tools and headless tests before any gameplay feature.
- **Demo videos:** always narrated. Generate one clip per segment with local Kokoro (`daxur tts --engine kokoro --voice af_heart --out <abs.wav> "<text>"`), pass each as the segment's `audio:`, and never record with `--narration off`. Check the encoded file has a non-silent audio stream before sharing. Videos stay local in `artifacts/videos/`.
