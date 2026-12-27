// Purpose: takes the gallery pictures from the running app, so they always show the real examples.
// Run: node scripts/gallery-shots.mjs <app url>. Needs FFmpeg.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const base = process.argv[2];
if (!base) throw new Error('Pass the address the app is running at.');
const load = async (page) => {
  const slider = page.getByRole('slider', { name: 'Load' });
  await slider.focus();
  for (let tonnes = 0; tonnes < 75; tonnes += 5) await slider.press('ArrowRight');
};
const shots = {
  drop: (page) => page.getByRole('button', { name: 'Drop it' }).click(),
  bridge: load,
  blast: (page) => page.getByRole('button', { name: 'Set it off' }).click(),
};
mkdirSync('artifacts/gallery', { recursive: true });
mkdirSync('public/examples', { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu'] });
try {
  const jobs = Object.entries(shots).flatMap(([name, act]) => ['dark', 'light'].map((mode) => ({ name, act, mode })));
  for (const { name, act, mode } of jobs) {
    const page = await browser.newPage({ viewport: { width: 1300, height: 700 } });
    await page.addInitScript((mode) => localStorage.setItem('ui-theme', JSON.stringify({ scheme: 'hud', mode, density: 'comfortable' })), mode);
    await page.goto(`${base}/${name}`);
    await page.locator('rc-stage[data-ready=true]').waitFor();
    await act(page);
    // The picture is of the world alone.
    await page.addStyleTag({ content: 'rc-stage > :not(canvas), ui-sidebar { display: none !important }' });
    await page.waitForTimeout(name === 'bridge' ? 1700 : 4500);
    const png = `artifacts/gallery/${name}-${mode}.png`;
    await page.locator('rc-stage').screenshot({ path: png });
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', png, '-vf', 'crop=ih*1.28:ih*0.8,scale=800:500', '-quality', '82', `public/examples/${name}-${mode}.webp`]);
    await page.close();
  }
} finally {
  await browser.close();
}
