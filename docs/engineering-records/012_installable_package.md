---
type: EngineeringRecord
title: Installable package
description: Findings and decisions for making ribcage installable by a consuming game.
timestamp: 2026-11-27T12:00:00.000Z
plans: [/docs/plans/012_installable_package.md]
tags: [package, consumer, wasm, workers]
---

# ER 012: Installable package

Entries start with the plan's phases (12.0 onward). The phases and checks P1 to P3 are in [Plan 012](/docs/plans/012_installable_package.md).

## 2026-11-27 (planning)

- **[finding]** `package.json` is `private`, version 0.0.1, with no `main`, `exports` or `files`; `src/index.ts` is the bootstrap stub. There is no public API yet.
- **[decision]** **Tarball delivery, no registry.** The consuming game pins a packed `.tgz`.
- **[decision]** **Framework wrappers are not ribcage's job.** They live in the consuming game, and may later be lifted into that game's engine library.
- **[decision]** **Raw buffers and helpers by default**, not the page layer; revisited in 12.0.
- **[finding]** **Open:** whether the pool-worker failure of 11.4 appears under an Angular bundler. Settled in 12.2.
- **[verified]** Nothing run.

## 2026-11-27 (review)

- **[decision]** An Opus review found the plan sound and listed edits, all applied: 12.1 needs declarations and a build order, 12.2 must check worker mode and pool count (the client falls back to the main thread silently), 12.0 names its scene, and the roadmap gets a pointer, no weight.
- **[finding]** The library code has no bundler-specific URLs: the host passes the wasm and worker URLs, so a bundler never bundles the workers; they are served as static files with the compiled `src` tree. Nothing in `src/` imports Three.js.

## 2026-11-27 (12.0, entry and contract)

- **[decision]** `src/index.ts` is the package entry (core, commands, world, record and replay, part generators, assembly, craft file, plain drawing helpers, `SimClient`, `PoolFailure`); the bootstrap `hello()` is gone. `docs/research/consumer-api.md` lists it, the render buffer, the floating origin and the hosting contract.
- **[verified]** `test/index.test.ts` imports the entry only, loads the wasm, loads the plane craft and replays the plane circuit: 5999 steps, hash `0x5e15eafd98b72994`. `pnpm typecheck` clean. Full `pnpm test`: 553 pass, 4 fail, 10 skipped; the failures are the two effects frame-cost timing tests (machine-load sensitive) and the C2 effects site check (a Plan 011 baseline failure, not touched here). No engine file changed.

## 2026-11-27 (12.1, package)

- **[decision]** `pnpm build:package` (wasm, then `tsc -p tsconfig.package.json` into gitignored `pkg/`, `.ts` specifiers rewritten to `.js` in the declarations by `scripts/build-package.mjs`, wasm copied beside). Version 0.1.0, still `"private": true`; `exports` cover `.`, `./sim-worker.js`, `./pool-worker.js` and `./beam_core.wasm`; `files` is `pkg`. `pnpm test` now builds the package first.
- **[verified]** `test/package.test.ts` runs `npm pack`, installs the tarball in a scratch folder, replays the plane circuit through the installed entry (5999 steps, hash `0x5e15eafd98b72994`), resolves the worker and wasm subpaths, and type-checks a consumer file against the shipped declarations (no `allowImportingTsExtensions`). `pnpm typecheck` clean. Full `pnpm test`: 563 pass, 3 fail, 2 skipped; the failures are two effects frame-cost timings and one browser page test that passes when run alone (load-sensitive); no engine file changed.

## 2026-11-27 (12.2, bundler and worker check)

- **[verified]** A scratch Angular 20 app (esbuild, zoneless, outside both repositories) installed the tarball, built under strict type checking against the shipped declarations, and served `node_modules/ribcage/pkg` as `/ribcage` through an assets glob. In headless Edge it ran the plane circuit through `SimClient` with pool 0 and pool 1: mode `worker` both times, pool 1 reported 1 running pool worker, no note, hash `0x5e15eafd98b72994`, 5999 steps. The glob and the URL snippet are in `docs/research/consumer-api.md`. The Karma (test target) glob was not exercised here; it is the same entry and belongs to the consuming app's own install phase.
- **[finding]** In the built-in browser pane pool 1 fails ("pool workers could not start") and the client falls back to a pool of zero with the hash still right. Cause: that pane cannot start a nested module worker at all (a three-line page whose worker starts a trivial module worker fails the same way, no ribcage code involved). This is the known 11.4 pool failure; it is the pane, not the package or the hosting.

