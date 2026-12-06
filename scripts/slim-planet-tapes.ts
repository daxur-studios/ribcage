// Purpose: writes the small planet tapes the "Tiny planet" page and its test play (plan 020, phase 20.8) into test/fixtures/.
// Value: the recordings the Rust tests make (`RC_TAPE_DIR=<dir> cargo test --release --test parked --test planet_drive
// --test planet_threads`) are megabytes; without the hills' height commands (the page writes them back from the same
// twin the tests built them with) and gzipped, the parked scene, the raft and both hops fit in the repository.
// The rover lap stays a local file: its slim form is a little over 150 KB.
// Usage: node scripts/slim-planet-tapes.ts [tape-dir] (default artifacts/planet-r9)
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { slimTape } from '../src/planet-tour.ts';
import { decodeRecording } from '../src/recording.ts';

const dir = process.argv[2] ?? new URL('../artifacts/planet-r9/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const out = new URL('../test/fixtures/', import.meta.url);
const TAPES: [string, string][] = [
  ['parked-sphere-250', 'planet-parked'],
  ['raft-100', 'planet-raft'],
  ['hop-vacuum-250', 'planet-hop-vacuum'],
  ['hop-air-250', 'planet-hop-air'],
];
for (const [from, to] of TAPES) {
  const slim = slimTape(decodeRecording(new Uint8Array(readFileSync(`${dir}/${from}.rcrd`))));
  const gz = gzipSync(slim, { level: 9 });
  writeFileSync(new URL(`${to}.rcrd.gz`, out), gz);
  console.log(`${to}.rcrd.gz ${gz.length} bytes`);
}
