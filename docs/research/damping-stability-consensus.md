# Damping and stability: cause and fix consensus

**Status:** open. Written during Plan 013 after phase 13.2; no solver change has been made. The aim is to agree a cause and a fix, with the experiments that would separate the candidates, before 13.3 changes the substep rule or the solver. Evidence is in [ER 013](../engineering-records/013_damping_and_stability.md) (13.0 to 13.2); the plan is [Plan 013](../plans/013_damping_and_stability.md).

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

## Decision log

Empty. Record each decision here as `[decision]` with the experiment numbers behind it, then link it from the ER and from Plan 013 phase 13.3.

## What would change the plan

- If experiments 2 or 3 cure the growth at `n` = 13, 13.3 becomes a sweep-order or sweep-count change (cheaper than 2.5x), not a `c` change.
- If only more substeps cure it and experiment 1 shows a sharp threshold, 13.3 is the `c` change plus the cap-by-construction guard, so no island can sit above the boundary.
- If experiment 8 removes the wing's floor, 13.4's damping target is simpler (the floor is gone, the rate stands alone).
