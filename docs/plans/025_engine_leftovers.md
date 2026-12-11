---
type: Plan
title: Engine leftovers
description: Milestone 19 - the open phases of earlier plans (B3, self-collision cost, the drawn error, the wrong-side guard, Plan 013's last phase), then a pre-plan for rails and time warp and a world save, on a page with a narrated video.
timestamp: 2026-12-05T21:00:00.000Z
status: planned
record: /docs/engineering-records/025_engine_leftovers.md
tags: [milestone-19, cleanup, time-warp, rails, save]
---

# Plan 025: Engine leftovers

**TL;DR.** Two halves:
- **Finish what earlier plans left open.** Each item has its acceptance already written in its own plan, so this plan only collects them.
- **Two new pieces that are still vague:** rails and time warp, and a world save. These are a **pre-plan**: a design phase first, then the build phases are written from it.

Roadmap milestone 19. Drafted before the milestone started.

## Part A: leftovers (planned)

- [x] **25.1 B3 and self-collision cost** (weight 15, **Opus**). Plan 015's B3, and the self-collision cost on the stated scenes. *Observable:* as written in Plan 015, with costs in the engineering record. **Done 2026-12-10 (ER 025): measured. B3 missed and re-stated with its cause (9.2 ms native, 8.9 ms browser); both self-collision rows missed (+12% intact, +72% with one damaged part); the roadmap check stays open. Follow-up 2026-12-10 (2f3f872): the intact row is met (B3 with self-collision on, median 9.53 ms against plain 9.59, 4 threads, 11% busy at start); one damaged part per craft is still missed (21.5 ms, +124%), cause and next step in the ER.**
- [x] **25.2 Drawn error and the wrong-side guard** (weight 15, **Opus**). Plan 015's drawn error, and Plan 016's 16.2 (rest-overlap margin) and 16.4 (wrong-side guard). *Observable:* as written in those plans. *Progress (2026-12-10):* drawn error met in code: the render-origin snap halves to 512 m, and effects and skin near the camera read at most 7.5e-5 m at every distance (test in `test/render-origin.test.ts`, ER). Done 2026-12-10: 16.2 met on today's tree (L3 on all 7 craft since Plan 017's 17.0 pose fix, L4 0.000% more, L5 within m0 plus 2 cm); 16.4 re-stated and met: the core has one fixed 60 Hz step, so the 30 Hz case stays the doubled-speed stand-in, L2 there 0.0771 m against 0.65 of a radius (0.0845 m), and the guard is proven on the push itself (`solver::tests::wrong_side_guard_pushes_back_to_the_recorded_side`), dormant in every scene (ER).
- [x] **25.3 Plan 013, phase 13.7** (weight 10, **Sonnet**; **Opus** for the guards). Cost, guards and the demo. *Observable:* as written in Plan 013. *Done 2026-12-10 (ER 025); the video moves to 25.6.*

Before starting, re-read Plans 013, 015 and 016: any of these may have been done since this plan was written.

- [x] **25.3a Orbital speeds** (weight 5, **Opus**; added 2026-12-11 at the owner's request, before 25.4). The movement clamp (`max_speed`, 1000 m/s) was on absolute speed, so a rocket could never pass 1 km/s; a consuming game needs 2 to 8 km/s.
  - The clamp measures from each island's mass-weighted mean velocity at the step's start (`solver::clamp_frame`); an island holding a pinned node measures from rest, so anchored scenes clamp exactly as before. A craft coasting as one piece is never clamped; a part flying off within it still is.
  - `CMD_SET_MAX_SPEED` (kind 61, ABI 46, package 0.11.0) lets the host set the limit; `CommandBatch.setMaxSpeed`.
  - Positions are f64, so a craft 1000 km out still resolves 2.3e-10 m; no velocity frame or extra rebase is needed for the solve.
  - *Observable:* a ringing free truss at 6 km/s for 3 minutes: no clamp, no yield or break, beam lengths within 0.1 mm of the same truss at rest, internal energy never rising (`core/tests/orbital_speed.rs`). A node flung within a coasting truss is clamped relative to it. The committed recordings replay to the same hashes. *Done 2026-12-11 (ER 025).*

## Part B: rails, time warp and save (pre-plan)

- [ ] **25.4 Rails and time warp** (weight 25, **Opus** designs; build split after).
  - **The idea.** A vessel far from anything and not under thrust packs into one rigid body and leaves the solver. The core moves the packed body on a Kepler path about Plan 020's planet centre (review, 2026-12-05: a host path would put one recorded command per body per warp step in every recording, and its maths would sit outside the determinism rules). It unpacks when it nears ground, another vessel or the air, or when the player acts.
  - **The propagator:** universal-variable Kepler with Stumpff functions, from the core's own maths, so one path covers ellipse, parabola and hyperbola. A periapsis check unpacks before the path enters the ground or the air. `CMD_STEP_WARP` advances packed bodies by a whole number of 1/60 s steps.
  - **Design first (pre-plan).** Write a short brief deciding:
    - when a vessel may pack (sleeping? no thrust, no contact, above the air?);
    - how the shape is frozen and restored with no pop (the body machinery from sleep);
    - the command the host uses to set a packed body's position, velocity and spin each warp step, and how it is recorded;
    - time-warp steps: physics warp at 2× and 4× runs that many ordinary 1/60 s steps per frame, never a longer step; packed warp from 10× to 1000× calls the propagator;
    - what the hash covers while packed.
  - *Observable for the design:* the brief and the build phases written into this plan.
  - *Observable for the build (once written):* the roadmap check. A craft packs into one rigid body, moves on its path or warps at 10× to 1000×, and unpacks with no energy gain, no joint break and its shape within a stated tolerance. An orbit is kept for 100 orbits with drift under a stated bound. One hash on replay.
- [ ] **25.5 World save** (moved to [Plan 024](024_game_hooks.md), phase 24.7, on 2026-12-07, so a consuming game gets saves with the API; the text below is kept as its brief) (weight 20, **Opus** for the format, **Sonnet** for the host).
  - A snapshot of the full core state, versioned and loading to the same hash. It serialises every persistent field: warm starts, sleep timers and the parked list, latches, pool state, fuel, the deform grid and patch, the planet, and every counter that feeds a later step (review, 2026-12-05). A test lists the `World` fields and fails when a new one is not saved.
  - It differs from a recording, which replays commands from the start.
  - Pre-plan: decide whether the snapshot is the core's own byte layout or a stated format, and how it survives an ABI bump.
  - It must hold wrecks: broken and bent beams, split vessels, and the dented ground.
  - *Observable:* save a world of wrecks mid-run, load, and run on: the hash equals the unbroken run's at every later step; a save from the previous ABI either loads or is refused with a clear message.
- [ ] **25.6 Page and video** (weight 15, **Sonnet**; ticks **Haiku**). *Observable:* the leftover scenes and, if built, an orbit on rails with a warp control and a save and load button; a narrated video kept local, with audio checked; the roadmap's checks ticked.

## Open questions

1. **Where does the orbit path live?** Decided (review, 2026-12-05): in the core, as above. The roadmap's Later line is changed to match.
2. **Save format.** Default: the core's own versioned bytes, with no promise across ABI versions beyond a clear refusal.

## Rules this plan keeps

- Rails never change a vessel's shape; it leaves and returns exactly as it was.
- A packed body moves only by the core's propagator and recorded warp commands, so replays are exact.
