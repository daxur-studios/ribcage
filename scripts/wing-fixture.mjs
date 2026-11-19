// Purpose: write the default wing of phase 6.6 (src/parts/wing.ts: 4 m, 1.2 m root chord, taper
// 0.6, 0.12 m thick, 4 bays, aluminium, 150 kg) as command bytes to test/fixtures/wing-default.cmds:
// the part, then its air (calm, sea level), nothing clamped.
// Value: the native flutter test (core/tests/flutter.rs, phase 6.8) runs the generator's own wing
// without a TypeScript host; test/wing.test.ts fails if the generator and the file differ.
// Usage: node scripts/wing-fixture.mjs [skinArea outFile [key=value ...]] (a variant for the ignored reports; a key is
// any number parameter of the wing, for example span=5 chord=1.5 taper=0.7 thickness=0.5 bays=5 mass=250, and the
// native report then needs FLUTTER_BAYS and FLUTTER_TIP_CHORD to match)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { CommandBatch } = await src('commands.ts');
const { compilePart } = await src('parts/part.ts');
const { compileAero } = await src('parts/aero.ts');
const { wing } = await src('parts/wing.ts');

const [skinArea, outArg, ...pairs] = process.argv.slice(2);
const overrides = Object.fromEntries(pairs.map((p) => [p.split('=')[0], Number(p.split('=')[1])]));
const part = wing({ span: 4, chord: 1.2, taper: 0.6, thickness: 0.12, bays: 4, material: 'aluminium', mass: 150, ...(skinArea && skinArea !== '-' ? { skinArea: Number(skinArea) } : {}), ...overrides });
const b = new CommandBatch();
compilePart(b, part);
compileAero(b, part);
const out = outArg ?? join(root, 'test', 'fixtures', 'wing-default.cmds');
writeFileSync(out, b.bytes);
console.log(`wrote ${b.bytes.byteLength} bytes (${b.bytes.byteLength / 64} records) to ${out}`);
