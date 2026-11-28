# Damping and stability: cause and fix consensus

**Status:** decided in phase 13.2b (see the decision log): the cause is the one-sided beam sweep, and the fix is a symmetric sweep. Written during Plan 013 after phase 13.2; no solver change has been made. The aim is to agree a cause and a fix, with the experiments that would separate the candidates, before 13.3 changes the substep rule or the solver. Evidence is in [ER 013](../engineering-records/013_damping_and_stability.md) (13.0 to 13.2); the plan is [Plan 013](../plans/013_damping_and_stability.md).

## The question put to every reviewer

A tall craft-built stack with sleeping off gains energy without limit (σ +0.0058 /s, kinetic energy 0.3 J to 308 J over 600 s). A pinned wing rings for tens of seconds. The ledger closes to 1e-12 and puts the gain in the structure step (predict, then one beam pass per substep, velocity from the position change). Growth falls as substeps rise (13 grows, 24 limit cycle, 32 decays). The wing's damping with beam damping off matches `ω h / 2`. Is "coarse substeps in this scheme" the cause, and what is the right fix?

## Facts all reviewers must keep in view (from the ER)

- Solver: XPBD small-steps form, `α = compliance / h²`, one Gauss-Seidel beam pass per substep, velocity from `Δx / h`, then a separate implicit `damp_beam` velocity pass. Substep rule: smallest `n` in 4..=32 with `ω_max · h ≤ c`, `c = 1`. `n` ∝ 1/c, so a smaller `c` means more substeps, not fewer.
- Stack at the rule: `ω_max` 596 rad/s, median 297, largest mass ratio across a beam 2.3, `n` = 13, `ω_max h` 0.76. Boundary between growth and decay lies between `ω_max h` 0.31 and 0.41.
- Pinned with no contact still grows (+3094 J in 240 s), at 10 substeps faster. Friction 0, sand, air off, no knock: all still grow. Reversed beam order: same σ. Beam damping ×0, ×1, ×2: σ +0.0053, +0.0058, +0.0063 /s (no help).
- Wing, beam damping off: ratio 0.0180 at 4 substeps, 0.0124 at 6, 0.0063 at 12, 0.0032 at 24, matching `ω_m h / 2`.

## Positions so far

| Topic | Opus (13.2) | Astra | Carbon | DeepSeek | Claude (Sonnet, author of this file) |
|---|---|---|---|---|---|
| Growth depends on `h` | yes | yes | yes, but not sufficient alone | yes, rule permits `ω h ≈ 1` | yes (measured) |
| Mechanism inside the step | not separated ("structure step") | one sweep leaves a coupled preloaded stack off equilibrium; velocity reconstruction feeds a bending mode | non-symmetric Gauss-Seidel operator plus mass ratios injects energy | rule/cap mismatch; ledger lumps velocity derivation with projection | not identified; all three are untested |
| Fix | lower `c` to about 0.3 (32 substeps, 2.5x beam work) | 32 substeps as a workaround; check the rule | alternate or symmetric sweep order, mass-ratio limit; avoid clamps | enforce `ω h` bound by construction (soften beams above the cap) and use `Δλ/h` impulses for velocity | decide after experiments; see below |
| Wing damping | structural damping on deformation only (13.4), rate set after 13.3 | stiffness-proportional `c = β k`, β fixed | `c = τ k` (relaxation time), implicit velocity pass | fix the velocity path, then `c = 2ζ√(k m_red)` composes to ζ per second | structural damping must be independent of `h`; the numerical floor is not a design input |

## Claude's take, with the places I disagree with the others

