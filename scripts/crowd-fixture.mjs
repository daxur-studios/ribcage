// Purpose: write a six-character crowd of plan 028, phase 28.7 (src/crowd-scenes.ts) as command bytes
// to test/fixtures/crowd.cmds, for the native replay in core/tests/crowd.rs. test/crowd.test.ts fails
// if the two differ.
// Usage: node scripts/crowd-fixture.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { crowdScene } = await src('crowd-scenes.ts');
const { CommandBatch } = await src('commands.ts');

const batch = new CommandBatch();
crowdScene(batch, 6);
const out = join(root, 'test', 'fixtures', 'crowd.cmds');
writeFileSync(out, batch.bytes);
console.log(`wrote ${batch.bytes.byteLength} bytes (${batch.bytes.byteLength / 64} records) to ${out}`);
