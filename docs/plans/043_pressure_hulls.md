---
type: Plan
title: Pressure in deformable hulls
description: Couple gas in dry compartments to deformable walls, damage and decompression.
timestamp: 2026-12-24T00:00:00Z
status: active
record: /docs/engineering-records/043_pressure_hulls.md
tags: [air, structures, damage]
---

# Plan 043 — Pressure in deformable hulls

**TL;DR.** Supply ambient pressure once per occupied compartment. Let trapped gas push back on its moving walls and let the structure open the leak. Keep the same model for cabins and tanks. [ER 043](../engineering-records/043_pressure_hulls.md) records the experiments.

- [x] **43.0 Inventory.** Reuse the [fixed cabin and two-room tests](../engineering-records/034_shared_air.md), the native hull and the [pressure proposal](022_explosions.md). Identify the difference between pressure-driven collapse, loss of axial support and blast rupture.
- [x] **43.1 Dry gas and deformable walls.** Supply static pressure from a planetary column. Check both signs, vented and sealed tanks, genuine beam failure, common breach area, gas exchange and a saved gas mass resumed with the world. Preserve rest and real spin. Compare native threads and copied tasks. [Consumer notes](../research/consumer-api.md#pressure-in-a-deformable-hull).
- [x] **43.2 Visible material trial.** Show the same stock tank sealed, vented and weakened under a pressure ramp. Plot pressure, volume, beam yield and breakage, then unload. Compare resolution, rate, elastic recovery and permanent creases. Measure cost and extreme-load stability. Show a narrated comparison before accepting the appearance of implosion. [Trial results](../engineering-records/043_pressure_hulls.md#2026-12-24--three-dry-aluminium-tanks).
- [x] **43.2a Metal response.** Compare a pressure-loaded panel and a free tank. Distinguish permanent folding from a loose corner. Check the open area and volume estimate as a crack grows, then repeat the same three runs. [Results and limits](../engineering-records/043_pressure_hulls.md#2026-12-24--ribbed-panel-and-a-tearable-seam). Tears propagate along a constructed seam.
- [x] **43.2b Cylindrical sidewalls.** Compare cross-braced, perimeter-framed and bare shells. Check a clear passage at rest, sealed sidewall collapse, recovery, loading rate and ring resolution. [Results](../engineering-records/043_pressure_hulls.md#2026-12-24--hollow-cylinders).
- [x] **43.2c Launch through Max Q.** Compare a regulated dry shell, an open valve and shear under thrust. Repeat the fault with less thrust. Measure air load, acceleration, pressure support and the onset of damage separately. [Results](../engineering-records/043_pressure_hulls.md#2026-12-24--launch-through-max-q).
- [x] **43.2d Pressure and roll.** Balance cylindrical wall loads at the rim, check for roll throughout powered flight and repeat the failure comparison with a fixed camera. [Results](../engineering-records/043_pressure_hulls.md#2026-12-24--pressure-and-roll).
- [x] **43.2e Fuel burn.** Displace gas with the actual remaining fuel, compare sealed and finite supplies, and check replay and structural response through ascent. [Results](../engineering-records/043_pressure_hulls.md#2026-12-25--fuel-burn-and-tank-pressure).
- [x] **43.2f Engine starvation.** Limit fuel draw and thrust from absolute inlet pressure, test shutdown and restart, and compare a regulated tank and two sealed controls. [Results](../engineering-records/043_pressure_hulls.md#2026-12-26--engine-starvation).
- [x] **43.2g Pickup investigation.** Reuse the tanker experiment to compare inlet position, baffles, shutdown, restart and paired pickups in manoeuvres. [Headless findings](../engineering-records/043_pressure_hulls.md#2026-12-26--fuel-pickup-during-manoeuvres).
- [x] **43.2h Shared pickup.** Reuse the liquid tanker surface. Compare a single pickup, a pair and a finite collector. Check supply limits and replay through shutdown. [Visible trial](../engineering-records/043_pressure_hulls.md#2026-12-26--visible-fuel-pickup-comparison).
- [x] **43.2i Rocket settling.** Test a cylindrical tank under thrust, coast, reversal and a settling pulse. Check restart and fuel location through low apparent gravity. [Axial trial and limits](../engineering-records/043_pressure_hulls.md#2026-12-27--rocket-settling-and-restart).
- [x] **43.2j Fuel motion and handling.** Compare fixed and mobile fuel mass in a braking and steering rocket. Check 3D containment, momentum, attitude and replay. [Steering trial and limits](../engineering-records/043_pressure_hulls.md#2026-12-27--fuel-motion-and-steering-in-zero-gravity).
- [x] **43.2k Fuel motion accuracy and cost.** Vary parcel count, packing and wall resolution. Check free flight, impulse, steering and cost per step. [Comparison and rejected layouts](../engineering-records/043_pressure_hulls.md#2026-12-27--fuel-motion-accuracy-and-cost).
- [x] **43.2l Continuous fuel volume.** Compare a smooth cylinder and one moving centre with the parcel trials. Verify reconstructed fill, momentum, resolution sensitivity and step cost. [Results and steering discrepancy](../engineering-records/043_pressure_hulls.md#2026-12-27--continuous-fuel-volume-and-steering).
- [x] **43.2m Liquid oscillations.** Check the continuous model against a small tilt release at different fills and accelerations. [Measured periods and rejection](../engineering-records/043_pressure_hulls.md#2026-12-27--cylindrical-fuel-oscillations).
- [ ] **43.3 Moving cabin.** Let a broken pane or hatch drive a bounded stream at the real opening. Compare occupant, restraint, blockage, two rooms, retained mass and vessel recoil. Account for momentum once. Check a saved mid-breach run.
- [ ] **43.4 Production integration.** Resolve gas inertia and temperature, liquid motion and spills, wet compartments, mixed rigid and flexible walls, sleep, warp, replay and host save ownership. Decide whether to move the gas inventory into native saves before changing their format.

The first phase is opt-in for a dry, connected, deformable hull. No change to the scored roadmap. A successful pressure ramp alone does not establish realistic metal buckling.
