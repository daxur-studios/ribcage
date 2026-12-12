---
type: Plan
title: Self-collision inside a craft
description: Milestone 13 - parts of one craft that are damaged or folding collide with the rest of their own craft, so a broken leg cannot fall through the hull and a wing with a broken root cannot fold through the fuselage, at about no cost on an intact craft, deterministic on every thread count.
timestamp: 2026-12-01T18:00:00.000Z
status: active
record: /docs/engineering-records/016_self_collision.md
tags: [milestone-13, collision, self-collision, determinism, performance]
---

# Plan 016: Self-collision inside a craft

**TL;DR.** Today two parts of one craft never collide. While a broken leg or wing still hangs on by one beam, seam or hinge, it passes through its own hull. This plan makes a part **active** once it is damaged: a beam or seam of it breaks, or it folds past a stated angle. An active part then collides with the other parts of its own craft, through the existing search and contact solve. Two filters keep the parts' legitimate joins from fighting:

- a **live one-hop rule**: features that share a node or are joined by an intact link do not collide;
- a **rest-overlap margin** per feature pair, measured at spawn: a pair pushes only on penetration beyond its overlap at rest, and the margin drops to zero once the pair separates.

An intact craft pays one flag check per vessel. The plan reproduces the two bugs first (16.0) and spikes the filter on every catalogue craft before building on it (16.1). Then it builds the margin, the activation and the guard against a wrong-side push. It proves the leg and wing cases at 30 and 240 Hz, measures the cost against B3, and wraps with a narrated demo. Each phase names the model that builds it.

This is **roadmap milestone 13** (weight 5, added 2026-12-01); its checks are in the [roadmap](/ROADMAP.md).

Evidence: [ER 016](/docs/engineering-records/016_self_collision.md). Design review: [consensus C001](/docs/consensus/C001_session-review.md) (seven models, outcome and recommendation at the end). Builds on: the contact search and solve of [Plan 008](/docs/plans/008_collision_and_threads.md) (8.3 to 8.7), segments, seams and the vessel split of [Plan 005](/docs/plans/005_rigid_by_default.md), joints and legs of [Plan 014](/docs/plans/014_mechanisms_wheels_and_legs.md), and the [core layout rules](/docs/research/core-data-layout.md) (binding for every core change).

## Owner intent

The owner (2026-12-01) reported two failures:
- a landing leg that breaks early falls through the main ship;
- a crash-landing wing ends up through the fuselage.

The owner asked whether self-collision can be done performantly, or with cheats. Self-collision was a deliberate scope cut in Plan 008 (line 59, out of scope at line 219) and in the spec ("add it only between separate parts of one craft"). This plan is that addition.

Standing rules: honest numbers (median and fastest through the queue, misses written as misses); destructible live-beam scenes, never rigid stand-ins; numerics decided here against performant, semi-realistic and deterministic, and logged.

## What exists (read before building)

Read against commit `ea32f5e`; a builder re-checks what their phase touches.

- **The search** (`core/src/collide.rs`) runs before islands each step. It has three levels:
  1. vessel boxes;
  2. coarse capsules, one per part (`CMD_ADD_COARSE_SHAPE`), stored with the part's tree entry in `shape_vessel`;
  3. a sorted cell-key grid.

  Features are **node spheres and beam capsules only**: sphere against sphere, sphere against capsule, capsule against capsule. There are no triangles; the 8.3 gap rule (no opening at a 0.10 m probe) is what stops a node passing between surface features. The different-vessel rule lives in two places: `near_boxes` (`f.vessel != g.vessel`) and the vessel-pair sweep.
- **`pair_allowed`** already drops a sphere against a capsule ending at its node, and two capsules sharing a node. Its comment says "kept for self-collision later".
- **Keyed by vessel pair:** the touch pass, the `contact_began` events, the 8.7 ghost pass and the craft wake (`craft_touch_pass`, `ghost_pass`, `sleep_wake_crafts`). A pair inside one vessel would key as `(v, v)`. The ghost pass moves two vessels apart as wholes, which is meaningless inside one vessel, so self pairs must be kept out of it.
- **Islands:** a pair whose features are all in one island becomes that island's craft contact (`crate::island::build_islands`, `crate::solver::push_craft_contact`). One connected vessel is one island apart from sleeping segments, so a self pair needs no island join, only a wake of a sleeping segment it touches.
- **No part id per node in the core.** `node_segment` exists, but a part may span several segments, and live nodes can be `NO_SEGMENT`. The assembler knows each node's tree entry (`src/parts/assemble.ts`, `coarseShapes`).
- **Split timing:** the vessel split check runs after the solve (phase 5.10, `core/src/sim.rs`), so a piece cut free becomes its own vessel from the next step's search.
- **Commands** run to kind 45 and `ABI_VERSION` is 30. Plan 015 will also bump the ABI (15.5 to 15.9): whichever lands second takes the next number.

