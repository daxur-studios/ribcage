---
type: Research
title: Example inventory
description: Every page and scene in the old web demos, and where each one goes in the new example app.
timestamp: 2026-12-27T00:00:00Z
tags: [ui, demos]
---

# Example inventory

**TL;DR.** The old demos are 57 pages, and one of them, the Craft lab, holds 62 more scenes. Many show the same thing with a different object. They fit in 10 groups and 28 examples, plus a Lab for developer tools. Five of the 28 exist in the new app. Phases are in [Plan 045](../plans/045_angular_ui.md).

## What makes an example

- It answers one question a person would ask, such as "how hard can it land?".
- Variants are choices on the page, never new pages. A new object, load or material is a preset.
- It runs live, breakable beams. Where part of a scene is rigid, recorded or a stand-in, the page says so.
- It uses the shared stage, controls and panels, and has a scene test that checks what the page claims.

## Groups

Status: **done** is in the new app, **move** has an old scene to rebuild, **new** has no old scene that runs live. An old page can feed several examples.

| Group | Example | Built from these old pages and craft lab scenes | Status |
| --- | --- | --- | --- |
| Basics | Drop test | Drop at 3, 5 and 7 m/s, one part on the pad | done |
| Basics | Bridge load | the strain part of Bridge editor | done |
| Basics | Build a bridge | Bridge editor | move |
| Aircraft | Take off and land | Plane, runway flight, circuit, gear, gear up, hard landing, airbrake | done, airbrake to move |
| Aircraft | Break-up | Hard pull, wing fold, control surface tears off, plane crash from Explosions, Solids | done, solid parts to move |
| Aircraft | Gliding | Thermal soaring, Parafoil | move |
| Aircraft | Rotors | Rotors | move |
| Aircraft | Airships | Harbour airship, Floating base, Balloon base crash | move |
| Rockets | Launch and staging | Tall rocket, burn, two stage, stage flight, gimbal, Max Q | move |
| Rockets | To orbit | Coast and warp on rails is the only old scene | new |
| Rockets | Landing | Scripted hop, grid fins, parachutes, legs, launch tower catch. A full powered descent has no old scene | move |
| Rockets | Fuel in flight | Fuel pickup, Rocket settling, Rocket slosh, RCS turn | move |
| Rockets | Engine exhaust | Engine wash, Landing wash, Exhaust deflector, Turning exhaust, Rover crossing, surface loads | move |
| Vehicles | Rover | Rover, mud, wheel units, head-on, hopper on rover, Two levels of ground | move |
| Vehicles | Moving parts | Arm, legs, gear, docking, Sky crane walker | move |
| Structures | Collapse | Terrain tower, Tower fall, City fall | move |
| Structures | Megastructures | Mega bridge, Mega dome, Arcology, Mass driver, Spin launcher | move |
| Structures | Walls and roofs | Fracture town, Masonry joints | move |
| Impacts | Blast | Explosions | done, more targets to move |
| Impacts | Meteors and quakes | Impact bay, crater from Explosions | move |
| Impacts | Rubble field | Rubble field | move |
| Water and lava | Flood | Flood valley | move |
| Water and lava | Lava | The lava pours in Flood valley. The volcano is still open in [Plan 036](../plans/036_flowing_lava.md) | move |
| Water and lava | Afloat | Raft, Harbour sailboat | move |
| Weather and heat | Storms | Harbour tornado, storm and hurricane, One storm on three surfaces, Below the bands, Wind lab | move |
| Weather and heat | Heat and fire | Heat | move |
| Space | Worlds and stations | Tiny planet, Spin station, Colony crash, Colony spill, Cargo fall, Decompression, Pressure test | move, may split |
| Characters | Walk, push and fall | Characters | move |

## Lab

Developer tools stay out of the gallery, under one Lab entry: Debug view, Events, Parts, Threads, Effects, Mesh separation, Scaling, Self-collision, Air budget, Agent benchmark, far-from-origin and damping scenes.

A tool belongs in the Lab when it checks or measures the engine. A physics demo never goes there.

## Where code lives

- A scene builder only demos use lives in the app, with its test. One used by several examples lives in a shared folder there, never copied.
- A feature a consuming game would need stays in `src/` and gets a public export. The scenes are not exported today, although the old pages import them straight from `src/`.

## What gets in the way

- **19 test files import from `web/`.** Each old page goes only after its tests point at the new scene.
- **At least eight unlanded branches change `web/`.** A page already under way may land there and joins this list. A demo started from now on goes into the app.
- **Two demos use their own WebAssembly modules**, the wind lab and the flood valley. Decide whether the engine now covers each one before its example starts.
- **The recordings and short videos open old addresses.** They keep working from the old build until their page is replaced.
