/**
 * Purpose: plan 020, phase 20.8. What the "Tiny planet" page (`web/planet.html`) plays, with no DOM, so the page and its
 * Node test run the same code: a tape read back (its ground twin, its sea, its craft), a `Tour` that plays it step by step,
 * and the parked scene's knock programme.
 * Value: the hash on the page is the hash Node gets for the same scene, because both come from `runTour` below.
 * Notes: a tape is a recording (`src/recording.ts`) made by `core/tests/*` (`RC_TAPE_DIR=<dir> cargo test --release --test
 * parked --test planet_drive --test planet_threads`). A "slim" tape leaves out the hills' height commands (`slimTape`):
 * `readTape` writes them back from `planetHills`, the same twin the tests built them with, so the committed file stays
 * small. Gravity, contact, sleep and the patch's ruts all come from the core; nothing here pushes a node.
 */

import { CMD_ADD_FORCE, CMD_MOVE_VESSEL, CMD_SET_DEFORM_GRID, CMD_SET_MOVE, COMMAND_BYTES, CommandBatch } from './commands.ts';
import { NODE_ALIVE, NODE_PARKED } from './core.ts';
import type { Core } from './core.ts';
import { decodeRecording, encodeRecording, Player, type Recording } from './recording.ts';
import { compilePlanetGround, planetGround, planetHills, type PlanetGround } from './terrain.ts';
import { World } from './world.ts';

const CMD_SET_PLANET = 51;
const CMD_SET_PLANET_GROUND = 52;
const CMD_PLANET_HEIGHTS = 53;

/** Steps the parked scene settles before the first knock (the tape's own). */
export const PARKED_SETTLE = 4480;
/** Most steps a knocked craft may take to park again. */
export const PARKED_LIMIT = 1200;

export interface Knock {
  /** The command list (and so the step) the tape knocks at. */
  list: number;
  /** The node it pushes. */
  node: number;
}

export interface TapeInfo {
  centre: [number, number, number];
  radius: number;
  seaRadius: number;
  /** The ground's twin (`n` 0 for the exact sphere), or null with no planet ground (the raft's round sea). */
  ground: PlanetGround | null;
  /** First and last node of each placed craft, in tape order (empty when the tape places none). */
  crafts: [number, number][];
  /** The pushes the tape makes after step 0, in order. */
  knocks: Knock[];
  /** The tape places the ground's fine patch (the page then draws it over the coarse mesh). */
  patch: boolean;
}

function records(bytes: Uint8Array, visit: (dv: DataView, o: number, kind: number) => void): void {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = 0; o + COMMAND_BYTES <= bytes.byteLength; o += COMMAND_BYTES) visit(dv, o, dv.getUint32(o, true));
}

/** The tape without its height commands, for committing; `readTape` puts them back. */
export function slimTape(rec: Recording): Uint8Array {
  const keep: Uint8Array[] = [];
  const first = rec.lists[0]!;
  records(first, (_dv, o, kind) => {
    if (kind !== CMD_PLANET_HEIGHTS) keep.push(first.subarray(o, o + COMMAND_BYTES));
  });
  const out = new Uint8Array(keep.length * COMMAND_BYTES);
  keep.forEach((r, i) => out.set(r, i * COMMAND_BYTES));
  return encodeRecording({ ...rec, lists: [out, ...rec.lists.slice(1)] });
}

