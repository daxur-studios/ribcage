/**
 * Purpose: Plan 022, phase 22.5, explosion effects. Each blast (an `EVENT_EXPLOSION` and its row in the
 * frame's blast list) gives a flash, a fireball, a smoke column (a mushroom cloud for big yields), thrown
 * debris and a shock ring at the front's radius (22.2b). Flash, fireball and smoke are puffs in one
 * bounded pool and debris are chunks in another. Each is a spawn record whose place at any step is a
 * closed form (`puffAt`, `chunkAt`), with optional wind translating smoke origins each tick. The ring is set
 * each frame from the radius the core gives for the front, cut to where the front meets the ground.
 * Value: a blast reads as one at every size, from a 1 kg charge to a 1 kt burst, and the layer stays
 * one-way: it reads the frame input and nothing reads it. Seeds come from the step and the vessel (the
 * row for a blast with none), never the clock or `Math.random`. Every size below is an [assumption] for
 * looks, scaled by the yield the way the blast law is, and none of it is physics.
 */

import type { FrameInput } from './frame-input.ts';
import type { Effect } from './layer.ts';
import { debrisAt, debrisAtF32, landingAge } from './debris.ts';
import { seed } from './gap-particles.ts';
import { groundHeight } from './triggers.ts';

/** `EVENT_EXPLOSION` of `core.ts` (an effect may import types only from it; a test checks the two agree). */
export const EVENT_EXPLOSION = 18;
/** A blast row's vessel when it came from no vessel (`u32::MAX`). */
export const NO_VESSEL = 0xffffffff;

/** Pool sizes; the oldest record is recycled first. */
export const PUFF_POOL = 4096;
export const CHUNK_POOL = 2048;
/** Shock rings drawn at once; a new blast takes the oldest ring. */
export const RINGS = 16;
/** Blasts spawned in one frame at most; the rest are counted as dropped. */
export const MAX_BLASTS_PER_FRAME = 8;
/** Blasts kept in `seen`. */
const SEEN = 64;

/** Puff kinds. */
export const FLASH = 1;
export const FIREBALL = 2;
export const SMOKE = 3;
export const CAP = 4;

/**
 * [assumption] The fireball's radius, `FIREBALL_K · W^FIREBALL_EXP` metres for `W` kg of TNT: a power
 * fitted between a 100 kg charge at about 5 m and Glasstone and Dolan's 1 kt fireball (500 t of TNT as
 * the blasts count it) at about 45 m.
 */
export const FIREBALL_K = 1.5;
export const FIREBALL_EXP = 0.26;
/** [assumption] The fireball's life, `FIREBALL_TIME_K · W^(1/3)` seconds, at least `FIREBALL_TIME_MIN`. */
export const FIREBALL_TIME_K = 0.12;
export const FIREBALL_TIME_MIN = 0.25;
/** [assumption] The flash: a sphere `FLASH_SCALE` fireball radii across, lasting `FLASH_TIME + FLASH_TIME_K · W^(1/3)` seconds. */
export const FLASH_SCALE = 2;
export const FLASH_TIME = 0.1;
export const FLASH_TIME_K = 0.02;
/** [assumption] The smoke column rises to `SMOKE_HEIGHT_K · W^(1/3)` metres. */
export const SMOKE_HEIGHT_K = 5;
/** [assumption] At this yield (kg of TNT) and above, the smoke forms a stem and a cap: a mushroom cloud. */
export const MUSHROOM_KG = 5e4;
/** [assumption] The cap's ring radius as a share of the column's height, and where in the stem its puffs are born. */
export const CAP_RADIUS = 0.35;
export const CAP_START = 0.65;
/** [assumption] Puffs per blast, `PUFFS_K · W^(1/3)` within bounds; a quarter (at least 8) are fireball. */
export const PUFFS_K = 10;
export const PUFFS_MIN = 24;
export const PUFFS_MAX = 640;
/** [assumption] Debris chunks per blast, `CHUNKS_K · W^(1/3)` within bounds, thrown at up to `CHUNK_SPEED_K · W^(1/6)` m/s. */
export const CHUNKS_K = 4;
export const CHUNKS_MIN = 8;
export const CHUNKS_MAX = 256;
export const CHUNK_SPEED_K = 8;
/** [assumption] A chunk's edge, `CHUNK_SIZE_K � W^(1/6)` metres, between 0.08 and 1.2 m. */
export const CHUNK_SIZE_K = 0.1;
/** A chunk lies this long (s) after it lands, then is gone. */
export const CHUNK_REST = 5;
/** The ring band's width, `RING_BAND0 + RING_BAND_K · R` metres, and its lift off the ground. */
export const RING_BAND0 = 0.3;
export const RING_BAND_K = 0.03;
export const RING_LIFT = 0.05;