1. **Agreed:** the evidence proves timestep sensitivity, not mechanism. "More substeps cures it" does not show the fastest mode feeds the wave. A single undamped spring under this scheme should decay at any `h` (Astra), so growth must come from coupling, preload, order, aliasing or the damping pass.
2. **Astra's "13 to about 4" is an arithmetic slip.** `n` rises as `c` falls. Carbon and the ER are right that `c = 0.3` means 43 wanted, capped at 32.
3. **Carbon's order argument is fair:** reversing the beam order gives the adjoint operator with the same eigenvalues, so the earlier reversal test does not rule out Gauss-Seidel asymmetry. Alternating or symmetric order is therefore untested, not killed. **Carbon's mass-ratio part is weakened by the ER:** the largest ratio across a beam is only 2.3.
4. **DeepSeek's "720 to 780 rad/s" does not match the record** (`ω_max` is 596 rad/s, 13 × 60 Hz = 780 Hz is the substep rate). The aliasing idea still stands: 95 Hz is not 2 × 60 Hz, but a subharmonic of the substep or step rate has not been looked for.
5. **Cap-by-construction (DeepSeek) is attractive** because stiffer or taller structures will otherwise break the rule again. The cost is honest softness; it needs a measure of how soft a typical craft becomes.
6. **Do not lock in "raise substeps".** It may be right, but it is the most expensive option and hides the mechanism. I would only take it as the default fix if the sweep experiments below show the symmetric/alternating and equal-cost variants do not cure the growth.
7. **Wing damping:** everyone agrees the target must not rely on the numerical floor. Plan 13.4's "damp deformation, not rigid motion" and the reviewers' stiffness-proportional damping are close; the open question is which one gives a damping ratio that is right across modes (stiffness-proportional damps high modes more; a per-piece rate damps all slow modes equally). Test both on two modes of the free wing.

## Experiments, cheapest and most discriminating first

Each uses the awake craft stack (`stackScene(core, { sleeping: false })`) unless noted, structural damping off, and reports σ, amplitude, and the ledger terms.

1. **Stiffness sweep at fixed `n`** (DeepSeek): scale all stiffness so `ω_max h` runs 0.2 to 1.5 at `n` = 13. Plots σ against `ω h`; also shows whether the threshold is sharp (instability) or smooth (numerical damping fading).
2. **Equal-cost sweep comparison** (Astra): 13 × 1 sweep, 13 × 2 sweeps, 26 × 1 sweep. If 13 × 2 cures it, incomplete constraint convergence at fixed `h` is the cause.
3. **Symmetric and alternating order at `n` = 13** (Carbon): forward then reverse pass per substep (half compliance each), and alternate order on even and odd substeps.
4. **60 Hz × 26 against 120 Hz × 13** (Astra): same `h`, different outer step. A difference points at outer-step processing (sleep, contacts, clamps, recovery).
5. **Equal node masses, stiffness scaled to keep `ω_max h` and `n` fixed** (Carbon): isolates mass ratio from `h`.
6. **Mode decomposition of node velocities** (DeepSeek): is the standing wave at a multiple of the step or substep rate (aliasing), and is the first-mode ring-down frequency what the wing's `sqrt(k / m_red)` predicts?
7. **One beam and a three-beam chain against analytic backward Euler** (Astra): confirms the implementation does not itself add energy (compliance `1 / (k h²)`, multiplier reset per substep, reconstructed velocity).
8. **Velocity from the multiplier** (DeepSeek, `Δλ/h` impulses in place of `Δx/h` for the constraint part): does the `ω h / 2` floor go away without more substeps? Prototype only; it changes every hash.

## Results (phase 13.2b)

Run by `core/tests/mechanism.rs`, a test-side copy of the island solve with knobs (sweep count, sweep order, velocity source, outer step, stiffness and mass changes). With every knob at its default it is the core's step bit for bit, checked every step in the normal test run; nothing in `core/src` changed. Two kinds of number:

