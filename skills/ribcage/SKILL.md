---
name: ribcage
description: Use when building, tuning or debugging an app that uses the @daxur-studios/ribcage physics package (node-beam craft, parts, sleep and parking, collision, substeps, recordings). Covers the step loop, the three costly traps, and how to measure before blaming the engine.
---

# Using ribcage in an app

This file ships inside the package at `node_modules/@daxur-studios/ribcage/skills/ribcage/SKILL.md`, so it describes the installed version. The full API reference ships beside it at `docs/research/consumer-api.md`. Names below are exports of the package entry unless a subpath is given (`@daxur-studios/ribcage/three`, `sim-worker.js`, `beam_core.wasm`).

To use it from an app, add one line to the app's `AGENTS.md` or `CLAUDE.md`: "Before changing code that uses @daxur-studios/ribcage, read node_modules/@daxur-studios/ribcage/skills/ribcage/SKILL.md if it exists." Agents do not find skills inside `node_modules` on their own.

## The step loop

```js
const core = await Core.load(wasmBytes);
const world = new World(core);
let acc = 0;
function frame(dt) {                       // dt: real seconds since the last frame
  acc = Math.min(acc + dt, 4 * STEP_SECONDS); // clamp, or a slow frame snowballs
  const batch = new CommandBatch();          // only commands whose values changed
  // ... batch.setThrottle(...), batch.setAeroDeflection(...)
  world.apply(batch);
  while (acc >= STEP_SECONDS) { world.step(); acc -= STEP_SECONDS; }
  draw(world.snapshot(origin));              // Float32 for drawing; world.positions() for gameplay
}
```

The step is fixed at `STEP_SECONDS` (1/60 s); never pass frame time to the engine. The same commands in the same order give the same state hash, sleep and parking included, which is what `Recorder` and `Player` rely on. In a browser, run it on a worker with `SimClient` (same `apply`, `step`, `frame` calls, as promises).

## Fast game physics

For real-time game worlds, turn on all opt-in speedups in one setup call:

```js
batch.setFastGameMode(); // mode 'air' + GAME_FAST_LOOSE ({ settleSteps: 15, nudge: 0.01, whole: true })
```

This enables grounded parking, vacuum coasting (4 substeps), whole-vessel resting during steady air flight (with full awake substeps preserved, 6–9× cheaper steps on rockets and chutes), and fast whole-body resting for loose rocks, crates and wreckage. Pass an options object (`batch.setFastGameMode({ whole: false })`) to override any loose-piece field, or use `batch.setSleeping('coast')` to keep resting vacuum-only. A craft with joints (legs, wheels, hinges) rests only while coasting in vacuum with the joints still, and is awake in air and on the ground until it parks.

## Trap 1: building parts without `nodeRadius`

Every part generator takes an optional `nodeRadius`. Left out, the generator fits the smallest surface radius that closes every opening in the part's skin to a 0.1 m probe. That fit searches every face, so each new shape costs tens to a few hundred milliseconds to build (several times more before 0.14.1). It is cached per identical geometry for the life of the process, so a thousand identical towers pay once, but a thousand different ones pay a thousand times. On an open lattice it also inflates the spheres: a 60 m truss with 20 m bays gets 2.8 m node spheres, which makes collision expensive.

- Closed skins (`tank`, `pod`, `engine`, `wing`): leave it out, or reuse the radius the fit gave once.
- Lattices and anything built in bulk at runtime (`truss`, cities, debris): pass a small `nodeRadius` such as 0.1 to 0.2 m. Small objects can then pass through the lattice, which is usually right for one.
- `partBudget(part)` reports the substeps, mass ratio and gap problems the core will see for a part.

## Trap 2: one command every frame keeps everything awake

`batch.setSleeping('park')` freezes a whole grounded island at rest (grounded means near terrain, pinned or afloat; every movable node still within 1 mm for the quiet period) and skips it until something wakes it.

| Command | Wakes |
| --- | --- |
| `addForce`, `setThrottle`, `setGimbal`, `setMove`, `setSleeping`, `packVessel`, `unpackVessel` | nothing by themselves; a force on a parked node or a throttle above zero on its thruster wakes that island |
| `setJointTarget`, `setJointLock`, `setInvMass`, character commands | the island holding that joint, node or character |
| **any other command** (including `setAeroDeflection`) | **every parked island in the world** |

So send each command only when its value changed. One control-surface command sent every frame unparks the whole world every step, and parking then costs more than plain sleep.

Pinned structures (`setInvMass(node, 0)`) can park, but a segment holding a pinned node never sleeps under `setSleeping(true)`, and a vessel with a pinned node cannot be packed (`packVessel`, which takes a vessel out of the solve and the contact search entirely, for rails and time warp).

## Trap 3: substeps are per island, not per world

Each island picks its own substep count from its own stiffest beam (4 to 32). A stiff aircraft does not slow down separate buildings. `world.step()` returns the largest count any island used. To see one structure's need, read `partBudget(part).substeps`.

## Collision

`compileCraft(batch, craft, { collide: true })` sends the collision surface, and self-collision, which only works once a craft is damaged. The contact search still measures every surface feature each step and still pairs two resting vessels whose boxes overlap. So many close, collidable, static structures cost collision time every step. Scenery a craft only lands on is cheaper as terrain (`batch.setTerrain`).

## Measure before blaming the engine

1. Let the scene settle (parking needs the quiet period), then time `world.step()` over 30 steps, with and without `collide`, for each sleep mode.
2. Count `EVENT_PARK` and `EVENT_UNPARK` with `EventStream`: unparks every step mean a command is waking the world (Trap 2).
3. Draw `DEBUG.sleep | DEBUG.islands` with `createDebugView` from `@daxur-studios/ribcage/three` to see which islands are awake, asleep or parked.
4. Report engine problems with the package version, those numbers and a minimal scene.
