---
type: Plan
title: Flowing lava
description: Compare water, runny lava and thick lava on one solver in the valley lab. Test permanent rivers, long eruptions, shutoff and sleep across a large world. Add water contact, rock and craft damage with Plan 035.
timestamp: 2026-12-17T00:00:00.000Z
status: active
record: /docs/engineering-records/036_flowing_lava.md
tags: [lava, volcano, fluid, rivers, heat, open-world, performance]
---

# Plan 036: Flowing lava

**18% complete · 2026-12-18 · Three pours verified. Next is the scheduled vent.** [Evidence and decisions](/docs/engineering-records/036_flowing_lava.md). No roadmap weight assigned.

**TL;DR.** Pour water and lava down the same valley. Water races ahead. Lava spreads slowly, piles up behind a ridge and can stop on a slope. A volcano can feed a permanent river, erupt for half an hour and shut off while the player is elsewhere. A steady current should carry a raft even when the river is asleep.

**Try it** — open `web/valley.html?liquids`, breach the dam and switch with 1–3. Compare the pours, then prove a long eruption can settle, stop and restart. Both experiments can run before [Heat and fire](/docs/plans/035_heat_and_fire.md). Agree the reaction when water meets lava in the temperature session.

## Starting point

The [water lab](/docs/engineering-records/033_flowing_water.md) uses virtual pipes between one-metre cells. It runs outside the engine's World. The separate connected-river prototype links 128 m sections in one direction. It keeps all the grids in memory.

On a 2,048 m water river, sleep cut mean simulation time from 3.119 to 1.458 ms per 30 Hz update over one flood. The steady river took under 0.002 ms asleep. One active section cost 7% extra with sleep checks. These are water measurements without drawing. Lava, long eruptions and unloading still need measuring.

## Build order and checks

- [x] **36.1 Three pours in the valley** (weight 2, **Opus**). Keep the water path and its hashes. Give lava its own density, viscosity and yield strength. Offer runny and thick presets of the same liquid. Use the same terrain, source volume and clock. Show depth, speed, distance travelled, remaining volume and update cost side by side.
  - Apply drag in the pipe update. Use local depth, surface slope and gravity to decide when the push overcomes yield strength. A thin leading edge can stop while liquid behind it builds up and pushes it onward. Stopped lava is still liquid.
  - With yield turned off, check steady speed on an even slope against the estimate in ER 036 within 5%. Test just above and below the predicted stopping depth, including restart. Keep volume error below 0.1 m³ over 30 seconds. Verify dry fronts, a deep surge and a still pool.
  - Start at 30 Hz. Compare 15 and 30 Hz for lava against 60 Hz, halving the reference step again if results move. Only use a slower rate if front arrival and runout stay within 5% of the converged run, with no negative depths, oscillating banks or lost volume. Substep fast flows if needed. Keep the rate deterministic. Between sections on different rates, accumulate the actual volume exchanged over a common interval and debit each transfer only once.

- [ ] **36.2 A volcano that can turn off** (weight 2, **Sonnet**, **Opus** for sleep). In the lab, add a vent, a channel, a lake with an outlet and a lower bank the player can cut. Give the vent a background rate in m³/s and scheduled changes on simulation ticks. An eruption adds to the background. Ending the eruption restores that rate. Closing the vent stops both. An optional finite reservoir caps the total poured.
  - Try a permanent source and a normally dry vent. Run an eruption for 30 simulated minutes, close it, let the tail pass and restart. For example, a 2 m³/s addition for 1,800 seconds delivers exactly 3,600 m³ above background, with a mid-eruption save checked in 36.3a. A smaller reservoir runs out on the correct tick.
  - In a channel with enough capacity, upstream sections can sleep at the higher rate while the front still travels. The drop in supply wakes them in turn. Downstream flow continues until the change reaches it. With the outlet blocked, the lake must keep filling until it spills or supply ceases. Draw glow and a moving surface from cached flow even when asleep. Cut a second path and show the next eruption following it. Record a short narrated demo.

- [ ] **36.3a Sleeping sections and storage** (36.3a and 36.3b together weigh 4, **Opus**). Extend the connected water prototype once for both liquids. Run the scaling trials below before moving the solver into the World. Prove that a sleeping section can release its grid, then wake into the same state as a resident copy.
  - Save a changed channel and a stopped lava front. Reload during a long eruption, just before shutoff and after everything settles. Repeat with the camera far away. Check the next event, sampled depth and current, outlet history and final state against an uninterrupted run.
