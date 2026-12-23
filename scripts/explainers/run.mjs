// Purpose: one command per explainer short: narrate (local Kokoro, as AGENTS.md asks), make sure the
// page is built into dist/, then record and render with stop-motion-ui.
// Value: an explainer of headless work is re-runnable from the repo like any other scenario, while
// the clip itself stays local in artifacts/. Short definitions are discovered from shorts/*.mjs so
// adding an explainer never edits this file.
// Usage: node scripts/explainers/run.mjs <short> [--no-voice] [--skip-build]
// Env: STOP_MOTION_CLI (the stop-motion-ui bin) and STOP_MOTION_LIB (its lib/index.mjs) when the
// package is not installed in this repo; local paths stay in the environment, never in the repo.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runExplainer } from './stages.mjs';

const SHORT_SUFFIX = '.mjs';
const DEFAULT_SHORTS_DIR = join(import.meta.dirname, 'shorts');

/**
 * Purpose: load every explainer short definition (`*.mjs`) from `dir`.
 * Value: new explainers register themselves by adding a file under `scripts/explainers/shorts/`
 * instead of editing a central manifest.
 */
export async function loadShorts(dir = DEFAULT_SHORTS_DIR) {
  const files = readdirSync(dir)
    .filter((file) => file.endsWith(SHORT_SUFFIX))
    .sort();
  const entries = await Promise.all(
    files.map(async (file) => {
      const name = file.slice(0, -SHORT_SUFFIX.length);
      const { default: short } = await import(pathToFileURL(join(dir, file)).href);
      if (
        !short ||
        typeof short !== 'object' ||
        typeof short.audio !== 'string' ||
        !Array.isArray(short.segments) ||
        short.segments.length === 0
      ) {
        throw new Error(`Invalid explainer short definition in ${file}: expected { audio, segments }`);
      }
      return [name, short];
    }),
  );
  return Object.fromEntries(entries);
}

/**
 * Purpose: map of every discovered explainer short name to its narration and page configuration.
 * Value: preserves the `SHORTS` contract for the CLI runner and test suites without a central table.
 */
export const SHORTS = await loadShorts();

const [name, ...flags] = process.argv.slice(2);

if (import.meta.main) {
  if (!Object.hasOwn(SHORTS, name)) {
    console.error('usage: node scripts/explainers/run.mjs <' + Object.keys(SHORTS).join('|') + '> [--no-voice] [--skip-build]');
    process.exit(2);
  }
  await runExplainer(name, SHORTS[name], flags);
}
