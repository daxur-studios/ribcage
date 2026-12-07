---
type: EngineeringRecord
title: Debug view
description: Evidence and decisions for Plan 026 - the core debug writer, the Three.js debug adapter, its cost and its page.
timestamp: 2026-12-06T12:00:00.000Z
plans: [/docs/plans/026_debug_view.md]
tags: [milestone-22, debug, rendering, api, three]
---

# ER 026: Debug view

Append-only. Newest section last.

## 2026-12-06 (plan drafted)

- **[decision]** Debug view becomes its own milestone 22, weight 4, worked straight after milestone 20 (owner). Reason: the debug parts that exist are page wiring only (stress colours, contact arrows, `FxRig.debugLines`); a game has no API for them, and colliders, joints, sleep, islands and forces cannot be seen at all. Doing it early lets the Tiny planet page and every later milestone show what the physics sees.
- **[decision]** The core writes only what the host cannot read (collider radii, contacts, joint frames and limits, sleep tier, islands, forces, gravity, ground patch) into one reused f32 buffer chosen by a category bitmask, after the step and outside island solves. Mask 0 writes nothing, and no mask changes the hash.

## 2026-12-07 (phase 26.1, the core writer)

- **[done]** `rc_write_debug(h, mask, ox, oy, oz) -> count` and `rc_debug_ptr` (ABI 39; no command, record or hash change, so every older recording replays). The writer is `core/src/debug.rs`: 12 f32 per primitive `[kind, category bit index, a(3), b(3), radius, value, index, sub]`, points `(p − origin)` in f64 then rounded to f32 as `rc_write_render`, a circle's `b` its unit axis. Kinds line, sphere, circle, arrow (a line with a radius is a capsule). Category bits 0 colliders, 1 contacts, 2 joints, 3 sleep, 4 islands, 5 forces, 6 gravity, 7 ground patch, 8 effects (the host's own; the core writes nothing). The doc comment of `debug.rs` lists what each category writes and its `sub` and `value`. TypeScript: `Core.writeDebug(h, mask, origin)`, `DEBUG`, `DEBUG_KIND`, `DEBUG_RECORD_F32` in `src/core.ts`.
- **[decision]** Islands are found with the step's own union-find, split out of `build_islands_on` as `island::components` and `island::find_root` (the step calls the same code, so its hashes do not move). Contacts are recomputed read-only at write time with the step's rules (gap below `CONTACT_SKIN`; wheel riders skipped; wheels as their lowest rim point); craft pairs come from the last search.
- **[decision]** Forces are gone by the end of a step, so the forces bit sets `World::debug_keep_forces`, and `finish_step` then copies `force` and `env_force` just before clearing them. The copy is in no hash and read by nothing in the step; mask 0 stops it and frees the copy. Node arrows appear from the step after the first call with the bit.
- **[decision]** Arrow scales: force 0.1 m per kN, capped at 5 m (the value still carries the full kN), forces under 1 N skipped; gravity 0.1 m per m/s²; up 1 m; contact normal 0.3 m. Sleep tier 0 awake, 1 every node in a sleeping segment, 2 any node parked. The ground patch outline takes every fourth vertex.
- **[decision]** The plan's "the `wire.rs` reply test covers the layout" does not apply: the debug buffer is written on the main core after the step and never crosses the task wire. The layout is covered by `core/tests/debug_view.rs` (natively) and `test/debug-view-core.test.ts` (WebAssembly).
- **[evidence]** `core/tests/debug_view.rs`, 12 tests: one per category from a stated scene (node spheres and the flagged value, capsule and coarse shape radii, the origin moving points but not a circle's axis; wheel circles on the wheel carts; contact arrows 1 cm deep on rock and none in the air; hinge axis, arms and limit arms at −0.5 and 0.75 rad; slider travel 0.5 m along its axis; island spheres in root order, parked tier 2; a 2 kN push and 0.5 kN environment force after a kept step, weight m|g|, the 5 m cap on 10 MN; gravity and up; the deform grid outline closed at its heights), each bit alone writing exactly its share of all. Hash with no call, every core category every step, one category a step, and each of 11 masks: rover on rock `a124bfe26011c510`, raft on the 100 m planet `68c3f6f5665f3596`, and the three wheel carts, equal on 1, 2 and 8 threads (400 steps each).
- **[evidence]** WebAssembly (`test/debug-view-core.test.ts`): `planet-raft.rcrd.gz` (1,500 steps), `mech-unit.rcrd` (900) and `collide-hopper.rcrd` (300) replayed with every core category written after each step, and again one category a step, end on their recorded hashes; mech-unit draws all eight core categories.
- **[evidence]** Mask 0: 5.7 ns a call against a 565 µs rover step (0.001%), within noise of no call. Run with `scripts/run-26-1-checks.sh` (`--full` adds the whole Rust suite and `pnpm test`).
- **[finding]** The ABI bump left 43 committed recordings (39 `.rcrd`, 4 `.rcrd.gz`) on ABI byte 38; only that byte changed (offset 8), as at the ABI 38 bump. Full run after: `cargo test --release` green (68 binaries), `pnpm test` 797 pass. The failures are the known L3 (plane, plane-thin) and K7 far notes, plus three page tests (headon, circuit, hard pull) that timed out under load and pass alone (4 of 4).

## 2026-12-07 (phase 26.2)

- **[decision]** `createDebugView(scene, engine, options)` is in `src/debug-view.ts` and exported as the package subpath `ribcage/three`, not from `src/index.ts`: the entry has no Three.js import by rule (Plan 012), so `three` is an optional peer dependency and the consumer notes say so. `engine` is a `World` or any `{ core, host }`.
- **[decision]** Spheres are three great circles of 12 segments in the one line mesh (36 segments), not an instanced mesh: one draw call, one buffer, no second material, and wire reads as wire. Circles 16 segments. Arrows a shaft and four barbs, head 20% of the length capped at 0.1 m. Buffers start at 4,096 segments and double on overflow (new attributes only then); updates write into them with a draw range.
- **[decision]** Colours (see the consumer notes): colliders green (dim when not flagged for craft contact); contacts red when overlapping, yellow when only within the skin, magenta craft pairs; joints cyan axis, blue arms, orange limits, pale cyan travel; sleep yellow, blue, grey by tier; islands a golden-ratio hue per ordinal; forces orange, light blue, purple; gravity pink and up green; patch tan; effects keep their own per-vertex colours.
- **[decision]** Mask 0 never calls `writeDebug`, except once on the frame the core bits go from on to off, so the core stops keeping forces. The effects category takes an `effects` option (a function returning `FxRig.debugLines`' shape) and subtracts the origin from those world coordinates. The craft page is untouched; its toggles move in 26.4.
- **[finding]** `Core.writeDebug` returns a fresh copy of the records each call, so the core wrapper allocates per frame; the adapter does not. A shared view over wasm memory could remove it if 26.3 shows a cost.
- **[evidence]** `test/debug-view.test.ts` (3 tests, pass): mask 0 makes no core call and hides the mesh; a 64-segment buffer doubles only; over 120 frames of the mech-unit recording every core category drew over 100 segments with attribute objects and arrays unchanged once settled; effects lines are shifted by the origin and keep their colours. `pnpm typecheck` and `test/debug-view-core.test.ts` pass; the package config compiles `debug-view` to `pkg`. The roadmap check for the adapter also needs the cost of 26.3, so it stays unticked and M22 stays at 33% (checks, not phase weights).