- [ ] **36.3b Shared flow in the World.** Connect bends, forks and joins. Give each boundary a single owner for transfers. Test a blockage pushing a rise upstream across a join. The existing one-way drain cannot pass this test. Keep one simple sea per world for broad oceans of water or lava and use local grids where flow changes.
  - Run a 2 km water river and a 2 km lava river together. Drift a raft on each. Confirm the grid and sea never apply buoyancy twice. Check unchanged water recordings when disabled, save and replay hashes across native thread counts and WebAssembly, and the combined busy scene budget when available.

- [ ] **36.4 Contact and cooling, with the temperature session** (weight 2, **Opus**). Flow owns transport and bed changes. The temperature session defines heat exchange, cooling, setting and evaporation rates. Carry heat with transferred material. A cooling section can skip flow updates only if its next material change will still wake it on time.
  - Test lava reaching a lake and water flooding a lava channel, including across a section boundary. Compare with the same contact inside one grid. Count each transfer once. Show a rock barrier diverting the next flow, a hot fed channel remaining open and a starved one setting. Save during contact and resume to the same result.
- [ ] **36.5 Craft and structures, after the hot-liquid rule in Plan 035** (weight 1, **Sonnet**). Sample the liquid at the hull or node. Use the same heat rule in a still sea and a sleeping or active river. A steel craft should outlast an aluminium one, a bridge should lose its supports and a craft that leaves early should survive.

## What sleeping means

A section can be **steady and moving**. Store its depth, current and balanced rate at each connection. The present water check assumes one inlet rate and one normal outlet depth. Replace those assumptions with the measured equilibrium for this channel and liquid, including zero. Do not force lava through a water drain.

- Require several quiet windows of stable depth, face flow and balanced volume. A creeping front, a filling basin or an accumulating deficit must eventually trigger work. Track small signed differences at each inlet and apply them exactly once. Schedule the next threshold crossing for a persistent trickle.
- At equilibrium, skip cell updates. Use stored current for drawing and forces. A passing raft can sample it cheaply. A dam, excavation, displacement or supply change wakes the affected section. Notify neighbours when their boundary changes. Falling supply matters as much as rising supply.
- Keep a list of active sections and a queue ordered by simulation tick and stable ID. Save source schedules, remaining supply, terrain edits, boundary balances and pending changes. Unchanged stretches can reference a shared preset. Changed stretches keep compact snapshots. A remote event restores the affected section even if the player never returns. The camera only controls drawing and caching.
- If many distant eruptions exceed budget, trial a coarse channel model carrying volume, travel time and outlet rates between detailed areas. Compare it with the full run before adopting it. Never silently discard a flood or choose physics quality from frame time.

## Where liquids meet

Most cells need just one liquid. Keep material properties in a shared table and allocate extra state only at a contact. Resolve competing arrivals in a fixed order, including when both enter a dry cell on the same tick. Until the heat rule exists, block incompatible transfers and leave the rejected volume with its sender. This is a temporary test boundary.

For the first reaction, try a local solid rim and a steam effect. Limit conversion by available material and the heat exchanged. Raise the bed from deposited rock, displace remaining liquid conservatively and wake both sides. Count actual evaporated water separately from visual steam. Leave sustained layers, underwater lava tubes, flying lava, ash and general fluid mixing for later.

## How to tell whether it scales

These are proposed tests and targets. Report their results separately for each liquid.

| Trial | What to measure |
| --- | --- |
| 128, 512, 1,024 and 2,048 m, matched always-on and sleeping runs | Separate idle, advance, sustained flow, shutoff and settling. Report mean and p95 ms per update, cost per simulated second, active sections, arrival, peak discharge and final runout. Use the same stop tick for each pair. |
| Ten start/stop cycles and a tiny continuous leak | Compare against always-on after each cycle. Report residual volume and cumulative drift. A slowly rising lake must still overflow. |
| 16, 256 and 4,096 mostly sleeping sections, same local disturbance | Measure bytes per dormant section, peak resident grids, wake latency and worst update. Repeat with simultaneous vents. Idle ticks should visit no sleeping cells and scan no full list of sections. |
| On-screen busy scene | Separate simulation, drawing, debris and heat. Target under 0.01 ms per steady lab update and under 0.05 ms per 30 Hz update for both sleeping 2 km rivers together. Report misses and machine load. |

Balance each material separately. Initial mass plus sources must equal stored mass, signed transfers still owed, exported mass and converted products. Count internal transfers once on each side and exclude them from external totals. Target error below 0.1% of the injected mass per cycle, check zero-input cases for spontaneous gains, and report absolute error too. For the same grid with sleep enabled, target arrival within one update and peak discharge within 1% of always-on. For a stalled front compare stopping positions within one cell instead.
