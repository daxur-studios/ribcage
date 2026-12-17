---
type: Plan
title: Heat and fire
description: Proposed - every node can carry a temperature. Re-entry, exhaust, explosions and fire put heat in, conduction, radiation, air and water take it out, and a hot beam is a weaker beam, so things sag, melt and break through the failure path that already exists. Heat shields burn away, tanks cook off, parachutes burn, fire spreads by touch and wind.
timestamp: 2026-12-16T00:00:00.000Z
status: proposed
record: /docs/engineering-records/035_heat_and_fire.md
tags: [heat, re-entry, fire, melting, materials, aerodynamics]
---

# Plan 035: Heat and fire

**Status: proposed 2026-12-16. Nothing built.** Evidence and decisions in [ER 035](/docs/engineering-records/035_heat_and_fire.md). The roadmap lists heat as after version 1; this plan has no milestone number or weight until the owner places it.

**TL;DR.**
- Add one new thing to the core: **a temperature on each node**. Everything else is a source of heat, a way to lose it, or a result of being hot.
- A hot beam gets a **lower yield**. The solver already lets an overloaded beam flow and then break, so sagging, melting and collapse need no second damage system.
- **Re-entry** reads the air the craft already flies through: speed, density and which faces meet the flow. A pod flying shield first should survive. The same pod sideways, or without its shield, should not.
- **Fire** is fuel burning on a node that heats its neighbours. Steel near it weakens, wood burns through, a fuel tank can go off.
- Off until used: a world that never turns heat on skips the heat pass and keeps its hash.
- Re-entry comes first (35.0 to 35.4), because it reuses the most. Fire follows (35.5 to 35.7).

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
- **Heat moves** along unbroken beams by conductivity × area ÷ length, the same amount leaving one end as enters the other. Joined parts conduct through the beams that join them. Separate craft in contact do not conduct in this plan.
- **Heat leaves** by radiation (`T⁴`, by multiplication), by slow air past the face, and by water. A loss never takes a node past the temperature of what cools it.
- Nodes away from the surrounding temperature are on a **hot list**. A cold craft has an empty list. A node leaves the list when it is within 1 K of its surroundings.
- The surroundings are one temperature per world (288 K by default). It does not vary with height in this plan.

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
- **Melting** is strength reaching zero. At that point the beam breaks by the ordinary break event, with a cause of heat, even inside a rigid segment. Molten drops are an effect, not bodies.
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

### Tanks, engines and explosions

- A tank node's heat capacity includes its share of the fuel. Draining leaves the temperature alone and shrinks the capacity.
- A tagged tank ruptures when a wall node passes its cook-off temperature, through today's rupture path with today's cap per step. An untagged tank only weakens.
- A running thruster heats faces inside a cone behind it, falling with distance and stopped by the same kind of shadow check.
- An explosion adds one flash of heat to faces that see it, a set share of the yield.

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

## Phases

- [ ] **35.0 Laws and numbers** (weight 1, **Opus**). Source the strength tables, the entry heating constant, ablator and burn numbers. A small native trial heats one tube and one plate and times the face and shadow pass.
  - *Observable:* a table in the ER with a source per number; the plate reaches the balance temperature worked out by hand within 1%; cost per 1,000 faces stated.
- [ ] **35.1 Temperature in the core** (weight 2, **Opus**). Node temperature and capacity, conduction, radiation, air and water cooling, the hot list, commands, save, hash.
  - *Observable:* an insulated bar keeps its total heat to 1e-9; a bar heated at one end matches the textbook curve within 2%; a hot bar dropped in water cools faster than in air; a world without heat keeps every hash.
- [ ] **35.2 Hot means weak** (weight 2, **Opus**). Strength tables, the hot yield, melting as a break, waking from rigid, sleep and park.
  - *Observable:* a loaded steel beam heated slowly sags, then parts, within 5% of the temperature its table predicts; live, rigid and parked copies fail within a stated number of steps of each other; unloaded hot craft stay asleep; no energy is added.
- [ ] **35.3 Re-entry heating** (weight 3, **Opus**). Faces, flow share, nose radius, shadow, heating gain.
  - *Observable:* a sphere's peak heat on three planet sizes agrees with the worked entry in the ER within 5%; a part behind a shield stays cool and heats once the shield is cut away; a craft flies a full entry from orbital speed with heat off and stays whole, which also tests the raised speed limit.
- [ ] **35.4 Heat shield, parachutes and the pod** (weight 2, **Opus** for ablation, **Sonnet** for parts and page). Ablator, canopy limits, a re-entry pod, the Re-entry scene with glow and plasma, a narrated video.
  - *Observable:* the same pod on the same path, four ways: shield first lands under its parachute; no shield burns through; sideways fails on its hot side; parachute opened too early burns. All live beams.
- [ ] **35.5 Exhaust, tanks and flashes** (weight 2, **Opus**). Plume heat, fuel as a heat sink, cook-off, explosion flash.
  - *Observable:* a leg left in a plume softens and folds; an empty tank ruptures before a full one under the same heat; one explosion can set off a second tank by heat with the blast turned off.
- [ ] **35.6 Fire** (weight 3, **Opus**). Burnable mass, spread, wind, air and water, wood as a material, the cap.
  - *Observable:* a timber frame burns through and falls; a loaded steel tower over a fire buckles while an unloaded one stands; fire runs faster downwind and upward; water puts it out; it will not burn in vacuum.
- [ ] **35.7 Join the town, finish** (weight 2, **Sonnet**, **Opus** for the bridge). Craft fire lights town timber and the reverse, through events passed by the host. The Fire scene, a save taken mid-fire, the consumer guide, cost sweep, a narrated video.
  - *Observable:* a crashed burning craft lights a wooden house; a burning house heats a parked craft; a save taken mid-fire continues to the same hash; heat costs under 10% of the step for one craft in entry.

Stopping after 35.4 still gives a complete re-entry feature.

## Risks

- **Face and shadow cost** on big craft. Measured in 35.0 before any interface is fixed. Fallback: refresh faces less often.
- **Simple air.** Density falls by one exponential at every height and the drag's Mach correction stops at 0.7. Good enough for feel, not a flight-dynamics claim.
- **Coarse nodes.** A node stands for a patch of wall, so holes burn through a panel at a time. Finer meshes sharpen it.
- **Rigid craft and slow weakening.** If waking chatters as strength drifts, 35.2 changes how far strength must move before a check. It does not change the sleep levels.

## Out of scope

- Hot air as a fluid, smoke that fills rooms, oxygen use and gas heating in cabins. ER 034's compartments are the place for these later.
- Heat expansion, welding and molten metal that flows and sets.
- Real hypersonic flow, shock shapes and radio blackout.
- Burning ground, forests and melting ice or rock.
- Heat injury to characters. A consuming game can read the temperature and decide what it does.
- Nuclear heat and radiation.

## Open question for the owner

- **Where does it go in the queue?** Default: after explosions (milestone 16), because cook-off and flashes reuse tank rupture and the blast. 35.0 to 35.4 do not need explosions and could start sooner.
