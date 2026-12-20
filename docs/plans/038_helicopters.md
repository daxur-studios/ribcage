---
type: Plan
title: Helicopters
description: A helicopter proof of concept on live beams. A single-rotor helicopter with a tail rotor and a tandem with two counter-rotating rotors hover under one host controller; losing the tail, the tail rotor's drive or the rear rotor takes control away.
timestamp: 2026-12-20T00:00:00.000Z
status: active
record: /docs/engineering-records/038_helicopters.md
tags: [helicopter, rotor, thrust, gimbal, control, damage]
---

# Plan 038: Helicopters

**90% complete · 2026-12-20 · Both airframes fly on a page and lose control as they should. The narrated video is recorded and waits for the owner's review before landing.** [Evidence and decisions](/docs/engineering-records/038_helicopters.md). No roadmap weight assigned.

**TL;DR.** Two rotorcraft built from breakable beams. The single has one main rotor and a tail rotor that cancels its torque. The tandem has two large rotors turning opposite ways, so it needs no tail rotor. A host controller flies both to a 10 m hover. Cut the tail boom, stop the tail rotor, or cut the tandem's rear pylon, and the craft spins or pitches over because the forces say so.

## How a rotor is modelled

A rotor is an actuator disc, not spinning blades: a core thruster from the mast base to the hub. The collective is the throttle. The cyclic is the thruster's gimbal, tilting the thrust at the hub. The drive torque, from momentum theory, comes back on the airframe as a host force couple. A rotor whose hub is no longer joined to the cabin by unbroken beams has no drive. The numbers and what is left out are in ER 038.

## Build order and checks

- [x] **38.1 Single-rotor hover** (weight 3). One custom part: cabin box, skids, a triangular tail boom, a braced tail rotor shaft, and a mast placed over the mass centre. The controller holds a 10 m hover. Check: tilt under 5°, heading within 10°, drift under 2 m, no beam broken, and the recording replays to its hash.
- [x] **38.2 Tandem hover** (weight 2). Box fuselage, two pylons, rotors turning opposite ways. Pitch comes from differential collective, roll from lateral cyclic, yaw from opposite lateral cyclic. Check: tilt under 2°, heading within 2°, drift under 1 m, replay.
- [x] **38.3 Losing control** (weight 3). Cut the single's tail boom: over 30° of tilt within 2 s, and it hits the ground. Stop the tail rotor's drive: it spins, turning more than 180° in 6 s, upright and at height. Cut the tandem's rear pylon: over 45° of tilt within 2 s. Stop its rear rotor: it comes down. The controller is never told about the damage. Tests: `test/helicopter.test.ts`.
- [x] **38.4 Page scene** (weight 1). Show both airframes, with keys to cut the tail or stop a rotor, and the craft drawn from its live beams.
- [ ] **38.5 Narrated video** (weight 1). Hover, tail cut and drive failure for each, narrated with Kokoro, shown to the owner before landing. Recorded; the tandem's rear-rotor stop is on the page but not in the video.

## Later, not in this plan

Gyroscopic effects, blade flapping, ground effect and downwash on the ground or other craft. A rotor striking the ground or a beam. Autorotation. A pilot input path in place of the hover controller.
