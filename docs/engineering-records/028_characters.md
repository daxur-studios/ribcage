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
- **[result]** 28.0 owed checks closed: energy balance (a shove's gain stays within the declared shove plus assist work, 0.5 J slack), a character walking at 1 m/s on a 500 kg pedestal on frictionless ground (0.85 m walked, pedestal 5 cm back, centre of mass held to 0.1 %), and event 19 in the TypeScript event layer (`EVENT_KIND_MAX` 19, kinds 16 to 18 named empty). Still open: a recorded-tape replay on 1, 2 and 8 threads in WebAssembly (only the native thread test exists).
- **[result]** 28.0 merged with master's fuel (21.1): ABI 44, package 0.9.0; commands 54-56 (characters) and 57-59 (fuel), events 16 (flameout) and 19 (fell); the 43 recordings only had their ABI field moved to 44. Checks: character 8, fuel 9, threads 20, planet threads, game hooks, wire and save, ffi, package all green; `pnpm test` fails only C4 and the four K7-far todo cases already listed as not ours.
- **[result]** 28.1: ABI 45, package 0.10.0 (event 20, `EVENT_CHARACTER_STOOD`; state 2 rising; a step timer in the character record, hashed and saved only with a character; the 43 recordings had their ABI field moved to 45). Get-up on flat ground and at three places on the tiny planet ends upright within 180 steps of the fall with one fell and one stood event; a zero dial stays down; a 300 kg slab across the lying body keeps it down for 20 s with no stood event; one hash on 1, 2 and 8 threads; the event through WebAssembly. Tuning: hover cap 0.5 times and scaled by how upright the torso is (1.5 times launched it), stood only when spin and speed are under 0.4 (else it re-fell), twist ramp 20 steps to fit the 3 s. The TypeScript default human had weaker caps than the plan (twist 300, hover 2500, push 400, 0.7 rad) and could not get up; set to the plan's 620, 1400, 350 and 60°. `pnpm test` fails only C4, the four K7-far cases and one browser test hitting a locked temp file (EBUSY), none from this phase. Still open: a recorded-tape replay on 1, 2 and 8 threads in WebAssembly.
