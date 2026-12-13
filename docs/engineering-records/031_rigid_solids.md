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
