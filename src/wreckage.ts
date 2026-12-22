/**
 * Purpose: what a game does with its wreckage (plan 038, phase 38.4). `Wreckage` keeps the list of
 * pieces that broke off, and hands it to the policies the game chose: keep everything (none, the
 * default), `fadeAfter`, `capPieces`, `trimWhenBusy`, or a function of its own. What they pick goes
 * out as `retireVessel` commands in the game's own batch.
 * Value: the choice may read the camera and the clock, yet a run still replays to the same hash,
 * because the recording holds the commands and not the reasons. Resting pieces are looked at a few
 * times a second, never every step.
 * Consumer guide: docs/guides/wreckage.md.
 */

import type { CommandBatch } from './commands.ts';
import { EVENT_BREAK, EVENT_JOINT_BROKEN, EVENT_SPLIT, EVENT_VESSEL_RETIRED, NODE_ALIVE, NODE_PARKED, NODE_PINNED, NO_VESSEL } from './core.ts';
import { STEP_SECONDS } from './design.ts';
import type { EventStream } from './events.ts';
import type { FrameResult, ReadSpec } from './sim-host.ts';
import type { CoreEvent, VesselView } from './core.ts';
import type { Snapshot, World } from './world.ts';

/** One piece of wreckage as the last look found it. */
export interface WreckPiece {
  /** Its vessel id, never used again once it is gone. */
  readonly vessel: number;
  /** Its lowest node: what `retireVessel` is given. */
  readonly node: number;
  readonly nodes: number;
  /** The step it became wreckage in. */
  readonly born: number;
  /** Seconds it has been parked without a break, 0 while it is awake. Use it to draw a fade. */
  readonly rested: number;
  /** Its middle and the reach of its farthest node, metres. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  /** From the eye to its middle, metres; NaN when no eye was given. */
  readonly distance: number;
  /** Whether the player may be looking at it; true when the game gave no `seen`. */
  readonly seen: boolean;
}

/** What a policy decides on. */
export interface WreckageView {
  readonly step: number;
  /** Every loose piece that may go, by vessel id. */
  readonly pieces: readonly WreckPiece[];
  /** Mean measured step cost since the last look, milliseconds; NaN when the game gave none. */
  readonly stepMs: number;
}

/** Returns the pieces to take out, first to go first. */
export type WreckagePolicy = (view: WreckageView) => readonly WreckPiece[];

const older = (a: WreckPiece, b: WreckPiece): number => a.born - b.born || a.vessel - b.vessel;
const farther = (a: WreckPiece, b: WreckPiece): number => b.distance - a.distance || older(a, b);

function needEye(view: WreckageView, who: string): void {
  if (view.pieces.some((p) => Number.isNaN(p.distance))) throw new TypeError(`${who} needs an eye position in Wreckage.update`);
}

/**
 * Takes a piece once it has been parked for `seconds`, longest rested first. With `outOfSight` it
 * also waits until the player is not looking, which needs `seen` in `Wreckage.update`. Needs
 * `setSleeping('park')`: nothing parks without it, so nothing would go.
 */
export function fadeAfter(seconds: number, options: { outOfSight?: boolean } = {}): WreckagePolicy {
  if (!(seconds >= 0)) throw new RangeError(`fadeAfter: ${seconds} s`);
  return (view) => view.pieces
    .filter((p) => p.rested > 0 && p.rested >= seconds && !(options.outOfSight && p.seen))
    .sort((a, b) => b.rested - a.rested || older(a, b));
}

/** Keeps at most `count` pieces; past that the oldest go first, or the farthest from the eye. */
export function capPieces(count: number, first: 'oldest' | 'farthest' = 'oldest'): WreckagePolicy {
  if (!(count >= 0)) throw new RangeError(`capPieces: ${count}`);
  return (view) => {
    const over = view.pieces.length - Math.floor(count);
    if (over <= 0) return [];
    if (first === 'farthest') needEye(view, "capPieces(…, 'farthest')");
    return [...view.pieces].sort(first === 'farthest' ? farther : older).slice(0, over);
  };
}

