/**
 * Purpose: plan 035. The Heat page's two scenes as plain commands: a craft with a fire at its foot
 * beside its cold twin, and one craft stood on a world with hot air. Both use the live solver and
 * ordinary compiled craft, so what sags and breaks is the structure itself.
 * Value: Node runs the same scenes the page draws, so the failure a person sees is a checked one.
 */

import { CommandBatch } from './commands.ts';
import { EVENT_BREAK, EVENT_MELTED } from './core.ts';
import { prepareFlight } from './flight.ts';
import { placeCraft } from './landing.ts';
import { compileCraft, type Craft } from './parts/assemble.ts';
import { compileHeat, heatMaterials } from './parts/heat.ts';
import { Merger } from './scale-merge.ts';
import type { Terrain } from './terrain.ts';
import type { World } from './world.ts';

export type HeatSceneId = 'fire' | 'planet';
export const HEAT_SCENE_IDS: readonly HeatSceneId[] = ['fire', 'planet'];
/** Each scene's slider: the fire's power in kW, or the air's temperature in °C. */
export const HEAT_RANGE: Readonly<Record<HeatSceneId, { min: number; max: number; start: number; step: number }>> = {
  fire: { min: 0, max: 30_000, start: 20_000, step: 250 },
  planet: { min: 15, max: 900, start: 464, step: 1 },
};
export const CELSIUS = 273.15;
/** W/m²K between the hot world's thick air and a part: ten times a breeze at sea level on Earth. */
const THICK_AIR = 1000;
/** Metres between the burning craft and its twin. */
export const TWIN_GAP = 14;
/** The fire heats the nodes in this lowest share of the craft's height. */
const FIRE_SHARE = 0.2;

export interface HeatCraft {
  name: string;
  firstNode: number;
  nodes: number;
  firstBeam: number;
  beams: number;
  /** The highest node at the start, metres. */
  height: number;
}

export interface HeatScene {
  id: HeatSceneId;
  setup: CommandBatch;
  terrain: Terrain;
  crafts: HeatCraft[];
  /** Nodes the fire heats, and each one's share of its power. */
  fire: { node: number; share: number }[];
}

/** The craft stood on y = 0 at `x`. */
function stand(text: string, x: number): Craft {
  const craft = prepareFlight(placeCraft(text, { x, y: 0, z: 0, yaw: 0 })).loaded.craft;
  const low = Math.min(...craft.nodes.map((n) => n.y - n.radius));
  return { ...craft, nodes: craft.nodes.map((n) => ({ ...n, y: n.y - low })) };
}

/** Builds a scene from a craft file's text. `level` is the slider's value (`HEAT_RANGE`). */
export function buildHeatScene(id: HeatSceneId, text: string, level: number): HeatScene {
  const fleet = new Merger();
  const crafts: HeatCraft[] = [];
  const terrain: Terrain = { nx: 2, nz: 2, x0: -100, z0: -100, cell: 200, heights: new Float64Array(4), friction: 0.8 };
  let node = 0;
  let beam = 0;
  const places = id === 'fire' ? [['On fire', 0], ['Cold', TWIN_GAP]] as const : [['On the hot world', 0]] as const;
  let fire: HeatScene['fire'] = [];
  for (const [name, x] of places) {
    const craft = stand(text, x);
    const height = Math.max(...craft.nodes.map((n) => n.y));
    const b = new CommandBatch();
    if (x === 0) heatMaterials(b);
    // With the collision surface, a collapsing craft lands on its own wreckage instead of passing through it.
    compileCraft(b, craft, { segments: true, collide: true });
    compileHeat(b, craft);
    if (id === 'fire' && x === 0) {
      const low = craft.nodes.flatMap((n, i) => (n.y < FIRE_SHARE * height ? [{ node: i, mass: n.mass }] : []));
      const total = low.reduce((s, n) => s + n.mass, 0);
      fire = low.map((n) => ({ node: n.node, share: n.mass / total }));
    }
    fleet.add(b.bytes);
    crafts.push({ name, firstNode: node, nodes: craft.nodes.length, firstBeam: beam, beams: craft.beams.length, height });
    node += craft.nodes.length;
    beam += craft.beams.length;
  }
  const scene: HeatScene = { id, setup: new CommandBatch(), terrain, crafts, fire };
  const b = new CommandBatch();
  b.setTerrain(2, 2, terrain.x0, terrain.z0, terrain.cell, terrain.friction);
  // A standing craft parks until heat leaves it too weak for its load, so the cold twin costs little.
  b.setSleeping('park');
  setLevel(scene, b, level);
  fleet.raw(b.bytes);
  scene.setup = CommandBatch.fromBytes(fleet.bytes());
  return scene;
}

