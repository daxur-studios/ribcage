---
type: EngineeringRecord
title: Round planets
description: Evidence and decisions for Plan 020 - gravity toward a planet centre, round ground, sleep on a sphere, round water and air.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/020_round_planets.md]
tags: [milestone-20, gravity, planets, sleep, ground, water, air]
---

# ER 020: Round planets

Append-only. Newest section last.

## 2026-12-05

- **[finding]** `gravity_at(_pos)` is a free function with no access to the world, so it cannot read a planet. A planet has to reach it through the island settings, and through `wire.rs`'s task bytes for pool workers.
- **[finding]** The ground is looked up by `(x, z)` in `contact.rs`, `sleep.rs` and `wheel.rs`. Rigid bodies take gravity at their centre (`body.rs`), which on a 100 m planet is off by about 3° and 10% across a 10 m craft.
- **[finding]** `CMD_SET_MOVE` plus `CMD_MOVE_VESSEL` already rotate a vessel, so the host can stand a craft on any point of a sphere with no new command.
- **[decision]** Brief written by Opus on Plan 019's default (Q2) after the owner asked to plan everything possible now: [round-planets design brief](/docs/research/round-planets-design-brief.md). The decisions are:
  - D1: local origin, with the planet centre as a world point.
  - D2: inverse-square gravity by `CMD_SET_PLANET`, flat bits unchanged.
  - D3: rigid-body gravity summed over the riders.
  - D4: no new sleep rule.
  - D5: a cube sphere of radial heights with gnomonic face coordinates, plus a fine patch.
  - D6 and D7: round still sea and altitude-based air.
  - D9: radii 100 m to 1,000 km, with a 250 m page planet.

  Plan 020 is drafted from the brief.
- **[decision]** External review taken (brief, "Review changes"): curved radial surface, parked tier with joints, no sleep ungrounded on a planet, three-axis shift, south-pole fix, seam overhang and corner ownership, buoyancy per compartment, one active site. Phases reordered: sleep proven on an exact sphere (20.3) before ground height (20.4); `wire.rs`, thread and WebAssembly checks move into 20.1. The review's cost figures are estimates, measured in 20.7.

- **[result]** Phase 20.1 done (ABI 36): `Planet` and `CMD_SET_PLANET` (refuses a radius not above zero, negative gravity or sea, a value not finite); gravity per node by `planet::gravity_at` from the island settings, packed by `wire.rs`; body gravity summed over the riders at the step's start (D3); energy `−μ m / r`; estimator gravity per node; `CMD_SHIFT_GROUND` moves the centre on three axes in 1,024 m steps; `set_move` takes exactly π. Measured (`core/tests/planet.rs`), at 100 m, 10 km and 1,000 km: the fall from 10 m matches a replica of the scheme bit for bit and crosses the surface 0.505 substeps (2.1 ms) before the analytic time; the orbit radius stays within 5.7e-4, 6.5e-5 and 6.5e-6 over 10 orbits; over 10 minutes the energy stays in a band of 1.3e-6, 1.7e-8 and 2.8e-9 relative with no drift. R3 (the milestone 5 sleep scene on a 100 m planet) passes every switch check. A mast moved to the south pole by a rotation of π stands with up·out = 1 − 1e-15. The falling-planet scene gives `0xd4e7_7340_3c89_bf40` on 1, 2 and 8 threads, from packed copies and in WebAssembly. Every recorded hash unchanged.
- **[decision]** "Fall time within 1e-6 of analytic" replaced by: the path matches an independent replica of the engine's scheme to 1e-9, and the crossing is within one substep of the analytic time. Semi-implicit Euler at a fixed step is about half a substep off the continuous fall by construction, 1.4e-3 relative for a 10 m drop, so 1e-6 is not reachable by any fixed-step scheme.
- **[decision]** Composed rotations are normalised only with a planet set, so every flat teleport hash stays as recorded. Water (`water.rs`) and hulls (`hull.rs`) still read flat gravity; phase 20.2 changes them.
- **[finding]** The node speed clamp (`DEFAULT_MAX_SPEED`, 1,000 m/s) is below orbital speed on the 1,000 km planet (3,132 m/s); the orbit tests raise `max_speed`. A planet's clamp should follow its orbital speed (milestone 19 or 20.7).
- **[finding]** The three orbit runs take about 25 s of the debug `cargo test` (1.2 million steps at 1,000 km); kept, since 10 orbits are the check.
- **[result]** ABI 36 changed only the version field of the 39 committed `.rcrd` fixtures. They were patched in place (header word 35 to 36, nothing else). Every fixture test then re-records the committed bytes and replays to its hash, which proves R1. The 15.7 refusal test now refuses 1.001 π, because exactly π is accepted. Full run: `cargo test` is green. `pnpm test` fails only on known tests: the L3 plane misses, the K7 far todo rows, and the effects timing test under load. The self-collision page test timed out under load and passes alone.

