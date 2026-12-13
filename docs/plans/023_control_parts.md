---
type: Plan
title: "Control parts: gimbal, RCS, parachutes, airbrakes, moving surfaces, grid fins"
description: Milestone 17 - the parts a player steers and lands with, built mostly from joints, thrusters and aero elements that exist, plus two new pieces of numerics (rope lines and aero strips that follow a hinge), on the craft page with a narrated video.
timestamp: 2026-12-05T21:00:00.000Z
status: active
record: /docs/engineering-records/023_control_parts.md
tags: [milestone-17, gimbal, rcs, parachute, airbrake, control-surfaces, grid-fins]
---

# Plan 023: Control parts

**TL;DR.** Most control parts are assemblies of things the core already has:
- **Gimbal:** a nozzle angle on the Thruster, with limits and a slew rate. No hinge nodes, so the heavy engine stays rigid with its mount (review, 2026-12-05).
- **RCS:** small thrusters fired in pulses.
- **Airbrake:** a hinged panel carrying an aero plate, which takes a deploy fraction today.

Two pieces are new numerics and go to Opus:
- **Rope lines** for parachutes: beams that pull but never push.
- **Surfaces that move:** a hinged panel carries its own aero strip on its own nodes, so a flap that visibly moves lifts by the angle it is really at, with no joint angle read into the aero code (review, 2026-12-05).

The grid fin is a wing strip with its own coefficient table on a hinge. Gimbal and RCS are held by host controllers whose commands are recorded, so replays are exact.

Roadmap milestone 17. Weight 6. Drafted before the milestone started.

## What is true today (read 2026-12-05)

- **Thrusters:** two nodes, a maximum and a throttle, with no gimbal (`thrust.rs`).
- **Joints:** hinges with servo targets, limits and locks (`CMD_ADD_JOINT`, `CMD_SET_JOINT_TARGET`, `CMD_SET_JOINT_LOCK`).
- **Aero elements:** wing strips take a deflection angle, and plates take a deploy fraction from 0 to 1 (`CMD_SET_AERO_DEFLECTION`). The deflection is a number, so a control strip lifts as if deflected while nothing moves on screen.
- **No tension-only beam:** a beam pushes and pulls the same.

## Phases and acceptance

- [x] **23.0 Inventory and decisions** (weight 5, **Opus**). Confirm the facts above, and choose the ABI numbers. Write the controller rule: host controllers read the state after a step and send commands for the next, all recorded. *Observable:* one engineering-record line.
- [x] **23.1 Gimbal** (weight 12, **Sonnet** for the part, **Opus** reviews the controller).
  - A nozzle angle on the Thruster (review, 2026-12-05): two angles with limits and a slew rate, turning the thrust direction about the engine's own frame. No hinge nodes are added, so the engine mass stays rigid with its mount and nothing new can break or ring.
  - A host controller that holds a rocket upright.
  - *Observable:* "Gimbal hold": the tall rocket holds vertical within a stated angle in a 15 m/s side wind, and the swing stays inside the limit.
- [x] **23.2 RCS** (weight 12, **Sonnet** for the part and scene, **Opus** for the momentum check).
  - A four-way RCS block of short-pulse thrusters.
  - *Observable:* "RCS turn":
    - the momentum and spin changes equal the sum of the pulse impulses to 1e-9;
    - the pod turns 90° and stops within 1°;
    - one hash on replay.
- [x] **23.3 Rope lines** (weight 15, **Opus**).
  - A beam flag for a rope: it pulls when stretched past its rest length and gives no force when slack, with its own break strain.
  - Solved in the same XPBD pass as a one-sided clamp decided per pass from the current length (review, 2026-12-05): a rope that goes slack in a pass gives zero correction in that pass, and its compliance multiplier resets. Slack ropes get no damping.
  - *Observable:*
    - A hanging mass on a rope matches the beam result when taut.
    - A slack rope gives zero force.
    - A sudden jerk past break snaps it with a break event.
    - No energy gain over 10 minutes bouncing on it.
    - A world with no rope hashes as before.
