---
type: Plan
title: Shared air
description: Optional wind, gusts, thermals and a moving vortex drive wings, parachutes and sails. Harbour winds tests damage to a street, drifting vehicles and a floating airship.
timestamp: 2026-12-17T00:00:00.000Z
status: active
record: /docs/engineering-records/034_shared_air.md
tags: [air, wind, soaring, sailing, parachutes, weather, performance]
---

# Plan 034: Shared air

**Checkpoint 2026-12-19.** [Wind lab](../../web/wind.html) and [Thermal soaring](../../web/soar.html) share a field. An unpowered glider can cross the column or circle in it on autopilot. Select Ridge to fly along a slope and reverse the wind. The [parafoil](../../web/parafoil.html) supports steering, braking and a landing flare. Parachute work is paused at foot height. See [ER 034](/docs/engineering-records/034_shared_air.md). No milestone number or weight yet.

**TL;DR.**
- The local package build supports **optional spatial wind**. [Set weather, a thermal or a moving vortex](../research/consumer-api.md#spatial-wind) once. Craft can share the same atmosphere and read different wind at each wing.
- [Curved air](../../web/curved-air.html) follows one storm around a planet, the inside of a habitat and an outer wall. Watch the force at the top sensor reverse.
- **See the wind first.** Inspect 3D arrows over the water and through the valley. Then fly an unpowered sailplane in the same rising air.
- **Parachutes** drift, swing and climb in the [drop tests](../../test/chute-weather.test.ts). The stock hopper lost one line during opening in a steady 6 m/s breeze and settled without the later runaway. The elastic test variant keeps the same nominal breaking load.
- Fly the [open parafoil](../../web/parafoil.html) with arrows or A/D. Switch off Assist to steer its four sections manually. The deployable chute part still has one drag plate.
- **[Harbour winds](../../web/harbour.html)** compares a moving tornado, coastal gusts, a hurricane, an unpowered sailboat and a drifting airship. Try the street at 20% and 100% wind. Turn off Breakable walls for the earlier beam roofs and cars. The boat has a fixed sail and keel. Neither craft has pilot controls yet.
- **Hurricane** compresses a crossing into 12 seconds. Turn on Wind arrows and watch them reverse after the eye at 6 seconds. Waves keep moving through the lull. Storm uses preset waves for comparison.
- Fun first: simple shapes of wind, not a fluid simulation. Simulating air in 3D is last, and may never be needed.
- A world that does not use local wind keeps today's path and its hash.

### What a game can leave out

Choose local weather independently of aerodynamics. A game can use still air for flight, set a uniform wind, or opt into spatial weather. Only the last option needs a field. With no field, keep the existing air pass and skip source storage, sampling and weather wake checks. With no debug view, allocate no arrow buffers. Verify the disabled path against the same replay and browser workload before shipping.

Building fracture and ordinary beam failure have different costs. Games can omit the building model today. Making beams stronger still runs their failure checks. A future switch for automatic beam damage must preserve deliberate separation such as staging. Temperature is a separate opt-in feature in Plan 035.

## How it fits what exists

| Existing part | Today | With this plan |
| --- | --- | --- |
| Wings, bodies, plates (`aero.rs`) | Force from `wind − own velocity` at each element | Add more bounded sources |
| Flight detection (`aero.rs`, `sleep.rs`) | Samples the same field as the forces | Keep this true when adding sources |
| Parachutes (`chute.rs`, [Plan 023](/docs/plans/023_control_parts.md)) | One plate samples local air. The impulse cap applies while every line is slack or broken | Check drag work through a reversal with some lines taut. Keep genuine overload failure |
| Water (`water.rs`, `hull.rs`) | Buoyancy, waves on flat worlds, a round sea without waves. Submerged wing strips already get lift and drag from water, scaled by how much is wet | Keel and rudder are strips under water, the sail is strips above it |
| Waves | Set by the host | Stay set by the host. A preset may match waves to wind. Wind does not make waves in this plan |
| Parked and sleeping craft (`park.rs`, `park_air.rs`, `sleep.rs`) | Local edits and streams query parked loads by position. A moving vortex schedules crossings. Changing the entire atmosphere still wakes every group | Check moving sources over a warp interval and measure frequent changes of rest |
| Spawning a craft (`compileAero` in `src/parts/aero.ts`) | `aero: 'world'` keeps the atmosphere. Legacy `true` resets it to still Earth air | Use world air for all weather scenes |
| Heat and fire ([Plan 035](/docs/plans/035_heat_and_fire.md)) | Uses today's air | Uses this read once it lands. Neither plan waits for the other |
| Flowing water ([ER 033](/docs/engineering-records/033_flowing_water.md)) | Experiment only | Separate. River currents would push a boat through the same "water velocity" that waves use |
| Explosions ([Plan 022](/docs/plans/022_explosions.md)) | Own blast front | Keep its arrival time and impulse. Share locations and wake checks with weather. Wind carries the smoke afterwards |

## Design

- **One read:** place and step in, air velocity, density and sound speed out. Core forces, flight detection, instruments and effects all call it.
- **Made of simple shapes, added up:** a base wind that grows with height, a drifting gust pattern, columns of rising air with sinking air round them, and air pushed up by a slope. Each is a short formula with a seed, so nothing is stored or stepped.
- **Capped.** Each shape has a size, a maximum speed and a reach. Shapes out of reach are skipped. The number of shapes near any craft has a cap.
- **Far away is free.** Wind is worked out only where something asks. Empty sky costs nothing, whatever the size of the world.
- **Sleepers stay asleep.** For each weather shape the core can give the strongest wind it may bring to an area before a given time. Parked groups are checked against that, not one by one.
- **Planets.** Store sources in planet-fixed coordinates. Use radial up and tangent directions, altitude for density and terrain clearance for ridge lift. Index only occupied areas and nearby sources. During time warp check the whole path of a gust through those areas. A drifting craft still needs its position advanced while its structure sleeps. ER 034 covers this separately.
- **Climate and flight.** The game owns the date, gas inventory, regional temperatures and long-lived weather. [Sample a column](../../src/planet-air.ts) at that date. Use the same background for clouds and aerodynamic loads. Add local gusts, lift and wash once. The single-host experiment covers up to 32 occupied areas. See [ER 034](../engineering-records/034_shared_air.md#2026-12-21--regional-air-and-a-giant-planet).
- **Local streams.** An engine blows wind into the same read (phase 34.8). The stream is tied to a thruster, so it follows the delivered thrust. Rocket exhaust still pushes from the host. Move it over without counting direct plume hits twice.

### Wind debug view

Open Wind lab on the home page after a web build. The experiment compares a reference wing in 405 places, or slices of 81 or 45 points. Switch to Calm and increase only Thermal core to isolate the effect of rising air. Open Thermal soaring and select Cross for that field. Circle uses a wider column. In Valley view, watch the spiral and then set the thermal to zero.

- Put direction, strength in m/s and vertical speed beside the view. The bearing points **towards** the destination. Pause the tick, change height and inspect a single arrow for its exact vector. Use a horizontal slice at the mast, a vertical slice through the ridge or a sparse 3D volume. Cull samples inside terrain and below water.
- Point arrows along the flow and scale length with speed using a labelled scale. Use warm colours for rising air and cool colours for sinking air. Preserve the tilt and signed vertical readout for colour-independent use. A calm point gets a dot.
- Keep **ambient wind** over the scene separate from **apparent wind** at a moving sail or wing. Draw measured forces in newtons as a third toggle. Label water flow separately at keel and rudder. A boat drifting with the wind reads zero apparent wind at the mast even while the ambient arrows remain visible.
- Start with a local 9 × 9 × 5 volume (405 points) sampled in one batch every six physics ticks. Reuse one instanced mesh. The selected point and craft readings use the exact selected tick. Stop sampling when hidden. Measure sampling, host transfer and drawing separately. This grid only displays the air. Each wing and sail still samples its own position every physics step.

### Gliders

A glider gains height where air rises faster than it sinks. It needs rising air, low-drag wings, and an instrument that shows climb. Rising columns should be visible (dust, birds, clouds), as hunting for invisible lift is not fun.

### Parachutes

- Expected with no new code in the canopy: it drifts with the wind, sways in gusts, and comes down slower or climbs in strong rising air.
- A canopy is one plate, so it reads wind at one place. The pod has its own aerodynamic elements. The lines transmit tension and have no separate drag.
- Landed in wind, a canopy may drag the craft along. That is right and fun, but needs a **cut lines** action if it never stops.
- Keep the round chute for drag. For a steerable parafoil, use multiple lifting sections with their own local air samples, trim and left/right deflections. Start with the [open wing trial](../../test/parafoil.test.ts). A deployable version would need to ramp effective wing area as it opens, separately from control deflection. Avoid counting the same area again on a drag plate.

**Deferred after 34.3**

- [ ] Replace the single suspended mass with the real character. Carry the measured speed into ground contact and test recovery, sliding and canopy drag.
- [ ] Attach parachutes to vessels and vehicles. Start from the existing pod chute, then check off-centre loads, deployment and release under wind.

### Sail boats

- **Sail:** wing strips on a boom that swings on the existing hinge. The strips are symmetric, so the sail works on either side.
- **Trim:** the boom's motor holds an angle. Auto-trim is the default and the player only steers; manual trim is an option. A real rope control can come later.
- **Keel and rudder:** wing strips under the hull. The keel stops sideways drift, which is what lets a boat sail across and partly into the wind. A heavy keel brings it upright.
- **Assists.** Default to automatic sail trim. Offer a steering cue when stuck head to wind. Test manual trim and unaided steering with no extra propulsion or heel correction.
- **Breaking:** masts, booms and sails are ordinary beams, so too much sail in a storm snaps the mast through the existing failure path.
- **Sleeping:** a boat at anchor in calm air may sleep, and must wake when the wind rises.
- Left out: cloth sails, and one sail blocking another's wind.

## Speed comes first

The aim is something fun to play in real time, in large open worlds. Where realism and speed disagree, speed wins.

- **What is known:** the first plane's whole air pass was 0.0044 ms of a 0.958 ms step (ER 034, native). Reading wind should be cheap. What costs is what wind **sets off**: craft waking, pieces breaking, pieces colliding. In the flooded town, loose objects took about 16 ms and the water 0.4 ms.
- **Browser baseline:** one plane took 2.4 ms per step at the 95th percentile with weather off, zero strength and active. The crash, blast, crater and water variant took 3.1 ms. Sampling 405 wind points separately took 0.037 ms per call at the 95th percentile of batch averages. See ER 034 for scope. The clock spacing was 0.1 ms, so finer overhead and full town costs remain open.

| Target | Limit |
| --- | --- |
| Added cost for one flying craft | under 0.1 ms a step, 95th percentile |
| Added cost with local wind off | not measurable |
| Air in a 1,000-piece town | about 1 ms a step, 95th percentile |
| The whole physics step in that town | under 8 ms, 95th percentile |
| Calm weather over 1,000 sleeping craft | no wakes, and no pass over all of them |

- **One shared gate.** Build one repeatable browser scene with flying craft, a crash, an explosion, a crater, broken pieces and water. Measure feature costs and reserve room for drawing and game code at 60 Hz. Share the result with Plan 035 when its proposed 35.0a is present. Whichever plan starts first builds it. No phase here lands if it takes that scene over its budget.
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
| **Separate** | Pressure in cabins and tanks, floating bases on gas planets, pushing air from exhaust | Large each | [Plan 043](043_pressure_hulls.md) connects the gas experiments in ER 034 to deformable hulls. |
| **Maybe never** | 3D air simulation, wind that makes waves | Very large | Only if a player would notice |

### Three possible next demos

Suggested order by cost to a useful first result. Each can start independently. The estimates cover the first demo only.

| First demo | Already working | Work to reach the demo | Later work |
| --- | --- | --- | --- |
| 1. Tower blast in a crosswind · small | [Timed shock](../../core/src/blast.rs), tower damage and [smoke](../../src/effects/explosion.ts) | Replay the same blast in calm and reversed winds. Drift small groups of smoke puffs on fixed ticks from birth. Keep the shock centred on the blast. Verify identical damage with effects off. | Give each target one owner when bridging the [city wave](../../src/city-waves.ts) and core. Test shielding and a window broken by the front. |
| 2. Hover over loose panels · medium | [Delivered thrust](../../core/src/thrust.rs), [scripted ground erosion](../../src/surface-scene.ts), dust and sleeping bodies | Use a bounded stream behind a propeller or rotor. Show arrows, a light panel, a shielded twin and an off-axis sleeper. Turn the source and cut power. Check that intercepted momentum stays within the source budget. | Feed actual fuel-limited thrust and gimbal direction into a rocket plume. Divide direct hits between craft, terrain and escaping exhaust. In vacuum direct exhaust still hits a plate while ambient wash disappears. Share the footprint with [heat](035_heat_and_fire.md), with separate thermal accounting. |
| 3. Breach a moving cabin · large | [Fixed cabin with a character](../../web/decompression.html), gas transfer, blocked openings and a simplified tank test | Track a real hull opening, gas mass, occupant movement and vessel recoil. Compare an open hatch, a broken window and equal pressure. Check total momentum and save/load during venting. | Load a deformable shell from the pressure difference. Compare sealed and vented tanks on return to dense air. Demonstrate actual buckling before claiming implosion. |

Share the source position, tick, reach and wake checks where physical loads need them. Sample air freely for instruments and effects. Apply each physical impulse once. A visual smoke trail should never wake a body.

### Demo checkpoints

- [x] [Smoke in a crosswind](../../web/explosions.html?scene=tower&wind=10&paused=1). Play, then reverse the wind while smoke is rising. The smoke slider changes the visual probe only. Compare the tower damage with effects off.
- [x] [Engine wash stand](../../web/wash.html). Adjust power and aim. Compare propeller, rotor and rocket with the shield on and off. Try vacuum and check the sleeping count. Changing the shield resets the panels.
- [x] [Landing wash](../../web/landing-wash.html). Connect the moving hopper to the stand's panel forces using delivered thrust after fuel and gimbal updates. Check partial fuel, cutoff and the same landing with wash disabled. Keep exhaust separate from ambient wind.
- [x] [Rover and shed](../../web/landing-wash.html?scene=yard). Divide redirected exhaust among the nearest exposed faces. Compare light anchors, reinforced anchors, barriers and wash off. Check wheel motion, lost supports, roof drop, rear exposure and cutoff.
- [x] [Hot exhaust](../../web/landing-wash.html?scene=site). Split the hopper's downward thrust between terrain and redirected wash. Share the pressure rays with a separate fuel-based heat budget. Compare the rover and shed over a hard pad and erodible sand, behind barriers and with coupling off.
- [x] [Direct strike](../../web/landing-wash.html?scene=strike). Take direct hits out of both ground pressure and redirected wash. Compare guard melt, ignition of a leaking tank and erosion on the same landing.
- [x] [Engine readings](../../docs/research/consumer-api.md#reading-individual-engines) after fuel and gimbal, including a shared tail and tank. Compare off-centre hits on the [moving rover](../../web/plume-crossing.html) with either engine and both. Check wheel shielding, turning moment, heat, replay and cost.
- [x] [Moving deflector](../../web/plume-deflector.html). Combine moving parts and a hard pad in one first-hit pass. Reject distant parts, turn exhaust along the plate and compare loose panels with the plate clear, sweeping and tipped either way.
- [x] [Deflector over sand](../../web/plume-deflector.html?sand). Follow a changing surface, melt the thin shield under a sustained burn and compare against a moving shield.
- [x] [U-shaped duct](../../web/plume-duct.html). Compare one turn, eight shields and a missing shield. Check upward force, support reaction, heat, reach, cutoff and step cost.
- [ ] Check long roof overhangs against thin supports separately.

## Phases

- [x] **34.0 Busy scene and budget.** Built as [Plan 038](/docs/plans/038_busy_world_and_wreckage.md)'s 38.1: at most 10 ms a step on average and 16.7 at worst, in a worker with 3 pool workers. The blast and the crash's first contact miss it today; no phase here may take a window over its budget or make those two slower.
  - [x] Measure the mixed browser scene and wind samples separately.
  - [x] Compare integrated flight with local wind enabled and disabled.
- [ ] **34.1 One wind read** (**Opus**). The shared read, height wind, gusts and rising columns. Forces and flight detection use it. Weather no longer reset by spawning a craft.
  - [x] Add a spawn option that preserves world air. Check two craft in uniform wind and in vacuum through save and load.
  - [x] Supply local wind to aerodynamic elements and flight detection during a Rust step. The caller owns the field and must replay it.
  - [x] Add world-owned weather, a probe and a thermal. Match native and split WebAssembly steps after loading a save.
  - [x] Test light gusts and a local wake on 1,000 parked single-mass stations.
  - [x] Check that a thermal wakes a complete parked vehicle without waking a second. Replay all 59 prior recordings to their hashes.
  - [x] Wrap thermals and gusts around an inner wall and sample them through the moving frame and wind probe. See [ER 034](../engineering-records/034_shared_air.md).
  - [x] [Compare 1,000 active stations](../../scripts/weather-domains.mjs) in uniform and spatial wind over flat terrain, a sphere and a rotating inner wall.
  - [x] Keep curved storm tracks, local density and wake checks in the engine. Test a full cylinder circuit and long planetary tracks. Exterior air has its own up direction. Gravity stays with the frame.
  - [x] Compare an external climate sample with local Wasm wind and drag at the same date, altitude and direction. Check pressure changes, vacuum and [local lift](../../test/planet-air.test.ts).
  - [x] Sample two distant climate columns in one world without waking unrelated parked craft. Restore both clocks from one date and check a storm crossing during warp. [Fixed sites and a storm moving along a parallel](../../test/air-regions.test.ts).
  - [x] Show a [descending probe](../../web/giant.html), clouds and wind arrows using the same [giant planet field](../../src/giant-wind.ts). Measure visual cost separately. See [ER 034](../engineering-records/034_shared_air.md#2026-12-22--below-the-bands).
  - [x] Follow a drifting opening from the storm's northern flank into the local ice clouds. Check [camera alignment](../../test/giant-descent.test.ts) through the approach. See [ER 034](../engineering-records/034_shared_air.md#2026-12-22--storm-approach).
  - [x] Hold the horizon in view while individual ice clouds gain depth at different distances. See [ER 034](../engineering-records/034_shared_air.md#2026-12-22--horizon-approach).
  - [x] Measure the cost and image change from sharing nearby cloud shadows. See [ER 034](../engineering-records/034_shared_air.md#2026-12-22--cloud-shadows).
  - [x] [Cross a regional wind boundary](../../test/air-regions.test.ts) and combine planetary wind with local weather, engine streams and parked wakes. See [ER 034](../engineering-records/034_shared_air.md#2026-12-23--regional-transitions).
  - [x] [Index parked loads](../../core/src/park_air.rs) for regional edits, thermals and vortices on planes and spheres, and for engine streams. [Compare with a full scan](../../scripts/parked-air.mjs).
  - [x] [Forecast moving storms](../../src/giant-wind.ts) across fixed sites during parked time warp. Match the first wake with normal stepping, including a between-tick passage. [Measure repeated wakes and rests](../../scripts/parked-air.mjs) with `--storms`. See [ER 034](../engineering-records/034_shared_air.md#2026-12-23--storms-during-parked-time-warp).
  - [x] [Drift sampling regions along parallels](../../src/giant-wind.ts) and revise storms, jet speed and pressure at scheduled ticks. Check normal playback and reload at the change. [Measure repeated encounters](../../scripts/parked-air.mjs) with `--sites`. See [ER 034](../engineering-records/034_shared_air.md#2026-12-23--moving-sites-and-climate-revisions).
  - [x] Bound native weather during parked time warp. [RegionalAir.warpLocal](../../src/planet-air.ts) stops at the first local or regional encounter. [Compare normal playback and restore](../../test/air-regions.test.ts) and [measure repeated crossings](../../scripts/parked-air.mjs) with `--local`. See [ER 034](../engineering-records/034_shared_air.md#2026-12-23--native-weather-during-parked-time-warp).
  - [x] Expose [storm frames and planetary air](../research/consumer-api.md#planetary-storms) from the package. Run the guide in a separate consumer and compare cloud and physics samples. See [ER 034](../engineering-records/034_shared_air.md#2026-12-23--one-storm-for-physics-and-clouds).
  - [ ] Check rotating cylinder weather during warp. Cylinder weather edits still scan.
  - *Observable:* with local wind off, every committed recording keeps its hash; with it on, one hash on 1, 2 and 8 threads and in WebAssembly, also after save and load; two wing tips in different air get different loads; 1,000 parked craft stay asleep in changing light wind; added cost measured against the table.
  - *Debug and scale checks:* show the wind view before flight tuning. Match selected probes to the physics samples across an origin shift and a longitude seam. Check local up near a pole. Vary camera, arrow density and visibility without changing hashes or waking sleepers. A gust crossing entirely within a warp interval wakes the exposed group in time.
- [ ] **34.2 Glider valley** (**Opus** for tuning, **Sonnet** for the page). A glider, rising columns you can see, wind up a slope, a climb instrument, a narrated video.
  - [x] Run an unpowered straight pass with separate wing sections and compare its altitude against a calm launch.
  - [x] Gain altitude over two full turns with comparable airspeed. Compare with the same pilot in calm air.
  - [x] Show ridge lift, reverse the wind and verify that lift swaps slopes.
  - [ ] Verify the narrated demonstration.
  - *Observable:* measure calm sink at matched speed and bank. With no engine, gain height over two complete turns in a thermal at comparable entry and exit airspeeds. Show one wing entering lift first. Reverse the wind and verify that the lifting slope swaps sides.
- [x] **34.3 Parachutes in wind** (**Sonnet**). Needs 34.1. Drift, gusts, rising air, landing in wind, cut lines if needed.
  - [x] Compare stock openings in uniform and spatial wind. Preserve the original landing and torn replays.
  - [x] Check drift, descent, climbing in strengthening lift and cutting the lines after touchdown with elastic test lines. Check slack-line drag in gusts with both materials.
  - [x] Separate the initial line overload from positive drag work during the later oscillation. See ER 034.
  - [x] Compare refreshing drag during solver substeps with today's once-per-step force. Check the original lines before tuning damping. Preserve tearing under genuine overload.
  - [x] Fly the open wing interactively in the same air as the headless trial.
  - [x] Check whether a custom arched wing on ropes can glide from rest, make headway into wind and turn both ways.
  - [x] Compare unbraked, early, timed and late flares at foot height. Show a repeatable final approach and retain steering under half brakes.
  - *Observable:* the existing parachute recordings keep their hashes; in steady wind the craft settles to the wind's speed within 5% and its fall rate through the air matches the still-air one; rising air slows the fall by its own speed; no energy gain in gusts with slack lines; a landed canopy stops or can be cut.
- [ ] **34.4 Sail boat** (**Opus** for balance, **Sonnet** for parts, page and video). Needs 34.1 only for gusts and height wind: a first trial can run on today's uniform wind.
  - [x] Release a sealed hull with fixed sail and keel. Compare crosswind with calm in the [harbour tests](../../test/harbour.test.ts).
  - *First check:* compare hull and rudder resistance at 3 m/s with the 223 N remaining from [the isolated foil trial](../../scripts/air-foil-check.mjs). Then release the whole boat. Measure sideways drift, heel, steering and distance made towards the upwind mark on both tacks. Compare a furled sail and a missing keel with the same ballast.
  - *Observable:* sails downwind and across the wind; cannot sail straight into it; reaches a mark upwind by zigzagging; without the keel it slides sideways and cannot; heels in a gust and comes back; too much sail in a storm breaks the mast; asleep at anchor in calm and awake when wind rises; stays upright in waves at 60 Hz; added cost in the table's limit.
- [ ] **34.5 Shelter** (**Opus**). Compare direct checks with a coarse grid, as set out in ER 034, and keep the cheaper one that changes what a player does.
  - *Observable:* a sail loses wind behind a cliff; air is calmer behind a building and returns when the building falls; cost measured for both.
- [ ] **34.6 Storms and towns** (**Opus**). One roof first, then a street, then a town. A travelling tornado, then a hurricane.
  - [x] Compare calm, weak and full strength on ten beam roofs and three parked cars. Show the same street in coastal gusts with prescribed waves.
  - [x] Transfer the street to fracture supports. Check both roof pull-out and loss of support. Expose sheltered objects after wall failure and compare costs with beam roofs.
  - [x] Compare 1,000 standing panels with sampling every panel. The [town trial](../../scripts/harbour-town.mjs) matches each release and physics tick. Full wind took 1.011 ms for host loads and 3.454 ms for the whole step at p95 without drawing.
  - [x] Integrate one moving vortex with core air samples and swept wake checks. Test the sail, suspended wing and a crossing between ticks among 1,000 parked stations.
  - [x] Measure the 200-house town in the [browser comparison](../../scripts/air-budget.mjs). Host loads took 0.4 ms and the whole step 1.2 ms at p95, excluding drawing.
  - [x] Compare tornado and hurricane on 10 and 200 houses. Measure contact geometry rebuilds separately. At 200 houses the hurricane released 570 panels and the whole step took 7.5 ms at p95 without drawing.
  - [x] Narrow shelter searches and reuse corner velocities. The paired hurricane comparison reached 1.5 ms p95 with all 720 hashes and 570 releases unchanged.
  - [ ] Compare batched wind probes against the same corner loads. Aim for 1 ms p95 and check the whole step stays below 8 ms across runs. The wider comparison measured 1.7 and 8.0 ms.
  - [ ] Check storm crossings during time warp.
  - *Observable:* a weak wind breaks nothing; a storm lifts a roof whose fixings it overloads and leaves a stronger one; only the threatened part of the town wakes; the town limits in the table hold.

- [ ] **34.7 Airships and floating bases**
  - [x] Compare free ascent and drift with and without wind in a local atmosphere.
  - [ ] Compare drift, zone, hold and anchor on one base in changing wind ([Floating base](../../web/sky-base.html)), with the energy each takes. Built, not yet reviewed by the owner.
  - [ ] Crash a plane into a gas cell, a mount and the deck of one base ([Balloon base crash](../../web/balloon-crash.html)). Built, not yet reviewed by the owner. On a quiet machine a crash step took 3 to 8 ms at the median and at most 13.2 ms at p95. The contact grid now fits its cells to the parts; the hashes compared before and after were equal.
  - [ ] Check neutral buoyancy, ballast, tether overload and gas loss. Compare distant drift on a round planet against continuous stepping through a gust, save and reload.

- [ ] **34.8 Engine streams.** Rotors, propellers and fans blow wind that everything in the shared air feels. Asked for by the owner on 2026-12-22, so that wash needs no code per receiver.
  - [x] Tie a stream to a thruster with one command. The core works out the wind each step from delivered thrust and adds it to uniform, spatial and regional air in one place. Forces, flight detection and the wind probe read it.
  - [x] Give people, boxes and debris a drag element with no frame, so weather and storms push them too. Remove the host's separate wash forces from the helicopters and the propeller plane.
  - [x] Wake parked craft a stream can push, and only those. Match one hash on 1, 2 and 8 threads and after a restore.
  - [x] Show a parachute caught in the wash on the Rotors page, with a narrated video for the owner.
  - [ ] Move rocket exhaust onto streams. Keep direct hits, shielding and heat, and count each push once.
  - *Observable:* a wing, a canopy and a loose object in the same column read the same wind; a craft does not feel its own; no stream in vacuum or with the engine off; recordings without one keep their hashes.

- [x] **34.9 Cables.** A cable is one piece with weight, stretch, strength and thickness, so every flow pushes it with no code per scene. Asked for by the owner on 2026-12-24.
  - [x] Build it from rope beams and the drag of a round line, with steel, nylon and HMPE. Let a bare strut take the same drag.
  - *Observable:* bow matches theory; gusts, a storm, an engine stream, water and a blast each move it; each material snaps at its own strength.

Each trial can be evaluated independently. The harbour comparison leaves 34.4, 34.6 and 34.7 open.

## Not in this plan

- Fabric inflation, a deployable parafoil part, one sail or wing disturbing another's air.
- Rain, clouds and forecasts beyond what shows the player where the wind is.
- The game's own choices: climate, maps, races, trade winds between ports.

## Open questions

- [ ] Can a strip sail and strip keel sail upwind with the present hull drag, or does the hull need less drag forwards than sideways? A first trial on uniform wind in 34.4 answers it.
- [ ] Do planets need waves before a sail boat on a round sea is fun?
