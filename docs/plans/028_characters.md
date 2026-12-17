---
type: Plan
title: Characters
description: Milestone 24 - a capped balance assist in the core, knock-down and get-up, human, robot and cat on hinged legs with a core gait, damage and a pin break, seats with ejection, a parked crowd, googly eyes, and a Characters page with a narrated video.
timestamp: 2026-12-09T12:00:00.000Z
status: planned
record: /docs/engineering-records/028_characters.md
tags: [milestone-24, characters, balance-assist, gait, ragdoll, damage, determinism]
---

# Plan 028: Characters

**TL;DR.** Build the [characters design brief](../research/characters-design-brief.md). A character is rigid capsule pieces on hinges. A **balance assist** in the core keeps it up: a capped upright twist, a capped hip-height hover and a capped forward push, toward the local up. All three act only while a foot touches something, and push back equally on it. Held at its cap, the character falls; a stronger get-up ramp stands it back up. A gait in the core swings the legs from a heading and a speed. Joints get hurt and, for the robot, tear off at a new pin break. A seated character is thrown out of a crashing rover with its momentum. Idle characters rest by parking. Googly eyes are drawn only. Every phase except the blast can run now; the blast waits for Plan 022's blast command.

## Decisions taken here

The brief's "Decided" section stands as written. These are the plan's own choices, made against the code on 2026-12-09.

- **Phase numbers.** Phases are 28.0 to 28.10. Each phase that touches the core re-reads the files it names first; Plans 021 and 022 may land in the same files.
- **Demo roles.** The cat shows the assist and the landing: indestructible, always lands on its feet. Its mid-air righting turn is the one declared cheat. The human shows injury: limp legs after a fall from above a stated height, a dislocated arm that stays on, then it gets up and limps. The robot shows tear-off and blasts: a limb torn off by a hard impact, limbs lost in a blast, and thrown from a rover.
- **Numbers.** New commands take the next free numbers at the time (54 up as of today; Plans 021 and 022 have named commands but not numbered them). New events start at 19, since 16 to 18 are reserved for Plans 021 and 022. The ABI goes up by one in each phase that adds a command or event (41 up as of today).
- **Rest is parking only.** Jointed pieces never rigid-sleep (`sleep.rs`, the joint-node rule), and a rigid body is solved every step unless its group is parked. So a character rests only by parking (`CMD_SET_SLEEPING` mode 2). The assist has a dead band: standing still, upright and touching, it applies nothing, so the nodes stay inside the park drift.
- **Character commands wake one island.** They add a wake reason `WAKE_CHARACTER = 12` and wake only the character's group, like the joint commands in `park_after_command`. No character command sets `wake_all`.
- **The assist is a solver term, not a host force.** It is a set of capped XPBD corrections on the torso body inside the substep loop, after the joints and before the ground contacts. The park rule's "no host force" test is not touched.
- **The reaction goes to the support.** Each correction's equal and opposite push goes to the endpoint the touching foot rests on: nothing for static ground, the other craft's point for a craft contact (the two are in one island already, phase 8.6).
- **The assist's work is counted.** The energy monitor is not built yet (Plan 025). The core keeps its own counter of assist work, hashed with the character state, so the energy tests can subtract it.
- **The pin break extends `joint_dead`.** Unit joints already die when their lock breaks (`joint_dead`). Hinges get the same flag from a pin-force threshold, off by default. Vessel splitting and park grouping still join through dead joints today (`vessel.rs` and `park.rs` use `joint_nodes_live`, which ignores `joint_dead`); 28.4 fixes both. It is a small, separate phase so it can be checked against Plan 022 first.
- **Seats are drawn mass.** As in the brief, a seated character is taken out of the solve and its mass is added to the seat node. Ejection spawns it again as a ragdoll with the seat's velocity plus spin times offset.
- **Tests.** Every observable is a targeted release test (`cargo test --release --test <file>`) or one TypeScript test file. Any step over about 30 s has a `scripts/run-28-N-checks.sh` wrapper that prints the progress line per step, and TypeScript tests over 30 s use `test/progress.ts`. Thread and WebAssembly checks follow `core/tests/planet_threads.rs` and `scripts/run-20-7-checks.sh`.

