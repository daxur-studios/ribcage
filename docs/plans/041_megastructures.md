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

- [ ] **41.1 Crash test.** A spinning colony, 3.2 km in radius and 32 km long. Motors change its spin, too much spin tears it, and a drop breaks it on flat ground. Same result every run. Page: Colony crash. Built and tested, waiting for review of the look.
- [ ] **41.2 Wreckage against wreckage.** Kilometre-long pieces collide with each other. The contact search is tuned for metre-sized parts, so measure at model scale first.
- [ ] **41.3 Handoff.** The section around the player gets normal-size beams, driven by the coarse structure through the moving frame, with no visible jump.
- [ ] **41.4 Effects on the world.** The impact sends a shock outwards and leaves a crater. Far city blocks take a damage level, near ones become physical. Asteroids use the same step.
- [ ] **41.5 Towers.** Skyscrapers bend and collapse as coarse frames in place of stacked blocks.

## Rules

- No scripted breaks. A plate lets go only beside a beam that broke.
- Say on the page or in the record what is drawing only.
- Large things run as a small model with unchanged gravity (Froude scaling): size over 16, time over 4. Choose the scale so the beams still need no more than the minimum substeps.
