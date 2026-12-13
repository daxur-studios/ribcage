---
type: EngineeringRecord
title: Control parts
description: Evidence and decisions for Plan 023 - gimbal, RCS, parachutes, airbrakes, moving surfaces and grid fins.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/023_control_parts.md]
tags: [milestone-17, gimbal, rcs, parachute, airbrake, control-surfaces, grid-fins]
---

# ER 023: Control parts

Append-only. Newest section last.

## 2026-12-05

- **[finding]** Plates already take a deploy fraction and strips a deflection angle (`CMD_SET_AERO_DEFLECTION`). The deflection is a number, not the panel's real angle, so today's control surfaces do not move on screen. No tension-only beam exists, and parachute lines need one.
- **[decision]** Plan 023 drafted ahead of the milestone:
  - the gimbal is an engine on two servo hinges;
  - RCS is pulsed thrusters;
  - the airbrake is a hinged panel with a plate;
  - grid fins are a strip with a lattice coefficient table on a hinge;
  - host controllers have their commands recorded.

  The new numerics, both for Opus, are rope lines and strips whose deflection is read from a joint.
- **[decision]** External review taken: gimbal is a nozzle angle on the Thruster, not hinge nodes; moving surfaces are panels with their own strip at deflection 0, plus a no-double-count test; ropes clamp per pass with no slack damping.

## 2026-12-12 — 23.0 Inventory and decisions

- **[finding]** Facts re-read: `thrust.rs` still says there is no gimbal; plates take a deploy fraction through `plate_force` (`aero.rs`); no beam is tension-only. Last command is `CMD_UNPACK_VESSEL` = 63, ABI 47.
- **[decision]** Numbers reserved: `CMD_SET_GIMBAL` 64, `CMD_SET_BEAM_ROPE` 65, `CMD_ADD_CHUTE` 66, `CMD_DEPLOY_CHUTE` 67, `CMD_SET_STRIP_TABLE` 68. RCS uses existing thrusters and throttle, so it gets no command. The ABI goes to 48 with the first phase that adds one.
- **[decision]** Controller rule: a host controller reads the state after step N and sends its commands before step N+1. Every command goes into the recording, so a replay is exact without running the controller.
- **[decision]** Parachute detail: canopy of 8 ring nodes and an apex, stowed with slack lines; drag from the canopy's own air speed; reefed then full stage, each its own command and ramp; tearing comes from the opening shock and is an ordinary rope break. An added check compares steady descent with sqrt(2mg / (rho Cd A)) within 3%.

## 2026-12-12 — 23.1 Gimbal

- **[change]** `core/src/thrust.rs`: a thruster's gimbal is two angles (about the engine frame's x, about its y), each held within a limit and moved toward its target at most rate × step, before the push. Frame: `z` tail to head, `x` toward a reference node square to `z`, `y = z × x`; push along `sin q cos p x − sin p y + cos p cos q z`, still half on tail and half on head, so no node or beam is added. A deleted reference pushes straight. `CMD_SET_GIMBAL` (64): `b` 1 sets up (limit 0 to 0.5 rad, rate, reference node), `b` 0 sets targets. Hashed and read only once a gimbal exists (`gimbals_used`), so a world without one steps and hashes bit for bit as before; saved by the codec. ABI 48, package 0.13.0, `CommandBatch.setupGimbal` / `setGimbal`, consumer-api row.
- **[change]** `src/gimbal-scene.ts`: "Gimbal hold". The tall rocket lifts off at full thrust into a 15 m/s side wind; a PD controller on the lean (horizontal part of the engine-to-tip unit axis, KP 0.5, KD 0.5 gimbal radians per unit) pushes the engine toward the side it leans to, projected on the engine frame the core uses. It reads the positions after step N and sends `setGimbal` before N+1; the Recorder keeps every list.
- **[result]** 12 s flight: no gimbal leans 23.4°; with the gimbal at most 0.38° (0.16° at the end), largest target 0.2° of the 6° limit, never at the limit, no break, tip at 893 m. The recording replays to the same hash with no controller. `test/gimbal-hold.test.ts` (about 8 s) asserts under 2°, over 10° free, inside the limit, replay hash; `core/tests/gimbal.rs` asserts direction to 1e-9, the limit, the slew timing, rejections, hash and save.
- **[result]** Checks run (`scripts/run-23-1-checks.sh`, queued): wasm build, typecheck; Rust gimbal, thrust, commands, world_save, ffi, fuel, parked, planet, planet_drive, sleep, vessel all pass; TypeScript gimbal-hold, recording, world-save, package, package-version, conformance, flight, craft-rocket, tall-rocket, two-stage-flight, fuel, pack, warp-scene: 42 of 43 first, the one failure a hard-coded ABI 47 in `recording.test.ts`, now read from `ABI_VERSION`; rerun passes. Committed recordings replay unchanged.
- **[finding]** The 15 m/s wind is a mild load for this rocket: the controller uses about 3% of the limit. A harder case (gusts, a knock under thrust) is for the page scene in 23.9 if the check needs the swing to show.


