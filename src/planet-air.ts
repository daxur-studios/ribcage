// Plan 034 experiment. A climate snapshot belongs to the caller. No second
// weather clock, saved inventory or dependency on a particular climate model.
import type { CommandBatch } from './commands.ts';
import type { World } from './world.ts';

type XYZ = readonly [number, number, number];
type Vector = { x: number; y: number; z: number };

/** Planet-fixed +Y north, longitude zero at +Z, east towards +X there.
 * Prepare once per absolute date. Return ground-relative m/s, including any
 * resolved vertical motion. Height for surface shear is clearance in metres. */
export type ClimateWind = (direction: Vector, clearanceM: number, altitudeM: number) => Vector;

export interface AirColumn {
  radiusM: number;
  gravityMS2: number;
  pressurePa: number; // at reference radius
  gasConstant: number; // specific, J/(kg K)
  gamma: number; // ratio of specific heats
  /** Ascending radial altitudes, including zero. Last row starts vacuum. */
  layers: readonly (readonly [altitudeM: number, temperatureK: number])[];
}

export interface PlanetAir {
  altitudeM: number;
  wind: XYZ; // Ribcage axes
  pressurePa: number;
  densityKgM3: number;
  temperatureK: number;
  soundMS: number;
}

// For inverse-square gravity, H = Rh/(R+h) gives dH/dh = g(h)/g0.
// Assume T linear in H between rows. Integrate d ln p = -g0 dH / (Rgas T).
// log1p keeps nearly isothermal layers continuous with constant ones.
function pressureRatio(dH: number, fromK: number, toK: number, gOverR: number): number {
  const change = (toK - fromK) / fromK;
  const meanInverseT = (change === 0 ? 1 : Math.log1p(change) / change) / fromK;
  return Math.exp(-gOverR * dH * meanInverseT);
}

/** Build once per climate column revision. Rebuild after a gas or thermal
 * change. Below the first row the caller needs a deeper model. */
export function planetAir(column: AirColumn) {
  const { radiusM, gravityMS2, pressurePa, gasConstant, gamma, layers } = column;
  const positive = (v: number) => Number.isFinite(v) && v > 0;
  if (![radiusM, gravityMS2, gasConstant, gamma].every(positive) || gamma <= 1 ||
      !Number.isFinite(pressurePa) || pressurePa < 0 || layers.length < 2) {
    throw new RangeError('Invalid atmosphere');
  }
  const gOverR = gravityMS2 / gasConstant;
  const height = (h: number) => h / (1 + h / radiusM);
  const rows = layers.map(([h, t], i) => {
    if (!Number.isFinite(h) || h < -radiusM / 2 || !positive(t) || !positive(gamma * gasConstant * t) ||
        (i > 0 && !(height(h) > height(layers[i - 1][0])))) {
      throw new RangeError('Invalid air layer');
    }
    return { h, H: height(h), t, p: pressurePa };
  });
  const zero = rows.findIndex(row => row.h === 0);
  const top = rows.at(-1)!;
  if (zero < 0 || top.h <= 0) throw new RangeError('Missing reference or upper atmosphere');
  // Integrate away from the supplied pressure in both directions.
  for (const step of [-1, 1]) {
    for (let i = zero + step; i >= 0 && i < rows.length; i += step) {
      const a = rows[i - step], b = rows[i];
      if (pressurePa > 0) {
        b.p = a.p * pressureRatio(b.H - a.H, a.t, b.t, gOverR);
        if (!positive(b.p)) throw new RangeError('Pressure outside numeric range');
      }
    }
  }

  // Position relative to the planet centre, in Ribcage axes (+Y at the
  // prime meridian on the equator, -Z north). No planet rotation added here.
  return (offsetM: XYZ, background: ClimateWind, terrainM = 0): PlanetAir => {
    const [x, y, z] = offsetM;
    const r = Math.hypot(x, y, z);
    // Reconstructing an exact boundary from a unit direction can land a
    // few ulps outside it, especially on a large planet.
    const raw = r - radiusM;
    const epsilon = 4 * Number.EPSILON * Math.max(radiusM, r);
    const h = Math.abs(raw - rows[0].h) <= epsilon ? rows[0].h :
      Math.abs(raw - top.h) <= epsilon ? top.h : raw;
    if (!Number.isFinite(r) || !Number.isFinite(terrainM) || r === 0 || h < rows[0].h) {
      throw new RangeError('Point outside air column');
    }
    if (pressurePa === 0 || h >= top.h) {
      return { altitudeM: h, wind: [0, 0, 0], pressurePa: 0, densityKgM3: 0, temperatureK: 0, soundMS: 0 };
    }
    const i = rows.findIndex(row => row.h > h);
    const a = rows[i - 1], b = rows[i];
    const dH = height(h) - a.H;
    const t = a.t + (b.t - a.t) * (dH / (b.H - a.H));
    const p = a.p * pressureRatio(dH, a.t, t, gOverR);
    const densityKgM3 = p / (gasConstant * t);
    if (!positive(densityKgM3)) throw new RangeError('Density outside numeric range');
    const v = background({ x: x / r, y: -z / r, z: y / r }, Math.max(0, h - terrainM), h);
    const wind: XYZ = [v.x, v.z, -v.y];
    if (!wind.every(Number.isFinite)) throw new RangeError('Invalid climate wind');
    return { altitudeM: h, wind, pressurePa: p, densityKgM3,
      temperatureK: t, soundMS: Math.sqrt(gamma * gasConstant * t) };
  };
}