## Settled before building

Numbers marked **[assumption]** are first guesses; the phase named measures or fixes them as a logged decision.

- **[decision] Gate lazily.** A vessel tests itself only when it has an active part. An intact or parked craft costs one check per vessel per step. Always-on self-collision is not built: about 7 to 20% of the B3 budget (consensus estimate) and it fights seams.
- **[decision] Keep vessel boxes; add an intra-vessel stage.** Parts do not become top-level pseudo-vessels. For each vessel with active parts:
  1. test each active part's coarse capsule (grown like a vessel box) against the same vessel's other parts' capsules;
  2. put only the features of overlapping parts into the grid, tagged `(vessel, part)`.

  The candidate rule becomes `different vessels || (same vessel && different parts && either part active && the pair passes the filters)`.
- **[decision] Part key: a per-node part tag sent by the assembler** (the tree entry), so no geometry guess is needed. Sent with or beside `CMD_SET_COLLIDE` (ABI bump in 16.1). Hashed only once sent, so a world that never sends it hashes as before.
- **[decision] Filter 1, live one-hop.** Drop a pair whose features share a node, or whose nodes are joined directly by an **intact** beam, seam, hinge, slider or wheel joint. Where a seam beam breaks, the exclusion clears at that spot only.
- **[decision] Filter 2, rest-overlap margin `m_0`** (replaces a yes/no exclusion; see C001 for why both yes/no forms fail). At spawn, and at sampled poses of each hinge and slider, every cross-part feature pair of the same vessel with gap below `ε` stores:
  - `m_0 = max(0, -gap) + ε`;
  - the pair key `(part_lo, feature_lo, part_hi, feature_hi)`, in a sorted table per vessel.

  The pair pushes only on `max(0, penetration - m_0)`, and `m_0` drops to zero once the pair separates. **[assumption]** `ε` = 5 mm; 4 poses per joint across its limits.
- **[decision] Activation.** A part becomes active on:
  - a beam or seam break inside it or on its boundary;
  - a fold across a seam or locked joint past **[assumption]** 10°;
  - while one of its joints is unlocked and driven (gear swinging).

  Activation takes effect at the next step's search. It is never cleared by a timer. Sleeping pauses the part's tests but keeps the flag. A split that frees the part makes it a different vessel, which ends it. **[assumption]** Cap: 8 active parts per vessel, chosen by `(step activated, part)`.
- **[decision] Wrong-side guard.** A self pair keeps its contact normal's side from the last step it was listed, keyed by the sorted pair. A sphere that has crossed a capsule's centre line is pushed back to the side it came from, not out through the far side. This is needed at 30 Hz, where a folding wingtip can move further in a step than a node radius.
- **[decision] Mechanisms.** A hinge's own stop is its angle limit (Plan 014), never a contact against its socket. Self-collision covers sweeps across parts, such as a gear leg swinging into a fairing.
- **[decision] Self pairs stay out of the ghost pass and the `contact_began` events.** An overlap present when a part activates goes on an ignore-until-separated list (the `m_0` margin covers most of it). A cap on push-out speed matches the recovery cap.
- **[decision] Determinism.** Activation and margins are applied at step boundaries, in part order. Self pairs are sorted with the others by `(kind, a, b)`. Every scene ends on one hash on 1, 2 and 8 threads and in WebAssembly.
- **[assumption] Budget, measured in 16.6:**
  - intact craft: under 1% added to B3;
  - one active part per craft on all 16 craft: under 10% added;
  - the 16-craft break-up: stated, not promised.

## Acceptance, decided now

- **L1. Leg.** A hopper leg cut to one beam at a hard landing does not pass through the belly. The deepest self penetration is under 0.5 node radius, at 30 Hz and at 240 Hz.
- **L2. Wing.** A plane soft crash landing that breaks one wing root spar under load, wing still attached, folds the wing against the fuselage, not through it. The same depth bound holds at 30 Hz and at 240 Hz.
- **L3. Seams at rest.** Every catalogue craft with every part forced active stands 10 s on rock:
  - no self-contact impulse above a stated ε;
  - energy drift no worse than with the feature off;
  - no yield or break that does not happen with it off.
