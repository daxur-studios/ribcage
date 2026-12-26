/**
 * Purpose: loose material that has reached the ground of a crash: water that runs downhill, and soil, ice and metal that raise it.
 * Value: anything that falls apart can hand its contents to the world with one call, and every kilogram stays counted.
 * Notes: needs a crash with ground (`settle`). Water drains off the edge of the map, and what lands outside it is counted as gone.
 */

import type { MegaCrash } from './mega-crash.ts';

const WATER = 1000, DIRT = 1600, ICE = 550, METAL = 4000; // kg/m³; ice and metal as loose pieces
/** Steps between updates of water on the ground. */
const EVERY = 8;

export class LooseGround {
  /** Water depth (m) and kg of soil, ice and metal at each point of the crash's ground grid. */
  readonly pool: Float64Array;
  readonly heapSoil: Float64Array;
  readonly heapIce: Float64Array;
  readonly heapMetal: Float64Array;
  /** The tick the water or ground last changed. */
  wetTick = 0;
  /** kg that left the map. */
  readonly gone = { water: 0, soil: 0, metal: 0 };
  readonly crash: MegaCrash;
  readonly #n: number;
  readonly #cell: number;
  readonly #east: Float64Array;
  readonly #south: Float64Array;
  /** The wet part of the ground: first and last column and row. */
  #wet: number[];

  constructor(crash: MegaCrash) {
    this.crash = crash;
    this.#n = crash.heap.points;
    this.#cell = crash.heap.cell;
    const size = crash.ground ? this.#n * this.#n : 0, grid = (): Float64Array => new Float64Array(size);
    this.pool = grid(); this.heapSoil = grid(); this.heapIce = grid(); this.heapMetal = grid(); this.#east = grid(); this.#south = grid();
    this.#wet = [this.#n, -1, this.#n, -1];
  }

  /** Water lying on the ground, kg. */
  get waterKg(): number { return this.pool.reduce((a, d) => a + d, 0) * this.#cell * this.#cell * WATER; }

  /** Puts material on the ground: solids raise it, water lies on it. All in kg. */
  land(x: number, z: number, water: number, ice: number, soil: number, metal = 0): void {
    const n = this.#n, cell = this.#cell, edge = cell * (n - 1) / 2;
    const u = (x + edge) / cell, v = (z + edge) / cell, i = Math.floor(u), j = Math.floor(v);
    if (!this.crash.ground || i < 0 || j < 0 || i >= n - 1 || j >= n - 1) { this.gone.water += water + ice; this.gone.soil += soil; this.gone.metal += metal; return; }
    const k = Math.round(u) + Math.round(v) * n;
    if (soil + ice + metal > 0) this.crash.bury(x, z, soil / DIRT + ice / ICE + metal / METAL);
    this.heapSoil[k]! += soil;
    this.heapIce[k]! += ice;
    this.heapMetal[k]! += metal;
    if (water <= 0) return;
    const a = u - i, b = v - j, deep = water / WATER / (cell * cell), at = i + j * n;
    this.pool[at]! += deep * (1 - a) * (1 - b); this.pool[at + 1]! += deep * a * (1 - b);
    this.pool[at + n]! += deep * (1 - a) * b; this.pool[at + n + 1]! += deep * a * b;
    const r = this.#wet;
    this.#wet = [Math.min(r[0]!, i), Math.max(r[1]!, i + 1), Math.min(r[2]!, j), Math.max(r[3]!, j + 1)];
    this.wetTick = this.crash.tick;
  }

  /** Call once a step, after the crash has stepped. */
  step(): void { if (this.crash.ground && this.crash.tick % EVERY === 0) this.#run(); }

  /** Water on the ground runs downhill, over whatever has piled up. It drains off the edge of the map. */
  #run(): void {
    const bed = this.crash.ground!, { pool } = this, dt = this.crash.dt * EVERY, g = this.crash.gravity, [x0, x1, z0, z1] = this.#wet as [number, number, number, number], n = this.#n, cell = this.#cell;
    if (x1 < 0) return;
    const i0 = Math.max(0, x0 - 1), i1 = Math.min(n - 1, x1 + 1), j0 = Math.max(0, z0 - 1), j1 = Math.min(n - 1, z1 + 1);
    const pipes: [Float64Array, number][] = [[this.#east, 1], [this.#south, n]];
    for (const [q, to] of pipes) for (let j = j0; j <= (to === 1 ? j1 : j1 - 1); j++) for (let i = i0; i <= (to === 1 ? i1 - 1 : i1); i++) {
      const k = i + j * n, m = k + to, a = bed[k]! + pool[k]!, b = bed[m]! + pool[m]!, deep = Math.max(a, b) - Math.max(bed[k]!, bed[m]!);
      if (deep < 0.02) { q[k] = 0; continue; }
      // Rough ground: drag grows with speed and with how thin the sheet is.
      const drag = 1 + dt * g * 0.0025 * Math.abs(q[k]!) / (deep * deep * Math.cbrt(deep));
      q[k] = (q[k]! + dt * g * deep * (a - b) / cell) / drag;
    }
    const wants = new Float64Array(pool.length), part = dt / cell;
    for (const [q, to] of pipes) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = i + j * n; if (q[k]) wants[q[k]! > 0 ? k : k + to]! += Math.abs(q[k]!) * part; }
    // No point gives more than it has. Settled before any water moves.
    for (const [q, to] of pipes) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = i + j * n, from = q[k]! > 0 ? k : k + to;
      if (q[k] && wants[from]! > pool[from]!) q[k]! *= pool[from]! / wants[from]!;
    }
    const next = [n, -1, n, -1];
    for (const [q, to] of pipes) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = i + j * n; if (q[k]) { pool[k]! -= q[k]! * part; pool[k + to]! += q[k]! * part; } }
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = i + j * n;
      if (pool[k]! < 0) pool[k] = 0;
      if (pool[k] === 0) continue;
      if (i === 0 || j === 0 || i === n - 1 || j === n - 1) { this.gone.water += pool[k]! * cell * cell * WATER; pool[k] = 0; continue; }
      next[0] = Math.min(next[0]!, i); next[1] = Math.max(next[1]!, i); next[2] = Math.min(next[2]!, j); next[3] = Math.max(next[3]!, j);
    }
    this.#wet = next;
    this.wetTick = this.crash.tick;
  }
}
