// Purpose: takes the gallery pictures from the running app, so they always show the real examples.
// Run: node scripts/gallery-shots.mjs <app url> [names]. Needs FFmpeg.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const [base, ...only] = process.argv.slice(2);
if (!base) throw new Error('Pass the address the app is running at.');
const load = async (page) => {
  const slider = page.getByRole('slider', { name: 'Load' });
  await slider.focus();
  for (let tonnes = 0; tonnes < 75; tonnes += 5) await slider.press('ArrowRight');
};
const shots = {
  drop: (page) => page.getByRole('button', { name: 'Drop it' }).click(),
  bridge: load,
  // The plane has just hit the ground.
  breakup: async (page) => {
    await page.locator('rc-choice label', { hasText: 'Dive' }).click();
    await page.waitForFunction(() => document.querySelector('rc-stage .now')?.textContent === 'Down', null, { timeout: 60_000 });
  },
  // The plane has just left the runway.
  takeoff: (page) => page.waitForFunction(() => document.querySelector('rc-stage .now')?.textContent === 'Climbing', null, { timeout: 60_000 }),
  blast: (page) => page.getByRole('button', { name: 'Set it off' }).click(),
};
mkdirSync('artifacts/gallery', { recursive: true });
mkdirSync('public/examples', { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu'] });
try {
  const jobs = Object.entries(shots).filter(([name]) => !only.length || only.includes(name)).flatMap(([name, act]) => ['dark', 'light'].map((mode) => ({ name, act, mode })));
  for (const { name, act, mode } of jobs) {
    const page = await browser.newPage({ viewport: { width: 1300, height: 700 } });
    await page.addInitScript((mode) => localStorage.setItem('ui-theme', JSON.stringify({ scheme: 'hud', mode, density: 'comfortable' })), mode);
    await page.goto(`${base}/${name}`);
    await page.locator('rc-stage[data-ready=true]').waitFor();
    await act(page);
    // The picture is of the world alone.
    await page.addStyleTag({ content: 'rc-stage > :not(canvas), ui-sidebar { display: none !important }' });
    await page.waitForTimeout({ bridge: 1700, takeoff: 1200, breakup: 350 }[name] ?? 4500);
    const png = `artifacts/gallery/${name}-${mode}.png`;
    await page.locator('rc-stage').screenshot({ path: png });
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', png, '-vf', 'crop=ih*1.28:ih*0.8,scale=800:500', '-quality', '82', `public/examples/${name}-${mode}.webp`]);
    await page.close();
  }
} finally {
  await browser.close();
}
