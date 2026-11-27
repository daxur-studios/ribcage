---
type: Plan
title: Installable package
description: A real package entry, the wasm shipped inside, a packed tarball a consuming game installs, and a check that it loads in an Angular (esbuild) app including the worker.
timestamp: 2026-11-27T12:00:00.000Z
status: active
record: /docs/engineering-records/012_installable_package.md
tags: [package, consumer, wasm, workers]
---

# Plan 012: Installable package

**No engine change and no hash change.** Today the repository is private, has no `main` or `exports`, and `src/index.ts` is the bootstrap stub, so a consuming game cannot install it. This plan makes it installable and nothing more.

## Why

A consuming game wants an example page that runs ribcage, then wrapper components in its own framework. Both need a package. The game will pin a packed tarball (a local `.tgz`, as it does for its other local packages); nothing is published.

## Settled before building

- **ribcage stays framework-free.** Wrapper components for any framework live in the consuming game, never here.
- **ribcage never imports from the game.** One-way dependency.
- **Raw buffers and helpers, not the page layer, by default.** The package exports the core wrapper, world, commands, parts and assembler, craft file, view geometry helpers (`render3d.ts` placement maths) and the simulation client. The page code (`*-page.ts`, panels, effects) stays out unless 12.0 finds a reason.

## Milestone and roadmap

Not on the version 1 path. It is tracked as an addition to milestone 10's follow-ups and carries no weight; the roadmap gets a one-line pointer, no percentage change, unless Bruno asks for a milestone. It runs alongside 11.4 (pool failure): 12.2 reports its own result and does not wait for 11.4.

## Hosting contract (found in review)

- The library code has no bundler-specific URLs: the host passes the wasm and the worker URLs (`SimClient`, `simUrl`, `poolUrl`), and pool workers are started with `new Worker(url)`.
- So the esbuild bundler will not bundle the workers. The package ships plain ES-module JS for the whole `src` tree (plus `.d.ts`) and the wasm, and the host serves them as static assets (an `angular.json` assets glob from the package folder, in both the build and test targets).
- `SimClient.start` falls back to the main thread without failing, so "same hash" alone proves nothing: 12.2 also checks the client's mode is the worker one and the pool count is the one asked for.
- Nothing in `src/` imports `three`: the package has no runtime dependency.

## Phases

- [x] **12.0 Entry and contract.** Replace the stub `src/index.ts` with an entry that exports what a host needs: `Core`, `World`, `CommandBatch` and its constants, the part generators (`wing`, `tank`, `truss`, `pod`, `engine`, `leg`, `wheel`, `rover`) with their params types, `MATERIALS` and `MaterialId`, `assemble` and its types, the craft file reader, the render geometry helpers (`placeBeam`, `newPlacement`, `rotateBy`, `lerpPositions`, `pickNode`, `terrainTriangles`), `SimClient`, `SimOptions`, `PoolFailure` and `STEP_SECONDS`. Write `docs/research/consumer-api.md` with that list, the render buffer layout and the floating origin. Acceptance: a Node script imports the entry and steps a named existing scene to its recorded hash (the scene is the plane circuit: 5999 steps, final hash `0x5e15eafd98b72994`).
- [ ] **12.1 Package.** A package tsconfig that emits JS and declarations (the sources use `.ts` imports, so they are rewritten), `exports` and `files` covering `dist/src/**`, the worker files and `beam_core.wasm`, a version, and a build order (`cargo build` for the wasm, then emit, then `pnpm pack`). Smoke test: install the tarball into a scratch folder and step the same scene to the same hash there. Acceptance: smoke test passes; every existing hash unchanged.
- [ ] **12.2 Bundler and worker check.** In a scratch Angular (esbuild) app outside both repositories, install the tarball, add the assets glob, and run the scene with 0 and 1 pool workers. Acceptance: the same hash, the client reports worker mode and the asked pool count, or the failure is written down with its cause (see 11.4 of [Plan 011](/docs/plans/011_ui_cleanup_and_growth_video.md) for the known pool failure).
- [ ] **12.3 Tag.** Tag the release the game pins. Acceptance: the tag builds the tarball from a clean checkout.

## Checks

- **P1** packed install steps a world to the documented hash.
- **P2** all existing goldens unchanged (`cargo test`, `pnpm test`).
- **P3** the packed package loads in an Angular app and steps a world.
