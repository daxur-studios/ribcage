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

- [x] **25.4 Pack and unpack for rails** (weight 25, **Opus**; narrowed 2026-12-11, ER 025).
  - **Narrowed.** A consuming game already has rails: it runs the Kepler paths and time warp itself. The core therefore does not propagate orbits; it packs a vessel out of the solve, holds it still, and unpacks it where the host's path says. Physics warp at 2× and 4× is the host stepping 2 or 4 ordinary 1/60 s steps per frame; packed warp is the host's rails. No warp command is needed.
  - **The brief** (`core/src/pack.rs` module docs hold the full text):
    - *When:* the host decides. The core refuses only what it cannot hold: a dead or packed node, a vessel with a pinned node, a thruster on it with throttle above zero, a body shared with another vessel, no mass.
    - *Pack* (`CMD_PACK_VESSEL` 62): the rigid state by the sleep switch's formulas (mass, centre, velocity, spin, inertia about the centre), every node flagged packed, velocities zeroed, positions and rotations kept bit for bit. A parked vessel is unparked first. The host reads the record (`rc_pack_ptr`, `World.packed()`).
    - *While packed:* its islands are skipped (no solve, gravity, ground or water), the contact search leaves it out (other craft pass through), sleep, park and the estimate leave it alone, and a throttle above zero on it is refused.
    - *Unpack* (`CMD_UNPACK_VESSEL` 63, velocity and spin): an optional staged `CMD_SET_MOVE` moves it about its pack centre (the teleport's exact rigid move), then every node and body takes `V + ω × (x − c')`. The kinetic energy is the host's; internal ringing is dropped, never added.
    - *Recording:* one command to pack, two to unpack, none per warp step. *Hash:* the packed flag with the node flags, and the records once any pack ran; worlds that never pack hash as before.
  - *Observable:* `core/tests/pack.rs` and `test/pack.test.ts`. A packed truss does not move one bit in 600 steps. Unpacked in place, its momentum and spin match the packed ones to 1e-9 and its energy does not rise. Unpacked 1000 km away and turned 2 rad, its shape holds to 1e-6 m (measured 5.9e-11 m). A body craft packs and unpacks with its momentum kept. Nothing breaks in the 600 steps after. A live node passes through a packed one. The refusals change nothing. Replay and save mid-pack keep every hash. *Done 2026-12-11 (ER 025).*
- [ ] **25.5 World save** (moved to [Plan 024](024_game_hooks.md), phase 24.7, on 2026-12-07, so a consuming game gets saves with the API; the text below is kept as its brief) (weight 20, **Opus** for the format, **Sonnet** for the host).
  - A snapshot of the full core state, versioned and loading to the same hash. It serialises every persistent field: warm starts, sleep timers and the parked list, latches, pool state, fuel, the deform grid and patch, the planet, and every counter that feeds a later step (review, 2026-12-05). A test lists the `World` fields and fails when a new one is not saved.
  - It differs from a recording, which replays commands from the start.
  - Pre-plan: decide whether the snapshot is the core's own byte layout or a stated format, and how it survives an ABI bump.
  - It must hold wrecks: broken and bent beams, split vessels, and the dented ground.
  - *Observable:* save a world of wrecks mid-run, load, and run on: the hash equals the unbroken run's at every later step; a save from the previous ABI either loads or is refused with a clear message.
- [x] **25.6 Page and video** (weight 15, **Sonnet**; ticks **Haiku**). *Observable:* the leftover scenes and, if built, an orbit on rails with a warp control and a save and load button; a narrated video kept local, with audio checked; the roadmap's checks ticked. **Done 2026-12-12 (ER 025): the craft page's "Warp on rails" scene with Warp 10×, 100×, 1000× and Stop warp; a new Stability group (pinned wing and 20 m tower, structural damping off and on) for Plan 013's 13.7; three narrated shorts kept local (Warp, leftovers, Stability), audio checked. Save and load stay with Plan 024's world save. Three roadmap checks ticked; B3 stays open (one damaged part per craft, +124%).**
- [ ] **25.7 Many resting pinned structures** (weight 10, **Opus**; added 2026-12-12 from a consuming game's report: a city of 12 to 40 pinned truss towers costs step time at rest, collision about half of it). Three causes, read in the code, not yet measured:
  - A segment holding a pinned node is never sleep-eligible (`sleep::sleep_eligible`), so `setSleeping(true)` never rests a pinned tower; only `'park'` does.
  - Under `'park'`, any command outside the exempt and own-island lists (`park::park_after_command`) wakes every parked island, `CMD_SET_AERO_DEFLECTION` included, so a plane steering each frame unparks the whole city every step. Give each such command the island it touches, as joint targets already do.
  - The vessel-pair sweep (`collide.rs`) still pairs two vessels that are both parked or asleep and rebuilds their boxes from every surface feature each step; skip a pair when neither side can move, and keep a resting vessel's box.
  - Hashes of scenes that send mode 2 or sleep pinned segments may move; say which in the version table.
  - *Observable:* a scene of 32 pinned trusses and one plane sending `setAeroDeflection` every step: once settled, step time within 10% of the plane alone, with `collide` on; every committed recording replays to its hash or the moved ones are named; one hash on 1, 2 and 8 threads and in WebAssembly.

## Open questions

1. **Where does the orbit path live?** Decided (review, 2026-12-05): in the core, as above. The roadmap's Later line is changed to match.
2. **Save format.** Default: the core's own versioned bytes, with no promise across ABI versions beyond a clear refusal.

## Rules this plan keeps

- Rails never change a vessel's shape; it leaves and returns exactly as it was.
- A packed body moves only by the core's propagator and recorded warp commands, so replays are exact.
