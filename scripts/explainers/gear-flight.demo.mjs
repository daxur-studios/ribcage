// Purpose: record the gear-flight demo (plan 017, phase 17.6): the craft page's Flight group, narrated.
// The recorder caps one video at 120 s and keeps every second between segments, so a scene that jumps thousands
// of steps before it draws would fill the cap with loading. So each segment is its own recording, picked by
// GEAR_FLIGHT_PART (a segment id), loaded in ready() before capture starts, and scripts/explainers/gear-flight.mjs
// joins the seven clips in order: the recorded runway flight (take-off, the circuit, the landing), Fly it yourself
// (live, keys z, down arrow, g, b), then the three crash replays.
// A replayed scene loads with ?steps=N&jump=1 (the page runs to step N before it draws, then waits paused), and the
// segment presses Resume, so every frame shown is the live page playing the real recording; no physics is faked.
// Each segment holds at least as long as its narration clip plus a 5 s tail, read from the wav with ffprobe.
// Usage: node scripts/explainers/gear-flight.mjs (narrates, records the seven segments, joins and checks them)
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here.
import { spawnSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const env = process.env.STOP_MOTION_LIB;
const lib = env ? (isAbsolute(env) ? pathToFileURL(env).href : env) : '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

/** The words spoken in each segment, by part; the helper narrates them with local Kokoro, one clip each. */
export const NARRATION = {
  1: [
    ['takeoff', 'This is the reference plane with landing gear, on the craft page. Runway flight replays a recorded flight, checked against its hash as it plays. The plane rolls down the runway on its own wheels, gathers speed, and lifts off at about thirty six metres a second. Every part of it is live beams, which can bend and break.'],
    ['circuit', 'Now the circuit, in level flight at forty metres a second and about fifty metres up. The flat field is only eight hundred metres long, so out here the plane flies over empty space. In this recorded flight the gear stays down the whole way. Folding it in the air rolled and turned the plane, and the circuit after that never lined up with the runway again. So that check is still open, and the fold is shown later, by hand.'],
    ['landing', 'Back on final. The plane comes down, flares, and touches down at about half a metre a second. The shock struts take the landing, the brakes come on, and it rolls to a stop about three hundred metres on. Nothing breaks, and the page reports the replay identical to the recording.'],
  ],
  2: [
    ['flyit', 'Fly it yourself is live, not a replay. Press Z for full throttle. The down arrow, or S, pulls the nose up. Once in the air, press G to retract the gear: the status line goes from retracting to gear up. Press G again to deploy it. B puts the wheel brakes on, and B again lets them off.'],
    ['gearup', 'Now three crashes, each replayed from its recording. First, a gear-up landing. The gear folds late, on a straight final, as you see here, and the plane comes in on its belly at thirty seven metres a second. It slides about a hundred and sixty metres and stops. Nothing breaks.'],
    ['hardland', 'Second, a hard landing. The plane comes in steep with no flare, sinking at six metres a second. The main gear bracket is a weak link on purpose, and it snaps. The leg breaks away as a separate piece, and the plane slides to a stop.'],
    ['wingfold', 'Last, a soft crash with one wing root cut down to two beams. The wing folds up against the fuselage. Each of these replays ends on its recorded hash, in the browser and in Node.'],
  ],
};

/** Segment ids in video order. */
export const ORDER = [...NARRATION[1], ...NARRATION[2]].map((s) => s[0]);
const PART = ORDER.includes(process.env.GEAR_FLIGHT_PART) ? process.env.GEAR_FLIGHT_PART : ORDER[0];
const A = '../../artifacts/videos/gear-flight/audio/';
const IDS = [PART];
const seconds = (id) => {
  const wav = fileURLToPath(new URL(A + id + '.wav', import.meta.url));
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' });
  const d = Number.parseFloat(r.stdout);
  if (!(d > 0)) throw new Error(`cannot read the length of ${wav}`);
  return d;
};
// Read when the recording starts, so the helper can load NARRATION before the clips exist.
const TAIL = 5; // seconds of picture after each clip ends, to watch the scene settle
const hold = (id) => Math.ceil((seconds(id) + TAIL) * 1000);

// id, the page query it opens (a recorded scene jumps to its first step, paused), and the step to start from
const SCENES = {
  takeoff: 'scene=flightrun&steps=240&jump=1&pace=1&slow=0',
  circuit: 'scene=flightrun&steps=5200&jump=1&pace=2&slow=0',
  landing: 'scene=flightrun&steps=14300&jump=1&pace=2&slow=0',
  flyit: 'scene=flyit&pace=1&slow=0',
  gearup: 'scene=gearup&steps=3240&jump=1&pace=1&slow=0',
  hardland: 'scene=hardland&steps=4520&jump=1&pace=1&slow=0',
  wingfold: 'scene=wingfold&steps=1&jump=1&pace=0.25&slow=0',
};

const PORT = 5188;
export default defineVideo({
  baseURL: `http://127.0.0.1:${PORT}`,
  viewport: { width: 1280, height: 800 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), String(PORT)],
    url: `http://127.0.0.1:${PORT}/web/craft.html`,
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await open(page, SCENES[IDS[0]]);
  },
  async run({ page, video }) {
    for (const [i, id] of IDS.entries()) {
      if (i > 0) await open(page, SCENES[id]);
      await video.segment(id, async () => {
        if (id === 'flyit') await flyIt(page, video, hold(id));
        else {
          await video.hold(700);
          await video.click(page.locator('#pause'));
          await video.hold(Math.max(500, hold(id) - 700));
        }
      });
    }
  },
});

