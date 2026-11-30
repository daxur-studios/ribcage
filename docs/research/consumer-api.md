# Consumer API

What a game (or any host) may import from the package entry, `src/index.ts`. Anything not listed here is internal and may change without notice. Plan: [Plan 012](/docs/plans/012_installable_package.md). The package has no runtime dependency: nothing in `src/` imports Three.js.

## Entry points and what they hold

| Area | Exports | Use |
| --- | --- | --- |
| Core and world | `Core` (`Core.load(bytes)`, `Core.instantiate(module)`), `World`, everything else `core.ts` exports (views, event and flag constants, `ABI_VERSION`) | Load the wasm, make a world, `apply(batch)`, `step()`, read positions, segments, bodies, vessels, events, hashes |
| Commands | `CommandBatch` and the `CMD_*` constants | The only way to change the world: add nodes and beams, terrain, forces, thrusters, segments, joints |
| Time and gravity | `STEP_SECONDS` (1/60), `GRAVITY` | The fixed step; never use frame time |
| Record and replay | `Recorder`, `Player`, `ListRecorder`, `ListPlayer`, `encodeRecording`, `decodeRecording`, `replayRecording` | Same bytes replay to the same hash |
| Parts | `wing`, `tank`, `truss`, `pod`, `engine`, `leg`, `wheel`, `rover` with their `*Params` types, `MATERIALS`, `MaterialId` | Parametric generators; each returns a part (nodes, beams, panels, segments, mount rings) or refuses with numbers. A `wing` takes `thickness` (the wall width) or `thicknessRatio` (share of chord, tapers with it) with `mountThickness` (the wall it stands on; a root adapter of `adapterLength` and `adapterArea` bridges the two), `ribArea`, `sweep`, `dihedral`, `incidence`, and up to three control strips `control`/`control2`/`control3` (each a number: 0 none, 1 aileron, 2 elevator, 3 rudder, 4 flap, with `controlBays`, `controlBays2`, `controlBays3` and `controlTau`, `controlTau2`, `controlTau3`); a flap is a strip, not a moving part. Existing wings and the plane circuit hash are unchanged |
| Assembly and craft file | `assemble`, `compileCraft` (craft to commands), `AssemblyError`, `parseCraft`, `saveCraft`, `loadCraft`, `buildAssembly`, `CraftFileError`, types | Weld parts into a craft; save and load the JSON craft file |
| Drawing helpers | `placeBeam`, `newPlacement`, `rotateBy`, `lerpPositions`, `pickNode`, `terrainTriangles` | Plain-number geometry for any renderer |
| Workers | `SimClient`, `SimOptions`, `SimStats`, `PoolFailure` | Run the simulation on a worker with an optional pool |

## Reading the world to draw it

- `core.render(host)` returns a `Float32Array`, three numbers per node (x, y, z), positions relative to the floating origin, a fresh copy each call. Call it once per frame.
- `world.positions()` returns the same nodes at full 64-bit precision. Use this for gameplay and for keeping true positions in the host's own double-precision frame.
- Beams are drawn between node pairs; `placeBeam(positions, a, b, out)` gives the centre, the quaternion turning +Y onto the beam and its length for a unit cylinder. Keep two position copies and `lerpPositions(prev, curr, alpha, out)` between fixed steps.
- Numbers are in metres, kilograms, seconds; +Y is up.

## The floating origin

The core computes in 64-bit around the world origin and hands out 32-bit render buffers. A host whose own world is large keeps its true position as a double, subtracts it from what it places, and moves ribcage's content (or the camera) by that offset, so the render buffer stays small. Rebasing never changes the core's state or hash.

## Hosting the workers and the wasm

- The wasm is `beam_core.wasm`; pass its bytes or a compiled module to `Core.load`, `Core.instantiate` or `SimClient.start`.
- `SimClient.start({ wasm, pool, simUrl, poolUrl })` takes the URLs of the built `sim-worker.js` and `pool-worker.js`. A bundler does not bundle them: they are served as static files together with the rest of the compiled `src` tree they import.
- `SimClient.start` falls back to the main thread without failing; check `client.mode` (`'worker'` or `'main'`) and `client.note`. A hash that matches does not prove a worker ran.
- No shared memory is used, so no special response headers are needed.
- In an Angular (esbuild) app, serve the installed package's `pkg` folder with an assets entry in both the build and test targets, then pass URLs under it (checked in phase 12.2):

```json
{ "glob": "**/*", "input": "node_modules/ribcage/pkg", "output": "/ribcage" }
```

```ts
SimClient.start({ wasm, pool: 1, simUrl: new URL('ribcage/sim-worker.js', document.baseURI), poolUrl: new URL('ribcage/pool-worker.js', document.baseURI) });
```

## Determinism

The same commands give the same bytes and the same hash on every build and with 0, 1, 2 or 4 pool workers. Do not read the clock or random numbers into commands; record the batches and replay them.

## Reference scene for checks

`test/fixtures/plane.craft.json` flown by the recorded circuit `test/fixtures/plane-circuit.rcrd`: 5999 steps, final hash `0x1470922cd8285d73` (re-recorded in phase 13.6: the assembler now sends structural damping at 2.0 per second by default, so a consumer sets nothing). `test/index.test.ts` replays it through the entry alone.
