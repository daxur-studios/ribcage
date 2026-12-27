---
type: Plan
title: Rigid solids
description: Proposed - collision shapes (sphere, box, capsule, convex hull) on rigid bodies, static and kinematic solids, static triangle-mesh levels, per-shape friction and restitution, layers, sensors and ray and overlap queries, all colliding two ways with the soft node-beam craft, so a game can make the parts that never bend cheap and replace a separate rigid-body engine.
timestamp: 2026-12-13T00:00:00.000Z
status: active
record: /docs/engineering-records/031_rigid_solids.md
tags: [collision, rigid-bodies, shapes, queries, performance, api]
---

# Plan 031: Rigid solids

**Status: active from 2026-12-14 (proposed 2026-12-13), milestone 27 (weight 8), placed after milestone 17. Phases 31.0 through 31.4 and 31.7 have implementations. The 31.4 terrain build is under review.** Evidence and decisions in [ER 031](/docs/engineering-records/031_rigid_solids.md).

**TL;DR.**
- Ribcage already mixes rigid and soft in one craft: segments go rigid, merge into one body, and live beams push and pull on it through riding nodes (Plan 005). An always-rigid segment exists (`SEG_NEVER_LIVE`).
- What it lacks is a cheap collision surface for the rigid part. A rigid body still collides only through the spheres on its surface nodes and the capsules on its surface beams. A flat face between corner nodes has no surface, and a solid rock or a ship deck has to be meshed into many nodes, each of which costs contact search every step.
- This plan gives rigid bodies **shapes**: sphere, box, capsule and convex hull, plus a static triangle mesh for levels. A body with shapes is a **solid**. Solids are dynamic, static or kinematic. They collide with node spheres, beam capsules, ground, water and each other, through the existing riding endpoint, so a soft wing bolted to a box fuselage still flexes, breaks and collides as before.
- Per-shape friction and restitution, collision layers, sensors, and ray and overlap queries come with it, because games coming from a separate rigid-body engine rely on them.
- Not here: a capsule character controller, tracked vehicles and an engine and gearbox model (each a later plan), and shapes on segments that can go live (a shape stays on an always-rigid segment).

## Why

- **Speed.** A box made of eight nodes and its surface beams costs at least twenty contact features, and still has hollow faces. One box shape costs one feature and is solid. Scenery, props, platforms and debris that never need to bend should cost close to what a rigid-body engine charges.
- **Replacing a rigid-body engine in consuming games.** Their use, from a 2026-12-13 inventory: dynamic, static and kinematic bodies; box, sphere, capsule, cylinder, convex hull, mesh and heightfield shapes; compound bodies; ray casts for legs and landing pads; contact events; layer filter tables; buoyancy. Ribcage already has heightfields, compound craft, contact events and buoyancy. This plan adds the rest, except cylinders, which are convex hulls here.
- **Mixing, which a rigid-body engine does badly.** Rigid, soft, rigid chains in one craft are Ribcage's own strength. The shapes must keep it: a solid joined to live beams moves them and is moved by them, and the joint between them can break.

## What exists today

- `core/src/body.rs`: a body per slot with centre, rotation, linear and angular velocity, mass and full inertia; nodes ride it at body-frame offsets; integration with the Cayley map; spin clamp.
- `core/src/solver.rs`: `Endpoint::Riding(body, local)` takes a contact push at any body-frame point, `Endpoint::Fixed` is static ground, and `push_craft_contact` solves a push-only contact between two endpoints with friction and a recovery cap.
- `core/src/collide.rs`: surface flags (node spheres, beam capsules), one coarse capsule per part, a three-level deterministic search (vessel boxes swept on x, coarse capsules, sorted cell keys) that keeps exactly the pairs a brute-force test keeps, `pair_allowed` rules, ghosting for spawned overlap, contact began and ended events.
- `core/src/segment.rs`: `SEG_NEVER_LIVE`, a segment that is rigid as soon as bodies exist and never goes live.
- Ground: heightfield terrain with materials, planet ground and planet mesh windows (radial, at most 32 windows of 16k triangles), Gerstner water with per-triangle buoyancy.
- Friction: per ground material; one global coefficient for craft contacts (`CMD_SET_CONTACT`). No restitution anywhere.
- No ray or overlap query, no layers, no sensors, no kinematic body.

## Decisions (proposed, each logged in ER 031)