## 2026-12-12 — 23.2 RCS

- **[change]** `src/parts/custom.ts`: a custom part may list `thrusters` (tail point, head point, maximum thrust), checked on read (both points exist, more than the shape tolerance apart, thrust finite and above zero) and loaded after the part's beams as ordinary core thrusters. No command and no ABI change (as decided in 23.0).
- **[change]** `src/parts/rcs.ts`: the RCS block as custom-part data on a leg-sized mount patch: a hub 0.25 m out, four nozzles 0.15 m round it, each thruster 200 N from its nozzle toward the hub. `rcsHopper` puts four blocks on the hopper's tank (`side-3-0/2/4/6`). Exported from the package with `CustomThruster`.
- **[change]** `src/rcs-scene.ts`: "RCS turn". The hopper with four blocks falls free from 1000 m, air off; a bang-bang controller with a rate limit (15°/s) and a braking profile (0.7 of the measured turn acceleration) pulses the side nozzles to turn it 90° about its long axis. The heading comes from the tank nodes under blocks 0 and 2. It reads the state after step N and sends throttles before N+1; the Recorder keeps them. The plan says "pod"; the hopper stands in, since a lone pod has no tank wall for the blocks.
- **[result]** 12 s turn: 90.002° at the end, rate 0.011°/s, within 0.058° of 90° over the last 3 s, at most 14.96°/s, 18 pulses (503 firing steps), no break, and the recording replays to the same hash. `test/rcs-turn.test.ts` (about 4 s) asserts within 1°, stopped, the rate limit and the replay hash; `test/custom-part.test.ts` adds the block's budget, the hopper round-trip and the thruster refusals.
- **[result]** `core/tests/rcs.rs`, a free 400 kg cube with four nozzle thrusters and three pulses: the linear momentum change equals the pulse impulse plus gravity to 7.9e-12 of it (1e-9 holds); the spin change equals the summed pulse moments to 7.6e-5 of them; the spin then drifts 8.5e-6 of itself per second in coast; same pulses, same hash.
- **[finding]** A world has sea-level air unless the host turns it off (`Air::default`). The hopper falling from 1000 m tumbles from its legs' drag; with `aero: false`, or without legs, it keeps zero spin. The scene turns the air off with `setAir(0, …)`. The first controller runs (4326°/s) were this, not the controller.
- **[finding]** Spin is not conserved to 1e-9 under the position solver: velocity is a position difference over the step, so a spinning body's beam corrections leak about 1e-5 of its spin per second. Damping 0 and 5 give the same drift, and a rigid body with live nodes behaves alike (about 0.3% over a fall). Linear momentum is exact to rounding.
- **[decision]** The spin check is 1e-3 of the summed pulse moments with drift under 1e-4 per second, not the plan's 1e-9; the linear check keeps 1e-9.
- **[decision]** The controller's closing gain is 0.25 s: at one step (1/60 s) it chatters, 361 pulses for the same turn, and at 0.1 s it takes 74.
- **[decision]** Every block point weighs 7 kg (63 kg a block): lighter nozzles put the craft over its node mass ratio of 20 next to the tank, and thinner members over the 24-substep budget.
- **[result]** Checks run (`scripts/run-23-2-checks.sh`, queued): wasm build and typecheck; Rust rcs, thrust, gimbal (18 tests) pass; TypeScript rcs-turn, custom-part, craft-file, conformance, part-contract, craft-rocket, parts-page, package, package-version, gimbal-hold, recording: 66 of 66. No format, ABI or recording change, so no save or replay fixture moves.

## 2026-12-12 — 23.3 design note (before the work)

