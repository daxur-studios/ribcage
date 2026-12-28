import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5217';
const lines = {
  hang: "This is a base in the clouds of Venus, six hundred metres long, with a runway down the middle. Twelve bags of helium hold it up. Nothing pins it in place: the gas in each bag presses on the fabric, and that is the lift.",
  below: "Every beam, cable and seam is live, and can break. Up here, fifty kilometres above the ground, the air is about as thick as on Earth.",
  one: "Now I tear one corner bag. The gas rushes out, and that corner starts to drop.",
  level: "Fans push back, and it lets go of ballast on the low side. It dips, and tips over by about ten degrees.",
  again: "A minute later it hangs nearly level again, on eleven bags.",
  middle: "Take out the four bags over the middle, and that is too much. The keel snaps, and the deck folds, with nothing scripted.",
  side: "And with four gone on one side, the whole base rolls over, and the deck tears itself apart.",
  sink: "The bags that are left still pull, so it does not fall like a stone. It sinks into the clouds.",
  end: "The strength of the steel, the cables and the fabric is my assumption, and so is the weight: it weighs what its bags can lift. The domes, houses and clouds are only drawn. Landing planes on it comes next.",
};
const open = async page => {
  await page.goto(`${base}/web/cloud-base.html?stepped=1`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepColony?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5217'],
    url: base + '/web/cloud-base.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/cloud-base/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const seconds = s => { let i = 0; const n = Math.round(s * 24); return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    // Steps the base on without recording, to `to` seconds after the button was pressed: a jump cut.
    const skip = to => page.evaluate(async end => {
      while (window.colonyTime() < end) { window.stepColony(100); await new Promise(r => setTimeout(r)); }
    }, to);
    await video.segment('hang', async () => { await seconds(5); await press('Runway'); await seconds(5); });
    await video.segment('below', async () => { await press('From below'); await seconds(4); });
    await video.segment('one', async () => { await press('Whole'); await press('Pop one bag'); await seconds(5); });
    await video.segment('level', async () => { await seconds(9); });
    await skip(60);
    await video.segment('again', async () => { await seconds(4); });
    await open(page);
    await video.segment('middle', async () => { await press('Pop the middle'); await seconds(9); });
    await open(page);
    await video.segment('side', async () => { await press('Pop one side'); await seconds(14); });
    await skip(48);
    await video.segment('sink', async () => { await seconds(7); });
    await video.segment('end', async () => { await seconds(5); });
  },
});