## Phases and acceptance

Every phase that adds core behaviour keeps one hash on 1, 2 and 8 threads and in WebAssembly, and a world with no character hashes as before (the golden hashes in the existing tests are unchanged). Weights total 100.

- [x] **28.0 Capsule and assist** (weight 15, **Sonnet**; **Opus** if the energy or shove checks fail after the first tuning pass). One rigid capsule (tier T0) that stands, holds a heading and speed, shrugs off a small shove and falls over a large one. *Done 2026-12-09:* ABI 42, package 0.7.0; the assist runs inside the island solve; standing 10 min, shove recovery, one fall event under a hard couple, no help when lifted or at dial 0, the energy balance (the assist creates no energy it does not declare), walking on a pedestal pushes it back with the centre of mass held, and one hash on 1, 2 and 8 threads (`core/tests/character_assist.rs`); the commands and event 19 through WebAssembly (`test/character.test.ts`, `EVENT_KIND_MAX` 19).
  - **Files to add.** `core/src/character.rs` (the arrays, the three commands, the assist and the knock-down). `core/tests/character_assist.rs`. `src/parts/character.ts` (the capsule generator and defaults). `test/character.test.ts`. `scripts/run-28-0-checks.sh`.
  - **Files to change.** `core/src/lib.rs` (the module). `core/src/command.rs` (the three commands). `core/src/event.rs` (`EVENT_CHARACTER_FELL = 19`). `core/src/world.rs` (the arrays, the `characters_used` flag, the work counter). `core/src/island.rs` and `core/src/task.rs` (the packed copy). `core/src/wire.rs` (the new island fields in the task and reply packets; `reply_carries_every_written_field` must pass). `core/src/solver.rs` (one call in the substep loop). `core/src/sim.rs` (the hash section and the after-step check). `core/src/park.rs` and `core/src/sleep.rs` (`WAKE_CHARACTER = 12`). `core/src/ffi.rs` (ABI up by one). `src/commands.ts` (the encoders).
  - **Capsule.** A capsule is one segment of at least six nodes (a hip ring of four, a head node and a foot node; never coplanar), flagged `SEG_NEVER_LIVE`, made rigid with `CMD_MAKE_RIGID`. The foot is one or more nodes of the same body. Default human: 70 kg, 1.8 m tall, hip height 0.9 m.
  - **Data stored.** World arrays, one per field, indexed by a stable `u32` character index, never reused (layout rules 1 and 2): `char_body` (u32, torso body), `char_foot_first` (u32), `char_foot_count` (u32, 1 to 4), `char_hip_height`, `char_cap_twist` (N·m), `char_cap_hover` (N), `char_cap_push` (N), `char_tilt_limit` (radians), `char_heading` (Vec3), `char_speed` (m/s), `char_dial` (0 to 1), `char_state` (u8: 0 standing, 1 down; 28.1 adds 2 rising), `char_cap_steps` (u32, steps in a row at the cap), `char_touch` (u8, one bit per foot, from the last substep), `char_alive` (u8). One world counter `assist_work` (joules). A `characters_used` flag gates the hash section, like the joint and planet sections. The island keeps a packed copy of the characters whose torso body it holds, in ascending character order, and writes back `char_state`, `char_cap_steps`, `char_touch` and its share of `assist_work` in the merge.
  - **Commands.**
    - `CMD_ADD_CHARACTER` (54): `a` = a node of the torso body, `b` = first foot node (the feet are a run of `f[0]` nodes on the same body), `f[1]` = hip height (m), `f[2]` = twist cap, `f[3]` = hover cap, `f[4]` = push cap, `f[5]` = tilt limit (radians, 0 < limit < π). Heading starts as the body's forward axis, speed 0, dial 1. Result: the character index, or `REJECTED` with nothing changed (a node dead or not riding one body, a foot off that body, a value not finite or not positive).
    - `CMD_SET_CHARACTER_MOVE` (55): `a` = character, `f[0..3]` = heading (projected onto the plane across the local up and made unit), `f[3]` = speed (0 or more). Result: 1, or 0 refused (dead character, value not finite, heading along the up).
    - `CMD_SET_CHARACTER_ASSIST` (56): `a` = character, `f[0]` = dial, clamped to 0 to 1. Result: 1, or 0 refused.
    - All three wake only the character's island (`WAKE_CHARACTER`).
  - **The assist,** run once per substep for each character in ascending order, after the joints and before the ground contacts. `h` is the substep time, `u = up_at(planet, centre)`, `a` is the body's up axis and `M` its mass. Each term is an XPBD correction whose `|Δλ|` is capped at `dial · cap · h²`. Each uses the soft-constraint form with a 2 Hz natural frequency and damping ratio 1 **[guess]** before the cap, and has a dead band (tilt under 0.5°, hover error under 1 mm, speed error under 1 cm/s), inside which it applies nothing.
    - **Upright twist.** Turns `a` toward `u` and the forward axis toward the heading: an angular correction on the body about `a × u` plus a yaw about `u`. Torque cap `cap_twist`.
    - **Hip-height hover.** Along `u` at the body centre, from the touching foot: error = hip height − `(centre − foot) · u`. It only pushes up, never pulls down, so it cannot glue a character to the ground. Force cap `cap_hover`.
    - **Forward push.** Across `u` at the body centre: the tangential velocity relative to the support toward `speed · heading`. Force cap `min(cap_push, μ · N)`, where `N` is the feet's normal load from the last substep's contact impulses and `μ` the surface friction.
    - **Only while a foot touches.** A foot touches when its ground contact (`contact_jn`) or craft contact (`craft_jn`) carried a push on the last substep. The first substep of a step uses `char_touch` from the step before. With no foot touching, all three terms apply nothing.
    - **Equal and opposite.** Each correction is applied through `apply_correction` with the torso as one end and the support as the other: `Endpoint::Fixed` for static ground, the craft contact's other side for a craft. The work `Δλ · Δx` of each correction is added to the island's share of `assist_work`.
  - **Knock-down.** After the step, a standing character goes down when any term was at its cap on every substep for 12 steps in a row (0.2 s at 60 Hz), or when the tilt between `a` and `u` passes `tilt_limit`. Down sets `char_state = 1`, turns all three terms off and sends `EVENT_CHARACTER_FELL` (index = character, value = tilt in radians). In this phase a down character stays down; 28.1 adds the get-up.
  - **Defaults** in `src/parts/character.ts` for the 70 kg human **[guess]**: twist cap 620 N·m, hover cap 1,400 N (about 2 mg), push cap 350 N (about mg/2), tilt limit 60°.
  - *Observable* (`core/tests/character_assist.rs`, plus `scripts/run-28-0-checks.sh` for the long and thread steps):
    - A capsule on flat ground stands 10 minutes at dial 1. After the first 2 s, total energy (kinetic plus potential, minus `assist_work`) stays within 1% of `M g` × hip height, and the tilt stays under 1°.
    - A 0.1 s shove at half the push cap knocks it under 10° and it is back under 2° within 2 s, standing, with no fell event.
    - A push held at 1.5 times the push cap for 0.5 s gives one fell event within 0.5 s.
    - Lifted 0.5 m above the ground, the capsule gets no assist: `assist_work` does not change and it falls straight.
    - Standing on a free-floating 500 kg box with speed 1 m/s, the box moves the opposite way, and the total momentum of capsule and box changes only by gravity and ground impulses (within 0.1%).
    - At dial 0 it falls over like a plain body.
    - Every existing golden hash is unchanged (the targeted hash tests: `threads.rs`, `planet_threads.rs`, `game_hooks.rs`).
    - The standing, shove and box scenes give one hash on 1, 2 and 8 threads and in WebAssembly (`RC_TAPE_DIR` recordings replayed by `test/character.test.ts`).