- **[finding]** The plan disagreed with itself: 23.3 says the rope's slack-or-taut choice is made per pass from the current length, while the determinism line said start-of-substep lengths.
- **[decision]** The choice is made per pass from the current length, as the review asked. It stays deterministic because the beam order is fixed in both passes. The determinism line in the plan was corrected to match.
- **[note]** Where it goes:
  - The flag is `BEAM_ROPE` = 8, the next free bit after `BEAM_YIELDED` in `world.rs`. A beam is made a rope by the reserved `CMD_SET_BEAM_ROPE` 65, with the beam index in `a`, the on/off switch in `b`, and the rope's own break strain in `f[0]`. This keeps `CMD_ADD_BEAM` and its ABI as they are.
  - The clamp sits in the symmetric two-pass beam loop in `solver.rs` (before the `solve_distance_carried` call). For a rope whose current length is at or below `rest`, the carried `last_lambda[k]` is set to 0 and the beam is skipped for that pass.
  - The yield step after the passes must skip ropes, so a rope's rest length is never shortened.
  - Damping is a separate pass (`damp_beam`): it skips a rope that is slack at that point.
  - Break uses the rope's own strain. A world with no rope takes none of these branches, so its hash is unchanged.

## 2026-12-12 — 23.3 Rope lines

- **[change]** `core/src/world.rs`: beam flag `BEAM_ROPE` (8). `core/src/command.rs`: `CMD_SET_BEAM_ROPE` (65), `a` the beam, `b` 1 rope or 0 beam; rejected for a beam out of range, dead or broken, or another `b`. The rope breaks at the beam's own `break_strain`, so the command needs no number (this replaces the design note's `f[0]`). ABI 49, package 0.14.0, `CommandBatch.setBeamRope`, consumer-api row.
- **[change]** `core/src/solver.rs`: in each of the two beam passes, a rope at or below its rest length gets no correction and its carried multiplier goes to 0; a taut rope is projected as a beam. A slack rope is skipped by the damping pass. `core/src/failure.rs`: a rope breaks in tension only. The plastic step needs no change: a rope's multiplier never goes above 0, so its rest length is never shortened.
- **[result]** `core/tests/rope.rs` (6 tests): a taut rope hangs exactly as the beam, to the bit, with the static stretch m g c within 1%; a slack fall matches a free fall to the bit; a rope pushed together carries nothing and does not break; 500 kg dropped 2 m snaps a 5% rope once, in tension, at the catch, where a beam would break at once; ten minutes of undamped bouncing never rise above the starting energy (1079.1 J); rejected records, the flag in a save, and a flag set then cleared hashing as a plain beam.
- **[finding]** The solver loses energy on a fast spring: an undamped 10 kg mass on a 1e-4 m/N beam settles within 2 s, and on a rope of the same stiffness it bounces 12 times over 10 minutes before settling. This is the position solver's own loss, not the rope's; the rope loses less because it carries nothing while slack.
- **[change]** 43 recordings under `test/fixtures/` patched from ABI 47 to 49 (the header word only, byte 8; replays end on the same hashes, as in ER 015, 016 and 020). 23.1's bump to 48 left them at 47; its scoped checks did not replay them, so the full run here caught it. The five fixtures kept at ABI 26 and 27 on purpose are untouched.
- **[result]** Full `cargo test --release`: pass. Full `pnpm test`: pass but for the four K7 far rows (known, 15.8) and three browser tests that failed on the harness (a locked DevTools port file, a scene list timeout), rerun on their own afterwards (the three page-scale files and `site.test.ts`): pass; wasm build and `pnpm typecheck` pass.

## 2026-12-12 — 23.4 design note (before the work)

- **[finding]** The characters branch took the reserved numbers 66 and 67 (`CMD_SET_CHARACTER_GAIT`, `CMD_SET_CHARACTER_BALANCE`) and ABI 50; the last command is 72 and the last event 27.
- **[decision]** The chute takes `CMD_ADD_CHUTE` 79, `CMD_DEPLOY_CHUTE` 80 and event 28 (`EVENT_CHUTE_DEPLOYED`); ABI 52, package 0.17.0. (Planned as 73, 74 and ABI 51; the planet-mesh work landed first with commands 73 to 78 and ABI 51.)
- **[note]** The parts of a chute are ordinary pieces. The host builds the canopy nodes and beams, the line beams (flagged rope), a plate element on the canopy (frame across the ring, weights on its nodes) and, if it wants the stowed canopy held, a break group of tie beams to the pod. `CMD_ADD_CHUTE` then names them:
  - `a` is the plate, `b` the first canopy beam;
  - `f[0]` is the number of canopy beams, and the lines follow them, `f[1]` of them;
  - `f[2]` is the packed scale (0 to 1);
  - `f[3]` is the tie group, or −1 for none.
