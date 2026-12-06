---
type: Plan
title: Debug view
description: Milestone 22 - one well-defined, game-facing debug view that draws what the physics sees (colliders, contacts, joints, sleep, islands, forces, gravity, ground patch) in Three.js, switched per category, free when off, never changing the hash, shown on its own page with a narrated video.
timestamp: 2026-12-06T12:00:00.000Z
status: planned
record: /docs/engineering-records/026_debug_view.md
tags: [milestone-22, debug, rendering, api, three]
---

# Plan 026: Debug view

**TL;DR.** A consuming game must be able to switch on a picture of what the physics sees, per category, as easily as it turns on any other Three.js layer. Today there is only page wiring:
- **What exists:** the craft page's stress colours, contact arrows and "effects debug" lines (`FxRig.debugLines`, `Stage.drawFxDebug`).
- **What is missing:** a game-facing API, any way to see colliders, joints, sleep or forces, a switch per category, and a stated cost.

The plan adds:
- **A core writer** that fills one reused buffer of tagged primitives for the categories in a bitmask.
- **A small TypeScript adapter** that draws the buffer in Three.js with one line mesh and one instanced sphere mesh.

Debug output only reads state, so the hash is the same with it on or off. With the mask at 0 nothing is written or drawn.

Roadmap milestone 22. Owner decision 2026-12-06: its own milestone, worked straight after milestone 20, so the Tiny planet page and every later milestone can use it.

## Design

- **The core writes only what the host cannot see.** It writes collider spheres and wheel circles at their real contact radius, contact points with normal and depth, joint frames and limits, the sleep tier per vessel (awake, rigid sleep, parked), island membership, forces per node or body (thrust, aero, buoyancy, gravity), the gravity and up arrow, and the ground patch outline.
  - The host already reads beams, stress, joint angles and positions; the adapter draws those from today's reads.
- **One call per frame:** `rc_write_debug(mask, ox, oy, oz) -> count`. It takes a render origin like `rc_write_render`. The buffer is f32, relative to the origin, in a fixed record layout:
  - kind (line, sphere, circle, arrow);
  - category;
  - two points or a centre and a radius;
  - a scalar for colour.

  The buffer grows only when a scene grows and is reused frame to frame.
- **Categories** are a bitmask with stable numbers: an ABI change adds categories and never renumbers old ones.
- **Arrows:** force arrows have a stated scale (metres per kN). Their length is capped so a huge impulse stays readable.
- **TypeScript:** `createDebugView(scene, engine)` returns `{ setMask, update(origin), dispose }`.
  - One `LineSegments` and one `InstancedMesh` of spheres, with a colour table per category.
  - Buffers are sized at creation and doubled on overflow. Nothing is allocated per frame.
  - With the mask at 0, the meshes are hidden and `rc_write_debug` is not called.
- **Threads:** the writer runs on the main core after the step, never inside island solves, so it never touches thread-count equality.
- **Effects debug** (`FxRig.debugLines`) joins the same adapter as a host-side category, so a game has one switch board.

## Phases and acceptance

- [ ] **26.1 Core writer** (weight 30, **Opus**).
  - `rc_write_debug`, the record layout and the category bits.
  - ABI bump, and the `wire.rs` reply test covers the layout.
  - *Observable:*
    - A unit test per category reads known primitives from a stated scene.
    - The hash is unchanged with every mask, on 1, 2 and 8 threads and in WebAssembly.
    - With the mask at 0, step time is within noise of no call.
- [ ] **26.2 Three.js adapter and API** (weight 25, **Sonnet**).
  - `createDebugView` as above, exported from the package, with the effects lines folded in.
  - *Observable:*
    - Typecheck passes.
    - A test confirms nothing is allocated per frame after warm-up.
    - The consumer notes document every category, its colour and an example.
- [ ] **26.3 Cost** (weight 15, **Sonnet**). Median of 5 through the test queue.
  - *Observable:*
    - With the mask at 0, the cost is within run noise.
    - With every category on, B3's 16 craft add under 1 ms per frame natively and under 2 ms in the browser, write and upload included. Any miss is stated with its cause.
- [ ] **26.4 Debug page and video** (weight 30, **Sonnet**; re-records and ticks **Haiku**).
  - A "Debug view" page with a checkbox per category over these scenes:
    - the hopper landing;
    - two craft colliding;
    - the rover on soft ground;
    - a raft;
    - the parked Tiny planet craft, if 20.8 is done.
  - The craft page's own toggles move onto the adapter.
  - *Observable:*
    - The page in a headless browser ends on Node's hash with every category on.
    - A narrated video kept local, with audio checked.
    - The roadmap's checks are ticked.

Weights add up to 100. Tick a phase only when its observable is seen.

## Open questions

1. **Solid or wire colliders?** Default: wire circles and spheres, which are cheaper and do not hide the craft.
2. **Picking (click a node to see its numbers)?** Default: not in this milestone. The record layout keeps an index per primitive, so picking can be added later without an ABI change.

## Rules this plan keeps

- Debug output never changes the simulation. The hash is the same with any mask.
- No rendering code in `core/`. The core writes numbers; Three.js lives in the adapter.
- Off costs nothing. On has a stated, measured budget.
