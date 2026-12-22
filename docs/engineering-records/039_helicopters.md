---
type: EngineeringRecord
title: Helicopters
description: Evidence and decisions for Plan 039 - rotors as actuator discs on core thrusters and gimbals, the drive torque as a host couple, the hover controller, and how losing the tail or a rotor takes control away.
timestamp: 2026-12-20T00:00:00.000Z
plans: [/docs/plans/039_helicopters.md]
tags: [helicopter, rotor, thrust, gimbal, control, damage]
---

# ER 039: Helicopters

Append-only. Newest section last.

## 2026-12-20 — Proof of concept: two airframes hover and lose control

- **[decision]** The owner asked for a single-rotor helicopter with a tail rotor and a tandem with two large rotors. It should be shown that losing the tail loses control. Plan number 037 is taken on two other branches, so this was 038; it became 039 on 2026-12-21 when 038 landed on master for another plan.
- **[decision]** Each rotor is an actuator disc, with no spinning blades in the solver. This is performant, semi-realistic and deterministic. It is a core thruster from mast base to hub. Collective is the throttle. Cyclic is the gimbal (limit 10°, slew 60°/s), which tilts the thrust at the hub above the mass centre.
  - Drive torque is `Q = T sqrt(T / (2 rho A)) / (FM Omega)`, with rho 1.225, figure of merit 0.7, and rotor speed governed to a 200 m/s tip speed. It is applied as a host couple on the cabin corners, `F_i = Q (z x r_i) / sum |r|^2`, which sums to zero force and moment `Q z`.
  - A rotor whose hub is cut off from the cabin by broken beams loses its drive.
  - Left out: gyroscopic effects, flapping, ground effect, downwash and rotor strikes.
- **[decision]** The hover controller is a set of PD loops, each written as `w^2 e - 2 zeta w rate`:
  - Height: w 1.2. Position, as a wanted lean capped at 0.25 rad: w 0.6. Attitude, scaled by the inertia at spawn: w 3.5. Yaw: w 2.5. Damping zeta 0.9 throughout.
  - Single: a roll or pitch moment becomes a cyclic force at the hub, `L = (M x up) / height`. The tail rotor cancels `Q` plus the yaw moment.
  - Tandem: pitch comes from differential collective, roll from common lateral cyclic, and yaw from opposite lateral cyclic.
  - The control path uses only `+ - * /` and `sqrt`. The heading error is `2 sin e / (1 + cos e)`, capped, with no arctangent.
  - The controller never learns about damage. Its commands are recorded, so a replay needs no controller.
- **[finding]** The first single-rotor flights flipped. Two causes:
  - The mass centre sat about 1 m behind the mast. That gave about 10 kN·m nose up, against about 1.8 kN·m from full cyclic. Fixed by moving the mast automatically over the mass centre of the rest of the frame.
  - The tail rotor's mount was a near-flat pyramid on the last boom station. It sagged 0.5 m under gravity alone, so the tail thrust pointed down and back and pitched the craft over. Switching the probe loops off one at a time found it: with the torque and tail on together it diverged, and a host force at the same nodes did not. Fixed with a short shaft across the boom tip, each end braced to the last two stations. Now it does not sag.
- **[finding]** The tandem's differential collective had the wrong sign at first. `right = fwd x up`, so extra thrust ahead of the centre gives a moment about +right.
- **[finding]** Measured, 1/60 s steps. A 14 s flight takes under 1 s of wall time.
  - Single hover, from 6 s: tilt 2.6°, heading 6.0°, drift 1.06 m, height 9.48–10.01 m, no breaks.
  - Single, tail boom cut at 8 s: 37° tilt at 9 s, 62° at 10 s. It hits the ground by 12 s, then tumbles on under rotor thrust, because there is no rotor strike.
  - Single, tail rotor drive lost at 8 s: a yaw spin up to 137°/s, turning 406° in 6 s, at most 7.6° tilt, height held.
  - Tandem hover: tilt 0.06°, heading 0.14°, drift 0.26 m.
  - Tandem, rear pylon cut at 8 s: 18° tilt at 9 s, 60° at 10 s, down by 11 s.
  - Tandem, rear rotor stopped: the tail drops and it settles near 20–30° tilt on the ground.
- **[finding]** Phase 39.1–39.3 checks: `pnpm typecheck` and `test/helicopter.test.ts` (six tests, three of which replay their recordings to the hash). No shared code changed, so no other suites ran.
- **[finding]** 39.4 and 39.5: `HeliSim` now runs one flight a step at a time, so the test runner and the page `web/helicopters.html` share it. Both airframes fly there with buttons to cut the tail or stop a rotor, and the beams are drawn from their live positions. In a hidden browser pane the page ran about ten times slower than real time because the browser throttles animation frames; one step costs about 0.67 ms, so the page itself is not slow. The 58 s narrated video passed its in-video checks once each check started timing after its click landed. Checks run: `pnpm typecheck`, `test/helicopter.test.ts` (6 of 6 pass), the web build, and ffprobe and volumedetect on the video (audio present, mean volume -23.8 dB).

