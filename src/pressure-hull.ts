/**
 * One gas inventory on a real, outward-wound compartment (Plan 043).
 * The core supplies moving geometry and edge damage. The host supplies
 * pressure alongside weather. Store both inputs for replay.
 */
import { STEP_SECONDS } from './design.ts';
import { Port, Room, SUBSTEPS, transfer } from './gas.ts';
import type { World } from './world.ts';

export interface PressureReading {
  /** Full enclosure, including any liquid. */
  volumeM3: number;
  gasVolumeM3: number;
  /** Actual regulator draw. Subtract this from the host's supply. */
  addedKg: number;
  /** Missing faces only, excluding the deliberate vent. */
  breachM2: number;
  /** After this tick's gas transfer, before the structural solve. */
  insidePa: number;
  /** Gas transfer averaged over the tick, before substep compression. */
  loadPa: number;
  /** Positive out of the compartment, negative on refill. */
  outKg: number;
}

function check(value: number, label: string) {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(label);
}

export class PressureHull {
  readonly #world: World;
  readonly #index: number;
  readonly #fuel?: { tank: number; densityKgM3: number };
  readonly #gas: Room;
  readonly #hole: Port;
  readonly #ports: Port[];
  #next: bigint;

  /** Attach after assembly. Optionally bind one existing liquid fuel tank. */
  constructor(world: World, compartment: number, insidePa: number, fuel?: { tank: number; densityKgM3: number }) {
    check(insidePa, 'Invalid initial pressure');
    if (!Number.isInteger(compartment) || compartment < 0 || compartment >= 0xffffffff)
      throw new RangeError('Invalid compartment');
    const surface = world.core.pressureSurface(world.host, compartment);
    if (!surface || !(surface[0] > 0)) throw new Error('Expected a live compartment with positive volume');
    this.#index = compartment;
    this.#world = world;
    if (fuel) {
      if (!Number.isFinite(fuel.densityKgM3) || fuel.densityKgM3 <= 0) throw new RangeError('Invalid fuel density');
      this.#fuel = { ...fuel };
    }
    const volume = surface[0] - this.#liquid();
    if (!(volume > 0)) throw new RangeError('Fuel leaves no gas space');
    this.#gas = new Room(volume, insidePa);
    this.#hole = new Port(this.#gas, 0, 0);
    this.#ports = [this.#hole];
    this.#next = world.stepCount;
  }

  #liquid() {
    const f = this.#fuel;
    return f ? this.#world.core.tankFuelKg(this.#world.host, f.tank) / f.densityKgM3 : 0;
  }

  /** Save at a step boundary alongside World.save(). Restore after loading that world. */
  get kg(): number { return this.#gas.kg; }

  restore(kg: number) {
    check(kg, 'Invalid gas mass');
    this.#gas.kg = kg;
    this.#next = this.#world.stepCount;
  }

  /**
   * Call once per fixed step, after applying edits and before stepping.
   * Supply static pressure at the hull, e.g. planetAir's pressurePa. An optional
   * balanced vent exchanges gas without directing thrust. Null means the volume
   * is lost (split, missing corner, inversion or at least half the skin
   * gone by area, or no gas space). Retire this inventory then. A supply
   * can add up to maxKg this step before venting, targeting absolute Pa.
   * Burn in this step changes gas space at the next boundary.
   */
  apply(outsidePa: number, ventM2 = 0, supply?: { targetPa: number; maxKg: number }): PressureReading | null {
    check(outsidePa, 'Invalid ambient pressure');
    check(ventM2, 'Invalid vent area');
    if (supply) {
      check(supply.targetPa, 'Invalid supply pressure');
      check(supply.maxKg, 'Invalid supply mass');
    }
    const w = this.#world;
    if (w.stepCount !== this.#next) throw new Error('Pressure needs one update per step or a restored gas mass');
    const s = w.core.pressureSurface(w.host, this.#index);
    if (!s || !(s[0] > 0)) return null;
    const gas = this.#gas;
    const liquid = this.#liquid();
    if (s[0] <= liquid) return null;
    gas.volume = s[0] - liquid;
    this.#hole.to = outsidePa;
    this.#hole.area = s[1] + ventM2;
    const startKg = gas.kg;
    const addedKg = supply ? Math.min(supply.maxKg, gas.deficitKg(supply.targetPa)) : 0;
    gas.kg += addedKg;
    const beforeVent = gas.kg;
    let loadPa = gas.pressure - outsidePa;
    if (this.#hole.area > 0) {
      // Average over the blowdown, so a large tear doesn't carry the initial
      // pressure for a whole frame after it has already equalised.
      loadPa = 0;
      for (let i = 0; i < SUBSTEPS; i++) {
        const before = gas.pressure;
        transfer(this.#ports, STEP_SECONDS / SUBSTEPS);
        loadPa += ((before + gas.pressure) * 0.5 - outsidePa) / SUBSTEPS;
      }
    }
    if (Math.abs(loadPa) < 1e-8) loadPa = 0;
    if (!w.core.pressureLoad(w.host, this.#index, Math.max(0, outsidePa + loadPa), outsidePa, liquid)) {
      gas.kg = startKg;
      throw new Error('Compartment load refused or already applied');
    }
    this.#next++;
    return { volumeM3: s[0], gasVolumeM3: gas.volume, breachM2: s[1], insidePa: gas.pressure,
      loadPa, addedKg, outKg: beforeVent - gas.kg };
  }
}
