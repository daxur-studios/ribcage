// Purpose: record the Controls short (plan 023, phase 23.9): the craft page's control-part scenes in
// the Rockets, Control and Flight groups, each with a button for every action. Gimbal hold, RCS
// turn, the chute landing and torn chute, the airbrake, the moving surfaces and grid fin steering.
// Four runs check the page ends on the 23.8 recordings' hashes (test/control-page.test.ts pins all seven in Node);
// the RCS and grid-fin pilots use Math.atan2 and Math.acos, which Chrome rounds differently from Node, so those two
// are not checked here.
// Each segment is narrated (local Kokoro, made by `node scripts/explainers/run.mjs controls`).
// Usage: node scripts/explainers/run.mjs controls
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here; Chrome (channel 'chrome').
// Shortcut: the grid-fin booster flies with its legs off, so it hits rather than lands.
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

// `run.mjs` names the video in `SHORT`: the rockets half (gimbal, RCS, grid fins) or the surfaces half
// (chutes, airbrake, moving surfaces), since the recorder caps one video at 120 s.
const part = process.env.SHORT === 'controls-surfaces' ? 'surfaces' : 'rockets';
const A = `../../artifacts/videos/controls/${part}/audio/`;
/** The 23.8 recordings' final hashes, which test/control-page.test.ts pins for the same runs. */
const HASH = {
  gimbal: '0x6403a366b11efcd1',
  torn: '0x8618610b37cf074f',
  airbrake: '0xc6209e8dd8c23904',
  surfaces: '0x3019a0ab92e2207c',
};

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
 * box ever leaves the canvas or shrinks below `MIN_BOX_PX` tall.
 */
const MIN_BOX_PX = 40;
async function framed(page, id, body) {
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
  if (got !== want) throw new Error(`${what}: the page ended on ${got}, the recording has ${want}`);
  console.log(`${what}: ${got}, as the recording`);
}
const press = (video, page, id) => video.click(page.locator(`#mech button[data-mech="${id}"]`));
/** Resumes a paused run until it pauses again at `step`. */
async function runTo(page, video, step) {
  await page.evaluate((n) => window.__ribcage.stopAt(n), step);
  await video.click(page.locator('#pause'));
}

