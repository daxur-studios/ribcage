// Purpose: fail a recorded demo whose 3D view is empty, before anyone watches it. For each segment in the run's
// timeline.json it grabs frames at a tenth, a quarter, half, three quarters and nine tenths of the segment, crops the
// scene area (below the page header, above the caption chip, inside the readout on the left and the legend on the
// right, so text over an empty view does not count as drawn), and counts the pixels that differ from the region's median grey. A blank
// canvas is one flat colour, so almost none differ; a drawn scene has many.
// Value: deterministic for a given mp4 (fixed sample times, fixed crop, fixed thresholds), so an empty segment stops the
// run instead of costing a watch-through.
// Usage: node scripts/check-video-frames.mjs <run-dir or demo.mp4> [--min 0.03] [--top 0.30] [--bottom 0.82] [--left 0.22] [--right 0.78]
// Exit: 0 when every segment has a drawn frame at each sample, 1 when any sample is empty, 2 on bad input.
// Pass --threads-grid only for the Threads diagram. Its intro has four narrow columns of falling hoppers.
// Needs: ffmpeg on PATH.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? Number(argv[i + 1]) : fallback;
};
const target = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
if (!target || !existsSync(target)) {
  console.error('usage: node scripts/check-video-frames.mjs <run-dir or demo.mp4> [--min 0.03] [--top 0.30] [--bottom 0.82] [--left 0.22] [--right 0.78]');
  process.exit(2);
}
const runDir = statSync(target).isDirectory() ? target : dirname(target);
const mp4 = statSync(target).isDirectory() ? join(target, 'demo.mp4') : target;
// The share of scene-area pixels that must differ from its median for a frame to count as drawn. Calibrated on the
// debug view demo: its blank planet frames have ~0% (cursor only), the sparsest drawn scene (two craft head on) has about 7%.
const MIN = opt('min', 0.03);
const TOP = opt('top', 0.3);
const BOTTOM = opt('bottom', 0.82);
const LEFT = opt('left', 0.22);
const RIGHT = opt('right', 0.78);
const W = 160;
const DIFF = 12;

const tl = join(runDir, 'timeline.json');
const segments = existsSync(tl)
  ? JSON.parse(readFileSync(tl, 'utf8')).segments.map((s) => ({ id: s.id, start: s.outputStart, length: s.outputDuration }))
  : [{ id: 'whole', start: 0, length: duration(mp4) }];

function duration(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return Number.parseFloat(r.stdout);
}

/** The scene area of the frame at `t` seconds as 8-bit grey. */
function grab(t, grid) {
  const crop = grid ? 'scale=720:1280,crop=720:660:0:280,format=gray'
    : `crop=iw*${(RIGHT - LEFT).toFixed(3)}:ih*${(BOTTOM - TOP).toFixed(3)}:iw*${LEFT.toFixed(3)}:ih*${TOP.toFixed(3)},scale=${W}:-2,format=gray`;
  const r = spawnSync('ffmpeg', ['-v', 'error', '-ss', t.toFixed(3), '-i', mp4, '-frames:v', '1', '-vf', crop, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 });
  if (r.status !== 0 || r.stdout.length === 0) throw new Error(`ffmpeg could not read a frame at ${t.toFixed(2)} s of ${mp4}`);
  return r.stdout;
}

/** The share of pixels further than `DIFF` grey levels from the median. */
function drawn(px) {
  const hist = new Uint32Array(256);
  for (const v of px) hist[v]++;
  let median = 0;
  for (let acc = 0; median < 256; median++) if ((acc += hist[median]) * 2 >= px.length) break;
  let off = 0;
  for (const v of px) if (Math.abs(v - median) > DIFF) off++;
  return off / px.length;
}

// web/explainers/threads.html draws each hopper at cell.x + 61. During the fall the
// ordinary scene crop misses both outside columns. Require the same contrast in EACH
// flight path, excluding the title, counter, cell numbers and vertical borders.
function sparsestColumn(frame) {
  const width = 28;
  if (frame.length !== 720 * 660) throw new Error('Incomplete Threads frame');
  return Math.min(...[121, 273, 425, 577].map(x => {
    const strip = Buffer.alloc(width * 660);
    for (let y = 0; y < 660; y++) {
      const start = y * 720 + x - width / 2;
      frame.copy(strip, y * width, start, start + width);
    }
    return drawn(strip);
  }));
}

let empty = 0;
for (const s of segments) {
  const grid = argv.includes('--threads-grid') && s.id === 'intro';
  const measure = grid ? sparsestColumn : drawn;
  const shares = [0.1, 0.25, 0.5, 0.75, 0.9].map((f) => measure(grab(s.start + s.length * f, grid)));
  const bad = shares.some((x) => x < MIN);
  if (bad) empty++;
  console.log(`frames ${s.id}: ${shares.map((x) => `${(100 * x).toFixed(1)}%`).join(' ')} ${bad ? 'EMPTY' : 'ok'}`);
}
console.log(`frames: ${segments.length - empty} of ${segments.length} segments drawn (min ${(100 * MIN).toFixed(0)}% of the scene area)`);
process.exit(empty > 0 ? 1 : 0);
