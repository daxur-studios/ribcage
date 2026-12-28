/**
 * Purpose: lets a visitor fly the plane. The stick asks for a nose angle and a heading, and this moves the control surfaces to hold them.
 * Value: left alone the plane rears up and stalls. With this it flies straight when nothing is pressed.
 */
import { JOINT_ROTOR, STEP_SECONDS, type CommandBatch } from '@daxur-studios/ribcage';
import { PLANE_LOCK_BREAK, controlStrips, legMech, planeState, type PlaneFlight, type WorldReads } from '../../sim/runway-plane';

/** What the visitor asks for now. */
export interface Stick {
  /** From 0 to 1. */
  throttle: () => number;
  /** 1 raises the nose, -1 lowers it. */
  pitch: () => number;
  /** 1 turns right, -1 turns left. */
  turn: () => number;
  brake: () => boolean;
  gearDown: () => boolean;
}

const DEG = Math.PI / 180;
/** The pilot looks ten times a second, which is what its gains were found for. */
const PERIOD = 6;
const SECONDS = PERIOD * STEP_SECONDS;
/** Below this speed the tail has too little air to work with, metres a second. */
const FLYING = 26;
/** Nose angles, degrees, and how fast the stick moves the one asked for. */
const NOSE = { rate: 6, low: -8, high: 10, start: 5 };
/** How far to the side a held stick points the plane, and the bank past which the rudder takes it out again, degrees. Past about 60 it falls into a spiral. */
const TURN = { lead: 8, bank: 18 };
/** The engine eases off between these speeds, metres a second. Faster than that the wings bend too far to be held level. */
const EASE_OFF = { from: 50, to: 58 };
/** On each main wheel, newton-metres. */
const BRAKE = 3000;
/** The plane's middle is lower than this only while it is on its wheels, metres. */
const ON_WHEELS = 3.5;

const limit = (x: number, a: number): number => Math.max(-a, Math.min(a, x));
const round = (x: number, by: number): number => Math.round(x / by) * by;

export class HandPilot {
  readonly #flight: PlaneFlight;
  readonly #stick: Stick;
  readonly #strips: ReturnType<typeof controlStrips>;
  readonly #gear: ReturnType<typeof legMech>;
  readonly #wheels: number[];
  #nose = NOSE.start;
  #heading = 0;
  #trim = 0;
  #last = { pitch: 0, yaw: 0, roll: 0 };
  #gearDown = true;
  #sent = '';
  #status = 'Ready';

  constructor(flight: PlaneFlight, stick: Stick) {
    this.#flight = flight;
    this.#stick = stick;
    this.#strips = controlStrips(flight.craft);
    this.#gear = legMech(flight.craft, PLANE_LOCK_BREAK);
    this.#wheels = ['gAWheelL', 'gAWheelR'].map((id) => flight.craft.joints.findIndex((j) => flight.craft.tree[j.child]!.id === id));
  }

  status(): string {
    return this.#status;
  }

  drive(batch: CommandBatch, step: number, world: WorldReads): void {
    this.#gear.script(batch, step);
    const down = this.#stick.gearDown();
    if (down !== this.#gearDown) {
      this.#gearDown = down;
      this.#gear.mech.press(batch, down ? 'deploy' : 'retract', step);
    }
    if (step % PERIOD !== 0) return;

    const now = planeState(world, this.#flight);
    const first = step === 0;
    const rate = (key: 'pitch' | 'yaw' | 'roll'): number => (first ? 0 : (now[key] - this.#last[key]) / SECONDS);
    const [pitchRate, yawRate, rollRate] = [rate('pitch'), rate('yaw'), rate('roll')];
    if (first) this.#heading = now.yaw;
    this.#last = { pitch: now.pitch, yaw: now.yaw, roll: now.roll };

    this.#nose = Math.max(NOSE.low, Math.min(NOSE.high, this.#nose + this.#stick.pitch() * NOSE.rate * SECONDS));
    const turn = this.#stick.turn();
    // The heading asked for stays just ahead of the plane, so letting go stops the turn.
    if (turn !== 0) this.#heading = now.yaw + turn * TURN.lead;
    const off = shortest(this.#heading - now.yaw);
    // The long wings bend too much for the ailerons to bank it in the air. The rudder does it, by swinging one wing ahead.
    const tooFar = now.roll - limit(now.roll, TURN.bank);

    const onWheels = now.height < ON_WHEELS;
    const flying = now.speed >= FLYING;
    // The faster the air, the less the surfaces have to move.
    const ease = Math.min(1, 28 / Math.max(now.speed, 1));
    const up = this.#nose - now.pitch;
    this.#trim = flying && !onWheels ? limit(this.#trim + 0.5 * ease * up * SECONDS, 15) : 0;
    const angle = {
      elevator: flying ? round(limit(this.#trim + 2.5 * ease * (up - pitchRate), 25), 0.5) : 0,
      rudder: now.speed > 3 ? round(limit(off - yawRate - 1.5 * tooFar - 0.5 * (tooFar === 0 ? 0 : rollRate), 25), 0.5) : 0,
      aileron: onWheels && now.speed > 5 ? round(limit(-0.5 * now.roll - 0.3 * rollRate, 20), 0.5) : 0,
    };
    // Slow on its wheels the plane steers with its brakes.
    const brake = this.#stick.brake() ? BRAKE * Math.min(1, now.speed / 10) : 0;
    const steer = onWheels && !flying ? limit(off, 3) * 500 : 0;
    const wheels = [brake - steer, brake + steer].map((torque) => round(Math.max(0, torque), 50));
    const throttle = round(this.#stick.throttle() * Math.max(0, Math.min(1, (EASE_OFF.to - now.speed) / (EASE_OFF.to - EASE_OFF.from))), 0.02);

    const sent = [...Object.values(angle), ...wheels, throttle].join();
    if (sent !== this.#sent) {
      this.#sent = sent;
      for (const s of this.#strips) batch.setAeroDeflection(s.element, s.sign * angle[s.control] * DEG);
      for (const [k, joint] of this.#wheels.entries()) batch.setJointTarget(joint, JOINT_ROTOR, 0, 100, wheels[k]!);
      for (let t = 0; t < this.#flight.thrusterCount; t++) batch.setThrottle(t, throttle);
    }
    const climb = now.velocity[1];
    this.#status = onWheels ? (now.speed < 1 ? 'On the runway' : 'Rolling') : climb > 1.5 ? 'Climbing' : climb < -1 ? 'Coming down' : 'Flying level';
  }
}

/** The same turn the short way round, degrees. */
function shortest(turn: number): number {
  return turn - 360 * Math.round(turn / 360);
}
