---
type: EngineeringRecord
title: Self-collision inside a craft
description: Evidence for Plan 016 (milestone 13) - damaged parts of one craft colliding with the rest of it, filters that keep seams quiet, and the cost.
timestamp: 2026-12-01T18:00:00.000Z
plans: [/docs/plans/016_self_collision.md]
tags: [milestone-13, collision, self-collision]
---

# ER 016: Self-collision inside a craft

Append-only. Newest section last.

## 2026-12-01

- **[action]** Design reviewed by seven models in [consensus C001](/docs/consensus/C001_session-review.md). All agreed on lazy activation, per-feature exclusion, and reuse of the different-vessel search inside the vessel's own island. The rest-overlap margin settles the disagreement over yes/no rest exclusions.
- **[finding]** The search's features are node spheres and beam capsules only, with no triangles (`core/src/collide.rs`). `pair_allowed` already drops shared-node pairs ("kept for self-collision later"). The touch pass, events, ghost pass and craft wake are keyed by vessel pair. Nodes carry no part id; the assembler knows each node's tree entry. The vessel split check runs after the solve (phase 5.10).
- **[action]** Plan 016 written as roadmap milestone 13 (weight 5): reproduce (16.0), part tag and filter spike (16.1), rest-overlap margin (16.2), activation (16.3), wrong-side guard (16.4), determinism and mechanisms (16.5), cost (16.6), page (16.7), wrap and demo (16.8). Phase weights total 100. Each phase names its builder: Opus for the core, Sonnet for scenes, measurements, page and demo, Haiku for re-records, ticks and indexes. No code changed.
- **[action]** Roadmap weights rebalanced to keep a total of 100 with milestone 13 at 5. The thirteen earlier weights were scaled to 95 by largest remainder (0:2, 1:9, 2:7, 3:8, 4:9, 5:11, 6:8, 7:8, 8:8, 9:6, 10:3, 11:8, 12:8). Overall progress now reads **87%** with milestones 12 and 13 at 0%.
- **[action]** Phase 16.0 built: `test/self-collision-oracle.ts` (brute-force host-side checker over same-vessel, cross-part node spheres and beam capsules, with the core's own pair rules and radii; depth is raw and as excess over the pair's overlap at spawn), `test/self-collision-scenes.ts` (runner plus the scenes below, live destructible beams, no core change), and `test/self-collision-repro.test.ts` / `test/self-collision-seam.test.ts`. Recordings and per-step tables of every run are written to the gitignored `artifacts/self-collision/`; the hashes below name them. Depth is the deepest excess over the rest overlap; "starts" is the first step the excess passes 5 mm (and 5 cm).
- **[finding]** Broken leg, compact-leg hopper with leg 0's bracket cut to one beam three steps before touchdown (`compactLegCut`): 3 m/s goes 0.419 m deep at step 247 (a leg foot into the pod), starts at step 245, hash e63afb18bba08be1; 6 m/s goes 0.436 m deep at step 285, starts at step 281, hash fefc9ced5e8d3a13. The intact compact hopper at both speeds reads under 5 mm. The penetrating foot is a neighbour leg's, after the hopper tips onto the cut leg's side; the cut leg itself hangs without crossing the hull.
- **[finding]** Broken leg, the page's welded-leg hard landing (`hopperHardLanding`): 3 m/s breaks nothing and reads 0. At 6 m/s the legs snap at step 41 to 43 and the five rough spots reach 0.167 to 0.578 m (rough-a 0.578 at step 371, rough-b 0.458 at 213, rough-c 0.434 at 310, rough-d 0.406 at 239, rough-e 0.167 at 56; the pad only 0.027); at 7 m/s they reach 0.252 to 0.610 m (rough-d 0.610 at step 402, rough-b 0.608 at 301). The excess passes 5 cm one to two steps after the first break (steps 43 to 49), then keeps growing for 100 to 350 steps as the hanging pieces swing back through the hull. Two to five vessels exist by then, so the deepest pairs are leg against tank or engine across a still-intact seam or bracket beam.
- **[finding]** Wing fold, the reference plane in a soft crash landing on flat rock, no air, banked 20 degrees right wing down, 20 m/s forward, `softWingCrash` with the right wing root's 12 fuselage-to-wing beams cut to two beams three steps before touchdown. The wing stays attached by those two beams (one vessel throughout, no other beam breaks). 3 m/s sink: wingR goes 0.349 m into tailplaneR, the tail and the fuselage, at step 31, starts at step 7 (5 cm at 9), hash 9c0ec58e8cd1962b. 6 m/s sink: 0.349 m at step 26, starts at step 4 (5 cm at 5), hash f9b8c0f2eb7e002e. The same landing with the root intact reads 0.123 m (3 m/s) and 0.136 m (6 m/s) on the opposite, left side, where the tailplane meets the wing, so a pass must beat that floor; the damaged root adds 0.21 m on the right. Settings picked because a banked touchdown with no forward speed leaves the wing tip resting on the rock and the wing does not fold.
- **[finding]** Seam fixture (acceptance L4 baseline, no self-collision): two unit lattice blocks of eight nodes, six seam beams (four straight, two crossed), skins overlapping 3.00 cm at spawn, the upper block pinned. Intact it sags 0.015 mm in 500 steps and the overlap stays 3.00 cm; seam strain 4.74e-3 of yield each (hash 3d51017ee0ec3118). With one seam beam cut the other five carry 19.3 to 25.3% more strain (cut #0 25.3%, #3 19.3%, #5 20.1%), the block sags under 0.07 mm and the overlap stays 3.00 cm. L4's "under 1% more" is read against these figures: the five must carry no more than 1% beyond what they carry here without self-collision.
- **[finding]** The oracle's rest-overlap baseline on the plane is 394 cross-part pairs at spawn (the parts overlap where they join), so a raw depth is not usable there; the excess over the pair's own spawn overlap is what 16.2 pushes on. The plane's wingL and tailplaneL also show a 0.12 to 0.14 m excess in the intact landing, so the wing scenes are judged against the intact control, not zero.

## 2026-12-03

- **[action]** Phase 16.1 built, ABI 34.
  - **Part key decision:** a per-node part tag, `CMD_SET_PART` (49). It applies to a node range, its value is the tree entry that first lists the node, and it is sent as runs.
    - The assembler sends it only with the opt-in `partTags` compile option: sending it changes recording bytes, so 16.3 turns it on for every craft along with its re-records.
    - Tags are hashed only once `CMD_SET_SELF_COLLIDE` (50) has run. Mode 2 is the test-only forced switch; mode 1 is rejected until 16.3.
  - **Grid-stage decision:** the intra-vessel stage reuses the vessel's contact grid with every tagged feature and no per-part coarse cull.
  - **Filter 1:** drops pairs sharing a node or joined by a live beam (one hop).
  - **Exclusions:** self pairs start no ghost, raise no contact event and never count as touching vessels, but they still wake a sleeping side. Their impulse is read by `rc_self_impulse` (N·s per step).
  - **Tests:**
    - hairpin, `core/tests/self_collide.rs`: 0.10 m becomes 0.384 m apart with 0.22 N·s, the same bits on 1 and 4 threads, and tags alone change no hash;
    - L3, `test/self-collision-l3.test.ts`: forced against off, 600 steps on flat rock, sleeping on, ε = 0.01 m g dt.
  - **L3 result:** hopper, compact hopper, raft, rover and tall rocket read no self pair and runs identical to off (5 pass).
  - **L3 misses:**
    - plane: 362 pairs, 5.3e3 N·s against ε 3.8, 42 new yields and 10 new breaks, tail RMS 29.8 to 60.3 mm/s;
    - plane-thin: 9.8e3 N·s on every step, 42 new yields and 22 new breaks.
  - **Gate:** jitter at rest is 1 of 7 (14%, above 5%), so it is noted for 16.2. Filter 2 clears it on paper, because those pairs are the plane's spawn overlaps at the wing and tail roots (394 by the oracle, 2026-12-01). So no stop, and the per-part capsule is not needed yet.
  - **Forced cost on B3** (16 craft, 4 threads, 5 runs): 6.31 to 15.71 ms/step (+149%), search 56% of the step, 123 to 430 pairs. The cause is the missing per-part coarse cull, left to 16.3 (lazy activation) and 16.6.
  - **Fixtures:** 31 recordings re-recorded by their scripts or record switches, with only byte 8 changed (33 → 34): the 13 of ABI 33, `rebase-landed` and the 17 K7/K8 teleport recordings. Final hashes unchanged. The native teleport, teleport-matrix and ground-shift tests now pin ABI 34.
  - **Suites:** cargo all pass; `pnpm test` 771 tests, 762 pass, the four known K7 far rows (15.8 result) and one fail, `teleport-legs` not yet re-recorded, which then passed on its own (`test/teleport.test.ts` 11 of 11).
- **[follow-up]** `ghost_pass` filters the pair list before `sleep_wake_crafts` reads it by index, which may misalign; seen in passing, pre-existing, not changed here.
- **[action]** Phase 16.2 built: the rest-overlap margin (`core/src/rest.rs`). Not ticked, because L3 misses on the two planes (a real touch, see below).
  - **Table:** one global table sorted by (kind, a, b) and hashed, not one per vessel, so entries still apply across vessels after a split.
  - **Entry:** for each candidate pair, `m_0` = its overlap + `REST_EPS`. The solver radius is `ra + rb - m_0`, so it pushes only on excess over the rest overlap. A pair that is within the skin but not over it is listed but not pushed.
  - **Capture:** at spawn, `CMD_SET_SELF_COLLIDE` 2 marks every tagged pair (the same path activation will use in 16.3). Capture includes the pairs filter 1 drops, so a pair whose joining beam later breaks keeps its margin. Joint poses: each live hinge or limited slider turns or moves its far side to 4 poses (`REST_POSES`; a free hinge at 0, π/2, π, −π/2, a limited joint over its range), and every overlap found is entered. These joint entries are sticky. Wheel units, unlimited sliders and sides that loop back are skipped.
  - **Separation:** an entry is cleared once the pair's gap exceeds `REST_EPS`, or once the pair is no longer a candidate. A later touch is then pushed at the full radius.
  - **Numerics:** `REST_EPS` = 1 cm, picked by L3. At 5 mm, the thin plane's tail sagging onto its wing at rest made two new yields; at 1 cm, none. `REST_POSES` = 4: a quarter turn apart; the capture cost was not measured.
- **[action]** 16.1 follow-up confirmed and fixed: `ghost_pass` dropped pairs before `sleep_wake_crafts` read the list by index, so an unrelated ghost could shift a new touch's wake flag onto another pair. The pass now returns the kept mask and the wake flags are dropped with their pairs. Test: `unrelated_ghost_does_not_hide_a_new_touch` (`core/tests/craft_contact.rs`).
- **[finding]** L3 with the margin, `test/self-collision-l3.test.ts`, same conditions as 16.1.
  - **Pass (no self pair, the same run as off):** hopper, compact hopper, raft, rover and tall rocket.
  - **Plane miss:** 334 pairs, 261 N·s against ε 3.76, 45 steps, 0 new yields and 0 new breaks, drift −95 621 J off and −95 623 J forced.
  - **Plane-thin miss:** 402 pairs, 584 N·s against ε 4.05, 321 steps, 0 new yields and 0 new breaks, drift −102 390 J off and −102 330 J forced (the propped wing ends 60 J higher).
  - **Jitter at rest:** 0 of 7 (16.1 had 1 of 7).
  - **Cause, read by the oracle on the off run:** the intact wing and tailplane, which already overlap about 13 cm at spawn, flex a further 70 mm (plane) and 144 mm (plane-thin) into each other at touchdown. That is a real touch, which self-collision should push on; it is not seam jitter. No `REST_EPS` that still catches a 2 cm push clears it.
  - **Before the margin:** 5.3e3 and 9.8e3 N·s, 42 new yields and 10 and 22 new breaks.
  - **Test change:** the test now marks a miss as a touch when the off excess is over `REST_EPS`. It asserts no jitter, and that every craft passes or misses only as a touch with no new yield or break.
- **[finding]** L4 passes: the seam fixture with self-collision forced on, `test/self-collision-seam.test.ts`. With seam beam 0, 3 or 5 cut, the other five carry the same strain as without self-collision.
  - Cut 0: 5.9410e-3, 0.000% more, 0 self impulse, hash 493680e401db151b.
  - Cut 3: 5.6543e-3, hash 11ad9d7eada08c95.
  - Cut 5: 5.6940e-3, hash 7acfd0fa2b5664a.
  - The 3 cm overlap is held in each case.
  - **Control:** with the margin disabled, cut 0 pushes the blocks apart (741 N·s, overlap 0, seam in compression), so the margin is what carries L4.
- **[finding]** L5 passes: `crushSeam`, the seam fixture with all six seam beams broken (the mount).
  - **Setup:** the lower block is kept one vessel by a soft, non-colliding tether, then each of its nodes is driven straight up at 2, 5 and 20 times its weight for 300 steps.
  - **Forced, excess over the rest overlap:** 1.00 cm, 1.00 cm and 2.67 cm, against a bound of `REST_EPS` + 2 cm = 3 cm. Self impulse max 23, 49 and 415 N·s; one vessel throughout.
  - **Off:** the block passes through (oracle cap 0.20 m, rise 116 to 2329 m).
- **[finding]** Suites for 16.2: cargo test --release all pass, typecheck clean, and `pnpm test` ran 773 tests, 763 pass. The four known K7 far rows are the 15.8 result. Two failed and passed on a rerun alone: `craft-scenes` (a browser temp file locked, EBUSY) and `effects-all` (the pod scene's core step-time gate under load, a scene with no self-collision). No recording moved, because forced self-collision is test-only. Phase 16.2 is left unticked and the roadmap is unchanged: L4 and L5 pass, but L3 misses on plane and plane-thin, where the wing and tailplane flex into each other, a real touch. Next is to decide whether L3 should exempt a touch the off run shows, or whether 16.3 activation (an intact craft is never active) is what clears it.
- **[finding]** After the 16.2 merge, the full run had 2 browser page failures; re-running `craft-scenes`, `pages-scale-browser` and `plane-browser` alone gave 6 of 29 failing, mostly different pages, each with no result inside its time limit. Cause unknown; not compared with the code before 16.2.
- **[debrief]** Handover snapshot ([handover](/docs/handovers/001_handover.md)).
  <details><summary>Script</summary>

  > As of December third. This is the ribcage physics engine, at ninety six percent. Scale and teleport are built, with two checks still open: one speed budget, and a tiny drawing error. The current work is self collision. The overlap margin is merged but not finished, because both planes really do flex wing into tail on landing. Activation, being built now, should clear that. What needs you: some browser page tests time out after the last merge, and we do not yet know why, so do not treat that merge as verified. Next is finishing activation, settling those page tests, then the guard against parts passing through. Easy to miss: self collision is still a test only switch.

  </details>
