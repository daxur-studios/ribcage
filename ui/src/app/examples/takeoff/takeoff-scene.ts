/** Purpose: a plane on a runway, flown by the library's autopilot or by hand. Every beam of it is live, so a bad landing breaks it. */
import { CommandBatch, GRAVITY, STEP_SECONDS, compileCraft } from '@daxur-studios/ribcage';
import { makeGround, sendGround } from '../../sim/ground';
import { FLIGHT, FlightPilot, PLANE, runwayFlight, type FlightPlan, type PlaneFlight, type WorldReads } from '../../sim/runway-plane';
import type { Drive, Scene, Seen } from '../../sim/scene';
import { craftSkin } from '../../sim/skin';
import { HandPilot, type Stick } from './hand-pilot';

export type Preset = 'flight' | 'hard' | 'belly' | 'fly';

export interface TakeoffOptions {
  preset: Preset;
  /** How steeply the plane comes down in the hard landing, degrees. */
  descent: number;
}

export interface TakeoffScene extends Scene {
  /** Steers the plane. It holds the pilot's memory, so it belongs to this one scene. */
  drive: Drive;
  /** What the plane is doing, in a few words. */
  status: () => string;
}

const DEG = Math.PI / 180;
const FIELD_METRES = 6000;
const APPROACH_SPEED = 38;

/** Down the runway, up, and straight ahead to a landing further along the same line. */
const FULL: FlightPlan = { ...FLIGHT, straight: true, height: 40, aimZ: 1700 };

const PHASES = { roll: 'Taking off', climb: 'Climbing', upwind: 'Flying', turn1: 'Turning', downwind: 'Flying', turn2: 'Turning', final: 'Coming in to land', flare: 'Levelling out', rollout: 'Braking', stopped: 'Stopped' };

export function takeoffScene({ preset, descent }: TakeoffOptions, stick: Stick): TakeoffScene {
  const parked = runwayFlight(PLANE).flight;
  const landing = preset === 'hard' || preset === 'belly';
  const glide = preset === 'hard' ? descent : 3;
  const height = preset === 'hard' ? Math.min(45, 450 * Math.tan(glide * DEG)) : 30;
  const flight = landing ? onTheWayDown(parked, height, glide) : parked;
  const { craft, marks } = flight;

  const ground = makeGround(FIELD_METRES, FIELD_METRES / 2);
  const setup = new CommandBatch();
  sendGround(setup, ground);
  compileCraft(setup, craft, { segments: true, rigid: true, aero: true, wheelContact: true });
  setup.setSleeping(true);
  if (landing) {
    // One even push sets the whole plane flying without loading a beam.
    const down = APPROACH_SPEED * Math.tan(glide * DEG);
    for (const [i, { mass }] of craft.nodes.entries()) setup.addForce(i, 0, mass * (GRAVITY - down / STEP_SECONDS), (mass * APPROACH_SPEED) / STEP_SECONDS);
  }

  const pilot = preset === 'fly' ? new HandPilot(flight, stick) : autopilot(flight, preset, glide);
  const nose = craft.nodes[marks.nose]!;
  return {
    setup,
    ground,
    skin: craftSkin(craft),
    beamRadius: 0.035,
    camera: { eye: [nose.x - 20, nose.y + 6, nose.z - 28], target: [nose.x, nose.y - 1, nose.z - 4], chase: { nose: marks.nose, tail: marks.tail } },
    runway: landing ? { x0: -15, x1: 15, z0: -150, z1: 450 } : { x0: -15, x1: 15, z0: -20, z1: 2300 },
    sight: 1400,
    drive: (batch, step, seen) => pilot.drive(batch, step, reads(seen, flight)),
    status: () => pilot.status(),
  };
}

function autopilot(flight: PlaneFlight, preset: Exclude<Preset, 'fly'>, glide: number): { drive: (batch: CommandBatch, step: number, world: WorldReads) => void; status: () => string } {
  // A landing starts on its way down and aims at the start of the strip. Folding the gear at once makes it a belly landing.
  const down: FlightPlan = { ...FLIGHT, straight: true, throttleAt: -1, height: 1000, aimZ: 0, glide, approachSpeed: APPROACH_SPEED };
  const plan = { flight: FULL, hard: { ...down, flareHeight: 0.01 }, belly: { ...down, foldZ: -Infinity, bodyClear: true } }[preset];
  const pilot = new FlightPilot(flight, plan);
  if (preset !== 'flight') pilot.phase = 'final';
  return { drive: (batch, step, world) => pilot.commands(batch, world, step), status: () => PHASES[pilot.phase] };
}

/** On its wheels the plane sits this nose-high, and in slow level flight it needs this much, degrees. */
const PARKED_PITCH = 8.1;
const FLYING_PITCH = 4;

/** The same plane on its way down at `glide` degrees, `height` metres up and in line with the start of the strip. */
function onTheWayDown(flight: PlaneFlight, height: number, glide: number): PlaneFlight {
  const turn = (PARKED_PITCH - FLYING_PITCH + glide) * DEG;
  const [s, c] = [Math.sin(turn), Math.cos(turn)];
  const [y0, z0] = ['y', 'z'].map((axis) => flight.craft.nodes.reduce((sum, n) => sum + n.mass * n[axis as 'y' | 'z'], 0) / flight.mass) as [number, number];
  const nodes = flight.craft.nodes.map((n) => {
    const [y, z] = [n.y - y0, n.z - z0];
    return { ...n, y: height + y * c - z * s, z: z * c + y * s - height / Math.tan(glide * DEG) };
  });
  return { ...flight, craft: { ...flight.craft, nodes } };
}

/** The two things a pilot asks of the world, answered from the last two pictures. */
function reads({ from, to }: Seen, { craft, mass }: PlaneFlight): WorldReads {
  const momentum = [0, 0, 0];
  for (const [i, n] of craft.nodes.entries()) for (let k = 0; k < 3; k++) momentum[k]! += (n.mass * (to[3 * i + k]! - from[3 * i + k]!)) / STEP_SECONDS;
  return { positions: () => to, vesselProps: () => ({ mass, momentum }) } as unknown as WorldReads;
}
