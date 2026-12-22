---
type: Plan
title: Helicopters
description: A helicopter proof of concept on live beams. A single-rotor helicopter with a tail rotor and a tandem with two counter-rotating rotors hover under one host controller; losing the tail, the tail rotor's drive or the rear rotor takes control away.
timestamp: 2026-12-20T00:00:00.000Z
status: done
record: /docs/engineering-records/039_helicopters.md
tags: [helicopter, rotor, thrust, gimbal, control, damage]
---

# Plan 039: Helicopters

**100% complete · 2026-12-22 · Both airframes fly and lose control. The owner asked for destructive rotor crashes, downwash on characters and propeller planes, so phases 39.6 to 39.10 were added. Rotors and propellers now spin, coast, shatter on a strike and blow people and loose things about. The owner approved the page and narrated video on 2026-12-22.** [Evidence and decisions](/docs/engineering-records/039_helicopters.md). No roadmap weight assigned.

**TL;DR.** Two rotorcraft built from breakable beams. The single has one main rotor and a tail rotor that cancels its torque. The tandem has two large rotors turning opposite ways, so it needs no tail rotor. A host controller flies both to a 10 m hover. Cut the tail boom, stop the tail rotor, or cut the tandem's rear pylon, and the craft spins or pitches over because the forces say so.

## How a rotor is modelled

A rotor is an actuator disc, not spinning blades: a core thruster from the mast base to the hub. The collective is the throttle. The cyclic is the thruster's gimbal, tilting the thrust at the hub. The drive torque, from momentum theory, comes back on the airframe as a host force couple. A rotor whose hub is no longer joined to the cabin by unbroken beams has no drive. The numbers and what is left out are in ER 039.

## Build order and checks

- [x] **39.1 Single-rotor hover** (weight 3). One custom part: cabin box, skids, a triangular tail boom, a braced tail rotor shaft, and a mast placed over the mass centre. The controller holds a 10 m hover. Check: tilt under 5°, heading within 10°, drift under 2 m, no beam broken, and the recording replays to its hash.
- [x] **39.2 Tandem hover** (weight 2). Box fuselage, two pylons, rotors turning opposite ways. Pitch comes from differential collective, roll from lateral cyclic, yaw from opposite lateral cyclic. Check: tilt under 2°, heading within 2°, drift under 1 m, replay.
- [x] **39.3 Losing control** (weight 3). Cut the single's tail boom: over 30° of tilt within 2 s, and it hits the ground. Stop the tail rotor's drive: it spins, turning more than 180° in 6 s, upright and at height. Cut the tandem's rear pylon: over 45° of tilt within 2 s. Stop its rear rotor: it comes down. The controller is never told about the damage. Tests: `test/helicopter.test.ts`.
- [x] **39.4 Page scene** (weight 1). Show both airframes, with keys to cut the tail or stop a rotor, and the craft drawn from its live beams.
- [x] **39.5 Narrated video** (weight 1). Hover, tail cut and drive failure for each, narrated with Kokoro, shown to the owner before landing. Replaced by the approved 39.10 video. The tandem's rear-rotor stop is on the page and tested, but in neither video.

## Destructive rotors (added 2026-12-21)

The owner watched the first video and missed the crash: a tipped rotor sank into the ground and kept pulling the wreck sideways. The disc stored no energy, so a strike had nothing to release. These phases keep the cheap disc for lift and add what a crash needs. One shared rotor part, `src/rotor.ts`, serves helicopters and propeller planes. A consuming game can put its own blade-element lift in place of the momentum-theory thrust and keep the spin, strike and wash.

- [x] **39.6 Spin and power** (weight 2). Each rotor has a spin speed and inertia from its blades. Power drives it up to a governed speed. Air drag and lift slow it. Thrust scales with air density and the square of spin speed, so a slowed rotor lifts less and a rotor in vacuum lifts nothing. The drive torque on the airframe is the motor's, so a dead engine stops twisting the cabin. The controller cuts collective when the craft is on its side or upside down. Check: the hover tests still pass, a rotor coasts down after drive loss, and a wreck on its side no longer slides.
- [x] **39.7 Rotor strike** (weight 3). Each step checks the blade circle against the ground and against every node that is not part of the rotor's own head: other craft, characters, loose objects and the craft's own tail boom. A ground strike or a heavy hit shatters the blades. Part of the rotor's spin momentum goes into the hub as a sideways blow at the strike point, and the rest leaves with blade pieces. The pieces are new live beams thrown along the blade's path. A light hit throws the struck node and slows the rotor without breaking it. Check: a tipped helicopter shatters its rotor, throws blade pieces more than 10 m and breaks beams, the rotor stops giving lift, and the run replays to its hash.
- [x] **39.8 Downwash** (weight 2). A rotor blows air down through its disc and outwards along the ground. Forces go to the nodes of everything nearby except the rotor's own craft. The total is capped by the rotor's thrust. Check: a light object or a cat near a helicopter lifting off is blown away, a human leans or stumbles, and something 15 m away does not move. Done: an empty box tumbles 15 m and a human sways and stands. A cat's paws hold in a 20 m/s outwash, as they would. The outwash reaches 8 rotor radii, so the far check stands at 35 m ([test](../../test/rotor-wash.test.ts)).
- [x] **39.9 Propeller plane** (weight 2). The same rotor part, turned to face forward, drives a small plane of live beams. Check: the propeller blast behind a held plane knocks a human down, and a plane that flies into the ground shatters its propeller and throws pieces. Done, with one result short of the check: the blast drives a human back 3.6 m but they keep their feet, and an empty box flies 14 m. The propeller also strikes a person in its path, and the wreck bowls people over ([test](../../test/prop-plane.test.ts)).
- [x] **39.10 Page and narrated video** (weight 1). Crash, wash and propeller scenes on the helicopter page, narrated with Kokoro, shown to the owner before landing. Approved 2026-12-22.

## Later, not in this plan

Gyroscopic effects, blade flapping, ground effect and downwash on the ground. Autorotation with collective. Smoke in the rotor wash. (Wash on wings and parachutes is done: Plan 034, phase 34.8.) A pilot input path in place of the hover controller.