/** What one blast draws, from its yield: radii in metres, times in seconds. */
export interface BlastLook {
  fireball: number;
  fireballTime: number;
  flashTime: number;
  height: number;
  mushroom: boolean;
  puffs: number;
  chunks: number;
  chunkSpeed: number;
  chunkSize: number;
}

/** The look of a blast of `yieldKg` kg of TNT. */
export function blastLook(yieldKg: number): BlastLook {
  const w = Math.max(yieldKg, 1e-3);
  const c = Math.cbrt(w);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));
  return {
    fireball: FIREBALL_K * Math.pow(w, FIREBALL_EXP),
    fireballTime: Math.max(FIREBALL_TIME_MIN, FIREBALL_TIME_K * c),
    flashTime: FLASH_TIME + FLASH_TIME_K * c,
    height: SMOKE_HEIGHT_K * c,
    mushroom: w >= MUSHROOM_KG,
    puffs: clamp(PUFFS_K * c, PUFFS_MIN, PUFFS_MAX),
    chunks: clamp(CHUNKS_K * c, CHUNKS_MIN, CHUNKS_MAX),
    chunkSpeed: CHUNK_SPEED_K * Math.sqrt(c),
    chunkSize: Math.max(0.08, Math.min(1.2, CHUNK_SIZE_K * Math.sqrt(c))),
  };
}

/** One puff's spawn record: it travels `v0 (1 - exp(-drag a)) / drag` from `p0` and grows from `size0` at `grow` m/s. */
export interface Puff {
  p0: ArrayLike<number>;
  v0: ArrayLike<number>;
  drag: number;
  size0: number;
  grow: number;
  /** Seconds after birth the puff is gone. */
  end: number;
}

/** Where a puff is `age` seconds after its birth, and its size in slot 3 (the CPU twin); false outside its life. */
export function puffAt(d: Puff, age: number, out: Float64Array, o = 0): boolean {
  if (!(age >= 0 && age < d.end)) return false;
  const s = (1 - Math.exp(-d.drag * age)) / d.drag;
  out[o] = d.p0[0]! + d.v0[0]! * s;
  out[o + 1] = d.p0[1]! + d.v0[1]! * s;
  out[o + 2] = d.p0[2]! + d.v0[2]! * s;
  out[o + 3] = d.size0 + d.grow * age;
  return true;
}

/** The same in 32-bit, one rounding per operation in the order the TSL version computes them. */
export function puffAtF32(d: Puff, age: number, out: Float64Array, o = 0): boolean {
  const f = Math.fround;
  const a = f(age);
  if (!(a >= 0 && a < f(d.end))) return false;
  const k = f(d.drag);
  const s = f(f(1 - f(Math.exp(f(a * f(-k))))) / k);
  out[o] = f(f(d.p0[0]!) + f(f(d.v0[0]!) * s));
  out[o + 1] = f(f(d.p0[1]!) + f(f(d.v0[1]!) * s));
  out[o + 2] = f(f(d.p0[2]!) + f(f(d.v0[2]!) * s));
  out[o + 3] = f(f(a * f(d.grow)) + f(d.size0));
  return true;
}

