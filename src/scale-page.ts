/**
 * Purpose: plan 015, phase 15.10: the craft page's "Scale" and "Far" scenes and its teleport
 * buttons, as plain data. Scale: the sweep's own scenes (S2 to S5) at a few small points. Far: one
 * wheel-unit rover (S3 at one rover) at 0, 10, 100 and 1,000 km. Teleport: buttons that put
 * `sendMove` and `sendRebase` commands into the next step's list, so they are recorded.
 * Value: Node builds the same bytes the page does, so the browser's hash can be checked against it.
 * Every scene is the live, breakable craft of the sweep; nothing is a rigid stand-in.
 */

import { sizeOf, stubCraft } from './collision-page.ts';
import { catchScenario } from './catch-scenes.ts';
import { CommandBatch, MOVE_KEEP } from './commands.ts';
import { NO_VESSEL } from './core.ts';
import type { Scenario, ScenarioKind } from './craft-page.ts';
import { shiftList, type Vec3 } from './far-scenes.ts';
import type { Flight } from './flight.ts';
import type { LoadedCraft } from './parts/craft-file.ts';
import type { Mech } from './mech-scenes.ts';
import { buildScale, type SceneId } from './scale-scenes.ts';
import { flatTerrain } from './terrain.ts';
import type { WorldReads } from './world-view.ts';

export const SCALE_KINDS = ['s2-4', 's2-16', 's3-4', 's3-16', 's4-4', 's4-16', 's5-1', 's5-2'] as const;
export const FAR_KINDS = ['far-0', 'far-10', 'far-100', 'far-1000'] as const;
/** The catch tower and its booster, with the button that moves both together. */
export const TOWER_KIND = 'tp-tower';
export type PageScaleKind = (typeof SCALE_KINDS)[number] | (typeof FAR_KINDS)[number] | typeof TOWER_KIND;
export const SCALE_PAGE_KINDS: readonly PageScaleKind[] = [...SCALE_KINDS, ...FAR_KINDS, TOWER_KIND];

export const isScalePageKind = (k: string): k is PageScaleKind => (SCALE_PAGE_KINDS as readonly string[]).includes(k);

/** The "nearby" button's shift, metres (15.8's). */
export const NEARBY: Vec3 = [10, 0, -7];
/** The "far" button's shift: 1,000 km along x, the edge of the stated range. */
export const FAR_JUMP: Vec3 = [1e6, 0, 0];

/** What a teleport did that the page must follow: where the craft went, and whether the ground went too. */
export interface Jump {
  shift: Vec3;
  ground: boolean;
}

export interface Teleport {
  /** The jump of the commands appended since the last call, once, or `null`. */
  take(): Jump | null;
}

export interface ScalePageScenario extends Scenario {
  /** A line for the status text: what the scene holds. */
  counts: string;
  /** The camera's offset from the craft's centre at the start. */
  view: [number, number, number];
}

/** One live node of each vessel. */
export function vesselNodes(nodeVessel: ArrayLike<number>): number[] {
  const seen = new Map<number, number>();
  for (let i = 0; i < nodeVessel.length; i++) {
    const v = nodeVessel[i]!;
    if (v !== NO_VESSEL && !seen.has(v)) seen.set(v, i);
  }
  return [...seen.values()];
}

/** The commands of one teleport button, appended to `batch`, and what the page must follow. */
export function teleportCommands(batch: CommandBatch, id: string, nodes: readonly number[]): Jump | null {
  const moves = nodes.map((node) => ({ node }));
  switch (id) {
    case 'nearby':
    case 'tower':
      batch.sendMove(NEARBY, [0, 0, 0], moves);
      return { shift: NEARBY, ground: false };
    case 'far':
      // The game's rebase recipe: the ground and every vessel by the same shift, velocities kept.
      batch.sendRebase(FAR_JUMP, nodes);
      return { shift: FAR_JUMP, ground: true };
    case 'back':
      // Out and back before one step: the second staging undoes the first; the ground stays.
      batch.sendMove(FAR_JUMP, [0, 0, 0], nodes.map((node) => ({ node, mode: MOVE_KEEP })));
      batch.sendMove([-FAR_JUMP[0], -FAR_JUMP[1], -FAR_JUMP[2]], [0, 0, 0], nodes.map((node) => ({ node, mode: MOVE_KEEP })));
      return { shift: [0, 0, 0], ground: false };
    default:
      return null;
  }
}

