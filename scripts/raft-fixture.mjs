// Purpose: write the raft of test/fixtures/raft.craft.json (four tanks and the pod, 3 t) as command
// bytes to test/fixtures/raft.cmds, compiled as the game sends a craft (segments, never-live
// segments rigid, hull and collide flags), for plan 008, phase 8.8.
// Value: the native rover-on-raft scene (core/tests/stack.rs) and its WebAssembly twin
// (test/stack.test.ts) copy the generator's own raft without a TypeScript host.
// Usage: node scripts/raft-fixture.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { CommandBatch } = await import(pathToFileURL(join(root, 'src', 'commands.ts')).href);
const { compileCraft } = await import(pathToFileURL(join(root, 'src', 'parts', 'assemble.ts')).href);
const { loadCraft } = await import(pathToFileURL(join(root, 'src', 'parts', 'craft-file.ts')).href);

const { craft } = loadCraft(readFileSync(join(root, 'test', 'fixtures', 'raft.craft.json'), 'utf8'));
const b = new CommandBatch();
compileCraft(b, craft, { segments: true, rigid: true, hull: true, collide: true });
const out = join(root, 'test', 'fixtures', 'raft.cmds');
writeFileSync(out, b.bytes);
console.log(`wrote ${b.bytes.byteLength} bytes (${b.bytes.byteLength / 64} records) to ${out}`);
