// Purpose: record the custom part video (plan 018, phase 18.5): the Parts page's "Custom part" view, the grid fin, its
// three refused copies and the four-fin rocket flying. Each segment holds as long as its narration clip plus a short
// tail, and starts only once the page says its subject is in the picture (`data-subject="on"`).
// Usage: node scripts/parts-videos/run.mjs custom
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SHORTS } from './narration.mjs';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
const { defineVideo } = await import(lib);

const A = '../../artifacts/videos/parts/custom/audio/';
const PORT = 5294;
const SCENE = { fin: 'fin', refused: 'refused', flight: 'flight', close: 'fin' };
const IDS = SHORTS.custom.map(([id]) => id);
const seconds = (id) => {
  const wav = fileURLToPath(new URL(A + id + '.wav', import.meta.url));
  const d = Number.parseFloat(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' }).stdout);
  if (!(d > 0)) throw new Error(`cannot read the length of ${wav}`);
  return d;
};

const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.state === 'ready' && document.documentElement.dataset.subject === 'on', null, { timeout: 30000 });
const stillOn = async (page, what) => {
  if ((await page.evaluate(() => document.documentElement.dataset.subject)) !== 'on') throw new Error(`${what}: the subject left the picture`);
};

export default defineVideo({
  baseURL: `http://127.0.0.1:${PORT}`,
  viewport: { width: 1280, height: 860 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), String(PORT)],
    url: `http://127.0.0.1:${PORT}/web/parts.html`,
    reuseExistingServer: false,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/parts.html?view=custom&scene=fin&spin=1');
    await ready(page);
  },
  async run({ page, video }) {
    for (const id of IDS) {
      const hold = Math.ceil((seconds(id) + 0.8) * 1000);
      if ((await page.inputValue('#scene')) !== SCENE[id]) await page.selectOption('#scene', SCENE[id]);
      await ready(page);
      if (id === 'flight') {
        // The flight drives the camera itself; start the segment as the run restarts on the pad.
        await page.evaluate(() => (document.querySelector('#scene').dispatchEvent(new Event('change'))));
        await ready(page);
      }
      await video.segment(id, async () => {
        await video.hold(hold);
        await stillOn(page, id);
      });
    }
  },
});