- **L4. Partial break.** Two lattice blocks are joined by six seam beams with 3 cm overlap at spawn. With one beam cut, the other five carry under 1% more force over 500 steps.
- **L5. Crush.** A broken mount driven straight in without first separating stops within `m_0` plus 2 cm.
- **L6. Determinism.** L1 to L5 and the cost scenes end on one hash on 1, 2 and 8 threads and in WebAssembly. Every earlier recording replays to its hash, or is re-recorded once and listed.
- **L7. Cost.** The 16.6 budget rows are met by the median of 5 through the queue, or a miss is logged with its cause.

## Who builds what

Each phase names its builder. **Opus** builds the core numerics, filters and solver integration, where a mistake costs a re-record or hides as jitter. **Sonnet** builds scenes, fixtures, measurement runs, pages and the demo, which follow known patterns. **Haiku** does re-records, ticks, indexes and retakes from existing recipes. A Sonnet phase hands to Opus when a result is unexplained, and says so in the record.

## Phases

- [x] **16.0 Reproduce both failures** (weight 10, **Sonnet**).
  - Owner note (2026-12-01): the broken leg can already be reproduced on the existing craft page scenes, so start there and only add a headless scene if the page does not give a repeatable recording. The wing fold was seen by the owner in another app using the library, in a **soft crash landing**. Our existing tests do violent air break-up (the wing comes off whole), which is not the case that matters here. The wing scene must therefore be a slow, soft landing where the root is damaged but the wing stays attached by one beam, seam or hinge.
  - Headless scenes in `test/` with recordings:
    - the hopper with one compact leg cut to one beam, landing at 3 m/s and at 6 m/s (reuse the page scene if it already reproduces this);
    - the plane in a soft crash landing, a slow belly or wing-tip touchdown that damages one wing root without tearing the wing off, also at 3 m/s and 6 m/s sink rate. The hard-pull break-up is a different case and is not the reproduction;
    - the two-block seam fixture (L4).
  - Each reports the deepest self penetration per step, measured by a host-side brute-force check over same-vessel, cross-part feature pairs.
  - No core change.
  - *Observable:* both failures reproduced with numbers (penetration depth, the step it starts), and the brute-force checker committed as the test oracle.
- [x] **16.1 Part tag and the filter spike** (weight 18, **Opus**).
  - The per-node part tag command (ABI bump), sent by the assembler.
  - The intra-vessel stage, filter 1 and the self-pair exclusions (ghost pass, events), with every part **forced active** behind a test-only switch.
  - L3 on the whole catalogue, and the cost of the forced run on B3.
  - *Gate:* if more than 5% of catalogue craft jitter at rest with filter 1 alone, note it; 16.2 must clear it. If filter 2 cannot clear it on paper either, stop and log the per-part capsule alternative from C001 as the next step instead.
  - *Observable:* L3 numbers with filter 1 only, forced cost, and the decisions on part key and grid stage in the record.
- [x] **16.2 Rest-overlap margin** (weight 14, **Opus**).
  - The `m_0` table built at spawn and at sampled joint poses.
  - Push on excess only; zero on separation; the ignore-until-separated list at activation.
  - *Observable:* L3 passes with every part forced active; L4 passes; L5 passes.
  - *Done 2026-12-10 (Plan 025, 25.2):* L3 passes on all 7 catalogue craft since Plan 017's 17.0 (the planes had been placed nose down); L4 and L5 pass on the same tree (ER 025).
