/**
 * Purpose: the turn-about scene (ER 014, 2026-12-24): a walker with a cat behind it walks out,
 * stops, and is told to run back the opposite way.
 * Value: the test and the measuring script run the same bytes.
 */

import { CommandBatch } from './commands.ts';
import { EVENT_CHARACTER_FELL, type Core } from './core.ts';
import { addCat } from './parts/cat.ts';
import { addHuman } from './parts/human.ts';
import { addRobot } from './parts/robot.ts';
import { World } from './world.ts';

/** Stop lengths tried, one step apart from {@link STOP_STEPS}. */
export const TURN_STOPS = 20;
export const STOP_STEPS = 150;
/** Steps after which a run back has not arrived. */
export const TURN_LIMIT = 360;
const WALK_SPEED = 1.2;
const OUT_STEPS = 300;
const BACK = 3.8;
const NEAR = 0.3;

export interface TurnState {
  step: number;
  fell: boolean;
  /** Yaw still to turn and the torso's lean, degrees; speed toward the goal, m/s; height, metres. */
  yaw: number;
  tilt: number;
  speed: number;
  y: number;
  x: number;
  z: number;
}

export interface TurnResult {
  /** Steps from the command to arriving, and to first facing within 30 degrees of the way; null for never. */
  steps: number | null;
  faced: number | null;
  falls: number;
}

/** Runs one start, stopped for `STOP_STEPS + extra` steps before it is told to run back. */
export function turnAbout(core: Core, extra: number, options: { kind?: 'human' | 'robot'; speed?: number; out?: number; watch?: (s: TurnState) => void } = {}): TurnResult {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setTerrain(2, 2, -200, -200, 400, 0.8);
    const add = options.kind === 'robot' ? addRobot : addHuman;
    const man = add(b, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: 0, z: 0 });
    const cat = addCat(b, { node: man.nodeCount, segment: man.segmentCount, joint: man.jointCount, character: 1 }, { x: 0.9, y: 0, z: -0.9 });
    if (w.apply(b).rejected) throw new Error('scene rejected');
    const centre = (nodes: readonly number[]): [number, number, number] => {
      const p = w.positions();
      const c: [number, number, number] = [0, 0, 0];
      for (const n of nodes) for (let k = 0; k < 3; k++) c[k]! += p[3 * n + k]! / nodes.length;
      return c;
    };
    let falls = 0;
    const go = (tx: number, tz: number, speed: number): void => {
      const c = new CommandBatch();
      const m = centre(man.torso);
      c.setCharacterMove(man.character, tx - m[0], 0, tz - m[2], speed);
      // The cat trots to a place beside and behind the walker, and waits there.
      const k = centre(cat.torso);
      const d = Math.hypot(m[0] - k[0], m[2] - k[2]);
      c.setCharacterMove(cat.character, m[0] - k[0], 0, m[2] - k[2], d > 1.4 ? 1.8 : 0);
      w.apply(c);
      w.step();
      for (const e of w.events()) if (e.kind === EVENT_CHARACTER_FELL && e.index === man.character) falls++;
    };
    for (let i = 0; i < 120; i++) w.step();
    for (let i = 0; i < (options.out ?? OUT_STEPS); i++) go(0, 1000, WALK_SPEED);
    for (let i = 0; i < STOP_STEPS + extra; i++) go(0, 1000, 0);
    const from = centre(man.torso);
    const goal: [number, number] = [from[0], from[2] - BACK];
    let faced: number | null = null;
    let was = from;
    for (let i = 1; i <= TURN_LIMIT; i++) {
      const before = falls;
      go(goal[0], goal[1], options.speed ?? 2.2);
      const c = centre(man.torso);
      // Torso corners: bit 1 is up, bit 2 is forward.
      const p = w.positions();
      const f = [0, 0, 0], u = [0, 0, 0];
      man.torso.forEach((n, k) => {
        for (let j = 0; j < 3; j++) {
          f[j]! += (k & 4 ? 1 : -1) * p[3 * n + j]!;
          u[j]! += (k & 2 ? 1 : -1) * p[3 * n + j]!;
        }
      });
      const hx = goal[0] - c[0], hz = goal[1] - c[2];
      const yaw = (Math.atan2(f[2]! * hx - f[0]! * hz, f[0]! * hx + f[2]! * hz) * 180) / Math.PI;
      if (faced === null && Math.abs(yaw) < 30) faced = i;
      options.watch?.({
        step: i, fell: falls > before, yaw: +yaw.toFixed(0), tilt: +((Math.atan2(Math.hypot(u[0]!, u[2]!), u[1]!) * 180) / Math.PI).toFixed(1),
        speed: +((was[2] - c[2]) * 60).toFixed(2), y: +c[1].toFixed(3), x: +c[0].toFixed(2), z: +(from[2] - c[2]).toFixed(2),
      });
      was = c;
      if (Math.hypot(hx, hz) < NEAR) return { steps: i, faced, falls };
    }
    return { steps: null, faced, falls };
  } finally {
    w.free();
  }
}
