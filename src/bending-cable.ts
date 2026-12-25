/**
 * Purpose: a tow cable that bends: a chain of short, light rope lengths, hooked on, reeled and let go
 * while the world runs. It has weight and thickness, so it sags, lies on the ground and goes over
 * and round other things.
 * Value: the same use as `Cable` (`cable.ts`), for a game that wants the cable to look and act like one.
 * `Cable` stays as the cheap choice.
 *
 * It touches the ground, solids and other craft, but not the two things it joins: hooking on makes them
 * and the cable one vessel. The wind misses it; `addCable` (`parts/cable.ts`) builds one that feels wind.
 *
 * A chain of light lengths bounces and overstretches under a load thousands of times its own weight,
 * because the solver leaves it short of its full pull. One more rope, never touching anything, runs
 * straight between the two ends at the full length, and holds the load whenever the cable is straight.
 */

import type { CableOptions, CableState } from './cable.ts';
import { CommandBatch, REJECTED } from './commands.ts';
import { BEAM_ALIVE, BEAM_BROKEN } from './core.ts';
import { STEP_SECONDS } from './design.ts';
import type { World } from './world.ts';

export interface BendingCableOptions extends CableOptions {
  /** Length of one straight bit, metres. Shorter bends better and costs more. Default 0.5. */
  linkM?: number;
  /** Default 2, about a 25 mm steel rope. Much lighter shakes under a heavy load. */
  kgPerM?: number;
  /** Default 0.07. */
  thicknessM?: number;
}

/** Damping, as seconds of a length's own stiffness. */
const DAMPING_S = 0.02;
/** The pull is averaged over about this long, so one hard jerk in one link does not snap it. */
const SMOOTH_S = 0.15;
/** A cable snaps by its smoothed pull, judged here, so the core must not snap a link first. */
const NEVER = 10;
/** The sling's knot stands this far off the load, metres, or a quarter of the way if that is nearer. */
const KNOT_M = 0.6;

interface Link { beam: number; rest: number }

export class BendingCable {
  readonly from: number;
  readonly linkM: number;
  readonly #world: World;
  readonly #to: readonly number[];
  readonly #kgPerM: number;
  readonly #radius: number;
  readonly #strength: number;
  /** Pull at a strain of 1, newtons. */
  readonly #stiffness: number;
  /** From `from` to the load end, both included; `#links[i]` joins `#nodes[i]` and `#nodes[i + 1]`. */
  readonly #nodes: number[] = [];
  readonly #links: Link[] = [];
  readonly #slings: Link[] = [];
  readonly #limit: Link = { beam: -1, rest: 0 };
  #tension = 0;
  #held = true;
  #fromWas: readonly [number, number, number] | null = null;