/** Where a chunk is `age` seconds after it was thrown (the CPU twin, `debrisAt` held at `land`); false once gone. */
export function chunkAt(p0: ArrayLike<number>, v0: ArrayLike<number>, age: number, land: number, out: Float64Array, o = 0): boolean {
  if (!(age >= 0 && age < land + CHUNK_REST)) return false;
  debrisAt(p0, v0, age, land, out, o);
  return true;
}

/** The same in 32-bit. */
export function chunkAtF32(p0: ArrayLike<number>, v0: ArrayLike<number>, age: number, land: number, out: Float64Array, o = 0): boolean {
  const f = Math.fround;
  if (!(f(age) >= 0 && f(age) < f(f(land) + CHUNK_REST))) return false;
  debrisAtF32(p0, v0, age, land, out, o);
  return true;
}

/** The ring band's width at radius `r`. */
export const ringBand = (r: number): number => RING_BAND0 + RING_BAND_K * r;

/** A point of a ring of radius `r` round `c`, at the angle with this cosine and sine, `side` across the band (-0.5 to 0.5); the CPU twin. */
export function ringAt(c: ArrayLike<number>, r: number, cos: number, sin: number, side: number, out: Float64Array, o = 0): void {
  const rr = r + side * ringBand(r);
  out[o] = c[0]! + rr * cos;
  out[o + 1] = c[1]!;
  out[o + 2] = c[2]! + rr * sin;
}

/** The same in 32-bit, in the TSL version's order. */
export function ringAtF32(c: ArrayLike<number>, r: number, cos: number, sin: number, side: number, out: Float64Array, o = 0): void {
  const f = Math.fround;
  const R = f(r);
  const rr = f(f(f(f(R * f(RING_BAND_K)) + f(RING_BAND0)) * f(side)) + R);
  out[o] = f(f(c[0]!) + f(rr * f(cos)));
  out[o + 1] = f(c[1]!);
  out[o + 2] = f(f(c[2]!) + f(rr * f(sin)));
}

/** One blast the effect has seen. */
export interface BlastSeen {
  step: number;
  yieldKg: number;
  vessel: number;
  centre: [number, number, number];
  /** The ground height under the centre the effect used. */
  ground: number;
  look: BlastLook;
  ring: number;
}

export interface ExplosionOptions {
  /** The ground height (m) where the frame gives no ground read. Default 0. */
  groundY?: number;
  puffPool?: number;
  chunkPool?: number;
}

export interface ExplosionDebug {
  puffs: number;
  byKind: [number, number, number, number];
  chunks: number;
  rings: number;
}

/** A blast row as the effect reads it (`CoreBlast`'s fields it needs). */
interface Row {
  x: number;
  y: number;
  z: number;
  yieldKg: number;
  vessel: number;
  front: number;
}

