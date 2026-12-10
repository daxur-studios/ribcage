---
type: Plan
title: Fuel and staging
description: Milestone 15 - tanks that drain, engines that burn by a stated flow, mass that falls with no energy gain, a decoupler part and a staging list, and a two-stage rocket that stages in flight, on the craft page with a narrated video.
timestamp: 2026-12-05T21:00:00.000Z
status: done
record: /docs/engineering-records/021_fuel_and_staging.md
tags: [milestone-15, fuel, staging, decoupler, rockets]
---

# Plan 021: Fuel and staging

**TL;DR.** Today thrust is a plain force and mass never changes (`core/src/thrust.rs`: "no gimbal and no fuel flow"). This plan adds fuel to the core:
- **Tanks and feeds:** a tank is a set of nodes holding fuel, and a feed links an engine to its tanks at a flow rate.
- **Draining:** each step the core takes fuel from the tanks by throttle and lowers the tank nodes' mass, keeping their velocity, which is what happens when mass leaves at the local speed.
- **Decoupler:** a decoupler is a part whose seam is a break group that a command fires, with an optional stated separation push.
- **Staging list:** the staging list lives in the craft file.

The milestone ends with a two-stage rocket that stages in flight on the craft page, with a narrated video.

Roadmap milestone 15. Weight 7. It comes after milestones 20 and 14. This plan was drafted before the milestone started, so its first phase re-reads the code.

## What is true today (read 2026-12-05)

1. `CMD_SET_INV_MASS` changes one node's mass and calls `segment_mass_changed` and `body_node_changed`. For a node in a sleeping body, `body_node_changed` detaches the node and rebuilds the whole rigid group (`body.rs`). That is correct, but far too costly to run for every tank node every step.
2. Thrusters are a tail and a head node with a maximum thrust and a throttle, added as external force each step.
3. Break groups exist (`CMD_ADD_BREAK_GROUP`, `CMD_ADD_GROUP_BEAMS`, ABI 26): beams that break together once a share of them has broken. `CMD_BREAK_BEAM` breaks one beam by command. Vessel splitting by connectivity exists and is proven to keep momentum (milestone 5).
4. The craft file has a closed list of part types (17) and named actions (version 2 or later).

## Decisions taken here

- **Fuel lives in the core, not the host.** Driven from the host, fuel would be one `CMD_SET_INV_MASS` per tank node per step in every recording, and it would wake sleepers. In the core it is two new commands and replays from the start state.
- **Mass leaves at the local velocity.** Thrust is already the separate force, so a node keeps its velocity when its mass drops. Momentum then falls by exactly the mass that left times its velocity, and kinetic energy can only fall. A sleeping body updates its mass, centre and inertia in place and keeps its angular velocity, without rebuilding the group. Phase 21.1 writes that path.
- **A tank's fuel spreads over its nodes by a fixed share** set at build (the generator's node mass shares). It does not slosh. Sloshing is Later.
- **A decoupler fires through its break group**, so the split is the existing connectivity split. The separation push is an explicit impulse pair with a stated energy, logged as energy added on purpose.

## Phases and acceptance

- [x] **21.0 Re-read and fix the ABI** (weight 5, **Opus**). Confirm the facts above against the code at the time; name the commands, with ABI numbers after milestone 20's, and the events. *Observable:* one engineering-record line. *Done 2026-12-09:* the facts hold; `refresh_body` is the in-place update; commands 54 to 56, events 16 and 17, ABI 42 then 43.
- [x] **21.1 Tanks, feeds and flow** (weight 20, **Opus**).
  - **Change:**
    - `CMD_ADD_TANK` (nodes with shares, dry mass, fuel mass).
    - `CMD_ADD_FEED` (thruster, tanks in draw order, flow at full throttle).
    - Each step, before thrust (review, 2026-12-05): draw `throttle × flow × Δt` from the tanks in order and set the node masses, so the step's thrust acts on the mass it actually has and a feed that empties mid-step gives only the thrust its last fuel pays for.
    - A body whose riders changed mass is refreshed once per body per step, after all feeds have drawn, never once per tank.
    - On an empty feed the throttle goes to zero and an `EVENT_FLAMEOUT` is sent.
    - The in-place body mass update for sleeping tanks.
    - Fuel is hashed.
  - *Observable:*
    - Burn to empty: the tank reaches its dry mass within 0.1% and the engine stops at the stated step.
    - No energy gain on a burning, clamped rocket.
    - A sleeping tank drained by a valve-like command keeps momentum to 1e-12 and does not rebuild its group (counted).
  - *Done 2026-12-09:* `core/tests/fuel.rs` (9 tests) and `test/fuel.test.ts`. Commands 57 to 59 and ABI 43, because characters holds 54 to 56 and ABI 42 on its branch (see the record).
