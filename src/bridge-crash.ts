/**
 * Purpose: a suspension bridge with a 2 km main span, as about 230 joints and long live beams: two cables, the
 * hangers, a braced deck and two towers. It stands until it is overloaded, something lands on it or a charge
 * goes off.
 * Value: the third structure on mega-crash.ts, and one that hangs: the strength of each part decides what gives.
 * Notes: the model is 1/4 size. Cable ends, tower feet and deck ends are fixed. Nothing here breaks a beam: the
 * load, the falling block and the blast only push. Figures for mass, steel and charge are assumed.
 */

import { CommandBatch, SELF_FORCED } from './commands.ts';
import type { Core } from './core.ts';
import { G, MegaCrash, scatter, strut, type Beam, type Rubble, type Structure } from './mega-crash.ts';

/** Deck stations, and the distance between them. */
export const STATIONS = 31;
export const BAY = 100;
export const SPAN = 2000;
export const DECK = 150;
export const TOP = 450;
/** The two stations that stand between the towers' legs. */
export const TOWERS = [5, 25] as const;
const DEPTH = 20, HALF = 30, CABLE = 40, SAG = 275, FOOT = 3;
const LEVELS = [FOOT, 60, 110, 220, 330, TOP - 10];
const MODEL = 4;
export const BRIDGE_DT = Math.sqrt(MODEL) / 60;
const CABLE_STEEL = { young: 2e11, yield: 0.008, break: 0.03 };
const STEEL = { young: 2e11, yield: 0.005, break: 0.03 };
/** kg per deck joint. */
const DECK_MASS = 750e3;
/** The block that lands on it, kg, and the height of its underside, m. */
export const BLOCK_MASS = 40e6;
const BLOCK_HEIGHT = 420;
/** What one hanger carries, N, and each cable's level pull: a parabola under that load every bay. */
const HUNG = 2 * DECK_MASS * G;
const PULL = (HUNG + 400e3 * G) / BAY * SPAN ** 2 / (8 * SAG);
/** The charge, kg of TNT by where it goes off, and how far it is felt, m. */
export const CHARGE = { blast: 60e6, pier: 30e6 };
const REACH = 600;
/** The overload grows by this much of the loaded deck's own weight each second. */
const RAMP = 0.3;

export const BRIDGE_RUBBLE: Rubble = { points: 257, cell: 20, bulk: 300, mound: 14, near: 3, slow: 4, calm: 12, rise: 1.5, clear: 10, dropped: 40, high: 60 };

/** What happens to it. */
export type Trial = 'stand' | 'overload' | 'drop' | 'blast' | 'pier';

export type Part = 'cable' | 'hanger' | 'deck' | 'tower' | 'block';
/** Width each part shows a blast, m. */
const WIDTH: Record<Part, number> = { cable: 2, hanger: 0.5, deck: 8, tower: 8, block: 8 };

export interface Bridge extends Structure {
  part: Part[];
  /** Deck joint: `side` 0 or 1 across, `low` for the underside. */
  deck: (station: number, side: number, low: number) => number;
  /** First joint of the falling block, or the joint count without one. */
  block: number;
}

