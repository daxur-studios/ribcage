---
type: Research
title: Event inventory
description: Plan 024 phase 24.0 - every event kind the core sends at ABI 39, its fields and when it fires, the gaps a consuming game needs filled, and the kind numbers fixed for the new events.
timestamp: 2026-12-07T00:00:00.000Z
plans: [/docs/plans/024_game_hooks.md]
tags: [milestone-18, events, api]
---

# Event inventory (ABI 39)

Read from `core/src/event.rs`, `core/src/sim.rs` and the raisers they name, on 2026-12-07.

## The record

Every event is one 24-byte record: `kind: u32`, `index: u32`, `step: u64`, `value: f64` (`core/src/event.rs`, `Event`). The host reads them after a step through `rc_event_count` and `rc_events_ptr`; `Core.events(h)` in `src/core.ts` copies them into a new array of objects on each call. The list is cleared at the start of each step. It has no cap and no overflow count.

## Kinds today

| Kind | Name | `index` | `value` | Fires | Raised in |
| --- | --- | --- | --- | --- | --- |
| 1 | `EVENT_YIELD` | beam | total strain | a beam first reaches its yield force | island solve (`failure.rs`) |
| 2 | `EVENT_BREAK` | beam | total strain | a beam's strain passes its break value | island solve; the break-group pass (`break_group.rs`) |
| 3 | `EVENT_FREEZE` | island's lowest movable node | substep number | a bad number froze an island | island solve |
| 4 | `EVENT_WAKE` | segment | `WAKE_*` reason | a sleeping segment woke | sleep before and after the solve |
| 5 | `EVENT_SLEEP` | segment | last reading as a share of yield | a segment went to sleep | sleep after the step |
| 6 | `EVENT_SPLIT` | new vessel | parent vessel (`NO_VESSEL` if none) | a piece fell away as its own vessel | vessel check after the solve |
| 7 | `EVENT_VESSEL_SEGMENT` | segment | its vessel | one per segment of the new vessel, right after its split | vessel check |
| 8 | `EVENT_COMPARTMENT_BREACHED` | compartment | opening area, m² | a hull beam of the compartment broke | breach pass |
| 9 | `EVENT_CONTACT_BEGAN` | lower vessel | higher vessel | two vessels began to touch (contact search) | contact search (`collide.rs`) |
| 10 | `EVENT_JOINT_BROKEN` | joint | break torque, N·m | a locked joint let go | island solve |
| 11 | `EVENT_PARK` | island's lowest movable node | movable node count | an island parked | park pass |
| 12 | `EVENT_UNPARK` | island's lowest movable node | wake reason | a parked island woke | park pass |

**Order inside one step:** teleport events queued by a command, then parking and sleep wakes before the solve, then contact-began, then the islands' events (yield, break, freeze, joint broken) in island order, then group breaks, breaches, splits with their segments, then sleeps and parks after the step. The order is fixed by code order and island order, so it is the same on any thread count.

## Added in 24.1 (ABI 40)

| Kind | Name | `index` | `value` | Fires | Raised in |
| --- | --- | --- | --- | --- | --- |
| 13 | `EVENT_IMPACT` | row in `Core.impacts` | summed normal impulse, N·s | per step, one row per vessel pair (or vessel and ground) per island, from contacts closing at 1 m/s or more at the step start | after the island merge (`hooks.rs`) |
| 14 | `EVENT_SPLASH` | row in `Core.splashes` | fastest speed through the surface, m/s, positive entering | per step, one row per vessel and direction, from nodes crossing the water at 1 m/s or more | after the merge (`hooks.rs`) |
| 15 | `EVENT_CONTACT_ENDED` | lower vessel | higher vessel | two vessels the last search listed are no longer listed | contact search, before the began events (`collide.rs`); also when a teleport forgets a pair |

An impact row holds both vessels (the second is `IMPACT_GROUND` for the ground), the hardest-hit node on each side, the ground material, the contact count, the impulse, the fastest closing speed and the impulse-weighted place. A splash row holds the vessel, the fastest node, the count of nodes, the direction, the speed and the mean place. Each table is capped at 256 rows a step, keeping the largest in row order; `Core.eventOverflow` counts the rest. `Core.setEventFloors` changes the floors; they are in no hash and not recorded.

