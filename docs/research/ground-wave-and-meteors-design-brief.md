# Ground Wave and Tiered Meteors — Design Brief

**Status:** Draft design brief (2026-12-26), incorporating an independent architecture review from GPT-6.3-Astra (`ae ask --models astra`, provider-default effort). Shared entry point for both **tiered meteors** and **earthquakes**.

**TL;DR.**
- **One shared Ground Wave contract** (parallel to [Shared Air](../plans/034_shared_air.md)) serves both **earthquakes** and **meteor ground shocks**: one analytic wave description and arrival scheduler, while each receiving system (node-beam contacts, parked craft, `FractureCity` buildings, and the water grid) decides how to react.
- **Move the contact boundary, not the nodes:** ground waves feed displacement and surface velocity into ground contacts (and sample multiple foundation points so buildings shear instead of bouncing intact). Never apply both contact motion and extra body acceleration, or you inject energy twice.
- **Ocean quakes and ocean meteors use different water inputs:** an undersea earthquake shifts the **seabed** (low-frequency permanent uplift, keeping water depth fixed so volume is conserved); an ocean meteor punches a **water cavity + displaced ring + outward flow** directly in the water grid.
- **Meteors are driven by independent parameters** (size, entry angle, burst altitude, target material) with **Small / Medium / Large** as presets—so airbursts, ground strikes, molten craters, and meteor showers all share one bounded-cost pipeline.
- **Build in four stages** so meteors and earthquakes ship fast without waiting on unfinished lava, spreading fire, or brittle-rim systems.

---

## 1. Shared Ground Wave contract (Earthquakes + Meteors)

Like [Shared Air](../plans/034_shared_air.md), a Ground Wave is a **bounded-reach formula**, never a 3D elastic soil grid. Empty ground costs nothing, and every calculation uses the core's deterministic maths (`+ − × ÷` and `sqrt`).

### Source description
Each active ground wave carries:
- **Geometry:** point epicentre (meteor / point quake) or finite fault segment (crustal earthquake), plus depth.
- **Wave profile:** start tick, energy/magnitude, cut-off radius, and waveform kind:
  - *Impact pulse:* sharp, fast radial jolt with short decay.
  - *Earthquake:* fast directional P-wave jolt, delayed stronger horizontal S/surface shaking, decaying coda, and optional scheduled aftershocks.
- **Permanent surface change (separate from shaking):**
  - *Quake:* spatially smoothed, finite-duration seabed/ground uplift or fault step (drives tsunamis; high-frequency shaking does not).
  - *Meteor:* crater excavation (`removed`), rim (`deposited`), and rock cracking (`damage`) in the ground patch ([Plan 030](../plans/030_surface_loads_and_erosion.md), [Plan 032](../plans/032_brittle_ground_and_fracture.md)).

### Rules the solver must keep
1. **Move the contact boundary only.** Pass ground displacement and relative surface velocity into the ground contact solve. Do not also inject an acceleration force on nodes, or energy is counted twice.
2. **Sample multiple foundation points.** Uniformly translating a whole building makes it hop intact. Sampling each support/foot independently creates horizontal shear and differential movement, breaking buildings from the base up.
3. **Integrate narrow pulses over the 1/60 s tick.** A sharp meteor ground shock can pass between 60 Hz ticks if point-sampled; integrate its impulse across the tick (or enforce a deterministic minimum pulse duration).
4. **Allocate impact energy once.** Split a meteor's total energy cleanly across ground shock, airblast, excavation, heat, and ejecta; retire overlapping legacy ground impulses so structures are not hit twice.
5. **Prevent wake storms.** Forecast wave arrival per sleeping island or building (as Shared Air does for storms), gate wake-up on a peak-excitation threshold, and add sleep hysteresis so distant tremors never wake a whole city.
6. **Let arrival order emerge from wave speeds.** Ground shock usually arrives before airblast, but near-field blast fronts can outrun ground waves—let each propagation model set its own arrival tick rather than hard-coding the order.

---

## 2. Water and tsunami coupling

Both disasters can feed the 2D flowing-water grid ([ER 033](../engineering-records/033_flowing_water.md)), using two distinct physical inputs:

