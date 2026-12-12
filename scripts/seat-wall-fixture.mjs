// Purpose: write the rover-into-a-wall scene of plan 028, phase 28.6 (src/seat-scenes.ts) as command
// bytes to test/fixtures/seat-wall.cmds, for the native replay in core/tests/seat.rs.
// test/seat-wall.test.ts fails if the two differ.
// Usage: node scripts/seat-wall-fixture.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { seatWallScene } = await src('seat-scenes.ts');
const { CommandBatch } = await src('commands.ts');

const batch = new CommandBatch();
seatWallScene(batch);
const out = join(root, 'test', 'fixtures', 'seat-wall.cmds');
writeFileSync(out, batch.bytes);
console.log(`wrote ${batch.bytes.byteLength} bytes (${batch.bytes.byteLength / 64} records) to ${out}`);
