---
type: Guide
title: Wreckage
description: Plan 038 phase 38.4 - how a game chooses what happens to broken pieces with Wreckage (src/wreckage.ts) - keep and save them, fade them, cap their number, or trim them when the step is over budget.
timestamp: 2026-12-21T00:00:00.000Z
plans: [/docs/plans/038_busy_world_and_wreckage.md]
tags: [performance, wreckage, debris, api, guide]
---

# Wreckage

The engine never removes a piece by itself. A broken wing lies where it fell, is saved with the world, and wakes when something touches it. With parking on, a resting piece costs about 2 microseconds a step in the browser, so keeping a few hundred is fine.

A game that wants fewer picks one or more policies. `Wreckage` (`src/wreckage.ts`, exported from the package root) keeps the list of what broke off and turns their choices into [`retireVessel`](../research/consumer-api.md#removing-a-piece) commands.

## Quick start

```ts
import { CommandBatch, EventStream, World, Wreckage, fadeAfter, capPieces, trimWhenBusy } from '@daxur-studios/ribcage';

const events = EventStream.of(world);
const wreckage = new Wreckage(world, events, {
  policies: [fadeAfter(60, { outOfSight: true }), capPieces(300, 'farthest'), trimWhenBusy(8)],
});
wreckage.guard(playerCockpitNode); // whatever holds this node is never taken

let batch = new CommandBatch();
function tick() {
  world.apply(batch); // and give it to the recorder, as always
  const t = performance.now();
  world.step();
  const stepMs = performance.now() - t;
  events.pull();
  batch = new CommandBatch();
  wreckage.update(batch, { eye: camera, seen: inView, stepMs });
}
```

Turn parking on with `setSleeping('park')`. Without it nothing comes to rest, so nothing is cheap and `fadeAfter` never acts.

## A world covered in loose things

A blast over a dense field wakes every piece it can move, and each stays awake for a second after it stops. Two settings make that cheaper, for loose pieces only (rocks, crates, wreckage: at most 64 nodes, no engine, wheel, character, hull or working joint, and solids made by `addSolid`):

```ts
batch.setSleeping('park', { settleSteps: 15, nudge: 0.04 });
```

- **`settleSteps`** is how many still steps a piece needs before it rests: 10 to 60, 60 by default.
- **`nudge`** leaves a resting piece asleep when a blast would slide it less than this, in metres: up to 0.1, 1 mm by default. The rule guesses long. With 0.04 on the busy scene's field, the pieces left asleep would have slid 5 mm in the middle case and 12 mm at most.

A rock that need not break can be one solid: `addSolid` with the hull of its corners. It keeps its shape and weight, is thrown by blasts, and while it moves it costs about a third of what a small frame of nodes and beams does. It also catches a blast on its whole face, where such a frame catches it only at its nodes: on the Rubble page the same blast throws over three times as many solid rocks, and costs as much as before.

Without the two settings everything rests as before. Craft are never affected.

## The policies

| Policy | What goes | In what order | Needs |
| --- | --- | --- | --- |
| none (the default) | nothing | | |
| `fadeAfter(seconds, { outOfSight })` | a piece parked for that long without a break; with `outOfSight`, only while the player cannot see it | longest rested first | `seen` for `outOfSight` |
| `capPieces(count, 'oldest' \| 'farthest')` | whatever is over the count | oldest or farthest first | `eye` for `'farthest'` |
| `trimWhenBusy(ms)` | pieces, for as long as the mean step costs more than `ms` | out of sight first, and of those the moving ones first; then the farthest (oldest with no `eye`) | `stepMs`; `seen` and `eye` help |

- They run in the order given. A piece any of them picks goes.
- The list is looked at every 15 steps (`every`) and at most 8 pieces go in one look (`atOnce`).
- Without `seen` every piece counts as in view, so `outOfSight` takes nothing.
- A policy is a function from a `WreckageView` to the pieces to take. Write your own the same way.

## What counts as wreckage

- **Counts:** a piece that came off because a beam or a joint broke, and whatever later comes off that piece.
- **Does not count:** a stage let go by its decoupler, an undocked craft, a craft or rock you built, and any piece still pinned to the world. Call `add(node)` for one that should, such as a spent stage or a shot-down craft. Call it after the world's first step.
- **Joints.** A broken joint does not say which piece it held, so every piece that comes apart in that step or the next counts. An undocking in the same sixtieth of a second would count too: guard craft that matter.
- **Guard what matters.** When a craft breaks, either half may keep its vessel id. `guard(node)` protects whichever half holds that node, and the other half is the wreckage. `unguard(node)` when the craft is gone, since its node index is used again.
- `remove(node)` takes a piece off the list, for one the player picked up.

## Drawing the fade

Pieces vanish when their command is applied. `wreckage.pieces` has each piece as of the last look, with `rested` in seconds, so a game can draw it fading before it goes:

```ts
for (const p of wreckage.pieces) opacity.set(p.vessel, Math.min(1, Math.max(0, (60 - p.rested) / 3)));
```

`update` returns the pieces it just asked to go, for a puff of dust. The `vessel-retired` event confirms each one. A piece holding a character is refused by the core, stays, and is asked again ten seconds later.

## Saves and replays

- A world save keeps every piece. Keep `wreckage.state()` beside it (plain JSON) and pass it as `state` when loading, or the loaded game no longer knows which pieces are wreckage or how long they have rested.
- A policy may read the camera and the clock and a run still replays to the same hash: the recording holds the commands. Do not run `Wreckage` during a replay.

## Physics in a worker

With `SimClient` the world lives in the worker, so give `Wreckage` a `WreckageFeed` in place of both the world and the event stream. Ask for its reads after each frame's steps:

```ts
const feed = new WreckageFeed();
const wreckage = new Wreckage(feed, feed, { policies: [capPieces(300)] });

const frame = await client.frame({ lists, after: [...WreckageFeed.READS, ['bodies']], events: true });
feed.take(frame); // its reads come first in `after`; yours follow
batch = new CommandBatch();
wreckage.update(batch, { stepMs: Math.max(...frame.stepMs) });
```

A frame may hold several steps, and pieces that break twice within it are still told apart. `guard`, `add` and `remove` need a frame to have been taken, except that `guard` may be called before the first. The [Rubble page](../../web/rubble.ts) is a working example.
