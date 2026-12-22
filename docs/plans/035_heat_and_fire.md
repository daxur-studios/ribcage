---
type: Plan
title: Heat and fire
description: Every node can carry a temperature. Re-entry, hot worlds, lava, sunlight, lasers, exhaust, explosions and fire put heat in, conduction, radiation, air and water take it out, and a hot beam is a weaker beam, so things sag, melt and break through the failure path that already exists. Heat shields burn away, tanks cook off, parachutes burn, fire spreads by touch and wind.
timestamp: 2026-12-16T00:00:00.000Z
status: active
record: /docs/engineering-records/035_heat_and_fire.md
tags: [heat, re-entry, fire, melting, materials, aerodynamics]
---

# Plan 035: Heat and fire

**Status: 35.1 and 35.2 built 2026-12-19: parts heat up, spread heat, cool, weaken, sag and melt. Hot metal then crumples before it parts and keeps that shape when it cools. The material tables are still drafts (35.0). A tank on any craft can leak, burn, go out and cook off (35.2b).** Evidence and decisions in [ER 035](/docs/engineering-records/035_heat_and_fire.md). The roadmap lists heat as after version 1; this plan has no milestone number or weight until the owner places it.

**TL;DR.**
- Add one new thing to the core: **a temperature on each node**. Everything else is a source of heat, a way to lose it, or a result of being hot.
- A hot beam gets a **lower yield**. The solver already lets an overloaded beam flow and then break, so sagging, melting and collapse need no second damage system.
- **Re-entry** reads the air the craft already flies through: speed, density and which faces meet the flow. A pod flying shield first should survive. The same pod sideways, or without its shield, should not.
- **Fire** is fuel burning on a node that heats its neighbours. Steel near it weakens, wood burns through, a fuel tank can go off.
- Off until used: a world that never turns heat on skips the heat pass and keeps its hash.
- A busy scene and its time budget come first (35.0a), then temperature and weakness, hot worlds, one small burning tank, re-entry, sunlight and lasers, and spreading fire last.

## How it fits what exists

| Existing part | What heat does with it |
| --- | --- |
| Yield and break (`failure.rs`, `solver.rs`) | Reads a hot strength instead of the cold one. The cold values are never overwritten |
| Aerodynamics (`aero.rs`) | Gives air speed and density. Drag and lift do not change |
| Hull triangles (`hull.rs`) | Give outward faces and areas, so heat lands on the side that meets the flow |
| Rigid and sleeping segments (`estimate.rs`, `sleep.rs`) | Compare load with hot strength, so a rigid craft wakes when it weakens |
| Parked islands (`park.rs`) | Keep heating and cooling while parked, and wake when their load nears hot strength |
| Fuel (`fuel.rs`) | Fuel soaks up heat, so a full tank heats slowly and an empty one quickly |
| Explosions (`explode.rs`, blast) | A wall that gets too hot is a new way for a tagged tank to rupture. An explosion flashes heat onto what faces it |
| Parachutes (`chute.rs`) | Canopy and lines have a low limit, so opening too early burns them |
| Water | Wet nodes cool fast and go out |
| Thrusters and exhaust | A plume heats what stands in it. Plan 030's ground push is unchanged |
| Shared air ([ER 034](/docs/engineering-records/034_shared_air.md)) | Wind fans and tilts fire. If one shared air read lands first, heat uses it. If not, heat uses today's `Air` |
| Town fire (`src/fracture.ts`) | Keeps its own rule for now. 35.7 lets the two light each other |
| Part materials (`src/parts/material.ts`) | Gain heat columns. Wood and heat shield are added as materials |
| Effects and stress colours | Glow, plasma, smoke and flames are drawn from temperature, and change nothing in the simulation |

## Design

### Temperature

- One temperature per node, in kelvin, and one heat capacity, in joules per kelvin, worked out from the **structural** mass the part generator gives that node. Contents are left out: cargo does not cool a wall. Fuel is the exception, below.
- One heat pass a step, at 60 Hz, outside the solver's substeps. Each step reads temperatures from one snapshot, sums heat per node in ascending order, then applies it, so the result does not depend on order or threads.
- **Heat moves** along unbroken beams by conductivity × area ÷ length, the same amount leaving one end as enters the other. Joined parts conduct through the beams that join them. A node touching hot ground conducts with it (below). Separate craft in contact do not conduct in this plan.
- **Heat leaves** by radiation (`T⁴`, by multiplication), by slow air past the face, and by water. A loss never takes a node past the temperature of what cools it.
- Nodes away from the surrounding temperature are on a **hot list**. A cold craft has an empty list. A node leaves the list when it is within 1 K of its surroundings.
- In vacuum a node stops cooling at an idle temperature, 288 K by default, and leaves the list there. Letting it drift towards 3 K would keep every craft in orbit on the list and change no strength.
- The surroundings are an **air temperature** per world (288 K by default), which does not vary with height in this plan, and a **sky temperature** for radiation. The sky fades from the air's temperature to deep space (3 K) as the air thins, so a craft in orbit does not sit in a 288 K room.

