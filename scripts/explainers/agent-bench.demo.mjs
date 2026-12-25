import { fileURLToPath } from 'node:url';

const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5199';
const route = '/web/agent-bench.html?stepped=1';

const lines = {
  intro: 'This is an AI agent designing a lander inside RibCage, with no access to the physics source code. Attempt one drops the stock four thousand six hundred kilogram hopper at five metres a second onto rough terrain. Thirty seven beams snap and it tips onto its side.',
  preflight: 'Instead of raw coordinates, RibCage returns a compact Markdown report naming each broken part. On attempts two and three, pre-flight catches invalid leg geometry and an over-budget engine before spending a single physics tick.',
  attempt4: 'By attempt four, the agent has trimmed mass to two thousand eight hundred seventy kilograms and switched the engine to aluminium. The craft validates and drops, but the softer legs bottom out on rough terrain and snap twenty two beams.',
  attempt5: 'Reading that strain report, the agent lowers the centre of mass and matches leg stiffness to the impact energy. Attempt five lands cleanly on rough terrain. The crush bays yield in magenta to absorb the shock, zero beams break, and it settles under two degrees of tilt.',
  outro: 'Five turns from crash to clean pass, driven purely by part-attributed telemetry and deterministic physics.',
};

export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate((t) => window.stepAgentBench?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5199'],
    url: base + '/web/agent-bench.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({
    id,
    audio: `../../artifacts/videos/agent-bench/audio/${id}.wav`,
    narration: text,
    caption: text,
  })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const select = (idx) => page.evaluate((i) => window.selectAttempt?.(i), idx);
    const waitSim = (sec) =>
      video.advanceUntil(
        () => page.evaluate((s) => (window.agentBenchState?.()?.simTime ?? 0) >= s, sec),
        { maxFrames: 400, timeoutMs: 300_000 },
      );

    await video.segment('intro', async () => {
      await select(0);
      await waitSim(3.4);
    });
    await video.segment('preflight', async () => {
      await select(1);
      await video.hold(3200);
      await select(2);
      await video.hold(2800);
    });
    await video.segment('attempt4', async () => {
      await select(3);
      await waitSim(3.0);
    });
    await video.segment('attempt5', async () => {
      await select(4);
      await waitSim(3.2);
    });
    await video.segment('outro', async () => {
      await waitSim(4.3);
    });
  },
});