**Order inside one step now:** as above, with contact-ended just before contact-began, and impacts then splashes right after the islands' own events, before group breaks, breaches and splits. So an impact names the vessels as the step began: a crash that splits a craft reports the old vessel, then the split.

## What a game needs that is missing

Roadmap milestone 18, check 1 asks for break, split, crash (with impulse), splash, explosion, staging and chute events, each with **step, place, size and vessels**.

1. **Crash (impact).** Missing. A thud or a damage score needs the impulse, the closing speed, the place and both sides. What exists: each island adds up each node's ground-contact impulse over the step (`Island::contact_impulse`), but only when the stress estimate is on, and the deform stamp adds up each ground contact's normal impulse. Craft-against-craft contacts keep only one sum per step for contacts inside one vessel (`self_impulse`). Phase 24.1 adds a per-pair sum that is always on and read off only.
2. **Splash.** Missing. Nothing marks a node crossing the water surface. The buoyancy pass already finds each hull triangle's depth, and `water::round_depth` gives a point's depth on a planet. Phase 24.1 decides per node or per compartment.
3. **Contact ended.** Missing. There is a "began" (kind 9) but no "ended", so a game cannot stop a scrape sound. Cheap: the same pair list kind 9 compares against. Added to 24.1.
4. **Place and vessels on every event.** Only splits and contact-began name vessels; no event carries a place. This does not need the core: the TypeScript layer (24.2) can derive both from views it already has (beam ends to nodes, node to vessel, node positions), at the step the event is read.
5. **Explosion, staging, flameout.** Belong to milestones 16 and 15 (Plans 022 and 021); their kind numbers are fixed below so those plans do not collide with this one.
6. **Chute events.** Plan 023 says a torn chute line raises an ordinary break event, and a chute deploys only by command, so the host already knows. No new kind.
7. **A cap.** The list is unbounded. A large crash could send thousands of records. Phase 24.1 caps the new kinds in `finish_step` after the island merge and counts the overflow, as the plan states.

## The richer record

A crash needs about ten numbers; the record holds two. Decision: keep the 24-byte record unchanged (layout rule 8: new kinds are new constants, not new layouts) and put impact and splash detail in **side tables** read by their own calls (`rc_impacts_ptr`, `rc_splashes_ptr`). The event's `index` is the row in that step's table and `value` the event's size (impulse in N·s, or speed in m/s for a splash), so a reader that only wants "how big" needs no side table. This keeps every current reader working. The pattern of follow-up records (split, then segments) was the alternative; it was rejected because ten numbers would take five records per crash.

## Kind numbers, fixed now

| Kind | Name | Plan | `index` | `value` |
| --- | --- | --- | --- | --- |
| 13 | `EVENT_IMPACT` | 024 (24.1) | row in the impact table | impulse, N·s |
| 14 | `EVENT_SPLASH` | 024 (24.1) | row in the splash table | vertical speed, m/s, positive entering |
| 15 | `EVENT_CONTACT_ENDED` | 024 (24.1) | lower vessel | higher vessel |
| 16 | `EVENT_FLAMEOUT` | 021 | engine part | its tank group |
| 17 | `EVENT_STAGED` | 021 | stage number | vessels made |
| 18 | `EVENT_EXPLOSION` | 022 | row in a blast table | yield |

Kinds 16 to 18 are reserved; their plans state the exact fields when they are built. Plan 024 moves first, so 24.1 takes ABI 40.

## Other findings for later phases

- **`Core.events` allocates** an object per event per call. Phase 24.2's ring replaces it for the game; the current call stays for the tests that use it.
- **Event bytes are not hashed state.** `state_hash` does not read `world.events`, so adding kinds cannot move a hash, as long as the new tables only read off.
- **World save (24.7)** must store none of this: events are cleared each step. It must store the state that kind 9 and kind 15 compare against (`collide.touching`, the last search's vessel pairs), or a loaded world would send a false "began" on its first step.