/** One isolated active patch only. The current setAir command is world-wide
 * and wakes parked craft. Keep the background breeze off. Local thermals
 * and vortices are still evaluated at each aerodynamic element by the core.
 * Record these commands for replay. Vacuum has no physical sound speed,
 * but setAir requires a positive value even when density disables aero. */
export function setPatchAir(batch: CommandBatch, sample: PlanetAir): void {
  batch.setAir(sample.densityKgM3, 0, sample.wind, sample.densityKgM3 === 0 ? 1 : sample.soundMS);
}

/** One resolved sample across an occupied ball in local world metres.
 * Put the most specific region first. Outside all balls the world's Air applies. */
export interface AirRegion {
  centre: XYZ;
  radiusM: number;
  sample: PlanetAir;
}

interface RegionSave {
  world: Uint8Array;
  tick: number;
  previous: Float64Array;
}

/** Experimental single-host driver. Keep the planet centre fixed between
 * steps. Use this for every step, including one empty step to leave it.
 * Save the game's climate inventory separately at the same date. */
export class RegionalAir {
  readonly #world: World;
  // Two frames of at most 32 balls. Copy down only after a successful step.
  readonly #rows = new Float64Array(2 * 32 * 9);
  #used = 0;
  #tick = 0;

  constructor(world: World) { this.#world = world; }

  /** Absolute date of the next sample, in 60 Hz ticks. */
  get tick() { return this.#tick; }

  /** A later date is for an already cleared interval of parked time only.
   * The caller checks storm tracks and any other wake sources before jumping. */
  step(at: (seconds: number) => readonly AirRegion[], tick = this.#tick) {
    if (!Number.isSafeInteger(tick + 1) || !Number.isSafeInteger(tick) || tick < this.#tick) {
      throw new RangeError('Invalid climate date');
    }
    const regions = at(tick / 60);
    if (regions.length > 32) throw new RangeError('Too many air regions');
    const start = this.#used;
    const rows = this.#rows.subarray(0, start + regions.length * 9);
    let i = start;
    for (const { centre, radiusM, sample } of regions) {
      rows.set(centre, i);
      rows[i + 3] = radiusM;
      rows.set(sample.wind, i + 4);
      rows[i + 7] = sample.densityKgM3;
      rows[i + 8] = sample.densityKgM3 === 0 ? 1 : sample.soundMS;
      i += 9;
    }
    const n = this.#world.core.airRegionsStep(this.#world.host, rows, start / 9);
    rows.copyWithin(0, start);
    this.#used = i - start;
    this.#tick = tick + 1;
    return n;
  }

  save(): RegionSave {
    return { world: this.#world.save(), tick: this.#tick, previous: this.#rows.slice(0, this.#used) };
  }

  load(saved: RegionSave) {
    if (!Number.isSafeInteger(saved.tick) || saved.tick < 0 || saved.previous.length > 32 * 9 ||
        saved.previous.length % 9 !== 0 || !saved.previous.every(Number.isFinite)) {
      throw new RangeError('Invalid regional save');
    }
    this.#world.load(saved.world);
    this.#rows.set(saved.previous);
    this.#used = saved.previous.length;
    this.#tick = saved.tick;
  }
}