export class ExplosionEffect implements Effect {
  readonly name = 'explosion';
  readonly puffPool: number;
  readonly chunkPool: number;
  readonly groundY: number;
  /** Puffs: start, velocity, birth step, life (s), drag (/s), first size (m), growth (m/s), kind (0 empty). */
  readonly p0: Float64Array;
  readonly v0: Float64Array;
  readonly born: Float64Array;
  readonly end: Float64Array;
  readonly drag: Float64Array;
  readonly size0: Float64Array;
  readonly grow: Float64Array;
  readonly kind: Uint8Array;
  /** Chunks: start, velocity, birth step, landing age (s); `chunkBorn` -1 for empty. */
  readonly cp0: Float64Array;
  readonly cv0: Float64Array;
  readonly chunkBorn: Float64Array;
  readonly chunkLand: Float64Array;
  readonly chunkSize: Float64Array;
  /** Rings: centre on the ground, radius where the front meets the ground, and 1 while drawn. */
  readonly ringCentre = new Float64Array(RINGS * 3);
  readonly ringRadius = new Float64Array(RINGS);
  readonly ringOn = new Uint8Array(RINGS);
  /** The blast each ring follows (yield and centre), to find its row in later frames. */
  readonly #ringRow: (Row | null)[] = new Array<Row | null>(RINGS).fill(null);
  /** The last `SEEN` blasts spawned, oldest first (a bounded list for tests and the debug view). */
  readonly seen: BlastSeen[] = [];
  blastsSpawned = 0;
  /** Bumped whenever a pool changes, so a page uploads only then. */
  version = 0;
  /** Wind only changes puff origins. Leave chunk and lifetime buffers on the GPU. */
  driftVersion = 0;
  lastStep = -1;
  dropped = 0;
  missed = 0;
  puffsSpawned = 0;
  chunksSpawned = 0;
  #puffHead = 0;
  #chunkHead = 0;
  #ringHead = 0;

  constructor(options: ExplosionOptions = {}) {
    this.puffPool = options.puffPool ?? PUFF_POOL;
    this.chunkPool = options.chunkPool ?? CHUNK_POOL;
    this.groundY = options.groundY ?? 0;
    const n = this.puffPool;
    this.p0 = new Float64Array(n * 3);
    this.v0 = new Float64Array(n * 3);
    this.born = new Float64Array(n).fill(-1);
    this.end = new Float64Array(n);
    this.drag = new Float64Array(n).fill(1);
    this.size0 = new Float64Array(n);
    this.grow = new Float64Array(n);
    this.kind = new Uint8Array(n);
    const m = this.chunkPool;
    this.cp0 = new Float64Array(m * 3);
    this.cv0 = new Float64Array(m * 3);
    this.chunkBorn = new Float64Array(m).fill(-1);
    this.chunkLand = new Float64Array(m);
    this.chunkSize = new Float64Array(m);
  }

  update(f: FrameInput): void {
    if (f.step <= this.lastStep) return;
    const previous = this.lastStep;
    this.lastStep = f.step;
    let count = 0;
    for (const e of f.events) {
      if (e.kind !== EVENT_EXPLOSION) continue;
      if (count >= MAX_BLASTS_PER_FRAME) {
        this.dropped++;
        continue;
      }
      const row = this.#rowOf(f, e.index, e.value);
      if (!row) {
        this.missed++;
        continue;
      }
      // The event's own step, so a frame of many steps (warp) starts the blast where it went off.
      const step = Math.min(f.step, Math.max(0, Number(e.step)));
      this.#spawn(f, row, step, e.index);
      count++;
    }
    if (f.windAt && this.blastsSpawned) this.#drift(previous, f.step, f.windAt);
    this.#rings(f);
  }

