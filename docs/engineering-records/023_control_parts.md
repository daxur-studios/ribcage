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
