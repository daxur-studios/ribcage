// Purpose: plan 015, phase 15.0: record every scale scene point (S1 to S8, src/scale-scenes.ts) to
// a .rcrd file under artifacts/scale/rcrd so the native runner, the Node WebAssembly runner and the
// browser replay the same bytes. A point that does not build or is refused is logged, not hidden.
// Usage: node --experimental-strip-types scripts/scale-recordings.mjs [outDir] [S1,S2,...] [maxPoints]
//   (needs the release WebAssembly build). Writes <outDir>/index.json: one row per recorded point.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = (process.argv[2] || undefined) ?? join(root, 'artifacts', 'scale', 'rcrd');
const only = process.argv[3] ? process.argv[3].split(',') : undefined;
const smallest = process.argv[4] === 'ends';
mkdirSync(out, { recursive: true });
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch } = await src('commands.ts');
const { Recorder, encodeRecording } = await src('recording.ts');
const { SWEEP, buildScale } = await src('scale-scenes.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const hopper = readFileSync(join(root, 'test', 'fixtures', 'hopper.craft.json'), 'utf8');
const index = [];
for (const row of SWEEP) {
  if (only && !only.includes(row.id)) continue;
  const points = smallest ? [row.points[0], row.points[row.points.length - 1]].filter((p, i, a) => a.indexOf(p) === i) : row.points;
  for (const variant of row.variants) {
    if (process.env.ONLY_VARIANT && variant !== process.env.ONLY_VARIANT) continue;
    for (const point of points) {
      const name = `${row.id}-${point}${variant ? '-' + variant : ''}`;
      const entry = { name, id: row.id, point, variant };
      try {
        const scene = buildScale(row.id, point, variant, { hopper });
        const world = new World(core);
        const rec = new Recorder(world);
        const res = rec.setup(CommandBatch.fromBytes(scene.setup));
        if (res.rejected !== 0) throw new Error(`setup rejected ${res.rejected} commands`);
        for (let s = 0; s < scene.steps; s++) {
          const b = scene.script(s);
          rec.step(b === undefined ? undefined : CommandBatch.fromBytes(b));
        }
        const done = rec.finish();
        writeFileSync(join(out, `${name}.rcrd`), encodeRecording(done));
        Object.assign(entry, { steps: scene.steps, from: scene.from, limit: scene.limit, nodes: world.nodeCount, beams: scene.beams, craft: scene.craft, joints: scene.joints, wheels: scene.wheels, hash: done.finalHash.toString(16), status: 'ok' });
        world.free();
      } catch (e) {
        Object.assign(entry, { status: 'refused', reason: String(e && e.message ? e.message : e) });
      }
      console.log(JSON.stringify(entry));
      index.push(entry);
    }
  }
}
// Merge into an index left by an earlier pass (a name recorded again replaces its row).
let old = [];
try {
  old = JSON.parse(readFileSync(join(out, 'index.json'), 'utf8'));
} catch {}
const merged = [...old.filter((o) => !index.some((n) => n.name === o.name)), ...index];
writeFileSync(join(out, 'index.json'), JSON.stringify(merged, null, 1));
