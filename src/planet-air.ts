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
  /** Fade into the next containing region or the altitude-dependent
   * world atmosphere over the outermost metres. Zero keeps a hard edge. */
  blendM?: number;
  sample: PlanetAir;
}

/** A forecast and the exact samples it covers. The first possible change
 * bounds a jump. Bit i flags a complete between-samples crossing in row i
 * during the returned tick. Pure functions of an external climate snapshot. */
export interface AirForecast {
  at(seconds: number): readonly AirRegion[];
  /** Keep exact revision boundaries even at dates where seconds lose precision. */
  atTick?(tick: number): readonly AirRegion[];
  stop(from: number, through: number, clear?: AirClear): { tick: number; swept: number };
}

/** Proof that no parked load samples this ball. Absent during live steps. */
export type AirClear = (x: number, y: number, z: number, radiusM: number) => boolean;

interface RegionSave {
  world: Uint8Array;
  tick: number;
  weatherSkip?: number;
  previous: Float64Array;
  columns?: 10; // Earlier snapshots had nine columns and no blend width.
}

const localOnly: AirForecast = {
  at: () => [],
  stop: (_, through) => ({ tick: through, swept: 0 }),
};

/** Experimental single-host driver. Keep the planet centre fixed between
 * steps. Use this for every step, including one empty step to leave it.
 * Save the game's climate inventory separately at the same date.
 * Local weather adds to this background on the world clock plus any
 * parked ticks skipped by warpLocal. Use this driver's save/load. windAt and
 * airDensityAt use the last supplied regions until the next step. */
export class RegionalAir {
  readonly #world: World;
  #rows = new Float64Array(32 * 10);
  #last = new Float64Array(32 * 10);
  #used = 0;
  #tick = 0;
  #weatherSkip = 0;

  constructor(world: World) { this.#world = world; }

  /** Absolute date of the next sample, in 60 Hz ticks. */
  get tick() { return this.#tick; }

  /** A later date is for an already cleared interval of parked time only.
   * Check storm tracks and other wake sources first. Disable local weather
   * before jumping because its clock advances only on simulated steps. */
  step(at: (seconds: number) => readonly AirRegion[], tick = this.#tick) {
    if (!Number.isSafeInteger(tick + 1) || !Number.isSafeInteger(tick) || tick < this.#tick) {
      throw new RangeError('Invalid climate date');
    }
    return this.#advance(this.#encode(at(tick / 60)), tick, 0);
  }

  /** Run one physics step towards an exclusive climate deadline. Inspect
   * events after each call. The host must bound until by its next external
   * event. Live or busy worlds advance just one tick. A parked jump skips
   * climate dates only, never increments the world's physics step counter
   * by more than one. Use until = tick + 1 for ordinary swept playback. */
  warp(field: AirForecast, until: number) {
    return this.#warp(field, until, false);
  }

  /** Also advance the core's gust and vortex clock across parked time.
   * Omit field for native weather alone. As with warp, stop at the
   * next external edit and inspect events after each returned step. */
  warpLocal(until: number, field: AirForecast = localOnly) {
    return this.#warp(field, until, true);
  }

  #warp(field: AirForecast, until: number, local: boolean) {
    const from = this.#tick;
    if (!Number.isSafeInteger(until) || until <= from) throw new RangeError('Invalid warp deadline');
    const sample = (tick: number) => this.#encode(field.atTick?.(tick) ?? field.at(tick / 60));
    const now = sample(from);
    const { core, host } = this.#world;
    const remaining = until - from - 1;
    const limit = !remaining ? 0 : local ? Math.min(remaining, core.weatherLimit(host))
      : core.airCanJump(host) ? remaining : 0;
    const quiet = limit > 0 && this.#quiet(now);
    const through = quiet ? from + limit : from;
    const { tick, swept } = field.stop(from, through, quiet ? this.#clear : undefined);
    if (!Number.isSafeInteger(tick) || tick < from || tick > through || swept !== (swept >>> 0)) {
      throw new RangeError('Invalid air forecast');
    }
    return this.#advance(tick === from ? now : sample(tick), tick, swept, local ? tick - from : 0);
  }

  #clear: AirClear = (x, y, z, radius) =>
    this.#world.core.parkedAirClear(this.#world.host, x, y, z, radius);

  #quiet(now: Float64Array) {
    if (this.#used !== now.length) return false;
    const old = this.#last;
    for (let i = 0; i < now.length; i += 10) {
      for (let j = i; j < i + 10; j++) {
        if (now[j] === old[j]) continue;
        // Always apply edits to stationary samples. A moving window can
        // still jump if neither departure nor arrival affects a load.
        if (j >= i + 3) return false;
        if (!this.#clear(old[i], old[i+1], old[i+2], old[i+3]) ||
            !this.#clear(now[i], now[i+1], now[i+2], now[i+3])) return false;
        break;
      }
    }
    return true;
  }

  #encode(regions: readonly AirRegion[]) {
    if (regions.length > 32) throw new RangeError('Too many air regions');
    const rows = this.#rows.subarray(0, regions.length * 10);
    let i = 0;
    for (const { centre, radiusM, sample, blendM = 0 } of regions) {
      rows.set(centre, i);
      rows[i + 3] = radiusM;
      rows.set(sample.wind, i + 4);
      rows[i + 7] = sample.densityKgM3;
      rows[i + 8] = sample.densityKgM3 === 0 ? 1 : sample.soundMS;
      rows[i + 9] = blendM;
      i += 10;
    }
    return rows;
  }

  #advance(rows: Float64Array, tick: number, swept: number, weatherTicks = 0) {
    const mode = tick === this.#tick ? 'step' : 'jump';
    const n = this.#world.core.updateAirRegions(this.#world.host, rows, mode, swept, weatherTicks);
    this.#weatherSkip += weatherTicks;
    [this.#last, this.#rows] = [this.#rows, this.#last];
    this.#used = rows.length;
    this.#tick = tick + 1;
    return n;
  }

  save(): RegionSave {
    return { world: this.#world.save(), tick: this.#tick, weatherSkip: this.#weatherSkip,
      previous: this.#last.slice(0, this.#used), columns: 10 };
  }

  load(saved: RegionSave) {
    const width = saved.columns ?? 9;
    const skipped = saved.weatherSkip ?? 0;
    if (!Number.isSafeInteger(saved.tick) || saved.tick < 0 || (width !== 9 && width !== 10) ||
        !Number.isSafeInteger(skipped) || skipped < 0 || skipped > saved.tick ||
        saved.previous.length > 32 * width || saved.previous.length % width || !saved.previous.every(Number.isFinite)) {
      throw new RangeError('Invalid regional save');
    }
    const rows = this.#rows.subarray(0, saved.previous.length / width * 10);
    for (let i = 0, j = 0; i < rows.length; i += 10, j += width) {
      rows[i + 9] = 0;
      rows.set(saved.previous.subarray(j, j + width), i);
      const radius = rows[i + 3], blend = rows[i + 9];
      if (!(radius > 0 && radius * radius > 0 && Number.isFinite(radius * radius)) ||
          rows[i + 7] < 0 || rows[i + 8] <= 0 || blend < 0 || blend > radius) throw new RangeError('Invalid regional save');
    }
    this.#world.core.requireRegionalAir();
    if (skipped) this.#world.core.requireWeatherWarp();
    this.#world.load(saved.world);
    this.#world.core.updateAirRegions(this.#world.host, rows, 'restore', 0, skipped);
    this.#weatherSkip = skipped;
    [this.#last, this.#rows] = [this.#rows, this.#last];
    this.#used = rows.length;
    this.#tick = saved.tick;
  }
}
