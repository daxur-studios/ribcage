---
type: EngineeringRecord
title: Mechanisms, wheels and legs
description: Findings and decisions for joints in the craft file, the sliding joint, the wheel contact, wings free of the fuselage, and the deployable parts built from them.
timestamp: 2026-11-29T12:00:00.000Z
plans: [/docs/plans/014_mechanisms_wheels_and_legs.md]
tags: [joints, wheels, legs, landing-gear, wings, parts, craft-file]
---

# ER 014: Mechanisms, wheels and legs

## 2026-11-29 (planning)

- **[action]** Plan written: [Plan 014](/docs/plans/014_mechanisms_wheels_and_legs.md), after the owner listed what a consuming game is missing: motorized and moving parts, wheels as a real part, compact and deployable landing legs, retracting gear, and how to treat round parts.
- **[finding]** Hinges, servos, rotors and limits are in the core (Plan 005), but neither the craft file nor the assembler declares a joint; the rover's four hinges are added by `compileRover`. There is no sliding joint, though the spec lists a piston as an actuator beam.
- **[finding]** Wings are thick because the wing's root rib is its mount patch, so the wing must be as thick as the fuselage wall quad it stands on (`src/parts/wing.ts`). Its thickness is also constant along the span.
- **[decision]** Round tanks and fuselages stay rings of nodes; only the wheel gets an analytic circle contact with the ground, since rolling is the one place a polygon shows (one bump per rim node, grip at a point). A wheel keeps its rim nodes for craft contact and breaking.
- **[decision]** Suspension and leg shocks are one sliding joint, not part of the wheel; a deployed leg or gear is held by a breakable joint lock, not by servo torque.
- **[assumption]** The tyre curve is linear in slip up to a peak, then flat; the acceptance numbers J1 to J8 in the plan are first guesses, to be measured against in each phase.
- **[decision]** The owner made this plan roadmap milestone 11 (weight 10). Weights were re-balanced to keep a total of 100: the ten finished milestones' weights are scaled to 90 (each 0 to 2 lower), so overall reads 90% with nothing reopened.
- **[decision]** 14.0 to 14.2 start before Plan 013's 13.6, since they add joints and scenes and leave existing hashes alone; 14.3 and 14.4 move the rover and plane hashes and wait for 13.6.

## 2026-11-29 (phase 14.0)

- **[action]** Craft file version 2: a join may carry `hinge: {min?, max?}` (child axle laid on parent axle at the join's clock, nothing merged, no seam), top-level `actions` (each target names the hinged part, mode `free`/`servo`/`rotor`, scale, rate, cap), and the part types `wheel` and `chassis` (`src/parts/chassis.ts`, the rover's frame as a part with hinge ports `axle0` to `axle3`). `compileCraft` sends one `addJoint` per hinge after the rigid bodies; `sendAction(batch, craft, name, value)` turns an action into plain `setJointTarget` records, so recordings need no action support. The rover is `roverCraftFile`, fixture `test/fixtures/rover.craft.json`.
- **[finding]** J1 met (`test/craft-joints.test.ts`): on mud the file rover sinks 0.1758 m against the hand-wired 0.1764 m (0.3%) and drives 0.6884 against 0.6954 m/s (1.0%); on rock 0.7944 against 0.7947 m/s. Mud hash: hand-wired `bd86b61f5d324ed1` (unchanged), file rover `6676e078edb0af7f` (new; the hand-wired rover stays as it was). The file rover's rims sit half a rim step (7.5°) round from the hand-wired ones, because a hinge's zero angle points rim node 0 at the chassis reference; the speed gap is that phase of the 24-gon, which 14.3's wheel contact removes.
- **[decision]** A craft with a hinge is budgeted per body: the node-mass ratio per welded group (chassis nodes about 28 kg against 1 kg rim nodes is not one lattice), and the substep count without beams inside a never-live segment, which the core sends as a rigid body (the wheel's spokes alone ask for 32 as a lattice). A craft with no hinge is budgeted as before.
- **[decision]** A file saves at the lowest version that says it: version 1 with no hinge, action or version 2 part, so every existing craft file and its hash is untouched; a version 1 file using any of them is refused. `chassis.ts` repeats `rover.ts`'s lattice rather than `rover.ts` calling it, so the hand-wired rover's floats and hashes stay bit for bit; the hand-wired rover can go once 14.7 rebuilds the examples. The assembly panel lists only gallery parts, so wheel and chassis wait for 14.7's defaults.
- **[finding]** The raft fixture predates canonical saving: it loads but does not resave byte for byte (only whitespace in `place`); left as it is.
- **[finding]** The full suite before this commit: 85 failures, all recorded-hash or tuned-number checks (plane circuit, collisions, landing, WebAssembly-against-native hashes); the same tests fail on a clean checkout of the previous commit, so they predate 14.0 and wait for Plan 013's goldens (13.6). Every craft-file, assembly and rover test passes.

## 2026-11-29 (phase 14.1)

- **[finding]** J2 met (`core/tests/joint_lock.rs`, ABI 27): a 400 kg rigid arm locked at 0.5 rad under a 1.125 MN·m couple holds within 4.8e-4 rad (0.028°, bound 0.5°), at rest for 10 minutes drifts 3.9e-7 rad with KE+PE within 1e-12 J, and past a 100 kN·m break torque lets go in the loaded step with exactly one `EVENT_JOINT_BROKEN` (kind 10) and swings free. `CMD_SET_JOINT_LOCK` is kind 39; the lock fields join the hash only once a lock command runs, so every old hash holds (343 Rust tests pass). **[assumption]** The hopper's hard-landing torque is not recorded; taken as the crush bay's 75 kN through a 1.5 m foot offset, 112.5 kN·m, so 10 times is 1.125 MN·m. **[decision]** The lock is the drive's angular correction aimed at the lock angle, two-sided, its sum over a substep's passes clamped to the break torque times h²; a clamp that binds breaks it in that substep. A locked joint runs `LOCK_PASSES` = 32 passes, not 8: a body side keeps about 0.87 of its lock error per pass, so 8 passes left 1.2° under J2's load (16: 0.27°, 32: 0.028°, 64: 4e-4°), and only locked joints pay for it.