  /**
   * Hooks node `from` to every node in `to`, at their present distances. Several nodes are held by a
   * sling from the cable's end. The cable starts as a straight line: give it slack if the ground or
   * something else is in the way, and it is pushed clear.
   */
  constructor(world: World, from: number, to: readonly number[], options: BendingCableOptions) {
    const { strengthN, stretch = 0.05, slackM = 0, linkM = 0.5, kgPerM = 2, thicknessM = 0.07 } = options;
    if (![strengthN, stretch, linkM, kgPerM, thicknessM].every((v) => v > 0 && Number.isFinite(v)) || !(slackM >= 0)) throw new RangeError('invalid cable');
    if (!to.length || to.includes(from) || new Set(to).size !== to.length) throw new RangeError('a cable needs separate ends');
    this.#world = world;
    this.from = from;
    this.linkM = linkM;
    this.#to = [...to];
    this.#kgPerM = kgPerM;
    this.#radius = thicknessM / 2;
    this.#strength = strengthN;
    this.#stiffness = strengthN / stretch;

    const p = world.positions();
    const a = at(p, from), load = [0, 1, 2].map((k) => to.reduce((sum, n) => sum + p[n * 3 + k]!, 0) / to.length);
    const reach = Math.hypot(load[0]! - a[0], load[1]! - a[1], load[2]! - a[2]);
    if (!(reach > 0)) throw new RangeError('a cable needs some length');
    const sling = to.length > 1;
    const share = sling ? 1 - Math.min(KNOT_M, reach / 4) / reach : 1;
    const end = load.map((v, k) => a[k]! + (v - a[k]!) * share);
    const total = Math.max(linkM, reach * share + slackM);
    const count = Math.max(2, Math.round(total / linkM));
    const batch = new CommandBatch();
    for (let i = 1; i < count + (sling ? 1 : 0); i++) {
      const [x, y, z] = end.map((v, k) => a[k]! + (v - a[k]!) * i / count) as [number, number, number];
      batch.addNode(x, y, z, 1 / (kgPerM * linkM), this.#radius);
    }
    this.#nodes.push(from, ...world.apply(batch).results);
    if (!sling) this.#nodes.push(to[0]!);
    for (let i = 0; i < count; i++) this.#links.push({ beam: -1, rest: total / count });
    this.#limit.rest = total;
    if (sling) {
      const now = world.positions(), knot = this.#nodes.at(-1)!;
      for (const node of to) this.#slings.push({ beam: -1, rest: Math.max(0.05, span(now, knot, node)) });
    }
    this.#string(this.#all());
  }

  /** The nodes it holds; none once it has snapped or been let go. */
  get to(): readonly number[] {
    return this.#held ? this.#to : [];
  }

  /** The nodes along the cable, `from` first. With a sling the last is its knot, and a strand runs from there to each of `to`. */
  get path(): readonly number[] {
    return this.#nodes;
  }

  /**
   * Call once a step, before it. Reels in (positive) or out by `metres`, works out the pull, and
   * lets go if that is past its strength. False once it holds nothing.
   */
  tick(metres = 0): boolean {
    if (!Number.isFinite(metres)) throw new RangeError('invalid reel');
    if (!this.#held) return false;
    const { flags } = this.#world.snapshot().beams;
    const p = this.#world.positions();
    this.#tension += (this.#pull(p) - this.#tension) * Math.min(1, STEP_SECONDS / SMOOTH_S);
    // Something else may have cut it, such as a blast.
    const cut = this.#all().some(({ beam }) => !(flags[beam]! & BEAM_ALIVE) || flags[beam]! & BEAM_BROKEN);
    if (cut || this.#tension > this.#strength) {
      this.release();
      return false;
    }
    if (metres) this.#reel(metres, p);
    this.#fromWas = at(p, this.from);
    return true;
  }

  /** Lets go, and takes the cable away. */
  release(): void {
    if (!this.#held) return;
    this.#held = false;
    const { flags } = this.#world.snapshot().beams;
    const batch = new CommandBatch();
    for (const { beam } of this.#all()) if (flags[beam]! & BEAM_ALIVE) batch.deleteBeam(beam);
    for (const node of this.#slings.length ? this.#nodes.slice(1) : this.#nodes.slice(1, -1)) batch.deleteNode(node);
    this.#nodes.length = this.#links.length = this.#slings.length = 0;
    this.#world.apply(batch);
  }

  /** What it carries now, or null once it holds nothing. `spanM` is straight from end to end. */
  state(): CableState | null {
    if (!this.#held) return null;
    return {
      lengthM: this.#limit.rest, spanM: span(this.#world.positions(), this.from, this.#nodes.at(-1)!),
      tensionN: this.#tension, load: Math.min(1, this.#tension / this.#strength),
    };
  }

  #all(): Link[] {
    return [...this.#links, ...this.#slings, this.#limit];
  }

  /** Mean pull along the chain, and what the straight rope adds. */
  #pull(p: ArrayLike<number>): number {
    let strain = Math.max(0, span(p, this.from, this.#nodes.at(-1)!) / this.#limit.rest - 1);
    this.#links.forEach(({ rest }, i) => { strain += Math.max(0, span(p, this.#nodes[i]!, this.#nodes[i + 1]!) / rest - 1) / this.#links.length; });
    return strain * this.#stiffness;
  }

  /** Cable goes in and out at `from`: the first link changes length, and a whole one goes or comes now and then. */
  #reel(metres: number, p: ArrayLike<number>): void {
    const [first, second] = this.#links as [Link, Link];
    const least = this.linkM / 2;
    const taken = Math.min(metres, this.#links.length > 2 ? Infinity : Math.max(0, first.rest - least));
    if (!taken) return;
    first.rest -= taken;
    this.#limit.rest -= taken;
    const batch = new CommandBatch();
    batch.deleteBeam(first.beam);
    batch.deleteBeam(this.#limit.beam);
    const changed = [first, this.#limit];
    if (first.rest < least && this.#links.length > 2) {
      batch.deleteBeam(second.beam);
      batch.deleteNode(this.#nodes[1]!);
      first.rest += second.rest;
      this.#links.splice(1, 1);
      this.#nodes.splice(1, 1);
    } else if (first.rest > least + this.linkM) {
      const share = 1 - this.linkM / first.rest, a = at(p, this.from), b = at(p, this.#nodes[1]!), was = this.#fromWas ?? a;
      const mass = this.#kgPerM * this.linkM;
      const [x, y, z] = a.map((v, k) => v + (b[k]! - v) * share) as [number, number, number];
      const record = batch.addNode(x, y, z, 1 / mass, this.#radius);
      const node = this.#world.apply(batch).results[record]!;
      batch.clear();
      // It comes off the drum moving with the winch.
      const [fx, fy, fz] = a.map((v, k) => (v - was[k]!) * mass / STEP_SECONDS ** 2) as [number, number, number];
      batch.addForce(node, fx, fy, fz);
      first.rest -= this.linkM;
      const link = { beam: -1, rest: this.linkM };
      this.#links.splice(1, 0, link);
      this.#nodes.splice(1, 0, node);
      changed.push(link);
    }
    this.#world.apply(batch);
    this.#string(changed);
  }

  /** Makes the beams of these lengths. A beam's length is fixed, so reeling replaces it. */
  #string(links: readonly Link[]): void {
    const knot = this.#nodes.at(-1)!;
    const batch = new CommandBatch();
    for (const link of links) {
      const i = this.#links.indexOf(link), j = this.#slings.indexOf(link), { rest } = link;
      const [a, b] = i >= 0 ? [this.#nodes[i]!, this.#nodes[i + 1]!] : j >= 0 ? [knot, this.#to[j]!] : [this.from, knot];
      batch.addBeam(a, b, { rest, compliance: rest / this.#stiffness, damping: (this.#stiffness / rest) * DAMPING_S, yieldStrain: NEVER, breakStrain: NEVER });
    }
    const { results } = this.#world.apply(batch);
    const ropes = new CommandBatch();
    links.forEach((link, i) => {
      link.beam = results[i]!;
      if (link.beam === REJECTED) throw new Error('the core refused the cable: is one of its ends gone?');
      ropes.setBeamRope(link.beam, true);
      ropes.setCollide('beams', link.beam, [this.#links.includes(link)]);
    });
    this.#world.apply(ropes);
  }
}

function at(p: ArrayLike<number>, node: number): [number, number, number] {
  return [p[node * 3]!, p[node * 3 + 1]!, p[node * 3 + 2]!];
}

function span(p: ArrayLike<number>, a: number, b: number): number {
  return Math.hypot(p[a * 3]! - p[b * 3]!, p[a * 3 + 1]! - p[b * 3 + 1]!, p[a * 3 + 2]! - p[b * 3 + 2]!);
}
