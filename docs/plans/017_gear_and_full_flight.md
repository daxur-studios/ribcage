---
type: Plan
title: Landing gear and a full flight
description: Milestone 14 - the reference plane takes off on its gear, retracts it, flies a circuit, deploys it and lands, plus gear crash cases and a wing broken at the root that folds against the fuselage, all on a page scene with a narrated video.
timestamp: 2026-12-05T12:00:00.000Z
status: active
record: /docs/engineering-records/017_gear_and_full_flight.md
tags: [milestone-14, gear, flight, plane, demo]
---

# Plan 017: Landing gear and a full flight

**TL;DR.** Gear exists in code and tests (Plan 014, 14.5) and has a short scene on the craft page, but nobody has seen a plane take off on it, fly, and land. This plan does that, end to end, and shows it. It first finds why the reference plane's fin snaps off at about step 280 of a 10 s stand, which blocks Plan 016's open L3 rows. It then builds a take-off, a circuit with the gear up, an approach and a landing, plus the crash cases (gear-up belly landing, a hard landing that breaks a gear leg, a wing broken at the root that folds against the fuselage). The last phase is the page scene and a narrated video. The milestone is done when the owner can watch the video and run the page, not when the tests pass.

This is **roadmap milestone 14** (set in the roadmap reset of 2026-12-05, [ER 017](/docs/engineering-records/017_gear_and_full_flight.md)). Its checks are in the [roadmap](/ROADMAP.md).

Builds on: the gear parts and the retract and deploy script of [Plan 014](/docs/plans/014_mechanisms_wheels_and_legs.md) (14.5, `withGear`, `legMech`), the plane and its circuit of [Plan 006](/docs/plans/006_aerodynamics.md), the wheel contact (14.3), self-collision of [Plan 016](/docs/plans/016_self_collision.md) (its open rows 16.2 and L2 are closed or re-homed here), and the [core layout rules](/docs/research/core-data-layout.md) for any core change.

## Owner intent

The roadmap read 98% while visible features were missing. Landing gear is the example: it works in tests, but there is no gear video and no full take-off-and-landing flight. The rule for this milestone is the new rule for all of them: **it ends in something the owner can see in ribcage itself**, a page scene and a narrated video, with nothing from a consuming game needed.

Standing rules: honest numbers (median and fastest, misses written as misses); live deformable beams only, no rigid stand-ins, and every shortcut named on the screen and in the video; numerics decided here against performant, semi-realistic and deterministic, and logged; videos are narrated with local Kokoro, one clip per segment, audio checked non-silent, kept local in `artifacts/videos/`.

## What exists (read before building)

Re-check what your phase touches.

- **The gear plane.** `gearPlaneText` in `src/mech-scenes.ts` adds two wheeled gear legs to the reference plane (`planeGear`: a main pair on the fuselage, a tail pair). `legMech` gives the Retract and Deploy buttons: struts start locked, Retract unlocks and folds them, Deploy swings them out and locks them `DEPLOY_STEPS` (150) later. The craft page `gear` scene runs it, and `mech-gear.rcrd` records 400 steps with a press at 60 and 200. That is a retract and a deploy on the pad, not a flight.
- **Gear tests.** `test/legs.test.ts` J6: the plane retracts and extends its gear, and lands on it at 60 m/s with a 0.3 m drop onto the runway, stroke 0.278 of 0.3 m.
- **Plane flight.** `src/plane-flight.ts` and `src/plane-load.ts` fly the reference plane live with a scripted circuit that replays to one hash natively and in WebAssembly. The page flies it by keyboard. Trim values live in `LIVE_TRIM_DEGREES`.
- **The fin.** Plan 016's ER (2026-12-03 and later) records that the plane and plane-thin fail L3 because the fin snaps off the tail at about step 280 of a 10 s stand **with self-collision off too**. It is a structural failure, not the margin. Nobody has found the cause.
- **Self-collision cost.** A driven gear joint activates its part (16.1). The self stage now has its own grid on relative-speed boxes (ER 016, 2026-12-04), so a gear swing is cheap; `scripts/self-gear-cost.mjs` measures it.
- **Videos.** `scripts/explainers/` holds the demo recipes (`pnpm explainer <name>`), with Kokoro per segment. Videos stay in `artifacts/videos/`.

