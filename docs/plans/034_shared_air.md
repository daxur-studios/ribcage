---
type: Plan
title: Shared air
description: Proposed - one wind that gliders, parachutes, sail boats, flight detection and effects all read. Height wind, gusts and rising air first, then parachutes that drift, then a sail boat, then shelter and storms. Fun before realism, and every phase stays inside a shared real-time budget.
timestamp: 2026-12-17T00:00:00.000Z
status: proposed
record: /docs/engineering-records/034_shared_air.md
tags: [air, wind, soaring, sailing, parachutes, weather, performance]
---

# Plan 034: Shared air

**Status: proposed 2026-12-17. Nothing built.** Evidence and the longer list of ideas are in [ER 034](/docs/engineering-records/034_shared_air.md). No milestone number or weight until the owner places it.

**TL;DR.**
- Today a world has **one wind, the same everywhere**. This plan lets the wind differ by place, height and time, through **one read** that everything shares.
- **Gliders** (sailplanes) come first: they need rising air and nothing else new.
- **Parachutes** are already built and already feel the wind. They should pick up local wind with no new parachute physics. This plan tests that.
- **Sail boats** were in no plan until now. Hulls, waves, wing forces in air and in water, and hinges exist. A sail, a keel and a rudder as parts do not.
- Fun first: simple shapes of wind, not a fluid simulation. Simulating air in 3D is last, and may never be needed.
- A world that does not use local wind keeps today's path and its hash.

## How it fits what exists

| Existing part | Today | With this plan |
| --- | --- | --- |
| Wings, bodies, plates (`aero.rs`) | Force from `wind − own velocity`, one wind per world | Same forces, wind read at each element's place |
| Flight detection (`aero.rs`, `sleep.rs`) | Reads the world's wind separately | Must use the same read, or a craft flies in one wind and sleeps in another |
| Parachutes (`chute.rs`, [Plan 023](/docs/plans/023_control_parts.md)) | The canopy is an ordinary plate, so uniform wind already pushes it. An impulse cap keeps it stable while the lines are slack | Inherits local wind. The cap uses the same relative flow, so it stays. Tests are missing: none drops a parachute in wind |
| Water (`water.rs`, `hull.rs`) | Buoyancy, waves on flat worlds, a round sea without waves. Submerged wing strips already get lift and drag from water, scaled by how much is wet | Keel and rudder are strips under water, the sail is strips above it |
| Waves | Set by the host | Stay set by the host. A preset may match waves to wind. Wind does not make waves in this plan |
| Parked and sleeping craft (`park.rs`, `sleep.rs`) | Sending new air settings wakes every parked craft | Wind that changes by formula must not resend settings, and wakes only what it could move |
| Spawning a craft (`compileAero` in `src/parts/aero.ts`) | Writes still air, which can wipe weather already set | Weather is set by the world, never by a craft |
| Heat and fire ([Plan 035](/docs/plans/035_heat_and_fire.md)) | Uses today's air | Uses this read once it lands. Neither plan waits for the other |
| Flowing water ([ER 033](/docs/engineering-records/033_flowing_water.md)) | Experiment only | Separate. River currents would push a boat through the same "water velocity" that waves use |
| Explosions ([Plan 022](/docs/plans/022_explosions.md)) | Own blast front | Unchanged. A blast is not wind |

## Design

- **One read:** place and step in, air velocity, density and sound speed out. Core forces, flight detection, instruments and effects all call it.
- **Made of simple shapes, added up:** a base wind that grows with height, a drifting gust pattern, columns of rising air with sinking air round them, and air pushed up by a slope. Each is a short formula with a seed, so nothing is stored or stepped.
- **Capped.** Each shape has a size, a maximum speed and a reach. Shapes out of reach are skipped. The number of shapes near any craft has a cap.
- **Far away is free.** Wind is worked out only where something asks. Empty sky costs nothing, whatever the size of the world.
- **Sleepers stay asleep.** For each weather shape the core can give the strongest wind it may bring to an area before a given time. Parked groups are checked against that, not one by one.
- **Planets:** up, height and compass directions follow the local ground, so the same wind works on a round world.

### Gliders

A glider gains height where air rises faster than it sinks. It needs rising air, low-drag wings, and an instrument that shows climb. Rising columns should be visible (dust, birds, clouds), as hunting for invisible lift is not fun.

### Parachutes

- Expected with no new code in the canopy: it drifts with the wind, sways in gusts, and comes down slower or climbs in strong rising air.
- A canopy is one plate, so it reads wind at one place. That is enough. Lines and the pod read their own.
- Landed in wind, a canopy may drag the craft along. That is right and fun, but needs a **cut lines** action if it never stops.
- Steerable canopies (paragliders) are a later wing shape, not part of this plan.

### Sail boats

- **Sail:** wing strips on a boom that swings on the existing hinge. The strips are symmetric, so the sail works on either side.
- **Trim:** the boom's motor holds an angle. Auto-trim is the default and the player only steers; manual trim is an option. A real rope control can come later.
- **Keel and rudder:** wing strips under the hull. The keel stops sideways drift, which is what lets a boat sail across and partly into the wind. A heavy keel brings it upright.
- **Fun settings:** a help setting limits heel, and a small push stops the boat getting stuck facing the wind. Both can be turned off.
- **Breaking:** masts, booms and sails are ordinary beams, so too much sail in a storm snaps the mast through the existing failure path.
- **Sleeping:** a boat at anchor in calm air may sleep, and must wake when the wind rises.
- Left out: cloth sails, and one sail blocking another's wind.