1. **A shape belongs to a rigid body, never to a node set that can go live.** Shapes attach to an always-rigid segment (`SEG_NEVER_LIVE`) and ride its body like a node does. A segment that switches between live and rigid keeps colliding through its nodes and beams as today. Reason: a shape on a bending lattice has no single frame, and keeping the two worlds apart keeps every existing hash.
2. **A solid can be made with no nodes.** `CMD_ADD_SOLID` makes an always-rigid segment and its body straight from shapes, with mass and inertia from shape volume and density (or given), so a crate or a rock costs no nodes. Nodes added to the segment later ride it and are where beams attach (the fuselage and wing case). **[assumption]** a body slot with zero member nodes fits the slot rule (numbered by its segment); checked in 31.1.
3. **Three motion kinds.** Dynamic (the existing body). Static: infinite mass, never moved, never in an island, an `Endpoint::Fixed` with a shape. Kinematic: infinite mass, moved by the game through a target velocity and spin each step (`CMD_SET_KINEMATIC`), seen by contacts as moving ground whose surface velocity carries friction, so a parked rover rides a moving deck.
4. **Contacts reuse the craft contact solve.** A node or beam against a shape, and a shape against a shape, become contacts between two endpoints (`Node`, `Point`, `Riding` or `Fixed`) through `push_craft_contact`, with up to four points per shape pair. One contact law, one recovery cap, one friction rule for everything.
5. **Narrow phase is deterministic and fixed-cost.** Analytic tests for sphere, capsule and box pairs and for node spheres and beam capsules against them. Convex hulls (at most 64 vertices and 64 faces **[assumption]**) use SAT with face clipping for manifolds, and a fixed-iteration GJK only for the distance from a sphere or capsule to a hull. Every loop has a fixed count or a fixed order; the core's own maths only.
6. **Static meshes are one world collider kind.** A triangle mesh with a deterministic bounding-volume tree built once when sent, active-edge flags so things slide over shared edges, against node spheres, beam capsules and convex shapes. It takes no dents (the terrain does). It lifts the radial, single-valued limit of planet mesh windows for level geometry.
7. **Broadphase.** A dynamic or kinematic solid joins the vessel box sweep as its own vessel (or as part of the craft it is welded to); its shapes are features with their own boxes in the cell-key level. Statics go in one static tree, built when sent, queried by each awake vessel's box. A world with no solids runs the search exactly as today.
8. **Materials.** Each shape has friction and restitution. Pairs combine friction by geometric mean and restitution by maximum. Node and beam features keep the global craft coefficient and restitution 0. Restitution applies only above a closing speed of 1 m/s **[assumption]**, so resting contacts do not bounce or jitter.
9. **Layers and sensors.** Each shape, and each part's collide flags, carry a 32-bit layer and a 32-bit mask; a pair collides when each side's layer is in the other's mask. Default: layer 1, mask all, so nothing changes until set. A sensor shape makes no contact and sends overlap began and ended events.
10. **Queries run on the last stepped state and change nothing.** Ray cast (closest hit, or all hits up to a cap) and overlap (sphere, box, capsule) against solids, static meshes, craft surface features, terrain, planet ground and water, filtered by layer mask. Results name the body, shape, vessel, node or beam and give point, normal and distance. Called between steps from the host; never in the hash.
11. **Determinism, hash and saves as always.** Shape state enters the hash and the save only once a solid exists, so every committed recording replays to its hash. One ABI bump and one package minor version per phase that changes the layout.

## Phases and acceptance

