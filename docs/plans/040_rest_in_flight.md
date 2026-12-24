---
type: Plan
title: Rest in flight
description: Let a craft that is coasting or flying steadily under little load go rigid until something loads it, starting with airless coasts around a planet, so long flights and physics warp cost less, with every old recording unchanged.
timestamp: 2026-12-21T00:00:00.000Z
status: active
record: /docs/engineering-records/040_rest_in_flight.md
tags: [performance, sleep, flight, planet, warp]
authored_by: claude-opus-5-6
---

# Plan 040: Rest in flight

**Status: proposed 2026-12-21. 40.0 done 2026-12-22: go. A coast around a planet costs 16 to 29 times what the same coast costs when the craft may rest. 40.1 done 2026-12-22 as an opt-in mode no scene uses yet: coasts cost 10 to 18 times less. The owner accepted the two checks that fall short (below). 40.4 done 2026-12-22: two new Tiny planet scenes use the mode. 40.2 reopened and done 2026-12-24: opt-in `'air'` mode (mode 4, ABI 73, package 0.38.0) rests whole in steady air while preserving awake substeps (6.2× to 9.3× faster), alongside `setFastGameMode()`, while `'coast'` (mode 3) stays vacuum-only.** Evidence in [ER 040](/docs/engineering-records/040_rest_in_flight.md). No milestone number or weight until the owner places it.

**TL;DR.**
- A craft around a planet stays fully flexible for its whole flight, even drifting in vacuum with no load on any beam. Resting it (making it rigid until something loads it) would cut the solver passes per step from between 11 and 19 down to 4.
- Timed in WebAssembly, the tall rocket drops from 2.21 to 0.14 ms a step, so 87 steps fit a 12 ms frame budget in place of 5.
- Airless coasts come first. Steady flight in air is a separate phase with its own go or stop.
- **It does not help planes or rovers.** Wings are barred from resting and jointed parts cannot rest, so both stay at full cost with or without the flight rule. Jointed craft get a design phase. Wings are out of scope.

## Why

[Plan 029](/docs/plans/029_physics_warp.md) made warp run more ordinary steps per frame, and the owner chose that over rails. So the cost of one step sets how fast a long coast can be warped. ER 029 timed a rocket burning in vacuum with **no planet**, where resting is allowed: 0.074 ms native at 4 substeps. Around a planet the same rocket may not rest.

Substeps counted on 2026-12-21 (ER 040), mean of the last 2 s of a 10 s fall, sleeping on:

| Craft | Vacuum, no planet (may rest) | Vacuum, planet (may not) | Air, no planet (may not) | Highest load in air, share of yield |
|---|--:|--:|--:|--:|
| Hopper | 4 | 19 | 19 | 0.613 |
| Tall rocket | 4 | 11 | 11 | 0.005 |
| Two-stage rocket | 4 | 15 | 15 | 0.004 |
| Raft | 4 | 11 | 11 | 0.005 |
| Plane | 20 | 20 | 20 | 0.085 |
| Rover | 16 | 16 | 16 | 0.001 |

In both vacuum columns every load reads 0.000 of yield.

## What exists (read before building)

- **The flight rule** (`sleep_flight` in `core/src/sleep.rs`). A vessel in flight wakes once and nothing on it sleeps until it is grounded. In air it enters flight at 50 Pa of dynamic pressure and stays in it ([Plan 006](/docs/plans/006_aerodynamics.md), 6.7). With a planet, any ungrounded vessel is in flight ([Plan 020](/docs/plans/020_round_planets.md), D4).
- **Why it was made.** ER 006 kept it as the safer rule, so that air could not wake and re-sleep a craft over and over, and left it open to release barely loaded segments later. D4 extended it to airless coasts around a planet. Neither text cites a failure caused by sleeping in vacuum.
- **The wakes that would protect a resting craft** already exist: ground contact, another craft, throttle, host force, blast, heat, and an estimated load at 30% of yield. Sleep needs a load under 25% that has been steady for 60 steps.
- **What cannot rest at all.** Wing segments (`SEG_NEVER_SLEEP`) and segments holding a live joint. With parking on, every segment of a jointed craft stays live, so sprung legs, wheels or a hinge keep the whole craft live.

## Decisions taken up front

- **Opt-in, as a new mode of `CMD_SET_SLEEPING`.** Modes 0, 1 and 2 keep today's rules bit for bit, so no recording, save or golden moves. The new mode is parking plus rest in flight. It bumps the ABI, so the recordings' header word is patched as usual.
- **No threshold is changed.** The levels in `sleep.rs` were tuned against the equivalence test. If rest in flight needs different ones, that is a stop, not a retune.
- **Rest must not change what happens next.** A craft that rested is compared with the same craft kept live, from the same start, through the landing, burn or hit that ends the coast.
- **Load decides, once air is allowed.** The hopper falling in air peaks at 0.613 of yield, over the existing 25% sleep level, so whatever carries that load stays live with no special case.

## Phases and checks

- [x] **40.0 Time a coast** (weight 1). Done 2026-12-22 (ER 040): go. `scripts/coast-cost.ts`. A repeatable script times the tall rocket, two-stage rocket and hopper coasting in vacuum, with and without a planet, natively and in WebAssembly, through the queue on an exclusive slot. The run without a planet stands in for the result of this plan. It also times one rocket climbing in air, and reads its highest load and its largest change per step under thrust.
  - *Check:* a table in ER 040 with ms per step, substeps and warp steps per 12 ms frame.
  - *Stop if* the rocket's planet coast costs less than twice its no-planet coast in WebAssembly. Much of the browser cost at 4 substeps looked fixed per call rather than physics (ER 029).