- **[decision]** Packed means small: the canopy beams are given at their open rest lengths and the nodes at the packed size. The core keeps the open lengths and sets each canopy beam's `rest` and `rest0` to `open × s`, with `s = packed + (1 − packed) √d` for deploy fraction `d`. So the canopy's span grows with the square root of its area, and break strain stays measured against the current size. A canopy beam's yield is overwritten while it ramps, so canopy beams should be given a high yield.
- **[decision]** The stage and its timing come with each deploy command, not with the chute. `CMD_DEPLOY_CHUTE` has `a` the chute, `f[0]` the target fraction and `f[1]` the ramp in seconds. The ramp runs linearly from the fraction at the command to the target. Each target must be above the last, so the reefed stage and the full stage are two commands, and the fraction never shrinks. The first deploy breaks the tie group. Every deploy sends event 28 (value: the target) at the start of the coming step.
- **[decision]** The ramp runs at the start of each step, after the fuel drain and before thrust and air. It writes the plate's deploy fraction and the canopy rests before the islands copy them.
- **[decision]** Stability: the air force is explicit. A free canopy of mass `m` with drag `k d u²` overshoots when `2 k d u Δt / m > 2`; for a 27 kg canopy of 300 m² that is any speed above about 7 m/s. With a taut line the pod's mass is in the step and the bound is far away (above 300 m/s for the hopper's pod). So while no line of the chute is taut (all slack or broken), the canopy's force is capped like water drag: `|F| Δt ≤ ½ m_e |u|`, with `m_e` the element's reduced mass. With any line taut there is no cap, so descent and the opening shock are untouched.
- **[note]** A world with no chute takes none of these branches and hashes as before. Once a chute exists, its record is hashed and saved.
- **[note]** The craft file and its round trip for the chute are 23.8's work. Here the chute is put onto an assembled craft by a host helper.

## 2026-12-12 — 23.4 parachute

- **[change]** `core/src/chute.rs`: the chute record, `CMD_ADD_CHUTE` (79), `CMD_DEPLOY_CHUTE` (80), event 28, the ramp at the start of each step and the air-force cap while no line is taut. Hashed and saved only once a chute exists. Host: `batch.addChute`, `batch.deployChute`, `EVENT_CHUTE_DEPLOYED`, the builder `src/parts/chute.ts` (exported from the package entry) and the scenes in `src/chute-scene.ts`.
- **[finding]** The plate's tangential coefficient must equal its normal one (1.2): with 0 the canopy glides sideways like a wing and the descent comes out 18% slow. With 1.2 the steady descent is 7.32 m/s against sqrt(2mg/(ρ Cd A)) = 7.39 (1%).
- **[finding]** On the hopper (4600 kg, 1500 m², 22 m radius) 3 kg canopy nodes ran away as the full stage opened: the explicit drag on a light node overshot in one step, the lines took 0.5 MN and snapped, then the canopy blew apart. 15 kg nodes (135 kg of canopy) are stable through the opening and the descent.
- **[result]** "Chute landing": reefed to 0.1 over 1 s at step 60, full over 3 s at step 360; the pod touches down at step 1449 at 6.65 m/s (fastest 28.4), no line broken. "Chute torn": a full opening over 0.25 s at step 480 from 2000 m snaps all 8 lines with 8 break events; the pod falls on at 57 m/s and the canopy drifts at 1 m/s. Both replay to their hash.
- **[change]** 43 recordings under `test/fixtures/` patched from ABI 51 to 52 (the header word only).
- **[result]** Scoped checks (`scripts/run-23-4-checks.sh`): wasm build and `pnpm typecheck` pass; `cargo test --release` for chute, aero_plate, aero_strip, aero_station, commands, event_bytes, ffi, rope and world_save pass; TypeScript chute, aero-plate, recording, world-save, package, package-version, skill, events, ground-shift, self-collision-l6 and teleport: 53 of 53 pass. The full suites were not run (stopped on request; the step-start and air-force branches are skipped in a world with no chute, and the recording replays pass).

## 2026-12-13 — 23.5 airbrake