## Settled before building

- **[decision] Scenes are live and destructible.** No pinned or rigid stand-ins. Where a part is held for a take (a pinned plane at the start of a roll, say), the page and the video name it.
- **[decision] One flight, three ways to see it.** A scripted autopilot flight (deterministic, recorded, replayable on the page), the same scene flown by keyboard, and the crash cases as separate scenes. The recording is the milestone's hash anchor.
- **[decision] Take-off must be earned, not teleported.** The plane starts at rest on a runway of stated length and leaves it under its own engine. If the reference plane cannot get airborne inside the runway, 17.1 retunes the craft (thrust, flap, wing area or runway length) and logs which, with the reason.
- **[decision] The fin is fixed in the craft or the core, whichever the cause says,** and every moved hash is listed old to new once.
- **[decision] The wing-fold proof moves here.** Plan 016's L2 (a soft crash landing breaks one wing root, the wing folds against the fuselage and not through it) is shown on the gear plane. Plan 016's 16.4 guard stays with the engine leftovers milestone unless a crash case here needs it.
- **[assumption]** Runway 400 m flat rock, rotation near 40 m/s, landing sink rate 2 to 3 m/s. The phase that fixes each number logs it.

## Acceptance, decided now

- **G1. The fin stays on.** The reference plane and the gear plane stand 10 s on rock with no break or yield, and Plan 016's L3 plane and plane-thin rows pass or their cause is stated in full.
- **G2. Take-off.** From rest on the runway the gear plane lifts off under its own engine within the runway, with no break or yield, and holds a climb.
- **G3. Gear cycle in flight.** **Not met (2026-12-08):** the swings stay in band, but no circuit with the gear cycled lands clean; the gear is seen folding only in Fly it yourself and the gear-up landing. The gear retracts in the climb and deploys on the approach, with the plane's heading and height inside stated bands during each swing and no energy gain from a stalled servo.
- **G4. Landing.** The plane lands on its deployed gear at a stated sink rate and rolls to a stop with no break or yield, stroke inside the strut's range.
- **G5. Crash cases.** A gear-up belly landing, a hard landing that breaks a gear leg (the leg leaves as its own vessel), and a soft crash that breaks one wing root so the wing folds against the fuselage, with the deepest self penetration under half a node radius.
- **G6. One hash.** The full flight and every crash case end on one hash on 1, 2 and 8 threads, natively and in WebAssembly, and in a headless browser. (Headless-browser half met in 17.5, the rest in 17.4.)
- **G7. Seen.** The page scene runs the flight and the crashes; a narrated video of the flight and the crashes is recorded, audio checked, kept local.

## Who builds what

**Opus** for the fin cause, the take-off and landing feel, the gear-in-flight behaviour and any core change. **Sonnet** for scenes, recordings, determinism runs, the page and the video. **Haiku** for re-records, ticks and indexes. A Sonnet phase hands to Opus when a result is unexplained and says so in the record.

## Phases

- [x] **17.0 The fin** (weight 12, **Opus**). Done 2026-12-07: `placeCraft` dropped the file's pitch, so the plane stood on its nose, toppled and landed on its fin; fixed in the host, L3 passes on both planes, no hash moved ([ER 017](/docs/engineering-records/017_gear_and_full_flight.md)).
  - Reproduce the snap at about step 280 on the reference plane and on the gear plane, 10 s on rock, feature off and on.
  - Find the cause (a beam under load at rest, a trim or damping pass, a gear mount, a break group) with the force on the failing beam against its yield, and fix it in the craft file or the core.
  - Re-run Plan 016's L3 plane rows. List every moved hash old to new, re-recorded once.
  - *Observable:* G1: a 10 s stand with the fin on, and the L3 plane rows passing; the broken beam and its load in the record.
