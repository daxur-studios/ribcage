// Purpose: write the rover of the phase 7.3 ground scenes (src/ground-scenes.ts, ROVER_PARAMS) built
// at x = 0, z = 0 as command bytes to test/fixtures/rover.cmds: the craft as compileRover sends it
// (wheels rigid, four hinges), then driveRover at ROVER_ROTOR with ROVER_CAP (four records).
// Value: the native two-rover scene of plan 008, phase 8.2 (core/tests/threads.rs) drives the
// generator's own rover without a TypeScript host; test/threads.test.ts fails if they differ.
// Usage: node scripts/rover-fixture.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { roverFixture } = await src('ground-scenes.ts');

const bytes = roverFixture();
const out = join(root, 'test', 'fixtures', 'rover.cmds');
writeFileSync(out, bytes);
console.log(`wrote ${bytes.byteLength} bytes (${bytes.byteLength / 64} records) to ${out}`);