/**
 * Takes pieces while the measured step costs more than `ms`: those out of sight first, and of them
 * the moving ones first, since a parked piece costs next to nothing; then the farthest (the oldest,
 * when no eye is given). The game gives the cost as `stepMs` in `Wreckage.update`.
 */
export function trimWhenBusy(ms: number): WreckagePolicy {
  if (!(ms > 0)) throw new RangeError(`trimWhenBusy: ${ms} ms`);
  return (view) => {
    if (!(view.stepMs > ms)) return [];
    const by = view.pieces.some((p) => Number.isNaN(p.distance)) ? older : farther;
    return [...view.pieces].sort((a, b) => Number(a.seen) - Number(b.seen) || Number(a.rested > 0) - Number(b.rested > 0) || by(a, b));
  };
}

/** What `Wreckage.state` gives to keep beside a world save. Plain data: safe for JSON. */
export interface WreckageState {
  pieces: { vessel: number; born: number; restedFrom: number }[];
  guarded: number[];
}

export interface WreckageOptions {
  /** In order; a piece any of them picks goes. None, the default, keeps everything. */
  policies?: readonly WreckagePolicy[];
  /** Steps between looks. Default 15, four a second. */
  every?: number;
  /** Most pieces taken in one look. Default 8. */
  atOnce?: number;
  /** From `state()`, for a world loaded from the save made with it. */
  state?: WreckageState;
}

/** What the game knows and the world does not. All optional. */
export interface WreckageInput {
  /** The camera, or whatever "far" is measured from. */
  eye?: readonly [number, number, number];
  /** Whether a ball at this place may be in view. Without it every piece counts as seen. */
  seen?: (x: number, y: number, z: number, radius: number) => boolean;
  /** What the last step cost, milliseconds. */
  stepMs?: number;
}

/** What `Wreckage` reads of a world: a `World` on this thread, or a `WreckageFeed` for one in a worker. */
export interface WreckageReads {
  readonly stepCount: bigint | number;
  /** Two node indices per beam, broken ones too. */
  beamEnds(): ArrayLike<number>;
  nodeVessels(): ArrayLike<number>;
  nodeFlags(): ArrayLike<number>;
  positions(): ArrayLike<number>;
}

/** The part of an event `Wreckage` uses, and where it hears them: an `EventStream` or a `WreckageFeed`. */
export interface WreckageEvents {
  on(kind: number, fn: (e: { index: number; step: number; vesselA: number; vesselB: number }) => void): () => void;
}

/**
 * The wreckage's view of a world that runs in a worker (`SimClient`). Ask for `WreckageFeed.READS`
 * after the steps of each frame, with its events, and hand the answer to `take` before
 * `Wreckage.update`; give the feed to `Wreckage` in place of both the world and the event stream.
 */
export class WreckageFeed implements WreckageReads, WreckageEvents {
  /** The reads `take` expects, in this order, as the first of the frame's `after`. */
  static readonly READS: readonly ReadSpec[] = [['stepCount'], ['snapshot'], ['vessels']];
  readonly #on = new Map<number, Set<Parameters<WreckageEvents['on']>[1]>>();
  #step: bigint | number = 0;
  #snap: Snapshot | null = null;
  #vessels: VesselView | null = null;

  get stepCount(): bigint | number {
    return this.#step;
  }

  on(kind: number, fn: Parameters<WreckageEvents['on']>[1]): () => void {
    let set = this.#on.get(kind);
    if (set === undefined) this.#on.set(kind, (set = new Set()));
    set.add(fn);
    return () => void set.delete(fn);
  }

  /** Takes in one frame: its events and its first reads. */
  take(frame: Pick<FrameResult, 'events' | 'after'>): void {
    const [step, snap, vessels] = (frame.after ?? []) as [bigint | number, Snapshot, VesselView];
    if (snap?.beams === undefined || vessels?.nodeVessel === undefined) throw new TypeError('WreckageFeed.take needs WreckageFeed.READS first in the frame\'s `after`');
    this.#step = step;
    this.#snap = snap;
    this.#vessels = vessels;
    for (const e of frame.events) this.#call(e);
  }