## 2026-12-21 · Destructive rotors

- **[decision]** Renumbered from 038 to 039: another plan landed on master as 038 first.
- **[decision]** The owner wanted a rotor that hits the ground to wreck things, plus downwash on characters and propeller planes. The rotor stays an actuator disc for lift, which is cheap and steady. On top of that, `src/rotor.ts` adds what a crash needs, as one part shared by helicopters and propellers:
  - **Spin:** `I dω/dt = Q_motor − Q_induced − Q_profile`, with `I = n m R²/3` for the blades.
    - Induced torque is `T sqrt(T/2ρA) / (FM ω)`.
    - Profile torque at governed speed is 0.3 × the induced torque at 60% thrust, and grows with `ρ ω²`.
    - The motor governs toward a 200 m/s tip speed with a 0.5 s time constant, capped at 1.3 × the torque at full thrust.
    - Thrust available is `T_max (ρ/ρ₀)(ω/ω₀)²`.
    - The airframe feels the motor torque, so a dead engine stops twisting it. Rotors start spun up, so the hover timing is unchanged.
  - **Controls:** the controller drops the collective once the body's up axis is more than 60° from vertical, and the engine keeps the blades turning. A rotor torn from the cabin loses collective and cyclic, so its blades go flat.
  - **Strike:** each step checks the blade circle against the ground (the lowest rim point plus twelve rim samples) and against every node in a ±0.12 m slab round the disc, from 0.2 R out to R. Nodes inside the circle at spawn (the head) are excluded.
    - Any node that one blade cannot throw (heavier than the blade's momentum at that radius allows) shatters the blades, as does a ground strike.
    - On a shatter, the hub takes 0.5 L/r as a one-step blow along the blade's backward path, and a struck node takes the same blow forwards.
    - The airframe takes 0.5 L as a twist over 0.1 s, only if the rotor is still on its mast.
    - Each blade becomes three new nodes and two carbon beams, thrown at 0.15 × the blade speed. The hub loses the blade mass.
    - A light hit throws the node along the blade's path at up to 35 m/s and slows the rotor.
  - **Blades** **[assumption]**: single main 4 × 18 kg, tail 2 × 1 kg, tandem 3 × 30 kg per rotor, all within the hub point's mass.
- **[finding]** Measured, 1/60 s steps:
  - **Single, tail boom cut at 8 s:** the falling tail rotor shatters at 9.4 s. The main rotor strikes the ground at 13.25 s with a 2,400 N·s hub blow and breaks 4 beams. Pieces land up to 54 m away.
  - **Single, tail drive lost:** the tail rotor coasts to 10% speed. The craft spins 337° in 6 s at height.
  - **Tandem, rear pylon cut:** the torn-off rear rotor chops into the cabin at 9.07 s. The craft pitches 54° at 3 s, and the front rotor shatters on the ground at 12 s. The wreck lies still on its side with both rotors gone; it no longer slides under rotor thrust. Pieces land up to 30 m away.
  - **Tandem, rear drive lost:** the rear rotor coasts to half speed in 6 s, sinking slowly. The test now runs 22 s.
  - **Throw distance:** at a 0.45 fling share, pieces flew 160–210 m, because pieces have no air drag. 0.15 keeps them within tens of metres.
- **[finding]** Checks: `pnpm typecheck` and `test/helicopter.test.ts`, 6 of 6 passing. The single tail cut and the tandem pylon cut replay to their hashes with blade pieces added mid-run. Two checks changed with the new physics: the tandem pitch-over is measured within 3 s instead of at 2 s, and the tandem drive-loss test now checks the spin-down and the descent rather than a tilt.
- **[decision]** Downwash (39.8) lives with the rotor in `src/rotor.ts`.
  - **Column:** inside the disc, it narrows to 0.7 R and speeds up to twice the wake speed by one radius down, then fades past 2 R.
  - **Outwash:** where the column meets the ground within 4 R of the disc, it turns into a flat jet up to twice the wake speed.
    - The jet is full while the disc is within a radius of the ground. It is flat out to 2 R, falls as 2R/r after that, and is gone by 8 R.
    - Its layer is 1 m deep plus 0.15 m per metre out. The lower half gets full speed, falling to nothing at the top.
  - **Force:** the same law as the Plan 034 wash stand: ½ρ × (wash speed − the node's speed along it)² × area, with the total capped at thrust.
    - `streamOf` hands the field to that stand as a `Stream`.
    - It is host-side and pushes only listed receivers (characters, loose bodies). It does not enter the core's spatial wind, so wings and parachutes do not feel it yet.
  - **Scenes:** `HeliSim` takes a scene builder. `src/helipad.ts` puts a human, a cat, an empty box and a far human round the pad, and blade strikes can hit them.
- **[finding]** Single-rotor take-off beside the helipad crowd: wash force 190 N at lift-off, falling below 10 N by 12 m up.
  - The 2 kg empty box tumbles 15.3 m.
  - The human sways 0.14 m and stays standing.
  - The 4 kg cat moves 5 mm: about 15 N against 35 N of paw grip.
  - The human 35 m off moves 0.02 m, settling only.
  - A 6 kg crate with a true 0.16 m² face slid only 3 m, so the scene uses the empty box. Characters are pushed on the torso and head only.
- **[finding]** Checks: `pnpm typecheck`, `test/rotor-wash.test.ts` (3 of 3), and `test/helicopter.test.ts` (6 of 6, replaying to the same hashes, so scenes without receivers are unchanged).
- **[decision]** Propeller plane (39.9), `src/prop-plane.ts`. A 1,086 kg plane of live beams, 10 m span, on the core's wing strips, with a 2.4 m propeller of 8 kN static thrust.
  - `src/rotor-rig.ts` now holds the strikes, blade pieces and wash that `HeliSim` had to itself. Both sims fly on it. The move left the three helicopter hashes unchanged.
  - A propeller passes its forward speed to the rotor: power is thrust × (forward speed + added speed), so a capped motor gives less thrust at speed.
  - The wash past 2 R now widens as it slows, which keeps its momentum. A propeller's jet decays over 7.5 R, a helicopter's still over 3 R.
  - Blade pieces have air drag (coefficient 0.6 **[assumption]**, chord 0.08 R).
- **[finding]** The strike check could step over things: at 50 m/s the disc moves 0.8 m a step and the slab was 0.12 m. The slab now covers the disc's travel relative to each node. Using the hub's speed alone was wrong: a tail rotor struck its own boom in the climb.
- **[decision]** Helicopter booms and mast braces are now thin carbon, which snaps, instead of aluminium, which bent. Beams broken after the tail or pylon cut in the probe, with the cap below: single 4 to 7, tandem 1 to 11. Wings are carbon too.
- **[decision]** A shattering strike gives the bared hub at most 30 m/s **[assumption]**. Without the cap a torn-off 23 kg head was shot about 200 m.
- **[decision]** Scenes can turn contact on (`collide`): every node and every craft beam. Nodes alone let a person pass between a wing's joints.
- **[finding]** Measured, 1/60 s steps:
  - **Level flight, 10 s:** height within 0.27 m, 48.0 m/s, 1,336 N of thrust.
  - **Held at full throttle:** a person 7.5 m behind is driven back 3.6 m and stays on their feet; the plan's check expected a knock-down. An empty box flies 14 m. A person beside the nose does not move.
  - **Low pass:** the propeller strikes a person and shatters. The person goes down and is carried 83 m on the front of the plane.
  - **Dive into the ground at 52 m/s:** propeller shattered, 25 beams broken, blade pieces up to 91 m from the strike, two people knocked down.
- **[finding]** Checks: `pnpm typecheck`, `test/prop-plane.test.ts` (5 of 5), `test/rotor-wash.test.ts` (3 of 3), `test/helicopter.test.ts` (6 of 6). A helicopter blade hitting a person has no test; the propeller's does, on the same code.
- **[finding]** 39.10: the page has five scenes (single, tandem, propeller blast, low pass, plane crash) with wash dust, sparks and slow motion at impact. The narrated video is 74 s, 1280 × 760, six segments; each segment asserts the page reached the state it describes. Audio stream present, mean -23.3 dB. The first take failed because its fixed port was in use; the recipe moved to 5198. Known flaw: the recorder's segment labels cover part of the slow-motion checkbox.
- **[decision]** The owner approved the 39.10 video on 2026-12-22, and the work lands on local master. That video replaces 39.5's; the tandem's rear-rotor stop is on the page and tested but was not filmed.
- **[finding]** Checked after combining with master: web build, `pnpm typecheck`, `test/helicopter.test.ts` (6 of 6), `test/prop-plane.test.ts` (5 of 5), `test/rotor-wash.test.ts` (3 of 3), `test/direct-plume.test.ts` (2 of 2). No full suite was run.
- **[finding]** Still open: wash does not reach the shared air field, so wings and parachutes do not feel it, and a helicopter blade hitting a person has no test of its own.
- **[decision]** 2026-12-22: the wash moved from the host into the core's shared air (ER 034, engine streams). The rotor's thruster blows it, and people, boxes and blade pieces feel it through drag elements. `washAt`, `streamOf`, `blow` and the host's blade-piece drag are gone. Wings and parachutes now feel it.
