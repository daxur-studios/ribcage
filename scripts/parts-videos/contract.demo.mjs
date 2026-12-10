// Purpose: record the part contract video (plan 018, phase 18.2): the Parts page's "Part contract" view on several parts.
// Each segment holds as long as its narration clip plus a short tail (read from the wav with ffprobe), and starts only
// once the page says every labelled datum and the centre of mass are inside the picture (`data-subject="on"`).
// Usage: node scripts/parts-videos/run.mjs contract
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SHORTS } from './narration.mjs';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
const { defineVideo } = await import(lib);

const A = '../../artifacts/videos/parts/contract/audio/';
const PORT = 5293;
// Segment id: the parts it shows, one after another within the segment.
const SHOW = { intro: ['engine'], engine: ['engine'], tank: ['tank'], wing: ['wing'], gear: ['legstrut', 'legcarriage'], wheel: ['wheel'], close: ['chassis'] };
const IDS = SHORTS.contract.map(([id]) => id);
const seconds = (id) => {
  const wav = fileURLToPath(new URL(A + id + '.wav', import.meta.url));
  const d = Number.parseFloat(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' }).stdout);
  if (!(d > 0)) throw new Error(`cannot read the length of ${wav}`);
  return d;
};

const subject = (page) => page.waitForFunction(() => document.documentElement.dataset.subject === 'on', null, { timeout: 20000 });
/** Fails the recording when the subject has left the picture by the end of a hold. */
const stillOn = async (page, what) => {
  if ((await page.evaluate(() => document.documentElement.dataset.subject)) !== 'on') throw new Error(`${what}: the part's datums left the picture`);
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
    await page.goto('/web/parts.html?view=contract&part=engine&spin=1');
    await page.waitForFunction(() => document.documentElement.dataset.state === 'ready', null, { timeout: 60000 });
    await subject(page);
  },
  async run({ page, video }) {
    for (const id of IDS) {
      const parts = SHOW[id];
      const hold = Math.ceil((seconds(id) + 0.8) * 1000);
      await page.selectOption('#part', parts[0]);
      await subject(page);
      await video.segment(id, async () => {
        const each = Math.floor(hold / parts.length);
        for (let k = 0; k < parts.length; k++) {
          if (k > 0) {
            await page.selectOption('#part', parts[k]);
            await subject(page);
          }
          await video.hold(each);
          await stillOn(page, `${id} ${parts[k]}`);
        }
      });
    }
  },
});