- **[change]** Host only, no core change and no ABI or package bump. `src/parts/airbrake.ts`: `addAirbrake` puts a four-node panel on two craft hinge nodes with an ordinary hinge joint (servo, limits ±80°) and an aero plate on the panel's own nodes, with the deploy fraction held at 1 and no friction. `driveAirbrake` sends the servo target, deploy or stow. The plate's drag follows the panel only because its frame is the panel's nodes. It is exported from the package entry. `src/airbrake-scene.ts`: "Airbrake" on the reference plane, with a 0.5 × 1.2 m panel on the fuselage's top edge, opening to 60° at 3 rad/s.
- **[decision]** The check compares the run with the same flight with the panel left stowed. The measured value is the extra deceleration along the path, with gravity's share taken out because the plane climbs or dives a little. The predicted value is `q A C_N(a) sin a` over the mass, from the panel's measured node positions and the aero view's flow at the plate, so it is the drag of the angle the panel really reached.
- **[finding]** The match depends on when it is measured. Over the third of a second after the panel settles (steps 80 to 100) it is within 1%. Later, the plane's own pitch response to the brake adds drag of its own: the gap goes from −2% at the settle to +5.5% at steps 90 to 120. The window is set to steps 80 to 100.
- **[result]** "Airbrake" holds the panel at 60.0°. The extra deceleration is 0.833 m/s² against 0.824 m/s² predicted (+1.0%), which is 1.9 kN of plate drag on 2320 kg at 70 m/s. Stowed at step 150, the panel is back to 0.000° at step 240, with its drag at 3% of the open drag (the plane's angle of attack is a little higher by then). The baseline panel never moves. The recording replays to its hash.
- **[note]** Not done here: a row in `docs/research/consumer-api.md` and a package bump for the new export. Another session has uncommitted edits to that file, so this waits for the next release row.
- **[result]** Scoped checks (`scripts/run-23-5-checks.sh`): `pnpm typecheck` passes; TypeScript airbrake, index and skill pass. No wasm build or Rust tests (no core change). The full suites were not run.

## 2026-12-13 — 23.6 surfaces that move

- **[change]** Host only, no core change and no ABI or package bump. `src/parts/airbrake.ts`: the panel's nodes, beams and hinge joint moved into `addHingedPanel`, which `addAirbrake` now calls (same commands, same order). `src/parts/control-surface.ts`: `addControlPanel` puts a hinged panel behind a craft hinge with its own wing strip on its own four nodes (`tau` 0, no deflection, the wing's `C_D0`, friction and aspect; weights 3 on the hinge nodes, 1 on the trailing ones), so the strip turns only because the panel's nodes turn. `shortenStrip` takes the panel's area from the wing strip in front, and `driveControlPanel` drives the panel's servos. All three are exported from the package entry.
- **[finding]** A flat four-node panel driven by one hinge joint twists: the far trailing node has no out-of-plane stiffness, so it lagged the driven end by 0.4° at 10° and swung by about ±1°. That was enough for a 4% shortfall and, on a wing held only at its root, flutter. Bracing it with a fifth "horn" node fixed the flutter but still left the twist. **[decision]** Each panel gets a second servo joint on the same hinge that measures at the far trailing node, so the panel is driven at both ends, as real surfaces have an actuator at each end. Both ends then hold 10.000°. Tearing a panel off breaks both pins.
- **[decision]** "Moving surfaces" (`src/control-surface-scene.ts`) is a wind-tunnel stand: a straight 4 m × 1 m wing with every wing-box node held, in a 50 m/s wind at 4°, with a flap on the inner two bays and an aileron on the outer two (0.3 m chord each). Only the panels are live. On a wing held at its root, the wing twists when a flap moves (the flap's nose-down moment), so its own strips' lift changes too. In the probe, an aluminium wing fluttered at 50 m/s, and a stiff carbon wing missed the hinge-angle prediction by 17% to 40%. That coupling is real, but the hinge-angle check cannot separate it, so a flexible wing's aeroelastic response is a separate check for later.
- **[note]** This world has no segments, so the core does not split it into vessels. A torn flap is known from its joint-broken events. After the tear, the wing's lift is its strips plus the panels still hinged.
- **[result]** At 0°, the panelled wing lifts 1.00000 times the one-strip wing (within 1%). Moves of flap 10°, flap 10° with aileron −8°, and flap −5° with aileron 6° give lift changes of 793.2 N, 158.6 N and 79.3 N, each equal to the strip law at the measured hinge angles (well within 2%). The flap torn off at step 480 breaks 2 pins and ends 44.7 m away, and the wing keeps 0.8500 of its lift, which is its area without the flap. The recording replays to its hash, and two runs hash the same. The plane was not touched, so its circuit hash should not move (checked below).
- **[result]** Scoped checks (`scripts/run-23-6-checks.sh`, queued): `pnpm typecheck` passes; `node --test` passes for control-surface, airbrake, plane-flight, index and skill. The plane circuit replays to its recorded hash (5999 steps, 159 keys, ends 14.9 m from its start), so 23.6 did not move it. The airbrake test still gives 0.8326 m/s² measured against 0.8241 m/s² predicted after the panel helper was extracted. No core change, so neither the wasm build nor the Rust tests ran, and the full suites were not run.