### Hot means weak

- Each material has a short strength table: a few temperatures and the share of cold strength left, joined by straight lines. First shape, to be sourced in 35.0:

| Material | Full strength up to | About half at | Gone at |
| --- | ---: | ---: | ---: |
| Steel | 670 K | 870 K | 1,470 K |
| Aluminium | 370 K | 520 K | 870 K |
| Carbon fibre | 400 K | 500 K | 700 K, resin chars |
| Wood | burns from about 570 K | by the section burnt away | when burnt through |

- A beam uses its **hotter end**. The share multiplies `yield_strain` when the beam is copied into the island's working buffer. For a material that never yields (carbon, wood) it multiplies `break_strain`.
- Stiffness stays cold. Softening it as well would change solver behaviour for an effect that flowing already shows.
- **Melting** is strength reaching zero. A yield of zero means "never yields" to the solver, so it is never written. At that point the beam breaks by the ordinary break event, with a cause of heat, even inside a rigid segment. Molten drops are an effect, not bodies.
- Strength comes back on cooling, but stretch already taken does not: a sagged beam stays sagged. Charred wood and carbon do not recover.
- Waking compares load with hot strength, with a new wake reason. Heat alone does not wake a craft that carries little load, until a beam melts.

### Re-entry

- Heat per square metre at the nose is the standard stagnation estimate: `k · sqrt(density ÷ nose radius) · speed³`. It needs only a square root and multiplication.
- Each outward face takes a share by how squarely it meets the flow, plus a small share on the lee side. Its three nodes split it.
- The nose radius is a number the part declares. **Blunt shapes heat less**, so a pod shape is a real choice and a thin fin or an antenna burns first.
- **Shadow.** A face behind another takes only the lee share. One coarse depth grid per craft, looking along the flow, refreshed every few steps, decides it. Lose the shield in flight and what was behind it is exposed.
- Faces come from hull triangles. Parts without any get heat-only faces from their generator. These give no buoyancy.
- A world has a **heating gain**, 1 by default. Entry on a 600 km world is about 2.3 km/s, and peak heat there is about 4% of an Earth entry. That can still bring bare aluminium to its melting range, but a game may want more.

### Heat shield

- A shield node carries ablator: a mass, a temperature where it starts to go, and the joules each kilogram takes with it. Above that temperature the extra heat removes mass instead of warming the node. When the mass is gone the node heats like any other.
- The node gets lighter by the route fuel already uses, so the craft's mass and balance stay right.
- Shield material conducts poorly, so the structure behind it stays cool while it lasts.

### Hot worlds and lava

- **Hot air.** The air temperature may be set anywhere, such as 737 K for a Venus-like world. Air then warms a colder craft by the same rule that cools a hot one, faster where the air is denser.
- **Hot ground.** The ground has a temperature. A node in contact takes heat from it by a contact rate × area, so feet heat first and legs fail before the body.
- **Lava that flows** is [Plan 036](/docs/plans/036_flowing_lava.md), on the flowing water solver. This plan gives the heat rule for anything standing in it.
- **A still lava sea** is the world's one liquid made hot, dense and thick: a liquid temperature, a heat rate and a thickness (drag) beside today's density. It reuses buoyancy and waves. The still sea is water or lava, not both; Plan 036 lifts that for flowing liquids. Lava does not put a fire out.
- A material therefore sets how long a craft lasts after a perfect landing. Fictional worlds are only other numbers.

### Sunlight and lasers

- **Sunlight** is a direction and a strength in W/m², set by the host, which owns the orbit and works out strength from distance. It lands on faces turned towards it, behind the same shadow grid, looked at along the light.
- Each material has a share of light it **absorbs**, so shiny skins stay cooler.
- In vacuum only radiation sheds heat. A face held to the sun gets hot and the far side cold, and a slow roll evens them out. Nothing is scripted for this.
- **A laser** is the same light in a narrow beam: origin, direction, spot radius and power, switched on and off by command. It heats the first faces it meets, in the craft or another, and what is behind them once they break.
- **Push.** Light also pushes what it hits: power ÷ speed of light, doubled for light that is reflected. Sunlight and lasers share the rule, so one beam is a weapon on a dark hull and a tool on a mirror sail, and solar sails come with it.
- Real push is tiny: 1 GW on a perfect mirror gives 6.7 N. So a light has two separate settings, **heat gain** and **push gain**, both 1 for real. Push 0 is a pure weapon. A large push with little heat is a tow beam. A push gain of 0 skips the work.
- **Sails** start as a stiff frame with panels and a high reflected share. A damaged or dark panel absorbs more and burns. Thin film weighing grams is a North Star item: very light nodes are hard for the solver.
- Ablator resists a laser as it resists entry. Aiming, power supply, charging, targeting and long trips between worlds belong to the game.

