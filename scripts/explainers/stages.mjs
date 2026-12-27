// Each invocation works on one take. A standalone run uses the same three steps in order.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '../..');
const stages = ['prepare', 'capture', 'render'];
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2), { flag: 'wx' });
const digest = data => createHash('sha256').update(data).digest('hex');
const validClip = file => existsSync(file) && statSync(file).size > 20_000;
const progress = (done, total, message) => console.log(JSON.stringify({ type: 'progress', done, total, unit: 'steps', message }));

function command(exe, args, stdio = 'inherit') {
  const result = spawnSync(exe, args, { cwd: root, stdio, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error([exe, args[0], 'failed', result.signal ?? result.status, result.stdout, result.stderr].join(' '));
  }
  return result;
}

function recorder(action, source, out) {
  const cli = process.env.STOP_MOTION_CLI
    ? resolve(process.env.STOP_MOTION_CLI)
    : resolve(dirname(fileURLToPath(import.meta.resolve('@daxur-studios/stop-motion-ui'))), '../bin/stop-motion-ui.mjs');
  // On a busy machine the encode alone can pass 15 minutes. The recorder stops a stuck one itself.
  const args = action === 'doctor' ? [] : ['--out', out, '--fps', '30', '--timeout-ms', action === 'render' ? '2700000' : '900000'];
  const result = JSON.parse(command(process.execPath, [cli, action, source, ...args, '--json'], ['ignore', 'pipe', 'inherit']).stdout);
  if (!result.ok) throw new Error('Recorder failed: ' + JSON.stringify(result));
  if (action !== 'doctor' && (result.action !== action || result.source !== source ||
      dirname(result.runDir) !== out || !/^run-[\w-]+$/.test(basename(result.runDir)) ||
      result.resultPath !== join(result.runDir, 'result.json') || result.captureMode !== 'continuous-browser-page')) {
    throw new Error('Unexpected recorder output for ' + action);
  }
  return result;
}

// The web build clears dist before repopulating it. Refuse a snapshot that changed under the copy.
function fingerprint(dir) {
  const hash = createHash('sha256');
  for (const file of readdirSync(dir, { recursive: true }).sort()) {
    const path = join(dir, file);
    if (statSync(path).isFile()) hash.update(file).update(digest(readFileSync(path)));
  }
  return hash.digest('hex');
}

async function narrate(segments, out, audio, reuse) {
  mkdirSync(audio, { recursive: true });
  const provider = reuse ? null : (await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui')).kokoroSpeech();
  const cache = join(out, 'voice-cache');
  mkdirSync(cache, { recursive: true });
  for (const [i, [id, text]] of segments.entries()) {
    progress(i + 1, segments.length + 2, 'Narration ' + id);
    const wav = join(audio, id + '.wav');
    const key = digest(JSON.stringify(['kokoro', 'af_heart', text]));
    const cached = join(cache, key + '.wav');
    if (validClip(cached)) copyFileSync(cached, wav);
    else if (reuse) {
      // --no-voice explicitly requests previously supplied clips. Never seed the text cache with them.
      copyFileSync(join(out, 'audio', id + '.wav'), wav);
    } else {
      await provider.synthesize({ text, outputPath: wav, signal: AbortSignal.timeout(180_000) });
      if (!validClip(wav)) throw new Error('Empty narration: ' + id);
      const pending = cached + '.' + randomUUID();
      copyFileSync(wav, pending);
      renameSync(pending, cached);
    }
    if (!validClip(wav)) throw new Error('Empty narration: ' + id);
  }
}

function verify(run, ids, name, short) {
  if (run.video !== join(run.runDir, 'demo.mp4') || run.audioClips !== ids.length ||
      !read(join(run.runDir, 'timeline.json')).segments.length) {
    throw new Error('Missing video, narration clips or timeline');
  }
  const { stderr } = command('ffmpeg', [
    '-hide_banner', '-nostdin', '-i', run.video, '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-',
  ], 'pipe');
  const peak = Number(/max_volume:\s*([-\d.]+) dB/.exec(stderr)?.[1]);
  if (!Number.isFinite(peak) || peak <= -90) throw new Error('Missing or silent narration');
  console.log('Audio peak ' + peak + ' dB');
  const options = name === 'threads' ? ['--threads-grid'] : [];
  // A short whose sparsest scene is drawn but mostly background sets its own minimum share (the check's default is 3%).
  if (short.frameMin !== undefined) options.push('--min', String(short.frameMin));
  command(process.execPath, [join(root, 'scripts/check-video-frames.mjs'), run.runDir, ...options]);
}

export async function runExplainer(name, short, args) {
  const { values: flags } = parseArgs({ args, options: {
    stage: { type: 'string' }, 'no-voice': { type: 'boolean' }, 'skip-build': { type: 'boolean' },
  } });
  const stage = flags.stage;
  if (stage === undefined && process.env.AE_QUEUE_TICKET) {
    throw new Error('Bundled explainer inside a queue job. Use the staged launcher directly.');
  }
  const id = stage === undefined ? randomUUID() : process.env.EXPLAINER_TAKE;
  if (stage !== undefined && (!stages.includes(stage) || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))) {
    throw new Error('Expected --stage prepare|capture|render and EXPLAINER_TAKE (UUID)');
  }
  process.env.SHORT = name;
  const output = short.out ?? ['artifacts', 'videos', 'explainers', short.audio];
  const out = join(root, ...output);
  const take = join(out, 'take-' + id);
  const scripts = join(take, 'scripts', 'explainers');
  const recipe = (short.recipe ?? short.audio) + '.demo.mjs';
  const entry = join(scripts, 'take.demo.mjs');
  const audioDir = join(take, ...output, 'audio');
  const ids = short.segments.map(([key]) => key);
  const identity = digest(JSON.stringify({ id, name, short, audioDir }));
  const prepared = join(take, 'prepared.json');
  const captured = join(take, 'captured.json');
  const snapshot = join(take, 'dist');
  console.log('Take ' + take);

  if (!stage || stage === 'prepare') {
    progress(0, ids.length + 2, 'Snapshot page and recipe');
    const page = short.page ?? join('explainers', short.audio + '.html');
    const dist = join(root, 'dist');
    if (!existsSync(join(dist, 'web', page)) && !stage && !flags['skip-build']) {
      command(process.execPath, [join(root, 'scripts/build-web.mjs')]);
    }
    if (!existsSync(join(dist, 'web', page))) throw new Error('Build the page and scene data before recording: ' + page);
    mkdirSync(out, { recursive: true });
    mkdirSync(take);
    const build = fingerprint(dist);
    cpSync(dist, snapshot, { recursive: true });
    if (fingerprint(snapshot) !== build || !existsSync(join(snapshot, 'web', page))) throw new Error('Web build changed during snapshot');
    mkdirSync(scripts, { recursive: true });
    for (const file of [recipe, 'craft-cases.mjs', 'take.demo.mjs', '../serve.mjs']) {
      copyFileSync(join(import.meta.dirname, file), join(scripts, file));
    }
    write(join(take, 'inputs.json'), { recipe, audioDir, ids });
    await narrate(short.segments, out, audioDir, flags['no-voice']);
    progress(ids.length + 1, ids.length + 2, 'Check recorder');
    const { toolVersion } = recorder('doctor', entry);
    write(prepared, { identity, toolVersion, build });
  }

  const inputs = read(prepared);
  if (inputs.identity !== identity) throw new Error('Prepared take does not match this explainer');
  if (!stage || stage === 'capture') {
    progress(0, 1, 'Record continuous take');
    if (existsSync(captured)) throw new Error('Take already recorded');
    const result = recorder('capture', entry, take);
    if (result.toolVersion !== inputs.toolVersion || result.scenarioDir !== join(result.runDir, 'scenario')) {
      throw new Error('Capture did not match prepared take');
    }
    write(captured, { identity, run: basename(result.runDir) });
  }

  if (!stage || stage === 'render') {
    const receipt = read(captured);
    if (receipt.identity !== identity || !/^run-[\w-]+$/.test(receipt.run)) throw new Error('Unexpected capture receipt');
    const runDir = join(take, receipt.run);
    const scenario = join(runDir, 'scenario');
    const capture = read(join(runDir, 'result.json'));
    if (!capture.ok || capture.action !== 'capture' || capture.source !== entry || capture.scenarioDir !== scenario ||
        capture.runDir !== runDir || capture.toolVersion !== inputs.toolVersion || !capture.sourceRetained) {
      throw new Error('Capture does not belong to this take or was already rendered');
    }
    progress(0, 2, 'Encode recorded frames');
    const result = recorder('render', scenario, out);
    if (result.scenarioDir !== scenario || result.toolVersion !== inputs.toolVersion) throw new Error('Render source mismatch');
    progress(1, 2, 'Verify audio and frames');
    verify(result, ids, name, short);
    // Match the one-shot recorder's retention policy only after both checks pass.
    rmSync(join(scenario, 'frames'), { recursive: true, force: true });
    for (const run of [capture, result]) {
      writeFileSync(join(run.runDir, 'result.json'), JSON.stringify({ ...run, sourceRetained: false }, null, 2));
    }
    console.log('clip: ' + result.video);
  }
}
