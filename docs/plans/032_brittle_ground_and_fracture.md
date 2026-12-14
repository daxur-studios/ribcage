---
type: Plan
title: Brittle ground and fracture
description: Proposed - rock that fractures. A hard hit on brittle ground cuts a crater, raises a rim, weakens the rock round it and throws part of the removed rock out as rigid chunks; a solid rock or block thrown at the ground can split into shards. One deterministic shard cutter in the core, all pieces in the main world, debris through Plan 030's removed-material table.
timestamp: 2026-12-13T00:00:00.000Z
status: proposed
record: /docs/engineering-records/032_brittle_ground_and_fracture.md
tags: [ground, terrain, fracture, crater, debris]
---

# Plan 032: Brittle ground and fracture

**Status: proposed 2026-12-13. Roadmap milestone 28 (weight 6, after milestone 27). Waits for Plan 030's merge (the ground patch, its loads, erosion and the removed-material table) and for [Plan 031](/docs/plans/031_rigid_solids.md)'s convex-hull solids, which chunks and shards are made of.** Evidence and decisions in [ER 032](/docs/engineering-records/032_brittle_ground_and_fracture.md).

**TL;DR.**
- Today the ground reacts in two ways: soft ground presses down (Plan 007), and loose ground erodes (Plan 030). Rock never changes. This plan adds a third reaction, **brittle**: a hit above the rock's strength cuts a crater, raises a rim, cracks the rock round it and throws part of the removed rock out as real chunks.
- The ground stays a height patch. It is never turned into nodes and beams: a 32 m patch of rock as a lattice would cost thousands of nodes. Only the chunks that come loose become bodies.
- Solid objects (a thrown boulder, a block) split into convex shards above a threshold. The ground's chunks are cut by the same deterministic cutter, which moves from TypeScript (`src/split-solid.ts`) into the core.
- Everything lives in the **main world**: shards and chunks hit craft, the ground and each other. The town experiment's separate per-site worlds (`src/fracture.ts`) stay as they are; nothing new is built on them.
- Removed rock follows Plan 030's route: rows in the removed-material table, so a consuming game gets one debris report for exhaust and impacts alike. Chunks are a bounded share of it; the rest is fine material the game can draw as dust.

## Why this shape

| Ground | Reaction | Where |
| --- | --- | --- |
| Soft (mud, sand, snow) | pressed down, nothing lost | Plan 007, contact stamps |
| Loose (regolith, gravel) | scoured off, reported as mass | Plan 030 |
| Brittle (rock rows) | crater, rim, damage, chunks and fines | this plan |