- [x] **28.1 Fall and get up** (weight 8, **Opus**). A down character waits about 1 s, then a get-up ramp brings the hover up and then the twist over about 1 s, with caps 1.5 times the normal ones **[guess]**. State 2 (rising) returns to 0 when upright within 5°. `EVENT_CHARACTER_STOOD` (20). A get-up that fails (still past the tilt limit after 3 s) goes back to down and tries again after 1 s. *Done 2026-12-09:* ABI 45, package 0.10.0; down 60 steps, then hover ramps over 30 steps and twist over 20; twist cap 1.5 times, hover cap 0.5 times and scaled by how upright the torso is, no push; a rising body rests on any node; stands when within 5° and spin and speed under 0.4; a get-up still past the tilt limit after 3 s goes back to down with no new fell event; the character record carries a step timer (hashed and saved only with a character). Native tests in `core/tests/character_getup.rs`, the event through WebAssembly in `test/character.test.ts`. *Observable:*
  - After a fall, the capsule is upright within 3 s on flat ground and on the tiny planet (Plan 020's scene, 3 spots round it), with one fell and one stood-up event each time.
  - A capsule pinned under a 300 kg box does not get up, and sends no stood-up event.
  - One hash on 1, 2 and 8 threads and in WebAssembly; a world with no character hashes as before.

- [x] **28.2 Human and robot legs and gait** (weight 15, **Opus** for the gait and its feel, **Sonnet** for the generators). Tier T1 from the brief: torso and head welded, two legs of two hinged capsules each, feet of two or three points, arms swinging free on hinges with no servo. Hinge-only, as decided. No self-collision. A gait in the core swings the hip and knee servos from the heading and speed (a phase clock per character, stored and hashed). Turning comes from the assist's heading. Servo caps about 2 to 3 times body weight times leg length **[guess]**. Generators: `src/parts/human.ts` and `src/parts/robot.ts` (the robot heavier, stiffer, square pieces). Events: `EVENT_FOOTSTEP` (21) and `EVENT_CHARACTER_STUCK` (22, no progress for 2 s at a set speed). *Done 2026-12-09:* ABI 46, package 0.11.0; command 60 sets the gait and adds legs; the clock advances by speed times dt over the stride, footsteps come from the clock; the hip aims at the gait angle plus the torso lean; the hover now follows the lowest foot for a character with legs. Human about 1.1 m/s and robot about 0.7 m/s against 1.2 commanded; slope climbs are slow (human 38 s, robot 85 s for 10 m); the caller steers to hold a line. Tests in `core/tests/character_gait.rs` and `test/character.test.ts`. The head and the free arms followed on 2026-12-10, after the cat. A preview page, `web/characters.html`, came early from 28.10. *Observable:*
  - The human and the robot each walk 20 m at 1.2 m/s and end within 1 m of the line.
  - Each turns 90° on command and settles on the new heading within 3 s.
  - Each climbs a 15° slope for 10 m.
  - Each stops within 1 m of a speed-0 command and stands still.
  - Footstep events alternate left and right.
  - One hash on 1, 2 and 8 threads and in WebAssembly; a world with no character hashes as before.

- [x] **28.3 Cat** (weight 10, **Opus** for the righting turn and the slope rule, **Sonnet** for the generator). Four legs on the same gait. The upright twist levels the body with the ground's slope under it, not the local up. In mid-air the cat turns feet-down with a capped twist (the one declared cheat, logged in the record). The cat profile is indestructible: never hurt, never torn (28.5 builds the profiles; until then the cat has none). Generator `src/parts/cat.ts`. *Observable:*
  - The cat walks 10 m, turns and stops, as in 28.2.
  - Dropped upside down from 2 m, it lands on its feet 20 times out of 20 (20 seeded starting spins).
  - Thrown tumbling from 20 m at 5 m/s, it lands on its feet 20 out of 20.
  - It stands level on a 20° slope.
  - One hash on 1, 2 and 8 threads and in WebAssembly.

- [x] **28.4 Pin break** (weight 5, **Opus**). First, read Plan 022's state and any uncommitted changes to `joint.rs`, `solver.rs`, `vessel.rs`, `park.rs` and `sleep.rs`; log what is shared before editing. Then: a hinge gets a pin-force threshold (new command, infinite by default). When the pin push in a step, over the step time, passes it, the joint is marked `joint_dead`, like a unit whose lock broke. Fix `vessel.rs` and `park.rs` to skip dead joints when joining groups, and the sleep rule to ignore nodes held only by dead joints. *Observable:*
  - A two-capsule arm on a hinge with a 2,000 N threshold, pulled at 1,500 N, stays joined; at 2,500 N it comes apart and the two pieces become separate vessels.
  - A dead unit joint (existing case) also splits its vessel now; its existing tests still pass.
  - A world with no threshold set hashes as before.
  - One hash on 1, 2 and 8 threads and in WebAssembly.

- [x] **28.5 Damage from hits and falls** (weight 10, **Opus** for the damage rule and thresholds, **Sonnet** for the scenes). The three joint states from the brief: healthy, hurt (servo cap to 0, limits widen) and torn (the 28.4 pin break). Damage comes from the load a joint carries and from impacts on its limb. Profiles: cat (never hurt, never torn), human (hurt on, tear off), robot (hurt on, tear on at a high threshold). Events: `EVENT_JOINT_HURT` (23), `EVENT_LIMB_LOST` (24) and one `EVENT_HARD_LANDING` (25) per fall, with the speed. Thresholds **[guess]**, tuned in this phase and stated in the record. *Observable:*
  - The human dropped from 3 m **[guess]** lands with both legs hurt and limp; dropped from 1 m it is not hurt. One hard-landing event each time.
  - The human hit from the side by a 200 kg block at 6 m/s gets a dislocated arm (hurt, limits wide) that stays on; then it gets up and limps (walks 5 m with the hurt leg or arm, slower than healthy).
  - The robot hit by the same block at 15 m/s **[guess]** loses that arm (limb-lost event, two vessels); at 6 m/s it keeps it.
  - The cat dropped from 20 m and hit by the block at 15 m/s is never hurt and lands on its feet.
  - One hash on 1, 2 and 8 threads and in WebAssembly.

- [x] **28.6 Seat in a rover, with ejection** (weight 8, **Opus** for the seat and the ejection, **Sonnet** for the rover scene). A seat node on the rover (`src/parts/rover.ts`). Seating takes the character out of the solve and adds its mass to the seat node. Ejection, by command or when the seat node's impact passes a threshold, spawns it again as a ragdoll at the seat pose with the seat's velocity plus spin times offset. Events `EVENT_SEATED` (26) and `EVENT_EJECTED` (27). *Observable:*
  - The robot seated in a rover driven into a wall at 10 m/s is thrown out, and its momentum just after ejection matches the seat's within 1%.
  - Total momentum of rover and character is kept across seating and ejection within 0.1%.
  - A seated character adds its mass to the rover's centre of mass as expected.
  - One hash on 1, 2 and 8 threads and in WebAssembly.

- [x] **28.7 Crowd and rest** (weight 6, **Sonnet**). *Done 2026-12-12:* 50 characters cost 14.2 ms a step walking and 0.93 ms parked, all on one thread in WebAssembly; a standing crowd parks within 2.4 s. A miss: after walking, humans and robots take 4 to 7 s to park again, not 3. *Observable:*
  - 50 characters (a mix of the three) on flat ground, cost per step stated in the record (median of 5, through the test queue).
  - With `CMD_SET_SLEEPING` mode 2, every idle character parks within 3 s; a move command to one wakes only that one.
  - A parked crowd costs under a tenth of a moving one.
  - One hash on 1, 2 and 8 threads and in WebAssembly.

- [x] **28.8 Googly eyes** (weight 5, **Sonnet**). *Done 2026-12-12:* `src/googly.ts`, stepped once per sim step and drawn on the Characters page with a toggle; a standing head's pupils hang still, a knocked one's reach 2.2 m/s (test line 0.5 m/s); `test/googly.test.ts`. Host only, in `src/`: a white disc with a damped pupil on a circle, pushed by gravity and the head's acceleration, bouncing off the rim, stepped at 60 Hz from sim state. *Observable:*
  - The hash is the same with eyes on and off.
  - The pupils match at 30, 60 and 144 frames a second for the same steps.
  - A knock sends them spinning (pupil speed above a stated value).

- [x] **28.9 Blast** (weight 6, **Opus** for blast radii, **Sonnet** for the scene). **Blocked on Plan 022 22.1** (the blast command). Blast radii are set to body size, as in the brief. *Done 2026-12-16:* the scene `characterScene('blast')` (also on the Characters page): a 300 kg charge buried 1 m under the middle, the human 3 m one way, the robot 3 m the other and the cat 3 m to the side. Buried, so the push has an upward part and the cat flies high enough to turn. The robot loses both shoulders in the blast step; the human is thrown at 12 m/s, hurt in both arms, then in both legs on landing; the cat comes down paws first 1.4° from upright, never falls and is unhurt. Body size: the walkers' 5 cm floored footprints already add up to 0.65 m², a person's front; the cat's added up to 0.50 m², so a new segment flag, `SEG_BLAST_OWN_RADIUS` (4, no ABI change), has a blast take a node by its own radius, and `addCat(..., { blastBodySize: true })` sets it (0.047 m², a cat's side; off by default to keep the recorded cat hashes). Each body is thrown within 2% of a crate of the same mass and area. Hash `cd2d8e206012e0ba` in WebAssembly and on 1, 2 and 8 threads. Tests: `test/character-blast.test.ts`, `core/tests/blast.rs`; checks `scripts/run-28-9-checks.sh`. The blast's narrated video is left to a 28.10 re-record. *Observable:*
  - A blast 3 m from the robot tears off at least one limb (limb-lost events), and throws the human, who is hurt.
  - The cat thrown by the same blast lands on its feet, unhurt.
  - One hash on 1, 2 and 8 threads and in WebAssembly.

