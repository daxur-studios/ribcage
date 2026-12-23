import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadShorts, SHORTS } from './run.mjs';

// Use temporary files and child processes so tests never serve a page or invoke real speech.
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'explainer-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const scripts = join(cwd, 'scripts/explainers');
  mkdirSync(join(scripts, 'shorts'), { recursive: true });
  for (const file of ['run.mjs', 'stages.mjs', 'take.demo.mjs', 'threads.demo.mjs', 'craft-cases.mjs', '../serve.mjs', 'shorts/threads.mjs']) {
    copyFileSync(join(import.meta.dirname, file), join(scripts, file));
  }
  const page = join(cwd, 'dist/web/explainers/threads.html');
  mkdirSync(join(cwd, 'dist/web/explainers'), { recursive: true });
  writeFileSync(page, 'first');
  const cli = join(cwd, 'recorder.mjs');
  const lib = join(cwd, 'lib.mjs');
  writeFileSync(lib, `
    import { writeFileSync } from 'node:fs';
    export const kokoroSpeech = () => ({ synthesize({ text, outputPath }) {
      if (process.env.NO_SYNTH) throw new Error('unexpected synthesis');
      writeFileSync(outputPath, text.padEnd(21000));
    } });
    export const defineVideo = definition => definition;
  `);
  writeFileSync(cli, `
    import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { pathToFileURL } from 'node:url';
    if (import.meta.main) {
      const [action, source, , out] = process.argv.slice(2);
      const response = { ok: true, action, source, toolVersion: 'test' };
      if (action === 'doctor') {
        const { default: recipe } = await import(pathToFileURL(source));
        if (recipe.webServer.reuseExistingServer) throw new Error('server reuse');
      } else {
        const runDir = mkdtempSync(join(out, 'run-'));
        const scenarioDir = action === 'capture' ? join(runDir, 'scenario') : source;
        const resultPath = join(runDir, 'result.json');
        if (action === 'capture') mkdirSync(join(scenarioDir, 'frames'), { recursive: true });
        Object.assign(response, { runDir, scenarioDir, resultPath, sourceRetained: true, captureMode: 'continuous-browser-page' });
        if (action === 'render') response.source = 'wrong scenario';
        writeFileSync(resultPath, JSON.stringify(response));
      }
      console.log(JSON.stringify(response));
    }
  `);
  const out = join(cwd, 'artifacts/videos/explainers/threads');
  const take = id => join(out, 'take-' + id);
  function run(id, stage, extra = {}) {
    return spawnSync(process.execPath, ['scripts/explainers/run.mjs', 'threads', ...stage ? ['--stage', stage] : []], {
      cwd, encoding: 'utf8', env: { ...process.env, EXPLAINER_TAKE: id, STOP_MOTION_CLI: cli,
        STOP_MOTION_LIB: pathToFileURL(lib).href, ...extra },
    });
  }
  return { run, take, page, scripts };
}

test('independent snapshots and speech cache survive interleaved takes and a rebuild', t => {
  const { run, take, page, scripts } = fixture(t);
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  const first = run(a, 'prepare');
  assert.equal(first.status, 0, first.stderr);
  writeFileSync(page, 'second');
  const repeat = run(b, 'prepare', { NO_SYNTH: '1' });
  assert.equal(repeat.status, 0, repeat.stderr);
  const shortFile = join(scripts, 'shorts/threads.mjs');
  const original = SHORTS.threads.segments[0][1];
  writeFileSync(shortFile, readFileSync(shortFile, 'utf8').replace(original, 'new line'));
  const changed = run(c, 'prepare');
  assert.equal(changed.status, 0, changed.stderr);
  for (const [id, expectedPage, speech] of [[a, 'first', original], [b, 'second', original], [c, 'second', 'new line']]) {
    assert.equal(readFileSync(join(take(id), 'dist/web/explainers/threads.html'), 'utf8'), expectedPage);
    assert.equal(readFileSync(join(take(id), 'artifacts/videos/explainers/threads/audio/intro.wav'), 'utf8').trim(), speech);
  }
  assert.match(run(a, 'capture').stderr, /does not match/);
});

test('capture and render reject missing, repeated and mismatched receipts', t => {
  const { run, take } = fixture(t);
  const a = randomUUID(), b = randomUUID();
  assert.notEqual(run(a, 'capture').status, 0);
  for (const id of [a, b]) {
    const result = run(id, 'prepare');
    assert.equal(result.status, 0, result.stderr);
  }
  const capture = run(a, 'capture');
  assert.equal(capture.status, 0, capture.stderr);
  assert.match(run(a, 'capture').stderr, /already recorded/);
  copyFileSync(join(take(a), 'captured.json'), join(take(b), 'captured.json'));
  assert.match(run(b, 'render').stderr, /Unexpected capture receipt/);
  assert.match(run(a, 'render').stderr, /Unexpected recorder output/);
});

test('bad take IDs and a queued all-in-one run fail before starting work', t => {
  const { run } = fixture(t);
  assert.match(run('../bad', 'prepare').stderr, /UUID/);
  assert.match(run('', null, { AE_QUEUE_TICKET: 'outer' }).stderr, /staged launcher/);
});

test('Threads requires all four flight paths even with a bright header', t => {
  if (spawnSync('ffmpeg', ['-version']).error?.code === 'ENOENT') return t.skip('FFmpeg required');
  const dir = mkdtempSync(join(tmpdir(), 'threads-frame-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const sample = join(dir, 'frame.pgm');
  writeFileSync(join(dir, 'timeline.json'), JSON.stringify({
    segments: [{ id: 'intro', outputStart: 0, outputDuration: 0.0001 }],
  }));
  const pixels = Buffer.alloc(720 * 1280);
  pixels.fill(240, 0, 720 * 200);
  function check(expected) {
    writeFileSync(sample, Buffer.concat([Buffer.from('P5\n720 1280\n255\n'), pixels]));
    const result = spawnSync(process.execPath, [
      join(import.meta.dirname, '../check-video-frames.mjs'), sample, '--threads-grid',
    ], { encoding: 'utf8' });
    assert.equal(result.status, expected, result.stderr);
    assert.match(result.stdout, expected ? /EMPTY/ : /intro: .* ok/);
  }
  check(1);
  for (const x of [121, 273, 425, 577]) {
    for (let y = 400; y < 500; y++) pixels.fill(200, 720 * y + x - 8, 720 * y + x + 8);
    if (x === 425) check(1);
  }
  check(0);
});

test('auto-discovered shorts all resolve to existing recipe files and reject malformed modules', async (t) => {
  const names = Object.keys(SHORTS);
  assert.ok(names.length > 0, 'expected at least one discovered short');
  for (const [name, short] of Object.entries(SHORTS)) {
    const recipe = (short.recipe ?? short.audio) + '.demo.mjs';
    assert.ok(existsSync(join(import.meta.dirname, recipe)), `${name}: missing recipe ${recipe}`);
  }
  const badDir = mkdtempSync(join(tmpdir(), 'bad-shorts-'));
  t.after(() => rmSync(badDir, { recursive: true, force: true }));
  writeFileSync(join(badDir, 'broken.mjs'), 'export default { audio: "broken", segments: [] };\n');
  await assert.rejects(() => loadShorts(badDir), /Invalid explainer short definition in broken\.mjs/);
});