### Tanks, engines and explosions

- A tank node's heat capacity includes its share of the fuel. Draining leaves the temperature alone and shrinks the capacity.
- A tagged tank ruptures when a wall node passes its cook-off temperature, through today's rupture path with today's cap per step. An untagged tank only weakens.
- A running thruster heats faces inside a cone behind it, falling with distance and stopped by the same kind of shadow check.
- An explosion adds one flash of heat to faces that see it, a set share of the yield.

### A small tank fire

Today a tagged tank either holds or bursts, and a burst breaks all its beams and spends all its fuel. This adds the result in between.

- **Leak.** A hit or tear below the burst limits, but above a leak limit, opens a leak. The tank stays whole and loses fuel at a steady rate, by the route engines already use. Untagged tanks never leak.
- **Light.** A leak burns if its fuel can and something lights it: a wall node above the fuel's ignition temperature, a running engine close by, or a hit hard enough to spark. These are limits, never chance. A tank of fuel alone needs air. One that also holds its oxidiser burns anywhere.
- **Burn.** The flame heats the nodes at the leak and those within a short reach, at the leak rate × the fuel's heat × the share that lands on the craft. Nothing else catches light; that is 35.6.
- **End.** It goes out when the tank is empty, the leak is under water, or the air is too thin for fuel alone. The weakened structure may then sag or break in two under its own load.
- **Cook-off.** A wall node past the cook-off temperature bursts the tank by today's path. A leaking tank is therefore a race between running dry and going off, and a full tank heats slower.

### Fire

- A node may carry **burnable mass** with an ignition temperature, a burn rate and the heat each kilogram gives. It lights when hot enough and goes out when the mass is spent, it is wet, or the air is too thin.
- A burning node heats itself, its beams by conduction, and nodes within a short reach. The reach leans **up and downwind**. Neighbours come from a fixed grid visited in index order, never by chance.
- Burning removes mass and, for wood, section: a timber beam loses strength as it burns through. Steel beside it only gets hot.
- A per-world cap limits burning nodes. At the cap, new nodes wait to light, lowest index first, and an event says so.

### Rules it must keep

- Own maths only: `+ − × ÷` and `sqrt` for heat itself; air density keeps the core's own `exp`. One hash on 1, 2 and 8 threads and in WebAssembly.
- Nothing hashed until heat is first turned on, so every committed recording keeps its hash.
- New commands, events and save fields take the next free numbers when each phase lands, with the usual ABI and package bump.
- Time warp runs real steps, so heat needs nothing special there.

## Speed comes first

The aim is something fun to play in real time. Where realism and speed disagree, speed wins.

- **What is known** (ER 029, WebAssembly in a browser): one rocket in air costs 2.9 ms of a 16.7 ms frame, a large craft 4.3 ms, a giant one 12.6 ms. The flooded town costs about 22 ms an update at its largest flood, over a 60 Hz frame (ER 033). Features have been measured one at a time, never together.
- **The gate.** 35.0a builds one busy scene and sets its budget. No phase here lands if it takes that scene over budget. A feature that is off costs nothing measurable.
- **Cheap by design.** Heat changes slowly, so 35.0 tries a heat pass at 10 Hz against 60 Hz and keeps the cheaper one if the scenarios still pass. Faces and shadows refresh rarely. Cold craft are skipped. Every list has a cap.
- **When over budget,** cut in this order: effects, refresh rate, reach of fire, number of burning nodes. Never the structure.
- **Determinism** is kept because tests and replays lean on it, but no phase adds work only to make it stricter. Effects never need it.

## Priority

