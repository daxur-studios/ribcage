// Purpose: record the four Characters videos (plan 028, phase 28.10): assist and get-up, walking,
// injury and ejection, and the googly eyes. `run.mjs` names the video in `SHORT` and makes one
// narration clip per segment (local Kokoro).
// Usage: node scripts/explainers/run.mjs characters-<assist|walking|injury|eyes>
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here; Chrome (channel 'chrome').
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const short = process.env.SHORT ?? 'characters-assist';
const A = `../../artifacts/videos/characters/${short.slice('characters-'.length)}/audio/`;

/** Waits until the status lines say what `pattern` asks for. */
const says = (page, pattern) =>
  page.waitForFunction((source) => new RegExp(source).test(document.body.innerText), pattern.source, { timeout: 120000 });
const scene = (page, id) => page.selectOption('#scene', id);
/** Turns the camera's wheel over the picture: negative comes closer. */
async function zoom(page, ticks) {
  await page.locator('#canvas').hover();
  for (let i = 0; i < Math.abs(ticks); i++) await page.mouse.wheel(0, Math.sign(ticks) * 100);
}

/** Orbits the camera by dragging the picture sideways: negative swings it round to the front. */
async function orbit(page, dx) {
  const box = await page.locator('#canvas').boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 20 });
  await page.mouse.up();
}

/** Each video's segments, in order. */
const VIDEOS = {
  'characters-assist': {
    async stand(page, video) {
      await video.hold(3000);
    },
    async getup(page, video) {
      await video.click(page.locator('#knock'));
      await says(page, /human: [^\n]*[1-9]\d* get-ups/);
      await video.hold(2000);
    },
    async ragdoll(page, video) {
      await page.locator('#assist').fill('0');
      await video.hold(6000);
    },
    async back(page, video) {
      await page.locator('#assist').fill('1');
      await video.hold(7000);
    },
  },
  'characters-walking': {
    async flat(page, video) {
      await video.hold(4000);
      await video.click(page.locator('#left'));
      await video.click(page.locator('#left'));
      await video.hold(4000);
    },
    async slope(page, video) {
      await scene(page, 'slope');
      await video.hold(9000);
    },
    async rocks(page, video) {
      await scene(page, 'rocks');
      await video.hold(9000);
    },
    async crowd(page, video) {
      await scene(page, 'crowd');
      await says(page, /hash 0x/);
      await video.hold(1500);
    },
  },
  'characters-injury': {
    async drop(page, video) {
      await scene(page, 'drop');
      await says(page, /hash 0x/);
      await video.hold(1000);
    },
    async crash(page, video) {
      await scene(page, 'crash');
      await says(page, /hash 0x/);
      await video.hold(1000);
    },
    async rover(page, video) {
      await scene(page, 'rover');
      await says(page, /thrown out/);
      await video.hold(3000);
    },
    async hash(page, video) {
      await says(page, /hash 0x/);
      await video.hold(1000);
    },
  },
  'characters-eyes': {
    async close(page, video) {
      await orbit(page, -80);
      await zoom(page, -13);
      await video.hold(5000);
    },
    async knock(page, video) {
      await video.click(page.locator('#knock'));
      await video.hold(7000);
    },
    async toss(page, video) {
      await page.selectOption('#follow', 'cat');
      await orbit(page, -80);
      await video.hold(1500);
      await video.click(page.locator('#toss'));
      await video.hold(4000);
    },
    async off(page, video) {
      await video.click(page.locator('#eyes'));
      await video.hold(1500);
      await video.click(page.locator('#eyes'));
      await video.hold(1000);
    },
  },
};

const beats = VIDEOS[short];
if (!beats) throw new Error(`no Characters video named ${short}`);

export default defineVideo({
  baseURL: 'http://127.0.0.1:5188',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5188'],
    url: 'http://127.0.0.1:5188/web/characters.html',
    reuseExistingServer: true,
  },
  segments: Object.keys(beats).map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/characters.html');
    await page.waitForFunction(() => typeof window.advance === 'function', null, { timeout: 60000 });
  },
  async run({ page, video }) {
    for (const [id, beat] of Object.entries(beats)) await video.segment(id, () => beat(page, video));
  },
});