- [x] **28.10 Characters page and video** (weight 12, **Sonnet**; ticks and re-records **Haiku**). `web/characters.html`, added to the navigation. *Done 2026-12-12, without the blast, which joins the page and the videos with 28.9:* five scripted scenes (shove, drop, crash, rover, crowd) end on Node's hash on the page (`test/characters-page.test.ts`); four narrated videos kept local; the character parts, `restArms` and the googly eyes are in the package entry. *Observable:*
  - The page shows the three characters with an assist slider from ragdoll to stiff, move controls, the scenes (shove, drop, crash, rover, crowd and, once 28.9 is done, blast) and the eyes toggle, ending on Node's hash.
  - A headless test of the page.
  - Narrated videos (local Kokoro, one clip per segment, audio checked) kept local under `artifacts/videos/characters/`: one for the assist and get-up, one for walking, one for injury and ejection, one for the eyes, and the blast added when 28.9 is done.

## Open questions

- The assist's soft-constraint frequency and damping, and the three caps, are guesses. 28.0 tunes them against the energy and shove checks and logs the values.
- The gait's step length and timing for the robot and the cat (28.2, 28.3).
- Whether the seat should eject on a seat-node impact or on its beams breaking (28.6 decides).
- Whether the crowd's cost fits a game's budget (the owner decides): 50 walking characters take 14.2 ms of a 16.7 ms frame on one thread (ER 028, 28.7). Milestone 14 already misses its step budget.

## Rules this plan keeps

- Deterministic: own maths only, no fused multiply-add, fixed ascending order of characters, joints and contacts.
- No rendering or browser code in `core/`. Eyes are host-only.
- The hash adds a character section only once a character exists; a world without one hashes as before.
- New island fields go through `wire.rs`.
- Character commands wake only their own island.
- Slow tests report progress; demo videos are narrated with Kokoro and kept local.
- Public repo: no personal details or private names; the consumer is "a consuming game".
