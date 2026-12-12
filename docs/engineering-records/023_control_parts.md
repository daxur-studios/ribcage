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

