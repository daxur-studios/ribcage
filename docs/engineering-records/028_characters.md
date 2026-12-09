---
type: EngineeringRecord
title: Characters
description: Evidence and decisions for Plan 028 - the balance assist, gait, damage, pin break, seats, crowd and googly eyes.
timestamp: 2026-12-09T12:00:00.000Z
plans: [/docs/plans/028_characters.md]
tags: [milestone-24, characters, balance-assist, gait, ragdoll, damage]
---

# ER 028: Characters

Append-only. Newest section last.

## 2026-12-09

- **[decision]** Plan 028 drafted from the characters design brief, checked against the code: eleven phases (28.0 to 28.10), the blast phase last before the page and blocked on Plan 022 22.1; rest by parking only, the assist as capped XPBD corrections on the torso with the reaction on the support, its own work counter since the energy monitor is not built, character commands waking one island (`WAKE_CHARACTER = 12`), new events from 19, and the pin break built by extending `joint_dead` to hinges.
- **[result]** 28.0: ABI 42, package 0.7.0 (commands 54 to 56, event 19, `WAKE_CHARACTER = 12`, the character section of the hash and save only once a character exists). Golden hashes, wire, save and ffi tests unchanged; the 43 committed recordings had their ABI field moved from 41 to 42, hashes unchanged. Six native tests plus three WebAssembly tests pass. Two `pnpm test` failures are not from this phase: a browser test hit a locked temp file, and `site.test.ts` C4 complains `collision-browser.test.ts` was edited since a commit.
- **[decision]** The assist is in `solve_island`, after the joints and before ground contacts; work counted as true work, load from the last substep's contact impulses (substep 1 uses weight); `sleep.rs` untouched; a fallen character stays down in this phase.
- **[open]** Not yet done: the energy-balance check, the box-momentum check, the event-layer entry for event 19, and the two reach-ups for tests on 1, 2 and 8 threads from recorded tapes in WebAssembly (only the native thread test exists).