## 2026-11-27 (12.3, tag)

- **[verified]** Local annotated tag `v0.1.0` (not pushed). A clean checkout of the tag in a temporary worktree installed with the frozen lockfile, ran `pnpm build:package` and `npm pack`, and the tarball smoke test passed there. Plan 012 is complete; checks P1 to P3 hold.

## 2026-11-28 (0.1.1, compileCraft)

- **[finding]** A consuming game's first page needs to turn a craft into commands, and 0.1.0 did not export `compileCraft`. Added it (with `CompileCraftOptions`) to the entry and the API page; version 0.1.1. Tests of the entry and the tarball pass. Not tagged yet at the time of writing.

## 2026-11-28 (wrap, 0.1.1 tagged)

- **[verified]** Annotated tag `v0.1.1` (not pushed) covers the `compileCraft` release. `git diff v0.1.1 HEAD` is empty for `src/`, `package.json`, `tsconfig.package.json`, `scripts/build-package.mjs` and the two package tests, so the tree these tests cover is the tagged tree.
- **[verified]** `node --test test/index.test.ts test/package.test.ts`: 3 tests, 3 pass, 15 s. The entry alone reloads the wasm and replays the plane circuit (5999 steps, `0x5e15eafd98b72994`); `npm pack` then install in a scratch folder replays the same hash through the installed entry, resolves `ribcage/sim-worker.js`, `ribcage/pool-worker.js` and `ribcage/beam_core.wasm`, and type-checks a consumer file under `nodenext` with `skipLibCheck: false`. `pnpm typecheck` clean.
- **[finding]** P2 (every golden unchanged) was proven in 12.1, 12.2 and again in the Plan 011 wrap; it was not re-run here because the working tree carries another session's uncommitted core work, and 012 changes no engine file. P1 and P3 hold from 12.1 and 12.2.
- **[decision]** **Plan 012 is done.** All four phases are ticked and both tags exist. The roadmap gets the one-line pointer under milestone 10 that the plan asks for, with no weight and no percentage change.

## 2026-12-10: package renamed and marked public (owner request)

- **[decision]** The package is now `@daxur-studios/ribcage` (the unscoped npm name belongs to an unrelated package), `"private": true` is gone and `publishConfig.access` is `public`. Nothing is published yet; there is no LICENSE or README. A consumer that repacks gets the new name and a `daxur-studios-ribcage-<version>.tgz` filename, so its imports and dependency key change with it. `node --test test/package.test.ts` passed against the existing `pkg/` (not rebuilt).
- **[decision]** README and MIT LICENSE added (owner approved), with `license` and `repository` in `package.json`; the consumer notes' assets path now uses the scoped folder. The README example ran against the existing `pkg/`; `npm pack --dry-run` includes both files. Still unpublished.

## 2026-12-15 — Local moving-frame package check

- **[result]** Built the package with the optional `rc_frame_step` export and documented `World.stepInFrame`. The package, version and station tests passed (6 tests), including the installed entry and WASM, consumer sample type checks, the unchanged circuit replay hash and six sleeping loads over three revolutions. The host supplies motion each tick and keeps frame history outside world saves. This is a local build, with no registry release.

## 2026-12-16 — Moving-frame checkpoints

- **[result]** A plain world load at tick 295 matched the hash until the next tick woke all six crates. `saveInFrame` and `loadInFrame` pair the existing bytes with the last field. The station also saves spin, angle and patrol phase. Chrome restored the Node checkpoint halfway around the 24 m ring and matched both uninterrupted runs on hash and sleeping count for 1,500 ticks through a toss and slowdown (final hash `a7d337bf8b8d13a7`, six asleep). Checked the page controls, typecheck, WASM build, station, world-save, recording, wasm, package and package-version tests (35 passed, optional benchmark skipped). Rebuilt the local package before testing its new entry points. No change to core save format.
- **[verification]** Extended the station along its axle for a repeatable cargo sweep with one patrolling walker. The default six still matched the browser resume check over 1,500 ticks. With 27 crates the last woke alone and reproduced its toss hash after restore. Release WASM, typecheck and all seven station tests passed. Run `node scripts/station-stress.mjs` in an exclusive queue slot after the WASM build for local per-tick samples and summaries under `artifacts/station/`. The timings cover simulation and station pose reads, excluding rendering.
