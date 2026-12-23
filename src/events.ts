/**
 * Purpose: the game's side of the core's events (plan 024, phase 24.2). After each step,
 * `EventStream.pull` reads the step's 24-byte records and the impact and splash tables, adds the
 * vessels and the place each kind lacks, keeps them in a fixed ring, and calls the listeners that
 * `on(kind, fn, filter)` added. It reads the core only: no event changes the simulation or a hash.
 * Value: one typed, filtered stream for sound, effects, damage and logs, with no allocation per
 * step once the scene is steady (live views, a ring of typed arrays and one reused event object).
 * Consumer guide: docs/guides/events.md.
 */

import {
  type Core,
  type HostPtr,
  BLAST_REALS,
  EVENT_BREAK,
  EVENT_COMPARTMENT_BREACHED,
  EVENT_CONTACT_BEGAN,
  EVENT_CONTACT_ENDED,
  EVENT_EXPLOSION,
  EVENT_FREEZE,
  EVENT_GROUND_CHANGED,
  EVENT_IMPACT,
  EVENT_JOINT_BROKEN,
  EVENT_MELTED,
  EVENT_PARK,
  EVENT_SLEEP,
  EVENT_SPLASH,
  EVENT_SPLIT,
  EVENT_TANK_FIRE_OUT,
  EVENT_TANK_LEAK,
  EVENT_TANK_LIT,
  EVENT_TANK_RUPTURED,
  EVENT_UNPARK,
  EVENT_VESSEL_RETIRED,
  EVENT_VESSEL_SEGMENT,
  EVENT_WAKE,
  EVENT_YIELD,
  NO_VESSEL,
} from './core.ts';
import type { World } from './world.ts';

/** The highest event kind this layer knows (ABI 69). Records of a later kind are kept with no extras. */
export const EVENT_KIND_MAX = 35;

/** No node on this event (`GameEvent.node`). */
export const NO_NODE = 0xffff_ffff;

/** A short name per event kind, for logs and pages. */
export const EVENT_NAMES: readonly string[] = [
  '',
  'yield',
  'break',
  'freeze',
  'wake',
  'sleep',
  'split',
  'vessel-segment',
  'compartment-breached',
  'contact-began',
  'joint-broken',
  'park',
  'unpark',
  'impact',
  'splash',
  'contact-ended',
  'flameout',
  'staged',
  'explosion',
  'character-fell',
  'character-stood',
  'footstep',
  'character-stuck',
  'joint-hurt',
  'limb-lost',
  'hard-landing',
  'seated',
  'ejected',
  'chute-deployed',
  'ground-changed',
  'tank-ruptured',
  'melted',
  'tank-leak',
  'tank-lit',
  'tank-fire-out',
  'vessel-retired',
];

/**
 * One event with what a game needs beside the raw record. The object a listener gets is reused:
 * it is valid only during the call. Copy the fields you keep (or call `copy()`).
 */
export class GameEvent {
  /** An `EVENT_*` kind. */
  kind = 0;
  /** The record's `index` (a beam, node, segment, vessel, compartment, joint or table row; see the guide). */
  index = 0;
  /** The step it fired in (the core's step count after that step). */
  step = 0;
  /** The record's `value`, unchanged. */
  value = 0;
  /**
   * How big it was, never negative: strain for yield and break, area for a breach, torque for a
   * joint, impulse for an impact, speed for a splash, kilograms eroded for a ground change, yield in
   * kg of TNT for an explosion; 0 for the kinds with no size.
   */
  size = 0;
  /** The vessels it touches (`NO_VESSEL` for none; `IMPACT_GROUND` as `vesselB` of a ground impact). */
  vesselA = NO_VESSEL;
  vesselB = NO_VESSEL;
  /** The node it names, or `NO_NODE`. */
  node = NO_NODE;
  /** Closing speed of an impact, signed speed of a splash (positive entering), otherwise NaN. */
  speed = NaN;
  /** Where it happened, as the step ended; NaN for the kinds with no place. */
  x = NaN;
  y = NaN;
  z = NaN;

  /** A detached copy, safe to keep. */
  copy(): GameEvent {
    const e = new GameEvent();
    e.kind = this.kind;
    e.index = this.index;
    e.step = this.step;
    e.value = this.value;
    e.size = this.size;
    e.vesselA = this.vesselA;
    e.vesselB = this.vesselB;
    e.node = this.node;
    e.speed = this.speed;
    e.x = this.x;
    e.y = this.y;
    e.z = this.z;
    return e;
  }

