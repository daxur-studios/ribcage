/** Purpose: a plane in flight, broken four ways: pulled too hard, a wing or the tail cut off, or flown into the ground. Value: only the cut is ours, everything after it is the load. */
import { CommandBatch, GRAVITY, STEP_SECONDS, compileCraft } from '@daxur-studios/ribcage';
import { makeGround, sendGround } from '../../sim/ground';
import { LoadPilot, PLANE, preparePlaneFlight, trimAt, wingMarks, type LoadPoint, type PlaneFlight, type WorldReads } from '../../sim/runway-plane';
import type { Drive, Scene, Seen } from '../../sim/scene';
import { craftSkin } from '../../sim/skin';

export type Preset = 'pull' | 'wing' | 'tail' | 'dive';

export interface BreakupOptions {
  preset: Preset;
  /** Speed of the hard pull, m/s. */
  speed: number;
  /** How steeply it flies into the ground, degrees. */
  angle: number;
}

export interface BreakupScene extends Scene {
  drive: Drive;
  /** Starts the pull or makes the cut on the next step. The dive needs no start. */
  start: () => void;
  status: () => string;
}

const DEG = Math.PI / 180;
const FIELD_METRES = 12_000;
/** Low enough to see the ground come up, high enough for a few seconds of falling. */
const HEIGHT = 150;
const CRUISE = 70;
/** The pull asks for more and more, this many g a second, up to a load no wing here can carry. */
const PULL_RATE = 6;
const PULL_PEAK = 10;

export function breakupScene({ preset, speed, angle }: BreakupOptions): BreakupScene {
  const level = preparePlaneFlight(PLANE, { height: HEIGHT });
  const flight = preset === 'pull' ? preparePlaneFlight(PLANE, { height: HEIGHT, speed, trim: trimAt(level.loaded.craft, speed) }) : preset === 'dive' ? diving(level, angle) : level;
  const { craft, setup, marks } = flight;
  const ground = makeGround(FIELD_METRES, FIELD_METRES / 2);
  sendGround(setup, ground);

  const schedule: LoadPoint[] = [{ step: 0, n: 1, bank: 0 }];
  const pilot = new LoadPilot(flight, schedule);
  const cut = preset === 'wing' || preset === 'tail' ? craft.tree.find((part) => part.id === (preset === 'wing' ? 'wingR' : 'tail'))!.seamBeams : [];
  const wing = wingMarks(flight);
  const pairs = [[marks.nose, marks.tail], [wing.rootR[0]!, marks.right], [wing.rootL[0]!, marks.left]] as const;
  const apart = (p: ArrayLike<number>): number[] => pairs.map(([a, b]) => Math.hypot(p[3 * a]! - p[3 * b]!, p[3 * a + 1]! - p[3 * b + 1]!, p[3 * a + 2]! - p[3 * b + 2]!));
  const whole = apart(craft.nodes.flatMap((n) => [n.x, n.y, n.z]));

  let asked = false;
  let started = preset === 'dive';
  let most = 1;
  let sagging = 0;
  let broken = false;
  let down = false;
  const pulling = (): string => {
    // Past the angle a wing can hold, the pull goes on but the lift falls away. A snapped wing drops the load too, and shows within half a second.
    if (sagging > 0.5 / STEP_SECONDS) return 'Stalled';
    return `Pulling ${pilot.n.toFixed(1)} g`;
  };
  const nose = craft.nodes[marks.nose]!;
  return {
    setup,
    ground,
    skin: craftSkin(craft),
    beamRadius: 0.035,
    camera: { eye: [nose.x - 14, nose.y + 6, nose.z - 25], target: [nose.x, nose.y - 1, nose.z - 5], chase: { nose: marks.nose, tail: marks.tail, steady: true } },
    sight: 2000,
    start: () => (asked = true),
    status: () => (down ? 'Down' : broken ? 'Breaking up' : preset === 'dive' ? 'Diving' : !started ? 'Flying level' : preset === 'pull' ? pulling() : 'Breaking up'),
    drive: (batch, step, seen) => {
      if (asked && !started) {
        started = true;
        if (preset === 'pull') schedule.push({ step, n: 1, bank: 0 }, { step: step + Math.round(((PULL_PEAK - 1) / PULL_RATE) * 60), n: PULL_PEAK, bank: 0 });
        else for (const beam of cut) batch.breakBeam(beam);
      }
      broken ||= apart(seen.to).some((d, i) => Math.abs(d / whole[i]! - 1) > 0.25);
      for (let i = 1; i < seen.to.length; i += 3) down ||= seen.to[i]! < 0.5;
      // Nobody flies a plane that has come apart.
      if (!broken && !down && preset !== 'dive') pilot.commands(batch, reads(seen, flight), step);
      most = Math.max(most, pilot.n);
      sagging = pilot.n < most - 1 ? sagging + 1 : 0;
    },
  };
}

/** The same plane nose down at `angle` degrees and already falling that way, a few seconds from the ground. */
function diving(flight: PlaneFlight, angle: number): PlaneFlight {
  const height = 25 + 120 * Math.sin(angle * DEG);
  const [s, c] = [Math.sin(-angle * DEG), Math.cos(-angle * DEG)];
  const nodes = flight.craft.nodes.map((n) => {
    const y = n.y - HEIGHT;
    return { ...n, y: height + y * c + n.z * s, z: n.z * c - y * s };
  });
  const craft = { ...flight.craft, nodes };
  const setup = new CommandBatch();
  compileCraft(setup, craft, { segments: true, rigid: true, aero: true });
  setup.setSleeping(true);
  for (const [i, { mass }] of nodes.entries()) setup.addForce(i, 0, mass * (GRAVITY + (CRUISE * s) / STEP_SECONDS), (mass * CRUISE * c) / STEP_SECONDS);
  return { ...flight, craft, setup };
}

/** What the pilot asks of the world, answered from the last two pictures. Its velocity is the fuselage's, so a bending wing does not count as a load. */
function reads({ from, to }: Seen, { craft }: PlaneFlight): WorldReads {
  const body = craft.tree.find((part) => part.id === 'fuselage')!.nodeOf;
  const momentum = [0, 0, 0];
  let mass = 0;
  for (const i of body) {
    const m = craft.nodes[i]!.mass;
    mass += m;
    for (let k = 0; k < 3; k++) momentum[k]! += (m * (to[3 * i + k]! - from[3 * i + k]!)) / STEP_SECONDS;
  }
  return { positions: () => to, vessels: () => ({ ids: 1, nodeVessel: new Uint32Array(craft.nodes.length) }), vesselProps: () => ({ mass, momentum }) } as unknown as WorldReads;
}