- [x] **21.2 Rising acceleration** (weight 10, **Opus**). *Observable:* the tall rocket burning on the pad and then free: acceleration matches thrust over current mass minus gravity within 0.5% at five times during the burn.
  - *Done 2026-12-09:* `test/rising-acceleration.test.ts` with `fuelTallRocket` and `runRocketBurn` in `src/tall-rocket.ts`. Off by at most 0.001% at t+1, 3, 5, 7 and 9 s after release, air off. Decoupler numbers move to ABI 45 and package 0.10.0, since characters took 44 and 0.9.0.
- [x] **21.3 Decoupler part and staging** (weight 20, **Sonnet** for the part generator, **Opus** for the fire command and the separation push).
  - **Change:**
    - A decoupler part: two rings and a seam of beams in one break group.
    - `CMD_FIRE_DECOUPLER`: break the group, then apply the push.
    - `EVENT_STAGED`.
    - A staging list in the craft file: an ordered list of action sets.
  - *Observable:* a two-stage rocket on the pad split by a Stage button gives two vessels whose masses sum to the whole within 3 ulp, with momentum kept to 1e-12 apart from the stated push.
- [x] **21.4 The craft file** (weight 10, **Sonnet**). Add fuel levels, feeds, decouplers and the staging list (a version bump). *Observable:* the two-stage file loads and saves back byte for byte and compiles to the same commands as the rocket built in code. Older files load unchanged.
- [x] **21.5 Two-stage flight** (weight 15, **Opus** for the flight script and tuning, **Sonnet** for the scenes).
  - The rocket lifts off and stages at a stated altitude.
  - The spent stage falls and crashes, and the upper stage burns on.
  - *Observable:* the scene replays to one hash, the spent stage hits the ground and breaks, and the upper stage keeps climbing until its own burnout.
  - *Done 2026-12-09:* `src/two-stage-flight.ts` and `test/two-stage-flight.test.ts` (7.7 s). It stages at 401.3 m (stated 400 m), the spent stage hits at 95 m/s and breaks (72 beams, 5 vessels), and the upper stage climbs every second to burnout at 5281 m. The upper engine sits on the decoupler by a new engine option, `nozzlePort`.
- [x] **21.6 Determinism and cost** (weight 5, **Sonnet**; **Opus** if a hash differs). *Observable:* every new scene gives one hash on 1, 2 and 8 threads and in WebAssembly, and fuel flow adds under 1% to the tall rocket's step.
  - *Done 2026-12-09:* `test/fuel-threads.test.ts` tapes the four new scenes in WebAssembly and the planet tape replay runs them natively on 1, 2 and 8 threads: one hash each. Fuel takes 0.77% of the tall rocket's step (median of 9, by a new fuel timer in the step's profile; `core/examples/fuel_cost.rs`).
- [x] **21.7 Page and video** (weight 15, **Sonnet**; ticks and re-records **Haiku**). *Observable:*
  - The craft page has a Rockets group: "Burn to empty", "Tall rocket burn", "Two-stage rocket" (with a Stage button) and "Two-stage flight".
  - A fuel gauge per tank.
  - A narrated video kept local, with audio checked.
  - The roadmap's five checks ticked.
  - *Done 2026-12-10:* the Rockets group and per-tank gauges on the craft page (`src/rocket-page.ts`, `test/rocket-page.test.ts`), a narrated 82 s video kept local (12 of 12 segments framed and drawn, audio −23 dB mean), the full TypeScript and Rust suites at the milestone end.

## Open questions

1. **Does a rocket on the Tiny planet stage too?** Default: one scene, "Two-stage flight" on the 250 m planet, if milestone 20 is done. Gravity from the centre needs no extra work.
2. **Fuel crossfeed between stages?** Default: no. One feed draws its tanks in order. Crossfeed is Later.

## Rules this plan keeps

- Deterministic: fixed tank and feed order, and fuel in the hash.
- Mass change adds no energy. Only the stated separation push adds energy, and it is logged.
- No old recording changes. A world with no tank hashes as before.