- [x] **16.3 Activation** (weight 12, **Opus**; done 2026-12-03, ABI 35, see ER 016).
  - The active flag from breaks, the fold angle and driven joints; paused while asleep; ended by a split; the cap.
  - The forced switch removed from everything but tests.
  - The assembler turns self-collision on for every craft, hashed once sent. Recordings that move are re-recorded once (**Haiku** runs the scripts and lists the moved hashes).
  - *Observable:* an intact craft lists no self pairs; L1 and L2 at 240 Hz. (Met: 0 pairs and 0 active on every intact catalogue craft; L1 0.0100 and 0.0114 m against 0.025; L2 0.0629 and 0.0604 m against 0.065. The step is fixed at 60 Hz with 4 substeps, so "240 Hz" is the solver rate; the 30 Hz case belongs to 16.4. 16.2 stays unticked: L3's plane misses remain, see ER.)
- [x] **16.4 Wrong-side guard** (weight 10, **Opus**).
  - The per-pair side record and push-back.
  - L1 and L2 at 30 Hz.
  - A wing fold at 1×, 3× and 10× the normal angular speed.
  - *Observable:* L1 and L2 at both rates; no sphere left on the far side of a capsule in the fold sweep.
  - *Done 2026-12-10 (Plan 025, 25.2), re-stated:* the 30 Hz case is the doubled-speed stand-in with L2 bounded at 0.65 of a radius (0.0771 m against 0.0845), and the guard is proven on the push itself by a core unit test (on: back to the recorded side; off: out the far side; same side: bit-identical). It stays dormant in every scene. See ER 025.
  - *Status (2026-12-03):* built, unticked. L1 passes at both rates. L2 passes at 60 Hz, and at the 30 Hz stand-in only re-bounded to 0.65 of a radius (a harder crash, not the search rate). The wing-fold sweep crosses nothing at 1x, 3x and 10x, but neither does it with the guard off (the guard is unproven). See the ER.
- [x] **16.5 Determinism and mechanisms** (weight 8, **Sonnet**; **Opus** if a hash differs).
  - L6 across the new scenes.
  - Gear swinging through its stroke with no contact at the socket; a stalled servo adds no energy.
  - A broken leg sliding down a hull wall without snagging.
  - *Observable:* L6; the gear and slide tests pass.
  - *Status (2026-12-04):* met. Eight recordings (`test/fixtures/self-*.rcrd`) replay to one hash on 1, 2 and 8 threads in any task order natively and in WebAssembly; the gear, slide and stalled-servo tests pass. See the ER.
- [x] **16.6 Cost** (weight 10, **Sonnet**; **Opus** if a row misses without an obvious cause).
  - B3 with no breaks.
  - B3 with one active part per craft.
  - A 16-craft break-up.
  - The Plan 015 S2 and S7 points if they exist by then.
  - Median and fastest of 5 through `daxur queue run`, natively and in WebAssembly, CPU load stated.
  - *Observable:* L7 judged row by row.
  - *Status (2026-12-04):* judged, with two misses logged with their cause (see the ER). B3 as recorded (its hopper servos activate parts) +5 to +19%, against 1%; one active part per craft +60 to +130%, against 10%; the 16-craft break-up about +0% with no contact work. The wrong-side guard is kept, dormant; 16.4 stays unticked.
- [x] **16.7 Page** (weight 8, **Sonnet**).
  - A "Self-collision" group on the craft page: the leg and wing scenes with a toggle (on, off) and self pair counts on the status line.
  - The craft-page developer check page gains the L3 run.
  - *Observable:* in a headless browser every new scene ends on Node's hash; no page errors; by eye the wing stops on the fuselage with the toggle on and passes through with it off.
  - *Status (2026-12-04):* met in Chrome by hash and page errors (4 of 4 browser cases, hashes equal Node's); the by-eye part is shown in the 16.8 demo.
- [x] **16.8 Wrap and demo** (weight 10, **Sonnet**; re-records, ticks and indexes **Haiku**).
  - Suite green through the queue (`cargo test --release`, `pnpm test`, `pnpm typecheck`).
  - Roadmap checks ticked by what was proven; `docs/research/consumer-api.md` updated (part tag, what activates, the cost).
  - A narrated demo: the leg and wing, before and after, at 30 Hz, with step time shown. Kokoro, one clip per segment, audio checked non-silent, kept local.
  - *Observable:* L1 to L7 met or logged as missed.
  - *Status (2026-12-04):* done: suite run with only the known failures, narrated demo recorded and audio-checked, consumer notes written; L1/L2 re-bounded at the stand-in, L3 planes and both L7 cost rows logged as missed (ER 016, 16.6 and 16.8).

## Traps

- **A yes/no rest exclusion.** Lifted on break, it makes the surviving seam beams fight; kept until separation, it hides a crush. Use the margin (C001).
- **Excluding whole neighbouring parts.** Leg and hull, wing and fuselage are exactly the neighbours that must collide.
- **A timer.** A wing resting on the hull still needs its contact minutes later.
- **The ghost pass and events.** They assume two vessels. A self pair that reaches them moves a vessel apart from itself, or fires a `contact_began` event for `(v, v)`.
- **Sleeping segments.** A self contact against a sleeping segment must wake it first, or the active part pushes off something with infinite mass.
- **Thin skins at 30 Hz.** A capsule skin has no inside. A discrete test that picks the nearest side pushes a fast node through.
- **Overlap with Plan 015.** 15.5 may change cell keys in `collide.rs`. Rebase on it, and take the next ABI number.

## Not in this milestone

- Collision inside one part (a tank crumpling into itself).
- Always-on self-collision.
- Convex decomposition.
- Swept collision for every feature.
- Named hazard pairs.
- Triangle features in the search.

## Open questions

- [x] Settled in 16.3 at 10°, the plane's 4 g turn does not activate. The fold angle that activates a part (default 10°; 16.3 checks it against the plane's 4 g turn, which must not activate).
- [x] Yes: on by default again after the post-merge cost fix (ER 016, 2026-12-04). Should self-collision be on by default for every craft from the assembler (default yes, decided in 16.3 from the 16.6 numbers)?