/** Decodes a tape, writing the hills back when it is slim; returns it with what the page draws. */
export function readTape(bytes: Uint8Array): { rec: Recording; info: TapeInfo } {
  const rec = decodeRecording(bytes);
  const info: TapeInfo = { centre: [0, 0, 0], radius: 0, seaRadius: 0, ground: null, crafts: [], knocks: [], patch: false };
  const first = rec.lists[0]!;
  let hasHeights = false;
  let hillsAt = -1;
  let gridN = 0;
  let friction = 0;
  records(first, (dv, o, kind) => {
    const f = (k: number): number => dv.getFloat64(o + 16 + 8 * k, true);
    const a = dv.getUint32(o + 4, true);
    const b = dv.getUint32(o + 8, true);
    if (kind === CMD_SET_PLANET && a === 0) {
      info.centre = [f(0), f(1), f(2)];
      info.radius = f(3);
      info.seaRadius = f(5);
    } else if (kind === CMD_SET_PLANET_GROUND && a === 0) {
      gridN = b;
      friction = f(0);
      hillsAt = o + COMMAND_BYTES;
      info.ground = planetGround(b, friction);
    } else if (kind === CMD_PLANET_HEIGHTS) {
      hasHeights = true;
    } else if (kind === CMD_SET_MOVE) {
      info.crafts.push([Infinity, -Infinity]);
    } else if (kind === CMD_MOVE_VESSEL && info.crafts.length > 0) {
      const c = info.crafts[info.crafts.length - 1]!;
      c[0] = Math.min(c[0], a);
      c[1] = Math.max(c[1], a);
    }
  });
  if (info.ground !== null && gridN > 0) {
    if (!hasHeights) {
      // A slim tape: the hills the tests built, written back right after the grid command.
      const hills = planetHills(gridN, info.radius, undefined, friction);
      const heights = new CommandBatch();
      compilePlanetGround(heights, hills);
      const all = heights.bytes.slice(COMMAND_BYTES); // drop the grid command; the tape has its own
      const out = new Uint8Array(first.byteLength + all.byteLength);
      out.set(first.subarray(0, hillsAt), 0);
      out.set(all, hillsAt);
      out.set(first.subarray(hillsAt), hillsAt + all.byteLength);
      rec.lists[0] = out;
      info.ground = hills;
    } else {
      records(first, (dv, o, kind) => {
        if (kind !== CMD_PLANET_HEIGHTS) return;
        const start = dv.getUint32(o + 4, true);
        const count = dv.getUint32(o + 8, true);
        for (let k = 0; k < count; k++) info.ground!.heights[start + k] = dv.getFloat64(o + 16 + 8 * k, true);
      });
    }
  }
  rec.lists.forEach((l, i) => {
    if (i === 0) return;
    records(l, (dv, o, kind) => {
      if (kind === CMD_ADD_FORCE) info.knocks.push({ list: i, node: dv.getUint32(o + 4, true) });
      else if (kind === CMD_SET_DEFORM_GRID) info.patch = true;
    });
  });
  return { rec, info };
}

/** Which scene a tape is: the parked one is driven by knocks; the others are played to their end. */
export type TourKind = 'parked' | 'tape';

/**
 * One scene as it plays. `tape` scenes are the recording played to its end. The `parked` scene plays the
 * tape to `PARKED_SETTLE`, then waits: `knock(c)` applies the tape's push of craft `c` and steps until that craft's
 * movable nodes are all parked again (at most `PARKED_LIMIT` steps), then waits for the next one.
 */
export class Tour {
  readonly world: World;
  readonly rec: Recording;
  readonly info: TapeInfo;
  readonly kind: TourKind;
  readonly #player: Player;
  /** Per craft: the nodes the core could park (alive and parked at the end of the settle). */
  #movable: number[][] = [];
  #knocking = -1;
  #knockSteps = 0;
  #passes = 0;
  readonly #knocked: boolean[] = [];

