/** One inhabited, flat facet of a ring. +Y points at the hub, +Z along the axle.
 * The orbit is common free fall. Only spin and changes of spin affect this lab.
 */
import { CommandBatch, NO_SEGMENT } from './commands.ts';
import { type Core, NODE_PARKED } from './core.ts';
import { addHuman } from './parts/human.ts';
import { restArms, type Walker } from './parts/walker.ts';
import { World } from './world.ts';

export const RADIUS = 24;
export const NOMINAL_SPIN = Math.sqrt(9.81 / RADIUS);
const MASS = 20;
const DT = 1 / 60;
const RAMP = 240;

export class Station {
  readonly world: World;
  readonly walker: Walker;
  readonly cargo: number[] = [];
  positions: Float64Array;
  parked: boolean[] = [];
  tick = 0;
  angle = 0;
  spin = NOMINAL_SPIN;
  targetSpin = NOMINAL_SPIN;
  walking = true;
  direction = 1;
  #ramp = 0;
  #turn = 0;
  #stopped = true;

  constructor(core: Core) {
    const w = this.world = new World(core);
    const b = new CommandBatch();
    b.setTerrain(2, 2, -10, -10, 20, 0.95);
    b.setSleeping('park');
    // A shorter stride keeps the feet under the suit at reduced gravity.
    this.walker = addHuman(b, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: 0.04, z: -4 },
      { hipAmp: 0.52, kneeAmp: 1.05, stride: 1.34 });
    restArms(b, this.walker);
    let node = this.walker.nodeCount;
    let segment = this.walker.segmentCount;
    for (const x of [-2.45, 2.45]) {
      for (const z of [0, -4, 4]) {
        this.cargo.push(node);
        b.addSegment(NO_SEGMENT, 0, 0.01, 1e-5);
        for (let k = 0; k < 8; k++) {
          b.addNode(x + (k & 1 ? 0.32 : -0.32), (k & 2 ? 0.73 : 0.09) + this.cargo.length * 0.075,
            z + (k & 4 ? 0.32 : -0.32), 8 / MASS, 0.09);
          b.setNodeSegment(node++, segment);
        }
        b.makeRigid(segment++);
      }
    }
    b.setContact(0.8, 2);
    b.allCollide('nodes', Array(node).fill(true));
    if (w.apply(b).rejected) {
      w.free();
      throw new Error('Station setup rejected');
    }
    this.positions = w.positions();
  }

  get gravity(): number { return this.spin * this.spin * RADIUS; }
  get asleep(): number { return this.parked.filter(Boolean).length; }

  /** The controller's next input depends on its phase as well as the pose. */
  save() {
    return {
      frame: this.world.saveInFrame(), angle: this.angle,
      spin: this.spin, targetSpin: this.targetSpin, ramp: this.#ramp,
      walking: this.walking, direction: this.direction, turn: this.#turn, stopped: this.#stopped,
    };
  }

  load(saved: ReturnType<Station['save']>): void {
    this.world.loadInFrame(saved.frame);
    this.tick = Number(this.world.stepCount);
    this.angle = saved.angle;
    this.spin = saved.spin;
    this.targetSpin = saved.targetSpin;
    this.#ramp = saved.ramp;
    this.walking = saved.walking;
    this.direction = saved.direction;
    this.#turn = saved.turn;
    this.#stopped = saved.stopped;
    this.refresh();
  }

  changeSpin(low: boolean): void {
    this.targetSpin = NOMINAL_SPIN * (low ? 0.8 : 1);
    this.#ramp = RAMP;
  }

  /** A one-step vertical impulse. Tangential deflection comes from the frame. */
  toss(index = 0): void {
    const b = new CommandBatch();
    const first = this.cargo[index];
    if (!this.parked[index]) return;
    for (let i = first; i < first + 8; i++) b.addForce(i, 0, 4 * MASS / (8 * DT), 0);
    this.world.apply(b);
  }

  /** Steer with ordinary gait commands. Slow down before turning and
   * correct the sideways drift a flat panel has away from its centre. */
  private patrol(): void {
    if (this.tick < 45 || (!this.walking && this.#stopped)) return;
    const p = this.positions, torso = this.walker.torso;
    const x = (p[3*torso[0]]+p[3*torso[7]])/2;
    const z = (p[3*torso[0]+2]+p[3*torso[7]+2])/2;
    if (!this.#turn && z*this.direction > 4.8) this.#turn = 1;
    let hx = -0.75*x, hz = this.direction, speed = 1.05;
    if (this.#turn) {
      const t = Math.max(-1, Math.min(1, (90-this.#turn)/50));
      hx = this.direction*(1-t*t);
      hz = this.direction*t;
      speed = 0;
      if (this.walking && ++this.#turn > 160) {
        this.direction *= -1;
        this.#turn = 0;
      }
    }
    this.#stopped = !this.walking;
    const b = new CommandBatch();
    b.setCharacterMove(0,hx,0,hz,this.walking ? speed : 0);
    this.world.apply(b);
  }

  step(): void {
    this.patrol();
    const delta = this.#ramp ? (this.targetSpin - this.spin) / this.#ramp-- : 0;
    this.world.stepInFrame({
      pivot: [0, RADIUS, 0], residual: [0, 0, 0],
      omega: [0, 0, this.spin], alpha: [0, 0, delta / DT],
    });
    this.angle = (this.angle + (this.spin + 0.5 * delta) * DT) % (2 * Math.PI);
    this.spin += delta;
    this.tick++;
    this.refresh();
  }

  private refresh(): void {
    this.positions = this.world.positions();
    const flags = this.world.core.nodeFlags(this.world.host);
    this.parked = this.cargo.map(i => !!(flags[i] & NODE_PARKED));
  }

  dispose(): void { this.world.free(); }
}
