---
type: EngineeringRecord
title: Landing gear and a full flight
description: Evidence and decisions for Plan 017 (milestone 14), and the record of the 2026-12-05 roadmap reset around visible results.
timestamp: 2026-12-05T12:00:00.000Z
plans: [/docs/plans/017_gear_and_full_flight.md]
tags: [milestone-14, gear, flight, roadmap-reset]
---

# ER 017: Landing gear and a full flight

Append-only. Newest section last.

## 2026-12-05 - roadmap reset

- **[decision]** The roadmap read 98% because it scored headless engine checks, while visible features were missing or never demoed (landing gear has tests and a pad scene but no flight and no video). New rule: every milestone ends in something visible in ribcage itself, a craft-page scene or a demo page plus a narrated video, and passing tests alone never finishes one. Nothing may need a consuming game to be seen.
- **[action]** Roadmap rewritten: the history-laden summary replaced by a short one (the history is in the milestone rows and the engineering records 013 to 016), a "Known flaky or failing tests" list added, version 1 redefined, milestones 14 to 19 added, and the overall percentage re-scored by ticked checks only. See the roadmap for the numbers.
- **[action]** Stale open questions cleared: the spec's Jolt question (never used), hosting and headers (islands go to workers as copies, Plan 008) and the performance budget (Plan 008) answered; the 2D bridge builder is a test bed (Plans 002, 003, 004 ticked); Plan 003's resting pile answered by 8.8; Plan 004's fuel question moved to milestone 15; Plan 013's hash question answered by 13.6; Plan 016's fold angle (10 degrees) and on-by-default questions answered. Wrecks in saves and planet rotation moved to milestone 19.
- **[action]** Plan 017 written for milestone 14. Phase weights total 100: 17.0 12, 17.1 18, 17.2 22, 17.3 18, 17.4 8, 17.5 12, 17.6 10.
- **[note]** Plan 016's L2 wing-fold proof and the fin-snap follow-up (ER 016, 2026-12-03) are now Plan 017's 17.3 and 17.0.
- **[decision]** Re-weighting, 98% to 57%: the old score counted headless engine checks, so milestones 14 to 19 were added (gear and a full flight 8, fuel and staging 7, explosions 7, control parts 6, game hooks 4, engine leftovers 6), the weights of milestones 0 to 11 were scaled to a combined 55 keeping their relative sizes, milestone 12 (weight 4) and 13 (weight 3) are scored by ticked checks only (2 of 4 and 0 of 3), and their open checks moved to 14 and 19, counted once where they were. Overall = (55 + 4 x 0.5 + 0) / 100 = 57%.
- **[decision]** Version 1 versus Later: time warp on rails and saving wrecks stay in version 1 (milestone 19); round-planet gravity and rotation, orbit propagation in the core, detail levels for distant craft, collision inside one part and threads inside one island go to Later.

## 2026-12-07 - 17.0 the fin

- **[action]** Roadmap "Where we are" refreshed first (it still read 55% and phase 26.2; milestone 22 is done and overall is 58%).
- **[finding]** Reproduced with `scripts/fin-probe.ts` (the L3 stand: flat rock, sleeping on, craft contact on, 600 steps): the reference plane breaks 22 beams with the first at step 279, the thin plane 25 from step 278, self-collision off and on alike. The gear plane yields 6 beams and breaks none. Before the snap the worst beam in the whole craft sits at 5% of yield for 278 steps, then nine fin beams pass yield in one step. No sleep, wake, freeze or contact event fires near it.
- **[finding]** **Cause: the plane was never standing on its wheels.** `placeCraft` (`src/landing.ts`), which `prepareDrop` uses to move a craft to its spot, rewrote the file's `place` as `{x, y, z, yaw}` and dropped `pitch`. The plane files carry `pitch: -1`, the quarter turn that lays the fuselage flat, so every drop spawned the plane in its build frame: upright on its nose, centre of mass 4.7 m up, engine at 8.9 m. It tipped like a pencil (tail speed 0.02 m/s at step 20, 6.6 m/s at step 278) and hit the rock fin first at step 279, at about 6.6 m/s downward. No beam was overloaded at rest, so it was neither a beam, a damping pass, a gear mount nor a break group; the fault was in the host's placement, not the craft file or the core.
- **[decision]** Fix in the host: `placeCraft` keeps the file's `pitch`. A move changes where a craft stands, never which way up it is. No core change, no ABI change. The probe's `nopitch` argument drops the pitch on purpose and still reproduces the snap.
- **[finding]** After the fix, 10 s on rock, self-collision off and on: plane, thin plane and gear plane all 0 yields, 0 breaks; the fin's worst beam peaks at 1.5 to 1.7% of yield, the whole craft's at 9% (a gear bracket). `test/self-collision-l3.test.ts` passes all 7 catalogue craft (the plane and thin plane rows were listed misses since Plan 016's 16.2): self impulse on 0 for both planes, no new yields or breaks, plane drift -98 J, thin plane +159 J (the same with it off; L3 compares on against off), off-run excess 3.7 mm and 41.1 mm.
- **[note]** The same bug touched every other pitched craft moved through `placeCraft` or `prepareDrop`: the raft (`pitch: 1`) and any page scene that drops a plane on the pad. Those scenes now spawn the right way up.
- **[finding]** Suite through the queue: `pnpm typecheck` passes; `pnpm test` 829 tests, 797 pass, failures only the four K7 far rows (15.8 result) and the page's `headon` scene in `collision-browser`, which printed nothing within 120 s under load and passes alone in 2.4 s (two rovers, no pitch; the same scene passed its hash in the next test). **No pinned hash or recording moved**: "the fixtures are what this build records" passes, so no committed scene had dropped a pitched craft through `placeCraft` into a pinned value. No Rust change, so `cargo test` was not re-run.
- **[note]** Roadmap milestone 14 check 1 stays unticked: the stand now holds, but the check also needs the "Plane on the runway" page scene and the video (17.5, 17.6). The L3 line left the known-failures list.
- **[note]** Seen in passing, not this phase's: in the L3 table the compact hopper's tail RMS is 2.5 m/s and the rover's 0.18 m/s on and off alike (they are not at rest after 10 s); the thin plane's off-run energy drift is +159 J.