  #call(e: CoreEvent): void {
    const to = this.#on.get(e.kind);
    if (to === undefined || to.size === 0) return;
    const names = e.kind === EVENT_SPLIT || e.kind === EVENT_VESSEL_RETIRED;
    const parent = e.kind === EVENT_SPLIT && Number.isInteger(e.value) && e.value >= 0 && e.value <= NO_VESSEL ? e.value : NO_VESSEL;
    const event = { index: e.index, step: Number(e.step), vesselA: names ? e.index : NO_VESSEL, vesselB: parent };
    for (const fn of to) fn(event);
  }

  #need<T>(v: T | null): T {
    if (v === null) throw new Error('WreckageFeed: no frame taken yet');
    return v;
  }

  beamEnds(): Uint32Array {
    return this.#need(this.#snap).beams.ends;
  }

  nodeVessels(): Uint32Array {
    return this.#need(this.#vessels).nodeVessel;
  }

  nodeFlags(): ArrayLike<number> {
    return this.#need(this.#snap).nodeFlags;
  }

  positions(): ArrayLike<number> {
    return this.#need(this.#snap).positions;
  }
}

/** Live views of a world on this thread: nothing is copied. */
function readsOf(w: World): WreckageReads {
  const { core, host } = w;
  return {
    get stepCount() { return w.stepCount; },
    beamEnds: () => core.beamEndsView(host),
    nodeVessels: () => core.nodeVesselView(host),
    nodeFlags: () => core.nodeFlags(host),
    positions: () => core.positionsView(host),
  };
}

interface Kept {
  born: number;
  /** The step it was first found parked in, or -1. */
  restedFrom: number;
  /** The step it was last asked to go in. Still here at a later look: the core refused. */
  asked: number;
}

/** Steps before a refused piece (a character stands on it as one craft, say) is asked again. */
const ASK_AGAIN = Math.round(10 / STEP_SECONDS);

/**
 * The wreckage of one world. Call `update` once after every `events.pull()` (or every
 * `WreckageFeed.take`, which may hold several steps), and apply the batch before the next step.
 *
 * **What counts.** A vessel that came off another because a beam or a joint of it broke, and
 * whatever comes off that. A stage let go by its decoupler, an undocked craft and anything newly
 * built do not: `add` them if they should. A piece still pinned to the world is not loose and stays.
 * Give `guard` a node of every craft that matters: whatever holds it is never taken, and if its
 * craft breaks, the other part is the wreckage, whichever part kept the vessel id.
 */
export class Wreckage {
  readonly #world: WreckageReads;
  readonly #policies: readonly WreckagePolicy[];
  readonly #every: number;
  readonly #atOnce: number;
  readonly #kept = new Map<number, Kept>();
  readonly #guarded: Set<number>;
  readonly #off: (() => void)[];
  #breaks: { beam: number; step: number }[] = [];
  #jointStep = -2;
  #splits: { vessel: number; parent: number; step: number }[] = [];
  #pieces: readonly WreckPiece[] = [];
  #last: number;
  #ms = 0;
  #msCount = 0;

