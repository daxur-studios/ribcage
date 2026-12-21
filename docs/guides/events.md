---
type: Guide
title: Game events
description: Plan 024 phase 24.2 - how a consuming game reads the core's events through EventStream (src/events.ts) - listeners, filters, the ring, and every event kind with an example.
timestamp: 2026-12-08T00:00:00.000Z
plans: [/docs/plans/024_game_hooks.md]
tags: [milestone-18, events, api, guide]
---

# Game events

The core reports what happened in each step as events: beams yielding and breaking, crashes, splashes, vessels splitting, craft touching, things falling asleep. `EventStream` (`src/events.ts`, exported from the package root) is how a game reads them. It adds what the raw record leaves out, which is the vessels involved, a place and a size. It then calls your listeners.

Reading events never changes the simulation. A world hashes the same whether its events are read or not (`test/events.test.ts`). The raw records, their fields and when each fires are in the [event inventory](../research/event-inventory.md).

## Quick start

```ts
import { World, EventStream, EVENT_IMPACT, EVENT_BREAK, ANY_EVENT, EVENT_NAMES } from '@daxur-studios/ribcage';

const world = new World(core);
const events = EventStream.of(world);

// Thud for every crash harder than 50 N·s, anywhere.
events.on(EVENT_IMPACT, (e) => playThud(e.size, e.x, e.y, e.z), { minSize: 50 });

// Snap sounds only for the player's vessel.
const off = events.on(EVENT_BREAK, (e) => playSnap(e.x, e.y, e.z), { vessel: playerVessel });

function tick() {
  world.step();
  events.pull(); // once after every step: the next step clears the core's list
}

off(); // stop listening
```

The rules:

- **Call `pull()` after every step.** The core keeps only the last step's events. Listeners run inside `pull()`, in the core's order.
- **The event object is reused.** The `GameEvent` a listener gets is the same object on every call. It is valid only during the call. Keep the numbers you need, or keep `e.copy()`.
- **Nothing allocates per step** once the scene is steady. The stream reads the core's memory through live views, writes into a fixed ring of typed arrays, and reuses one event object. Adding or removing a listener allocates; a step does not.
- **Side buffers are filled lazily.** Beam ends and vessel-per-node lists cost O(beams) and O(nodes). The stream fills them only on a step that has an event needing them, and at most once per step.

## A GameEvent

| Field | Meaning |
| --- | --- |
| `kind` | An `EVENT_*` number; `EVENT_NAMES[kind]` is a short name for logs. |
| `index` | The raw record's index: a beam, node, segment, vessel, compartment, joint or table row (see the kinds below). |
| `step` | The step it fired in: the world's `stepCount` after that step. |
| `value` | The raw record's value, unchanged. |
| `size` | How big it was, never negative: the strain, area, torque, impulse or speed. It is 0 for kinds with no size. |
| `vesselA`, `vesselB` | The vessels it touches. `NO_VESSEL` means none; `IMPACT_GROUND` is `vesselB` of a ground impact. |
| `node` | The node it names, or `NO_NODE`. |
| `speed` | Closing speed of an impact, or signed speed of a splash (positive entering). NaN for other kinds. |
| `x`, `y`, `z` | Where it happened, in world metres, as the step ended. NaN for kinds with no place. |

`e.involves(v)` is true when either side is vessel `v`.

## Filters

`on(kind, fn, filter)` takes an `EVENT_*` kind, or `ANY_EVENT` for all of them.

- `vessel: v` passes an event whose `vesselA` or `vesselB` is `v`.
- `minSize: s` passes an event whose `size` is at least `s`. A positive `minSize` drops the kinds that have no size.

Both filters together must both pass. `on` returns the call that removes the listener; calling it from inside the listener is safe.

## Reading on your own schedule

A render frame can come after several steps. A listener sees every event as it happens; code that would rather read once a frame can use the ring:

```ts
let seen = events.total;
function frame() {
  const e = scratch; // one GameEvent you made once
  for (; seen < events.total; seen++) {
    if (!events.read(seen, e)) continue; // already overwritten: the ring was too small
    log.add(EVENT_NAMES[e.kind], e.step, e.size);
  }
}
```

