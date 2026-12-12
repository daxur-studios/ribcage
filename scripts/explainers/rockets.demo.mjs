// Purpose: record the Rockets short (plan 021, phase 21.7): the craft page's Rockets group, with a
// fuel gauge per tank. Burn to empty (the clamped two-stage rocket drains its lower tank and flames
// out), the tall rocket burn, the Stage button on the pad, and the two-stage flight staging by itself.
// The pad and flight runs check the page ends on the hashes the headless tests pin (test/rocket-page.test.ts).
// Each segment is narrated (local Kokoro, made by `node scripts/explainers/run.mjs rockets`).
// Usage: node scripts/explainers/run.mjs rockets
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here; Chrome (channel 'chrome').
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/rockets/audio/';
/** The hashes test/rocket-page.test.ts pins for the same runs. */
const PAD_HASH = '0xc8265827d7673002';
const FLIGHT_HASH = '0xd923de23bfeb421f';

/** Waits until the live run is paused at `step`; returns the hash on the status line. */
async function pausedAt(page, step) {
  await page.waitForFunction(
    (s) => {
      const t = document.getElementById('status').textContent;
      return t.startsWith('paused') && t.includes(` step ${s} (`);
    },
    step,
    { timeout: 300000 },
  );
  const m = /hash (0x[0-9a-f]+)/.exec(await page.locator('#status').textContent());
  if (!m) throw new Error('no hash on the status line');
  return m[1];
}
/** Loads a scene between segments and waits for its first steps, so no segment holds a blank page. */
async function load(page, query) {
  const q = new URLSearchParams(query);
  const shown = await page.evaluate(() => window.__ribcage?.subject?.()?.step ?? null).catch(() => null);
  if (shown === null) {
    await page.goto(`/web/craft.html?${query}`);
    await stepAtLeast(page, 2);
  } else {
    // Later scenes switch in the page, through the picker: a reload would put a blank canvas on film.
    await page.evaluate((n) => window.__ribcage.stopAt(n), Number(q.get('stopat')));
    await page.selectOption('#scene', q.get('scene'));
    await page.waitForFunction((was) => {
      const s = window.__ribcage.subject();
      return s !== null && s.step >= 2 && s.step < was;
    }, shown, { timeout: 60000 });
  }
  // The screencast trails the page by a few frames; let the first drawn frames reach it before a segment opens.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(600);
}
/** Waits until the run has reached `step` (running or not). */
async function stepAtLeast(page, step) {
  await page.waitForFunction(
    (s) => Number(/ step (\d+) \(/.exec(document.getElementById('status').textContent)?.[1] ?? -1) >= s,
    step,
    { timeout: 300000 },
  );
}
/**
 * Samples the page's filmed craft (`__ribcage.subject()`) every 100 ms while `body` runs and fails the take if the craft's
 * box ever leaves the canvas or shrinks below `MIN_BOX_PX` tall: a blank or lost view stops the recording here instead
 * of costing a watch-through. The page reports the followed vessel after a split.
 */
const MIN_BOX_PX = 40;
async function framed(page, id, body) {
  // Sampled from here, not by a page timer: the recorder holds page timers in fast-forward segments.
  const f = { worst: 1, smallest: Infinity, at: -1, samples: 0 };
  let done = false;
  const sampler = (async () => {
    while (!done) {
      const s = await page.evaluate(() => window.__ribcage?.subject?.() ?? null).catch(() => null);
      if (s) {
        f.samples++;
        if (s.onScreen < f.worst) { f.worst = s.onScreen; f.at = s.step; }
        f.smallest = Math.min(f.smallest, s.screen.h);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  try { await body(); } finally { done = true; await sampler; }
  if (f.samples === 0) throw new Error(`${id}: the page reported no craft to film`);
  if (f.worst < 1 || f.smallest < MIN_BOX_PX) {
    throw new Error(`${id}: the craft left the view (${Math.round(100 * f.worst)}% of its box on screen at step ${f.at}, smallest ${Math.round(f.smallest)} px tall)`);
  }
  console.log(`framing ${id}: in view for ${f.samples} samples, at least ${Math.round(f.smallest)} px tall`);
}
function same(what, got, want) {
  if (got !== want) throw new Error(`${what}: the page ended on ${got}, the test pins ${want}`);
  console.log(`${what}: ${got}, as the test pins`);
}

export default defineVideo({
  baseURL: 'http://127.0.0.1:5187',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5187'],
    url: 'http://127.0.0.1:5187/web/craft.html',
    reuseExistingServer: true,
  },
  segments: [
    { id: 'burn', audio: A + 'burn.wav', narration: 'burn', caption: 'Burn to empty' },
    { id: 'burnwait', caption: 'burning the lower tank', fitSeconds: 4 },
    { id: 'empty', audio: A + 'empty.wav', narration: 'empty', caption: 'flameout: the tank is empty' },
    { id: 'tall', audio: A + 'tall.wav', narration: 'tall', caption: 'Tall rocket burn' },
    { id: 'tallwait', caption: 'to flameout', fitSeconds: 4 },
    { id: 'stage', audio: A + 'stage.wav', narration: 'stage', caption: 'Two-stage rocket: Stage' },
    { id: 'stagewait', caption: 'two vessels', fitSeconds: 3 },
    { id: 'liftoff', audio: A + 'liftoff.wav', narration: 'liftoff', caption: 'Two-stage flight' },
    { id: 'climb', caption: 'climbing on the lower engine', fitSeconds: 4 },
    { id: 'staged', audio: A + 'staged.wav', narration: 'staged', caption: 'staged at 400 m' },
    { id: 'coast', caption: 'the upper stage burns to empty', fitSeconds: 6 },
    { id: 'close', audio: A + 'close.wav', narration: 'close', caption: 'same hash as the headless test' },
  ],
  async ready(page) {
    await load(page, 'scene=burnempty&stopat=900');
  },
  // Narrated beats are 1x and short (the recorder holds them for the speech while the run goes on);
  // the long stretches are fast-forward segments, so a slow renderer only changes how much is cut.
  async run({ page, video }) {
    await video.segment('burn', () => framed(page, 'burn', async () => { await video.hold(500); }));
    await video.segment('burnwait', () => framed(page, 'burnwait', async () => { await pausedAt(page, 900); }));
    await video.segment('empty', () => framed(page, 'empty', async () => {
      const text = await page.locator('#readout').textContent();
      if (!/ 0 of 1500 kg fuel/.test(text)) throw new Error(`the tank is not empty: ${text}`);
      await video.hold(1500);
    }));
    await load(page, 'scene=rocketburn&stopat=720');
    await video.segment('tall', () => framed(page, 'tall', async () => {
      await video.hold(500);
    }));
    await video.segment('tallwait', () => framed(page, 'tallwait', async () => { await pausedAt(page, 720); }));
    await load(page, 'scene=twostage&stopat=120');
    await video.segment('stage', () => framed(page, 'stage', async () => {
      await pausedAt(page, 120);
      await video.click(page.locator('#mech button[data-mech="stage"]'));
      await page.evaluate(() => window.__ribcage.stopAt(240));
      await video.click(page.locator('#pause'));
      await video.hold(500);
    }));
    await video.segment('stagewait', () => framed(page, 'stagewait', async () => {
      same('two-stage pad, staged at step 120', await pausedAt(page, 240), PAD_HASH);
    }));
    await load(page, 'scene=stageflight&stopat=2749');
    await video.segment('liftoff', () => framed(page, 'liftoff', async () => {
      await video.hold(500);
    }));
    await video.segment('climb', () => framed(page, 'climb', async () => { await stepAtLeast(page, 470); }));
    await video.segment('staged', () => framed(page, 'staged', async () => { await video.hold(500); }));
    await video.segment('coast', () => framed(page, 'coast', async () => {
      same('two-stage flight', await pausedAt(page, 2749), FLIGHT_HASH);
    }));
    await video.segment('close', () => framed(page, 'close', async () => { await video.hold(1500); }));
  },
});