| Group | What | Why |
| --- | --- | --- |
| **Easy, most fun for the work** | Temperature and weakening (35.1, 35.2), hot air and hot ground (first half of 35.4b) | Small sums per node, reuse the failure path, no shadows needed |
| **Then** | One small tank fire (35.2b) | A leak, a fixed flame and cook-off. No spreading, so its cost is bounded |
| **Next** | Re-entry and shields (35.3, 35.4), sunlight, lasers and push (35.4c) | All share one face and shadow pass, which is the main cost |
| **In parallel** | Flowing lava and volcanoes ([Plan 036](/docs/plans/036_flowing_lava.md)) | Shares the river solver and starts without heat |
| **Later** | Plumes, spreading fire, town fire | Fire spreads, so its cost grows with the scene |
| **North Star** | Thin-film sails, smoke and hot air filling rooms, melting terrain, light bouncing off mirrors to hit others | Each needs a new system or a solver change |

Order: 35.0a, 35.0, 35.1, 35.2, hot air and ground, 35.2b, 35.3, 35.4, 35.4c, then the rest.

## Phases

- [x] **35.0a Busy scene and budget** (weight 1, **Sonnet**). Built as [Plan 038](/docs/plans/038_busy_world_and_wreckage.md)'s 38.1: at most 10 ms a step on average and 16.7 at worst, in a worker with 3 pool workers. The blast and the crash's first contact miss it today; no phase here may take a window over its budget or make those two slower.
  - *Observable:* a table of cost per feature and the largest three named; a stated budget for a 60 Hz game, leaving room for drawing and game code; one command to rerun it.
- [ ] **35.0 Laws and numbers** (weight 1, **Opus**). Source the strength tables, the entry heating constant, ablator and burn numbers. A small native trial heats one tube and one plate and times the face and shadow pass.
  - *Observable:* a table in the ER with a source per number; the plate reaches the balance temperature worked out by hand within 1%; cost per 1,000 faces stated.
- [x] **35.1 Temperature in the core** (weight 2, **Opus**). Node temperature and capacity, conduction, radiation, air and water cooling, the hot list, commands, save, hash.
  - *Observable:* an insulated bar keeps its total heat to 1e-9; a bar heated at one end matches the textbook curve within 2%; a hot bar dropped in water cools faster than in air; a world without heat keeps every hash.
- [x] **35.2 Hot means weak** (weight 2, **Opus**). Strength tables, the hot yield, melting as a break, waking from rigid, sleep and park.
  - *Observable:* a loaded steel beam heated slowly sags, then parts, within 5% of the temperature its table predicts; live, rigid and parked copies fail within a stated number of steps of each other; unloaded hot craft stay asleep; no energy is added.
- [x] **35.2b A small tank fire** (weight 2, **Opus** for the core, **Sonnet** for the page). Leak, light, burn, go out, cook-off, fuel as a heat sink, a Burning tank scene, a narrated video. Moved ahead of re-entry at the owner's request. Built 2026-12-19 in package 0.28.0 (ER 035).
  - *Observable:* the same craft hit at rising speeds holds, then leaks, then leaks and burns, then bursts; one burning craft runs dry and stands; one weakens and breaks in two under its own load, its tank never bursting; one cooks off, and a fuller tank takes longer to; a fuel-only leak does not burn in vacuum; craft without a leak keep every hash.
- [ ] **35.3 Re-entry heating** (weight 3, **Opus**). Faces, flow share, nose radius, shadow, heating gain.
  - *Observable:* a sphere's peak heat on three planet sizes agrees with the worked entry in the ER within 5%; a part behind a shield stays cool and heats once the shield is cut away; a craft flies a full entry from orbital speed with heat off and stays whole, which also tests the raised speed limit.
- [ ] **35.4 Heat shield, parachutes and the pod** (weight 2, **Opus** for ablation, **Sonnet** for parts and page). Ablator, canopy limits, a re-entry pod, the Re-entry scene with glow and plasma, a narrated video.
  - *Observable:* the same pod on the same path, four ways: shield first lands under its parachute; no shield burns through; sideways fails on its hot side; parachute opened too early burns. All live beams.
- [ ] **35.4b Hot worlds and lava** (weight 3, **Opus** for the core, **Sonnet** for the page). Air, sky and ground temperature, ground contact heat, the hot liquid, a Hot planet scene, a narrated video.
  - *Observable:* on a 737 K world the same lander in aluminium and in steel lands whole, then aluminium sags and fails while steel stands; on hot ground under cool air the feet fail first; a light craft floats on lava and melts from the bottom up while a dense one sinks; a craft that leaves early enough survives; the same landing on a 288 K world stands throughout.
- [ ] **35.4c Sunlight and lasers** (weight 2, **Opus** for the core, **Sonnet** for the page). Light on faces, absorbed share, light shadow, the laser command, a Too close to the sun scene, a narrated video.
  - *Observable:* a black plate in vacuum settles within 1% of the worked balance temperature in the ER at three distances; a craft brought closer loses its aluminium parts before its steel ones; a sunshade saves what is behind it until it is removed; a rolling craft has a cooler hottest node than a still one; a laser cuts a strut and then heats what is behind it; a shiny or ablative target lasts longer than a bare dark one; a framed sail gains speed under a beam as the sum says, an off-centre beam turns it, and a dark patch on it burns through.
