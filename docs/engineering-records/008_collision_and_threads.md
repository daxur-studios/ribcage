---
type: EngineeringRecord
title: Collision and threads
description: Decisions, findings and verification evidence for milestone 8.
timestamp: 2026-11-21T12:00:00.000Z
plans: [/docs/plans/008_collision_and_threads.md]
tags: [milestone-8, collision, contact, islands, threads, determinism, benchmark]
---

# ER 008: Collision and threads

Entries start with phase 8.1. The planning decisions, the chosen numbers and the performance budget are in [Plan 008](/docs/plans/008_collision_and_threads.md), sections "Settled before building" and "The performance budget".

## 2026-11-21 (phase 8.1)

- **[decision]** **The solve phase is a pure task per island.** `core/src/task.rs` holds `solve_island_task(&mut Island, &Shared) -> IslandOut`: ground contacts, the contact-impulse buffer when the estimate is on, the substep count and the solve, as the old loop body did. `Shared` is read-only (terrain, `max_speed`, estimate on, substep rule or fixed count); `IslandOut` carries the events, clamped count, freeze flag, substep count and contact counts. The solved state (positions, velocities, rest lengths, flags, bodies, joints, contact arrays and contact impulses) stays in the island's own buffer and is copied back by the merge as before; moving contact impulses into `IslandOut` buys nothing while they are a per-island array. Stamp requests still come from the island's contact arrays after copy-back; they move into the task in 8.2.
- **[decision]** **Frozen islands are marked before any task runs.** Equivalent to the old in-loop check: a freeze flags only the frozen island's own nodes, which no other island of the same step holds.
- **[decision]** **The pool is `std::thread::scope`, spawned per step.** `World::threads` (default 1, not hashed) threads take islands from one `AtomicUsize` over a fixed start order; each island sits in its own uncontended `Mutex` slot with its output, so outputs are stored by island index. The calling thread works too (`threads − 1` are spawned). No rayon, no new dependency. With one thread, at most one island, or on wasm32 (where `thread::spawn` panics) the tasks run on the calling thread. A persistent pool is left for 8.13 to price against the per-step spawn.
- **[decision]** **The merge is one thread in island order**: clamped counts, freeze flags, events stamped with the step, stats; then copy-back and contact impulses, breaches, the stamp, flooding and everything after, unchanged.
- **[decision]** **Test-only order shuffler.** `World::task_order` (`#[doc(hidden)]`, not hashed): `Forward`, `Reversed`, or `Permuted(seed)`, a Fisher-Yates driven by SplitMix64 of a counter (no global state, same seed same order).
- **[decision]** **The 16-hopper scene** (`core/tests/threads.rs`, mirrored byte for byte in `test/threads.test.ts`): a flat 65 × 65 ground of 0.5 m cells from −16 m, all sand with the deform grid at (−16, −16), and 16 copies of list 0 of the rigid hard-landing recording (craft commands only) on a 4 × 4 grid of spots 8 m apart, copy `k` raised `1 + k/4` m, then air and sleeping on; 600 steps, no throttle. Up to 16 islands are solved at once.
- **[finding]** **Bit-identical everywhere.** All six goldens (weak bridge, tower collapse, hard landing, rigid hard landing, plane circuit, raft breach) replay to every checkpoint and final hash on 2 and 8 threads, reversed on one thread, and permuted on 1 and 8 threads. The 16-hopper scene ends on `24257a3291b14aea` on 1, 2 and 8 threads in every order, and in WebAssembly.
- **[finding]** **First timing (release, native, 16 logical cores, runs sequential).** 16 hoppers, 600 steps: 1 thread 14.6 s (24 ms a step), 2 threads 8.5 s, 8 threads 5.5 s forward and 4.1 s permuted: 1.7× on 2 threads and about 3× on 8, with the per-step spawn included. Not the benchmark; 8.13 measures against the budget.
- **[decision]** **No-world proof.** A compile-time check binds `solve_island_task` to `fn(&mut Island, &Shared) -> IslandOut`; a source scan finds no `&mut World`, `&World`, `World::` or a `World` import in the non-test code of `task.rs`, `contact.rs`, `solver.rs` and `failure.rs`. The body and joint helpers the solver calls sit beside `impl World` blocks, so they are covered by the signature and the core's no-global-state rule rather than the scan.
- **[finding]** **Test cost.** In a debug `cargo test` the hopper test takes about 2.4 minutes with its six runs side by side (each a separate world); the golden replays on five configurations add the rest; the whole debug `cargo test` now takes about 10.5 minutes.
- **[verified]** `cargo test` (debug) and `cargo test --release` pass, the maths scan included; `pnpm typecheck` passes; `pnpm test` 359 pass, 0 fail (an earlier run under load from a parallel debug build failed two timing-sensitive tests, a different one each time; both pass alone and in the clean full run).
