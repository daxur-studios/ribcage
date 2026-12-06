---
type: EngineeringRecord
title: Round planets
description: Evidence and decisions for Plan 020 - gravity toward a planet centre, round ground, sleep on a sphere, round water and air.
timestamp: 2026-12-05T21:00:00.000Z
plans: [/docs/plans/020_round_planets.md]
tags: [milestone-20, gravity, planets, sleep, ground, water, air]
---

# ER 020: Round planets

Append-only. Newest section last.

## 2026-12-05

- **[finding]** `gravity_at(_pos)` is a free function with no access to the world, so it cannot read a planet. A planet has to reach it through the island settings, and through `wire.rs`'s task bytes for pool workers.
- **[finding]** The ground is looked up by `(x, z)` in `contact.rs`, `sleep.rs` and `wheel.rs`. Rigid bodies take gravity at their centre (`body.rs`), which on a 100 m planet is off by about 3° and 10% across a 10 m craft.
- **[finding]** `CMD_SET_MOVE` plus `CMD_MOVE_VESSEL` already rotate a vessel, so the host can stand a craft on any point of a sphere with no new command.
- **[decision]** Brief written by Opus on Plan 019's default (Q2) after the owner asked to plan everything possible now: [round-planets design brief](/docs/research/round-planets-design-brief.md). The decisions are:
  - D1: local origin, with the planet centre as a world point.
  - D2: inverse-square gravity by `CMD_SET_PLANET`, flat bits unchanged.
  - D3: rigid-body gravity summed over the riders.
  - D4: no new sleep rule.
  - D5: a cube sphere of radial heights with gnomonic face coordinates, plus a fine patch.
  - D6 and D7: round still sea and altitude-based air.
  - D9: radii 100 m to 1,000 km, with a 250 m page planet.

  Plan 020 is drafted from the brief.
- **[decision]** External review taken (brief, "Review changes"): curved radial surface, parked tier with joints, no sleep ungrounded on a planet, three-axis shift, south-pole fix, seam overhang and corner ownership, buoyancy per compartment, one active site. Phases reordered: sleep proven on an exact sphere (20.3) before ground height (20.4); `wire.rs`, thread and WebAssembly checks move into 20.1. The review's cost figures are estimates, measured in 20.7.

- **[result]** Phase 20.1 done (ABI 36): `Planet` and `CMD_SET_PLANET` (refuses a radius not above zero, negative gravity or sea, a value not finite); gravity per node by `planet::gravity_at` from the island settings, packed by `wire.rs`; body gravity summed over the riders at the step's start (D3); energy `−μ m / r`; estimator gravity per node; `CMD_SHIFT_GROUND` moves the centre on three axes in 1,024 m steps; `set_move` takes exactly π. Measured (`core/tests/planet.rs`), at 100 m, 10 km and 1,000 km: the fall from 10 m matches a replica of the scheme bit for bit and crosses the surface 0.505 substeps (2.1 ms) before the analytic time; the orbit radius stays within 5.7e-4, 6.5e-5 and 6.5e-6 over 10 orbits; over 10 minutes the energy stays in a band of 1.3e-6, 1.7e-8 and 2.8e-9 relative with no drift. R3 (the milestone 5 sleep scene on a 100 m planet) passes every switch check. A mast moved to the south pole by a rotation of π stands with up·out = 1 − 1e-15. The falling-planet scene gives `0xd4e7_7340_3c89_bf40` on 1, 2 and 8 threads, from packed copies and in WebAssembly. Every recorded hash unchanged.
- **[decision]** "Fall time within 1e-6 of analytic" replaced by: the path matches an independent replica of the engine's scheme to 1e-9, and the crossing is within one substep of the analytic time. Semi-implicit Euler at a fixed step is about half a substep off the continuous fall by construction, 1.4e-3 relative for a 10 m drop, so 1e-6 is not reachable by any fixed-step scheme.
- **[decision]** Composed rotations are normalised only with a planet set, so every flat teleport hash stays as recorded. Water (`water.rs`) and hulls (`hull.rs`) still read flat gravity; phase 20.2 changes them.
- **[finding]** The node speed clamp (`DEFAULT_MAX_SPEED`, 1,000 m/s) is below orbital speed on the 1,000 km planet (3,132 m/s); the orbit tests raise `max_speed`. A planet's clamp should follow its orbital speed (milestone 19 or 20.7).
- **[finding]** The three orbit runs take about 25 s of the debug `cargo test` (1.2 million steps at 1,000 km); kept, since 10 orbits are the check.
- **[result]** ABI 36 changed only the version field of the 39 committed `.rcrd` fixtures. They were patched in place (header word 35 to 36, nothing else). Every fixture test then re-records the committed bytes and replays to its hash, which proves R1. The 15.7 refusal test now refuses 1.001 π, because exactly π is accepted. Full run: `cargo test` is green. `pnpm test` fails only on known tests: the L3 plane misses, the K7 far todo rows, and the effects timing test under load. The self-collision page test timed out under load and passes alone.
