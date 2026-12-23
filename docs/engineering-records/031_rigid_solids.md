---
type: EngineeringRecord
title: Rigid solids
description: Evidence and decisions for Plan 031 - collision shapes on rigid bodies, static and kinematic solids, static meshes, materials, layers, sensors and queries, and their cost against lattice-built parts and a rigid-body engine.
timestamp: 2026-12-13T00:00:00.000Z
plans: [/docs/plans/031_rigid_solids.md]
tags: [collision, rigid-bodies, shapes, queries, performance, api]
---

# ER 031: Rigid solids

Append-only. Newest section last.

## 2026-12-13 — Plan proposed

- **[finding]** An inventory of the consuming games' use of a separate rigid-body engine (2026-12-13): dynamic, static and kinematic bodies; box, sphere, capsule, cylinder, convex hull, mesh, heightfield and mutable compound shapes; hinge with motor and fixed joints; wheeled and tracked vehicles; a capsule character controller; ray casts; contact listeners; layer filter tables; buoyancy. None use ragdoll skeletons, six-degree, gear, pulley or path joints, rollback snapshots or double precision.
- **[finding]** Ribcage covers heightfields, compound craft, hinges and motors, wheels, contact events, buoyancy and soft bodies. It has no shape primitives, no kinematic body, no arbitrary static mesh, no ray or overlap query, no layers, no sensors and no restitution.
- **[finding]** A rigid body today collides only through its surface node spheres and beam capsules (`collide.rs`), so a rigid part costs the same contact search as a live one and its flat faces between nodes are hollow. Making a part rigid saves solve time, not collision time.
- **[finding]** `Endpoint::Riding(body, local)` in `solver.rs` already takes a contact push at any body-frame point and `push_craft_contact` solves a push-only contact between any two endpoints, so shape contacts need no new contact law.
- **[decision]** Shapes go on always-rigid segments (`SEG_NEVER_LIVE`) and on node-less solids only, never on segments that can go live. Reason: a shape has no frame on a bending lattice, and keeping them apart leaves every existing hash alone.
- **[decision]** Placed as milestone 27, weight 8, after milestone 17 (control parts), so the consuming games can move off the separate engine early. Milestone 26 stays reserved for Plan 030.
- **[decision]** Character controller, tracked vehicles and drivetrain are left to later plans; this plan stays on collision and the body kinds every other gap builds on.

## 2026-12-14 — 31.0 baseline and design check

- **[decision]** Plan 031 is active from 2026-12-14, after milestone 17 closed.
- **[result]** The lattice pile (`core/examples/solid_baseline.rs`): 200 boxes of 1 m, each eight 25 kg nodes with all 28 beams and its 20 surface features (8 node spheres, 12 edge capsules) flagged, 1,600 nodes and 5,600 beams, dropped in a 5 by 5 by 8 grid onto flat ground; fastest of three runs, release build, mean ms per step. Awake: fall (steps 1 to 60) 41.3 on 1 thread and 17.8 on 8, landing (61 to 240) 54.1 and 39.3, rest (481 to 600) 44.8 and 34.9. With sleeping on: fall 38.8 and 27.0, landing 51.6 and 50.2, rest 43.6 and 43.0. 1,096 craft pairs at the end; one hash on 1 and 8 threads (awake `904ccc10ba0d6260`, sleeping `23e7916c8c625700`). Measured on a working tree that also held another session's uncommitted core edits.
- **[finding]** The fall, with no contact at all, already costs 41 ms a step on one thread: most of a lattice crate's price is the solve of its 28 stiff beams, not its contact search. A solid removes both. The plan's target (200 awake solids under 4 ms natively) is about 11 times cheaper than this pile at rest on one thread, so the "at least 5 times cheaper" target is the weaker of the two.
- **[finding]** Sleeping did not make the pile cheaper by 8 to 10 s (43.6 against 44.8 ms on one thread): the pile had not gone to sleep by then. A pile that settles, sleeps and costs nothing is a target for solids too (decision 7: statics and sleepers cost nothing while no awake box reaches them).
- **[finding]** Decision 2's assumption, that a body slot with no member nodes fits the slot rule, fails in today's code in four places: islands take a body only through its riders (`first_rider` in `island.rs`), so a body with none is never packed or integrated; `make_rigid` sums mass only from nodes and bodies, so a node-less segment gives no mass and no body; `refresh_body` rebuilds from riders and releases a body that has none; and the sleep union-find (`sleep.rs`) remakes split groups with `make_rigid`, which would drop any mass not on nodes.
- **[decision]** Decision 2 stands with this design, built in 31.1: a segment carries its shapes' mass, centre and inertia (`seg_shape_*`) as a third term that `make_rigid` and `refresh_body` sum after the nodes and touched bodies, so a solid's mass survives every rebuild; and a body with no riders is an island of its own, ordered after every island with a node, by slot. A world with no solid has no shape mass anywhere and packs islands as today, so every hash stays.
- **[finding]** No rigid-body engine's JavaScript build is kept under the external folder, so the plan's comparison number needs a download first, which waits for a yes. 31.0 stays open for that number only.
- **[result]** Outside reference: the same pile in Jolt Physics' single-threaded WebAssembly build (npm `jolt-physics` 1.0.1, a local copy, run by `scripts/solid-pile-jolt.mjs`), one 1 m box shape per crate, 200 kg, friction 0.5, 60 Hz with one collision step, fastest of 5 runs: fall 1.45 ms, landing 1.60 ms, rest 1.24 ms a step awake; 1.56, 1.59 and 1.30 ms with sleeping allowed. The pile settles as stacks (centres 0.50 to 7.38 m) but all 200 boxes are still awake at 10 s in both settings. Noisy: measured on a machine in use, outside the queue's exclusive mode, so read it as roughly 1.2 to 1.6 ms. Against the lattice pile at rest on one thread (44.8 ms), Jolt is about 36 times cheaper, in WebAssembly, against native.
- **[decision]** The plan's 4 ms target for 200 awake solids natively stands: it is about 3 times Jolt's WebAssembly cost, a margin for our fixed iteration counts and determinism. 31.10 measures against both numbers. 31.0 done.