- [x] **17.1 Take-off and climb** (weight 18, **Opus**). Done 2026-12-07: the stock gear plane cannot lift off inside 400 m; retuned (14 m wings, 12 kN, a 4 m tail, a taller fin, longer main legs), it lifts off after 254 m at 35.7 m/s, folds its gear at 30 m and climbs to 150 m with nothing broken (`test/fixtures/takeoff.rcrd`); the pilot flies hands off the ailerons because they reverse ([ER 017](/docs/engineering-records/017_gear_and_full_flight.md)).
  - A runway scene: flat rock, stated length, the gear plane at rest on its wheels.
  - A throttle, rotation and climb script; retune the craft if the roll cannot lift off (logged with the reason).
  - Retract the gear in the climb and hold a climb to a stated altitude.
  - *Observable:* G2 and the retract half of G3: a recording that ends in a climb with the gear up, no break or yield, with the roll length, lift-off speed and altitude in the record.
- [x] **17.2 Circuit, approach and landing** (weight 22, **Opus**). Done 2026-12-07: a full flight standstill to standstill with the gear down (`test/fixtures/flight.rcrd`): touchdown at 0.56 m/s, stroke 0.029 m, stopped 310 m later, nothing broken; the gear cycle in the circuit is not yet stable and is logged as a deviation ([ER 017](/docs/engineering-records/017_gear_and_full_flight.md)).
  - A scripted circuit with the gear up, then the deploy, a glide path, a flare and a touchdown on the runway.
  - Brakes or reverse of thrust for the rollout (whichever the parts support; a parking brake on the wheels if they have none).
  - Tune against the stated sink rate and rollout. The full flight is one recording from standstill to standstill.
  - *Observable:* G3 and G4: one recording of the whole flight, standstill to standstill; the touchdown sink rate, gear stroke and stopping distance in the record.