## Speed comes first

The aim is something fun to play in real time, in large open worlds. Where realism and speed disagree, speed wins.

- **What is known:** the first plane's whole air pass was 0.0044 ms of a 0.958 ms step (ER 034, native). Reading wind should be cheap. What costs is what wind **sets off**: craft waking, pieces breaking, pieces colliding. In the flooded town, loose objects took about 16 ms and the water 0.4 ms.
- **Not known:** everything below is a target. Nothing in this plan has been timed.

| Target | Limit |
| --- | --- |
| Added cost for one flying craft | under 0.1 ms a step, 95th percentile |
| Added cost with local wind off | not measurable |
| Air in a 1,000-piece town | about 1 ms a step, 95th percentile |
| The whole physics step in that town | under 8 ms, 95th percentile |
| Calm weather over 1,000 sleeping craft | no wakes, and no pass over all of them |

- **One shared gate.** Plan 035's phase 35.0a builds one busy scene with craft, explosions, broken pieces and water together. Whichever plan starts first builds it. No phase here lands if it takes that scene over its budget.
- **Keeping open worlds possible:** full physics near the player, parked or packed craft further out, formulas for weather everywhere. A storm wakes only what it can actually move or break.
- **When over budget,** cut in this order: effects, small gusts, how often shelter is refreshed, how many pieces may break loose. Never make results depend on frame rate or on where the camera is.

## Priority

| Group | What | Effort | Why here |
| --- | --- | --- | --- |
| **Now: easy and fun** | One shared read, height wind, gusts, rising air, a glider (34.1, 34.2) | Small | Reuses the wing code |
| | Parachutes in wind (34.3) | Small | Mostly tests and a scene |
| **Next: medium** | Sail boat (34.4) | Medium | New parts and tuning, no new solver work expected |
| **Later: hard** | Shelter behind hills and buildings (34.5) | Large | Needs to know what blocks the wind |
| | Storms that break a town (34.6) | Large | Cost is in the breaking and colliding |
| **Separate** | Pressure in cabins and tanks, floating bases on gas planets, pushing air from rotors and exhaust | Large each | Own plan when wanted. Pressure has working experiments in ER 034 |
| **Maybe never** | 3D air simulation, wind that makes waves | Very large | Only if a player would notice |

## Phases

- [ ] **34.0 Busy scene and budget.** Shared with Plan 035's 35.0a, done once. Skip if it exists.
- [ ] **34.1 One wind read** (**Opus**). The shared read, height wind, gusts and rising columns. Forces and flight detection use it. Weather no longer reset by spawning a craft.
  - *Observable:* with local wind off, every committed recording keeps its hash; with it on, one hash on 1, 2 and 8 threads and in WebAssembly, also after save and load; two wing tips in different air get different loads; 1,000 parked craft stay asleep in changing light wind; added cost measured against the table.
- [ ] **34.2 Glider valley** (**Opus** for tuning, **Sonnet** for the page). A glider, rising columns you can see, wind up a slope, a climb instrument, a narrated video.
  - *Observable:* in still air the glider only comes down; circling in a rising column it gains height over full turns with no engine; along a windward slope it stays up, and with the wind reversed it does not.
- [ ] **34.3 Parachutes in wind** (**Sonnet**). Needs 34.1. Drift, gusts, rising air, landing in wind, cut lines if needed.
  - *Observable:* the existing parachute recordings keep their hashes; in steady wind the craft settles to the wind's speed within 5% and its fall rate through the air matches the still-air one; rising air slows the fall by its own speed; no energy gain in gusts with slack lines; a landed canopy stops or can be cut.
- [ ] **34.4 Sail boat** (**Opus** for balance, **Sonnet** for parts, page and video). Needs 34.1 only for gusts and height wind: a first trial can run on today's uniform wind.
  - *Observable:* sails downwind and across the wind; cannot sail straight into it; reaches a mark upwind by zigzagging; without the keel it slides sideways and cannot; heels in a gust and comes back; too much sail in a storm breaks the mast; asleep at anchor in calm and awake when wind rises; stays upright in waves at 60 Hz; added cost in the table's limit.
- [ ] **34.5 Shelter** (**Opus**). Compare direct checks with a coarse grid, as set out in ER 034, and keep the cheaper one that changes what a player does.
  - *Observable:* a sail loses wind behind a cliff; air is calmer behind a building and returns when the building falls; cost measured for both.
- [ ] **34.6 Storms and towns** (**Opus**). One roof first, then a street, then a town. A travelling tornado, then a hurricane.
  - *Observable:* a weak wind breaks nothing; a storm lifts a roof whose fixings it overloads and leaves a stronger one; only the threatened part of the town wakes; the town limits in the table hold.

Each of 34.2, 34.4 and 34.6 is complete on its own, so work can stop after any of them.

## Not in this plan

- Cloth, steerable parachutes, one sail or wing disturbing another's air.
- Rain, clouds and forecasts beyond what shows the player where the wind is.
- The game's own choices: climate, maps, races, trade winds between ports.

## Open questions

- [ ] Can a strip sail and strip keel sail upwind with the present hull drag, or does the hull need less drag forwards than sideways? A first trial on uniform wind in 34.4 answers it.
- [ ] Do planets need waves before a sail boat on a round sea is fun?