- [x] **40.1 Rest while coasting in vacuum** (weight 3). In the new mode, a vessel in flight may sleep when no air acts on it. Entering air wakes it and restores today's rule.
  - *Check, saving:* the three craft coast at 4 substeps around a planet, and the timing improves by what 40.0 predicted, within noise.
  - *Check, chatter:* no wake in a 10 minute coast with no input, including a slow tumble.
  - *Check, conservation:* every switch keeps momentum and spin to 1e-12, and the orbit tests in `core/tests/planet.rs` hold to their present limits.
  - *Check, landing:* the hopper wakes before its solve on first contact and matches the live run on first yield step and break count. If it does not match, record the difference and bring it to the owner.
  - *Check, other endings:* engine restart, a hit from another craft, a blast, and a save and reload in mid-coast.
  - *Check, determinism:* the same hash on every thread count and in WebAssembly, and all existing recordings unchanged.
  - *Result 2026-12-22 (ER 040):* every other check passes. Short: the hopper landing at 30 m/s breaks 152 beams after resting and 144 live, and the gain is about half of what 40.0 predicted. The owner accepted both.
- [x] **40.2 Steady flight in air: go or stop** (weight 2). Reopened and done 2026-12-24 as opt-in mode 4 (`'air'`, ABI 73, package 0.38.0); mode 3 (`'coast'`) keeps the vacuum-only rule (ER 040).
  - *Go if* there is at most one wake and one sleep per segment per 10 s, and each run's end state and breakage match the live run within limits stated before the runs.
  - *Stop if* it chatters or changes breakage. Then air keeps today's rule and the finding is logged. A known risk: the substep count is per island, so each switch jolts the parts still live (ER 005).
  - *Result 2026-12-23 (ER 040):* measured on a trial branch, not adopted. 2 to 9 times cheaper a step and breakage unchanged, but the re-entry chatters and the parachute touchdown misses the speed limit.
  - *Follow-up 2026-12-23 (ER 040):* the parachute miss was a measurement effect, and resting a craft whole or not at all ends the chatter. At one offset `(0.3, 0.2)`, a craft that rested broke 17 beams in a mid-air hit against 22 awake; paused on 2026-12-24 to test whether substeps caused the gap.
  - *Follow-up 2026-12-24 (ER 040):* preserving the awake substep count while resting in air (`min_omega2`) still delivers 6.2× to 9.3× faster steps on rockets and chutes, and a 5×5 (25-point) hit grid around `(0.3, 0.2)` showed no systematic loss of breakage (awake mean 15.92, substep-preserving air rest mean 17.08, median diff +1.0 beam across 25 offsets). Shipped as opt-in mode 4 (`setSleeping('air')`) plus `setFastGameMode()` (ABI 73, 0.38.0), keeping `'coast'` (mode 3) vacuum-only bit for bit.
- [x] **40.3 Jointed craft: design only** (weight 1). Legs, wheels and hinges hold live joints, so craft that carry them gain little without this. Decide whether a craft whose joints are locked or holding still can rest as one body per side of each joint, and what a joint between two resting bodies costs. Ends in a recommendation with a measured prototype, not a shipped rule.
  - *Result 2026-12-24 (ER 040):* a trial on a branch rests a jointed craft in a vacuum coast, 2.5 to 5.7 times cheaper a step, with landings inside the awake spread. It uncovered a bug on master: a craft with folded legs spins itself up in free fall. Recommendation: fix that, then build. Waiting for the owner.
  - *Follow-up 2026-12-24 (ER 040):* the spin is fixed (ER 014) and the owner agreed to finish the rule. Built into modes 3 and 4: coasts cost 2.5 to 6 times less a step, and landings and mid-coast hits match awake craft.
- [x] **40.4 Use it** (weight 1). Turn the mode on for the planet scenes, show resting parts in the debug view, and record a short narrated video of a warped coast and landing for the owner before it lands.
  - *Result 2026-12-22 (ER 040):* two new Tiny planet scenes use the mode (a resting coast with a landing burn, and the same flight without it); the older scenes are unchanged. Resting shows as beam colour on the planet page, not in the debug view. The owner saw the narrated video and approved landing it.

## Risks

- **A late wake.** The estimate lags one step and reads single-step peaks up to 20% low (ER 005). Contact, thrust and blasts wake before the solve. A sudden air load would not. That is why air is its own phase.
- **Lost flex.** A resting craft does not vibrate. Anything still ringing when it falls asleep loses that motion. The sleep level and the 60 quiet steps bound it, and 40.1's landing check looks for the effect.
- **Overlap.** [Plan 038](/docs/plans/038_busy_world_and_wreckage.md) is changing the sleep and parking passes. Start 40.1 from a master that holds its latest finished phase.

## Out of scope

- Planes and wings. Letting a wing rest removes the flex that Plan 006 was built for.
- Rails (the owner chose physics warp only), longer steps, and any change to how substeps are counted.
- Parking a craft in flight. Parking freezes a craft in place, and a coasting craft moves.