export function bridge(withBlock = false): Bridge {
  const at: number[] = [], kg: number[] = [], fixed: number[] = [], beams: Beam[] = [], part: Part[] = [];
  const node = (x: number, y: number, z: number, mass: number, held = false): number => {
    const n = kg.length;
    at.push(x, y, z);
    kg.push(mass);
    if (held) fixed.push(n);
    return n;
  };
  const x = (i: number): number => (i - (STATIONS - 1) / 2) * BAY;
  const deckNodes: number[] = [];
  for (let i = 0; i < STATIONS; i++) {
    for (let low = 0; low < 2; low++) for (let side = 0; side < 2; side++) {
      deckNodes.push(node(x(i), DECK - DEPTH * low, side ? HALF : -HALF, DECK_MASS, i === 0 || i === STATIONS - 1));
    }
  }
  const deck = (i: number, side: number, low: number): number => deckNodes[i * 4 + low * 2 + side]!;
  /** Height of the cable over station `i`: a parabola in the main span, a shallow one down to the abutment outside it. */
  const cableY = (i: number): number => {
    const d = Math.abs(x(i)), half = SPAN / 2, end = x(STATIONS - 1);
    if (d <= half) return DECK + 25 + SAG * (d / half) ** 2;
    const t = (d - half) / (end - half), low = DECK + 20;
    // Sag in proportion to the span squared, so both sides pull the tower top alike.
    return TOP + (low - TOP) * t - 4 * SAG * ((end - half) / SPAN) ** 2 * t * (1 - t);
  };
  // A tower is two pylons, one each side of the deck: three legs each, so a pylon holds its own shape.
  const towers = TOWERS.map(i => {
    const pylons = [-1, 1].map(side => LEVELS.map((y, l) => [[-25, CABLE], [25, CABLE], [0, CABLE + 30]].map(([dx, z]) => node(x(i) + dx!, y, side * z!, 2e6, l === 0))));
    return { i, pylons, saddle: [0, 1].map(side => node(x(i), TOP, side ? CABLE : -CABLE, 1e6)) };
  });
  const cables = [0, 1].map(side => Array.from({ length: STATIONS }, (_, i) => {
    const tower = towers.find(t => t.i === i);
    if (tower) return tower.saddle[side]!;
    const end = i === 0 || i === STATIONS - 1;
    return node(x(i), cableY(i), side ? CABLE : -CABLE, 400e3, end);
  }));
  const block = kg.length;
  const corner: number[] = [];
  if (withBlock) {
    for (let i = 0; i < 3; i++) for (let low = 0; low < 2; low++) for (let side = 0; side < 2; side++) {
      corner.push(node((i - 1) * 70, BLOCK_HEIGHT + (low ? 0 : 40), side ? 22 : -22, BLOCK_MASS / 12));
    }
  }
  const nodes = Float64Array.from(at), mass = Float64Array.from(kg);
  const beam = (a: number, b: number, kind: Part, area: number, skin = false): void => {
    const steel = kind === 'cable' || kind === 'hanger' ? CABLE_STEEL : STEEL;
    // Cables are drawn wire, far more even than welds.
    const weak = kind === 'cable' ? 0.95 + 0.1 * scatter(beams.length) : 0.85 + 0.3 * scatter(beams.length);
    const made = strut(nodes, mass, a, b, area, MODEL, { ...steel, weak }, skin);
    // Cables and hangers are cut short by what their load will stretch them, so the bridge hangs as drawn.
    const run = Math.abs(nodes[a * 3]! - nodes[b * 3]!) / (made.rest * MODEL);
    const pull = kind === 'cable' ? PULL / run : kind === 'hanger' ? HUNG : 0;
    made.rest /= 1 + pull / (steel.young * area);
    beams.push(made);
    part.push(kind);
  };
  for (let i = 0; i < STATIONS; i++) {
    beam(deck(i, 0, 0), deck(i, 1, 0), 'deck', 0.4, true);
    beam(deck(i, 0, 1), deck(i, 1, 1), 'deck', 0.4, true);
    for (let side = 0; side < 2; side++) beam(deck(i, side, 0), deck(i, side, 1), 'deck', 0.4);
    beam(deck(i, 0, 0), deck(i, 1, 1), 'deck', 0.2);
    beam(deck(i, 1, 0), deck(i, 0, 1), 'deck', 0.2);
    if (i === STATIONS - 1) continue;
    for (let side = 0; side < 2; side++) {
      for (let low = 0; low < 2; low++) beam(deck(i, side, low), deck(i + 1, side, low), 'deck', 0.8, true);
      beam(deck(i, side, 0), deck(i + 1, side, 1), 'deck', 0.25);
      beam(deck(i, side, 1), deck(i + 1, side, 0), 'deck', 0.25);
      beam(cables[side]![i]!, cables[side]![i + 1]!, 'cable', 1, true);
    }
    for (let low = 0; low < 2; low++) beam(deck(i, i & 1, low), deck(i + 1, 1 - (i & 1), low), 'deck', 0.25);
  }
  for (let side = 0; side < 2; side++) for (let i = 1; i < STATIONS - 1; i++) {
    if (!towers.some(t => t.i === i)) beam(cables[side]![i]!, deck(i, side, 0), 'hanger', 0.08);
  }
  for (const { i, pylons, saddle } of towers) {
    pylons.forEach((legs, side) => {
      for (let l = 0; l < LEVELS.length; l++) for (let c = 0; c < 3; c++) {
        const ring = legs[l]!, above = legs[l + 1], next = (c + 1) % 3;
        if (l > 0) beam(ring[c]!, ring[next]!, 'tower', 2, true);
        if (!above) continue;
        beam(ring[c]!, above[c]!, 'tower', 6, true);
        beam(ring[c]!, above[next]!, 'tower', 1.2);
        beam(ring[next]!, above[c]!, 'tower', 1.2);
      }
      for (const n of legs[LEVELS.length - 1]!) beam(saddle[side]!, n, 'tower', 4, true);
      // The deck rests on the inner legs, under its own height.
      for (const n of legs[2]!.slice(0, 2)) beam(deck(i, side, 1), n, 'deck', 0.5);
    });
    // Portals between the two pylons, clear of the deck.
    for (const l of [1, 4, 5]) for (let c = 0; c < 2; c++) beam(pylons[0]![l]![c]!, pylons[1]![l]![c]!, 'tower', 2, true);
    for (const l of [1, 4]) for (let c = 0; c < 2; c++) {
      const low = l === 1 ? 0 : 4;
      beam(pylons[0]![low]![c]!, pylons[1]![low + 1]![c]!, 'tower', 1.2);
      beam(pylons[1]![low]![c]!, pylons[0]![low + 1]![c]!, 'tower', 1.2);
    }
  }
  if (withBlock) {
    for (let a = 0; a < corner.length; a++) for (let b = a + 1; b < corner.length; b++) {
      const apart = Math.abs((a >> 2) - (b >> 2));
      if (apart <= 1) beam(corner[a]!, corner[b]!, 'block', 1.5, true);
    }
  }
  return { nodes, mass, beams, fixed, part, deck, block };
}

