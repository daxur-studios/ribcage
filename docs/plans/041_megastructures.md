---
type: Plan
title: Megastructures
description: Structures kilometres long that spin, bend, tear and crash in real time, built from a few hundred joints and very long beams.
timestamp: 2026-12-22T00:00:00Z
status: active
record: /docs/engineering-records/041_megastructures.md
tags: [scale, fracture, performance]
---

# Plan 041: Megastructures

**TL;DR.** One engine at several sizes. A colony, a skyscraper or a space elevator is a coarse frame of very long live beams. Near the player a section gets normal beams. Plates, dust and small debris are drawing, placed where beams really broke. Record: [ER 041](/docs/engineering-records/041_megastructures.md).

## Phases

- [x] **41.1 Crash test.** A spinning colony, 3.2 km in radius and 32 km long. Motors change its spin, too much spin tears it, and a drop breaks it on flat ground. Same result every run. Page: Colony crash. Look accepted 2026-12-22.
- [x] **41.2 Wreckage against wreckage.** Hull lands on hull while it moves. A joint at rest with nothing live hanging on it leaves the simulation, and its mass becomes rubble ground. Built and tested; look approved. Later, hand the deposit to the shared destructible ground, with its materials and overhangs, once that ground can be raised.
- [ ] **41.3 Handoff.** The section around the player gets normal-size beams, driven by the coarse structure through the moving frame, with no visible jump.
- [ ] **41.4 Effects on the world.** The impact sends a shock outwards and leaves a crater. Far city blocks take a damage level, near ones become physical. Asteroids use the same step.
- [x] **41.5 Towers.** Skyscrapers bend and collapse as coarse frames in place of stacked blocks. First tower built on the shared crash module (page: Tower fall).

- [x] **41.6 Bridge and structural strength.** A 2 km suspension bridge on the shared crash module: it stands under load, gives way under piled weight, takes a heavy landing and blasts on the deck or a tower. No scripted breaks. Page: Mega bridge. Look accepted 2026-12-23.

- [x] **41.7 Dome.** A lattice dome 1.2 km across and 400 m high over a small city, on the shared crash module: it stands, and piled ash, a falling block and charges inside or at its foot cave it in onto the buildings. Page: Mega dome. Look accepted 2026-12-23.

- [x] **41.8 Arcology.** A stepped city in one building, 960 m wide and 640 m high, on the shared crash module: it stands, and a cut storey, a falling block and charges bring storeys down onto each other. Page: Arcology. Accepted 2026-12-23.
- [x] **41.9 Sky crane walker.** A walking crane 300 m high on beam legs with powered hinges: it walks over a street of houses, and comes down from a cut leg, a charge at a knee or an overloaded hook. Page: Walker.
- [x] **41.10 Spin launcher.** A 150 m arm on a driven hinge inside a braced casing: it throws 100 t out through a gap, and wrecks itself when let go early, cut, blasted or driven too fast. Page: Spin. Built, tested and accepted.
- [x] **41.11 Mass driver.** 2 km of box-girder track on trestle pylons, curving up at the tip; magnetic coils (the one part not made of beams) hold and drive a 200 t sled. Overspeed, a span cut ahead or a charge at a pylon wreck it. Page: Driver. Built, tested and accepted.
- [x] **41.12 Wind and water.** Every megastructure but the falling colony takes a steady, gusting wind and a flood with waves, on drag surfaces added in the shared crash code. Buttons on each page: Hurricane (80 m/s), Extreme wind (220 m/s), Flood (60 m, 40 m waves). No buoyancy, shelter or single travelling surge. Built, tested and accepted.
- [x] **41.13 Cladding.** Walls and roof as panels that hold the wind out, let it in once one fails, and tear off. On the tower first. New button on every page: Violent wind (160 m/s). Glass strengthened after review so it goes in patches and the frame fails. Loose panels hit nothing. Accepted 2026-12-24.
- [x] **41.14 City.** A hundred towers, 320 m to 1.4 km tall, on one ground. A building is left out of the simulation, at no cost, until a cut, a blast or something moving reaches it, and is left out again if it came to no harm. No wind or water, and no glass strength. Page: City fall. Accepted 2026-12-24.
- [x] **41.15 Contents.** The colony carries water, soil and air. Holes let them out as lumps that keep their mass and momentum; on the ground water runs and soil raises it. Two scenes: spun apart in orbit, dropped on the Moon. Page: Colony spill. Accepted 2026-12-26.
- [x] **41.16 Liner.** A ship with the Titanic's main proportions, 269 m long, on the shared crash module. It strikes an iceberg, floods, sinks and may break its back, with no scripted breaks.
  - [x] Floats: sixteen watertight compartments hold it at its designed draught; it rolls and rides a swell in one piece, and a torn side floods.
  - [x] Water in the hull, as general engine features: it spills over a bulkhead into the next compartment, and gathers at the low end.
  - [x] Breaks its back amidships as the bow fills, with no scripted break. The weak middle is set by hand.
  - [x] Iceberg, sinking and page, with a narrated video for the owner to judge. Look accepted 2026-12-27. Water now comes in through cracks, so it takes about three minutes; the cracks are still wider than real ones.
- [x] **41.17 Cargo fall.** A cargo ship is hit high up; small fragments burn in the air, the rest lands, and water, soil and metal join the ground. Also with no air. Page: Cargo fall. Built and tested; its load now sits in real holds ([Plan 046](046_vessel_interiors.md)). Look accepted 2026-12-27.
- [x] **41.18 Cloud base.** A base 600 m long with a runway, hung from twelve helium bags 50 km up on Venus, on the shared crash module. No scripted breaks. Page: Cloud base.
  - [x] Bags as a general part: lift, fabric pull and leaks from the pressure on each panel. It hangs level, recovers from one lost bag, folds or rolls without four. Page and narrated video; the owner accepted the look on 2026-12-28.
  - [x] Planes take off from it, land on it while it moves, and crash into it. Page and narrated video; the owner accepted the look on 2026-12-28.

## Rules

- No scripted breaks. A plate lets go only beside a beam that broke.
- Say on the page or in the record what is drawing only.
- Large things run as a small model with unchanged gravity (Froude scaling): size over 16, time over 4. Choose the scale so the beams still need no more than the minimum substeps.