- **[result]** Phase 20.2 done: `planet::up_at`, `altitude`, `down_gravity` (`|g|` along the local down) and `lift` (a point moved along the local up). With no planet they are `+y`, `p.y`, `−FLAT_GRAVITY.y` and `(x, y + h, z)`, bit for bit (unit test). Moved to them: hull buoyancy (one `|g|` per compartment at its area-weighted centroid, D6; a triangle with no compartment takes its own centroid), the flood rate and opening depth, the afloat test, the wetted fraction and water-drag depth, air density (the altitude of the element's weighted position, D7), and the wheel stamp offset. With a planet, a vessel not grounded is in flight whatever the dynamic pressure (D4). Measured (`core/tests/planet.rs`): an 80 kg hopper burning 1 s on a 100 m airless planet coasts 361 steps after the cut, none asleep, and lands awake. The same hop with no planet sleeps 155 of its 268 steps aloft under the old rule. Full run: `cargo test` green once the four recording tests read `ffi::ABI_VERSION`; `pnpm typecheck` clean; `pnpm test` fails only on known tests (L3, K7 far, effects timing under load). The collide and headon page tests failed to start the browser under load and pass when run alone (2 of 2).
- 2026-12-06 finding: four recording tests (ground shift, self L6, teleport, teleport matrix) hardcoded ABI 35, so they failed after 20.1 took 36; 20.1's full run missed them. They now read the crate constant.
- **[decision]** R3 moved onto the ground. Under D4 the 20.1 scene, which slept in free fall 50 m up, can no longer sleep. So the craft now rests on flat ground at the north pole of the 100 m planet, sleeps there as one body, and a throttle step wakes it. Every switch check still passes.
- **[decision]** Wind stays one world vector (D7). Setting it in the local tangent frame of the action point is the host's job (D10), together with the waves (20.6). The core has no action point until the patch lands in 20.4.
- **[decision]** The water lookups stay flat in this phase. The height they return is compared against `altitude`, which reads the flat sea's level as a height above the ground radius until 20.5 makes the sea round. Wave dispersion keeps the flat `g`, because the waves live on the flat plane (D6, 20.6).
- **[finding]** The `\.y\b` grep over `core/src` after the change. The only remaining reads of `.y` as a height are the flat branches:
  - the weighted `py` in `aero.rs`, used only with no planet;
  - the energy `m g y` in `sim.rs`, used only with no planet;
  - the `None` arms in `planet.rs`.
  Every other hit is one of these:
  - vector or quaternion algebra: `maths.rs`, `real.rs`, `body.rs`, `solver.rs` (rotation update), `segment.rs` (inertia), `estimate.rs` (matrix rows), `teleport.rs`, `water.rs` (normal);
  - bounding boxes and grid cells: `collide.rs`;
  - finite checks: `bench.rs`, `solver.rs`, `planet.rs`;
  - packing and hashing: `wire.rs`, `sim.rs`;
  - render and host output: `ffi.rs`;
  - whole 3D points handed to the ground stamp, which stays flat until 20.3 and 20.4: `sim.rs`, `task.rs`, `wheel.rs`;
  - tests: `sim.rs`, `solver.rs`.
  The ground lookups still take `(x, z)` (`contact.rs`, `sleep.rs`, `wheel.rs`, `terrain.rs`); 20.3 moves them to `surface_at(p)`.

- 2026-12-06 **[result]** Phase 20.3 done (ABI 37): sphere ground through a 3D `surface_at(p)`; the parked tier as mode 2 of `CMD_SET_SLEEPING`; six craft (legs A, legs B, rover, catch tower, a stack of two tanks, a tank) centred on the six places. `core/tests/parked.rs`. Steps to park after the last command (flat / limit 1.2x / R 100 m / 250 m / 1,000 km):
  - legs A and B: 172 / 207 / 154 / 153 / 172;
  - rover: 108 / 130 / 108 / 110 / 108;
  - catch tower: 559 / 671 / 645 / 630 / 526;
  - stack: 69 / 83 / 68 / 69 / 69;
  - tank: 63 / 76 / 63 / 63 / 63.
  Drift before parking 2.5e-4 to 8.4e-4 m; 60 s parked: 0 wakes, 0 nodes moved at every radius. A knock wakes only the knocked craft (catch and stack at 100 m count 2 wakes, both the knocked craft), which parks again in 61 steps (rover 85). R6 (1,000 km against flat): 172 against 172 steps, rest within 3.4e-6 m, sag 2.7e-6 m. Switch test: parked at step 182, throttle at 212 wakes it, 3 sleep and 2 wake passes.
- **[decision]** Park rule: drift under `PARK_DRIFT` 1 mm for `PARK_STEPS` 60. Jointed groups park in mode 2 without rigid sleep first. Grounded hold passes `HOLD_PASSES` 12 over the vessels touching the ground under a planet.
- **[decision]** Under a planet every beam contact, and the midpoint of each body inner beam, is a ground point solved with the node contacts (friction and hold passes over all of them); the shared body push (`patch_push`) takes the node contacts only, because with the inner points in it the legs never parked. Flat scenes keep the old beam path, so every flat hash is unchanged.
- **[decision]** Rolling resistance `ROLL_ARM` 0.01 m, only while a craft is being held to park: a body tied to nothing (no live beam, joint or wheel) has its turn about the ground tangents taken back up to `ROLL_ARM x` its ground push, turned about the centroid of its ground points; a live beam on the ground has its see-saw taken back the same way. Without it the stack rocked its top 1 mm for 530 steps at 250 m and the live tank and stack took 121 and 135 steps.
- **[finding]** Full run: `cargo test` and typecheck green; `pnpm test` fails only on the known effects-all timing and L3 tests and the K7 far notes (15.8), as in 20.2, plus the far-100 page test timing out at 280 s once under load; rerun alone, all 18 page tests pass (far-100 in 3.5 s).

- 2026-12-06 **[result]** Phase 20.4 done (ABI 38): planet ground with height (`core/src/planet_ground.rs`): six face grids of up to 129 x 129 radial heights in gnomonic coordinates, surface `q = c + (R + h) dir`, edge vertices shared, corners owned by the +-x faces, `dir` normalised in world order; a 128 x 128 fine patch placed and moved by command (`CMD_PLANET_HEIGHTS` 53 and the patch commands), overhanging its face edge to |u|, |v| <= 1.25; stamps lower radial heights. Host generator `planetHills` (24 hills from a seed, flat within 25 m of the six places, full from 60 m) and the TypeScript twin in `src/terrain.ts`. Numbers:
  - R4 edges: 6,156 edge points with 24 corner visits on the hilly 250 m planet (hills up to 2.96 m): worst height step 4.7e-13 m, worst surface step 1.7e-13 m. A 0.4 m-wheel cart driven at 2 m/s and a ball at 3 m/s cross the +y/+x seam: hub gap at most 5.9e-5 m, ball 4.8e-6 m. A locked cart and balls resting on a seam and on a corner park in 61 to 65 steps; 60 s parked: 0 wakes, 0 nodes moved (`core/tests/planet_ground.rs`).
  - R6 grid sag (the legs hopper over a cell centre, zero grid against the exact sphere): 100 m: 154 against 154 steps, rest within 3.2e-13 m, sag 9.9e-14 m; 10 km: 172 / 172, 9.2e-12 m, 3.6e-12 m; 1,000 km: 172 / 172, 4.2e-9 m, 9.3e-10 m.
  - R5 on the hilly 250 m planet, at cell corners and at cell centres: the same steps as on the exact sphere (legs 153, rover 110, catch 630, stack 69, tank 63; limit 1.2x flat), 60 s parked with 0 wakes, each knock wakes only its craft. The landing zones are flat, so the surface there is the sphere to the bit.
  - Twin: 10,000 points (patch, edges and corners, random) match `rc_ground_sample` bit for bit; hills checksum 1.42043844178877462e4 in both languages.
  - Rut: a 0.04 m rut over 24.7 m across a face seam and across the patch's old edge after a move: steps 0 m at both.
- **[decision]** Patch rules: 128 x 128 cells, `du` a power of two, corner on the `du` lattice, the whole window within |u|, |v| <= 1.25 (`PATCH_REACH`), so cell corners are exact on both sides of a seam. Grid sizes are 2^k + 1 up to 129; others are refused.
- **[finding]** The test cart of `core/tests/support/cart.rs` has rigid parts with no beams, so the vessel check sees each of its nodes as a craft and `CMD_MOVE_VESSEL` pulls its rigid bodies apart. Real craft carry beams, so the core is unchanged; the tests build the cart already standing on the curve (`cart_cmds_mapped`). Its rotor brake (`BRAKE`) also never lets it park, even on flat rock, because the wheels creep by about 1e-3 m/s; resting tests use the joint lock.
- **[finding]** Full run: `cargo test` green (64 binaries) after two stale spots from the ABI bump were fixed (a threads test helper took `&Terrain` and now takes `Ground::Flat`; the recording test's ABI range now reads 38). `pnpm test`: 766 pass; the failures are the known effects-all timing, L3 and the K7 far notes, as in 20.3.

- 2026-12-06 **[result]** Phase 20.5 done (no ABI change): on a planet the sea is the still sphere of the planet's sea radius (`water::round_depth`, depth `R_sea - |p - c|`); buoyancy, flooding, water drag and the afloat test read it; air density reads the altitude since 20.2. `core/tests/round_sea.rs`. Numbers:
  - R8: the four-pontoon raft of phase 7.7 on a 250 m planet with the sea at the ground radius, 69 degrees from the pole: draft 0.345446 m against 0.344933 m flat (+0.15%, analytic 0.344930); it parks afloat at step 1,317 and 60 s parked gives 0 wakes and 0 nodes moved.
  - A sealed pontoon held under the sea of a 100 m planet at 2, 6 and 15 m and three tilts: torque about its centre of volume at most 1.3e-14 of F times its radius, force off the local up at most 9.3e-16 rad, size within 1.9e-14 of rho |g| V.
  - Air density at five altitudes (0 to 41 km on a 250 m planet), read through the aero pass: within 2.4e-16 of `rho0 exp(-h / H)`.
- **[decision]** Buoyancy on a planet takes one water plane per compartment, the round sea's tangent plane over the compartment's area-weighted centroid (from the same predicted corners), with one gravity there (D6). A linear pressure field on a closed surface has no torque about its centre of volume, so a held tank gets no spin. A triangle outside any listed compartment uses its own centroid.
- **[decision]** On a planet the water's level and waves are not read: the sea radius is set by `CMD_SET_PLANET`, zero means no sea, and `CMD_SET_WATER` still sets density and switches the water on. Water drag sees still water (no orbital velocity). Waves on a round sea, the optional slice, are not done. `rc_water_sample` stays the flat sea; the page (20.8) draws the sphere.
- **[finding]** The raft takes 1,317 steps to park on the planet, against under 200 for the flat raft to sleep. Not investigated; a likely cause is that each tank's tangent plane tilts by its offset over the radius (0.014 rad at 3.5 m on 250 m) while the raft is one flat frame, so it settles slowly before the 1 mm drift rule holds for 60 steps. 20.8's raft scene should check it.
- **[finding]** Full run: `cargo test` green (65 binaries), typecheck green, `pnpm test` 786 pass. The failures are the known effects-all timing, L3 and the K7 far notes, plus the s2-16 scale page test, which timed out at 300 s under load. Run again alone, s2-16 passed.

- 2026-12-06 **[result]** Phase 20.6 done (no ABI change): a rover drives once round the 250 m planet with ruts across all four seams, and a hopper on compact legs hops to the far side and lands, with air and without. `core/tests/planet_drive.rs`. Numbers:
  - R7 lap: 12,006 steps (200.1 s), back within 0.043 m of the start, lane error at most 0.558 m, 514 patch moves, 4 re-anchors onto the next face, 0 m of rut lost by a re-anchor, 0 parks. Ruts at the seams (samples, mean depth, least depth, surface step at the seam): seam 0: 76, 0.0663 m, 0.0137 m, 0 m; seam 1: 76, 0.0495 m, 0.0162 m, 1.1e-14 m; seam 2: 76, 0.0424 m, 0.0016 m, 1.7e-15 m; seam 3: 75, 0.0693 m, 0.0171 m, 1.2e-15 m.
  - Drive over the first seam: 1,626 steps, one hash on two runs (7aa2ee1fb4b6fd55).
  - Hop without air: 171.5 degrees round, 3,370 flight steps (56.2 s), up to 316.3 m, touchdown 0.99 m/s, least leg stroke -0.231 of 0.35, 0 breaks, never asleep in flight, hash aef12251f2c6ffa9 on two runs.
  - Hop with air: 168.4 degrees, 6,766 steps (112.8 s), up to 763.7 m, touchdown 1.50 m/s, least stroke -0.198, 0 breaks, parked after landing, hash 4f580184f9cdb99b on two runs.
  - Carry: a rut pressed across a face seam and re-anchored onto the next face keeps every depth (481 of 481 points, loss 0, false dent beside it 0, seam step 0) (`core/tests/planet_ground.rs`).
- **[decision]** `CMD_SET_DEFORM_GRID` with b = 1 re-anchors the patch and carries its dents; b above 1 is refused. Each new vertex inside the old window sinks by the largest dent (base minus height) of the four old vertices round it. A dent is never made shallower but may widen by one old spacing; bilinear resampling halved a rut one cell wide, and carrying depths rather than heights adds no false dent on a slope.
- **[decision]** The host's follow rule: move the patch when the craft is 16 spacings off its centre, re-anchor onto the next face when it is 32 spacings past the face edge; spacing 1/1024 of a face (about 0.12 m near a seam).
- **[decision]** The rover runs on a soft soil bearing 10 kPa: it presses about 12 kPa a wheel on its 0.12 m footprint, under sand (50 kPa) and mud (40 kPa), which never rutted. The rut is read 15 steps (2 m) behind the rear wheel, because near a seam the patch reaches only about 6 m behind the craft.
- **[decision]** Hop pilot: attitude gains KP 1.5e5 and KD 1.2e5 with 12 kN RCS, lift to 25 m then climb at 15 degrees aimed 182 degrees round, a constant-deceleration landing law, no RCS while rising, recorded replay only while settling. With air, the predictor runs drag to landing, and a prediction of no landing cuts the boost. The air hop uses thin air (rho0 0.1, H 8,500 m): at sea-level density a hop tops out near 90 degrees.
- **[finding]** `Air::default()` is a constant sea-level density, not a vacuum; the vacuum hop must switch air off outright. Left on, it cost about 400 J/kg of orbital energy.
- **[finding]** RCS thrusters fired on one side add a net force, not only a torque; the pilot keeps them off while rising so they do not bend the climb.
- **[finding]** Full run: `cargo test` green (66 binaries), typecheck green, `pnpm test` 791 pass. The failures are the known L3 and K7 far notes, plus the collide and head-on page tests, which failed on a locked browser port file (EBUSY) while their sibling page tests passed.