- **Undersea earthquake -> seabed uplift:** Apply the smoothed, finite-duration vertical displacement to the **bed elevation while holding water depth constant** during the step, then let the pipe solver redistribute the water. (Adding displacement to both bed and depth creates water.)
- **Ocean meteor -> water cavity:** Deep-water impacts barely move the seabed. Instead, carve a transient cavity with a raised rim annulus and outward velocity directly in the water grid (conservatively redistributing water volume).
- **Known limits:** The shallow-water grid handles wave travel, shoaling, and coastal run-up well, but cannot resolve near-impact spray or cavity-collapse plumes—keep those as one-way visual effects.

---

## 3. Tiered Meteors

Treat **size, entry angle, burst altitude, and target material** as independent parameters, with **Small, Medium, and Large** as tuned presets:

| Preset | Typical dynamics | Fire & lava | Air & shock | Ejecta & crater |
| --- | --- | --- | --- | --- |
| **Small** (local impactor) | Steep/fast strike, sharp local punch | Sparks / ignites nearby fuel tanks or dry spots; no lava | Tight ground shock ring + small local blast | Small crater, fast analytic/instanced ejecta cone + a few real colliding boulders |
| **Medium** (airburst or fire strike) | High-altitude **airburst** (wide structural knock-down, no crater) OR ground strike | Thermal flash ([Plan 035](../plans/035_heat_and_fire.md) 35.5) singes/ignites structures & tanks; glowing ejecta | Strong blast front ([blast.rs](../../core/src/blast.rs)) + radial Shared Air gust shoving craft/parachutes | Minimal crater on airburst; deep bowl + glowing ejecta curtain on ground hit |
| **Large** (molten crater + weather) | Deep crust-breaking strike | **Molten crater floor** (visual first, then [Plan 036](../plans/036_flowing_lava.md) thick lava in a small local sleeping patch); hot ejecta starts distant fires | Two-part Shared Air event: outward radial gust -> inward rush + rising thermal column under the mushroom cloud | Deep crater + raised rim + wide downrange ejecta fan |

### Cheap, high-value details
- **Separate cue timing:** Visual flash -> ground tremor -> airblast/condensation ring -> delayed falling debris. Separating arrival times sells scale at almost zero cost.
- **Entry angle & Mach cone:** Approximate the sonic boom with a finite swept trajectory and arrival-time law (never spawn overlapping explosions along the path). Shallow angles bias the ejecta cone downrange and leave a persistent luminous entry trail.
- **Global physical debris budget:** Cap real colliding ejecta boulders **globally** across the world (not per meteor) so a meteor shower stays inside the 60 Hz budget, while the dense ejecta curtain and dust stay analytic/instanced (like [explosion.ts](../../src/effects/explosion.ts)).

---

## 4. Phased build order (no waiting on unfinished systems)

| Stage | What ships | Dependencies |
| --- | --- | --- |
| **1. Shared Ground Wave + Small impact** | Wave contract, arrival scheduling, moving-ground contact boundary (multi-point foundation shear), wake forecasting, Small meteor + globally capped ejecta. Also unblocks the first **Earthquake** prototype on the exact same parked craft and masonry building. | Existing `World` + `FractureCity` |
| **2. Medium airburst & ground strike** | Independent parameters (size, angle, burst altitude), real core blast integration, Shared Air radial gust, swept Mach cone, downrange ejecta bias. | [Plan 022](../plans/022_explosions.md), [Plan 034](../plans/034_shared_air.md) |
| **3. Large crater & weather** | Large crater bowl, visual molten floor, inward rush + rising thermal column, mushroom cloud + delayed debris fall. | Stage 2 + [crater.rs](../../core/src/crater.rs) |
| **4. Deep coupling** | Physical flowing lava pool in Large craters, thermal flash & spreading fire, brittle crater rims/chunks, and water-grid tsunami coupling (seabed uplift for quakes, water cavity for ocean meteors). | [Plan 036](../plans/036_flowing_lava.md), [Plan 035](../plans/035_heat_and_fire.md) (35.5–35.6), [Plan 032](../plans/032_brittle_ground_and_fracture.md), [ER 033](../engineering-records/033_flowing_water.md) |

---

## 5. First proof to run

Prototype **one earthquake** and **one meteor** against the **same parked craft and masonry building** on the shared Ground Wave contract, and verify:
- Energy conservation (no double-injection between contact motion and body forces).
- Wake counts (distant parked craft stay asleep).
- Deterministic hashes across native thread counts and WebAssembly.
