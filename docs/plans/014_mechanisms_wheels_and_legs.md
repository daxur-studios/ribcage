---
type: Plan
title: Mechanisms, wheels and legs
description: Joints declared in the craft file with named actions and a lock, a sliding joint with spring and drive, a wheel that meets the ground as a true circle with tyre grip, wings whose thickness is free of the fuselage, and the parts built from them - deployable landing legs, aircraft gear, suspended steerable wheels, hinge and rotor parts.
timestamp: 2026-11-29T12:00:00.000Z
status: active
record: /docs/engineering-records/014_mechanisms_wheels_and_legs.md
tags: [joints, wheels, legs, landing-gear, wings, parts, craft-file]
---

# Plan 014: Mechanisms, wheels and legs

**TL;DR.** A KSP-like game needs parts that move: rotors, arms, landing legs and gear that deploy and retract, and wheels that roll properly. The core has had hinges, servos and rotors since milestone 5, but the craft file cannot declare them (the rover's hinges are wired by hand), there is no sliding joint, and wheels are a 24-sided rigid ring that rolls over its corners. The rule this plan follows: **structure stays nodes and beams, mechanisms are joints, and only the wheel gets its own contact.** It adds joints and named actions to the craft file (14.0), a lock (14.1), a sliding joint (14.2), a wheel contact (14.3) and a wing fix (14.4), then builds the parts from them (14.5 to 14.7). Phases that move existing hashes (14.3 the wheel contact, 14.4 the wing) wait for Plan 013's goldens (13.6), so each hash moves once; 14.0 to 14.2 add new joints and scenes and leave every existing hash alone, so they start now.

This is **roadmap milestone 11** (weight 10, added 2026-11-29 by the owner); its checks are in the [roadmap](/ROADMAP.md), each proved by one or more of J1 to J8 below.

## Why

- **The owner, 2026-11-29, moving the engine into a consuming game.** Missing: motorized parts (rotors, moving joints, an arm), wheels as a real part (the rover examples are "just nodes"), landing legs (the spaceship's legs are "quite massive"; wanted are a SpaceX-style leg and a compact one), parts with toggle and retract (aircraft landing gear, landing legs), and a question about circular parts.
- **Wings look thick.** The wing's root rib is its mount patch (`src/parts/wing.ts`, the root ring and mount patches), so the fuselage wall quad must be as wide as the wing is thick. A wing on a 0.6 m wall is 0.6 m thick whatever its chord. The consuming game's mapping already reports this ("ribcage thickness is constant and must equal the face"), along with dropped sweep, dihedral and incidence and one control per wing.

## What exists (read before building)

- **Joints (Plan 005, 5.5 to 5.8):** a hinge between two segments (two axle nodes and a reference node on each side), angle limits, a servo (target angle at a rate) and a rotor (target speed), each with a torque cap; a stalled servo adds no energy. `CMD` and ABI in `src/commands.ts`, `core/src/joint*`.
- **The wheel (`src/parts/wheel.ts`):** a never-live rim ring of 4 to 24 nodes plus two axle nodes, one rigid body. It touches the ground at rim nodes, so it bumps once per rim node and grips at a point.
- **The rover (`src/parts/rover.ts`):** chassis plus four wheels, hinges added by `compileRover`, not by the assembler. No suspension, no steering.
- **The leg (`src/parts/leg.ts`):** a four-corner lattice with a crush bay, a sprung bay and a foot, break groups at ½ (13.5b). Fixed, not deployable.
- **Round parts:** tanks and fuselages are rings of nodes, and collision already treats them as smooth through fitted surface radii (8.3).

## Settled before building

- **Structure stays nodes; mechanisms are joints; the wheel's ground contact is special. [decision]** A round tank or fuselage stays a ring of nodes: that is what a node-beam engine is, and it already collides as smooth. A true circle matters only where something rolls, so only the wheel gets an analytic contact. A wheel keeps its rim nodes for craft-against-craft contact, mass and breaking off.
- **Joints belong to the craft file.** A joint is declared between two parts at a port pair, with its kind, axis, limits, drive and caps. The assembler compiles it; no consumer wires node indices by hand.
- **Actions are named and data only.** A part declares actions (`deploy`, `retract`, `toggle`, `brake`, `steer`, `throttle`), each a list of joint targets. The host sends an action by name and value; the result is the same joint commands, so recordings replay.
- **A deployed leg or gear is locked, not held by its servo.** A landing load must not push a servo back. The lock holds the joint rigid up to a stated break torque or force, then breaks like a seam (an event, and the joint goes free).
- **Suspension is a sliding joint, not part of the wheel.** The wheel contact gives only the tyre: where it touches and how it grips. The spring and damper live in a slider between the strut and the hub, so legs, gear and wheels share one mechanism.
- **Deterministic as always.** Fixed order, no frame time, the core's own sine and cosine, the same hash on 1, 2 and 8 threads and in WebAssembly.
- **Numbers are decided here, not asked** (see the record). Each is tagged [assumption] until a phase measures it.

## Acceptance, decided now

- **J1 Joints from the file.** The rover built through the craft file (joints declared, `throttle` action) drives the existing mud scene; its hash is listed old to new, and its sinkage and speed are within 2% of the hand-wired rover's.
- **J2 Lock.** A locked hinge under 10 times the hopper's hard-landing torque holds within 0.5°, with no energy gain over 10 minutes at rest. Past its break torque it lets go in one step with a `joint_broken` event.
- **J3 Slider.** A mass on an undamped slider spring oscillates within 2% of `sqrt(k/m)`. Over 10 minutes it gains no energy (relative 1e-9 per minute at most). Linear and angular momentum are kept to 1e-12 relative. A travel limit hit at 5 m/s gains no energy.
- **J4 Wheel roll.** A wheel at 10 m/s on flat rock: hub height varies under 1 mm (the 24-node ring, measured in 14.3 first for the before number). Braked, it stops within 5% of `v² / (2 μ g)`. Pushed sideways at 3 m/s it slides and settles at the friction limit. It climbs a 15° rock slope under a stated torque. On mud it still leaves ruts.
- **J5 Wing.** A wing 12% thick at the root on a 0.6 m fuselage wall builds and flies the circuit. Sweep moves its aerodynamic centre back by the planform formula within 2%. A wing with an aileron and a flap strip commands each separately.
- **J6 Legs and gear.** The compact leg deploys in its stated time, locks, and takes the hopper's 3 m/s landing within its stroke and with no break. At 7 m/s its crush bay (optional) gives way as today. Retracted, it sits inside its stated envelope. The plane's gear retracts in flight, extends, and the plane lands on it at 60 m/s.
- **J7 Same everywhere.** Every new scene ends on one hash on 1, 2 and 8 threads, in any task order, natively and in WebAssembly.
- **J8 Cost.** The four-wheel rover with suspension costs under 1.5 times today's rover per step. B1 to B5 hold. **Not met with the 14.6 wheel units (2026-11-30):** see the 14.7 note and ER 014. The roadmap now holds a measured budget in its place, and the 1.5 target stays open for 14.9.

## Phases

Every phase finishes the usual way: tests, tick here, one record line, commit only what it edited.

- [x] **14.0 Joints and actions in the craft file** (weight 15, **Opus** for the format, **Sonnet** for the rover port). Craft file version bump: `joints` (parent part and port, child part and port, kind `hinge` for now, axis from the port, limits, drive, torque cap) and `actions` per part. The assembler emits `addJoint` and `setJointTarget`; `sendAction(name, value)` in the host. Port the rover to it. *Observable:* J1; old craft files still load.
- [x] **14.1 Joint lock and joint break** (weight 10, **Opus**). `CMD_SET_JOINT_LOCK` (locked at the current angle, break torque), the lock solved as a stiff angular constraint inside the substeps, broken with an event, ABI bump. *Observable:* J2.
- [x] **14.2 Sliding joint** (weight 15, **Opus**). A slider between two segments: one line, travel limits, spring rate, damper, drive to a position at a rate with a force cap, and the 14.1 lock. Declared through 14.0. *Observable:* J3, and a slider joining two free bodies keeps momentum.
- [x] **14.3 Wheel contact** (weight 20, **Opus**). First measure the ring's bump (J4's before number). A wheel part is flagged; its body meets the ground as a circle in the wheel plane against the terrain and deform grid, one contact per wheel per substep, solved in the ground pass. Tyre: slip along and across, a simple curve (linear to a peak, then flat [assumption]), rolling resistance, brake through the rotor hold, soft ground through the existing material spring and stamps. Rim nodes keep colliding with other craft and stop touching the ground. *Observable:* J4 and J7 on the wheel scenes.
- [x] **14.4 Wings free of the fuselage** (weight 10, **Sonnet**). A root adapter (a stiff wedge, as the leg's upper leg is) so the root rib's thickness no longer equals the wall's; thickness as a share of chord, tapering with it; sweep, dihedral and incidence; several control strips per wing, each with its own kind, including a flap. Refusals unchanged. *Observable:* J5, the plane circuit's hash listed old to new, and the consuming game's mapping notes for sweep, dihedral, incidence and a second control no longer needed.
- [x] **14.5 Landing legs and aircraft gear** (weight 15, **Opus**: feel). A compact leg generator: a strut on a servo hinge at the mount, a slider shock, a foot pad, `deploy` and `retract` actions, the lock when deployed, an optional crush bay; a SpaceX-style variant (long strut folded up along the tank). An aircraft gear: the same strut and shock with a wheel (14.3) and a retract hinge. *Observable:* J6; the hopper's node count with four compact legs against today's, in the record.
- [x] **14.6 Suspended wheels and robotic parts** (weight 10, **Sonnet**). A wheel unit generator: wheel, axle, slider suspension and a steering hinge, with `throttle`, `brake` and `steer` actions. Small hinge and rotor parts (two rigid blocks and a joint) for arms and propellers. *Observable:* a rover on wheel units drives over the sand scene and steers round a stated circle within 5%; an arm of three hinge parts lifts a 20 kg block to a target angle and holds it with the lock.
- [x] **14.7 Example craft, pages, docs and demo** (weight 5, **Sonnet**; re-records **Haiku**). The rover, hopper and plane rebuilt with the new parts, plus an arm scene, on the craft page with action buttons; `docs/research/consumer-api.md` (joints, actions, new parts); package minor version; the benchmark (J8); a short narrated demo, Kokoro per segment, audio checked, kept local. *Observable:* the suite green, J7 and J8. **Done 2026-11-30: J7 met; J8's cost half open (3.3 times against 1.5), see ER 014.**
- [x] **14.8 Catch tower demo** (weight 8, **Opus**, after 14.3). A launch tower pinned to the ground (it stands, unlike the free tower), two hinged catch arms that open and close by named actions and hold their angle with the 14.1 lock, and a booster of realistic size and mass dropped from a short height onto the open arms, which close under it. Sizes and masses follow a reference page in a consuming game (arm hinge about 31.5 degrees, open rail gap 12.6 m, closed 3.2 m, arm speed 12 m/s, pin span 4.4 m, catch height about 35.9 m, a 1.5 t stock booster and a full-scale one). No autopilot: a scripted close timed on the drop. *Observable:* the booster is caught and held 60 s with no arm yielding, the tower stays standing, and a lateral miss beyond the arms is rejected; a narrated clip, kept local.
- [ ] **14.9 Combined wheel-unit joint** (weight 15, **Opus**; not started). The 14.6 unit spends three bodies and three joints per corner: a slider carrier, a steering knuckle and a wheel. The chain through the two light bodies never settles within the joint passes. Replace it with one joint kind that holds the wheel body to the chassis directly: a suspension line with spring, damper and limits, a steering angle about that line (driven, lockable), and the axle hinge with its drive and brake. That gives one body and one joint per corner. The new joint's fields join the state hash only when one is added, so no existing hash moves. ABI bump, a craft-file join kind, and the unit rover rebuilt on it, with its own hash listed old to new. *Observable:* J8, the unit rover under 1.5 times the plain rover per step (`test/wheel-units.test.ts`); J7 kept (the circle within 5% on rock and sand, one hash on 1, 2 and 8 threads, natively and in WebAssembly); the slider and lock numbers of J2 and J3 unchanged.

## Open questions

- [x] Should this plan carry roadmap weight? Yes: milestone 11, weight 10 (owner, 2026-11-29).
- [x] Is a hinged flap that physically moves needed, or is a control strip that changes lift enough? (Default: a strip; a moving flap is a 14.6 hinge part if the owner asks.) Settled in 14.4: a control strip only.