- [x] **23.4 Parachute** (weight 12, **Sonnet** for the part, **Opus** for the opening).
  - A canopy node ring carrying an aero plate, tied to the pod by rope lines.
  - The opening ramps the plate's deploy fraction over a stated time, in the core, from one deploy command.
  - Design detail (2026-12-12):
    - Canopy: 8 light ring nodes and an apex joined by ordinary beams, stowed packed on the pod's top with the lines slack and deploy 0.
    - Drag acts on the canopy nodes from the canopy's own air speed, so it trails, swings and pulls the pod only through the lines.
    - Two stages, each one command and its own ramp: reefed (about 10% area), then full. When to fire each stage is host policy.
    - The opening shock is what tears it: a short ramp at high speed overloads the lines, which snap with ordinary break events, and the canopy flies off as its own vessel.
    - Extra check: steady descent speed equals sqrt(2mg / (rho Cd A)) within 3%.
  - *Observable:*
    - "Chute landing": the hopper's pod lands below 8 m/s.
    - "Chute torn": an opening too fast snaps the lines.
- [x] **23.5 Airbrake** (weight 8, **Sonnet**).
  - A hinged panel part with an aero plate.
  - Deploy and stow are servo targets, and the plate's drag follows the panel because the plate is tied to the panel's nodes.
  - *Observable:* "Airbrake": the plane's deceleration from the stated speed matches the plate's drag at the measured angle within 5%, and it stows again.
- [x] **23.6 Surfaces that move** (weight 12, **Opus** for the coupling, **Sonnet** for the parts).
  - The panel carries its own aero strip on its own frame nodes, with deflection 0 (review, 2026-12-05): the strip turns because the panel's nodes turn, so no joint angle is read into the aero code.
  - Flaps, ailerons and body flaps become hinged panels driven by servos. The wing strip behind a panel is shortened by the panel's chord, so no area is counted twice.
  - A test builds a wing with the panel at 0° and checks its lift equals the one-strip wing within 1% (no double count).
  - *Observable:* "Moving surfaces":
    - the lift change follows the measured hinge angle within 2%;
    - a flap torn off (broken hinge) stops lifting;
    - the reference plane's circuit hash is unchanged, because its strips keep the number path.
- [x] **23.7 Grid fins** (weight 8, **Opus** for the coefficients, **Sonnet** for the part).
  - A wing strip with a grid-fin table: low lift slope, late stall and high drag, with the coefficients from a published lattice-fin curve and stated.
  - Mounted on a servo hinge.
  - *Observable:* "Grid fin steering": a falling booster steered to a stated side lands within a stated distance of its target.
  - Done 2026-12-13 (host only): the table is a strip of aspect 1 (slope 1.48/rad, no stall to 45�) with the lattice's profile drag 0.6 on the fin's face area. The empty, legless booster falls 1500 m engine first and lands within 5 m of a target 40 m to the side (1.75 m in the tune), against about 40 m with the fins held. Details and the roll finding are in ER 023.
- [ ] **23.8 The craft file and determinism** (weight 6, **Sonnet**; **Opus** if a hash differs). Every control part and its actions in the craft file, with a round trip byte for byte. *Observable:* every new scene gives one hash on 1, 2 and 8 threads and in WebAssembly.
- [ ] **23.9 Page and video** (weight 10, **Sonnet**; ticks **Haiku**). *Observable:* the scenes above in the Rockets, Control and Flight groups, with buttons for every action; a narrated video kept local, with audio checked; the roadmap's seven checks ticked.

## Open questions

1. **Controllers in the host or the core?** Default: the host, with commands recorded. A core autopilot is Later.
2. **A parachute on the Tiny planet?** Default: only if the page planet has air. A 250 m planet's air is a choice in Plan 020, 20.6.

## Rules this plan keeps

- Deterministic: the rope branch is decided per pass from the current length in the fixed beam order, and controller commands are recorded.
- Old recordings keep their hashes. Strips with no joint keep the number path.
