---
type: EngineeringRecord
title: Aerodynamics
description: Decisions, findings and verification evidence for milestone 6.
timestamp: 2026-11-19T12:00:00.000Z
plans: [/docs/plans/006_aerodynamics.md]
tags: [milestone-6, aerodynamics, wings, flutter, sleeping]
---

# ER 006: Aerodynamics

## 2026-11-19 (planning)

- **[action]** Milestone 6 started. Plan 006 written by Opus from the roadmap's rewritten milestone 6 checks, the spec, the core layout rules and ER 005's closing section, against the code as it stands. Phases: 6.1 air settings, environment channel, never-sleep flag; 6.2 body stations; 6.3 automatic stations on the existing parts; 6.4 wing strips; 6.5 plates and deflection; 6.6 the wing part; 6.7 air does not wake, flight does not sleep; 6.8 stability and flutter; 6.9 reference plane and the comparison with the game model; 6.10 the plane flies and is steered; 6.11 the wing flexes and snaps; 6.12 the page; 6.13 wrap. 6.1 to 6.11 are headless.
- **[decision]** Who builds what: **Opus** for 6.7 (the wake pass and the equivalence test), 6.8 (flutter and the stability of explicit air), 6.10 (dynamic stability of a live plane) and 6.11 (the wing-snap window). **Sonnet** for 6.1 to 6.6, 6.9, 6.12 and 6.13. Mechanical follow-ups to Haiku. This matches the roadmap row ("Sonnet; Opus for flutter and stability").
- **[decision]** Roadmap check to phase: check 1 (elements with automatic fallback) in 6.5 with 6.3; check 2 (plane flies and is steered) in 6.10; check 3 (air does not wake, flight never sleeps) in 6.7; check 4 (wing flexes and snaps) in 6.11. Each is a quarter of the milestone.
- **[decision]** **ROADMAP.md is not edited by this planning commit**, as in milestones 4 and 5. The plan link on the milestone 6 heading goes in 6.1's commit. The plans and records index tables are tool-managed and are not hand-edited here.

### Architecture (option E)

- **[decision]** **Each part generator declares aero elements with node weights**, beside the segments and seams it already emits: wing strips (lift with stall, induced drag), body stations (slender-body lift, crossflow drag, base pressure), plates (airbrakes, flaps). Chosen over per-triangle drag after two earlier Opus reviews: per-triangle pressure gets induced drag, stall and slender-body lift wrong without a panel method, and its cost scales with skin detail. Triangles are kept for buoyancy (milestone 7), heating and hypersonic pressure (later).
- **[decision]** **Anything undeclared gets an automatic body station** from its segment's bounding shape, made in the assembler, so legs, struts and wreckage always get drag and the core sees only declared elements.
- **[decision]** **Air is evaluated in the core**, once per 60 Hz step in ascending element order, from the step's start positions and velocities, own `sin`, `cos`, `atan2` and a new own `exp`. Per-step like thrust: no substep or frame-time dependence. Host-side air was rejected: it would cross the boundary every step and could not see rider velocities cheaply.
- **[decision]** **Control surfaces are deflections on strips** (`CMD_SET_AERO_DEFLECTION`), not hinged lattices, to steer the plane with no new joint work. A servo-driven flap stays possible with milestone 5's joints.
- **[decision]** **Formulas are ported from a consuming game's analytic model as a reference only** (no code copied, no dependency): Prandtl-Glauert subsonic inside a DATCOM lift slope, a stall blend from 14° to 24° into flat-plate coefficients, induced drag `C_L² / (π e A)`, plates, crossflow. Written out in the plan's "Settled" so a session without the game can build them. All coefficients are **[assumption]** until 6.9.
- **[decision]** **Agreement test.** The game keeps its own model for autopilot and path prediction, so for a stiff craft ribcage must agree with it on lift, drag and trim. 6.9 compares the core against `src/aero-reference.ts` (the same formulas on the undeformed craft) and, when the owner supplies them, against numbers from the game's model for the same reference craft (a numbers-only fixture). Until then that check is open, not passed.
- **[decision]** **Later passes are listed, not planned:** Mach regimes past a stub (hold `β` at `M = 0.7`, count elements above 0.85), wing interference and downwash, ground effect, per-triangle pressure.