  // Sample at the rising puff, including its accumulated drift. A sparse
  // feed approximates the gap with one sample, never before puff birth.
  #drift(previous: number, step: number, wind: NonNullable<FrameInput['windAt']>): void {
    let moved = false;
    for (let i = 0; i < this.puffPool; i++) {
      if (this.kind[i] !== SMOKE && this.kind[i] !== CAP) continue;
      const born = this.born[i], start = Math.max(previous, born);
      if (start >= step || step - born >= this.end[i] * 60) continue;
      const k = i * 3, dt = (step - start) / 60;
      const s = (1 - Math.exp(-this.drag[i] * ((start - born) / 60))) / this.drag[i];
      const [x, y, z] = wind(this.p0[k] + this.v0[k] * s,
        this.p0[k+1] + this.v0[k+1] * s, this.p0[k+2] + this.v0[k+2] * s);
      if (x === 0 && y === 0 && z === 0) continue;
      this.p0[k] += x * dt;
      this.p0[k+1] += y * dt;
      this.p0[k+2] += z * dt;
      moved = true;
    }
    if (moved) this.driftVersion++;
  }

  /** The row an event names, or the first with its yield if the list moved within a frame of many steps. */
  #rowOf(f: FrameInput, index: number, yieldKg: number): Row | null {
    const rows = f.blasts;
    if (!rows) return null;
    const r = rows[index];
    if (r && r.yieldKg === yieldKg) return r;
    return rows.find((b) => b.yieldKg === yieldKg && !this.#ringRow.some((t) => t !== null && same(t, b))) ?? null;
  }

  #ground(f: FrameInput, x: number, z: number): number {
    const g = groundHeight(f, x, z);
    return Number.isFinite(g) ? g : this.groundY;
  }

  #spawn(f: FrameInput, row: Row, step: number, index: number): void {
    const look = blastLook(row.yieldKg);
    const key = row.vessel === NO_VESSEL ? 0x40000000 + index : row.vessel;
    const r = (draw: number) => seed(step, key, draw);
    const cx = row.x;
    const cy = row.y;
    const cz = row.z;
    const ground = this.#ground(f, cx, cz);
    const R = look.fireball;
    const T = look.fireballTime;
    let draw = 0;
    // The flash: one sphere at the centre, still, for its short life.
    this.#puff(step, FLASH, cx, cy, cz, 0, 0, 0, 1, FLASH_SCALE * R, 0, look.flashTime);
    // The fireball: puffs leaving the centre outward and up, slowing, growing, gone by its life's end.
    const nFire = Math.max(8, Math.round(0.25 * look.puffs));
    const dFire = 3 / T;
    for (let i = 0; i < nFire; i++) {
      const th = 2 * Math.PI * r(draw++);
      const up = 0.2 + 0.8 * r(draw++);
      const h = Math.sqrt(1 - up * up);
      const dx = h * Math.cos(th);
      const dz = h * Math.sin(th);
      const size = 0.35 * R * (0.8 + 0.4 * r(draw++));
      const life = T * (0.9 + 0.3 * r(draw++));
      this.#puff(step, FIREBALL, cx + 0.15 * R * dx, cy + 0.15 * R * up, cz + 0.15 * R * dz, 0.5 * R * dx * dFire, (0.5 * up + 0.6) * R * dFire, 0.5 * R * dz * dFire, dFire, size, (0.35 * R) / T, life);
    }
    // The smoke: a column that widens as it rises, or a stem and a cap for a mushroom cloud. Puffs are
    // born over the fireball's life (a later birth step), rise and settle at their height, and fade.
    const H = look.height;
    const rise = 2 * T + 1.5;
    const dSmoke = 3 / rise;
    const life = rise + 3 * T + 2;
    const nSmoke = look.puffs - nFire - 1;
    const nStem = look.mushroom ? Math.round(0.35 * nSmoke) : nSmoke;
    const top = ground + CAP_START * H;
    for (let i = 0; i < nSmoke; i++) {
      const cap = i >= nStem;
      // A cap puff is born as the stem passes `CAP_START` of the height, inside the stem's top, so it
      // appears where smoke already is, then rolls up and out to the ring.
      const delay = cap ? rise * (0.4 + 0.3 * r(draw++)) : 0.3 * T + (1.5 * T + 0.5) * r(draw++);
      const born = step + Math.round(delay * 60);
      const th = 2 * Math.PI * r(draw++);
      let height: number;
      let reach: number;
      let size: number;
      let final: number;
      if (cap) {
        height = H * (0.95 + 0.2 * r(draw++));
        reach = CAP_RADIUS * H * (0.3 + 0.7 * Math.sqrt(r(draw++)));
        size = 0.6 * R;
        final = R * (0.9 + 0.5 * r(draw++));
        const g = Math.max(0, final - size) / life;
        this.#puff(born, CAP, cx, top, cz, reach * Math.cos(th) * dSmoke, (ground + height - top) * dSmoke, reach * Math.sin(th) * dSmoke, dSmoke, size, g, life);
        continue;
      } else if (look.mushroom) {
        height = 0.9 * H * r(draw++);
        reach = 0.08 * H * r(draw++);
        size = 0.3 * R;
        final = 0.6 * R;
      } else {
        const u = r(draw++);
        height = H * (0.25 + 0.75 * u);
        reach = 0.15 * H * r(draw++) * (height / H);
        size = 0.3 * R;
        final = R * (0.5 + 0.6 * (height / H));
      }
      const g = Math.max(0, final - size) / life;
      this.#puff(born, SMOKE, cx, cy, cz, reach * Math.cos(th) * dSmoke, (ground + height - cy) * dSmoke, reach * Math.sin(th) * dSmoke, dSmoke, size, g, life);
    }
    // Debris: chunks thrown up and out, falling to the ground under where they were thrown from.
    for (let i = 0; i < look.chunks; i++) {
      const th = 2 * Math.PI * r(draw++);
      const el = (Math.PI / 12) * (1 + 4 * r(draw++));
      const v = look.chunkSpeed * (0.5 + 0.5 * r(draw++));
      const vx = v * Math.cos(el) * Math.cos(th);
      const vy = v * Math.sin(el);
      const vz = v * Math.cos(el) * Math.sin(th);
      const land = landingAge(cy, vy, this.#groundAt(f, cx, cz, vx, vy, vz, cy) + 0.1);
      this.#chunk(step, cx, cy, cz, vx, vy, vz, land, look.chunkSize * (0.5 + r(draw++)));
    }
    // The ring follows this blast's row from now on.
    const ring = this.#ringHead;
    this.#ringHead = (this.#ringHead + 1) % RINGS;
    this.#ringRow[ring] = { x: cx, y: cy, z: cz, yieldKg: row.yieldKg, vessel: row.vessel, front: row.front };
    this.ringCentre.set([cx, ground + RING_LIFT, cz], ring * 3);
    this.seen.push({ step, yieldKg: row.yieldKg, vessel: row.vessel, centre: [cx, cy, cz], ground, look, ring });
    if (this.seen.length > SEEN) this.seen.shift();
    this.blastsSpawned++;
    this.version++;
  }

  /** The ground under the point where a chunk thrown from `(x, y, z)` at `v` would come down, read at its flat-ground landing spot. */
  #groundAt(f: FrameInput, x: number, z: number, vx: number, vy: number, vz: number, y: number): number {
    const g0 = this.#ground(f, x, z);
    const a = landingAge(y, vy, g0);
    return this.#ground(f, x + vx * a, z + vz * a);
  }

  #puff(born: number, kind: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, drag: number, size0: number, grow: number, end: number): void {
    const i = this.#puffHead;
    this.#puffHead = (this.#puffHead + 1) % this.puffPool;
    this.p0.set([x, y, z], i * 3);
    this.v0.set([vx, vy, vz], i * 3);
    this.born[i] = born;
    this.end[i] = end;
    this.drag[i] = drag;
    this.size0[i] = size0;
    this.grow[i] = grow;
    this.kind[i] = kind;
    this.puffsSpawned++;
  }

  #chunk(born: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, land: number, size: number): void {
    const i = this.#chunkHead;
    this.#chunkHead = (this.#chunkHead + 1) % this.chunkPool;
    this.cp0.set([x, y, z], i * 3);
    this.cv0.set([vx, vy, vz], i * 3);
    this.chunkBorn[i] = born;
    this.chunkLand[i] = land;
    this.chunkSize[i] = size;
    this.chunksSpawned++;
  }

  /** Each ring takes its blast's front from this frame's rows, cut where the sphere meets the ground; off once the row is gone. */
  #rings(f: FrameInput): void {
    for (let k = 0; k < RINGS; k++) {
      const t = this.#ringRow[k];
      if (!t) continue;
      const row = f.blasts?.find((b) => same(t, b));
      if (!row) {
        this.#ringRow[k] = null;
        this.ringOn[k] = 0;
        continue;
      }
      const h = t.y - (this.ringCentre[k * 3 + 1]! - RING_LIFT);
      const r2 = row.front * row.front - h * h;
      this.ringRadius[k] = r2 > 0 ? Math.sqrt(r2) : 0;
      this.ringOn[k] = r2 > 0 ? 1 : 0;
    }
  }

  /** The live rings as segments (six numbers each), 48 per ring, for the debug view. */
  ringLines(): Float64Array {
    const SEG = 48;
    let on = 0;
    for (let k = 0; k < RINGS; k++) on += this.ringOn[k]!;
    const out = new Float64Array(on * SEG * 6);
    const a = new Float64Array(3);
    const b = new Float64Array(3);
    let o = 0;
    for (let k = 0; k < RINGS; k++) {
      if (!this.ringOn[k]) continue;
      const c = this.ringCentre.subarray(k * 3, k * 3 + 3);
      const r = this.ringRadius[k]!;
      for (let j = 0; j < SEG; j++) {
        const t0 = (2 * Math.PI * j) / SEG;
        const t1 = (2 * Math.PI * (j + 1)) / SEG;
        ringAt(c, r, Math.cos(t0), Math.sin(t0), 0, a);
        ringAt(c, r, Math.cos(t1), Math.sin(t1), 0, b);
        out.set(a, o);
        out.set(b, o + 3);
        o += 6;
      }
    }
    return out;
  }

  puff(i: number): Puff {
    return { p0: this.p0.subarray(i * 3, i * 3 + 3), v0: this.v0.subarray(i * 3, i * 3 + 3), drag: this.drag[i]!, size0: this.size0[i]!, grow: this.grow[i]!, end: this.end[i]! };
  }

  liveCount(step: number, kind = 0): number {
    let n = 0;
    for (let i = 0; i < this.puffPool; i++) {
      if (this.kind[i] === 0 || (kind !== 0 && this.kind[i] !== kind)) continue;
      const a = (step - this.born[i]!) / 60;
      if (a >= 0 && a < this.end[i]!) n++;
    }
    return n;
  }

  liveChunks(step: number): number {
    let n = 0;
    for (let i = 0; i < this.chunkPool; i++) {
      if (this.chunkBorn[i]! < 0) continue;
      const a = (step - this.chunkBorn[i]!) / 60;
      if (a >= 0 && a < this.chunkLand[i]! + CHUNK_REST) n++;
    }
    return n;
  }

  debug(step: number): ExplosionDebug {
    const byKind: [number, number, number, number] = [0, 0, 0, 0];
    let puffs = 0;
    for (let i = 0; i < this.puffPool; i++) {
      const k = this.kind[i]!;
      const a = (step - this.born[i]!) / 60;
      if (k === 0 || !(a >= 0 && a < this.end[i]!)) continue;
      puffs++;
      byKind[k - 1]!++;
    }
    let rings = 0;
    for (let k = 0; k < RINGS; k++) rings += this.ringOn[k]!;
    return { puffs, byKind, chunks: this.liveChunks(step), rings };
  }

  snapshot(): { p0: Float64Array; v0: Float64Array; born: Float64Array; kind: Uint8Array; cp0: Float64Array; cv0: Float64Array; chunkBorn: Float64Array; spawned: number } {
    return { p0: Float64Array.from(this.p0), v0: Float64Array.from(this.v0), born: Float64Array.from(this.born), kind: Uint8Array.from(this.kind), cp0: Float64Array.from(this.cp0), cv0: Float64Array.from(this.cv0), chunkBorn: Float64Array.from(this.chunkBorn), spawned: this.puffsSpawned + this.chunksSpawned };
  }
}

/** The same blast: one centre and one yield. */
function same(a: Row, b: Row): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z && a.yieldKg === b.yieldKg;
}
