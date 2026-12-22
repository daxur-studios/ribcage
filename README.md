# ribcage

Real-time node-beam physics for the browser and Node: a Rust core compiled to WebAssembly, with a TypeScript host. Craft are built from parts, and they flex, bend and break under load.

ribcage is in early development (0.x). The API and saved formats can change between minor versions.

## Install

```sh
npm install @daxur-studios/ribcage
```

Needs Node 22.18 or newer when run under Node. The package has no runtime dependency. `three` is an optional peer dependency, used only by the debug view at `@daxur-studios/ribcage/three`.

## Quick start

Two nodes joined by a beam, falling for one second (Node):

```js
import { readFileSync } from 'node:fs';
import { Core, World, CommandBatch, STEP_SECONDS } from '@daxur-studios/ribcage';

const wasm = new URL(import.meta.resolve('@daxur-studios/ribcage/beam_core.wasm'));
const core = await Core.load(readFileSync(wasm));
const world = new World(core);

const batch = new CommandBatch();
batch.addNode(0, 10, 0, 1, 0.1); // x, y, z, mass, radius
batch.addNode(1, 10, 0, 1, 0.1);
batch.addBeam(0, 1, { rest: 1, compliance: 1e-6, damping: 0.5, yieldStrain: 0.01, breakStrain: 0.1 });
world.apply(batch);

for (let i = 0; i < 1 / STEP_SECONDS; i++) world.step();
world.free();
```

In a browser, fetch `beam_core.wasm` and pass its bytes to `Core.load`.

## Documentation

- [Consumer API](docs/research/consumer-api.md): what the package exports, the workers, and how to host them.
- [Game events](docs/guides/events.md): react to impacts, breaks and splashes.
- [Wreckage](docs/guides/wreckage.md): keep broken pieces, fade them, cap them, or trim them when busy.
- [Roadmap](ROADMAP.md): what works today and what is next.

## Building from source

Needs Rust with the `wasm32-unknown-unknown` target, Node and pnpm.

```sh
pnpm install
pnpm build:package
```

## License

[MIT](LICENSE)
