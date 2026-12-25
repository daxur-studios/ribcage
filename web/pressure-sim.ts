// ER 034. Isolated stands use the same gas as live compartments.
import { Port, Room, SUBSTEPS, transfer } from '../src/gas.ts';
export { Port, Room, SUBSTEPS, transfer };
export const HZ = 60;

export const holes = { sealed: 0, pinhole: 0.0001, window: 0.16, hatch: 1.2 };
const loads = {
  case: { mass: 6, area: 0.08 },
  free: { mass: 75, area: 0.48 },
  seated: { mass: 75, area: 0.48 },
};
export type CabinSetup = {
  hole: keyof typeof holes;
  load: keyof typeof loads;
  distance: number;
  door: boolean;
  outside: number;
};

// Fixed test stand, one centred slider. Positive velocity is towards the
// opening. Area is a fit proxy for similarly shaped, aligned silhouettes.
export class Cabin {
  front = new Room(24, 100_000);
  rear = new Room(24, 100_000);
  breach: Port;
  door: Port;
  ports: Port[];
  setup: CabinSetup;
  distance: number;
  speed = 0;
  state: 'inside' | 'jammed' | 'escaped' = 'inside';
  elapsed = 0;
  hitAt: number | null = null;
  equalAt: number | null = null;
  lostKg = 0;
  jetImpulse = 0;
  peakSeatForce = 0;
  rimForce = 0;
  flow = 0;

  constructor(setup: CabinSetup) {
    this.setup = { ...setup };
    this.distance = setup.distance;
    this.breach = new Port(this.front, setup.outside, holes[setup.hole]);
    this.door = new Port(this.rear, this.front, setup.door ? 1.6 : 0);
    this.ports = [this.breach, this.door];
  }

  tick(substeps = SUBSTEPS) {
    const dt = 1 / (HZ * substeps);
    const { load, hole, outside } = this.setup;
    const body = loads[load];
    this.flow = 0;
    for (let i = 0; i < substeps; i++) {
      const density = this.front.kg / this.front.volume;
      transfer(this.ports, dt);
      const expelled = this.breach.kg;
      this.lostKg += expelled;
      this.flow += expelled * HZ;
      this.elapsed += dt;
      const impulse = expelled * this.breach.speed;
      this.jetImpulse += impulse;
      if (this.equalAt === null && Math.abs(this.front.pressure - outside) < 100 &&
          (this.door.area === 0 || Math.abs(this.rear.pressure - outside) < 100)) this.equalAt = this.elapsed;
      if (this.state === 'escaped') {
        this.distance -= this.speed * dt;
        continue;
      }
      if (this.state === 'jammed') {
        // The rim carries this static reaction. Do not also apply free-body drag.
        this.rimForce = (this.front.pressure - outside) * (holes[hole] - this.breach.area);
        continue;
      }

      // Air converges through a hemisphere. Never give the body more
      // outward impulse than the stream carried in this substep.
      const spread = this.breach.area + 2 * Math.PI * this.distance ** 2;
      const wind = density && spread ? expelled / (density * dt * spread) : 0;
      const relative = wind - this.speed;
      const drag = 0.5 * density * body.area * relative * Math.abs(relative);
      const force = Math.min(Math.max(0, impulse / dt), drag);
      if (load === 'seated') {
        this.peakSeatForce = Math.max(this.peakSeatForce, Math.abs(force));
        continue;
      }
      // Sliding resistance. This rig only studies outward motion.
      this.speed = Math.max(0, this.speed + (force / body.mass - 0.12 * 9.81) * dt);
      this.distance -= this.speed * dt;
      if (this.distance > 0) continue;
      this.hitAt = this.elapsed;
      if (body.area <= holes[hole]) {
        this.state = 'escaped';
      } else {
        this.state = 'jammed';
        this.distance = this.speed = 0;
        this.breach.area *= 0.1; // Imperfect seal at the rim.
      }
    }
  }
}

// A single elastic mode of a closed tank. The cross-section has radii
// (1+q) and (1-q) times nominal. Pressure work follows dV/dq = -2 V0 q.
// A chosen critical pressure sets the restoring spring. Stop at failure.
export class Tank {
  gas: Room;
  valve: Port;
  ports: Port[];
  ovality = 0.01;
  rate = 0;
  failed = false;
  exchangedKg = 0;

  constructor(inside: number, area: number) {
    this.gas = new Room(10 * (1 - this.ovality ** 2), inside);
    this.valve = new Port(this.gas, 0, area);
    this.ports = [this.valve];
  }

  tick(outside: number, substeps = SUBSTEPS) {
    this.valve.to = outside;
    const dt = 1 / (HZ * substeps);
    for (let i = 0; i < substeps && !this.failed; i++) {
      transfer(this.ports, dt);
      this.exchangedKg += this.valve.kg;
      const squeeze = (outside - this.gas.pressure) / 40_000;
      const acceleration = 30 ** 2 * (squeeze * this.ovality - (this.ovality - 0.01)) - 12 * this.rate;
      this.rate += acceleration * dt;
      this.ovality += this.rate * dt;
      this.gas.volume = 10 * (1 - this.ovality ** 2);
      this.failed = Math.abs(this.ovality) >= 0.35;
    }
  }
}