- [x] **17.3 Crash cases** (weight 18, **Opus** for the numerics, **Sonnet** for the scenes). Done 2026-12-07 for the gear plane's two cases: the main gear's bracket is now a carbon fuse (area 5e-4) that holds the flight and breaks at a 6.2 m/s sink; a straight-in belly landing (gear folded late on the final) slides 164 m to a stop unbroken, and a hard landing at 6.2 m/s snaps the main leg off as vessel 2 and slides 147 m to a stop (`test/fixtures/plane-belly-landing.rcrd`, `plane-hard-landing.rcrd`). The wing-root case stays on Plan 016's reference plane (`self-wing.rcrd`, L2 at the solver rate); its 30 Hz half is milestone 19's. No self-penetration figure exists in the flight result, so G5's penetration column waits for the wing case ([ER 017](/docs/engineering-records/017_gear_and_full_flight.md)).
  - Gear-up belly landing at the flight's approach speed.
  - A hard landing at a stated sink rate that breaks a gear leg; the leg leaves as its own vessel; the plane slides and stops.
  - A soft crash that breaks one wing root with the wing still attached, folding against the fuselage (Plan 016's L2 on the gear plane), at 30 Hz and at the solver rate.
  - *Observable:* G5: three recordings with the break, the new vessel, the deepest self penetration and the wing's final pose in the record.
- [x] **17.4 Determinism and cost** (weight 8, **Sonnet**; **Opus** if a hash differs). Done 2026-12-07: the flight, both crash landings and the take-off end on their hash on 1, 2 and 8 threads in every task order natively (`core/tests/flight_g6.rs`) and in WebAssembly; self-collision is off in all of them, and every phase costs 4.7 to 7.0 ms per step against the plane circuit's 2.2 ms, logged as a miss (the gear plane has 2.6 times the nodes) ([ER 017](/docs/engineering-records/017_gear_and_full_flight.md)).
  - The flight and the three crashes end on one hash on 1, 2 and 8 threads in any task order, natively and in WebAssembly.
  - Step time over the flight and the crashes, with self-collision on, against the plane circuit's 2.2 ms (ER 016) as the reference; a miss is logged with its cause.
  - *Observable:* G6 in Node; a table of ms per step per phase of the flight.
- [x] **17.5 Page scene** (weight 12, **Sonnet**). Done 2026-12-07: the Flight group (Runway flight, Fly it yourself, Gear-up landing, Hard landing, Wing fold) with a chase camera, a status line and named shortcuts; the four recorded scenes end on their recording's hash with no page errors in a headless browser; by eye the plane rolls, lifts, flies and lands, but the gear stays down in the recorded flight, so the fold is seen only through Retract in Fly it yourself ([ER 017](/docs/engineering-records/017_gear_and_full_flight.md)).
  - A "Flight" group on the craft page: Runway flight (autopilot, replayable), Fly it yourself (keyboard, with Retract and Deploy), Gear-up landing, Hard landing, Wing fold.
  - A chase camera that keeps the plane and the runway in view; the status line shows speed, height, sink rate, gear state and phase of flight; the shortcuts are named on the page.
  - The page replays the recorded flight to its hash.
  - *Observable:* in a headless browser every new scene ends on Node's hash with no page errors; by eye in the browser pane: the plane rolls, lifts, the gear folds, it flies, the gear drops and it lands. Screenshots for the record.
- [x] **17.6 Narrated video and wrap** (weight 10, **Sonnet**; ticks, re-records and indexes **Haiku**). Done 2026-12-08: the narrated gear-flight video (163 s, seven segments, audio checked, kept local); the suite through the queue: Rust 508 passed, typecheck clean, TypeScript green on this plan's rows, with two failures owned by other plans (the C4 guard tripped by Plan 027's test split, the debug view cost 2.8 ms against 2 ms from Plan 026) and the known flaky rows; milestone 14 closes on three of four checks, **G3 not met** (the recorded flight keeps its gear down) ([ER 017](/docs/engineering-records/017_gear_and_full_flight.md)).
  - Scope since 2026-12-07: the wing-root crash check moved back to milestone 13 (check 1), so this phase closes milestone 14 on its four other checks; the Wing fold scene stays on the page and may appear in the video, but proves nothing here.
  - A video, about 3 min, landscape: the take-off, the gear folding, the circuit, the landing, then the three crash cases. One Kokoro clip per segment (`daxur tts --engine kokoro --voice af_heart --out <abs.wav> "<text>"`), never `--narration off`, audio stream checked non-silent, kept in `artifacts/videos/gear-flight/`. Shortcuts named in the narration.
  - Suite green through the queue (`cargo test --release`, `pnpm typecheck`, `pnpm test`), the known flaky rows listed.
  - Roadmap checks ticked by what was proven, the two percentages updated, consumer notes updated if anything the game reads changed.
  - *Observable:* the video file with its audio check in the record, the page scene linked from the home page, and the roadmap milestone 14 ticked or its misses listed.

## Traps

- **A scene that only works on the pad.** The gear test is a retract and deploy on the ground. Flying it adds trim shifts as the gear swings, drag changes and a driven joint activating self-collision; measure all three in 17.1.
- **A landing tuned to a lucky seed.** Land at three sink rates and from two lateral offsets before calling it done.
- **A fix that hides the fin.** Do not loosen the L3 rule; find the load.
- **A silent or stand-in video.** Kokoro per segment, audio checked, shortcuts named.

## Not in this milestone

- Fuel use during the flight (milestone 15).
- Engine gimbal, flaps as moving parts, parachutes (milestone 17).
- Game hooks for sound and effects (milestone 18; the page here only shows the status line).
- Autopilot beyond one scripted circuit.

## Open questions

- [ ] Can the reference plane lift off inside 400 m with its current engine and wings? (17.1 measures it; the default is to retune the craft, not the runway.)
- [ ] Does the wheel brake exist as a part, or must 17.2 add one? (17.2 checks first.)