  /** True when either side is `vessel`. */
  involves(vessel: number): boolean {
    return this.vesselA === vessel || this.vesselB === vessel;
  }
}

/** Which events a listener wants. */
export interface EventFilter {
  /** Only events whose `vesselA` or `vesselB` is this vessel. */
  vessel?: number;
  /** Only events whose `size` is at least this (drops the kinds with no size when above 0). */
  minSize?: number;
}

/** A listener's callback. The event object is reused: valid only during the call. */
export type EventListener = (event: GameEvent) => void;

/** `on`'s kind for every event. */
export const ANY_EVENT = 0;

interface Listener {
  fn: EventListener;
  vessel: number;
  minSize: number;
  live: boolean;
}

const NEEDS_BEAMS = 1;
const NEEDS_NODES = 2;
const NEEDS_SEGMENTS = 4;
const NEEDS_POS = 8;

/** What each kind reads beside its record. */
function needsOf(kind: number): number {
  switch (kind) {
    case EVENT_YIELD:
    case EVENT_BREAK:
    case EVENT_MELTED:
      return NEEDS_BEAMS | NEEDS_NODES | NEEDS_POS;
    case EVENT_FREEZE:
    case EVENT_PARK:
    case EVENT_UNPARK:
      return NEEDS_NODES | NEEDS_POS;
    case EVENT_WAKE:
    case EVENT_SLEEP:
      return NEEDS_SEGMENTS;
    default:
      return 0;
  }
}

/** A u32 carried in a record's f64 `value` (a vessel id); anything else reads as `NO_VESSEL`. */
function idOf(value: number): number {
  return value >= 0 && value <= 0xffff_ffff && Number.isInteger(value) ? value : NO_VESSEL;
}

const TWO_32 = 4294967296;

/**
 * The events of a world's steps, read after each step. Call `pull()` once after every step (a
 * step's events are gone after the next step). Listeners run inside `pull`, in the core's order.
 * The ring keeps the last `capacity` events for code that reads on its own schedule (a render
 * frame after several steps): remember `total`, then `read(seq, out)` each sequence number since.
 */
export class EventStream {
  readonly #core: Core;
  readonly #h: HostPtr;
  readonly #cap: number;
  readonly #mask: number;
  // The ring, one typed array per field.
  readonly #kind: Uint8Array;
  readonly #index: Uint32Array;
  readonly #step: Float64Array;
  readonly #value: Float64Array;
  readonly #size: Float64Array;
  readonly #vesselA: Uint32Array;
  readonly #vesselB: Uint32Array;
  readonly #node: Uint32Array;
  readonly #speed: Float64Array;
  readonly #xyz: Float64Array;
  #total = 0;
  #overflow = 0;
  // Vessel per segment, copied out (the core fills it into the buffer node vessels use too).
  #segVessel = new Uint32Array(64);
  readonly #byKind: Listener[][] = [];
  #dirty = false;
  readonly #ev = new GameEvent();

  /**
   * @param capacity events kept in the ring, rounded up to a power of two (default 4096). The
   * listeners see every event whatever the capacity.
   */
  constructor(core: Core, h: HostPtr, capacity = 4096) {
    this.#core = core;
    this.#h = h;
    let cap = 1;
    while (cap < Math.max(1, capacity)) cap *= 2;
    this.#cap = cap;
    this.#mask = cap - 1;
    this.#kind = new Uint8Array(cap);
    this.#index = new Uint32Array(cap);
    this.#step = new Float64Array(cap);
    this.#value = new Float64Array(cap);
    this.#size = new Float64Array(cap);
    this.#vesselA = new Uint32Array(cap);
    this.#vesselB = new Uint32Array(cap);
    this.#node = new Uint32Array(cap);
    this.#speed = new Float64Array(cap);
    this.#xyz = new Float64Array(cap * 3);
    for (let k = 0; k <= EVENT_KIND_MAX; k++) this.#byKind.push([]);
  }

  /** A stream on a `World`'s core and host. */
  static of(world: World, capacity?: number): EventStream {
    return new EventStream(world.core, world.host, capacity);
  }

  /** Events kept in the ring (rounded up to a power of two). */
  get capacity(): number {
    return this.#cap;
  }

  /** Events pulled so far; the next event's sequence number. */
  get total(): number {
    return this.#total;
  }

