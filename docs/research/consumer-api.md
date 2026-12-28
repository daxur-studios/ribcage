# Consumer API

What a game (or any host) may import from the package entry, `src/index.ts`. This page ships in the package at `docs/research/consumer-api.md`, beside the agent skill `skills/ribcage/SKILL.md` (the step loop, the costly traps and how to measure them). Anything not listed here is internal and may change without notice. Plan: [Plan 012](/docs/plans/012_installable_package.md). The package has no runtime dependency: the entry imports no Three.js (the debug view adapter, `@daxur-studios/ribcage/three`, is the one module that does; `three` is an optional peer dependency).

## Entry points and what they hold

| Area | Exports | Use |
| --- | --- | --- |
| Core and world | `Core` (`Core.load(bytes)`, `Core.instantiate(module)`), `World`, everything else `core.ts` exports (views, event and flag constants, `ABI_VERSION`) | Load the wasm, make a world, `apply(batch)`, `step()`, read positions, segments, bodies, vessels, events, hashes |
| Commands | `CommandBatch`, `GAME_FAST_LOOSE`, `SleepMode`, `LooseRest` and the `CMD_*` constants | Add nodes and beams, terrain, forces, thrusters, segments, joints; `setSleeping` and `setFastGameMode` for sleep, parking and flight-rest speedups |
| Game events | `EventStream` (`EventStream.of(world)`, `on`, `pull`, `read`), `GameEvent`, `EventFilter`, `EventListener`, `ANY_EVENT`, `EVENT_NAMES`, `EVENT_KIND_MAX`, `NO_NODE`, with the `EVENT_*`, `IMPACT_GROUND` and `NO_VESSEL` constants from `core.ts` | Sound, effects, damage and logs from what each step did; see the [events guide](/docs/guides/events.md) |
| Time and gravity | `STEP_SECONDS` (1/60), `GRAVITY` | The fixed step; never use frame time |
| Planetary air | `planetAir`, `giantWind`, `stormEyes`, `stormTimeline`, `RegionalAir` | [Share a storm](#planetary-storms) between physics and a renderer |
| Moving frames | `World.stepInFrame(motion)`, `FrameMotion`, `World.saveInFrame()`, `World.loadInFrame(saved)`, `FrameSave` | Step and resume a [local world](#moving-frames) on a moving deck |
| Record and replay | `Recorder`, `Player`, `ListRecorder`, `ListPlayer`, `encodeRecording`, `decodeRecording`, `replayRecording` | Same bytes replay to the same hash |
| World save | `World.save()`, `World.load(bytes)`; `SimClient.saveWorld()`, `SimClient.loadWorld(bytes)` | Save a game mid-flight, wrecks and all, and load it back; see [World save](#world-save) |
| Parts | `wing`, `tank`, `truss`, `pod`, `engine`, `leg`, `wheel`, `rover` with their `*Params` types, `MATERIALS`, `MaterialId`, `partBudget` with `PartBudget` | Parametric generators; each returns a part (nodes, beams, panels, segments, mount rings) or refuses with numbers. A `wing` takes `thickness` (the wall width) or `thicknessRatio` (share of chord, tapers with it) with `mountThickness` (the wall it stands on; a root adapter of `adapterLength` and `adapterArea` bridges the two), `ribArea`, `sweep`, `dihedral`, `incidence`, and up to three control strips `control`/`control2`/`control3` (each a number: 0 none, 1 aileron, 2 elevator, 3 rudder, 4 flap, with `controlBays`, `controlBays2`, `controlBays3` and `controlTau`, `controlTau2`, `controlTau3`); a flap is a strip, not a moving part. Existing wings and the plane circuit hash are unchanged. Every generator takes an optional `nodeRadius`; left out, it fits the smallest surface radius that closes the skin to a 0.1 m probe, which costs time per new shape and gives large spheres on an open lattice, so pass a small one (0.1 to 0.2 m) for lattices and parts built in bulk. `partBudget(part)` reports the substeps, mass ratio and gap problems the core will see |
| Part contract and CAD | `generatePart`, `PartContract`, `customPart` with `CustomParams`, `gridFinParams`, `gridFinRocket`, `contractToCad`, `checkConformance`, `toCad`, `fromCad`, `exampleExports`, `DEFAULT_TOLERANCE` | What each part promises, a part given as data, and the check against a CAD export; see [Parts from CAD](#parts-from-cad-the-contract-custom-parts-and-the-conformance-check) |
| Cables | `addCable`, `cableSpec`, `addLineDrag`, `CABLE_MATERIALS` with their types | A [cable](#cables) that wind, water and blasts push |
| Assembly and craft file | `assemble`, `compileCraft` (craft to commands), `AssemblyError`, `parseCraft`, `saveCraft`, `loadCraft`, `buildAssembly`, `CraftFileError`, types | Weld parts into a craft; save and load the JSON craft file |
| Characters | `addHuman`, `addRobot`, `addCat`, `addCapsule`, `addWalker`, `restArms`, `addDamage`, `HUMAN_DAMAGE`, `ROBOT_DAMAGE`, `GooglyEyes`, `walkerEyes`, `catEyes` and their types | Build characters as commands (the returned record names their nodes and joints); steer them with `CommandBatch.setCharacterMove`; step the eyes once per `world.step()` |
| Drawing helpers | `placeBeam`, `newPlacement`, `rotateBy`, `lerpPositions`, `pickNode`, `terrainTriangles` | Plain-number geometry for any renderer |
| Workers | `SimClient`, `SimOptions`, `SimStats`, `PoolFailure` | Run the simulation on a worker with an optional pool |
| Ground loads and erosion | `CommandBatch.surfaceLoad`, `setErosion`, `patchCompaction`, `patchRemoved`; `World.erosion()`, `groundChanged()`, `groundPatch()`, `restorePatch()`; `EROSION_PRESETS`, `setErosionRow`, `ErosionMaterial`, `ErosionRow`, `GroundPatch`, `EVENT_GROUND_CHANGED` | Press and scour the ground under exhaust, read what left as debris, and put a landing site back; see [Surface loads and erosion](#surface-loads-and-erosion) |

## Pressure in a deformable hull

For a round tank, build the part with `pressureTank(params)` before assembly. It takes the same parameters as `tank` and mirrors adjacent wall triangles around each ring. This balances the pressure loads on the rim so that the wall does not twist the engine mounts under uniform pressure. Both diagonal beams remain. The selected diagonal determines which beam opens each pair of faces. Keep using `tank` to reproduce existing craft. Attaching gas to an existing mesh preserves its triangles, including any directional bias.

Experimental, opt in per compartment. Use a matching core with the pressure exports. Compile a closed craft with `compileCraft(setup, craft, { hull: true })`, apply setup, then attach one inventory to each pressure boundary. The index is the world compartment number. For example, in a world with one tank as compartment zero,

```ts
const gas = new PressureHull(world, 0, 100_000) // absolute Pa at the current volume
// Each fixed tick after applying edits and before stepping
const reading = gas.apply(sample.pressurePa, ventAreaM2)
world.step()
```

Use static pressure from `planetAir` or another atmosphere. Ordinary aerodynamic loads still apply. The optional vent defaults to zero and assumes balanced outlets. A broken edge opens its adjacent triangles. Only remaining faces carry pressure. A breach detected at the end of a solve exchanges gas on the next tick. `PressureReading` reports the pre-solve volume, breach area, post-transfer pressure, mean starting load and signed mass out. Retire the inventory if `apply` returns null. This happens on loss of a corner, a split across vessels, nonpositive volume or loss of at least half the skin area.

Keep the hull deformable on one active island for pressure to follow the skin within each solve. Mixed rigid or disconnected shapes only get the initial face forces. Dry gas assumes 293 K. This version omits gas inertia, heat exchange and directed vent jets. Never add a second recoil for the missing faces.

To account for fuel displacement, pass the world fuel tank index and constant liquid density at construction. The fuel tank and compartment have separate indices. Bind the inventory only once. For a sealed tank omit the supply. A regulator can add gas before venting, limited by the available supply and flow rate.

```ts
const gas = new PressureHull(world, compartment, initialPa, { tank, densityKgM3 })
// Each fixed tick, after edits
const reading = gas.apply(ambientPa, ventAreaM2, {
  targetPa, // absolute
  maxKg: Math.min(reserveKg, flowKgPerSecond * STEP_SECONDS),
})
if (reading) reserveKg -= reading.addedKg
world.step()
```

`volumeM3` includes the liquid. `gasVolumeM3` excludes it. The current tick's burn appears at the next pressure update. Initial fuel must leave room for gas. Retire the inventory if no space remains and the update returns null. The model approximates uniform wall pressure and exchanges only gas through openings. It omits liquid motion and liquid head. Save the reserve, binding and controller state with the gas, and use matching worker builds for liquid loads.

**Optional engine starvation.** Use one `PressureFeed` per engine or bank sharing an inlet and throttle. Bind the native feed to the same tank. Once per tick, after tank and geometry edits, apply the gas load, then issue the capped throttle before stepping. For example, with illustrative engine limits,

```ts
const limits = { zeroFlowPa: 85000, fullFlowPa: 114000, tripBelow: 0.35 }
const feed = new PressureFeed(limits) // once, outside the tick loop
// Each tick
const reading = gas.apply(ambientPa)
const controls = new CommandBatch()
controls.setThrottle(engine, feed.throttle(requested, reading))
if (world.apply(controls).rejected) throw Error('Throttle rejected')
world.step()
```

The host uses absolute inside pressure as inlet pressure. Available flow as a fraction of rated flow follows the square root of the fraction of pressure range above zero flow, capped at one. A smaller demand passes unchanged. With positive demand, zero capacity, capacity below `tripBelow`, or a lost tank trips the feed. Persist `feed.tripped` and restore with `new PressureFeed(limits, savedTrip)`. Call `feed.restart()` to retry. The next demand checks pressure again. Native fuel accounting still handles running dry and its flameout event. Observe pressure shutdown separately via the latch. For multiple tanks choose the inlet on the host. This approximation does not model pumps or pickup exposure.

Save `gas.kg` alongside `world.save()` between complete steps. After loading the world call `gas.restore(savedKg)` on each corresponding inventory. Reproduce the same outside pressure and vent inputs every tick, including on replay. The ordinary command tape and world hash omit these host inputs and gas mass. Keep pressure vessels stepping during time warp.

## Joints, actions and the mechanism parts

Added in package 0.3.0 (Plan 014). Structure stays nodes and beams; a mechanism is a joint between two parts, and only a wheel has a contact of its own.

- **Joints in the craft file.** A join welds its child by default; with `hinge` (`min`, `max` in radians) it turns on an axle, and with `slider` (`min`, `max`, `stiffness`, `damping`, `rest`) it slides along one. The compiled `Craft` lists them as `craft.joints` (`CraftJoint`: `kind` absent for a hinge or `slider`, `child`, `parent`); the core holds one record per joint and reports its angle or travel in `world.joints()`.
- **Named actions.** A craft file has `actions`: a name and targets (`joint`, `mode` of `free`, `servo` or `rotor`, `scale`, `rate`, `cap`). `sendAction(batch, craft, name, value, jointBase = 0)` puts the value through each target and adds `CMD_SET_JOINT_TARGET` commands; `jointBase` is the number of joints already in the world when a craft is added to a busy one. A game binds its keys to names, never to joint numbers.
- **Locks.** `lockJoint(batch, craft, id, locked, breakLoad)` adds `CMD_SET_JOINT_LOCK` for the joint that carries part `id`: a locked joint holds its angle until the load passes `breakLoad` (N or N·m), then lets go and raises `EVENT_JOINT_BROKEN`. Free the servo after locking, or it keeps pushing against the lock.
- **Parts and fragments.** `unitRoverCraftFile` (a rover on four sprung, steered wheel units; actions `throttle`, `cruise`, `brake`, `steer`), `armCraftFile` with `armLink` and `rotorHub` (hinge arm; one action per `ArmSpec.names` entry), and `withCompactLegs` / `withGear` with `LegSpec` (strut on a servo hinge, slider shock, foot pad or wheel; actions `deploy` and `retract`). The `*Fragment` functions return the parts, joins and actions to merge into a craft you are already building.
- **Examples.** `src/mech-scenes.ts` (not exported) holds the numbers the craft page uses for each: the unit rover on sand, the arm with Reach, Lock and Lower, the hopper on compact legs and the plane with gear, with their recordings in `test/fixtures/mech-*.rcrd`.
- **Cost.** A joint is a record with its own passes, so a rover on wheel units costs about 3.3 times a plain rover per step (the 1.5 times target of Plan 014 is open; see its engineering record).

## Self-collision (a craft's parts against each other)

Added by Plan 016. Once a craft is damaged, its own parts push each other instead of passing through. An intact craft pays almost nothing: nothing happens until a part is activated.

- **Turning it on.** `compileCraft(batch, craft, { collide: true })` sends the collision surface, one **part tag** per node (the part's index in the craft's tree, `partTags(craft)`; `CommandBatch.setPartTags(start, count, tag)` for a craft built by hand) and the mode `SELF_ON`. `selfCollide: false` leaves the mode off, and the craft behaves as before. `setSelfCollide(mode)` takes `SELF_OFF`, `SELF_ON` (activation) or `SELF_FORCED` (every tagged part active; for tests and checks, not for play). The mode is world-wide and, from the moment it is sent, part of the state hash.
- **What activates a part.** A beam of a seam breaking, a seam or locked joint folding more than 10 degrees, or a driven joint (a servo or a hinge being pushed to a target; a spinning rotor does not count). Both parts at the boundary activate; a craft holds at most 8 active parts, and a part stays active once activated. Only pairs with an active part are tested. Two parts of the same part tag never touch, and nor do features joined by a live link.
- **Reading it.** `world.selfStats()` gives the last step's `pairs` (same-craft contact pairs listed), `filtered` (candidates dropped as joined), `active` (nodes in active parts, stored only; a driven part counts from its step), `impulse` (the largest self push, N s) and `foldCos`. `world.craftPairs()` lists every contact pair of the step, self pairs included (both features in one vessel; look the nodes up in `world.vessels().nodeVessel`).
- **Cost.** An intact craft with no driven joint costs nothing measurable. A craft with active parts adds the grid stage for those parts' neighbourhood only; see the cost table in [Plan 016's engineering record](/docs/engineering-records/016_self_collision.md) for the measured figures against the B3 scene.
- **Limits.** The step is fixed at 60 Hz (4 to 32 substeps by stiffness), so a very fast fold can still push a thin capsule past another: the soft wing crash is held to 0.065 m of excess at 60 Hz and 0.0845 m at twice the speed. Self-collision is for crash damage, not for a wing folding on purpose against its own hinge.
- **Page.** The Craft lab has a Self-collision group (the leg driven into the hull, the soft wing crash) with an on/off toggle and the self pair counts on the status line; the Checks menu has a Self-collision page that runs the 10-second seam stand of every catalogue craft in the browser.

## Debug view (what the physics sees)

Added by Plan 026. `core.writeDebug(host, mask, origin)` returns flat 12-number records (`DEBUG_RECORD_F32`: kind, category bit index, point `a` (3), point or axis `b` (3), radius, value, index, sub; layout in `core/src/debug.rs`); points are relative to the render origin. No mask changes the state hash. `createDebugView` draws the records with Three.js. It imports `three`, so it is not in the package entry: import it from `@daxur-studios/ribcage/three` (`three` is an optional peer dependency).

```ts
import { DEBUG } from '@daxur-studios/ribcage';
import { createDebugView } from '@daxur-studios/ribcage/three';

const view = createDebugView(scene, world, { effects: () => fx.debugLines(positions) });
view.setMask(DEBUG.colliders | DEBUG.contacts | DEBUG.effects); // 0 = off, nothing is read
// each frame, after the step, with the same origin as world.snapshot(origin):
view.update(origin);
// view.dispose() when done
```

`engine` is a `World` (or any `{ core, host }`). Mask 0 hides the mesh and does not call the core (one call on the frame the core bits go off, so the core stops keeping forces). One `LineSegments` holds everything; its buffers are sized at creation (`initialSegments`, default 4,096 segments), doubled when a frame needs more, and drawn with a draw range, so after warm-up an update allocates nothing in the adapter. Drawing is over the scene (`overlay: false` for a depth test). A circle is 16 segments, a sphere three great circles of 12, an arrow a shaft and four barbs.

| Category | Bit | Colour | What is drawn |
| --- | --- | --- | --- |
| `colliders` | 0 | green; dim green for a node not flagged for craft contact | node spheres, collide-flagged beams (as lines), wheel circles, coarse shapes |
| `contacts` | 1 | red when overlapping, yellow when inside the skin but not touching; magenta for a craft pair | arrows along the ground normal at node, beam and wheel contacts; a line between the nearest points of each craft pair |
| `joints` | 2 | cyan axis, blue reference arms, orange limits, pale cyan slide travel | axis lines, arms, hinge limit arms, slider and unit travel |
| `sleep` | 3 | yellow awake, blue rigid sleep, grey parked | a sphere round each island |
| `islands` | 4 | a hue per island (golden-ratio steps of its ordinal) | the same sphere |
| `forces` | 5 | orange applied, light blue environment (air, water), purple weight | arrows, 0.1 m per kN, capped at 5 m; they appear from the step after the bit is first on |
| `gravity` | 6 | pink gravity, green up | per island at its centre of mass |
| `groundPatch` | 7 | tan | the deformable patch's outline |
| `effects` | 8 | the effects rig's own per-vertex colours | `FxRig.debugLines` (seams, gaps, wake, debris, balls, dust); host-side, taken from the `effects` option |

`DEBUG.core` is bits 0 to 7. Colours are per category in `src/debug-view.ts`.

## Reading the world to draw it

- `world.snapshot(origin)` (or `core.render(host, origin)`) gives a `Float32Array`, three numbers per node (x, y, z), positions relative to the render origin, a fresh copy each call. Call it once per frame. With no origin it is the plain cast around the world origin.
- `world.positions()` returns the same nodes at full 64-bit precision. Use this for gameplay.
- Beams are drawn between node pairs; `placeBeam(positions, a, b, out)` gives the centre, the quaternion turning +Y onto the beam and its length for a unit cylinder. Keep two position copies and `lerpPositions(prev, curr, alpha, out)` between fixed steps. Copies taken with different origins must be shifted to one origin first.
- Numbers are in metres, kilograms, seconds; +Y is up.

## Reading individual engines

Call `world.trackEngines(true)` before stepping. After each step, `world.engineBurns()` returns one copy per thruster in index order. Each row gives the start-of-step tail position `nozzle` in metres, the vector `exhaust` in newtons opposite the delivered push after fuel and gimbal, and `fuelKg` drawn by that engine this step. Ignore the position for zero force. An unfed thruster can push with zero fuel. The last partial burn is included even when a flameout event arrives that tick.

The readout is opt-in and absent from hashes, saves and recordings. Turning it off or loading a save clears it. Re-enable it after loading. These optional exports require a core built with engine readings. A game applying exhaust to another world should record the resulting force and heat commands there.

## Far scenes and the render origin

Added in package 0.4.0 (Plan 015). The core computes in 64 bits around the world origin and never shifts itself; the render origin lives only in the reads that cast to 32 bits, and never changes the state or the hash.

- `renderOriginFor(target)` is zero while the camera target is within `RENDER_ORIGIN_SNAP` (512 m) of the world origin on every axis, else the target rounded to a multiple of it. `new RenderOrigin()` with `update(targetInRenderSpace)` keeps it on the camera and returns the shift to take off the camera, or `null`.
- Drawn node positions are within 0.1 mm of the core within 2,048 m of the render origin and within 1 mm out to 25 km. Effect records and skinned panels read 0.11 mm at 1 km (where the origin is still zero), so they miss the 0.1 mm line by 0.01 mm.
- Host-side 32-bit data of your own must be taken relative to the same origin in 64 bits first (`relativeTo`).

## Moving frames

Keep the deck, terrain and vehicles in one flat local world. Call `stepInFrame` once per
fixed tick in place of `step`. Supply vectors in deck axes at the start of the tick.
For a steady ring with its hub 24 m above the floor and its axis along −X:

```ts
import type { FrameMotion, World } from '@daxur-studios/ribcage';

export function tick(world: World) {
  const motion: FrameMotion = {
    pivot: [0, 24, 0], residual: [0, 0, 0],
    omega: [-Math.sqrt(9.81 / 24), 0, 0], alpha: [0, 0, 0],
  };
  world.stepInFrame(motion);
}
```

`pivot` is a local point in metres. `residual` is external gravity minus the inertial
acceleration of that point in m/s² (zero in uniform free fall). `omega` and `alpha` are
angular velocity and acceleration in rad/s and rad/s². The core replaces flat gravity
and applies centrifugal, Coriolis and angular acceleration terms at each mass point.
Omit manual spin forces. Changing the field wakes
sleeping islands. Changing the camera or the inertial pose alone leaves them asleep.

Use the matching WASM with `rc_frame_step` and the synchronous `World` API.
For a checkpoint, keep `const saved = world.saveInFrame()` alongside the deck pose,
simulation clock and controller state. Call `world.loadInFrame(saved)` before the
next tick. The checkpoint pairs the usual `Uint8Array` save with a copy of the last
motion input. Keep the pair together, for example with structured clone. On resume,
steady spin preserves sleep and a real change of motion wakes the cargo.

Ordinary `save()` bytes, core hashes and command recordings omit the host's motion.
The first `stepInFrame` after a plain `load(bytes)` wakes sleepers as a precaution.
A separate inertial world can track free flight. Transfers and tidal gradients are
up to the host.

**A rocking deck on a planet.** The planet keeps its own gravity and `residual` adds to it, so pass
minus the deck's acceleration in deck axes. Keep the deck mesh still and send it once. Do not upload a
tilted copy each step: contact sees where such a mesh is but not that it turns, so parked craft creep
across it, and every upload wakes them. Holding the deck still tilts the planet's other ground with it,
so use this near the deck and convert positions, velocities and spins when a craft comes or goes.

## World save

`world.save()` returns the whole core state as bytes and `world.load(bytes)` puts it back; on a
worker, `sim.saveWorld()` and `sim.loadWorld(bytes)` do the same. A loaded world steps on to
exactly the hashes the saved one would have: every node and beam, broken and bent ones included,
the warm starts, the sleep and park timers, latches, break groups, the deform grid, the planet,
the step counter and the last step's events all come back. The layout is in `core/src/save.rs`.

- **What a save is not:** it holds the core only. The game keeps its own state (scripts, camera,
  which craft file the world was built from) and saves that next to it.
- **Versions:** a save loads only into a build of the same ABI. Another one is refused with an
  error that names both ABIs; the table in [Versions and the ABI](#versions-and-the-abi) maps
  them to package versions. A short or damaged save is refused too, and the world is left as it
  was.
- **When:** between steps. `save()` throws between `stepBegin` and `stepFinish`.
- **Size:** about 5 KB for a small bridge, 100 to 400 KB for a crashed craft on deformable
  ground. Saving is a copy of every array; the core test saves and loads ten recorded scenes on
  1 and 8 threads.
- **Recordings:** a recording starts from its setup, so a run continued from a loaded world is
  not a recording of anything; save the world again instead.

## Removing a piece

`batch.retireVessel(node)` takes the whole vessel holding `node` out of the world: nodes, beams, joints and contacts. Use it for wreckage the game no longer wants. The engine never removes a piece by itself. `Wreckage` gives ready-made policies on top of it (fade, cap, trim when busy): see the [wreckage guide](../guides/wreckage.md).

- **What goes.** The connected piece as it stands then. Craft held by a live joint are one vessel and go together, so undock first to keep one of them.
- **Refused** (`REJECTED`, nothing removed): a dead or packed node, a vessel holding a character or a seat one is taking.
- **What wakes.** Parked pieces within about 0.1 m, in case they leaned on it. The rest stay asleep.
- **Afterwards.** `EVENT_VESSEL_RETIRED` comes with the next step: `index` is the vessel's id, which is never used again, and `value` the number of nodes. The node and beam indices are free and the next piece takes them, so drop any the game kept.
- **Fuel** in a tank that goes whole goes with it. A leak, fire or waiting blast on it ends with no event.
- **Several at once.** Put them next to each other in the batch: a run of them shares one pass over the world.
- It is an ordinary command: recordings replay it and saves keep the result.

## Teleport and rebase

Added in package 0.4.0 (Plan 015, ABI 32 and 33). Commands are recorded and replay to the same hash.

- `batch.sendMove(shift, rotationVector, vessels)` moves the whole vessel holding each `node` by `x' = R (x - pivot) + pivot + shift`. `mode` is `MOVE_ROTATE` (default, velocities turn with it), `MOVE_ZERO` or `MOVE_KEEP`. Vessels that must stay together (a tower and its caught booster, which are two vessels) go in one call; moving the tower alone drops the booster. The rotation angle is below pi. A command result of 0 means refused with nothing changed (dead node, bad value, a vessel moved twice).
- `batch.sendRebase(shift, vesselNodes?)` moves the ground and **all** live pieces together, including debris and packed craft. From ABI 51 the optional list is a set of live-node checks. A dead node or invalid shift rejects the group before anything moves. Use `sendMove` for selective moves. Velocities stay the same. Flat terrain requires 0.25 m multiples in x and z. A planet requires 1,024 m multiples on all three axes. Each shift component must be finite and below 1e9 m in magnitude. Flat water and air stay fixed.
- Keep the exact camera position. Use `planetPhysicsOrigin(point)` for a separate snapped origin in body-fixed metres. Shift by old origin minus new origin. Update the host origin only after the header succeeds. For rendering subtract the camera's residual offset from the physics positions. A rotating frame change needs its own velocity transformation.
- The destination is not checked. A craft moved into another is pushed out at up to 2 m/s; ground overlap is drained at the same cap since Plan 015 phase 15.13. Wheels and craft-craft pushes were not checked for stacked overlap.

## Range and budgets

- **Range.** Promised: 100 km from the world origin on every axis (non-chaotic scenes within 0.26 mm of the same run at the origin; chaotic ones inside their own spread). Measured and stated: 1,000 km (within 1 mm for non-chaotic scenes). Not supported: 10,000 km. Altitude for a plane in flight: 10 km. A game that needs 25 km can rebase at 20 km.
- **Far teleport.** At 1,000 km, outside the promise, the arm, slider, unit rover and leg hopper drift 1.4 to 86 times the one-ulp spread after a teleport (small in metres).
- **Step time** (native, 4 threads / browser; medians, machine otherwise quiet where stated):

| Scene | Step | Line |
| --- | --- | --- |
| Mixed pad of 16 hoppers and rovers with wreckage (S2 at 16, B3) | 9.2 ms / 8.9 ms (2026-12-10; the native number follows the machine's 4-thread scaling: the same code read 6.3 to 6.6 ms on 2026-12-03) | 6.0 / 8.3: **missed** |
| 32 of them | 14.0 ms native | 16.6: met |
| 64 of them | 35.9 / 41.1 ms | stated, not promised |
| 16 unit rovers on wheel units | 1.8 / 3.5 ms | 6.0 / 8.3: met |
| 64 craft asleep on standard legs | 3.2 / 7 ms | stated (the 1.0 / 2.0 line was missed) |
| 4 towers with boosters | 2.8 ms native | 8.3: met |

60 Hz is not promised above 16 awake craft. Hoppers on compact legs do not fall asleep. There are no GPU browser numbers.

## Game events

Added in package 0.5.0 (Plan 024, ABI 40). After each `world.step()`, `events.pull()` reads that step's events and calls the listeners added with `events.on(kind, fn, { vessel, minSize })`. Reading events never changes the world or its hash. The [events guide](/docs/guides/events.md) covers every kind, the reused event object, the ring and the cost. `src/examples/game-fx.ts` is a sound and effects example to copy; it is not part of the package.

## Parts from CAD: the contract, custom parts and the conformance check

Added in Plan 018 (phases 18.2, 18.5 and 18.6). A consuming game draws its parts in a CAD program and must be sure the drawing and the physics describe the same part. ribcage states what each part promises as data (its **contract**). The game checks its CAD export against that contract, and the result is a list of named differences, not a guess. Seen on the Parts page (`web/parts.html`), views "Part contract", "Custom part" and "Consumer recipe".

### The contract

`generatePart(spec)` takes a craft-file part spec and returns `{ part, contract }`. The contract (`PartContract`) holds:

- **`params`**: every craft-file field of the type, as a `ParamDecl` with its unit, meaning and limits. `paramProblem(decl, value)` says why a value is refused, or returns `null`.
- **`values`**: the values the part was built from.
- **`datums`**: the frames the CAD side must match, each with an `id`, a `kind`, an `origin` (metres), a unit `axis` and a `size`:

  | Kind | Origin | Axis | Size |
  | --- | --- | --- | --- |
  | `ring` | ring centre | out of the part | radius, m |
  | `patch` (a mount face) | face centre | outward normal, away from the centre of mass | diagonal, m |
  | `axle` | first axle node | along the axle | length, m |
  | `wheel` | axle midpoint | along the axle | rolling radius, m |
  | `thrust` | tail | tail to head | maximum thrust, N |

- **`mass`** (kg) and **`centreOfMass`** (m).
- **`contacts`**: which nodes touch the ground and how.
- **`budget`**: substeps, mass ratio and gaps, the same numbers the generator refuses on.

The contract is worked out from the part a generator already returns, so reading it never changes a part, a compiled byte or a hash. Every one of the 18 generators returns one, and `test/part-contract.test.ts` pins each type.

### A part given as data (`custom`)

A one-off that no generator draws, such as a grid fin, goes in a craft file (version 4) as `type: "custom"`. Its params (`CustomParams`) hold:

- named `points` with their mass;
- `members` between points, each with a section area and a material;
- `rings` and `patches` (mount faces) by point id, with segment flags;
- `aero` elements (`station`, `strip` or `plate`) by point id.

`customPart(params)` builds the same `Part` a generator returns, so it compiles through the same path with no ABI or layout change.

The loader refuses what a generator would refuse, and names the reason:

- an unknown or unused point, or an unknown field;
- a mass ratio above 10 inside the part, or more than 24 substeps;
- a gap of 0.1 m or more;
- a patch that is not flat, or a ring whose points are not evenly spaced round it.

`gridFinParams()` and `gridFinRocket(hopper)` are the worked example: 28 points, 104 members and 196 kg, welded four times to a hopper's tank. It flies on the Parts page and in `test/custom-part.test.ts`. The fixture is `test/fixtures/grid-fin-rocket.craft.json`.

### The conformance recipe

The check reads only the contract, never a part's nodes or its generator, so a game can run it on its own CAD build of any part:

1. **Write the CAD sheet.** `contractToCad(contract)` returns every parameter with its unit and meaning, plus every datum in CAD units. This is what the CAD program draws to. `src/parts/conformance.ts` is the example converter. A game's own converter (to its CAD program's parameter file) lives in the game's repository and must read only this contract.
2. **Export from CAD.** The CAD program exports its datums as a `CadPart`: the frames of its rings, mount faces, axles, wheels and thrust lines, with the same ids. Add its mass and centre of mass if it computes them.
3. **Check.** `checkConformance(contract, cad, tolerance?)` brings the export back to ribcage's frame and compares it datum by datum. It returns `{ ok, checked, issues }`, where each issue names a datum, a kind (`missing`, `extra`, `kind`, `origin`, `axis`, `size`, `mass` or `centre of mass`) and how far off it is. Every difference is listed, not only the first. Run it in the game's tests for every part it ships.

The two frames:

- **ribcage**: metres, Y up, right handed.
- **CAD**: millimetres, Z up, right handed.
- **Converting**: a CAD point `(x, y, z)` is the ribcage point `(x, z, −y) / 1000`. `toCad` and `fromCad` do it.
- **Sizes**: a datum's size is in millimetres on the CAD side, except a thrust, which stays in newtons.

`DEFAULT_TOLERANCE` is 0.1 mm in position, 0.1° in angle and 0.1 % in size and mass. Pass a looser `Tolerance` for a CAD bake that rounds.

`exampleExports(contract)` gives two exports to try the check on:

- **matching**: conforms.
- **mismatched**: one ring moved 3 mm, one face or thrust axis turned 2°, one datum dropped and a stray one added.

On a tank, the mismatched export reports exactly those four differences.

### Adding a part family

| Step | ribcage does | The consuming game does |
| --- | --- | --- |
| 1. Shape | A generator in `src/parts/` (or a `custom` part in a craft file), within the part budget | Decides the part is needed and what it must do |
| 2. Fields | Declares every craft-file field in `contract.ts` with its unit, meaning and limits (an undeclared field throws) | Picks values inside those limits |
| 3. Datums | Names its rings, mount faces, axles, wheels and thrust lines so they come out as datums | Draws the CAD model from `contractToCad`'s sheet, with the same datum ids |
| 4. Tests | Pins the type's compiled bytes and contract in `test/part-contract.test.ts`; existing hashes unchanged | Runs `checkConformance` against its CAD export in its own tests, for the defaults and the limits |
| 5. Seen | A view or example on the Parts page | Its own build of the part in game |

### Aero maths (shared, not a model)

ribcage does not ship an aerodynamic model a game must copy. It ships the formulas the core uses, so a CAD or game tool can predict what the core will do. All of them are in `core/src/aero.rs`.

When a game sets the atmosphere with `batch.setAir(...)`, use `compileCraft(batch, craft, { aero: 'world' })` or the same option on `compileRover`. This adds aerodynamic surfaces and leaves the world's density, wind and sound speed alone. The legacy `aero: true` also sets still Earth air for existing recordings. Omitting `aero` or passing `false` on these two compilers skips the surfaces, including their underwater drag. Hull buoyancy has its own switch.

For breakable aircraft use `compileCraft(batch, craft, { aero: true, requireConnectedAero: true })` with segments or collision enabled so the world tracks splits. Starting on the step after a split, a station, strip or plate spanning different vessels contributes no air or water drag, lift or flight-latch pressure. The test includes frame-only nodes. An intact surface on a detached wing still works. The host must release pilot commands to disconnected devices separately. The option defaults off to preserve existing recordings. Low-level callers can set the sixth slot of `addAeroElement` to 1 (zero-pad a plate).

- **Wing strips (lifting line).** A wing is cut into strips. Each strip uses the whole wing's aspect ratio `A = 2 span² / S` (the root is a reflection plane; `src/parts/wing.ts`).
  - Lift slope: `a = 2πA / (2 + √(4 + A²β²))`.
  - Attached flow: `C_L = aα`; induced drag `C_L² / (π e A)` with `e = 0.8`.
  - Stall: the strip blends to a flat plate (`C_L = 2 sin α cos α`, `C_D = 2 sin² α`) between 14° and 24°.
  - Sweep: only the chordwise part of the flow makes lift; the spanwise part adds friction.
- **Mach curves.** Prandtl–Glauert `β = √(1 − M²)` with `M` held at 0.7. Elements above Mach 0.85 are counted, so a game can see when a flight leaves the model's range.
- **Body stations.** Axial drag uses the axial dynamic pressure. The normal force is slender-body lift plus crossflow drag (`A_b sin 2α cos(α/2) + η C_dc A_p sin² α`). A grid fin is a body station with `C_A = 0.6`.
- **Plates** (airbrakes): `C_N = 1.2 sin α (1 + 0.67 cos α)`, scaled by the deploy fraction.
- **Per-planet air.** `CMD_SET_AIR` sets the sea-level density `ρ0`, the scale height `H`, the wind and the speed of sound. Density is `ρ0 · exp(−h / H)`, computed with the core's own `exp`, so it gives the same answer on every platform. The defaults are Earth's (1.225 kg/m³, 8,500 m, 340 m/s). A game sets one air per planet; on a round planet, height is measured as the [round-planets brief](/docs/research/round-planets-design-brief.md) states.

## Local planet terrain

After `setPlanet` and `setPlanetGround`, call
`batch.setPlanetMesh({ id, revision, anchorM, positions, indices, material: 0 })`.
The anchor is an xyz tuple in metres from the planet centre in simulation axes. Positions are
xyz offsets from that anchor. Indices are triangle triples. Rebasing leaves the mesh untouched.
Send each complete batch between steps. Inspect `results[header]` for 1 or `REJECTED`.

Use small, single-valued radial terrain windows, with matching vertices and diagonals across
handoffs. Keep the previous window loaded until its replacement succeeds. The greatest revision
wins overlaps, then the lowest id, then the first triangle. Replacing an id requires a strictly
newer revision. `removePlanetMesh(id, revision)` removes only that live version. Discard late
loads on the host after eviction. The original fine patch, face grid or sphere supplies uncovered
ground. Stream far enough ahead to avoid driving off a raised window. Triangle terrain is static
and does not take dents. For multiple levels, use the [3D ground replacement](#3d-ground-replacement).

Limits per world are 32 windows, each with 3–8,192 vertices and 1–16,384 triangles. Use unsigned
32-bit ids and revisions and one surface row (0–7) per window. The spatial index rejects oversized
windows or excessive bin overlap. A 25 × 25 vertex window takes 890 command records (56,960 bytes).
Upload only when the window changes. The mesh and its lookup are reused on every step.

## 3D ground replacement

Use one bounded, static triangle mesh for a tunnel, bridge or overhang in a direct
`World`. Set flat terrain or a planet and its ground first. Outside the box, existing
ground still supplies contacts. Inside it you own the floor, walls, underside and top.
Empty indices cut out the box. Match the approach to surrounding ground and give the
box room above and below every passage. Keep the player's path away from open edges.

```ts
// Two levels at the origin, without side walls. Wind faces toward free space.
// Here the floor and top face up. The underside faces down.
world.setTerrainMesh({
  anchorM: [0, 0, 0], minM: [-5, -4, -5], maxM: [5, 6, 5],
  positions: [-2, -1, -2,  0, -1, 2,  2, -1, -2,
              -2,  2, -2,  0,  2, 2,  2,  2, -2,
              -2,  3, -2,  0,  3, 2,  2,  3, -2],
  indices: [0, 1, 2, 3, 5, 4, 6, 7, 8],
});
const floor = world.core.groundSample(world.host, 0, 0, 0).height; // -1
world.setTerrainMesh(null); // restore ordinary ground
```

- `TerrainMesh` uses metres. The anchor is a world point on a flat map or an offset
  from the planet centre. Positions and box corners are offsets from the anchor
  in simulation axes. Rotate local patches into those axes before submitting.
  Indices are triples in stable order. Supply at most 16,384 nondegenerate triangles
  within finite bounds. Welded coplanar edges require exactly matching endpoints.
- `world.prepareTerrainMesh(mesh)` validates and builds synchronously, returning a
  single-use ticket local to that world. Call it during loading or in the physics
  host when it has time. Only the newest successful preparation can activate.
  `world.activateTerrainMesh(ticket)` exchanges the collider between steps. Publish
  the corresponding draw geometry after success. Rebase, ground reset, clearing
  and loading a save invalidate tickets. A failed build leaves the live tree alone.
- `groundSample` returns the first upward-facing hit below the query along local down.
  A void returns NaNs. The height is absolute on flat maps and relative to the
  reference radius on planets. The regular procedural height helpers remain unchanged.
- Use matching JS, workers and Wasm from the same build. World saves include active
  triangles but omit pending work. For deterministic replay, save the geometry and
  the tick of each activation in your game. Direct host calls are outside command
  recordings and the stock simulation client. Keep the old mesh live during generation.
- Faces use rock. Ground waves still affect ordinary ground. The replacement mesh
  stays static. A swap conservatively wakes parked objects. Holes, fills and damage
  require a replacement mesh. The caller owns material depth and structural failure.
  This API does not change fluid, crater or terrain-generation sampling.

## Rivers and floods

`FlowWater` runs virtual-pipe water over a 128 by 128 grid of one-metre cells, apart from the node-beam
world. Compile `flow_water.wasm` once and give each square its own instance:

```ts
const river = new FlowWater(await WebAssembly.compileStreaming(fetch(url)), bed, { seaLevel: 0 });
river.fill(0);               // the sea, up to its level
river.addSource([cell], 12); // a spring, cubic metres a second
river.tick();                // every second 60 Hz step
const { depth, surface, vx, vz } = river.sample(x, z);
```

The host turns samples into pushes with `addForce`. The core's own sea (`setWater`) knows nothing of
the river, so use one or the other at any one place.

**Lava** is the same grid with a thicker liquid: `new FlowWater(module, bed, { lava: RUNNY_LAVA })`, or
`THICK_LAVA`. A source is the vent, and `setSource(index, 0)` shuts it. It only flows: no heat, cooling,
setting or mixing, and each instance holds one liquid.

## Planetary storms

The game supplies a planet, dated climate snapshots and a clock. Ribcage computes
the moving eyes, wind, density, pressure and aerodynamic loads. The game draws
the clouds and owns their appearance. No renderer is needed to query a forecast.

```ts
import { RegionalAir, stormTimeline, type World } from '@daxur-studios/ribcage';

// A world with its planet centred on the origin. One active patch on
// the equator, 100 m above the reference radius.
export function weather(world: World) {
  const radiusM = 70_000_000;
  const centre = [0, radiusM + 100, 0] as const;
  const field = stormTimeline([0, 0, 0], [{
    tick: 0,
    column: { radiusM, gravityMS2: 25, pressurePa: 100000, gasConstant: 3600,
      gamma: 1.4, layers: [[-60000, 345], [0, 160], [50000, 120], [300000, 130]] },
    sites: [{ centre, radiusM: 500 }],
    storms: [{ latitude: 0, longitude: 0, drift: 0.0000013, radius: 0.24,
      swirlMS: 150, riseMS: 42 }],
  }]);
  const air = new RegionalAir(world);
  return {
    air, field,
    advance(until = air.tick + 1) {
      air.warpLocal(until, field); // one physics step, possibly after a quiet interval
      return field.frameAtTick(air.tick - 1); // last applied date
    },
  };
}
```

- Use `advance()` in place of `world.step()`. Read events after each call.
  For parked time warp, pass the next external event's exclusive 60 Hz tick.
  Keep calling until that date or an event needs attention. Save `air.save()`
  with the game's climate history and restore with `air.load()` on the same build.
- Each revision replaces all tracks, sites and column data. Start at tick
  zero, then use increasing integer ticks. Longitudes and site centres are
  poses at the start of each revision. Angles are radians, drift is eastward
  radians/s. `field.frameAtTick(tick)` can seek without advancing physics.
- Upload each eye's `[x, y, z, chord]` from `frame.eyes`. The first three
  values are a unit direction. The last is the straight-line distance to the
  edge on the unit sphere. `frame.wind(direction, clearanceM, altitudeM)`
  returns background m/s in the same planet-fixed axes, +Y north, +Z at zero
  longitude and +X east there. Sample each cloud layer at its own height.
- `frame.sample([x, y, z])` takes an offset from the planet centre in Ribcage
  metres (+X east, +Y at zero longitude, -Z north) and returns air in those
  axes. The last layer starts vacuum. Supply a deeper column before crossing
  below the first layer. For other climates use `planetAir(column)` with a
  game-supplied wind function.
- The background covers the planet. Physics samples up to 32 world-space
  balls per step, each at its centre, in priority order with optional edge
  blending. Keep sites around live craft. Outside those balls the world's
  air applies. Use `world.windAt` for the resolved local wind including
  native gusts. Avoid applying the jet twice. This driver is single-host
  and excludes moving frames, heat and fire.

## Cables

`addCable(batch, base, from, to, cableSpec('nylon', 0.03), { segments: 12 })` strings a cable
between two nodes that exist. It is made of rope beams, so it pulls and never pushes, goes slack,
stretches and snaps. `base` holds the world's node, beam and aero element counts before the call,
and the returned `next` holds them after it.

Each length also carries the drag of a round line. Wind, gusts, storms, engine streams, moving water
and blasts therefore all push it, square to the line and not along it. Keep the default air or send `setAir`. Nothing
blows in a world without air. A cable built from bare `addBeam` and `setBeamRope` calls has no
thickness, so the wind misses it.

- **Material.** Steel is heavy and barely stretches. Nylon stretches a fifth of its length before it
  snaps, so it takes up a jerk. HMPE is nearly as strong as steel at an eighth of the weight. The
  numbers are typical, not one maker's. Pass your own `CableSpec` for anything else.
- **Shape.** `slack` below 1 pulls it tight and above 1 lets it hang. Sideways bow grows with the
  square of the length and of the wind speed, and falls with tension.
- **Segments.** Each length feels the wind at its own middle. A jet narrower than a length can slip
  between two of them.
- **Accuracy.** Bow and sag match `w L² / 8 T` within 3% for nylon. Steel and HMPE hang and bow about
  10% further at 20 segments and 22% at 40, because the solver leaves a light, stiff chain short of
  its full pull. Prefer fewer segments on a stiff cable.
- **Or a tow line.** `new Cable(world, node, [nodes], { strengthN })` hooks on, reels and lets go
  while the world runs. It is straight and weightless, and wind misses it. Use it for a short tow,
  winch or grapple, and `addCable` for anything that should hang, sway or touch.
- **Or a tow line that bends.** `new BendingCable(world, node, [nodes], { strengthN })` is used like
  `Cable`, but it is a chain that sags, lies on the ground and goes over and round things. Call `tick(metres)`
  once a step, also when not reeling, and draw it along `path`. It passes through the two things it
  joins, and wind misses it.
- **Struts.** A strut is an ordinary beam (`member` gives its numbers). `addLineDrag` gives one the
  same drag.

## Spatial wind

Set the atmosphere once with `setAir` or keep the defaults. Compile each craft with
`aero: 'world'` to keep that atmosphere. Three independently optional sources add
to the uniform velocity. Send commands when settings change. The world saves
them and advances the gust phase on its own 60 Hz clock.

```ts
const weather = new CommandBatch();
weather.setWeather({ east: 4, north: -3, shear: 0.5, gust: 0.3, seed: 173 });
weather.setThermal({ base: [8, 0, 0], radius: 60, rise: 7 });
world.apply(weather);
const ambient = world.windAt(8, 50, 0);
world.step();
const relative = world.aero().flow;
```

`windAt(x,y,z)` returns ambient xyz velocity in m/s for the upcoming step.
The worker read is `client.read('windAt', x, y, z)`. Each active dry element
uses its weighted position. Its reported flow subtracts its own velocity.
Read local density in kg/m³ with `world.airDensityAt(x,y,z)`. The atmosphere
sets sound speed. Vacuum gives no force.

East is +X and north is −Z on flat ground. On a planet they follow the tangent
plane with a smooth reduction near the poles. Shear adds a fraction of the
horizontal speed by 100 m. Gust is the fractional amplitude of an eight-second
travelling wave with 1,024 phase offsets. The column follows up at its base
and uses half its radius for the rising core and half for sink. Lift ramps up
over 10 m and fades from 100 to 180 m above the base. A negative rise reverses it.
Use `setWeather(null)` and `setThermal(null)` to remove the respective sources.

`batch.setVortex({ base: [-43, 0, 0], radius: 28, speed: 78, east: 10 })`
starts a local tornado on the command tick. It adds swirl, inward flow and lift
to all three sources above. Radius is the outer edge in metres (0.1 to 100,000,
rounded to millimetres). Peak swirl speed is 0 to 500 m/s at two sevenths of
the radius. The column fades between six and twelve radii from the base along
its axis. East and north default to zero and accept ±500 m/s each. On flat
ground the centre travels in a straight line. On a planet the initial heading
defines a great circle at the base's distance from the centre. Speed and
footprint use arc metres at that radius. Lift is radial at the receiver. A
base at the planet centre has no track. The maximum effective storm radius
on a curved surface is half a circumference. This replaces the old tangent
path on planets. Recheck existing planetary storm recordings on this build.
Use `setVortex(null)` to clear it.

`batch.setStream(thruster, { radius: 4, reach: 6, craft: { first: 0, count: 80 } })`
makes that thruster blow, for a rotor, a propeller or a fan. Send it once. The core
reads the delivered thrust each step, so the wind follows the throttle and stops with
it. It is a column against the push, `reach` radii long, that spreads along ground
within four radii. It adds to the sources above for every element and for `windAt`,
leaving out the craft's own nodes. Parked craft it can push wake. It is not blocked by
what stands in it, and there is none in vacuum. Give people, boxes and debris drag
with `addAeroElement(4, [dragArea])` and one node, and all wind pushes them. Building shelter in the
harbour is applied by the host after sampling and is local to that scene.

With parking enabled, editing weather checks parked aerodynamic elements
and queues `WAKE_WIND` for affected groups using a 1 Pa load estimate.
Strong gusts can keep a group active through a lull. Fully parked elements
skip wind sampling and report zero aerodynamic flow and force while weather
is enabled. Use `windAt` for ambient conditions there. The pressure threshold
is a gameplay approximation independent of mass, friction and sail area.
For a moving vortex the core forecasts the first tick interval touching each
parked load point, using a conservative peak pressure bound. It rebuilds that
schedule after weather edits, rebasing, loading or a new rest. A crossing
between samples can wake a group. Forces still use the start of each tick,
so a narrow vortex can pass between samples without delivering an impulse.

### Wind on the inside of a cylinder

Pass the same motion to the probe and the single-host step. Install the weather once
as above. Each aerodynamic element samples the field in its current patch.

```ts
const motion = {
  pivot: [0, 500, 0], omega: [0, 0, -0.14], alpha: [0, 0, 0], residual: [0, 0, 0],
  cylinder: { axis: 'z', radius: 500, bearing: 0 },
} as const;
const localWind = world.windAt(0, 50, 0, motion);
const density = world.airDensityAt(0, 50, 0, motion);
world.stepInFrame(motion);
```

The pivot is on the spin axis. Bearing measures the patch's local down ray
from a fixed wall origin in radians, right-handed about positive X or Z.
Update it when rotating the local basis. A thermal or vortex base is now [east arc
metres at the reference radius, inward height, axial metres from pivot].
East follows increasing bearing, north follows the negative axis. The core
wraps distances and fits whole gust wavelengths around the wall. Spatial
wind fades over the last 0.1% of radius at the axis. Uniform setAir wind
remains in solver axes. Storms can cross the seam repeatedly while moving
along the axis. Nonzero scale height now uses height from the wall for loads,
flight detection, cooling, fires and parked pressure checks. Use zero scale
height for constant density. This is a gameplay profile for a rotating habitat.

Changing the patch or frame motion wakes rests. Editing only the weather
checks individual parked loads. Keep the previous motion with `saveInFrame()`
and `loadInFrame(saved)`, especially when editing weather before resuming.
Native hosts call `restore_air_wall` after loading. Supply motion every step.
Use a matching single-host Wasm build. Planet gravity and worker stepping
are excluded in these frames.

### Wind on the outside of a cylinder

Set `cylinder.side` to `'outside'` to measure height and lift away from the
axis. The default is `'inside'`. Bearing and axial coordinates stay the same.
This option controls air only. Set frame motion and local gravity separately.
The engine does not add attraction to the exterior, ground contacts or an
outer sea. Try the [curved air comparison](../../web/curved-air.html).

### Water inside a spinning cylinder

Call `batch.setWater(0, 1000)` for fresh water at the reference radius. A
positive level moves the surface inward. Use the same motion as for wind.
Supply steady, nonzero spin about the declared axis, zero residual and
zero angular acceleration. The cylinder excludes waves and planet gravity.
Use the matching Wasm and the single-host step.

```ts
// Every second physics tick, integrate a uniform open reach at 30 Hz.
// A pump maintains 8 cm of head per metre with equal inflow and outflow.
speed = core.riverSpeed(speed, 0.08, 2, 9.8);
const wet = { ...motion, cylinder: { ...motion.cylinder,
  current: { east: speed, axial: 0, halfWidth: 8 } } };
const sample = world.cylinderWaterAt(x, y, z, wet);
world.stepInFrame(wet);
```

Speed is in m/s. Store it alongside the frame when saving. Without a
current the water co-rotates. The optional half width in metres tapers
flow over the outer quarter of each bank. The channel passes through
bearing zero at axial zero. Oblique channels are local to the patch
within half a turn of this origin. This is a single virtual pipe face
with maintained depth, without a varying bed, erosion or feedback from
the boat. Hosts may supply speeds from another reach instead.

The probe returns signed depth (positive underwater), inward normal
and fluid velocity in solver axes. The flat water reader does not know
the frame. Closed compartments use tangent planes at their centroids
and surface gravity equal to angular speed squared times water radius.
Keep compartments short compared with the radius. Use wetted aero
elements to couple the hull to the flow. No extra force or spin speed
should be added. Terrain contacts and shore limits belong to the host.

## Heat

Parts can have a temperature. Heat spreads along beams, leaves through the skin into air, sky and
water, and takes strength away as a beam warms: it sags under its load, then breaks or melts. A
world that never sends a heat command pays nothing and keeps its hashes.

```ts
const b = new CommandBatch();
compileCraft(b, craft, { segments: true });
heatMaterials(b); // once per world: steel, aluminium and carbon
compileHeat(b, craft); // per craft; pass firstNode and firstBeam for later ones
b.setHeat({ air: 737, exchange: 100 }); // a Venus-like surface
b.setHeatPower(engineNode, 20_000); // watts, until sent again
world.apply(b);
world.step();
const kelvin = world.temperatures(); // per node
const left = world.beamStrengths(); // per beam, 1 cold to 0 melted
```

Heat moves ten times a second. `setHeat` is the weather parts cool into; send it when that changes.
The air's share falls with its density, and the sky fades to 288 K as the air thins, so a craft in
space cools by glowing alone. Nodes under water lose heat about eighty times faster than in still
air. `setHeat(null)` pauses everything where it is. `setTemperature` sets a node outright.

A beam's share of strength scales its yield strain, or its break strain when it never yields. Steel
and aluminium get it back on cooling; carbon does not (`keepsLoss`). At a share of 0 the beam melts:
`EVENT_MELTED` (`value` in kelvin), then its `EVENT_BREAK`. Parked and sleeping craft cost only
their hot nodes, and wake (`WAKE_HEAT`) when a loaded beam nears failing. Joints between parts are
not weakened by heat yet. The material tables are draft numbers.

Hot steel and aluminium crumple before they part: a beam may change length by up to 35% more than a
cold one, in step with the strength it has lost. The new length is permanent, so a part crushed hot
keeps its shape when it cools, and cools without snapping.

```ts
const strain = world.beamStrains(); // per beam, length change over built length; negative is squashed
```

The simulation's beams stay straight. To show a squashed beam as bent, draw its built length as a
curve between its two nodes: for length `L` now and `B` built, a half sine wave of height
`(2 / π) * sqrt(L * (B - L))` is close. `web/stage3d.ts` does this with eight short cylinders. The
game picks the look; collisions still use the straight line.

Once a beam melts, the nodes at its ends shrink to a collision radius of at most 0.1 m. A node whose
beams have all broken, at least one of them below half strength, stops touching craft but still lands
on the ground. Otherwise wreckage would rest on balls that nothing draws.

## Surface loads and erosion

Exhaust, rotor wash or anything else that pushes on the ground goes in as surface loads (Plan 030).
A surface load presses soft ground down (compaction) and scours loose material away (erosion). The
core reports the eroded material per 1 m tile, so the game can spawn debris, and it can put a landing
site back later bit for bit.

**Units and frames.** Positions are in the simulation's world frame, which is the game's active
physics frame after any rebase. Units are metres, newtons, kilograms, seconds and pascals. The
force is the force the gas puts on the ground, as a world-frame vector. The core splits it against
its own dented ground normal:
- the normal part compacts the ground, by the wheels' bearing law;
- the tangential part, plus `pressureShare` times the pressure, scours it.

**One step.** A load lasts one step, like `addForce`, so send it again every step it acts. Within a
step, loads are summed in whole millipascals before any threshold. Any order or split of the same
loads therefore gives the same bits. The radius is rounded to whole millimetres. A radius outside
1 mm to 1 km is rejected, and so is a number that is not finite.

**Where it acts.** Loads act on the patch: the flat deform grid (`setDeformGrid`) or the planet's
fine patch (`setPlanetPatch`). The patch is 128 by 128 vertices, `i + 128 j`, 0.25 m apart on the
flat grid. Off the patch a load does nothing.

Some ground never changes:
- **Rock:** row 0, with no erosion row.
- **Pads:** a pad is a row of stiffness or max depth zero. Neither a pad cell nor a vertex
  touching one moves, and a pad keeps its share of a load to itself.

A row erodes only once `setErosion` or `setErosionRow` gives it a loose depth above zero. Each
vertex loses at most that depth in all, and at most 1 cm a step.

**Heights and saves.** Once a world sends any of commands 82 to 85, every patch height is
`base − removed − compaction`. `World.save()` keeps the loads' effects, the depths and the last
step's erosion table.

**What each side owns.** The game owns:
- how the exhaust is split into loads, and shielding;
- which debris to spawn and how fast;
- gameplay damage and visuals;
- keeping sites it may return to.

Ribcage owns ground deformation, what was removed, the restore commands, and contact with the ground
and with the debris nodes.

**Reading a step.** After `world.step()`, three things report what changed:
- `world.erosion()` is that step's table: one `ErosionRow` per tile and material, in tile order (`tileJ`, then `tileI`, then material) whatever the order of the loads. Each row has the mass (kg), the volume (m³), a `point` on the new surface where debris starts, and a unit `throw` direction. `throw` is all zero when the tangential stress cancels; throw that row radially. The table is empty when nothing eroded. A 128 by 128 patch has at most 1,024 tiles.
- `world.groundChanged()` gives the rectangle of patch vertices that moved (wheels and feet too), or null. Redraw only that part.
- Event 29 (`EVENT_GROUND_CHANGED`, `ground-changed`) fires once for such a step, on a world that has sent a load. Its `index` is the row count, and its `value` and `size` are the kilograms. A step that only compacted has `index` 0.

**Debit once, spawn a bounded share.** Each step's table describes that step only and is never
repeated. Adding its mass to a site's ledger therefore debits the site exactly once. The ground has
already gone down, so do not lower it again.

Spawn debris as ordinary nodes, from a bounded number of rows a step. Send the remaining mass to
visual dust or drop it. Debris is the game's: it never lands back on the patch as ground.

**Leaving and coming back.** Before moving the patch away from a site, keep `world.groundPatch()`.
To come back:
1. Place the patch at the same corner: `setDeformGrid(site.corner0, site.corner1)` on the flat
   grid, or `setPlanetPatch(site.face, site.corner0, site.corner1, site.spacing)` on a planet. Use
   the same surface cells.
2. In the same step, call `world.restorePatch(site)`. It returns the number of rejected records.
   A record is rejected for a depth past its material's limit, or when no patch is placed.
   With 0 rejected, the heights, depths and hash come back bit for bit.

Re-anchoring the planet patch with `carry` keeps the eroded depth across a face seam.

**Cost.** The ground pass costs per vertex a load covers, against a budget of 0.5 ms a physics step.
Measured in WebAssembly (0.19.4) with each engine's plume of radius R sent as 12 equal-area samples of
radius R/√12: at R 4.2 m (a vacuum plume at hover), 4 engines (48 loads) cost about 0.24 ms a step, 6
engines about 0.36 ms and 36 engines (432 loads) about 1.7 ms; at R 2.07 m, 0.09, 0.13 and 0.83 ms.
Results do not depend on the order of the loads, and no sample count is capped.

**Presets.** `EROSION_PRESETS` are tuned (0.19.2) so a lander-sized descent and launch remove stated
amounts: regolith about 1 t and 3 cm over a 20 s descent from 10 m, sand somewhat more, snow the deepest,
soil, gravel and mud kilograms to tens of kilograms, the pad nothing. The bands and sources are in
[Plan 030's engineering record](/docs/engineering-records/030_surface_loads_and_erosion.md).

The sample below sets up two rows, sends the loads and reads the table each step, spawns bounded
debris, and keeps and restores a site. The packed-package test type-checks it against the
shipped declarations.

```ts
import { CommandBatch, EROSION_PRESETS, setErosionRow, STEP_SECONDS, type World, type ErosionRow, type GroundPatch } from '@daxur-studios/ribcage';

// The game's own pieces: its exhaust sampling, its site ledger and its ground mesh.
type Vec = { x: number; y: number; z: number };
declare const world: World;
declare function exhaustSamples(): { centre: Vec; force: Vec; radius: number }[];
declare function debitSite(kg: number): void;
declare function redrawGround(rect: { i0: number; j0: number; i1: number; j1: number }): void;

// Once: row 1 is regolith that ruts and erodes; row 2 is a pad that never moves (max depth 0).
const setup = new CommandBatch();
setup.setSurface(1, 5.0e6, 2.0e4, 0.6, 50e3, 0.3);
setErosionRow(setup, 1, EROSION_PRESETS.regolith);
setup.setSurface(2, 5.0e7, 1.0e5, 0.8, 1e7, 0);
setErosionRow(setup, 2, EROSION_PRESETS.pad);
if (world.apply(setup).rejected !== 0) throw new Error('ground rows rejected');

const MAX_DEBRIS = 8; // nodes a step, at most
const MIN_KG = 0.5; // smaller rows stay dust
const LAUNCH = 6; // m/s, the game's choice

function tick(): void {
  const loads = new CommandBatch();
  for (const s of exhaustSamples()) loads.surfaceLoad(s.centre, s.force, s.radius);
  world.apply(loads);
  world.step();

  const rows = world.erosion();
  debitSite(rows.reduce((kg, r) => kg + r.mass, 0)); // the table never repeats: once per step
  // The heaviest rows; ties keep the table's fixed order, so the pick is deterministic.
  const picks = rows.filter((r) => r.mass >= MIN_KG).sort((a, b) => b.mass - a.mass).slice(0, MAX_DEBRIS);
  spawnDebris(picks);

  const moved = world.groundChanged();
  if (moved) redrawGround(moved);
}

function spawnDebris(picks: ErosionRow[]): void {
  if (picks.length === 0) return;
  const add = new CommandBatch();
  const slots = picks.map((r) => add.addNode(r.point.x, r.point.y + 0.1, r.point.z, 1 / r.mass, 0.08));
  const made = world.apply(add);
  // Along the throw, lifted 45° off the ground; a zero throw (valid) goes straight up here, and the
  // game may pick a radial direction instead.
  const kick = new CommandBatch();
  picks.forEach((r, k) => {
    const t = r.throw;
    const len = Math.hypot(t.x, t.y + 1, t.z);
    const f = (r.mass * LAUNCH) / STEP_SECONDS; // one step of this force gives the launch speed
    kick.addForce(made.results[slots[k]!]!, (t.x / len) * f, ((t.y + 1) / len) * f, (t.z / len) * f);
  });
  world.apply(kick);
}

// Leaving a site, then coming back to the same corner on the flat grid.
function keepSite(): GroundPatch | null {
  return world.groundPatch();
}
function restoreSite(site: GroundPatch): void {
  const place = new CommandBatch();
  place.setDeformGrid(site.corner0, site.corner1);
  world.apply(place);
  if (world.restorePatch(site) !== 0) throw new Error('site did not fit this ground');
}
```

## Versions and the ABI

The core and the TypeScript loader share an ABI number, `ABI_VERSION`. `Core.load` refuses a wasm whose ABI differs, so a game must ship the wasm from the same package as the code.

- **An ABI change bumps the package version.** While the package is 0.x, that is the minor number (0.4 to 0.5). The table below gets a row, and `test/package-version.test.ts` fails until it does.
- **An event kind never changes meaning.** Kinds 1 to 15 keep their number, their `index` and their `value` as the [event inventory](/docs/research/event-inventory.md) states. A new event gets a new number; 16 to 18 are reserved for Plans 021 and 022; 19 is a character falling (Plan 028). `EventStream` keeps a record of a kind it does not know, with no extras, so an older game still runs on a newer core's events. The packed-package test pins the numbers and names.
- **Hashes may change with a minor version.** A change to the physics moves the hash of a recording; the release notes say which reference hashes moved. A patch version never moves a hash.
- **Anything not listed on this page is internal** and may change in any version.

| Package | ABI | What changed for a consumer |
| --- | --- | --- |
| 0.5.0 | 40 | Game events: impact, splash and contact-ended events in the core, `EventStream` and the events guide (Plan 024). Earlier versions predate this table. |
| 0.6.0 | 41 | World save: `World.save()` and `World.load(bytes)` (and `saveWorld`/`loadWorld` on the simulation client) save and restore the whole core state; a save loads only into a build of the same ABI (Plan 024). No hash or recording changes. |
| 0.7.0 | 42 | Characters: `CMD_ADD_CHARACTER`, `CMD_SET_CHARACTER_MOVE`, `CMD_SET_CHARACTER_ASSIST`, the balance assist and event 19, a character fell (Plan 028). Hashed only once a character exists, so older recordings replay unchanged. |
| 0.8.0 | 43 | Fuel `addTank`, `addTankNodes`, `addFeed` and `setFuel` on the command batch; a fed thruster burns its tanks in order, its tank nodes get lighter, and it flames out (event 16, `EVENT_FLAMEOUT`) when they run dry; `Core.tankFuel` reads the levels (Plan 021). Worlds without tanks hash as before; recordings only had their ABI field moved. |
| 0.9.0 | 44 | Characters and fuel together: ABI 42 (characters) and 43 (fuel) merged; no command, record or hash changes of their own. Recordings only had their ABI field moved. |
| 0.10.0 | 45 | Decouplers: `fireDecoupler` on the command batch breaks a break group and pushes its two sides apart by a stated impulse, with no momentum added; event 17, `EVENT_STAGED` (Plan 021). Worlds that never fire hash as before; recordings only had their ABI field moved. |
| 0.11.0 | 46 | Orbital speeds: the movement clamp measures from each island's mean velocity, so a craft coasts at kilometres per second; `setMaxSpeed` on the command batch sets the limit (default 1000 m/s). An island with a pinned node clamps as before; committed recordings replay to the same hashes (Plan 025, 25.3a). |
| 0.12.0 | 47 | Packing for rails: `packVessel` freezes a vessel out of the solve and the contact search and lists its mass, centre, velocity, spin and inertia (`Core.packed`); the game moves that state on its own path, then `setMove` plus `unpackVessel` puts it back with its shape and the rigid velocity and spin it gives. A world that never packs hashes as before (Plan 025, 25.4). |
| 0.13.0 | 48 | Gimbal: `setupGimbal` gives a thruster two nozzle angles with a limit and a slew rate in the engine's own frame, and `setGimbal` steers them; the push turns, no node is added. A world with no gimbal hashes as before (Plan 023, 23.1). |
| 0.14.0 | 49 | Rope lines: `setBeamRope` makes a beam a rope that pulls when stretched and carries nothing, with no damping, when slack; it breaks in tension only. A world with no rope hashes as before (Plan 023, 23.3). Patch 0.14.1: the agent skill `skills/ribcage/SKILL.md` and this page ship in the package; `partBudget` and `PartBudget` are exported; the surface-radius fit a generator runs without `nodeRadius` is 3 to 15 times faster and gives the same radius. No ABI, record or hash change. |
| 0.15.0 | 50 | Characters get up: a knocked-down character waits, rises and stands again, event 20 (`EVENT_CHARACTER_STOOD`). Character state carries a step timer (hash and save only once a character exists). Characters walk: `CMD_SET_CHARACTER_GAIT` (`setCharacterGait`, `addCharacterLeg`) gives a character a gait of hip and knee servos on a phase clock; events 21 (`EVENT_FOOTSTEP`, one per touch-down, clock-based) and 22 (`EVENT_CHARACTER_STUCK`); generators `addHuman` and `addRobot`. The gait state (clock, stuck watch) is hashed and saved only once a character exists. Walkers have ankles: `addCharacterLeg` takes an optional ankle joint, `addHuman` and `addRobot` build a foot as its own body, and a walking character holds its height over the foot in stance (faster uphill). Walker node and joint counts changed. The cat (`addCat`) and `setCharacterBalance`: a character can level with the ground under it and turn feet-down in the air. Also: `addHuman` and `addRobot` have a head welded to the torso and two arms hanging free on shoulder and elbow hinges (total mass unchanged; node, segment and joint counts changed; `Walker` has `head`, `shoulders`, `elbows`, `hands`, `armHinges`). A character that rights itself in the air after a fall now sends the stood-up event. `setJointPinBreak(joint, force)`: a hinge comes apart when its mean pin force in a step passes the threshold, sends the joint-broken event (value: the threshold) and its two sides become separate vessels. A unit joint whose lock broke now splits its vessel too. `setJointHurt(joint, force, widen, weak)` and `setCharacterDamage(character, landingSpeed, hurtSpeed)`: a hinge whose mean pin force in a step passes `force` is hurt once (limits widen, servo cap scaled by `weak`, joint-hurt event 23); a torn hurtable hinge also sends limb-lost (24); a character landing at `landingSpeed` sends one hard-landing (25, value: the speed) per fall and one at `hurtSpeed` hurts its hurtable legs. `src/parts/damage.ts` holds the human and robot tables; the cat has none. `seatCharacter(character, seat, ref0, ref1, limit)` and `ejectCharacter(character)`: at the next step a character becomes one rigid body tied to three nodes of a rover by six beams (seated event 26; its mass joins the rover's), and leaves it by command or when the seat node's velocity changes by more than `limit` m/s in one step (ejected event 27, a ragdoll flying on at the seat's earlier velocity). `Rover.seat` names the nodes. With `setSleeping('park')`, an island whose characters all stand at rest parks while it creeps under 4 mm a second (1 mm before) and never while one is down; `restArms(batch, walker)` in `src/parts/walker.ts` holds a walker's arms so that it can park. The character parts are in the package entry: `addCapsule`, `addHuman`, `addRobot`, `addCat`, `addWalker`, `restArms`, `addDamage` with `HUMAN_DAMAGE` and `ROBOT_DAMAGE`, and `GooglyEyes` with `walkerEyes` and `catEyes` (drawn by the host, no hash). Worlds with no character hash as before; recordings only had their ABI field moved. |
| 0.16.0 | 51 | Atomic whole-world rebasing with optional live-node guards and indexed local planet meshes (commands 73–78). Existing recordings keep their hashes. World saves require the matching ABI. |
| 0.17.0 | 52 | Parachutes: `addChute(plate, firstBeam, canopy, lines, packed, tieGroup)` makes an aero plate with a canopy of ordinary beams and rope lines a chute, held packed by an optional break group; `deployChute(chute, target, seconds)` ramps its deploy fraction (plate area, and canopy rests as the square root) to the target, one stage per command, the first breaking the tie; event 28 (`EVENT_CHUTE_DEPLOYED`, value: the target). While no line is taut the canopy's air force is capped so a free canopy stays stable; an opening too fast snaps the lines with ordinary break events. The host helper `addChute` in `src/parts/chute.ts` (exported with `chuteBase`) builds an 8-gore canopy on a craft. A world with no chute hashes as before; saves carry the chutes. Recordings only had their ABI field moved (Plan 023, 23.4). |
| 0.18.0 | 53 | Surface loads: `surfaceLoad(centre, force, radiusMetres)` (command 82) puts a force on the ground over a disk for one step; the part along the ground normal compacts soft ground in the deform grid or planet patch by the wheels' bearing law, summed in whole millipascals so any order of loads gives the same bits. Rock and pads (cells of stiffness or max depth zero, and vertices touching one) hold. `World.groundChanged()` gives the rectangle of patch vertices the last step moved (wheels and feet too); event 29 (`EVENT_GROUND_CHANGED`, `ground-changed`) is sent for such a step on a world that has sent a load. Parked craft over moved ground wake (reason 13). A world with no load hashes as before; saves carry the loads. Recordings only had their ABI field moved (Plan 030, 30.1). |
| 0.19.0 | 54 | Erosion and site restore: `setErosion(row, looseDepth, density, scourThreshold, erosionRate, pressureShare)` (command 83; `EROSION_PRESETS` and `setErosionRow` in `surface.ts`) lets surface loads scour loose material, at most 1 cm a vertex a step, apart from compaction. `World.erosion()` gives the last step's table: per 1 m tile (4 by 4 patch vertices) and material, mass, volume, a volume-weighted point on the new surface and a unit throw direction (zero when the tangential stress cancels), in a fixed order whatever the order of the loads; the `ground-changed` event carries the row count as `index` and the kilograms as `value` and `size`. `World.groundPatch()` gives the patch's corner, spacing, face and its heights, eroded and compacted depths; `World.restorePatch(site)` (commands 84 and 85, `patchCompaction` and `patchRemoved`, six vertices a record) puts a saved site back bit for bit. Once a world sends any of commands 82 to 85, every patch height is `base − removed − compaction`. Saves carry the depths and the erosion table; recordings only had their ABI field moved (Plan 030, 30.2 and 30.3). Patch 0.19.1: `EROSION_PRESETS`, `setErosionRow` and `ErosionMaterial` are exported from the package entry, and this page has a [Surface loads and erosion](#surface-loads-and-erosion) section whose sample the packed-package test type-checks. No ABI, record or hash change. Patch 0.19.2: `EROSION_PRESETS` tuned (thresholds and rates only), so the same loads erode different amounts than in 0.19.0 and 0.19.1; rows set from explicit numbers are unchanged. No ABI, record or hash change. Patch 0.19.3: the ground pass looks each loaded vertex up once a step and walks each footprint once, so surface loads cost about half (432 loads of 2 m: 4.8 ms in WebAssembly, from 10.9). Same results bit for bit; no ABI, record or hash change. Patch 0.19.4: the per-vertex sums add in 64 bits while no sum can leave that range (every realistic step) and widen to 128 bits only past it, and erosion sorts on one packed key; 4 vacuum-plume engines (48 loads) cost about 0.24 ms a step in WebAssembly, from 0.49. Same results bit for bit; no ABI, record or hash change. |
| 0.20.0 | 55 | Blasts (plan 022, phase 22.1): `blast(x, y, z, yieldKg, radius, vessel?)` (`CMD_BLAST`, command 81) gives every free node within the radius (and 40 m per cube root of a kilogram of TNT) the Kingery-Bulmash scaled impulse times its footprint, away from the centre, as a force over the coming step, clipped to the max speed; pinned nodes take nothing, no shielding. The craft it reaches wake (wake reason 14, `WAKE_BLAST`). Event 18 (`EVENT_EXPLOSION`, `value` the yield) at that step, naming its row in `Core.blasts` (centre, yield, radius, vessel, nodes reached and clipped, impulse given); the event stream gives it the centre as its place. A save carries a pending blast. Worlds with no blast hash as before; recordings only had their ABI field moved (ported from the 0.16.0 branch, which used command 73 and ABI 51). |
| 0.21.0 | 56 | Blasts travel (plan 022, phase 22.2b): a blast's impulse goes out as a shock front, so a node takes it from the source's arrival time at its distance, over the positive phase that follows (a linearly falling pressure), instead of all in the step after the command; 100 kg reaches 60 m about 0.13 s after 6 m, 500 t reaches 1 km in 2.3 s. `Core.blasts` has a row for every front live in the step, 14 numbers (`BLAST_REALS`): the totals so far, then the front's radius and the time since the blast; `EVENT_EXPLOSION` still comes once, in the front's first step. Live fronts are in the save and the state hash; a world with no blast hashes as before. Recordings only had their ABI field moved. |
| 0.22.0 | 57 | Beams catch a blast (plan 022, phase 22.2c): `CommandBatch.setBeamBlastWidth(beam, width)` (`CMD_SET_BEAM_BLAST_WIDTH` 86) gives a beam a width in metres, and a beam with one takes `I · width · length · facing` from a blast's front at its midpoint, square to the beam and away from the centre, half on each end, so a frame with no walls can be blown over. The default width is 0, which catches nothing; leave it 0 on members that carry walls. The widths are in the save, and in the state hash once one is set; a world with none hashes as before. Recordings only had their ABI field moved. |
| 0.23.0 | 58 | Exploding tanks (plan 022, phase 22.3): `CommandBatch.setTankExplosive(tank, p)` (`CMD_SET_TANK_EXPLOSIVE` 87) tags a fuel tank with a TNT equivalence, rupture speed, mixing curve, skin (kg/m²) and tear share; `clearTankExplosive` removes it; `tagTank(batch, tank, kind)` in `src/propellants.ts` tags it from the propellant table (kerolox, hydrolox, jet). A tagged tank ruptures when a contact closes at its rupture speed, a blast's `I / skin` reaches it, or its own beams tear past the share; `explode(tank, mix)` (`CMD_EXPLODE` 88) sets one off. It bursts or blasts from the next step, at most 4 a step in tank order, by a mixing share and a spread hashed from the step and the tank. Event 30 (`EVENT_TANK_RUPTURED`, `index` the tank, `value` the yield in kg TNT, 0 for a burst) comes before its `EVENT_EXPLOSION`. Tags and waiting ruptures are in the save, and in the state hash once a tank is tagged; a world with none hashes as before. Recordings only had their ABI field moved. |
| 0.24.0 | 59 | Craters (plan 022, phase 22.3b): `CommandBatch.setCrater(row, radiusK, depthRatio, digDepth, density)` (`CMD_SET_CRATER` 89) gives a ground material row a crater law; `setCraterRow(batch, row, material)` writes one of `CRATER_PRESETS` (dry ground from Glasstone and Dolan: a 1 kt surface burst, 5e5 kg of TNT, leaves an 18.3 m radius, half as deep, scaling as W^0.3; mud and snow 1.5 times wider; a pad never). A blast whose front starts while any row craters cuts a bowl into the deform grid or the planet patch that step, sized by the material and height of the ground under its centre: smaller as the blast is raised, none above a cut-off of 137 m at 5e8 kg scaling as W^0.4, clipped to the patch, no rim yet. Its material is in the erosion table's rows after erosion's and in `EVENT_GROUND_CHANGED`'s mass; the parked craft over it wake. `patchRemoved` takes depths to the row's dig depth. The crater rows are in the save, and in the state hash once a row craters; a world with none hashes as before. Recordings only had their ABI field moved. |
| 0.25.0 | 60 | Spatial wind for ordinary craft. Commands 90 and 91 set weather and a thermal. The wind probe reads the same field as the forces. Saves include both sources. Load older saves with their original build. Recordings without weather keep their physics hashes. |
| 0.26.0 | 61 | Heat (plan 035): parts have temperatures that spread and cool, and hot beams lose strength, sag and melt. Commands 92 to 98, event 31 (`EVENT_MELTED`), wake reason 16 (`WAKE_HEAT`), `compileHeat` and `heatMaterials` for whole craft, `temperatures()` and `beamStrengths()` to read. Load older saves with their original build. Recordings without heat keep their physics hashes. |
| 0.27.0 | 62 | Hot metal crumples before it parts and keeps the shape when it cools; `beamStrains()` reads each beam's length change. Pieces that part at a hot beam while overlapping, with self-collision on, are no longer slid apart at a fixed speed; cold tears are unchanged. A node whose beams have all broken, at least one of them hot, stops touching craft, and a node beside a melted beam shrinks to a 0.1 m collision radius. Load older saves with their original build. |
| 0.28.0 | 63 | Moving vortex (plan 034). Command 99, `setVortex`, adds a travelling storm to wind probes, aerodynamic loads and parked craft wake checks. Load older saves with their original build. Recordings without a vortex keep their physics hashes. |
| 0.29.0 | 64 | Tanks can leak, catch fire, burn dry or cook off: `setTankFire`, `clearTankFire`, `leakTank`, `tankFire()`, the `tank-leak`, `tank-lit` and `tank-fire-out` events, and `TANK_FIRES` with `tagTankFire` for each fuel. Untagged tanks behave as before. A fire needs heat on to warm the craft; give `compileHeat` the fuel in each node so it is not counted twice. Load older saves with their original build. |
| 0.30.0 | 65 | One command takes a whole piece out of the world: `retireVessel(node)`, with the `vessel-retired` event; see [Removing a piece](#removing-a-piece). A world that never retires steps and hashes as before. Load older saves with their original build. 0.30.1 adds wreckage policies for the host, `Wreckage`, `fadeAfter`, `capPieces` and `trimWhenBusy` ([wreckage guide](../guides/wreckage.md)), and several `retireVessel` records in a row cost about what one does; no format or hash changes. |
| 0.31.0 | 66 | Pieces rest in more places and wake for less (plan 038). They park on soft ground, on the deform grid and on a planet's fine patch, and wake when the ground beside them sinks. Steering, wheel, decoupler, parachute, fuel and build commands wake only the craft they name; before, any of them woke every parked piece in the world. A pile creeping under 1 mm/s parks, and so does one creeping under 20 mm/s for five seconds, unless it is afloat, holds a character or has a joint being driven somewhere. A blast too weak to slide a resting piece a millimetre leaves it asleep. A dent narrower than a ground cell keeps its depth when a planet's fine patch moves to another face; it could lose nine tenths of it. `CommandBatch.append(bytes)` adds whole records. Load older saves with their original build. Recordings that never park, and carry no dent across a face edge, keep their physics hashes. |
| 0.32.0 | 67 | Craft coasting in vacuum may rest: `setSleeping('coast')` is `'park'` plus rest in flight, so a long coast around a planet costs far less. Air, water, the ground, thrust, a blast or a touch wakes it; entering water has its own wake reason, 18 (`WAKE_WATER`). Planes, rovers and craft with live joints do not gain. The other modes step and hash as before. Load older saves with their original build. |
| 0.33.0 | 68 | Engines blow wind (plan 034). Command 104, `setStream`, ties a stream to a thruster; wings, parachutes, sails, loose drag and the wind probe all read it with the weather. Aero element kind 4 is drag with no frame, for people, boxes and debris. Load older saves with their original build. Recordings with neither keep their physics hashes. 0.33.1 (same ABI): `Wreckage` works with physics in a worker: `WreckageFeed` gives it a `SimClient` frame's events and reads. `retireVessel` can take one piece out of a sleeping pile, whose pieces share a rigid body; before, it was refused. It still refuses a vessel with a rigid segment lying partly in another. `FrameResult.stepMs` has the cost of each step, and `hash: false` in a frame's arguments skips the final hash. No saved format changes. A recording that holds a removal refused by 0.31.0, 0.32.0 or 0.33.0 replays differently. |
| 0.34.0 | 69 | Rigid solids (plan 031): `addSolid` makes a body from spheres, boxes, capsules and convex hulls with no nodes or beams, dynamic or static; `addShapes` puts shapes on a `SEG_NEVER_LIVE` part; `removeShapes` takes them off. Commands 105 to 110. They collide with craft that have collision flags, the ground, water and each other, stack and park. Not yet: triangle meshes, per-shape materials, moving platforms, contact events and ray casts. Load older saves with their original build. Recordings without solids keep their physics hashes. |
| 0.35.0 | 70 | Loose pieces may rest by their own rules (plan 038): `setSleeping('park', { settleSteps, nudge })`. Rocks, crates and wreckage then rest after fewer still steps, and a blast that would barely slide one leaves it asleep; see the [wreckage guide](../guides/wreckage.md). Craft keep the usual rules, and so does everything when the settings are left out: such worlds step and hash as before. Load older saves with their original build. |
| 0.36.0 | 71 | Blasts push rigid solids (plan 038): each face of a box or hull that looks at the blast takes it as a wall does, so a solid is thrown and turned; balls and capsules take the same over their lit half. Static solids stay put. The loose pieces' settings, `settleSteps` and `nudge`, reach solids made by `addSolid`. On soft ground each corner of a solid has at least the critical damping of the mass it carries, so a heavy one no longer rocks for seconds or bounces. Load older saves with their original build. Recordings without solids keep their physics hashes. 0.36.1 (same ABI): craft with solid parts (plan 031, phase 31.7). A tank, truss, pod, engine or chassis in a craft file may say `solid: true` (file version 6; `makeSolid` does the same to a part in code). It becomes one rigid piece that never bends or breaks, and its convex hull is what other craft and solids touch; live parts welded to it still flex and tear off. `compileCraft` makes the bodies whether or not `rigid` is set, and refuses such a craft with `segments: false`. A shape given to `addShapes` with neither `mass` nor `density` is such a skin; it was rejected before. A blast pushes such a part by its nodes, beams and surfaces as before, never by the skin too. No contact event names a solid part yet. No saved format changes. Craft without solid parts keep their hashes. |
| 0.37.0 | 72 | Loose pieces kept whole (plan 038): `setSleeping('park', { whole: true })` keeps a sleeping piece made of beams rigid when something pushes it, and lets it bend and break only once a hit, an uneven push, a load or heat could hurt it. A field of crates pushed by one blast costs less. Off by default. Under `setSleeping('park')`, a craft asleep where it is parked now takes damage from its first hit; before, that hit found it rigid, so replays with such a hit differ. Load older saves with their original build; all other recordings keep their physics hashes. |
| 0.38.0 | 73 | Opt-in resting in steady air flight and one-line fast-game preset (plan 040, phase 40.2): `setSleeping('air')` (mode 4, `SleepMode`) extends `'coast'` so a vessel in steady air flight may rest whole while keeping its awake substep count (6.2× to 9.3× faster steps on rockets and chutes in air). `'coast'` (mode 3) remains vacuum-only. `batch.setFastGameMode(loose?)` enables grounded parking, vacuum coasting, steady air resting and `GAME_FAST_LOOSE` (`{ settleSteps: 15, nudge: 0.01, whole: true }`) in one command. Modes 0 to 3 step and hash as before. Load older saves with their original build; recordings only had their ABI field moved. 0.38.1 (same ABI): `FlowWater`, rivers and floods on a 128 m square, in its own `flow_water.wasm`, and `appendCraft` with `craftCounts`, which put several separately compiled craft in one world. The core and every hash are unchanged. 0.38.2 (same ABI): tools for while a world runs, all in the host. `Cable` hooks a node to one or more others with core ropes, goes slack, pulls, reels (`reel`) and snaps; it is straight, weightless and passes through things. `Charge` is an explosive with a fuse, at a point or riding a node: it cuts beams within `breachM` (default 0.5 m per cube root of a kilogram, an assumption) and sets off `CommandBatch.blast`. `FlowObstacles` raises a `FlowWater` bed under solid things so they hold a river back; the water does not push on them through it. `appendCraft` also renumbers ropes, beam blast widths and wheels. The core and every hash are unchanged. 0.38.3 (same ABI): cables (plan 034, 34.9): `addCable` builds a cable between two nodes with weight, stretch, strength and thickness; `cableSpec('steel' \| 'nylon' \| 'hmpe', diameter)` gives the numbers; `addLineDrag` puts a bare strut in the wind. Host only: no new command, and recordings and saves are unchanged. 0.38.6 (same ABI): `BendingCable`, a tow line that bends and lies on things; host only. 0.38.7 (same ABI): the contact search sizes its grid to the average part, which is faster in worlds of parts over 1 m; results are unchanged in the crashes compared. 0.38.8 (same ABI): `FlowWater` can pour lava; host and `flow_water.wasm` only. |
| 0.39.0 | 74 | Water inside a hull (plan 041, phase 41.16): `setCrack(width)` makes a torn hull leak along its broken edges as cracks that wide, and `addPassage(from, to, a, b, along, area)` adds an opening between two compartments, or to the sea with `to` null. With either, the water in a compartment lies level, gathers at the low end, weighs where it lies, spills from room to room, and drains when lifted out. Off by default: other worlds step and hash as before. Load older saves with their original build; recordings only had their ABI field moved. 0.39.1 (same ABI): a wheel unit breaks on its mean load over the step, as a hinge pin does, instead of on any one substep, so a tap shorter than a step no longer tears wheels off. Ratings act stronger than before: lower them if hard landings should break a wheel at the same speed. |

## Hosting the workers and the wasm

- The wasm is `beam_core.wasm`; pass its bytes or a compiled module to `Core.load`, `Core.instantiate` or `SimClient.start`.
- `SimClient.start({ wasm, pool, simUrl, poolUrl })` takes the URLs of the built `sim-worker.js` and `pool-worker.js`. A bundler does not bundle them: they are served as static files together with the rest of the compiled `src` tree they import.
- `SimClient.start` falls back to the main thread without failing; check `client.mode` (`'worker'` or `'main'`) and `client.note`. A hash that matches does not prove a worker ran.
- No shared memory is used, so no special response headers are needed.
- In an Angular (esbuild) app, serve the installed package's `pkg` folder with an assets entry in both the build and test targets, then pass URLs under it (checked in phase 12.2):

```json
{ "glob": "**/*", "input": "node_modules/@daxur-studios/ribcage/pkg", "output": "/ribcage" }
```

```ts
SimClient.start({ wasm, pool: 1, simUrl: new URL('ribcage/sim-worker.js', document.baseURI), poolUrl: new URL('ribcage/pool-worker.js', document.baseURI) });
```

## Determinism

The same commands give the same bytes and the same hash on every build and with 0, 1, 2 or 4 pool workers. Do not read the clock or random numbers into commands; record the batches and replay them.

## Reference scene for checks

`test/fixtures/plane.craft.json` flown by the recorded circuit `test/fixtures/plane-circuit.rcrd`: 5999 steps, final hash `0x1470922cd8285d73` (re-recorded in phase 13.6: the assembler now sends structural damping at 2.0 per second by default, so a consumer sets nothing). `test/index.test.ts` replays it through the entry alone.

## Drawing beams

A broken beam keeps `BEAM_ALIVE` and gains `BEAM_BROKEN`. Drawing every alive beam therefore draws broken ones too, as long lines between pieces that have flown apart. Skip a beam unless `beamIsLive(flags)` is true (alive and not broken). A skinned mesh needs the tear layer (`src/effects/tear.ts`) on top of that.
