---
type: EngineeringRecord
title: Helicopters
description: Evidence and decisions for Plan 038 - rotors as actuator discs on core thrusters and gimbals, the drive torque as a host couple, the hover controller, and how losing the tail or a rotor takes control away.
timestamp: 2026-12-20T00:00:00.000Z
plans: [/docs/plans/038_helicopters.md]
tags: [helicopter, rotor, thrust, gimbal, control, damage]
---

# ER 038: Helicopters

Append-only. Newest section last.

## 2026-12-20 — Proof of concept: two airframes hover and lose control

- **[decision]** The owner asked for a single-rotor helicopter with a tail rotor and a tandem with two large rotors. It should be shown that losing the tail loses control. Plan number 037 is taken on two other branches, so this is 038.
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
- **[finding]** Phase 38.1–38.3 checks: `pnpm typecheck` and `test/helicopter.test.ts` (six tests, three of which replay their recordings to the hash). No shared code changed, so no other suites ran.
- **[finding]** 38.4 and 38.5: `HeliSim` now runs one flight a step at a time, so the test runner and the page `web/helicopters.html` share it. Both airframes fly there with buttons to cut the tail or stop a rotor, and the beams are drawn from their live positions. In a hidden browser pane the page ran about ten times slower than real time because the browser throttles animation frames; one step costs about 0.67 ms, so the page itself is not slow. The 58 s narrated video passed its in-video checks once each check started timing after its click landed. Checks run: `pnpm typecheck`, `test/helicopter.test.ts` (6 of 6 pass), the web build, and ffprobe and volumedetect on the video (audio present, mean volume -23.8 dB).
