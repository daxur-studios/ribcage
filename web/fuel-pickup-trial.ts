import type { Core } from '../src/core.ts';
import { PressureFeed } from '../src/pressure-feed.ts';
import { capacity, duration, Tanker, trigger, type Drive, type Tank } from './tanker-sim.ts';

export type Plumbing = 'single' | 'dual' | 'collector';
export const designs = ['single', 'dual', 'collector'] as const;
export const hz = 60, ticks = duration - trigger;
export const portHeight = .055, flow = .5; // m, kg/s for both thrusters
const kgPerL = .8, transfer = 1; // kg/s into collector while covered
const pressure = { insidePa: 120000 };

// Diagonal cut through the two inlet centres in the open tank.
// u = -1 at rear left, +1 at front right. Clip AFTER sampling the plane.
export function section(tank: Tank) {
  if (tank.depths.length !== 1) throw new Error('Section requires an open tank');
  const rise = 1.875 * tank.along.slope + .875 * tank.across.slope;
  return { level: tank.level, rise };
}

export interface PickupFrame {
  level: number;
  rise: number;
  rear: boolean;
  front: boolean;
  source: 'rear' | 'front' | 'reserve' | 'none';
  reserve: number;
  bulk: number;
  fuel: number;
  burnt: number;
  thrust: number;
  tripped: boolean;
  restart: boolean;
  speed: number;
  x: number;
  z: number;
  yaw: number;
}

class Rig extends Tanker {
  readonly design: Plumbing;
  readonly limit: number;
  readonly retry: boolean;
  readonly feed = new PressureFeed({ zeroFlowPa: 85000, fullFlowPa: 114000, tripBelow: .35 });
  reserve = 0;
  covered = 0;
  rear = false;
  front = false;
  restart = false;
  source: PickupFrame['source'] = 'none';

  constructor(core: Core, drive: Drive, design: Plumbing, limit: number, retry: boolean) {
    super(core, .25, drive, true, 'open', 25, kgPerL);
    this.design = design;
    this.retry = retry;
    this.limit = design === 'collector' ? limit : 0;
  }

  start() {
    const corners = this.vehicle.corners.slice(0, 8);
    const fill = this.tank.fill;
    // The chassis already carries this fuel. Register just its burn shares.
    this.batch.addTank(capacity * kgPerL, this.tank.mass);
    this.batch.addTankNodes(0, Array.from(corners, (id, i) => [id, (i < 4 ? 1 - fill / 2 : fill / 2) / 4] as const));
    for (const [a, b] of [[1, 0], [2, 3]]) {
      this.batch.addThruster(corners[a], corners[b], 500);
      this.batch.addFeed(a - 1, flow / 2, [0]);
    }
    this.apply();
    this.world.trackEngines(true);
    this.reserve = this.tank.drain(0, this.limit / kgPerL) * kgPerL;
  }

  override couple() {
    super.couple();
    const { level, rise } = section(this.tank);
    this.rear = level - rise > portHeight;
    this.front = level + rise > portHeight;
    const inlet = this.rear ? 'rear' : this.design === 'dual' && this.front ? 'front' : 'none';
    const wet = inlet !== 'none';
    this.covered = wet ? this.covered + 1 : 0;
    this.restart = this.retry && this.feed.tripped && this.covered === hz / 2;
    if (this.restart) this.feed.restart();

    // Feed directly while wet. Reserve covers whole dry ticks only.
    const enough = (wet ? this.tank.mass : this.reserve) + 1e-10 >= flow / hz;
    this.source = !enough ? 'none' : wet ? inlet : 'reserve';
    const throttle = this.feed.throttle(1, enough ? pressure : null);
    this.batch.setThrottle(0, throttle);
    this.batch.setThrottle(1, throttle);
    this.apply();
  }

  sample(): PickupFrame {
    this.tick();
    let burnt = 0, thrust = 0;
    for (const burn of this.world.engineBurns()) {
      burnt += burn.fuelKg;
      thrust += Math.hypot(...burn.exhaust);
    }
    // Native burn is authoritative. Refill uses only spare inlet capacity,
    // even while the engines are waiting to restart.
    if (this.source === 'reserve') this.reserve = Math.max(0, this.reserve - burnt);
    else {
      this.tank.drain(0, burnt / kgPerL);
      if (this.rear && this.reserve < this.limit) {
        const refill = Math.min(this.limit - this.reserve, transfer / hz - burnt);
        this.reserve += this.tank.drain(0, refill / kgPerL) * kgPerL;
      }
    }
    return {
      ...section(this.tank), rear: this.rear, front: this.front, source: this.source,
      reserve: this.reserve, bulk: this.tank.mass, fuel: this.world.tankFuel()[0],
      burnt, thrust, tripped: this.feed.tripped, restart: this.restart, speed: this.speed,
      x: this.x, z: this.z, yaw: this.yaw,
    };
  }
}

export function trial(core: Core, drive: Drive, design: Plumbing, limit: .5 | 1 | 2, retry: boolean) {
  const rig = new Rig(core, drive, design, limit, retry);
  try {
    rig.start();
    while (rig.frame < trigger) rig.tick();
    const frames: PickupFrame[] = [];
    while (rig.frame < duration) {
      if (rig.tipped) throw new Error('Outside upright tanker range');
      frames.push(rig.sample());
    }
    return { frames, hash: rig.world.stateHash };
  } finally {
    rig.free();
  }
}