- **Time runs:** the awake craft stack on rock, air on, knocked with 1 kN for 6 steps after 5 s, 600 s. `σ` is the growth rate of the mid-ring sway amplitude per second (least-squares slope of its logarithm from 60 s on); the class uses the 13.1 classifier. "Structure" is the ledger's prediction plus beams plus contacts term over the 600 s; "damping" is the beam damping pass. Kinetic energy is the largest in the last 10 s window.
- **Linear rate:** the stack with its base pinned, no contact and no air, settled. The Jacobian of one 60 Hz step (central differences) gives the growth rate per second of its worst mode, `σ_lin`, and that mode's frequency. It is exact for small motion and has no fitting window, so it separates cases the time runs leave close.

| Variant | Beam passes per 60 Hz step | Time run: class, `σ` /s | Sway left at 600 s | Kinetic energy at the end | Structure / damping, J | `σ_lin` /s (pinned) |
|---|---|---|---|---|---|---|
| Today: rule, 13 substeps, 1 forward pass | 13 | growth, +0.0058 | 6.7 cm | 301 J | +1627 / −858 | +0.0106 |
| 1: `ω_max h` 0.3, 0.5, 0.76, 1.0, 1.5 at 13 | 13 | limit cycle, limit cycle, growth, growth, growth (+0.0000 to +0.0069) | | | | −0.0029, +0.0029, +0.0106, +0.0250, +0.0711 |
| 2: 13 × 2 passes, multiplier carried | 26 | decay, −0.0068 | 0.03 mm | 1e-4 J | +1.1 / −0.4 | −0.0039; **+0.031 at `ω_max h` 1.5** |
| 2: 13 × 2 passes, plain repeat | 26 | growth, +0.0059 | 3.6 cm | 156 J | +603 / −300 | +0.0105 |
| 2: 26 × 1 | 26 | limit cycle, +0.0001 (damping off: growth, +0.0017) | 1.3 mm | 0.17 J | −3.8 / −3.3 | −0.0008 |
| 2: 13 × 8 (and × 32) carried, converged | 104 | decay, −0.0092 | 0.008 mm | 6e-6 J | −0.3 / −0.4 | +0.0014 (unresolved) |
| 3: reverse order | 13 | growth, +0.0059 | 6.9 cm | 315 J | +1645 / −872 | +0.0105 |
| 3: alternating order (odd substeps forward, even reverse) | 13 | decay, −0.0080 | 0.02 mm | **0.47 J** | **+91,120 / −91,130** | −0.0089; decays at every `n` 4 to 26 and `ω_max h` to 2.0 |
| 3: symmetric, multiplier carried | 26 | decay, −0.0091 | 0.008 mm | 8e-6 J | +0.6 / −0.4 | +0.0006 (unresolved) |
| 3: **symmetric, half stiffness each pass** | 26 | **decay, −0.0089** (damping off −0.0076) | 0.01 mm | 9e-6 J | −8.0 / −0.5 | **−0.0113**; decays at `n` 4, 7, 10, 26 and at `ω_max h` 1.5 |
| 3: the same at 7 substeps | 14 | decay, −0.0106 | 0.004 mm | 1e-6 J | +5.6 / −0.2 | −0.0141 |
| 4: 60 Hz × 26 against 120 Hz × 13 | 26 | both limit cycle, +0.0001, same to four digits | 1.3 mm | 0.17 J | −3.8 / −3.3 | |
| 5: equal node masses, 13 | 13 | growth, +0.0075 | 4.9 cm | 233 J | +1043 / −430 | +0.0075 |
| 8: velocity from the multiplier, same direction | 13 | growth, +0.0058 (same bits up to rounding) | 6.7 cm | 301 J | +1627 / −858 | |
| 8: velocity from the multiplier, end-of-substep direction | 13 | growth, +0.0058 | 6.8 cm | 302 J | +1585 / −865 | +0.0106 |
| 32 × 1 (today's `c` 0.3 proposal) | 32 | damping off: limit cycle, +0.0001 | 1.4 mm | 0.21 J | −39 / 0 | −0.0023 |

**Experiment 6 (modes).** The stack's lowest modes, from its stiffness and mass with the gravity load included, are a sway pair at 0.586 Hz, then 2.58, 3.11 and 4.54 Hz; the fastest is 135 Hz (`ω h` 1.09 at 13 substeps). The growing motion is the sway pair: from 20 s to 240 s, modes 0 and 1 hold all but 2e-6 of the kinetic energy. The mid-ring sways at 0.540 Hz throughout (the scheme runs the sway 8% slow), which is 111 steps and 1444 substeps per period, so it is no multiple or fraction of either rate. The Jacobian's worst mode is the same 0.540 Hz sway, `σ_lin` +0.0106 /s.

**Experiment 7 (exact small cases).** One beam with one end pinned: one projection pass equals backward Euler to 1e-12 (`one_beam_is_backward_euler`, normal run). A three-beam chain along one line (equal, mass ratio 2.3, stiff middle), one forward pass against exact backward Euler, `ω_max h` 0.1 to 3: the spectral radius per substep is below 1 in every case (0.898 to 0.9999), forward or reverse order, and no state gains energy in one substep. The scheme slightly under-damps compared with backward Euler, but adds no energy to a chain. Growth needs the stack's cross-braced three-dimensional coupling. The gravity load is not needed: the pinned stack with gravity off and every rest length set to its settled length still grows (`σ_lin` +0.0094 /s).

### Each experiment against each candidate cause

| Experiment | (a) Gauss-Seidel asymmetry | (b) rule and cap mismatch | (c) aliasing | (d) velocity from position |
|---|---|---|---|---|
| 1 stiffness sweep | inconclusive | kills (smooth, grows inside the rule) | inconclusive | inconclusive |
| 2 equal-cost sweeps | supports (carried passes cure, plain repeat does not) | kills (13 × 2 cures at the same `n`) | inconclusive | inconclusive |
| 3 symmetric and alternating order | supports (both cure, reverse does not) | kills (cures at the same `n`) | inconclusive | inconclusive |
| 4 60 Hz × 26 against 120 Hz × 13 | inconclusive | inconclusive | kills (outer rate does not matter) | inconclusive |
| 5 equal masses | inconclusive (rules out the mass ratio only) | inconclusive | inconclusive | inconclusive |
| 6 modes | inconclusive | inconclusive | kills (lowest sway pair, 111 steps per period) | inconclusive |
| 7 one beam and chain | supports (a chain cannot grow; it takes the cross-braced coupling) | inconclusive | inconclusive | kills (one beam is backward Euler) |
| 8 velocity from the multiplier | inconclusive | inconclusive | inconclusive | kills (same growth) |

### Verdict per candidate cause

- **(a) Gauss-Seidel asymmetry: supports.** A single forward pass is a non-symmetric operator (each beam sees the corrections of the beams before it but not after). Reversing it gives the mirror operator with the same growth (+0.0059, as 13.2 found). Breaking the one-sidedness cures it at 13 substeps: alternating order (−0.0080), symmetric order (−0.0089 to −0.0091), or iterating towards the converged solve (−0.0068 to −0.0092). Repeating the same pass without the carried multiplier does not (+0.0059), because it only makes the beams look stiffer. Mass ratio is not the driver: equal masses still grow (+0.0075).
- **(b) Substep rule and cap mismatch: kills, as the cause.** The stack grows at 13 substeps, well inside the rule (`ω_max h` 0.76 ≤ 1) and far from the cap of 32. Experiment 1 shows a smooth rise, not a sharp threshold: `σ_lin` −0.003, +0.003, +0.011, +0.025, +0.071 /s at `ω_max h` 0.3, 0.5, 0.76, 1.0, 1.5. Lowering `c` only works below about 0.4. That needs 26 to 32 substeps here, and with beam damping off even 26 still grows (+0.0017) and 32 only reaches a limit cycle.
- **(c) Aliasing: kills.** The growing motion is the lowest sway pair, 111 steps per period, with no energy elsewhere. A 120 Hz outer step gives the same numbers as 60 Hz at the same substep length.
- **(d) Velocity from the position change: kills.** Taking velocity from the multiplier along the same direction gives the same bits up to rounding, as the algebra says. Using the end-of-substep direction changes the derive term (+36 J) but not the growth (+0.0058, `σ_lin` +0.0106).

## Decision log

- **[decision]** (experiments 1 to 8, phase 13.2b) The 13.3 fix is a **symmetric beam sweep in every substep**: one ascending pass, then one descending pass, each at half stiffness (twice the compliance, so `α` doubles), with the multiplier reset per pass as today. The substep rule, `c` = 1 and the cap of 32 stay as they are.
  - **Cost:** twice the beam projection work. Today's `c` 0.3 proposal costs about 2.5 times here and still only reaches a limit cycle with damping off. Contacts, the velocity derive and beam damping are unchanged.
  - **Evidence:**
    - At 13 substeps the stack decays (`σ` −0.0089 /s, −0.0076 /s with beam damping off) and comes to rest (9e-6 J left).
    - On the pinned stack it decays at every substep count tried from 4 to 26 and at `ω_max h` up to 1.5.
    - The sway runs at 0.540 Hz, the same as today.
  - **Rejected:**
    - Alternating order is free and also stops the growth, but it never comes to rest. The forward and reverse passes settle the loaded stack to two slightly different shapes, and swapping between them every substep leaves a buzz at half the substep rate: 0.47 J of kinetic energy, against 9e-6 J for the symmetric sweep, with about 91 kJ churned through beam damping in 600 s. That would keep craft awake and feed friction.
    - Two passes with the multiplier carried cost the same and decay at 13 substeps, but grow again at `ω_max h` 1.5 (`σ_lin` +0.031).
    - The symmetric sweep with the multiplier carried decays in the time run, but its linear rate is unresolved.
  - **Hash movement (prediction only):** every scene with moving beams changes bits, so every committed `.rcrd` golden and every hard-coded state hash moves, and is re-recorded in 13.6. On the awake stack, if 13.3 uses the same arithmetic as the test (compliance times 2 in each pass), step 300 goes from `0xe81efb3af5ec6016` to `0xfe14ac6e0d42f707`, step 600 from `0xe0f234ccc0c9dbcd` to `0x9f8446c4825dd69e`, and step 1500 from `0x0bbe790e208d43a3` to `0xf62a17da395a954e` (`fix_hash_prediction`).
  - **Left for 13.3:** confirm on the terrain tower and the wing, with beam damping off. Run the wing's `ζ_floor` again, because the symmetric pass has its own numerical damping and 13.4 sets its rate above it. Decide whether bodies and joints in a mixed island take part in both passes.
- **[decision]** (phase 13.3 revision) Implemented the **symmetric sweep with carried Lagrange multiplier** (ascending then descending pass per substep, full stiffness, `λ` carried in `last_lambda` across the two passes, return-mapping plastic flow once after both passes) instead of the half-stiffness split. The half-stiffness split introduced an `O(ω² h²)` static stiffness bias (~2% too stiff on a hanging mass) and capped each pass separately (~1.6× yield force). Carrying `λ` gives exact single-beam static equilibrium, exact yield caps, `O(h⁴)` cantilever convergence, and faster decay on the awake stack (`σ` −0.0099 /s).

## What would change the plan

- If experiments 2 or 3 cure the growth at `n` = 13, 13.3 becomes a sweep-order or sweep-count change (cheaper than 2.5x), not a `c` change.
- If only more substeps cure it and experiment 1 shows a sharp threshold, 13.3 is the `c` change plus the cap-by-construction guard, so no island can sit above the boundary.
- If experiment 8 removes the wing's floor, 13.4's damping target is simpler (the floor is gone, the rate stands alone).
