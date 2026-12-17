---
type: Plan
title: Physics warp
description: Milestone 25 - warp a live craft faster than 2x by running more ordinary 1/60 s steps per frame, measure the ceiling per kind of craft, cap it on the craft page by measured cost and a host policy, and let a packed craft burn its engines on rails in vacuum.
timestamp: 2026-12-12T18:00:00.000Z
status: planned
record: /docs/engineering-records/029_physics_warp.md
tags: [milestone-25, warp, performance, rails, page]
---

# Plan 029: Physics warp

**TL;DR.**
- Today the craft page tops out at 2×, and at most 8 steps run per frame (`MAX_STEPS_PER_FRAME` in `web/craft3d.ts`). The debug and planet pages offer up to 16× and "Fastest".
- Nothing measures how high physics warp can go for a given craft, so there's no limit or rule behind those numbers.
- This plan covers three things:
  - It measures the ceiling.
  - It lets the craft page warp up to that ceiling.
  - It adds the one thing step-repeating cannot reach: a long engine burn in vacuum at 100× or more, on rails.

Roadmap milestone 25, weight 3. It is planned after milestone 17, so the gimbal and RCS exist before long burns.

## Decisions taken up front

- **Physics warp runs more steps, never longer ones.** Every step stays 1/60 s and warp only raises how many run per frame. A run at N× is the same run as at 1×, step for step, with the same hash, only sooner. Raising the step size was ruled out because stiff beams would ring or break and the result would change, which breaks determinism (spec rule).
- **The ceiling is CPU cost, not physics.** How many steps fit in a frame depends on node count, contacts, aero elements and how much is asleep. A rocket in vacuum skips contact and aero, so it warps higher than a rover on terrain. The page measures cost and offers what fits.
- **Situation limits are host policy, not core rules.**
  - Warp does not change the result, so a cap such as "4× while touching the ground or in thick air" only shapes play: there is time to react, and the warp does not suddenly stall.
  - The host gets a small policy function with a default, which a consuming game can replace.
  - The core gains nothing for this.
- **A burn on rails trades flex for speed.**
  - A packed craft is one rigid body, so it does not bend during the burn.
  - That is acceptable in vacuum with no contact, where a straight burn barely loads the structure.
  - Packing still refuses in air and near ground.

## Phases and acceptance

- [x] **29.1 Cost sweep** (weight 25, **Sonnet**). Done 2026-12-15 (ER 029): the table of costs and ceilings is there; the hash test passes.
  - Measure the cost of one step, native and in WebAssembly in the browser, for each of these scenes:
    - a rover on terrain
    - the plane in flight
    - a rocket climbing in air
    - the same rocket in vacuum
    - six parked craft, asleep
    - a large craft (the 12.x scale craft)
  - From each cost, work out how many steps fit in a 12 ms budget, out of a 16.7 ms frame.
  - Pin that a run of N steps per frame gives the same hash as 1×, through the page's catch-up path (`owed`, `MAX_STEPS_PER_FRAME`).
  - It is a slow test, so it reports progress (`test/progress.ts`) and runs through the queue.
  - *Observable:* a table in the ER, giving cost per step and steps per frame for each scene; the hash test passes.
- [x] **29.2 Warp on the craft page** (weight 25, **Sonnet**). Done 2026-12-16 (ER 029): the rate menu to Max, the cap from the measured step time, the policy and the status line; thresholds logged there. Not yet seen on a real page with the frame rate held (29.4's video).
  - The rate menu gains 4×, 8×, 16×, 50×, 100× and "Max".
  - The cap on steps per frame is set from the measured step time each second rather than fixed at 8, so "Max" is as fast as the frame allows.
  - The status line shows the asked and real rate, and says why it is limited: CPU or policy.
  - Add a host `warpPolicy(read) → max rate` with a default:
    - 4× while any part touches ground or water
    - 4× above a stated dynamic pressure
    - otherwise no cap
  - The thresholds are decided in this phase from the 29.1 table and logged.
  - Slow-mo at touchdown still wins over warp.
  - *Observable:* at least three scenes (rover, plane, rocket in vacuum) each reach their measured ceiling on the page with the frame rate held, and a page test checks the policy cap.
- [ ] **29.3 Burn on rails** (weight 35, **Opus**). This phase starts with a short design pass.
  - **Packing a running engine.** Today packing refuses a vessel whose thruster throttle is above zero (ER 025). The design says what a packed vessel needs so the host's rails can carry it under thrust:
    - total thrust as a force through the centre of mass, with attitude held fixed during the burn
    - fuel drawn per rails step, so mass falls
    - a refusal when the craft is in air or touching anything
  - **Rails integrator.** The page's rails (`src/warp-scene.ts`) integrate thrust and gravity toward the centre. Fuel and mass change go through the same core path as staging (milestone 15) so that no energy is gained.
  - *Observable:* a long vacuum burn run two ways, in full physics at 1× and packed on rails at 100× or more:
    - end speed within 0.5%
    - fuel used within 0.5%
    - end position within a stated tolerance, decided against the burn length
    - on unpack: no energy gain, no beam broken, shape within 1e-6 m
- [ ] **29.4 Page and video** (weight 15, **Sonnet**; Haiku for ticks).
  - The Warp scene gains a "Long burn" option, alongside a warp-rate demo across the 29.1 scenes.
  - One narrated video (Kokoro, one clip per segment), with its audio checked and the file kept local.
  - Tick the roadmap checks.
  - *Observable:* both shown on the craft page; the video plays with its narration.

## Out of scope

- Raising the step size, or adaptive time steps.
- Warp that skips physics for a craft in air or on the ground. Rails stay vacuum-only; a consuming game owns its own rails rules.
- Orbit propagation in the core. Rails belong to the host (Plan 025, 25.4).
