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