The ring keeps the last `capacity` events (default 4096, rounded up to a power of two). `oldest` is the first sequence number still in it. `read(seq, out)` returns false for an event that has left the ring. Listeners still see every event, however small the ring.

`events.overflow` counts impacts and splashes the core dropped past its caps (256 a step each, keeping the largest).

## Every kind

The vessels follow the core's numbering. Before the first split every node is vessel 0; each root segment the game adds is a vessel of its own. A place is "as the step ended".

| Kind | `index` | `size` | Vessels | `node` | Place |
| --- | --- | --- | --- | --- | --- |
| 1 yield | beam | strain | end A's; end B's if it differs | end A | beam midpoint |
| 2 break | beam | strain | end A's; end B's if it differs | end A | beam midpoint |
| 3 freeze | island's lowest node | 0 | that node's | the node | the node |
| 4 wake | segment | 0 | the segment's | none | none |
| 5 sleep | segment | 0 | the segment's | none | none |
| 6 split | new vessel | 0 | new, parent | none | none |
| 7 vessel segment | segment | 0 | the new vessel | none | none |
| 8 compartment breached | compartment | opening area, m² | none | none | none |
| 9 contact began | lower vessel | 0 | lower, higher | none | none |
| 10 joint broken | joint | break torque, N·m | none | none | none |
| 11 park | island's lowest node | 0 | that node's | the node | the node |
| 12 unpark | island's lowest node | 0 | that node's | the node | the node |
| 13 impact | impact row | impulse, N·s | lower, higher or `IMPACT_GROUND` | hardest-hit node on side A | impulse-weighted mean |
| 14 splash | splash row | speed, m/s | the vessel | fastest crossing node | mean of crossing nodes |
| 15 contact ended | lower vessel | 0 | lower, higher | none | none |
| 18 explosion | its front's row (`Core.blasts`, in the step it starts) | yield, kg TNT | the vessel it came from, if any | none | the blast centre |
| 30 tank ruptured | tank | yield, kg TNT; 0 for a burst, so a positive `minSize` keeps only blasts | none | none | none |
| 31 melted | beam | temperature of its hotter end, K | end A's; end B's if it differs | end A | beam midpoint |
| 32 tank leak | tank | speed of the hit that opened it, m/s; 0 if no hit did | none | none | none |
| 33 tank lit | tank | its hottest wall, K | none | none | none |
| 34 tank fire out | tank | fuel left, kg; 0 if it burned dry | none | none | none |
| 35 vessel retired | vessel | nodes that went | that vessel (its id is not used again) | none | none |

Two gaps are known. A breach and a broken joint have no vessel and no place yet, because the core does not yet expose which nodes a compartment or a joint holds. An impact names its vessels as the step began, before any split in that step; the other kinds name them as it ended.

### 1 yield: a beam bent for good

```ts
events.on(EVENT_YIELD, (e) => creak(e.size, e.x, e.y, e.z));
```

`size` is the beam's total strain when it first reached yield. The beam stays bent from then on.

### 2 break: a beam snapped

```ts
events.on(EVENT_BREAK, (e) => { spawnSparks(e.x, e.y, e.z); damage[e.vesselA] += 1; }, { vessel: player });
```

When the break cuts a vessel in two, end B is on the new vessel, and `vesselB` names it.

### 3 freeze: the solver gave up on an island

```ts
events.on(EVENT_FREEZE, (e) => console.warn(`island at node ${e.node} froze in substep ${e.value}`));
```

A bad number stopped an island. It is a bug report, not gameplay; log it.

### 4 wake and 5 sleep: a part started or stopped being simulated

```ts
events.on(EVENT_WAKE, (e) => wakeReason[e.index] = e.value); // a WAKE_* reason
events.on(EVENT_SLEEP, (e) => dimDebugColour(e.index));
```

Useful for debug views and for pausing per-vessel effects (engine hum, wind noise) on a vessel at rest.

### 6 split and 7 vessel segment: a craft came apart

