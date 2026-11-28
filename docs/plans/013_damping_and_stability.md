---
type: Plan
title: Damping and stability
description: Measure why built structures ring for tens of seconds and why a tall structure's wobble can grow, fix any energy gain at its source, then add a momentum-keeping structural damping that the assembler turns on by default, so craft settle like metal with no tuning by the consuming game.
timestamp: 2026-11-28T12:00:00.000Z
status: planned
record: /docs/engineering-records/013_damping_and_stability.md
tags: [stability, damping, energy, solver, determinism]
---

# Plan 013: Damping and stability

**TL;DR.** Two reports, possibly one cause. (A) Wings and other slender parts ring for tens of seconds: the per-beam damping ratio is set against each beam's own two end masses, which makes it stiffness-proportional, so a slow global bending mode gets a damping ratio far below the 0.05 the generators ask for. (B) A tall structure left running wobbles more and more: that is energy gain, not weak damping, and it needs a source. A makes B visible: with almost no damping on slow modes, any small source wins. This plan measures both first (13.0 to 13.2), fixes any source at its root (13.3), and only then adds a structural damping that acts on deformation, never on the craft's overall motion, on by default through the assembler (13.4 to 13.5). Measurement first; no fix is written before its phase.

Not on the version 1 path as a new milestone: tracked as a follow-up like Plan 012, no roadmap weight unless the owner asks. It reopens nothing ticked: the milestone 1 check "a resting structure gains no energy over ten minutes" stays true (it was measured at rest); this plan adds the moving case.

## Why

- **A, measured by the owner in a consuming game.** A free aircraft (truss and tank fuselage, two light aluminium wings from the wing generator) dropped from 1.5 m: the wings ring for a long time and do not feel like metal. Pinned-wing reduction (span 5 m, aluminium, spar area 3e-5 m², 600 kg, 5 bays, fuselage pinned, fixed 60 Hz): tip still moving 3.6 cm from 8 to 25 s after release at `ZETA_STRUCTURE = 0.05`; 1.7 cm at 0.2; 0.5 cm at 0.5; 0.1 cm at 1.0. Even critical per-beam damping does not stop it.
- **B, from earlier use.** A tall tower or large structure left running for a long time develops a standing wave in its middle that grows and never weakens.
- **What is already known.** ER 001 (phase 1.4) found beam damping alone leaves a truss's first bending mode ringing for over 40 s, "because damping on stiff beams barely touches slow modes". ER 004 (4.1) wrote that `ζ` is "the damping of the slow modes only"; the measurement above says otherwise for global modes, and 13.0 settles it. The spec's minimum-damping guard (risk table: undamped ringing or flutter) exists per beam but not per mode, and the spec's debug energy monitor was never built.

## The working explanation for A (to be confirmed in 13.0, not assumed)

`dampingFor` (`src/parts/material.ts`) gives each beam `c = 2ζ·sqrt(k·μ)` with `μ` the reduced mass of its two ends, which is `c = (2ζ/ω_b)·k` with `ω_b = sqrt(k/μ)` the beam's own axial frequency. A dashpot proportional to stiffness gives a mode of frequency `ω_m` a damping ratio of about `ζ · ω_m / ω_b`. A wing's first bending mode is tens of rad/s; its spars' `ω_b` are hundreds to over a thousand (the substep rule allows up to 1440 at 24 substeps). So the first mode sees `ζ` divided by 10 to 50. The solver's own numerical decay, about `ω² h / 2` (ER 004, 4.1), scales with `ω²` and is negligible there too. Any damper acting on the relative speed of neighbouring nodes behaves this way, so no per-beam formula alone can fix it; slow modes need a term that sees the whole piece's deformation.

## Settled before building

- **Fix the source, do not mask it.** Every energy-gain acceptance (E1, E3 growth) is checked with the new structural damping **off**. Damping that hides a gain does not pass.
- **Damping acts on deformation only.** The new term removes velocity relative to each piece's own rigid motion (its centre-of-mass velocity and its spin from its angular momentum). A craft in free fall, a spinning craft, a plane in a steady turn and a wreck tumbling across the ground lose nothing to it. Linear and angular momentum are kept to rounding by construction.
- **A piece is a beam-connected component** inside an island: joints (hinges, rotors, servos) and craft contacts do not join pieces, so wheels spin and craft slide past each other undamped by it. Docking welds with beams, so a docked pair is one piece. A piece holding a pinned node is anchored: its reference velocity is zero.
- **Default on through the assembler, off in a bare world.** The core gets a per-node rate (1/s), zero by default, so a world built by hand and every committed recording behave bit for bit as today. `assemble` / `compileCraft` send the default rate with every craft, so a consuming game that builds craft from parts gets it with no setting. Per node, not per world, so a later per-part or per-material field needs no new ABI.
- **Deterministic as everything else:** sums in packed node order, the existing `Sym3` inverse, no library maths, no fused multiply-add, inside the island task (layout rule 5), same bits on 1, 2 and 8 threads and in WebAssembly.
- **`ZETA_STRUCTURE` stays 0.05** unless 13.5's measurements say otherwise: it already damps the fast local modes, and changing it moves every generator's beam numbers.

