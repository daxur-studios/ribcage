// Purpose: write the lone tank and lone pod of plan 008, phase 8.7 (src/dock-scenes.ts) as command
// bytes to test/fixtures/tank.cmds and test/fixtures/pod.cmds.
// Value: the native spawn and dock scenes (core/tests/dock.rs) use the generators' own parts without
// a TypeScript host; test/dock.test.ts builds the same scenes in WebAssembly from the same bytes.
// Usage: node scripts/dock-fixture.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { tankFixture, podFixture } = await import(pathToFileURL(join(root, 'src', 'dock-scenes.ts')).href);

for (const [name, bytes] of [['tank', tankFixture()], ['pod', podFixture()]]) {
  const out = join(root, 'test', 'fixtures', `${name}.cmds`);
  writeFileSync(out, bytes);
  console.log(`wrote ${bytes.byteLength} bytes (${bytes.byteLength / 64} records) to ${out}`);
}