export class BridgeCrash extends MegaCrash {
  /** May be changed while it stands, except to 'drop': the block is built with the bridge. */
  trial: Trial;
  declare readonly hull: Bridge;
  /** Weight piled on the middle of the deck so far, N. */
  extra = 0;
  /** The charge has gone off, at this step, here (m). */
  fired = 0;
  readonly charge = [0, 0, 0];
  /** Deck joints the overload is piled on. */
  readonly loaded: number[] = [];

  constructor(core: Core, trial: Trial = 'stand', options: { collide?: boolean; rubble?: boolean } = {}) {
    const { collide = true, rubble = true } = options;
    const shape = bridge(trial === 'drop');
    super(core, shape, {
      model: MODEL, rest: n => shape.fixed!.includes(n) ? FOOT : FOOT + 1 + 5 * scatter(n + 9000) ** 2,
      armOn: 'break', standing: true, rubble: BRIDGE_RUBBLE, collide, settle: rubble, width: k => WIDTH[shape.part[k]!],
    });
    this.trial = 'stand';
    for (let i = 11; i <= 19; i++) for (let side = 0; side < 2; side++) this.loaded.push(shape.deck(i, side, 0));
    // The block waits, weightless to the bridge, while the bridge takes up its own weight.
    this.#hold(true);
    this.damp(1);
    for (let i = 0; i < 450; i++) this.step();
    this.tick = 0;
    this.damp(0.05);
    this.#hold(false);
    this.trial = trial;
    // A block is another body from the start, not wreckage that appears at the first break.
    if (trial === 'drop' && collide) { const b = new CommandBatch(); b.setSelfCollide(SELF_FORCED); this.world.apply(b); }
  }

  #hold(on: boolean): void {
    const b = new CommandBatch(), { mass, block } = this.hull;
    for (let n = block; n < mass.length; n++) b.setInvMass(n, on ? 0 : 1 / mass[n]!);
    this.world.apply(b);
  }

  /** Sets off a charge: just over the middle of the deck, or against the foot of one tower. */
  fire(pier: boolean): void {
    const at = [pier ? (TOWERS[1] - (STATIONS - 1) / 2) * BAY : 0, pier ? 30 : DECK + 12, 0] as const;
    this.blast(...at, pier ? CHARGE.pier : CHARGE.blast, REACH);
    this.charge.splice(0, 3, ...at);
    this.fired = this.tick + 1;
  }

  protected override drive(): void {
    if (this.trial === 'overload') {
      const b = new CommandBatch(), { mass } = this.hull;
      // More is piled on until something gives; what is there stays until its joint has dropped away.
      const share = this.#share = this.#share + (this.brokenCount ? 0 : RAMP * this.dt);
      this.extra = 0;
      for (const n of this.loaded) {
        if (!this.carries(n)) continue;
        const force = share * mass[n]! * G;
        this.extra += force;
        b.addForce(n, 0, -force, 0);
      }
      this.world.apply(b);
    } else if ((this.trial === 'blast' || this.trial === 'pier') && !this.fired && this.tick * this.dt >= 3) this.fire(this.trial === 'pier');
  }

  #share = 0;

  /** Whether the overload still rides joint `n`: it is let go once the joint has dropped away. */
  carries(n: number): boolean { return !this.settled[n] && this.hull.nodes[n * 3 + 1]! - this.pos[n * 3 + 1]! <= 80; }

  /** How far the middle of the deck has come down, m. */
  get sag(): number {
    const n = this.hull.deck((STATIONS - 1) / 2, 0, 0) * 3 + 1;
    return this.hull.nodes[n]! - this.pos[n]!;
  }
}
