---
type: Index
title: Plans
description: Forward-looking plans for this repository.
---

# Plans

<!-- ae-managed:start id="plans-index" sha256="88247ae6f509154fc990f66305c731b0652f1ef3f3ee8a91e017ccefaf02a0d7" -->
| Plan | Status | Description |
| --- | --- | --- |
| [Bootstrap ribcage](/docs/plans/001_bootstrap.md) | active | [ER](/docs/engineering-records/001_bootstrap.md) — Repository setup and the milestone order from the design spec. |
| [2D bridge builder](/docs/plans/002_bridge_builder.md) | active | [ER](/docs/engineering-records/002_bridge_builder.md) — Milestone 2 - the core in the browser as WebAssembly, and a small bridge editor on top of it. |
| [3D on terrain](/docs/plans/003_terrain_3d.md) | active | [ER](/docs/engineering-records/003_terrain_3d.md) — Milestone 3 - height-map terrain with friction in the core, a tower and a bridge that stand and collapse on it, drawn in Three.js with meshes skinned to the nodes. |
| [Parts and assembly](/docs/plans/004_parts_and_assembly.md) | active | [ER](/docs/engineering-records/004_parts_and_assembly.md) — Milestone 4 - tank, truss, landing leg, engine and pod generated from parameters, joined at attachment rings into a craft saved as a craft file, engines with thrust, and a hard landing on rough terrain that snaps a leg (the first playable slice). |
| [Rigid by default](/docs/plans/005_rigid_by_default.md) | done | [ER](/docs/engineering-records/005_rigid_by_default.md) — Milestone 5 - nodes that ride on rigid bodies, the engine and pod made rigid, hinges, limits, servos and rotors, segments that sleep when barely loaded and wake under load with momentum kept, merging into one body, and a craft that splits into vessels. |
| [Aerodynamics](/docs/plans/006_aerodynamics.md) | active | [ER](/docs/engineering-records/006_aerodynamics.md) — Milestone 6 - parts declare aero elements (wing strips, body stations, plates) tied to nodes with an automatic body station for anything undeclared, lift and drag per element in the core through an environment-force channel, a craft in flight that never sleeps, a simple plane that flies and is steered, and a wing that flexes and snaps in a hard turn. |
| [Ground and water](/docs/plans/007_ground_and_water.md) | active | [ER](/docs/engineering-records/007_ground_and_water.md) — Milestone 7 - rock, sand, mud and snow as surface types with compliant contact and a bearing strength, a deformable height grid that keeps ruts and craters, Gerstner waves, buoyancy per hull triangle, water drag through the aero element functions with water's density and a bounded rate, an afloat rule for sleeping, and compartments that flood when their hull breaks. |
| [Collision and threads](/docs/plans/008_collision_and_threads.md) | active | [ER](/docs/engineering-records/008_collision_and_threads.md) — Milestone 8 - islands solved on worker threads with the same bits as one thread, a fixed-order merge of everything islands write, surface flags and coarse shapes from the generators, a deterministic three-level contact search, push-only craft-against-craft contacts through the one distance function, islands joined by contact, spawning and docking that never fling parts apart, and a performance budget the benchmark must meet. |
| [Visual layer](/docs/plans/009_visual_layer.md) | active | [ER](/docs/engineering-records/009_visual_layer.md) — Milestone 9 - a visual-only layer on top of the core's reads: meshes that tear along seams with particles over the gap, small wreckage handed to GPU debris, and ball-water splashes, wakes and dust that react to the craft, with a hard wall between it and the core's state. |
| [Mesh separation verification](/docs/plans/010_mesh_separation_verification.md) | active | [ER](/docs/engineering-records/010_mesh_separation_verification.md) — A controlled, closed-form test family (bars and slabs cut and pulled apart) with invariants measured on what the shader draws, so a face stretched across the gap between separated pieces is reproduced, measured and caught by a test before any renderer fix. |
| [UI cleanup and the growth video](/docs/plans/011_ui_cleanup_and_growth_video.md) | active | [ER](/docs/engineering-records/011_ui_cleanup_and_growth_video.md) — Milestone 10 - one home page, one navigation bar and stylesheet on every page, plain titles and status lines, a craft page toolbar cut to a scene picker and menus, then one narrated video of how the library grew from milestone 0 to 9. |
| [Installable package](/docs/plans/012_installable_package.md) | planned | [ER](/docs/engineering-records/012_installable_package.md) — A real package entry, the wasm shipped inside, a packed tarball a consuming game installs, and a check that it loads in an Angular app including the worker. |
<!-- ae-managed:end -->