/** Opens a scene and waits until the page has drawn it (its status line carries a hash). */
async function open(page, query) {
  await page.goto(`/web/craft.html?${query}`);
  await page.waitForFunction(() => /hash 0x/.test(document.getElementById('status')?.textContent ?? ''), null, { timeout: 300000, polling: 250 });
}

/** The status line's numbers (step, speed, height, gear) and the readout's climb rate. */
async function status(page) {
  const s = (await page.textContent('#status')) ?? '';
  const ro = (await page.textContent('#readout')) ?? '';
  const num = (re, t) => Number(re.exec(t)?.[1] ?? 0);
  return { step: num(/step (\d+)/, s), speed: num(/speed ([\d.]+)/, s), height: num(/height ([\d.]+)/, s), climb: num(/climb (-?[\d.]+)/, ro), gear: /gear (\w+)/.exec(s)?.[1] ?? '' };
}

/**
 * Fly it yourself, flown with the keys as a person would: z for full throttle, the down arrow held briefly to
 * rotate, then light taps of the arrows to hold a low climb, g to retract once clear of the ground and g again
 * to deploy once the gear is up. The climb is kept low because the chase camera looks down toward the runway,
 * so a plane more than about 10 m up near the runway leaves the top of the picture. The keys go to the page as
 * keyboard events; the sim is live, so the timings are waited for on the status line, not counted.
 */
async function flyIt(page, video, hold) {
  const t0 = Date.now();
  const tap = async (key, ms) => {
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
  };
  let phase = 'roll';
  let upAt = 0;
  await video.hold(800);
  await page.keyboard.press('z');
  for (;;) {
    await page.waitForTimeout(250);
    const s = await status(page);
    if (Date.now() - t0 > 90000) throw new Error(`flyit: timed out in ${phase} at ${JSON.stringify(s)}`);
    if (phase === 'roll' && s.speed > ROTATE_SPEED) {
      phase = 'rotate';
      await tap('ArrowDown', PULL_MS);
      continue;
    }
    if (phase !== 'roll' && s.height > 1.5) {
      // Hold a shallow climb toward HOLD_HEIGHT: the further off, the longer the tap.
      const want = Math.max(-3, Math.min(3, (HOLD_HEIGHT - s.height) * 0.4));
      const err = s.climb - want;
      const ms = Math.min(240, Math.abs(err) * 60);
      if (ms > 30) await tap(err > 0 ? 'ArrowUp' : 'ArrowDown', ms);
    }
    if (phase === 'rotate' && s.height > 1.5) {
      phase = 'retract';
      await page.keyboard.press('g');
    } else if (phase === 'retract' && s.gear === 'up') {
      phase = 'up';
      upAt = Date.now();
    } else if (phase === 'up' && Date.now() - upAt > 700) {
      phase = 'deploy';
      await page.keyboard.press('g');
    } else if (phase === 'deploy' && s.gear === 'down') break;
  }
  await video.hold(Math.max(2500, hold - (Date.now() - t0)));
}
const ROTATE_SPEED = 34;
const PULL_MS = 600;
const HOLD_HEIGHT = 8;