  /** The oldest sequence number still in the ring. */
  get oldest(): number {
    return Math.max(0, this.#total - this.#cap);
  }

  /** Impacts and splashes the core dropped past its caps, summed over the pulled steps. */
  get overflow(): number {
    return this.#overflow;
  }

  /**
   * Calls `fn` for each event of `kind` (an `EVENT_*`, or `ANY_EVENT`) that passes `filter`.
   * Returns the call that removes it.
   */
  on(kind: number, fn: EventListener, filter?: EventFilter): () => void {
    if (!Number.isInteger(kind) || kind < 0 || kind > EVENT_KIND_MAX) throw new Error(`unknown event kind ${kind}`);
    const l: Listener = { fn, vessel: filter?.vessel ?? -1, minSize: filter?.minSize ?? -Infinity, live: true };
    this.#byKind[kind].push(l);
    return () => {
      if (!l.live) return;
      l.live = false;
      this.#dirty = true;
    };
  }

  /**
   * Fills `out` with event `seq` (a sequence number from `oldest` to `total - 1`). False when it
   * has left the ring or not happened yet.
   */
  read(seq: number, out: GameEvent): boolean {
    if (seq < this.oldest || seq >= this.#total) return false;
    this.#fill(seq & this.#mask, out);
    return true;
  }

  /** Reads the last step's events into the ring and runs the listeners. Returns how many there were. */
  pull(): number {
    const core = this.#core;
    const h = this.#h;
    let rec = core.eventsView(h);
    const n = rec.byteLength / 24;
    if (n === 0) return 0;
    this.#overflow += core.eventOverflow(h);

    // Which side buffers this step needs; fill them before taking the views they could detach.
    let needs = 0;
    for (let i = 0; i < n; i++) needs |= needsOf(rec.getUint32(i * 24, true));
    if (needs & NEEDS_SEGMENTS) {
      const sv = core.segmentVesselView(h);
      if (this.#segVessel.length < sv.length) this.#segVessel = new Uint32Array(Math.max(sv.length, this.#segVessel.length * 2));
      this.#segVessel.set(sv);
    }
    let beamEnds = needs & NEEDS_BEAMS ? core.beamEndsView(h) : null;
    let nv = needs & NEEDS_NODES ? core.nodeVesselView(h) : null;
    // A fill may grow memory and detach the views taken before it. Take the rest after the fills,
    // and redo a detached fill once: its buffer already has the room, so it cannot grow again.
    rec = core.eventsView(h);
    if (beamEnds !== null && beamEnds.buffer !== rec.buffer) beamEnds = core.beamEndsView(h);
    if (nv !== null && nv.buffer !== rec.buffer) nv = core.nodeVesselView(h);
    const pos = needs & NEEDS_POS ? core.positionsView(h) : null;
    const impacts = core.impactsView(h);
    const splashes = core.splashesView(h);
    const blasts = core.blastsView(h);

    const first = this.#total;
    const any = this.#byKind[ANY_EVENT];
    const ev = this.#ev;
    for (let i = 0; i < n; i++) {
      const o = i * 24;
      const s = (first + i) & this.#mask;
      const kind = rec.getUint32(o, true);
      const index = rec.getUint32(o + 4, true);
      const value = rec.getFloat64(o + 16, true);
      this.#kind[s] = kind;
      this.#index[s] = index;
      this.#step[s] = rec.getUint32(o + 8, true) + rec.getUint32(o + 12, true) * TWO_32;
      this.#value[s] = value;
      let size = 0;
      let va = NO_VESSEL;
      let vb = NO_VESSEL;
      let node = NO_NODE;
      let speed = NaN;
      let x = NaN;
      let y = NaN;
      let z = NaN;
      switch (kind) {
        case EVENT_YIELD:
        case EVENT_BREAK:
        case EVENT_MELTED: {
          size = Math.abs(value);
          const a = beamEnds![index * 2];
          const b = beamEnds![index * 2 + 1];
          va = nv![a];
          vb = nv![b] === va ? NO_VESSEL : nv![b];
          node = a;
          x = (pos![a * 3] + pos![b * 3]) / 2;
          y = (pos![a * 3 + 1] + pos![b * 3 + 1]) / 2;
          z = (pos![a * 3 + 2] + pos![b * 3 + 2]) / 2;
          break;
        }
        case EVENT_FREEZE:
        case EVENT_PARK:
        case EVENT_UNPARK:
          va = nv![index];
          node = index;
          x = pos![index * 3];
          y = pos![index * 3 + 1];
          z = pos![index * 3 + 2];
          break;
        case EVENT_WAKE:
        case EVENT_SLEEP:
          va = this.#segVessel[index];
          break;
        case EVENT_SPLIT:
          va = index;
          vb = idOf(value);
          break;
        case EVENT_VESSEL_SEGMENT:
          va = idOf(value);
          break;
        case EVENT_COMPARTMENT_BREACHED:
        case EVENT_JOINT_BROKEN:
        case EVENT_GROUND_CHANGED:
          size = Math.abs(value);
          break;
        case EVENT_TANK_RUPTURED:
          // The yield, kg of TNT; 0 for a burst.
          size = value;
          break;
        case EVENT_TANK_LEAK:
        case EVENT_TANK_LIT:
        case EVENT_TANK_FIRE_OUT:
          // The hit's speed, the hottest wall in K, or the fuel left in kg.
          size = value;
          break;
        case EVENT_VESSEL_RETIRED:
          va = index;
          size = value;
          break;
        case EVENT_CONTACT_BEGAN:
        case EVENT_CONTACT_ENDED:
          va = index;
          vb = idOf(value);
          break;
        case EVENT_IMPACT: {
          const r = index * 64;
          size = Math.abs(value);
          va = impacts.getUint32(r, true);
          vb = impacts.getUint32(r + 4, true);
          node = impacts.getUint32(r + 8, true);
          speed = impacts.getFloat64(r + 32, true);
          x = impacts.getFloat64(r + 40, true);
          y = impacts.getFloat64(r + 48, true);
          z = impacts.getFloat64(r + 56, true);
          break;
        }
        case EVENT_EXPLOSION: {
          // The blast row (ABI 56): centre, yield, radius, vessel, nodes, clipped, impulse, front.
          const r = index * BLAST_REALS * 8;
          size = value;
          va = idOf(blasts.getFloat64(r + 40, true));
          x = blasts.getFloat64(r, true);
          y = blasts.getFloat64(r + 8, true);
          z = blasts.getFloat64(r + 16, true);
          break;
        }
        case EVENT_SPLASH: {
          const r = index * 48;
          size = Math.abs(value);
          va = splashes.getUint32(r, true);
          node = splashes.getUint32(r + 4, true);
          speed = value;
          x = splashes.getFloat64(r + 24, true);
          y = splashes.getFloat64(r + 32, true);
          z = splashes.getFloat64(r + 40, true);
          break;
        }
      }
      this.#size[s] = size;
      this.#vesselA[s] = va;
      this.#vesselB[s] = vb;
      this.#node[s] = node;
      this.#speed[s] = speed;
      this.#xyz[s * 3] = x;
      this.#xyz[s * 3 + 1] = y;
      this.#xyz[s * 3 + 2] = z;
      this.#total = first + i + 1;
      // Listeners per event, before a later record of a long step can overwrite the slot.
      const own = kind <= EVENT_KIND_MAX ? this.#byKind[kind] : null;
      if (any.length === 0 && (own === null || own.length === 0)) continue;
      this.#fill(s, ev);
      if (own !== null) this.#call(own, ev);
      this.#call(any, ev);
    }
    if (this.#dirty) this.#compact();
    return n;
  }

  #call(list: Listener[], ev: GameEvent): void {
    for (let k = 0; k < list.length; k++) {
      const l = list[k];
      if (!l.live) continue;
      if (l.vessel >= 0 && ev.vesselA !== l.vessel && ev.vesselB !== l.vessel) continue;
      if (ev.size < l.minSize) continue;
      l.fn(ev);
    }
  }

  #compact(): void {
    for (let k = 0; k < this.#byKind.length; k++) {
      const list = this.#byKind[k];
      if (list.some((l) => !l.live)) this.#byKind[k] = list.filter((l) => l.live);
    }
    this.#dirty = false;
  }

  #fill(s: number, out: GameEvent): void {
    out.kind = this.#kind[s];
    out.index = this.#index[s];
    out.step = this.#step[s];
    out.value = this.#value[s];
    out.size = this.#size[s];
    out.vesselA = this.#vesselA[s];
    out.vesselB = this.#vesselB[s];
    out.node = this.#node[s];
    out.speed = this.#speed[s];
    out.x = this.#xyz[s * 3];
    out.y = this.#xyz[s * 3 + 1];
    out.z = this.#xyz[s * 3 + 2];
  }
}
