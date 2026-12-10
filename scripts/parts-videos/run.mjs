// Purpose: plan 018. One command per Parts page video: narrate each segment with local Kokoro (as AGENTS.md asks), build
// the page if it is missing, record and render with stop-motion-ui, then check the clip: every segment has a drawn
// frame (scripts/check-video-frames.mjs), the recipe itself waits for the page to say its subject is in the picture
// (`data-subject="on"`) before each segment, and the audio stream is there and not silent.
// Value: the videos of milestone 21 are re-runnable from the repo, while the clips themselves stay local in artifacts/.
// Usage: node scripts/parts-videos/run.mjs <contract|custom|consumer> [--skip-build]
// Env: STOP_MOTION_CLI (the stop-motion-ui bin) and STOP_MOTION_LIB (its lib/index.mjs) when the package is not
// installed in this repo; local paths stay in the environment, never in the repo.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHORTS } from './narration.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [name, ...flags] = process.argv.slice(2);
const short = SHORTS[name];
if (!short) {
  console.error(`usage: node scripts/parts-videos/run.mjs <${Object.keys(SHORTS).join('|')}> [--skip-build]`);
  process.exit(2);
}
const outDir = join(root, 'artifacts', 'videos', 'parts', name);
const audioDir = join(outDir, 'audio');
mkdirSync(audioDir, { recursive: true });

const win = process.platform === 'win32';
const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
for (const [id, text] of short) {
  const wav = join(audioDir, `${id}.wav`);
  const said = join(audioDir, `${id}.txt`);
  // A clip is kept only while its words are unchanged.
  if (existsSync(wav) && statSync(wav).size > 20_000 && existsSync(said) && readFileSync(said, 'utf8') === text) {
    console.log(`voice: ${id}.wav (kept)`);
    continue;
  }
  const args = ['tts', '--engine', 'kokoro', '--voice', 'af_heart', '--out', wav, text];
  const r = spawnSync(win ? 'daxur.cmd' : 'daxur', win ? args.map(q) : args, { stdio: 'inherit', shell: win });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`daxur tts failed for ${id} (status ${r.status})`);
  if (!existsSync(wav) || statSync(wav).size <= 20_000) throw new Error(`narration ${id} is empty or too short: ${wav}`);
  writeFileSync(said, text);
  console.log(`voice: ${id}.wav`);
}

if (!existsSync(join(root, 'dist', 'web', 'parts.html')) && !flags.includes('--skip-build')) {
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'build-web.mjs')], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) throw new Error('build-web failed');
}

const recipe = join(root, 'scripts', 'parts-videos', `${name}.demo.mjs`);
const cli = process.env.STOP_MOTION_CLI;
const cmd = cli ? [process.execPath, resolve(cli)] : ['npx', '--no-install', 'stop-motion-ui'];
const r = spawnSync(cmd[0], [...cmd.slice(1), 'run', recipe, '--out', outDir, '--fps', '30', '--timeout-ms', '900000', '--json'], { cwd: root, stdio: 'inherit', env: process.env });
if (r.error) throw r.error;
if (r.status !== 0) throw new Error(`stop-motion-ui failed (status ${r.status})`);

const runs = readdirSync(outDir).filter((d) => d.startsWith('run-')).map((d) => join(outDir, d)).filter((d) => existsSync(join(d, 'demo.mp4')));
const latest = runs.sort((a, b) => statSync(join(b, 'demo.mp4')).mtimeMs - statSync(join(a, 'demo.mp4')).mtimeMs)[0];
if (!latest) throw new Error(`no demo.mp4 under ${outDir}`);
const mp4 = join(latest, 'demo.mp4');
console.log(`clip: ${mp4}`);
const frames = spawnSync(process.execPath, [join(root, 'scripts', 'check-video-frames.mjs'), latest, '--top', '0.25', '--bottom', '0.9'], { cwd: root, stdio: 'inherit' });
if (frames.status !== 0) throw new Error(`the clip has an empty segment (scripts/check-video-frames.mjs ${latest})`);
const streams = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', mp4], { encoding: 'utf8' });
if (streams.stdout.trim() === '') throw new Error(`${mp4} has no audio stream`);
const vol = spawnSync('ffmpeg', ['-v', 'info', '-i', mp4, '-map', '0:a', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(vol.stderr)?.[1]);
const max = Number(/max_volume: (-?[\d.]+) dB/.exec(vol.stderr)?.[1]);
console.log(`audio: ${streams.stdout.trim()}, mean ${mean} dB, max ${max} dB`);
if (!(mean > -50 && max > -20)) throw new Error(`${mp4}: the narration is silent (mean ${mean} dB, max ${max} dB)`);
