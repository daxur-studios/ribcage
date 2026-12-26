import type { PressureReading } from './pressure-hull.ts';

/** Absolute inlet pressures, in Pa. The minimum is a fraction of rated flow. */
export interface FeedLimits {
  zeroFlowPa: number;
  fullFlowPa: number;
  tripBelow: number;
}

/**
 * Optional intake limit for an engine or bank sharing a pressure source.
 * Run once per tick between PressureHull.apply and the throttle command.
 * The native feed still accounts for actual fuel, mass, thrust and exhaustion.
 */
export class PressureFeed {
  readonly #limits: FeedLimits;
  #tripped: boolean;

  constructor(limits: FeedLimits, tripped = false) {
    const { zeroFlowPa, fullFlowPa, tripBelow } = limits;
    if (!Number.isFinite(zeroFlowPa) || zeroFlowPa < 0 || !Number.isFinite(fullFlowPa) ||
        fullFlowPa <= zeroFlowPa || !Number.isFinite(tripBelow) || tripBelow < 0 || tripBelow > 1)
      throw new RangeError('Invalid pressure feed limits');
    this.#limits = { ...limits };
    this.#tripped = tripped;
  }

  /** Save this latch alongside the gas inventory. A restart rechecks the inlet. */
  get tripped() { return this.#tripped; }
  restart() { this.#tripped = false; }

  throttle(request: number, tank: Pick<PressureReading, 'insidePa'> | null): number {
    if (!(request >= 0 && request <= 1) || !Number.isFinite(request)) throw new RangeError('Invalid throttle');
    if (this.#tripped || request === 0) return 0;
    const pa = tank?.insidePa ?? 0;
    if (!Number.isFinite(pa) || pa < 0) throw new RangeError('Invalid inlet pressure');
    const { zeroFlowPa, fullFlowPa, tripBelow } = this.#limits;
    // Fixed restriction approximation. Low demand may fit even a partly
    // starved inlet. Trip on available capacity, never on pilot demand.
    const capacity = Math.sqrt(Math.max(0, (pa - zeroFlowPa) / (fullFlowPa - zeroFlowPa)));
    this.#tripped = capacity === 0 || capacity < tripBelow;
    return this.#tripped ? 0 : Math.min(request, capacity);
  }
}