- One ground, one patch, one per-vertex state (`compaction` and `removed` from Plan 030, `deposited` and `damage` added here in 32.3), one report. A crater in rock and a scour pit in regolith save, move and restore the same way.
- Row 0 stays **bedrock**: unbreakable, as today, so every committed recording keeps its hash. Brittle rock is a new material row with strength columns set.
- Damage links the reactions: rock with `damage` 1 behaves as rubble (a gravel row's compaction and erosion), so a second hit digs further and exhaust can scour a cracked crater floor.

## What exists today

- The deform grid (0.25 m, 32 m square) and the planet patch; only soft rows ever move (`core/src/terrain.rs`, `core/src/planet_ground.rs`).
- Plan 030: integer per-vertex load sums, `removed` depth, the 1 m tile removed-material table and its restore commands. Plan 030 shipped without `deposited` and `damage` (its 30.2 and 30.3 landed before the amendment that would have added them), so 32.3 adds both.
- Impacts: `EVENT_IMPACT` and the impact table carry a craft-against-ground hit with its summed normal impulse (Plan 024, 24.1).
- Fracture experiment, uncommitted at the time of writing: a convex cutter in TypeScript (`src/split-solid.ts`, plain JavaScript floats), local worlds per damaged building site with their own flat floor (`src/fracture.ts`), convex-solid contacts in the core for those sites (`core/src/fracture/contacts.rs`), a support graph (`core/src/fracture.rs`) and a masonry scene whose stones are 8-corner rigid segments (`src/masonry.ts`).
- Rigid segments of nodes (Plan 005): a shard can be its corner nodes in one `SEG_NEVER_LIVE` segment, as the experiment already does. Such a shard has hollow faces and pays for a contact feature per corner.
- [Plan 031](/docs/plans/031_rigid_solids.md) (proposed the same day): convex-hull shapes on always-rigid bodies, solid faces, one contact feature each, colliding with nodes, beams, ground and each other. **Chunks and shards in this plan are Plan 031 convex-hull solids**, built from the cutter's output. If Plan 031 is not there yet when 32.2 starts, 32.2 uses corner-node segments and records the swap as a later step.

## Design

### Brittle material

A new command sets the brittle columns of a material row (1 to 7; row 0 is bedrock and never fractures):
- compressive strength `Y` (Pa): the hit's pressure must pass it before anything breaks;
- specific crater energy `e_c` (J/m³): energy per cubic metre of crater, so crater volume `V = η · E / e_c` for the share `η` of the impact's energy that goes into the ground (strength-regime scaling; the law and starting numbers are fixed in 32.0 from a stated source);
- chunk share (0 to 1) and largest-chunk size (m): how much of `V` comes out as bodies, and how big;
- density (kg/m³);
- the rubble row (the row a vertex behaves as at `damage` 1).

A row never given brittle columns behaves as today.

### The impact

After the solve, in the ground pass Plan 030 already orders: for each ground contact on a brittle vertex this step, the core takes its normal impulse and closing speed (from the contact solve the impact table already sums), turns them into an energy and a contact pressure, and adds them to the vertex as **integers**, like Plan 030's loads, so the order of contacts never matters. A vertex whose summed pressure is above `Y · (1 − damage)` breaks.

### The crater

Each connected group of broken vertices is one crater for this step, centred at its energy-weighted point. Its shape is a fixed bowl (depth to radius ratio from 32.0), sized from `V`:
- `removed` grows inside the bowl, capped per step like erosion;
- `deposited` grows in a ring outside it (the rim), from a fixed share of `V`;
- `damage` rises inside and fades over about one crater radius beyond the rim;
- vertices touching bedrock or a pad stop at it.

### Chunks and fines

- The chunk share of `V` becomes up to `N` chunks (a per-world cap, 32.4), cut from a block the crater's size with the core cutter, seeded from the crater's integer position and step, launched along the crater wall's normal at a speed from the crater law. Each chunk is a convex-hull solid (Plan 031) with mass and inertia from its volume and density, so momentum is kept within the stated share of `E`.
- The rest is fines: a row in the removed-material table (mass, place, throw), exactly like erosion. The table therefore covers every way material leaves the ground.
- Chunks that land and sleep for a stated time on the patch are folded back into `deposited` (their volume spread over the vertices under them) and removed as bodies. That bounds the body count over a long session and leaves rubble heaps where they settled.

### Solid objects that split

A rigid segment marked breakable (a boulder, a block) splits when one step's impulse on it passes its threshold: the core cutter cuts its convex shape into `n` shards round the hit point; the shards replace it as convex-hull solids (Plan 031) with its velocity, its spin and its mass split by volume. The cut is seeded from integers only, so it gives the same shards on every thread count and in WebAssembly. Craft keep breaking along their beams as today; splitting is for solid volumes only.

### Determinism

The cutter uses only `+ − × ÷` and `sqrt` on f64 in a fixed order, and seeds from integer data. Energy and pressure sums per vertex are integers. Chunk spawning runs in ascending crater order. Same bits on 1, 2 and 8 threads and in WebAssembly, like everything else. A world with no brittle row and no breakable segment hashes as before.

## Phases and acceptance

- [ ] **32.0 Numbers and impact data** (no core change). Build with: Opus.
  Pick the crater law and its source (strength-regime scaling), the bowl shape, rim share and starting rock numbers, written into the ER with their sources. Measure what one ground contact already knows at the end of a step (impulse, closing speed, footprint) on the hopper's hard landing and a 500 kg block dropped from 20 m on rock, and say whether that is enough to size a crater or what must be added.
  Done when: the law, its numbers and the impact data are stated, with a test plan for each band.

- [ ] **32.1 The cutter in the core.** Build with: Opus.
  Port the convex cutter into the core (`core/src/shard.rs`) with deterministic maths and integer seeds; volume and centroid per shard; the TypeScript experiment keeps its own copy until its owner moves it.
  **Test:** shards of a box and of an irregular convex solid fill it (volumes sum to it within 1e-12 m³, no shard inverted); the same seed gives the same bits natively on 1, 2 and 8 threads and in WebAssembly; a cut never yields a shard below a stated minimum size.
  Done when: one cutter, the same shards everywhere.

- [ ] **32.2 Solid objects that split, in the main world.** Build with: Opus for the split and momentum; Sonnet for the scenes. Needs Plan 031's convex hulls (or corner-node segments as a stated stopgap).
  A breakable flag on a solid, its threshold, the split above it, shards as rigid segments that keep momentum and angular momentum within stated bounds. Shards collide with the ground, craft and each other through the existing contacts.
  **Test:** a 500 kg boulder dropped from 20 m on bedrock splits above the threshold and does not split below it; total momentum just after the split equals just before within a stated bound; shards come to rest on the ground with no node below it; same hash on 1, 2 and 8 threads and in WebAssembly; a world without the flag hashes as before.
  Done when: a thrown rock can break on the ground in the main world.

- [ ] **32.3 Brittle ground.** Build with: Opus.
  The patch's `deposited` and `damage` channels with their reads and restore commands, shaped like `removed` and saved only once relief has happened (one ABI and save bump); the brittle columns and their command, integer impact sums per vertex, the crater, rim and damage writes, rubble behaviour at full damage, fines rows in the removed-material table, the event and wake rules shared with Plan 030.
  **Test:** a hit below strength changes nothing; above it, the crater volume is inside its 32.0 band and the rim holds its share; contacts in three orders give bit-identical ground; a second hit in the same place digs deeper than the first; exhaust scours the cracked floor and not the intact rock; bedrock and a pad never change; table mass equals removed volume times density; every committed recording replays to its hash; a patch with no relief saves and hashes as before, and a cratered patch saves, moves and restores bit for bit.
  Done when: rock cracks and craters by stated numbers in any order.

- [ ] **32.4 Chunks and their budget.** Build with: Opus for the launch and fold-back; Sonnet for the cost sweep.
  Chunks cut and launched from each crater, the per-world cap, the fold-back of settled chunks into `deposited`.
  **Test:** chunk mass plus fines mass equals removed mass; the chunk count never passes the cap; settled chunks fold back and leave the ground height they covered within one grid step; cost of the worst stated scene (a hopper crash on rock) native and in WebAssembly against a stated budget; same hash everywhere.
  Done when: craters throw real rocks at a bounded cost.

- [ ] **32.5 The three scenes, headless.** Build with: Sonnet.
  `src/brittle-scenes.ts`: a boulder dropped on rock beside the same drop on regolith; the hopper crash-landing on rock; a rover driven into a rock outcrop at 15 m/s. Each states its crater, chunk and broken-beam bands.
  **Test:** each scene inside its bands, same hash on replay and in WebAssembly.
  Done when: the three proofs of concept pass headless.

- [ ] **32.6 Page and narrated video.** Build with: Sonnet.
  A "Rock and craters" page with the three scenes, the patch drawn from the changed rectangle, chunks as rigid pieces and fines as dust. Narrated video (local Kokoro, one clip per segment), kept local.
  Done when: seen on the page with a narrated video.

## Not in this plan

- Fracturing a whole cliff or overhang: the patch is a height field, so it cannot hold an overhang or a cave. A volume ground (voxels or a signed distance field) would be its own plan, only if a scene needs it.
- Buildings and the town experiment's support graph, fire and per-site worlds. They stay with their own work; this plan only takes the cutter.
- Cracks drawn as lines on the ground. `damage` can drive a texture on the page; that is the visual layer's choice.
- Explosions as a source of craters (Plan 022): once both exist, a blast becomes one more impact source for 32.3. Plan 022's *Destruction together* rules (2026-12-14) say how blasts reach this plan's work: a breakable solid (32.2) counts a blast's impulse toward its split threshold like a contact impulse, and a blast crater's rim uses 32.3's `deposited` channel.

## Roadmap

Proposed as a new milestone once its weight is set with the owner: four checks (a rock splits on the ground in the main world; rock craters, with a rim and damage, by stated numbers in any order; chunks at a bounded cost; seen on its page with a narrated video). Until then the roadmap's weights and percentages do not change.