const BUTTONS: Record<string, { label: string; title: string }> = {
  nearby: { label: 'Teleport nearby', title: 'Move every vessel 10 m along x and 7 m back' },
  far: { label: 'Teleport far', title: 'Move the ground and every vessel 1,000 km along x' },
  back: { label: 'There and back', title: 'Move every vessel 1,000 km and back before one step: nothing should change' },
  tower: { label: 'Move tower with booster', title: 'Move the tower and the booster together, in one staged move' },
};

/** Adds teleport buttons to a scenario, keeping its own buttons. */
function withTeleport(s: ScalePageScenario, ids: readonly string[]): ScalePageScenario {
  let world: WorldReads | null = null;
  let jump: Jump | null = null;
  const own = s.mech;
  const mech: Mech = {
    controls: [...(own?.controls ?? []), ...ids.map((id) => ({ id, ...BUTTONS[id]! }))],
    press(batch, id, step) {
      if (!ids.includes(id)) return own?.press(batch, id, step);
      if (!world) return;
      jump = teleportCommands(batch, id, vesselNodes(world.vessels().nodeVessel));
    },
  };
  const bound = s.bind;
  return {
    ...s,
    mech,
    bind: (w) => {
      world = w;
      bound?.(w);
    },
    teleport: {
      take() {
        const j = jump;
        jump = null;
        return j;
      },
    },
  };
}

function flight(setup: Uint8Array, field: Flight['field']): Flight {
  const size = sizeOf(setup);
  return {
    loaded: { craft: stubCraft(size.nodes, size.beams) } as unknown as LoadedCraft,
    field,
    setup: CommandBatch.fromBytes(setup),
    thrusterCount: 0,
    segmentOf: null,
  };
}

/** The sweep's ground as drawn: flat, `n` points across, `cell` metres, centred, moved by `d`. */
function sweepField(n: number, cell: number, d: Vec3 = [0, 0, 0]): Flight['field'] {
  const half = ((n - 1) * cell) / 2;
  const field = flatTerrain(n, n, -half + d[0], -half + d[2], cell, 0.8);
  field.heights.fill(d[1]);
  return field;
}

function sweepScenario(kind: ScenarioKind, id: SceneId, point: number, hopper: string, d: Vec3): ScalePageScenario {
  const variant = id === 'S4' ? 'awake' : id === 'S5' ? 'stock' : '';
  const scene = buildScale(id, point, variant, { hopper });
  const moved = d[0] !== 0 || d[1] !== 0 || d[2] !== 0;
  const setup = moved ? shiftList(scene.setup, d) : scene.setup;
  const cell = id === 'S2' || id === 'S5' ? 0.5 : 1;
  const reach = id === 'S2' ? 8 * Math.ceil(Math.sqrt(point)) : id === 'S3' ? 20 * Math.ceil(Math.sqrt(point)) : id === 'S4' ? 10 * Math.ceil(Math.sqrt(point)) : 14 * point + 16;
  const r = Math.max(12, reach * 0.75);
  return {
    kind,
    flight: flight(setup, sweepField(257, cell, d)),
    script: null,
    steps: null,
    raw: (step) => {
      const own = scene.script(step);
      return own && moved ? shiftList(own, d) : own;
    },
    counts: `${id} at ${point}: ${scene.craft} craft, ${scene.joints} joints, ${scene.wheels} wheels`,
    view: id === 'S5' ? [r * 0.8, r * 0.4, r * 1.6] : [r * 0.5, r * 0.45, r * 0.75],
  };
}

/** The scenario of one of this module's kinds. `hopper` is the hopper craft file's text. */
export function scalePageScenario(kind: PageScaleKind, hopper: string): ScalePageScenario {
  if (kind === TOWER_KIND) {
    const s = catchScenario();
    return withTeleport({ ...s, kind, counts: 'catch tower and booster', view: [18, 8, 40] }, ['tower']);
  }
  if (kind.startsWith('far-')) {
    const km = Number(kind.slice(4));
    const s = sweepScenario(kind, 'S3', 1, hopper, [km * 1000, 0, 0]);
    return withTeleport({ ...s, counts: `one wheel-unit rover at ${km} km`, view: [5, 3, 8] }, ['nearby', 'far', 'back']);
  }
  const [id, point] = kind.split('-') as [string, string];
  return sweepScenario(kind, id.toUpperCase() as SceneId, Number(point), hopper, [0, 0, 0]);
}
