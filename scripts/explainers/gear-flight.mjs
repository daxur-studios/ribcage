// Purpose: record the narrated gear-flight video (plan 017, phase 17.6) in one command: narrate each segment with
// local Kokoro, record each segment of scripts/explainers/gear-flight.demo.mjs on its own (the recorder caps one
// video at 120 s and keeps scene loading time), join them, and check the joined file has a non-silent audio track.
// Value: the video is re-runnable from the repo; the video itself stays local in artifacts/videos/gear-flight/.
// Usage: node scripts/explainers/gear-flight.mjs [--voice-only]
// Env: STOP_MOTION_CLI (the stop-motion-ui bin) and STOP_MOTION_LIB (its lib/index.mjs) when the package is not
// installed in this repo; local paths stay in the environment, never in the repo.
// Prints one {"type":"progress"} line as each step starts and one summary line as it ends.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const outDir = join(root, 'artifacts', 'videos', 'gear-flight');
const audioDir = join(outDir, 'audio');
mkdirSync(audioDir, { recursive: true });
const voiceOnly = process.argv.includes('--voice-only');

// The narration lives in the recipe; loading it needs the recorder library, so set STOP_MOTION_LIB first.
const { NARRATION, ORDER } = await import('./gear-flight.demo.mjs');

const STEPS = ['voice', ...ORDER, 'join', 'audio'];
let done = 0;
const progress = (name) => console.log(JSON.stringify({ type: 'progress', done: done++, total: STEPS.length, unit: 'steps', message: `steps: ${name}` }));
const seconds = (file) => Number.parseFloat(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout);

progress('voice');
const win = process.platform === 'win32';
const daxur = win ? 'daxur.cmd' : 'daxur';
const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
let total = 0;
for (const [id, text] of [...NARRATION[1], ...NARRATION[2]]) {
  const wav = join(audioDir, `${id}.wav`);
  if (!(existsSync(wav) && statSync(wav).size > 20_000)) {
    const args = ['tts', '--engine', 'kokoro', '--voice', 'af_heart', '--out', wav, text];
    const r = spawnSync(daxur, win ? args.map(q) : args, { stdio: ['ignore', 'ignore', 'inherit'], shell: win });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`daxur tts failed for ${id} (status ${r.status})`);
    if (!existsSync(wav) || statSync(wav).size <= 20_000) throw new Error(`narration ${id} is empty or too short: ${wav}`);
  }
  // The recipe holds each segment for its clip plus a 5 s tail.
  total += seconds(wav) + 5;
}
console.log(`voice: ${ORDER.length} clips, about ${total.toFixed(1)} s of video`);
if (voiceOnly) process.exit(0);

const cli = process.env.STOP_MOTION_CLI;
const cmd = cli ? [process.execPath, resolve(cli)] : ['npx', '--no-install', 'stop-motion-ui'];
const recipe = join(root, 'scripts', 'explainers', 'gear-flight.demo.mjs');
const clips = [];
for (const part of ORDER) {
  progress(part);
  const dir = join(outDir, part);
  const args = [...cmd.slice(1), 'run', recipe, '--out', dir, '--fps', '30', '--timeout-ms', '900000', '--json'];
  const r = spawnSync(cmd[0], args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, GEAR_FLIGHT_PART: String(part) } });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`stop-motion-ui failed on ${part} (status ${r.status})`);
  const runs = readdirSync(dir).filter((d) => d.startsWith('run-')).map((d) => join(dir, d)).filter((d) => existsSync(join(d, 'demo.mp4')));
  const latest = runs.sort((a, b) => statSync(join(b, 'demo.mp4')).mtimeMs - statSync(join(a, 'demo.mp4')).mtimeMs)[0];
  if (!latest) throw new Error(`no demo.mp4 under ${dir}`);
  const frames = spawnSync(process.execPath, [join(root, 'scripts', 'check-video-frames.mjs'), latest], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
  if (frames.status !== 0) throw new Error(`${part} is an empty segment (scripts/check-video-frames.mjs ${latest})`);
  clips.push(join(latest, 'demo.mp4'));
  console.log(`${part}: ${join(latest, 'demo.mp4')} ${seconds(join(latest, 'demo.mp4')).toFixed(1)} s`);
}

progress('join');
const list = join(outDir, 'parts.txt');
writeFileSync(list, clips.map((c) => `file '${c.replace(/\\/g, '/')}'`).join('\n') + '\n');
const video = join(outDir, 'gear-flight.mp4');
const j = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', video], { stdio: ['ignore', 'inherit', 'inherit'] });
if (j.status !== 0) throw new Error('ffmpeg could not join the parts');
console.log(`join: ${video} ${seconds(video).toFixed(1)} s`);

progress('audio');
const a = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', video], { encoding: 'utf8' });
if (!a.stdout.trim()) throw new Error(`${video} has no audio stream`);
const vd = spawnSync('ffmpeg', ['-hide_banner', '-i', video, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
const mean = Number(/mean_volume: (-?[\d.]+)/.exec(vd)?.[1]);
const max = Number(/max_volume: (-?[\d.]+)/.exec(vd)?.[1]);
if (!(mean > -60)) throw new Error(`${video} audio is silent or near silent (mean ${mean} dB)`);
console.log(`audio: ${a.stdout.trim()} stream, mean_volume ${mean} dB, max_volume ${max} dB`);