### Verified in the code before relying on it

- **[finding]** **The force-jump wake** is the "applied forces" loop in `World::sleep_before_solve` in `core/src/sleep.rs` (around line 534): per node it compares `force` with `sleep.pushed` and wakes the body when the change exceeds the node's weight. `step_inner` in `core/src/sim.rs` calls `sleep_before_solve` before `apply_thrust`, so the loop sees only host-commanded forces. A core air pass placed after thrust would not trip it by order alone; the plan still adds `add_env_force` and `env_force` so the rule is a named contract with a test and holds for later environment sources.
- **[finding]** **Rider forces reach the body.** In `core/src/island.rs`, island packing (around line 330) gives a rider node inverse mass zero and adds its `force` to the body's force and `(pos - centre) × force` to its torque. Air on sleeping or never-live segments therefore acts on the body with no new code.
- **[finding]** **The stress estimate sees external forces.** `estimate::take_forces` copies `world.force` after `apply_thrust` and before the islands are built (`core/src/sim.rs`, lines 63 to 66), and `core/src/estimate.rs` subtracts `m g + f + J / dt` per node in its cut. Air applied between `apply_thrust` and `take_forces` therefore flows into every seam's estimated load. 6.2 tests it.
- **[finding]** **No never-sleep flag exists.** `core/src/segment.rs` has only `SEG_NEVER_LIVE` (value 1, always rigid, the opposite of never-sleep) in `SEG_FLAGS_KNOWN`; the only rule that keeps a segment live is the torn-segment rule in `sleep.rs`. ER 005's closing note ("a segment flag exists") was mistaken on this point. 6.1 adds `SEG_NEVER_SLEEP` (value 2).
- **[finding]** No `exp`, `acos` or `asin` in `core/src/maths.rs`; `sin`, `cos`, `sin_cos` and `atan2` exist. Angles are taken with `atan2`; 6.1 adds `exp` for density.
- **[finding]** `ABI_VERSION` is 10 (`core/src/ffi.rs`, `src/core.ts`); command kinds run to 18 (`CMD_BREAK_BEAM`). No wing generator exists in `src/parts/`. Gravity is flat (`gravity_at` in `sim.rs`).

### Sleeping and flight

- **[decision]** **A craft in flight never sleeps:** a vessel with no node in contact range and an element dynamic pressure above 50 Pa **[assumption]** wakes once through the existing wake pass and does not sleep until it is in contact or slow again. Wing segments also carry `SEG_NEVER_SLEEP` from the generator, as ER 005 advised, until 6.11 measures. Standing craft (the pad, the clamp) still sleep. **No threshold in `sleep.rs` is tuned in this milestone.**
- **[decision]** Air loads wake segments only through the estimate reading, never through the force-jump trigger. Decided against the stated goals (performant, semi-realistic, deterministic): a steady stream on a parked craft is not news, and the estimate already sees it.

### Determinism and the goldens

- **[decision]** Air settings and elements enter the state hash only once one exists. The committed recordings send no air command and must replay unchanged at every phase. From 6.3 flight scenarios compile with `aero: true` and `hard-landing-rigid.rcrd` is re-recorded deliberately and logged; `aero: false` keeps the hop at `0x8e49fe2d420d03e2`, and `rigid: false` the all-live `0xd92f2aad01c0e048`.
- **[decision]** ABI bumps per phase that adds command kinds (11 in 6.1), mirrored in `src/commands.ts`, the decoder accepting every earlier ABI.

### ER 004's open note

- **[decision]** ER 004 (phase 4.8) relaxed the rest criterion because "the core has no drag", and fragments on a hinge swing for ever. 6.3 re-runs that window with air on and closes the note with numbers. Expected: quadratic drag at 0.1 to 0.3 m/s is far too small to settle a 50 kg fragment, so the likely close is "not air's job" with joint or hinge damping named for a later phase. Stated here so the outcome is not read as a failure of the air model.

