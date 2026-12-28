---
type: Plan
title: Vessel interiors
description: One way for any vessel to hold cargo, liquids, air and people, costing next to nothing until something goes wrong.
timestamp: 2026-12-27T00:00:00Z
status: active
record: /docs/engineering-records/046_vessel_interiors.md
tags: [cargo, air, characters, damage, performance]
---

# Plan 046 — Vessel interiors

**TL;DR.** A vessel is a set of rooms. What is in a room is only weight on the hull until its fixing gives way, its wall tears or a blast reaches it. Then, and only in that room, each thing becomes a moving body that hits the walls and leaves through a real opening. [ER 046](../engineering-records/046_vessel_interiors.md) records the experiments.

## The shape of it

- **Room.** A convex space whose corners are joints of the hull, so it bends with it. Each wall leads outside or to another room, and is whole or torn.
- **Thing.** Cargo, a tank of liquid or a person: a mass, a size and the acceleration its fixing can hold.
- **Asleep.** Its place is a fixed blend of the room's joints and its weight rides on them. A sleeping room costs one look at how hard it is being shaken.
- **Awake.** Bodies in world space, so spin and falling need no special forces. They push back on the walls. A thing that comes to rest goes back to sleep.
- **Air.** The [existing gas model](../../src/gas.ts) runs only for rooms with a torn wall. The rush of air carries loose things to the hole.
- **Outside.** A thing that leaves is handed to its host with its position and speed. Burning, landing and joining the ground stay where they are.

## What it does not replace

- Air pressing on deforming walls, and fuel moving inside a sealed tank, stay in [Plan 043](043_pressure_hulls.md). A tank that tears hands its liquid over with `spill`.
- A person here is a mass in a belt with a record of what they went through. A host swaps in a [real character](028_characters.md) when one is wanted.

## Phases

- [x] **46.1 The shared interior.** Rooms, things, sleep and wake, torn walls, air, blast, people. Tests for each, with nothing lost and momentum accounted for. Cost asleep and awake.
- [x] **46.2 Cargo ship.** The Cargo fall page uses it. Cargo is visible aboard and leaves through the torn side. Look accepted 2026-12-27.
- [ ] **46.3 Colony spill.** Its water, soil and air move over where they are the same thing.
- [ ] **46.4 Small craft.** The plane cargo bay and seats, with loose things as native bodies where they must hit the craft exactly.
- [ ] **46.5 A consuming game.** Its vessels declare rooms and contents, saved with the vessel.
