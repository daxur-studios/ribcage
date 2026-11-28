---
type: EngineeringRecord
title: Damping and stability
description: Findings and decisions for measuring ringing and energy gain in built structures and adding structural damping by default.
timestamp: 2026-11-28T12:00:00.000Z
plans: [/docs/plans/013_damping_and_stability.md]
tags: [stability, damping, energy, solver, determinism]
---

# ER 013: Damping and stability

## 2026-11-28 (planning)

- **[action]** Plan written: [Plan 013](/docs/plans/013_damping_and_stability.md), measurement first (13.0 to 13.2), then any energy fix, then structural damping on by default through the assembler.

## 2026-11-28 (13.0 reproduce A: the pinned wing)

- **[action]** Tests: `test/ring-wing.test.ts` (quick: the owner wing; `RIBCAGE_LONG=1`: the full table and the free wing), helpers in `test/stability-support.ts` and `test/stability-wing-support.ts`. Measurement only; no core, solver or damping change. The tables go to the gitignored `artifacts/stability/`.
- **[verified]** Owner wing (span 5 m, aluminium, spar 3e-5 m², 600 kg, 5 bays, fuselage truss pinned, `ζ` 0.05): tip movement between 8 s and 25 s after the gravity release is 3.86 cm, against the owner's 3.6 cm (+7%, inside the 30% bar); 0.15 cm between 25 s and 50 s. The same wing at `ζ` 0.2, 0.5, 1.0: 1.87, 0.59, 0.17 cm.
- **[observation]** The pluck is a 4-step half-sine pulse on every wing node (share growing as the square of the span fraction, projected to zero net force and moment), and the response is the plucked run minus the unplucked twin. It is 2 cm at the tip, not the planned 10 cm: the force is capped at 30 kN because the default-spar aluminium wing yields above about 40 kN; the response is linear to rounding below that.
- **[verified]** First mode, owner wing: 1.37 Hz (aluminium), 2.3 (steel), 1.8 (carbon); default-spar wing 2.75, 4.6, 3.6 Hz. Half peak-to-peak of the pluck response at `ζ` 0.05 for the owner aluminium wing: 1.76 cm in the first second, 0.79 cm ending at 3 s, 0.45 cm ending at 6 s, still 0.02 cm at 21 to 24 s. The default-spar aluminium wing: 1.86, 0.17, 0.06 cm.
- **[verified]** Measured first-mode damping ratio `ζ_m` at `ζ` 0.05 is 0.021 to 0.022 on all six wings, against the working explanation's `ζ · ω_m / ω_b` of 0.003 (owner wings, `ω_b` the spars' median 134 to 226 rad/s) and 0.002 (default wings, spar median; 0.006 with the median over all beams). The total is 7 to 12 times the prediction, so by the plan's own rule the explanation does not hold as written.
- **[verified]** Cause of the gap, measured: with every beam's `ζ` set to 0 the pinned wing still decays, at `ζ_m` 0.015 to 0.019 on all six wings (owner aluminium: decay 0.154 per second, response 1.8, 0.84, 0.53 cm at the same three windows). Subtracting that floor, the part the beams add at `ζ` 0.05, 0.2, 0.5, 1.0 for the owner aluminium wing is 0.005, 0.015, 0.032, 0.070, against predicted 0.003, 0.013, 0.032, 0.050: the explanation holds for what the beams add (within a factor of 2 on every owner wing; the default wings are 3.5 times above the spar-median prediction but within 1.1 of the all-beam one). So the slow mode's damping is a small beam-added part on top of a floor from something else, which 13.2's ledger has to name. Not hypothesised here.
- **[verified]** Free wing in free fall (no fuselage), 10 minutes, `ζ` 0.05, internal motion only (tip minus centre of mass): unplucked, it stays at rounding (class rest, amplitude at most 4e-13 m, 2e-10 m at the end from the large fall height); plucked with 3 kN (3.7, 2.1 and 2.8 cm for aluminium, steel, carbon), class decay, `σ` about -0.012 per second, back at rounding noise by 600 s. The residual spin is 3e-7 rad/s or less.
- **[action]** The wing table covers both spar sets, three materials and `ζ` 0.05, 0.2, 0.5, 1.0, at 50 s per case; the plan's 60 s is shortened because every wing is at rounding noise within 50 s at `ζ` 0.5 and above, and the 8 to 25 s and 25 to 50 s windows carry the owner comparison.

## 2026-11-28 (13.1 reproduce B and the classifier)

- **[action]** Classifier built exactly as the plan's section (10 s windows, `σ` from 60 s, rest below 1e-6, band 0.001, growth also on a window above 1e-5 and over twice the earlier minimum, K cross-check) in `test/stability-support.ts`, with synthetic-series tests in `test/stability-towers.test.ts`. Quick mode runs 80 s of each scene (about 7 s in all); `RIBCAGE_LONG=1` runs 600 s per scene and writes amplitude and kinetic maximum per window to `artifacts/stability/`.
- **[verified]** Terrain page tower (the standard tower on rock, 100 kg nodes, knocked with 3 kN on the roof for 6 steps after 5 s of settling), 600 s: class rest. Mid-height amplitude 3.6 mm in the first window, 8e-14 m in the last; roof drift 4e-15 m; K and amplitude agree; this scene has no segments, so it never sleeps and is live throughout.
- **[verified]** Craft-built stack (a truss and five tanks on rock, not clamped, sleeping at its default), knocked with 1 kN on the mid ring, 600 s: class rest. 1.2 mm in the first window, 6e-13 m at the end; all 17 segments were asleep after the knock, so the verdict is a rest by sleeping.
- **[verified]** The same stack with sleeping off (every body live), 600 s: class growth. Amplitude of the mid ring 3.3 mm in the first 10 s, a minimum of 2.1 mm near 15 s, then 2.4 mm at 45 s, 4.7 mm at 105 s, 1.0 cm at 165 s, 2.2 cm at 225 s, 5.0 cm at 285 s, and a plateau of about 6.8 cm from 345 s to the end; the kinetic maximum goes 0.3 J, 1.9 J (105 s), 41 J (225 s) to 308 J on the plateau. `σ` is +0.0058 per second over the windows from 60 s and the kinetic slope +0.0109 is twice that, so the two agree and no re-run at 2 and 0.5 times damping was needed. The top drifts 1.5 cm over the run. In the 80 s quick run it is already classed growth (`σ` +0.012).
- **[observation]** B reproduced: a knocked, awake, craft-built tower gains energy by itself from about 15 s and ends in a large sustained wobble, while the terrain page tower in the same conditions decays to rest. The owner's scene is therefore closer to the awake craft stack; sleeping hides it. Scenes tried: the terrain page tower, the craft stack with sleeping on (default) and off, the three free wings. Not tried: a rocket, air on, water. Recorded, not diagnosed; no fix proposed here.
- **[observation]** The 13.2 target scene is the awake craft stack (`stackScene(core, { sleeping: false })`), which grows from a 1 kN knock within the first minutes.