### Open, to be measured

- **[assumption]** The coefficients in the plan's formulas, the 50 Pa flight level, the aero-rate budget of 0.5 at 150 m/s, the wing's substep count staying at or under 19, the plane's size and cruise speed.
- **[assumption]** Explicit per-step air is stable on live wings below the dive speed. 6.8 decides; it is the biggest risk of the milestone.

## 2026-11-19 (phase 6.1)

- **[action]** 6.1 done at ABI 11: `CMD_SET_AIR` (hashed only once run), own `exp` (within 1e-14 relative of the library over -30 to 10 and out to the saturation points), `World::add_env_force` with an `env_force` array cleared with `force`, the force-jump loop in `sleep_before_solve` reading `force - env_force` (no threshold changed), and `SEG_NEVER_SLEEP` honoured by the sleep candidate test. A steady 2x-weight load through the environment door does not wake a sleeping craft; the same load through `CMD_ADD_FORCE` does; a never-sleep segment stays live through 60 s that sleeps its neighbour. The unknown-flag test in `segment.rs` now uses bit 4. The rigid golden's stored file is compared with its ABI field patched, as for the first golden; neither golden was re-recorded and both replay to their hashes.

## 2026-11-19 (phase 6.2)

- **[action]** 6.2 done at ABI 12: aero elements as flat arrays (`World::aero_el`), `CMD_ADD_AERO_ELEMENT` (20), `CMD_ADD_AERO_NODE` (21), `CMD_SET_AERO_FRAME` (22), the pure `station_force` and `apply_aero`, run once per step after thrust and before `take_forces`, pushing through `add_env_force` split by normalised node weight. Formula decisions: the reference area cancels so none is stored; axial terms use the axial dynamic pressure `½ρ·ua²` (along `sign(ua)·x̂`), normal terms the full `q` with `α = atan2(|u_perp|, -ua)` and `η = 0.7`, `C_dc = 1.2`; base pressure is on when `C_base > 0` and no firing thruster has an end among the element's nodes; density at the weighted height; a dead node, no frame, no air or no airspeed makes an element give nothing. Rider velocity needs no special lookup: the island solve ends by writing `V + ω×r` into `vel` for every rider, so the pass reads `vel`. Measured: a falling rod's terminal speed matches `sqrt(2mg/(ρ A C))` to under 0.5% (28.2987 against 28.2987 m/s), the hand values for axial, 90°, 10° and 30° match to 1e-7, and the truss's seam force reads the weight minus the air load to within 0.01% in x. The elements enter both hashes only once one exists; the native rod hash `0xa79d7c3b74677923` matches under WebAssembly; the all-live and rigid goldens replay unchanged. No roadmap check is proved by this phase.

## 2026-11-19 (phase 6.3)

