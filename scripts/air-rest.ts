// Purpose: Plan 040, phase 40.2: may a craft rest during steady flight in air? Four flights, each
// flown under today's rule (`park`: awake while flying) and under opt-in air rest (`air`: mode 4,
// whole-vessel air rest with awake substeps preserved), from the same start with the same commands.
// Value: a go or stop for resting in air, decided against limits written here before the first run.
// Limits (all must hold on every flight):
//   - no chatter: no segment wakes, or falls asleep, more than once in any 10 s;
//   - breakage: a flight that breaks nothing today still breaks nothing; otherwise the broken beam
//     count is within 2 beams or 5%, whichever is larger;
//   - end state: the craft's centre ends within 1 m or 1% of the distance it travelled, and its
//     speed within 0.5 m/s or 2%.
// Usage (needs the release WebAssembly build; timings need an exclusive slot):
//   node --experimental-strip-types scripts/air-rest.ts [timed runs]
import { CommandBatch } from '../src/commands.ts';
import { BEAM_BROKEN } from '../src/core.ts';
import { World } from '../src/world.ts';
import { chute, climb, core, reentry, type Flight } from './air-rest-flights.ts';

const runs = Number(process.argv[2] ?? '0');

interface Result {
  steps: number;
  broken: number;
  centre: [number, number, number];
  speed: number;
  travelled: number;
  substeps: number;
  restingShare: number;
  restingSteps: number;
  wakes: number;
  sleeps: number;
  worstWakes: number;
  worstSleeps: number;
  ms: number;
  hash: string;
}

/** Node positions averaged without weights: the same nodes in both runs. */
function mean(p: Float64Array): [number, number, number] {
  const c: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) c[k]! += p[i + k]!;
  return c.map((v) => (v * 3) / p.length) as [number, number, number];
}

const dist = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

/** The most switches one segment made within any 10 s. */
const worst = (list: number[][]): number => Math.max(0, ...list.filter(Boolean).map((at) => Math.max(...at.map((from) => at.filter((x) => x >= from && x < from + 600).length))));

function fly(flight: Flight, mode: 'park' | 'air', watch: boolean): Result {
  const world = new World(core);
  const setup = CommandBatch.fromBytes(flight.setup.bytes.slice());
  setup.setSleeping(mode);
  if (world.apply(setup).rejected > 0) throw new Error(`${flight.name}: setup rejected`);
  const start = mean(world.positions());
  let before = start;
  let previous: number[] = [];
  const wake: number[][] = [];
  const sleep: number[][] = [];
  let [ms, substeps, asleepSum, segmentSum, restingSteps, steps, speed] = [0, 0, 0, 0, 0, 0, 0];
  for (let s = 0; s < flight.steps; s++) {
    const list = flight.list(s);
    if (list) world.apply(list);
    const t = performance.now();
    substeps += world.step();
    ms += performance.now() - t;
    steps++;
    if (watch) {
      const now = [...world.sleep().asleep];
      now.forEach((a, i) => {
        const was = previous[i] ?? 0;
        if (a !== 0 && was === 0) (sleep[i] ??= []).push(s);
        if (a === 0 && was !== 0) (wake[i] ??= []).push(s);
      });
      const asleep = now.filter((a) => a !== 0).length;
      asleepSum += asleep;
      segmentSum += now.length;
      if (asleep > 0) restingSteps++;
      previous = now;
      const c = mean(world.positions());
      speed = dist(c, before) * 60;
      before = c;
    }
    if (flight.done?.(world)) break;
  }
  const centre = mean(world.positions());
  const result: Result = {
    steps,
    broken: [...world.snapshot().beams.flags].filter((f) => (f & BEAM_BROKEN) !== 0).length,
    centre,
    speed,
    travelled: dist(start, centre),
    substeps: substeps / steps,
    restingShare: segmentSum ? asleepSum / segmentSum : 0,
    restingSteps: restingSteps / steps,
    wakes: wake.flat().length,
    sleeps: sleep.flat().length,
    worstWakes: worst(wake),
    worstSleeps: worst(sleep),
    ms: ms / steps,
    hash: world.stateHash.toString(16),
  };
  world.free();
  return result;
}

const flights = [climb(false), climb(true), chute(), reentry()];
let done = 0;
for (const flight of flights) {
  console.log(JSON.stringify({ type: 'progress', done: done++, total: flights.length, unit: 'steps', message: `steps: ${flight.name}` }));
  const live = fly(flight, 'park', true);
  const rest = fly(flight, 'air', true);
  const chatter = rest.worstWakes > 1 || rest.worstSleeps > 1;
  const breakage = live.broken === 0 ? rest.broken > 0 : Math.abs(rest.broken - live.broken) > Math.max(2, 0.05 * live.broken);
  const apart = dist(live.centre, rest.centre);
  const moved = apart > Math.max(1, 0.01 * live.travelled) || Math.abs(rest.speed - live.speed) > Math.max(0.5, 0.02 * live.speed);
  console.log(`\n${flight.name}: ${live.steps} steps awake, ${rest.steps} with resting; ${chatter || breakage || moved ? 'FAILS' : 'passes'}${chatter ? ' (chatter)' : ''}${breakage ? ' (breakage)' : ''}${moved ? ' (end state)' : ''}`);
  console.log(`  resting: ${(100 * rest.restingSteps).toFixed(0)}% of steps, ${(100 * rest.restingShare).toFixed(0)}% of segment steps (today ${(100 * live.restingShare).toFixed(0)}%); solver passes ${rest.substeps.toFixed(1)} against ${live.substeps.toFixed(1)}`);
  console.log(`  switches: ${rest.sleeps} sleeps, ${rest.wakes} wakes; most on one segment in 10 s: ${rest.worstSleeps} sleeps, ${rest.worstWakes} wakes`);
  console.log(`  broken beams ${rest.broken} against ${live.broken}; ends ${apart.toFixed(2)} m apart over ${live.travelled.toFixed(0)} m; speed ${rest.speed.toFixed(2)} against ${live.speed.toFixed(2)} m/s`);
  if (runs > 0) {
    const times: Record<'park' | 'air', number[]> = { park: [], air: [] };
    for (let r = 0; r < runs; r++) {
      for (const mode of r % 2 ? (['air', 'park'] as const) : (['park', 'air'] as const)) {
        const again = fly(flight, mode, false);
        if (again.hash !== (mode === 'park' ? live : rest).hash) throw new Error(`${flight.name}: not repeatable`);
        times[mode].push(again.ms);
      }
    }
    const median = (a: number[]): number => a.sort((x, y) => x - y)[a.length >> 1]!;
    console.log(`  time: ${median(times.air).toFixed(3)} against ${median(times.park).toFixed(3)} ms a step, median of ${runs}`);
  }
}