- [ ] **35.5 Exhaust, tanks and flashes** (weight 2, **Opus**). Plume heat, explosion flash, and cook-off from heat outside the tank.
  - *Observable:* a leg left in a plume softens and folds; an empty tank ruptures before a full one under the same heat; a tank dented in a crash that would hold when cool bursts when heated, before an undented one; one explosion can set off a second tank by heat with the blast turned off.
- [ ] **35.6 Fire** (weight 3, **Opus**). Burnable mass, spread, wind, air and water, wood as a material, the cap.
  - *Observable:* a timber frame burns through and falls; a loaded steel tower over a fire buckles while an unloaded one stands; fire runs faster downwind and upward; water puts it out; it will not burn in vacuum.
  - *Parked 2026-12-20, larger than first planned.* Before it starts:
    - **Ground that burns.** The ground material table (Plan 007: per-cell ids, today rock, sand, mud and snow) needs burn columns, and new grounds such as dry grass, brush and concrete. Ground fire should spread cell by cell on a grid like the flowing water lab, sleeping where nothing burns. Plan this as its own piece.
    - **Buildings of mixed materials,** where timber parts burn and break while concrete and steel only heat. The town fire experiment is the place to try it.
    - **Speed.** Each tank flame now looks at every node in the world, ten times a second. Spreading fire needs a lookup of nearby nodes and a cap first.
    - **Links to finish here:** wind fanning flames, explosions lighting what is near, fuel from a burst tank burning where it lands, and flowing water (outside the World today) putting fire out. Steam, cracking on sudden cooling and blasts under water are later.
- [ ] **35.7 Join the town, finish** (weight 2, **Sonnet**, **Opus** for the bridge). Craft fire lights town timber and the reverse, through events passed by the host. The Fire scene, a save taken mid-fire, the consumer guide, cost sweep, a narrated video.
  - *Observable:* a crashed burning craft lights a wooden house; a burning house heats a parked craft; a save taken mid-fire continues to the same hash; heat costs under 10% of the step for one craft in entry.

Stopping after 35.4 still gives a complete re-entry feature. 35.4b and 35.2b need only 35.0 to 35.2. 35.4c needs 35.3.

## Scenarios: the engine or the game

| Tested in ribcage | Phase |
| --- | --- |
| Dented tank that leaks, burns, then runs dry, breaks the craft or bursts | 35.2b |
| Entry shield first, without a shield, sideways, parachute too early | 35.4 |
| Venus-like landing, hot ground, lava, leaving in time | 35.4b |
| Orbit too close to the sun, sunshade, slow roll, laser cut | 35.4c |
| Leg in a plume, dented tank bursting when heated | 35.5 |
| Tower over a fire, timber frame, fire in wind and water | 35.6 |
| Burning wreck and a house | 35.7 |

A consuming game decides which worlds and stars exist and their numbers, who may fire a laser and how it aims, crew injury, cooling gear and radiators as parts, repairs, warnings and scoring.

## Risks

- **Face and shadow cost** on big craft. Measured in 35.0 before any interface is fixed. Fallback: refresh faces less often.
- **Simple air.** Density falls by one exponential at every height and the drag's Mach correction stops at 0.7. Good enough for feel, not a flight-dynamics claim.
- **Coarse nodes.** A node stands for a patch of wall, so holes burn through a panel at a time. Finer meshes sharpen it.
- **Rigid craft and slow weakening.** If waking chatters as strength drifts, 35.2 changes how far strength must move before a check. It does not change the sleep levels.

## Out of scope

- North Star items in the table above.
- Hot air as a fluid, smoke that fills rooms, oxygen use and gas heating in cabins. ER 034's compartments are the place for these later.
- Heat expansion, welding and molten metal that flows and sets.
- Real hypersonic flow, shock shapes and radio blackout.
- Burning ground, forests and melting ice or rock. Lava that flows, cools or sets is Plan 036.
- Crushing air pressure and corrosive air, which a real Venus also has.
- Heat injury to characters. A consuming game can read the temperature and decide what it does.
- Nuclear heat and radiation.

## Open question for the owner

- **Where does it go in the queue?** Default: after explosions (milestone 16), because cook-off and flashes reuse tank rupture and the blast. The trial started early at the owner's go-ahead. Wiring into the engine waits for the wind branch, which changes the same shared files.