- **[action]** 6.3 done at ABI 12 (no command kinds added): `Part.aero`, stations declared by the tank (one per bay, round), truss (solidity 0.4), pod (nose, drag 0.5) and engine (base, `C_base` 0.6); legs, wheels and any segment that declares none get the fallback station sized from the bounding cylinder (`A_front = πr²`, `C_A = 0.8`, `A_plan = 2rL`). `compileCraft`, `compileRover` (opt-in) and flights take an `aero` option; flights default it to `rigid`, so `rigid: false` stays the all-live `0xd92f2aad01c0e048` and `aero: false` keeps the rigid hop at `0x8e49fe2d420d03e2` (both pinned as regressions). Every segment of the hopper, the rover and the tall rocket has an element; the hopper dropped from 6000 m in uniform air reaches its summed-station terminal speed within 2%.
- **[decision]** **A second frame pair in the core.** A tapered pod's single wall line is tilted about 18 degrees, which would turn axial drag sideways. `apply_aero` now adds the direction of a second frame pair when one is given (no new command; the frame record already carries four slots), so the two wall lines cancel their sideways parts. Tested in `aero_station.rs`.
- **[decision]** **Re-recorded golden.** `hard-landing-rigid.rcrd` was re-recorded with the air on; its final hash is now `0xd2e7521031c390b9`. The weak-bridge, tower-collapse and all-live goldens replay unchanged.
- **[decision]** **Tests pinned to the old physics.** The flight thrust-law, sleep switch, vessel-cut and estimate tests are about thrust, switches, cuts and stress, not drag, so they pass `aero: false` (air removes momentum, which they check is kept). The equivalence test (sleeping on against all-live) runs with the air on; its crash-scene bands are widened from 2 beams broken in one run only to 6, and from 6 extra yields to 10, because the chaotic hop measures 5 and 9 with air. No sleep threshold was touched.
- **[finding]** **ER 004's creep is not air's job.** With the air on the five rough 3 m/s spots measure a worst rest speed of 0.155 m/s against 0.175 without it. Joint or hinge damping is the later fix.
- **[caveat]** The engine's `A_base` also feeds the slender-body lift term, with a small wrong sign for a body flying engine-first; the base term acts for either flow direction.

## 2026-11-19 (phase 6.4)

- **[action]** 6.4 done at ABI 12 (no command kinds added): element kind 2, the wing strip, on the 6.2 plumbing (`CMD_ADD_AERO_ELEMENT`, `CMD_ADD_AERO_NODE`, `CMD_SET_AERO_FRAME`). Coefficients `[S, A, C_D0, tau, C_f]`; frame `[trailing edge, leading edge, root, tip]` through the frame record's four slots, all four required (a strip frame with fewer, or with root equal to tip, is rejected). Pure `strip_coefficients` and `strip_force` in `core/src/aero.rs`; `World::aero_mach_clamped` counts strips above Mach 0.85 each step (reset at the start of a step, not hashed, like `clamped_nodes`). Own `sin`, `cos`, `atan2`; no library transcendentals. Tests in `core/tests/aero_strip.rs`: the table over -30 to 90 degrees at M 0, 0.5, 0.7 and 0.9 (linear lift and induced drag below 14 degrees, peak inside 14 to 24, symmetry, flat-plate values from 24), the cos^2 rule of sweep, a rigid flat strip against the formula within 1e-9, twisting the leading-edge node (lift tracks `slope * twist` within 1e-9, sign checked), deflection shifting `alpha` by `tau * delta`, spanwise friction, the Mach counter and its per-step reset, bad frames, same-run hash. The committed goldens send no strip and replay unchanged; `cargo test` passes. No roadmap check is proved by this phase.
- **[decision]** **The chord is made orthogonal to the span** (`c - (c.s) s`) and the span is root to tip as given, so a twisted or sheared leading-edge node tilts the chord about the span axis and `alpha` changes by the twist angle; `n = c x s` and `alpha = atan2(u_p.n, -u_p.c) + tau * delta`. Chosen over orthogonalising the span so the span axis (the load path) stays the one the generator declared. The force acts at the weighted node point, spread by weight, like a station.
- **[decision]** **Mach uses the full air speed** `|u| / a`, not the chordwise part, so a swept wing counts and clamps on the speed the body really flies at; `beta` is held at its M = 0.7 value above 0.7 and the counter has no event. Wave drag stays a later pass.
- **[decision]** **No new command for the deflection.** The element's `deflection` slot already exists and is read by the strip; the command to set it is 6.5's. The deflection test writes the slot directly.
- **[decision]** **Slope and drag follow "Settled" exactly:** `e = 0.8`, stall blend 14 to 24 degrees with a smoothstep, flat plate `C_L = 2 sin cos`, `C_D = 2 sin^2`, and the blend of induced and flat-plate drag by the same weight. Friction acts along the spanwise air part with its own dynamic pressure. A strip with a non-positive aspect ratio gives nothing. Coefficients stay **[assumption]** until 6.9.