/** Moves the slider while the scene runs. */
export function setLevel(scene: HeatScene, b: CommandBatch, level: number): void {
  if (scene.id === 'planet') {
    b.setHeat({ air: level + CELSIUS, exchange: THICK_AIR });
    return;
  }
  b.setHeat({});
  for (const f of scene.fire) b.setHeatPower(f.node, f.share * level * 1000);
}

export interface HeatReading {
  name: string;
  /** Hottest node, °C. */
  hottest: number;
  /** The weakest unbroken beam's share of cold strength. */
  weakest: number;
  broken: number;
  melted: number;
  /** Seconds until the first beam broke, or -1. */
  firstBreak: number;
  /** How far the highest node has come down, metres. */
  drop: number;
}

/** What each craft of a scene has suffered, followed step by step. */
export class HeatWatch {
  readonly readings: HeatReading[];
  readonly #scene: HeatScene;

  constructor(scene: HeatScene) {
    this.#scene = scene;
    this.readings = scene.crafts.map((c) => ({ name: c.name, hottest: 15, weakest: 1, broken: 0, melted: 0, firstBreak: -1, drop: 0 }));
  }

  /** Call after every step: counts this step's breaks. */
  after(w: World, step: number): void {
    for (const e of w.events()) {
      if (e.kind !== EVENT_BREAK && e.kind !== EVENT_MELTED) continue;
      const k = this.#scene.crafts.findIndex((c) => e.index >= c.firstBeam && e.index < c.firstBeam + c.beams);
      const r = this.readings[k];
      if (!r) continue;
      if (e.kind === EVENT_MELTED) r.melted++;
      else {
        r.broken++;
        if (r.firstBreak < 0) r.firstBreak = step / 60;
      }
    }
  }

  /** Call when the numbers are wanted: reads temperatures, strengths and heights. */
  read(w: World): HeatReading[] {
    const t = w.temperatures(), s = w.beamStrengths(), p = w.positions();
    for (const [k, c] of this.#scene.crafts.entries()) {
      const r = this.readings[k]!;
      let hot = 0, weak = 1, top = -Infinity;
      for (let i = c.firstNode; i < c.firstNode + c.nodes; i++) {
        hot = Math.max(hot, t[i]!);
        top = Math.max(top, p[3 * i + 1]!);
      }
      for (let i = c.firstBeam; i < c.firstBeam + c.beams; i++) if (s[i]! > 0) weak = Math.min(weak, s[i]!);
      r.hottest = hot - CELSIUS;
      r.weakest = weak;
      r.drop = c.height - top;
    }
    return this.readings;
  }
}

/** A temperature's colour: grey-blue when cold, then red, orange, yellow and near white at 1,200 °C. */
const GLOW: readonly (readonly [number, number, number, number])[] = [
  [15, 110, 135, 165], [150, 120, 120, 150], [350, 170, 70, 60], [550, 225, 50, 25], [800, 255, 125, 20], [1000, 255, 205, 60], [1200, 255, 250, 225],
];
export function heatRgb(kelvin: number): [number, number, number] {
  const c = kelvin - CELSIUS;
  if (c <= GLOW[0]![0]) return [GLOW[0]![1], GLOW[0]![2], GLOW[0]![3]];
  for (let i = 1; i < GLOW.length; i++) {
    const a = GLOW[i - 1]!, b = GLOW[i]!;
    if (c > b[0]) continue;
    const f = (c - a[0]) / (b[0] - a[0]);
    return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
  }
  const z = GLOW[GLOW.length - 1]!;
  return [z[1], z[2], z[3]];
}