const SEGMENTS = {
  rockets: [
    { id: 'gimbal', audio: A + 'gimbal.wav', narration: 'gimbal', caption: 'Gimbal hold' },
    { id: 'gimbalwait', caption: 'holding upright in a side wind', fitSeconds: 3 },
    { id: 'gimbaloff', audio: A + 'gimbaloff.wav', narration: 'gimbaloff', caption: 'Gimbal off' },
    { id: 'gimbaltip', caption: 'the wind tips it', fitSeconds: 4 },
    { id: 'rcs', audio: A + 'rcs.wav', narration: 'rcs', caption: 'RCS turn' },
    { id: 'rcswait', caption: 'turning 90°', fitSeconds: 3 },
    { id: 'rcsturn', audio: A + 'rcsturn.wav', narration: 'rcsturn', caption: 'Turn −90°' },
    { id: 'rcsback', caption: 'turning back', fitSeconds: 4 },
    { id: 'gridfin', audio: A + 'gridfin.wav', narration: 'gridfin', caption: 'Grid fin steering (legs off)' },
    { id: 'gridfinwait', caption: 'steering for a point 40 m aside', fitSeconds: 8 },
  ],
  surfaces: [
    { id: 'chute', audio: A + 'chute.wav', narration: 'chute', caption: 'Chute landing' },
    { id: 'chutewait', caption: 'reefed, then open, down to the ground', fitSeconds: 8 },
    { id: 'torn', audio: A + 'torn.wav', narration: 'torn', caption: 'Chute torn' },
    { id: 'tornwait', caption: 'the lines snap', fitSeconds: 5 },
    { id: 'airbrake', audio: A + 'airbrake.wav', narration: 'airbrake', caption: 'Airbrake' },
    { id: 'airbrakewait', caption: 'open at 1 s, stowed at 2.5 s', fitSeconds: 4 },
    { id: 'surfaces', audio: A + 'surfaces.wav', narration: 'surfaces', caption: 'Moving surfaces' },
    { id: 'surfaceswait', caption: 'flap, aileron, then the flap tears off', fitSeconds: 6 },
    { id: 'close', audio: A + 'close.wav', narration: 'close', caption: 'same hashes as the recordings' },
  ],
};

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
  segments: SEGMENTS[part],
  async ready(page) {
    await load(page, part === 'rockets' ? 'scene=gimbalhold&stopat=360' : 'scene=chuteland&stopat=2700');
  },
  // Narrated beats are short (the recorder holds them for the speech while the run goes on); the
  // long stretches are fast-forward segments.
  async run({ page, video }) {
    if (part === 'rockets') {
      await video.segment('gimbal', () => framed(page, 'gimbal', async () => { await video.hold(500); }));
      await video.segment('gimbalwait', () => framed(page, 'gimbalwait', async () => {
        same('gimbal hold at step 360', await pausedAt(page, 360), HASH.gimbal);
      }));
      await video.segment('gimbaloff', () => framed(page, 'gimbaloff', async () => {
        await press(video, page, 'gimbal');
        await runTo(page, video, 900);
        await video.hold(500);
      }));
      await video.segment('gimbaltip', () => framed(page, 'gimbaltip', async () => { await pausedAt(page, 900); }));
      await load(page, 'scene=rcsturn&stopat=360');
      await video.segment('rcs', () => framed(page, 'rcs', async () => { await video.hold(500); }));
      await video.segment('rcswait', () => framed(page, 'rcswait', async () => {
        // No hash check: the RCS controller reads its heading with Math.atan2, which Chrome and Node round differently
        // (about 1 call in 6 by an ulp), so a live browser run parts from the Node recording near step 95.
        await pausedAt(page, 360);
      }));
      await video.segment('rcsturn', () => framed(page, 'rcsturn', async () => {
        await press(video, page, 'right');
        await runTo(page, video, 900);
        await video.hold(500);
      }));
      await video.segment('rcsback', () => framed(page, 'rcsback', async () => { await pausedAt(page, 900); }));
      await load(page, 'scene=gridfin&stopat=1400');
      await video.segment('gridfin', () => framed(page, 'gridfin', async () => { await video.hold(500); }));
      await video.segment('gridfinwait', () => framed(page, 'gridfinwait', async () => { await pausedAt(page, 1400); }));
      return;
    }
    await video.segment('chute', () => framed(page, 'chute', async () => { await video.hold(500); }));
    await video.segment('chutewait', () => framed(page, 'chutewait', async () => { await pausedAt(page, 2700); }));
    await load(page, 'scene=chutetorn&stopat=721');
    await video.segment('torn', () => framed(page, 'torn', async () => { await video.hold(500); }));
    await video.segment('tornwait', () => framed(page, 'tornwait', async () => {
      same('chute torn at step 721', await pausedAt(page, 721), HASH.torn);
    }));
    await load(page, 'scene=airbrake&stopat=240');
    await video.segment('airbrake', () => framed(page, 'airbrake', async () => { await video.hold(500); }));
    await video.segment('airbrakewait', () => framed(page, 'airbrakewait', async () => {
      same('airbrake at step 240', await pausedAt(page, 240), HASH.airbrake);
    }));
    await load(page, 'scene=surfaces&stopat=600');
    await video.segment('surfaces', () => framed(page, 'surfaces', async () => { await video.hold(500); }));
    await video.segment('surfaceswait', () => framed(page, 'surfaceswait', async () => {
      same('moving surfaces at step 600', await pausedAt(page, 600), HASH.surfaces);
    }));
    await video.segment('close', () => framed(page, 'close', async () => { await video.hold(1500); }));
  },
});