## 2026-12-23 — 31.1 solids exist

- **[decision]** Shapes are stored one by one with their own mass, centre and inertia, posed in the body frame like a riding node, instead of one `seg_shape_*` sum per segment. The sums `make_rigid` and `refresh_body` need are the same, and 31.2 needs each shape's pose anyway. A static solid's shapes hold world poses, its segment never gets a body, and it moves only when the ground is shifted.
- **[decision]** A segment with shapes is never left without a body: `release` makes it one of its own at once, so sleep, vessel splits and heat need no special case.
- **[decision]** Commands go in one group (a head record and its shapes), taken or refused whole. `CMD_REMOVE_SHAPES` is added to the plan's list: a solid with no node had no other way out of the world.
- **[finding]** The vessel search joins nodes by beams, so mounting nodes held together only by a shape counted as separate craft. Nodes of one shaped segment are now one piece.
- **[decision]** A hull is found by trying every plane through three points (at most 41,664 for 64 points), which gives whole polygon faces and an order fixed by the input, and is refused unless every edge is shared by exactly two faces.

## 2026-12-23 — 31.2 and 31.3 solids collide

- **[decision]** Every shape is a convex core and a radius, so one routine finds the contacts of all pairs, up to four points each. Craft, ground and other solids go into one list, solved last in each substep, so nothing after it pushes a craft back into a solid.
- **[decision]** A contact remembers its push and friction from substep to substep and step to step, and this memory is saved and hashed. Without it a 10-box stack fell within a minute.
- **[finding]** Draining overlap down to 0.01 mm fed a tall stack's rocking until it fell: each tiny rock was lifted out again. The overlap left alone is now 0.5 mm.
- **[finding]** Passes end early once nothing moves by 1e-8 m, 24 at most. A cap of 12 or fewer, or one read of the bodies per visit for push and friction together, about halves the awake cost, but then only 16 to 68 of 200 piled boxes park instead of all of them. A parked pile costs almost nothing, so the slower setting stays.
- **[result]** The 31.0 pile as solids, queue-exclusive, fastest of 3 runs, mean ms per step. Awake on 1 thread: fall 2.91, landing 7.08, rest 6.44; on 8 threads 0.76, 1.88 and 2.62; in WebAssembly 2.18, 6.23 and 6.00. With parking on, all 200 boxes park and the rest costs 0.12 on 1 thread and 0.14 in WebAssembly. At rest on 1 thread that is 7 times cheaper than the lattice pile awake (44.8). The 4 ms target is met on 8 threads and not on 1; the pass over the contacts is most of the cost. One hash on 1 and 8 threads and in WebAssembly (awake `aa2e9ffd309e0abc`, parking `51ce3dd3001055d9`).
- **[result]** A hopper and a rover land on a static box and on a hull and park; a crate rests on a craft's beams, which carry its weight within 0.1%; nodes and balls at 100 m/s do not pass a 2 cm box; crates rest on rock, on a planet and at their draught in water. A 10-box stack drifts 0.04 mm in 60 s after 10 s to settle, a five-hull pile less than a nanometre, and both park. Sliding slows by `μ g` within 0.1%. A heap of every shape ends on one hash on 1, 2 and 8 threads, and another on one hash natively and in WebAssembly.
- **[limits]** Large flat shapes meet the ground at their corners only. Solids leave no ground marks and send no contact events; blasts do not push them, and ground moved under a parked one does not wake it. Craft without collision flags pass through solids. A craft's own shapes and nodes do not collide with each other (31.7), a wheel meets a solid with its rim nodes and not its true circle (31.6), and a craft resting on a solid on a planet counts as in flight for segment sleep, though it still parks.
- **[verification]** Before the last merge of `master`: all 828 Rust tests pass; of 1,373 TypeScript tests 3 fail, none from this work: the two C4 checks object to test files edited in `724e9c2`, and the 10× flood village ends on the same other hash on `63acd97` without solids.