  constructor(core: Core, tape: { rec: Recording; info: TapeInfo }, kind: TourKind) {
    this.world = new World(core);
    this.rec = tape.rec;
    this.info = tape.info;
    this.kind = kind;
    this.#player = new Player(this.world, tape.rec);
    this.#player.start();
    this.info.crafts.forEach(() => this.#knocked.push(false));
  }

  free(): void {
    this.world.free();
  }

  /** Steps taken so far. */
  get step(): number {
    return Number(this.world.stepCount);
  }

  /** The craft being knocked now, or -1. */
  get knocking(): number {
    return this.#knocking;
  }

  /** True while the tape has steps left (tape scenes), or the settle or a knock is under way (parked). */
  get busy(): boolean {
    if (this.kind === 'tape') return !this.#player.done;
    return this.#player.step < PARKED_SETTLE || this.#knocking >= 0;
  }

  /** Craft `c` has been knocked. */
  hasKnocked(c: number): boolean {
    return this.#knocked[c] === true;
  }

  /** The tape's pushes, one per craft, in craft order. */
  get knockCount(): number {
    return this.kind === 'parked' ? Math.min(this.info.crafts.length, this.info.knocks.length) : 0;
  }

  /** Solver passes the last tape step used (0 before the first). */
  get passes(): number {
    return this.#passes;
  }

  /** The tape's own mismatch, if the scene has gone off it. */
  get mismatch(): Player['mismatch'] {
    return this.#player.mismatch;
  }

  /** One step of the scene; false when nothing is under way. */
  advance(): boolean {
    if (!this.busy) return false;
    if (this.kind === 'tape' || this.#player.step < PARKED_SETTLE) {
      this.#passes = this.#player.advance();
      if (this.kind === 'parked' && this.#player.step === PARKED_SETTLE) this.#settled();
      return true;
    }
    this.world.step();
    this.#knockSteps++;
    const c = this.#knocking;
    const flags = this.world.snapshot([0, 0, 0]).nodeFlags;
    if ((this.#knockSteps > 1 && this.#movable[c]!.every((i) => (flags[i]! & NODE_PARKED) !== 0)) || this.#knockSteps >= PARKED_LIMIT) this.#knocking = -1;
    return true;
  }

  #settled(): void {
    const flags = this.world.snapshot([0, 0, 0]).nodeFlags;
    this.#movable = this.info.crafts.map(([a, b]) => {
      const m: number[] = [];
      for (let i = a; i <= b; i++) if ((flags[i]! & NODE_ALIVE) !== 0 && (flags[i]! & NODE_PARKED) !== 0) m.push(i);
      return m;
    });
  }

  /** Knocks craft `c` (once the settle is over and nothing else is under way); false if it cannot be knocked now. */
  knock(c: number): boolean {
    if (this.kind !== 'parked' || this.#player.step < PARKED_SETTLE || this.#knocking >= 0 || c < 0 || c >= this.knockCount) return false;
    const k = this.info.knocks[c]!;
    this.world.apply(CommandBatch.fromBytes(this.rec.lists[k.list]!.subarray(0, this.rec.lists[k.list]!.byteLength)));
    this.#knocking = c;
    this.#knockSteps = 0;
    this.#knocked[c] = true;
    return true;
  }

  /** Craft `c` is parked: every node the core could park is. False for a craft that does not exist. */
  isParked(c: number, nodeFlags: Uint32Array): boolean {
    const m = this.#movable[c];
    return m !== undefined && m.length > 0 && m.every((i) => (nodeFlags[i]! & NODE_PARKED) !== 0);
  }
}

export interface TourResult {
  steps: number;
  hash: bigint;
  /** The tape's own hash check (every checkpoint and the end of a played tape), or null for the parked scene. */
  tapeOk: boolean | null;
}

/** Runs a scene to its end: a tape played whole, or the parked scene with every craft knocked in order. */
export function runTour(core: Core, tape: { rec: Recording; info: TapeInfo }, kind: TourKind, onStep?: (step: number) => void): TourResult {
  const t = new Tour(core, tape, kind);
  try {
    const advance = (): void => {
      t.advance();
      onStep?.(t.step);
    };
    if (kind === 'tape') {
      while (t.busy) advance();
      return { steps: t.step, hash: t.world.stateHash, tapeOk: t.mismatch === null };
    }
    while (t.busy) advance();
    for (let c = 0; c < t.knockCount; c++) {
      t.knock(c);
      while (t.busy) advance();
    }
    return { steps: t.step, hash: t.world.stateHash, tapeOk: null };
  } finally {
    t.free();
  }
}
