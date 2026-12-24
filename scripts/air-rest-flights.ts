// Purpose: the flights of Plan 040, phase 40.2, shared by air-rest.ts (pass or fail) and
// air-rest-probe.ts (why). `nudge` moves a start by a hairline, to show how much a flight varies by itself.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHUTE_LANDING, chuteCraftFile } from '../src/chute-scene.ts';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { prepareFlight } from '../src/flight.ts';
import { clearance, PAD, prepareDrop } from '../src/landing.ts';
import { type LoadedCraft, saveCraft } from '../src/parts/craft-file.ts';
import { buildControls, sendControlAction } from '../src/parts/controls.ts';
import { warpCostScene } from '../src/warp-cost-scenes.ts';
import type { World } from '../src/world.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = (name: string): string => readFileSync(join(root, 'test', 'fixtures', `${name}.craft.json`), 'utf8');
export const core = await Core.load(new Uint8Array(readFileSync(process.env.CORE_WASM ?? join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));

export interface Flight {
  name: string;
  steps: number;
  setup: CommandBatch;
  /** The commands of step `s`, if any. */
  list(s: number): CommandBatch | undefined;
  /** True once the flight is over (checked after each step). */
  done?(w: World): boolean;
  /** The craft, and its height over the ground, for the probe's readings. */
  craft?: LoadedCraft['craft'];
  clear?(w: World): number;
}

export function climb(gusty: boolean): Flight {
  const sc = warpCostScene('rocket-air', { rocket: fixture('tall-rocket'), hopper: '', planeCircuit: new Uint8Array(0), parked: new Uint8Array(0) });
  const setup = CommandBatch.fromBytes(sc.setup);
  if (gusty) setup.setWeather({ east: 15, north: 0, gust: 0.8, seed: 1 });
  return {
    name: gusty ? 'gusty climb' : 'rocket climb',
    steps: sc.steps,
    setup,
    list: (s) => {
      const b = sc.list(s);
      return b.byteLength > 0 ? CommandBatch.fromBytes(b) : undefined;
    },
  };
}

/** The parachute landing scene, from higher up so the steady descent is long. */
export function chute(nudge = 0): Flight {
  const plan = { ...CHUTE_LANDING, height: 800 + nudge, steps: 12000 };
  const file = chuteCraftFile(fixture('hopper'), plan);
  const flight = prepareFlight(saveCraft(file));
  const built = buildControls(core, flight.setup, flight.loaded.file, flight.loaded.craft);
  return {
    name: 'parachute descent',
    steps: plan.steps,
    setup: flight.setup,
    list: (s) => {
      const k = plan.stages.findIndex(([at]) => at === s);
      if (k < 0) return undefined;
      const b = new CommandBatch();
      sendControlAction(b, built, `stage${k}`, 1);
      return b;
    },
    craft: flight.loaded.craft,
    clear: (w) => clearance(flight.loaded.craft, w.positions(), flight.field),
    done: (w) => clearance(flight.loaded.craft, w.positions(), flight.field) <= 0,
  };
}

/** A fall from about 60 km into thickening air: the hopper meets it near 1 km/s. Ends at 3 km. */
export function reentry(nudge = 0): Flight {
  const f = prepareDrop(fixture('hopper'), PAD, 1100 + nudge);
  return {
    name: 're-entry fall',
    steps: 12000,
    setup: f.setup,
    list: () => undefined,
    craft: f.loaded.craft,
    clear: (w) => clearance(f.loaded.craft, w.positions(), f.field),
    done: (w) => clearance(f.loaded.craft, w.positions(), f.field) <= 3000,
  };
}