- [x] **31.0 Baseline and design check** (no core change). Re-read this plan against the code. Measure the cost of a pile of 200 lattice-built boxes falling on terrain, as built today, and the same scene in the local copy of the JavaScript build of a rigid-body engine kept under the external folder (no download). Write both numbers and the plan's targets in the ER. Settle decision 2 (zero-node slots) by reading `body.rs` and `sleep.rs`.
- [x] **31.1 Solids exist.** Commands to add a solid with shapes (sphere, box, capsule, convex hull) and a density or mass, and to add shapes to an always-rigid segment; static and dynamic kinds; mass and inertia from shapes; the hash and save codec; ABI bump. Test: a solid falls and spins with momentum and energy kept, a static one never moves, a world with no solid hashes as before.
- [x] **31.2 Craft against solids.** Node spheres and beam capsules against every shape, and solids against terrain, planet ground and water (buoyancy from the shape's volume below the surface). Broadphase as decision 7. Test: a rover and a hopper land on a static box and a hull and park; a dynamic crate lands on a craft and the craft's beams take the load; a fast node does not pass through a thin box at 100 m/s.
- [x] **31.3 Solid against solid.** Pairs of sphere, capsule, box and hull with up to four contact points. Test: a 10-box stack and a 5-hull pile stand for 60 s with drift under 1 mm and then sleep; box-on-box sliding matches `μ g` deceleration within 5%; same hash on 1, 2 and 8 threads and in WebAssembly.
- [x] **31.4 Static meshes.** The triangle-mesh collider, its tree, active edges, against nodes, beams and shapes. Test: a level with a ramp, a tunnel and an overhang; a rover drives through the tunnel; a box slides across the mesh's internal edges with no bump above 1 mm. Verified on flat and planetary ground. The [first consumer path](../research/consumer-api.md#3d-ground-replacement) uses one bounded static site. See ER 031 for the limits and release checks.
- [ ] **31.5 Materials.** Per-shape friction and restitution and the combine rules. Test: a ball dropped from 1 m on a restitution-0.8 floor rebounds to 0.64 m within 5% and comes to rest; a resting stack does not bounce.
- [ ] **31.6 Kinematic solids and wheels on solids.** `CMD_SET_KINEMATIC`, surface velocity in friction, and the wheel unit's true-circle contact against solid and mesh surfaces, not only the ground. Test: a deck moving at 5 m/s and turning carries a parked rover and a landed hopper with slip under 1 cm over 30 s; a rover drives up a ramp onto a moving deck.
- [x] **31.7 Mixed craft.** The part contract gains an always-rigid part with shapes (a hull fuselage), the craft file stores it, and the self-collision rules (Plan 016) cover shapes. Test: a plane with a hull fuselage and live wings flies the existing circuit; a rigid, soft, rigid chain hangs and swings; the plane crashes into a static rock, a wing tears off and the fuselage bounces off it; the craft's cost against the all-lattice plane is written in the ER. Done, with two differences: the fuselage glances off the rock and does not spring back until 31.5 gives contacts restitution, and inside its own craft a solid part still collides by its nodes and beams.
- [ ] **31.8 Layers, sensors and queries.** Decisions 9 and 10, through the command buffer and the TypeScript host. Test: layer pairs filter both ways; a sensor sends began and ended once per overlap; a ray hits the nearest of a solid, a craft beam, terrain and water in the right order; queries leave the hash unchanged.
- [ ] **31.9 Host, package and guide.** `CommandBatch` and `World` methods, the debug view draws shapes, a "Coming from a rigid-body engine" section in the consumer guide mapping its common calls (body kinds, shapes, ray cast, contact listener, layer tables, buoyancy) to Ribcage's, package version.
- [ ] **31.10 Cost and determinism.** 200 dynamic boxes and hulls awake on terrain and a mesh, natively and in WebAssembly, against 31.0's lattice pile and the external engine's number; 1,000 statics with 16 awake craft. One hash on 1, 2 and 8 threads and in WebAssembly for every scene in this plan.
- [ ] **31.11 The Solids page and video.** A demo page with the stack, the mesh level, the moving deck with a rover and a hopper, the mixed plane crashing into a rock, a spinning wheel on a motor hinge with pegs and a clapper, and a ray-cast probe. A narrated video kept local. Tick the roadmap checks.

## Targets [assumption, set against 31.0's numbers]

- 200 awake dynamic box and hull solids at rest contact on terrain: under 4 ms a step natively and 6 ms in WebAssembly.
- At least 5 times cheaper than the same pile built from lattice boxes.
- Within 3 times the external rigid-body engine on the same pile in WebAssembly.
- Static solids cost nothing while no awake vessel's box reaches them.

## Out of scope (later plans)

- A capsule character controller with stairs and slopes, beside the physical walkers of Plan 028.
- Tracked vehicles, an engine, gearbox and differential model, anti-roll bars.
- Shapes that follow a bending segment, compound shapes that deform, and continuous collision for solids beyond the velocity-grown margin.
- Ball and cone-twist, six-degree, gear, pulley and path joints between solids (hinge, slider, lock and weld through riding nodes keep working).
