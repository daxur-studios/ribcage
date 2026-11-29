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