  constructor(world: World | WreckageReads, events: EventStream | WreckageEvents, options: WreckageOptions = {}) {
    this.#world = 'core' in world ? readsOf(world) : world;
    this.#policies = options.policies ?? [];
    this.#every = Math.max(1, Math.floor(options.every ?? 15));
    this.#atOnce = Math.max(1, Math.floor(options.atOnce ?? 8));
    this.#guarded = new Set(options.state?.guarded);
    for (const p of options.state?.pieces ?? []) this.#kept.set(p.vessel, { born: p.born, restedFrom: p.restedFrom, asked: -1 });
    this.#last = Number(world.stepCount);
    this.#off = [
      events.on(EVENT_BREAK, (e) => this.#breaks.push({ beam: e.index, step: e.step })),
      events.on(EVENT_JOINT_BROKEN, (e) => { this.#jointStep = e.step; }),
      events.on(EVENT_SPLIT, (e) => { if (e.vesselB !== NO_VESSEL) this.#splits.push({ vessel: e.vesselA, parent: e.vesselB, step: e.step }); }),
      events.on(EVENT_VESSEL_RETIRED, (e) => this.#kept.delete(e.vesselA)),
    ];
  }

  /** The pieces of the last look, by vessel id, for drawing and counting. */
  get pieces(): readonly WreckPiece[] {
    return this.#pieces;
  }

  /** Counts the vessel holding `node` as wreckage from now on. Call it after the world's first step. */
  add(node: number): void {
    const v = this.#vesselOf(node);
    if (v !== NO_VESSEL && !this.#kept.has(v)) this.#kept.set(v, { born: Number(this.#world.stepCount), restedFrom: -1, asked: -1 });
  }

  /** The vessel holding `node` is no longer wreckage (the player picked it up). */
  remove(node: number): void {
    this.#kept.delete(this.#vesselOf(node));
  }

  /** Whatever holds `node` is never taken. */
  guard(node: number): void {
    this.#guarded.add(node);
  }

  unguard(node: number): void {
    this.#guarded.delete(node);
  }

  /** What to keep beside `world.save()`, so a loaded game knows its wreckage again. */
  state(): WreckageState {
    return {
      pieces: [...this.#kept].sort((a, b) => a[0] - b[0]).map(([vessel, k]) => ({ vessel, born: k.born, restedFrom: k.restedFrom })),
      guarded: [...this.#guarded].sort((a, b) => a - b),
    };
  }

  /** Stops listening. */
  dispose(): void {
    for (const off of this.#off) off();
  }

  /**
   * Notes what broke off in the step just pulled and, every `every` steps, asks the policies and
   * puts a `retireVessel` in `batch` for each piece they pick. Returns those pieces, for a last puff
   * of smoke. The core may refuse one (it holds a character): it is then asked again later.
   */
  update(batch: CommandBatch, input: WreckageInput = {}): readonly WreckPiece[] {
    const step = Number(this.#world.stepCount);
    if (input.stepMs !== undefined) {
      this.#ms += input.stepMs;
      this.#msCount++;
    }
    if (this.#splits.length > 0) this.#noteSplits();
    if (this.#breaks.length > 0) this.#breaks = this.#breaks.filter((b) => b.step >= step);
    if (step - this.#last < this.#every) return [];
    this.#last = step;
    const stepMs = this.#msCount > 0 ? this.#ms / this.#msCount : NaN;
    this.#ms = 0;
    this.#msCount = 0;
    this.#look(step, input);
    const free = this.#pieces.filter((p) => {
      const asked = this.#kept.get(p.vessel)!.asked;
      return asked < 0 || step - asked >= ASK_AGAIN;
    });
    if (free.length === 0) return [];
    const go = new Map<number, WreckPiece>();
    for (const policy of this.#policies) {
      for (const p of policy({ step, pieces: free, stepMs })) {
        if (go.size >= this.#atOnce) break;
        go.set(p.vessel, p);
      }
    }
    for (const p of go.values()) {
      batch.retireVessel(p.node);
      this.#kept.get(p.vessel)!.asked = step;
    }
    return [...go.values()];
  }

  #vesselOf(node: number): number {
    return this.#world.nodeVessels()[node] ?? NO_VESSEL;
  }

  /**
   * A split is wreckage when a beam that broke in its step or the one before joined the new piece to
   * what it came off: the parent, or another piece that left the parent with it. A craft built in
   * that step also comes with a split, and so does its first numbering; no broken beam joins those.
   * The vessels are read after the last of several steps, when a piece may have split again: what
   * came off a piece since then stands for it.
   */
  #noteSplits(): void {
    const ends = this.#world.beamEnds();
    const broken = this.#breaks.map((b) => [ends[b.beam * 2]!, ends[b.beam * 2 + 1]!, b.step] as const);
    const of = this.#world.nodeVessels();
    const guarded = new Set<number>();
    for (const n of this.#guarded) guarded.add(of[n] ?? NO_VESSEL);
    const from = new Map(this.#splits.map((s) => [s.vessel, s.parent]));
    /** Whether `v` is `root` or came off it in these steps. A child's id is above its parent's. */
    const under = (v: number, root: number): boolean => {
      for (let up: number | undefined = v; up !== undefined && up >= root; up = from.get(up)) if (up === root) return true;
      return false;
    };
    for (const s of this.#splits) {
      const mine = (v: number): boolean => under(v, s.vessel);
      const other = (v: number): boolean => !mine(v) && under(v, s.parent);
      const recent = (at: number): boolean => at === s.step || at === s.step - 1;
      const torn = recent(this.#jointStep) || broken.some(([a, b, at]) => recent(at) && ((mine(of[a]!) && other(of[b]!)) || (mine(of[b]!) && other(of[a]!))));
      if (!torn && !this.#kept.has(s.parent)) continue;
      // The part to guard may be the one with the new id: then what it left behind is the wreckage.
      const held = [...guarded];
      const v = held.some(mine) && !held.some(other) ? s.parent : s.vessel;
      if (!this.#kept.has(v)) this.#kept.set(v, { born: s.step, restedFrom: -1, asked: -1 });
    }
    this.#splits = [];
  }

  /** Finds every kept piece's nodes; forgets those that are gone. */
  #look(step: number, input: WreckageInput): void {
    this.#pieces = [];
    if (this.#kept.size === 0) return;
    const flags = this.#world.nodeFlags();
    const of = this.#world.nodeVessels();
    const pos = this.#world.positions();
    const found = new Map<number, { nodes: number[]; parked: boolean; held: boolean }>();
    for (let i = 0; i < flags.length; i++) {
      const v = of[i]!;
      if ((flags[i]! & NODE_ALIVE) === 0 || !this.#kept.has(v)) continue;
      let f = found.get(v);
      if (f === undefined) found.set(v, (f = { nodes: [], parked: true, held: false }));
      f.nodes.push(i);
      if ((flags[i]! & NODE_PINNED) !== 0) f.held = true;
      else if ((flags[i]! & NODE_PARKED) === 0) f.parked = false;
    }
    for (const n of this.#guarded) {
      const f = found.get(of[n] ?? NO_VESSEL);
      if (f !== undefined) f.held = true;
    }
    const pieces: WreckPiece[] = [];
    for (const [vessel, k] of [...this.#kept].sort((a, b) => a[0] - b[0])) {
      const f = found.get(vessel);
      if (f === undefined) {
        this.#kept.delete(vessel);
        continue;
      }
      if (!f.parked) k.restedFrom = -1;
      else if (k.restedFrom < 0) k.restedFrom = step;
      if (f.held) continue;
      const c = [0, 0, 0];
      for (const i of f.nodes) for (let a = 0; a < 3; a++) c[a]! += pos[i * 3 + a]! / f.nodes.length;
      const [x, y, z] = c as [number, number, number];
      let radius = 0;
      for (const i of f.nodes) radius = Math.max(radius, Math.hypot(pos[i * 3]! - x, pos[i * 3 + 1]! - y, pos[i * 3 + 2]! - z));
      const e = input.eye;
      pieces.push({
        vessel, node: f.nodes[0]!, nodes: f.nodes.length, born: k.born,
        rested: k.restedFrom < 0 ? 0 : (step - k.restedFrom) * STEP_SECONDS,
        x, y, z, radius,
        distance: e === undefined ? NaN : Math.hypot(x - e[0], y - e[1], z - e[2]),
        seen: input.seen === undefined || input.seen(x, y, z, radius),
      });
    }
    this.#pieces = pieces;
  }
}