## Acceptance, decided now

Numbers are **[decision]**; a phase that cannot meet one writes the measured value and the reason in the record and asks, rather than moving the bar.

| # | What | Pass |
| --- | --- | --- |
| E1 | No energy gain in a free elastic structure | A free wing (default spars, and the 3e-5 m² variant) plucked in free fall, structural damping off: the internal energy (elastic plus kinetic relative to the piece's rigid motion) has a 10 s window maximum that never exceeds the previous window's by more than `2^10 · ε ·` (sum of absolute terms), over 10 minutes (36,000 steps). Undamped (`ζ = 0`), the envelope may stay flat; it may not rise. |
| E2 | Pinned wing settles like metal | The owner's pinned wing (span 5 m, aluminium, spar 3e-5 m², 600 kg, 5 bays) and the same wing with default spars, in aluminium, steel and carbon, tip plucked 10 cm and released: tip amplitude (half peak-to-peak in a 1 s window, about its settled position) under **1.0 cm by 3 s** and under **0.2 cm by 6 s** (today: 3.6 cm at 8 to 25 s). Not mush: the tip crosses its settled position at least **3 times** in the first 2 s whenever the first mode is above 1 Hz. |
| E3 | A tall structure under gravity, no input | Two towers, each run 10 minutes after a 5 s settle and a small knock: the terrain page tower (`STANDARD_TOWER`, on rock) and a craft-built stack (five tanks and a truss on rock, not clamped, sleeping at its default). With structural damping **off**: classified "decay" or "rest" (see the classifier), never "growth" or "limit cycle". With it **on**: mid-height horizontal amplitude under **1 mm by 60 s**, top position drift from 60 s to 600 s under **5 mm**, and total energy after 60 s never above its 60 s value plus the rounding tolerance. |
| E4 | Overall motion untouched | Free fall and free spin of a wing and of the hopper with damping on against off: centre-of-mass velocity and angular momentum agree to `1e-12` relative over 10 s. A rover coasting on its rotors loses no extra speed (within `1e-9` relative over 10 s). |
| E5 | Feel bands still met | Hopper 4.8 bands (no yield at 2 m/s, stands at 3 m/s, snaps a leg in at least 4 of 5 rough spots at 7 m/s); plane: about 0.18 m tip bend per g within 10%, survives 4 g, snaps above 6 g at 180 m/s; flutter onset (ER 006, about 30 m/s) moves up by at most 20% and never down; 8.10 crash outcomes (crumple within 0.3 m, wing lost to the tall rocket, raft holed). |
| E6 | Determinism | Same hash twice; 1, 2 and 8 threads and WebAssembly give native bits; **every committed `.rcrd` replays to its recorded hash unchanged** (none sends the new command). |
| E7 | Cost | The pass costs at most 1% of a step on B1 scenes and on B3; B1 to B5 of Plan 008 still met. |

**Classifier for growth against slow decay** (13.1 builds it, every later phase uses it). Track one node's displacement from its settled mean (mid-height for towers, tip for wings) and the island's kinetic energy. Per 10 s window `k`: amplitude `a_k` (half peak-to-peak) and kinetic maximum `K_k`. Over the windows after 60 s, fit `σ` = slope of `ln a_k` against time (least squares).
- **rest:** every `a_k < 1e-6 m`.
- **decay:** `σ < −0.001 /s`.
- **limit cycle:** `|σ| ≤ 0.001 /s` with `a_k ≥ 1e-6 m` (a source balancing the damping: a failure when damping is on).
- **growth:** `σ > 0.001 /s`, or any window with `a_k ≥ 1e-5 m` and `a_k > 2 · min(a_j, j < k)`.
`K_k` must agree in class (`ln K` slopes at twice `σ`); a mismatch is logged, and the case is re-run at twice and half the damping: a true source shows as growth at low damping, slow decay rescales with the damping.

## Hashes and recordings

- **Unchanged:** every committed `.rcrd` (weak bridge, tower collapse, hard landings, collisions, raft breach, plane circuit as recorded) replays to its recorded hash, because none sends the new command; the core tests that build worlds by hand keep their hashes. 13.4 proves this before any default is turned on.
- **Moved once, on purpose (13.6):** hashes of scenes rebuilt from the generators at test time, once the assembler sends the rate. Expected: the plane circuit (`0x5e15eafd98b72994`, also in `docs/research/consumer-api.md` and the package test), the hopper hop and landings (rigid and all-live builds), the tall rocket, raft, rover, collision scenes, the thread and B3 goldens built from craft, and the command dumps in `test/fixtures/*.cmds`. 13.6 lists the real set by running the suite, each old to new in the record.
- **How:** fixtures a test compares byte for byte with a fresh build (for example `plane-circuit.rcrd`) are re-recorded by their own scripts; the old plane circuit is kept as a renamed legacy fixture that must still replay to its old hash, guarding "old recordings still replay". ABI 25 (the new command), package version 0.2.0 (a consumer-visible hash moved). Any energy fix in 13.3 that moves hand-built goldens follows the same rule: listed old to new, its own ABI if it adds a command, never silently.

## Hypotheses for B, most likely first

The amplifier is A: wherever slow-mode damping is near zero, a source of a fraction of a percent per cycle grows. The sources:

| # | Hypothesis | Code | Experiment that confirms or kills it (13.2) |
| --- | --- | --- | --- |
| H1 | Ground contact feeds the base: position-based push with start-pose recovery, friction from the substep-start position, beam-midpoint contacts and the shared push of a body's corners run every substep forever under a standing structure. | `core/src/solver.rs`: `push_ground_contact_rec`, `ground_friction_rec`, `patch_push`, the contact loops in `solve_island` | Same tower pinned at the base, on rock, on rock with friction 0 (held sideways by pins), on sand. Ledger term: contact work `Σ J · v` per step. Growth only with contact, and contact work positive on average: confirmed. |
| H2 | Sleep and wake cycling in craft-built structures: segments near the threshold sleep and wake again; each switch keeps momentum and kinetic energy (tested), but the elastic energy frozen at sleep is released at a changed load on wake. | `core/src/sleep.rs` (`sleep_before_solve`, `sleep_after_step`, `sleep_form_bodies`), `core/src/estimate.rs`, `core/src/body.rs` | Sleeping on against off; log every switch with internal energy (elastic included) just before and after. Growth only with sleeping on, energy steps up at switches: confirmed. |
| H3 | The substep count changes from step to step (riding weights, island joins), and the solver's softness `0.4 (ω h)²` moves the equilibrium each time. | `core/src/solver.rs` `substep_count_with`; `core/src/task.rs` `Substeps` | Log `n` per island per step; re-run with `step_with_substeps` at the largest `n` seen. Growth gone at a fixed `n`: confirmed. |
| H4 | The one-pass Gauss-Seidel solve (beams, then joints, ground, craft contacts, in fixed order) is not energy-stable on a ringing structure; it was only ever measured at rest. | `core/src/solver.rs` `solve_island`, `solve_distance`, `damp_beam` | Pinned base, no contact, no sleeping, fixed `n`, `ζ` 0 and 0.05; a test-only reversed beam order. Growth here: confirmed (and its rate against `ω h`). |
| H5 | Explicit environment forces with a one-step lag: thrust as a follower force (a physical flutter source for a column under thrust), aero frames from step-start positions, buoyancy. | `core/src/thrust.rs`, `core/src/aero.rs` `apply_aero`, `core/src/hull.rs` | Air off and on, no thrust, dry land. Ledger term: external work. A still tower in still air should show zero; anything else is confirmed. |
| H6 | Yield ratchet: beams near yield at the base move their rest length a little each cycle. | `solve_distance` cap, `core/src/failure.rs` | Count yield events and the sum of `rest − rest0`. Gives drift, not growth; confirmed only if drift tracks the amplitude. |
| H7 | Host side, not the core: a page applying a force every step, render interpolation, 32-bit render positions far from the origin. | the page scripts, `src/sim-client.ts`, `lerpPositions` | Record the page's command list over a long run and replay it headless. Headless decays while the page grows: confirmed. |

**Energy ledger** (13.2): per step, `ΔE = W_external + W_contact + W_switch − D_beam − D_structural − D_numerical`, with the first five measured and the numerical part the remainder. Built test-side from what the world exposes (contact impulses, forces, switch logs); the core gains no state for it.

## Phases

Each phase ends with `cargo test`, `pnpm test` and `pnpm typecheck` passing, the goldens replaying, its acceptance numbers in a dated section of the record, and something observable (a printed table or a test). Weights are each phase's share of this plan's progress. All headless; no rendering.

Order: 13.0 and 13.1 (side by side) → 13.2 → 13.2b → 13.3 (only if 13.2 finds a source) → 13.4 → 13.5 → 13.6 → 13.7.

- [x] **13.0 Reproduce A** (weight 10, **Sonnet**: the formulas are given). `core/tests/ring.rs` (or a TS test through the assembler if the wing must come from the generator): the owner's pinned wing and the default-spar wing, plucked 10 cm, 60 s; free wing in free fall. Logs tip amplitude per 1 s window, internal energy, first-mode frequency (zero crossings) and decay rate at `ζ` 0.05, 0.2, 0.5, 1.0. *Observable:* a table reproducing the owner's numbers within 30%, and the measured first-mode damping ratio against `ζ · ω_m / ω_b` (the working explanation holds if within a factor of 2; if not, the record says so and 13.4 is re-planned before it starts).
- [x] **13.1 Reproduce B and the classifier** (weight 10, **Sonnet**). The classifier above as a shared test helper; the two E3 towers and the free wing for 10 minutes each (ignored tests, release run), energy and amplitude per window to `artifacts/stability/` (local). Also try the owner's scene once named (see open questions). *Observable:* one class per scene; at least one scene classed "growth" or "limit cycle", or the record says B did not reproduce and which scenes were tried.
- [x] **13.2 Ledger and the seven experiments** (weight 20, **Opus**: the numerics are the point). The ledger, then H1 to H7's experiments on whichever 13.1 scene grows (or the most suspicious if none). *Observable:* each hypothesis marked confirmed, killed or not reachable, with its number; the ledger closes within 1% of `ΔE` on the growing scene.
- [ ] **13.2b Mechanism experiments** (weight 15, **Opus**). Added after three outside reviews of 13.2 disagreed on mechanism and fix; the positions and the eight experiments are in [damping-stability-consensus](../research/damping-stability-consensus.md). Run them on the awake craft stack with structural damping off, cheapest first: (1) stiffness sweep at 13 substeps, `ω_max h` 0.2 to 1.5; (2) 13 substeps with 1 and 2 beam sweeps against 26 with 1 (equal cost); (3) symmetric (forward then reverse, half compliance each) and alternating beam order at 13 substeps; then (4) 60 Hz × 26 against 120 Hz × 13, (5) equal node masses, (6) mode decomposition of node velocities (aliasing), (7) one beam and a three-beam chain against analytic backward Euler, (8) velocity from the multiplier as a prototype. Test-only code and test-only scheduling; no core change, no hash change. *Observable:* σ and the ledger terms per variant in a table, each experiment marked supports, kills or inconclusive for each candidate cause, a `[decision]` in the consensus doc's log naming the 13.3 fix and its cost, and every hash unchanged.
- [ ] **13.3 Fix the energy source** (weight 15, **Opus**). Only what 13.2 confirmed. Candidate fixes, cost in brackets: H1 friction and recovery as velocity-level corrections, or recovery that never moves a node towards the slip direction (a contact-pass change; moves every grounded golden); H2 a sleep hysteresis (wake level above sleep level by a margin, a longer quiet window) or re-solving the woken segment against its neighbours for one substep before release (one extra pass on wake only); H3 substep hysteresis, the count changes only after it has wanted to for 60 steps (no cost; moves goldens where `n` flickers); H4 alternating beam order per substep (no cost; moves every golden, so only with a measured gain); H5 for thrust, nothing (physical) unless it grows with no thrust. *Observable:* the growing scene classed "decay" or "rest" with structural damping off (E1, E3 off-case), and the moved goldens listed. If 13.2 found no source, this phase closes with the numbers and its weight counts as done.
- [ ] **13.4 Structural damping in the core** (weight 15, **Opus**). Per-node rate `struct_damp` (1/s), set by `CMD_SET_STRUCT_DAMP` (node range, rate), ABI 25, in the hash only once any rate is non-zero. Once per 60 Hz step, after the last substep, in the island task: per piece (beam-connected component, found when the island is packed), mass, centre, `V`, `L`, inertia (riding nodes through their body's mass and spin), `ω = I⁻¹ L`; each free movable node `v ← v_rigid + (v − v_rigid) / (1 + α·dt)` with `α` the piece's mass-weighted rate; anchored pieces use `v_rigid = 0`; a body's own spin relative to the piece likewise. Every slow mode's amplitude then decays as `e^(−α t / 2)`, whatever its frequency. Tests (`core/tests/structural_damping.rs`): E4 (momentum and spin to 1e-12, steady turn unaffected, rotor coast), two modes of a free truss decaying at `α / 2` within 5%, an anchored cantilever, contact-joined craft sliding undamped, zero rate bit-identical to today on every golden. *Observable:* the 13.0 wing with the rate sent by hand meets E2, at the substep rule 13.3 leaves. The 13.0 floor (`ζ_m` 0.015 to 0.019 with `ζ` 0) is the solver's own numerical damping, about `ω_m h / 2` (ER 013, 13.2), so it shrinks as the substep count rises; E2 is met by the rate, not by the floor.
- [ ] **13.5 The default** (weight 15, **Opus**: feel). The assembler sends the default rate for every craft node (`STRUCT_DAMP_DEFAULT` in `src/parts/part.ts`); scenes in `src/scenes3d.ts` send it too. Starting value **α = 2.0 /s** **[decision]**: a slow mode falls to 5% in 3 s (half in 0.7 s), giving about ζ 0.16 at 1 Hz, 0.05 at 3 Hz and 0.8 at 0.2 Hz (a very floppy tower barely overshoots, which suits a building game). Tuned only within 1.0 to 3.0 and only to meet E2, E3 and E5 together, after 13.3 and at its substep rule (a finer substep removes the numerical floor the wing has today). *Observable:* E2, E3 (on-case) and E5 pass; a table of ring-down times for the three materials.
- [ ] **13.6 Goldens, docs and version** (weight 8, **Sonnet**; the re-record runs are **Haiku**). Re-record the moved fixtures by their scripts, keep the legacy plane circuit, update the hard-coded hashes with old to new in the record, `docs/research/consumer-api.md` (new hash, the rate and that it needs no setting), `docs/research/core-data-layout.md` (the structural damping pass in the solver outline), the spec's risk row ("a minimum damping on every beam, and structural damping on every piece"), package 0.2.0. *Observable:* the whole suite green, E6.
- [ ] **13.7 Cost, guards and the demo** (weight 7, **Sonnet**). The benchmark (E7) natively and in the browser; the debug-build energy monitor the spec asks for (an island with no external input whose internal energy window maximum rises is reported, debug only, no state); the regression guards below in the normal run or the release `--ignored` run. A short narrated before-and-after of the pinned wing and the tower, Kokoro per segment, audio checked, kept local in `artifacts/videos/`. *Observable:* the benchmark table and the guard list green.

## Regression guards (kept after the plan)

- `core/tests/energy.rs`: the existing resting truss, plus a ringing pinned truss and a free wing (E1), 10-minute versions as release `--ignored` tests.
- `core/tests/structural_damping.rs`: E4, the two-mode decay rate, anchored and contact cases, zero rate bit-identical.
- A stability test per E3 tower (release `--ignored`, 10 minutes; a 60 s version in the normal run).
- `test/wing-ring.test.ts`: E2 through the generator and assembler, all three materials.
- Existing and still binding: `test/tall-rocket.test.ts` (switch energy), `test/landing.test.ts` (4.8 bands), `core/tests/flutter.rs`, `test/plane-flight.test.ts`, `core/tests/threads.rs` (1, 2, 8 threads), every recording replay test, and the legacy fixture replay.

## Performance

Plan 008's budget stands (core in half a 60 Hz frame; B3 at most 6.0 ms native on 4 threads and 8.3 ms in the browser; one craft within 10% of its 7.11 time). The pass is about 30 operations per node once per step against a beam solve of `substeps × beams` (typically 20 to 30 times the node count), so the expected cost is under 0.5% of a step; E7 allows 1%. Fewer ringing segments may let more of a craft sleep, which can make steps cheaper; measured, not assumed. 13.3's fixes carry their own cost notes above.

## What the consuming game must not have to do

- Set any damping value for craft built from ribcage's parts: the assembler sends the default.
- Pick a damping ratio per part, tune substeps, or add drag to make things settle.
- Know about pieces, rigid fits or rates. The only change it sees is a moved hash in 0.2.0, listed in the consumer API page.
- A per-part or per-material override may come later (a craft file field, version 2) only if 13.5 shows the default cannot fit all three materials; it would be optional and default to the engine's value.

## Open questions

- [ ] Which scene showed the growing wobble (B): the terrain page tower, a craft-built tower or rocket, with sleeping or air on, on land or in water? 13.1 tries both towers; the real scene shortens 13.2.
- [ ] May the generator-built hashes, including the plane circuit the consuming game's tests may use, change once in package 0.2.0? (Default: yes, listed old to new; the 0.1.x tag stays for anyone pinned to it.)
