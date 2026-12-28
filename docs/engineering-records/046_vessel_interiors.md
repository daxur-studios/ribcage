---
type: EngineeringRecord
title: Vessel interiors
description: Choices, checks, costs and limits of the shared interior for cargo, liquids, air and people.
timestamp: 2026-12-27T00:00:00Z
plans: [/docs/plans/046_vessel_interiors.md]
tags: [cargo, air, characters, damage, performance]
---

# ER 046 — Vessel interiors

## 2026-12-27 — One interior, first used by the cargo ship

- **[finding]** Loose contents had been built several times over: crates on the spinning station, water and soil in the colony spill, a clamped box in a consumer's plane, and a cargo ship whose load only existed once it was outside. None could use another's.
- **[decision]** `src/interior.ts` holds rooms whose corners are hull joints, and things with a grip. It knows nothing of the engine: a host gives it joint positions and takes back pushes, so a megastructure and a small craft can both use it. It is not in the package yet.
- **[decision]** Things are balls in world space, not engine bodies. At the cargo ship's speed and size the engine's own contacts are not in use, and balls against flat walls cost little. Where a loose thing must hit a small craft exactly, use native bodies (46.4).
- **[decision]** Reuse the gas of [ER 034](034_shared_air.md) and [ER 043](043_pressure_hulls.md). Liquid moving inside a sealed tank stays with ER 043; here a tank is one mass until it bursts, then blobs.
- **[decision]** A room with over half its walls gone holds nothing: all of it is outside.
- **[finding]** Shaking is averaged over 0.1 s, or every rattle of the frame would free the cargo. In a dead stop that let the thing stop with the hull before its fixing broke. It now gets back the speed its fixing could not have held, and the hull the opposite push.
- **[finding]** The step that brings a hull up to speed looks like a violent shove. A host starts the interior once its hull is moving.
- **[finding]** The page draws the hull between two steps but drew loose things at the last one: 250 m ahead at 7.5 km/s. Cargo seemed to appear all round the ship. Whatever flies by itself is now drawn at the same instant.
- **[finding]** Cargo fall: the hit opens three sides of two holds. Only those two wake; the other ten stay fixed until the air shakes them at about 40 km. Over the Moon they stay aboard until the ground. Containers break open at 60 kPa of wind (assumed).
- **[performance]** Microseconds a step, warmed up, median of five, run alone (`scripts/interior-cost.mjs`). Asleep, things cost nothing and rooms a little: 12 rooms with 192 things 1.9, with 12,000 things 2.1; 200 rooms with 10,000 things 41. One room awake: 10.8 (15 loose of 192) and 174 (49 loose of 10,000). Everything awake, 190 loose: 108. The very first steps after loading cost up to ten times more.
- **[checks]** 2026-12-27: typecheck, page build, and 16 of 16 tests in `interior`, `cargo-ship` and `colony-spill`. The full suite was not run.
- **[finding]** The liner of [ER 041](041_megastructures.md) landed the same day with levels of water in its rooms, inside the engine (`core/src/pool.rs`). That is flooding from outside; this is contents. A vessel that needs both should declare its rooms once. Not joined up yet.
- **[limits]** Loose things do not hit the hull from outside, and escaping air does not push the hull. Balls are drawn as boxes, so corners can overlap. Shaking is judged at the middle of a room. A person is a mass in a belt with a record of the hardest shake and the seconds without air: no injury model and no moving body. Nothing is saved yet.
- **[limits]** Assumed: fixings hold 30 to 90 m/s², the blast, and the strength of a container.
