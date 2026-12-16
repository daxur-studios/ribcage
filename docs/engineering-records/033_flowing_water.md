---
type: EngineeringRecord
title: Flowing water
description: Exploration - water that flows, pools and surges instead of one analytic sea. Lakes that drain when their wall is blown, floods that push buildings and craft, rivers, tsunamis that run up a beach. Propositions from several agents side by side, then proof-of-concept builds compared by feel. No plan yet.
timestamp: 2026-12-16T00:00:00.000Z
plans: []
tags: [water, fluid, flood, exploration, proposition]
---

# ER 033: Flowing water

Append-only. Newest section last. Each proposition is its own dated section, written by one agent. A later proposition is written before reading the earlier ones, then ends with one line on where it differs from them. A plan (Plan 033 or the next free number) is written only after the proof-of-concept builds are compared.

## 2026-12-16 — The question

- **[finding]** The ask: water that can flow. A lake high above the ground, its side blown open, the water running down into a valley and hitting buildings, trees and vehicles. Also rivers, lakes that are not flat planes, tsunamis, maybe waves breaking at a shore. Fun and real time in a game, not a realistic fluid solver. Several small proof-of-concept builds, judged by how they feel.
- **[finding]** Today's water (Plan 007) is one analytic sea: a still level plus up to four Gerstner waves, repeating exactly. It moves up and down but never moves volume: it cannot drain, pool, rise, run downhill or be pushed aside.
- **[finding]** Every reader of water goes through one function, `Water::sample(x, z, depth, step)` in `core/src/water.rs`, which returns the surface height, its normal and the flow velocity. Its readers: hull buoyancy (`core/src/hull.rs`), water drag on aero elements (`core/src/aero.rs`), splash events (`core/src/hooks.rs`), the afloat rule for sleeping (`core/src/sleep.rs`) and `rc_water_sample` for the page (`core/src/ffi.rs`). A moving water surface that answers the same question gets floating, drag, splash events and afloat sleeping with no change to those passes.
- **[finding]** Water drag already pushes against the flow velocity (today the wave's orbital velocity), with an impulse cap per element measured stable up to 100 m/s entry (Plan 007, 7.6). A river's or a flood's current would push anything with aero elements (stations, strips, plates) through code that exists.
- **[finding]** The ground is a height function plus a deform grid that contact, exhaust erosion and blasts can change (Plans 007, 022, 030, and 032 proposed). A lake wall made of ground can be breached by the crater work already planned, and water reading the ground height would see the gap.
- **[finding]** The spec (Environment: terrain, water) keeps gameplay water as height functions and puts ball (particle) water on the GPU as visuals only; gameplay-driving particle fluids are "not in version 1", with small contained places (a tank, a pond) named as a later option.
- **[question]** Whether the masonry buildings and fracture pieces (`src/masonry.ts`, `src/fracture.ts`) carry aero elements that water drag can push is not checked. If they do not, flowing water needs a per-node or per-beam drag before it can knock a building down.

## 2026-12-16 — Proposition 1 (claude-opus-5-5)

- **[proposal]** TL;DR: make water a height grid laid over the ground near the action (shallow water: each grid column holds a depth and flows to its four neighbours), simulated in the core and answering the same `sample` question the sea answers today, so everything that floats or drags already works with it. Add spray and falling-water particles on top for looks. Keep the analytic sea for open ocean far away. Try a small 3D particle fluid only as a side bet for small water (tanks, ponds). No full 3D fluid.

Options considered, in plain terms:

- **[finding]** Option A, height-grid water (shallow water). Water runs downhill, pools in hollows, surges as a travelling front, fills craters, runs up beaches and drains a lake into a valley with the same total volume. It covers the lake breach, floods, rivers, filling and emptying lakes and a tsunami's run-up. It cannot do overhangs: no curling breaking wave, no waterfall as a sheet (the column just drops a level), no water inside closed containers. Two flavours: A1 "virtual pipes" (each column pushes water through a pipe to each neighbour; simplest, keeps volume exactly, fronts a little soft) and A2 a proper shallow-water solver on a staggered grid (sharper fronts and bores, more work). Start with A1, move to A2 only if fronts feel mushy.
- **[finding]** Option A's cost, a guess to measure: a 256 by 256 grid at 1 m (65,000 columns, a small valley) needs a few multiply-adds per column per step, which should be well under 1 ms a step natively. Still or dry tiles can sleep like islands do, so a lake at rest costs close to nothing. It needs only add, subtract, multiply, divide and square root, which are bit-exact natively and in WebAssembly, so hashes hold with no new maths. Each pass reads only last step's values, so it can split by rows across threads with the same result.
- **[finding]** Option A's step limit: an explicit grid needs the step shorter than the cell size over the wave speed (flow speed plus `sqrt(g · depth)`). With 1 m cells, 10 m deep water and a 10 m/s flood that is about 1/20 s, so 1/60 s steps are fine. A 100 m deep sea at 1 m cells would need substeps, which is another reason to keep deep open ocean analytic.
- **[rejected]** Option B, levelling cells without momentum (each cell just evens out with its neighbours, as in block games). Cheapest, but water never surges: a dam break oozes instead of rushing. Kept only as a fallback if A is too costly.
- **[finding]** Option C, a 3D particle fluid (position-based fluids or SPH). Real splashes, pouring, waterfalls, crashing waves and sloshing. Nodes are already spheres, so coupling would feel natural. But a lake needs hundreds of thousands to millions of particles, and a few tens of thousands is a realistic deterministic CPU ceiling (a guess); at low counts it looks blobby. Good only for small water: a tank on a rover, a pond, a splash zone.
- **[finding]** Option D, spray and falling-water particles on top of A. Spawned where the grid's front is steep or fast or where water pours over a drop, they fly ballistically and fall back into the grid with their volume. This is what makes height-grid water stop looking like a moving blanket: the breach pouring, the front crashing, foam on fast water, a splash when a craft lands in a lake. Visual first (on the GPU, so it can differ between machines), with a light gameplay push only if it is ever needed.
- **[finding]** Option E, detail on the analytic sea (moving ripples, wakes, splash rings). Good for the look of open water and boat wakes, but it moves no volume, so it cannot flood anything. A later polish item, not an answer to the ask.
- **[rejected]** Option F, a full 3D grid fluid (FLIP or "tall cell" grids). Film-quality overturning waves, but far too heavy for deterministic CPU real time at lake scale. Named as the ceiling, not proposed.

How it fits the rest of the engine:

- **[proposal]** The sea and the grid together: the analytic sea stays for open ocean; the height grid covers the action zone (a coast, a valley, a town); at the grid's open edges the grid takes the sea's height as its boundary. A tsunami is a long wave pushed in at that boundary: it travels in, steepens in shallow water near the shore and runs up into the town. A breaking crest is faked with Option D's particles rather than simulated.
- **[proposal]** Water acting on things, first build: one-way, through `sample`. Buoyancy, drag, splash events and afloat sleeping read the grid's height, normal and velocity. The current carries rafts, debris and craft. Buildings and trees are pushed by drag on their elements, or by a new per-node drag if the open question above finds they have none.
- **[proposal]** Things acting on water, second build: the volume a hull displaces in each column is moved to the neighbouring columns each step, so a moving boat makes a bow wave and a rock dropped into a lake makes a wave that spreads.
- **[proposal]** Ground acting on water: the grid reads the ground height wherever the deform grid changes, so craters, blasts and fracture reshape where the water goes. A blasted lake wall drains on its own.
- **[proposal]** Stretch goals: (1) water eroding the ground, picking loose material up where it is fast and dropping it where it slows, through Plan 030's material table, so a breach widens as it drains, as real dam failures do; (2) node-beam walls and dams blocking the columns under their footprint, opening them when they break.
- **[question]** Round planets: a grid patch on a local tangent plane near the action (as the deform grid works today) is fine for a valley or a coast; a planet-wide ocean stays analytic. Whether that is enough is open.
- **[assumption]** Grid size against distance: 1 m cells over 256 m is one valley. A run from a mountain lake to a town 2 km away needs coarser cells (4 to 8 m), a grid that moves with the action, or coarse cells far from the camera. This is the main scaling risk.

Proof-of-concept builds, in order. Each ends in a page scene and a short narrated video, so the feel can be judged:

- **[proposal]** POC 1, dam break on a height grid. A lake in a high bowl; a blast (Plan 022's command) or a button removes the wall; the water floods a valley holding a few boxes and a raft. Built in the core with virtual pipes and one-way coupling, still tiles sleeping. See: the front travelling, water pooling, the lake emptying. Measure: ms per step at 128, 256 and 512 cells square; total volume kept to the last bit. Decides: does it feel like water?
- **[proposal]** POC 2, flood meets town. POC 1 plus masonry buildings, trees as simple node-beam poles, a rover and a raft in the valley. See: buildings pushed and broken, the raft carried, the rover rolled. Decides: is drag enough to knock buildings down, or do they need a pressure term?
- **[proposal]** POC 3, spray and waterfalls (visual only). Particles at steep fronts and drops, foam on fast water. See: the breach pouring, the front crashing. Decides: does it close the "just a height map" look?
- **[proposal]** POC 4, coast and tsunami. The sea feeds the grid at its edge; a long wave pushed in runs up a beach into POC 2's town with boats in the harbour; two-way displacement added (a dropped rock makes a wave).
- **[proposal]** POC 5, side bet: small 3D particle water (a tank sloshing on a rover, a pond hit by a crashing craft), to judge whether particles should cover the small cases the grid cannot.
- **[proposal]** POC 1 and POC 2 belong in the core rather than in a TypeScript sketch, because the point is water hitting things and every water reader is in the core. POC 3 is host-side visuals. POC 5 can start as a host-side sketch.
- **[finding]** Feel references, from memory and not checked: height-grid water drives the floods in games such as From Dust and Cities: Skylines. The recipes: virtual pipes (O'Brien and Hodgins 1995; Mei, Decaudin and Hu 2007, for erosion), height grid plus spray particles (Chentanez and Müller 2010, "Real-time simulation of large bodies of water with small scale details"), position-based fluids (Macklin and Müller 2013).
- **[question]** Recommendation pending the other propositions: build POC 1 first.
