// Purpose: write the lone wing of plan 008, phase 8.9 (src/probe-scenes.ts) as command bytes to
// test/fixtures/wing.cmds.
// Value: the native probe scenes (core/tests/probe.rs) fire at the generator's own wing without a
// TypeScript host; test/probe.test.ts runs the same scenes in WebAssembly from the same bytes.
// Usage: node scripts/probe-fixture.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { wingFixture } = await import(pathToFileURL(join(root, 'src', 'probe-scenes.ts')).href);

const bytes = wingFixture();
const out = join(root, 'test', 'fixtures', 'wing.cmds');
writeFileSync(out, bytes);
console.log(`wrote ${bytes.byteLength} bytes (${bytes.byteLength / 64} records) to ${out}`);