```ts
events.on(EVENT_SPLIT, (e) => addTrackedVessel(e.vesselA, { from: e.vesselB }));
events.on(EVENT_VESSEL_SEGMENT, (e) => assignSegment(e.index, e.vesselA));
```

A split is followed by one vessel-segment event per segment of the new vessel. `vesselB` of a split is `NO_VESSEL` for a piece made only of nodes added since the last check.

### 8 compartment breached: a hull opened

```ts
events.on(EVENT_COMPARTMENT_BREACHED, (e) => alarm(`compartment ${e.index} open, ${e.size.toFixed(2)} m²`));
```

Read the flooding afterwards with `world.compartmentFlooded(e.index)`.

### 9 contact began and 15 contact ended: two craft touching

```ts
events.on(EVENT_CONTACT_BEGAN, (e) => docking.touch(e.vesselA, e.vesselB));
events.on(EVENT_CONTACT_ENDED, (e) => docking.part(e.vesselA, e.vesselB));
```

One event per vessel pair, with the lower id first. Ground contact is reported by impacts, not here.

### 10 joint broken: a hinge's lock let go

```ts
events.on(EVENT_JOINT_BROKEN, (e) => clank(e.size), { minSize: 1000 });
```

`size` is the lock's break torque.

### 11 park and 12 unpark: an island settled or was disturbed

```ts
events.on(EVENT_PARK, (e) => settled.add(e.vesselA));
events.on(EVENT_UNPARK, (e) => settled.delete(e.vesselA));
```

Parking freezes a resting island until something wakes it (`setSleeping('park')`). `value` of an unpark is the wake reason.

### 13 impact: something hit something

```ts
events.on(EVENT_IMPACT, (e) => {
  const ground = e.vesselB === IMPACT_GROUND;
  playThud(e.size, e.speed, e.x, e.y, e.z, ground ? 'dirt' : 'metal');
}, { minSize: 20 });
```

One event per vessel pair (or vessel and ground) per island per step, summed over every contact in it. A landing the ground stops over two steps gives an impact on each. The full row, with both nodes, the ground material and the contact count, is `world.core.impacts(world.host)[e.index]` in the same step. A contact counts only if it closes at 1 m/s or more; `setEventFloors` changes the floors.

### 14 splash: something went into or out of the water

```ts
events.on(EVENT_SPLASH, (e) => e.speed > 0 ? splashIn(e.size, e.x, e.z) : dripOut(e.x, e.z), { minSize: 2 });
```

One event per vessel and direction per step. `speed` is positive going in and negative coming out; `size` is its absolute value.

## Cost

A step with no events costs one read of a count. A step with events reads 24 bytes per event and writes one ring slot. The first beam, node or segment event in a step adds one O(beams), O(nodes) or O(segments) fill. The rest is a switch per event and your listeners. The sound and effects example below measured 3 to 35 µs per step for `pull()` and its update together, listeners included (`test/game-fx.test.ts`).

## A worked example: sound and effects

`src/examples/game-fx.ts` is a starting point to copy. `GameFx` listens on a stream and turns events into sounds and particles:

- **Impacts:** a thud, or a scrape when the closing speed is under 1 m/s. They throw sparks between craft and raise dust on the ground.
- **Breaks:** a snap and a few sparks.
- **Yields:** a quiet creak.
- **Splashes:** a splash and spray.

Loudness rises with the event's size and saturates; bigger events also sound lower. Each step plays at most the six loudest tones and counts the rest as dropped. Particles live in a fixed pool of typed arrays (2048 by default). `webAudioSink(ctx)` plays the tones in a browser from oscillators and one noise buffer, so the example needs no audio files.

```ts
import { EventStream } from '@daxur-studios/ribcage';
import { GameFx, webAudioSink } from './game-fx.ts'; // your copy

const events = EventStream.of(world);
const sink = webAudioSink(new AudioContext());
const fx = new GameFx(events, { sink });

function tick() {
  world.step();
  events.pull();
  fx.update(); // plays this step's tones, moves the particles
  sink.listener = cameraPosition;
}
```

It holds no world and no core, so it cannot feed back: three recorded scenes end on the same state hash with it on and off.
