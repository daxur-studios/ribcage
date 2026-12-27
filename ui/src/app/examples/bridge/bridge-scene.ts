/** Purpose: a steel truss bridge over a gap, fixed at both ends, with a load on the middle of its deck. */
import { CommandBatch, GRAVITY, assemble, compileCraft, truss } from '@daxur-studios/ribcage';
import { makeGround, sendGround } from '../../sim/ground';
import type { Drive, Scene } from '../../sim/scene';
import { makeSkin } from '../../sim/skin';

export interface BridgeOptions {
  /** Cross-section of every beam, square centimetres. */
  beamArea: number;
}

export interface BridgeScene extends Scene {
  /** The deck nodes that carry the load. */
  loaded: readonly number[];
}

const SPAN = 32;
const BAYS = 12;
const WIDTH = 3;
const GAP_DEPTH = 9;

/** Flat banks with a steep cut between them. */
const gap = (_x: number, z: number): number => {
  const inside = SPAN / 2 - 1.5 - Math.abs(z);
  return inside > 0 ? -GAP_DEPTH * Math.min(1, inside / 3) : 0;
};

export function bridgeScene({ beamArea }: BridgeOptions): BridgeScene {
  const part = truss({ section: 'square', length: SPAN, width: WIDTH, bays: BAYS, material: 'steel', memberArea: beamArea * 1e-4, nodeRadius: 0.1 });
  const craft = assemble({
    root: 'bridge',
    parts: [{ id: 'bridge', part }],
    joins: [],
    place: { x: 0, y: WIDTH / 2 + 0.1, z: -SPAN / 2, yaw: 0, pitch: 1 },
  });
  const ground = makeGround(120, 1.5, gap);
  const setup = new CommandBatch();
  sendGround(setup, ground);
  compileCraft(setup, craft, { collide: true });
  for (const [i, n] of craft.nodes.entries()) if (Math.abs(n.z) > SPAN / 2 - 0.01) setup.setInvMass(i, 0);

  // The deck is the lower pair of nodes at every bay, from one bank to the other.
  const floor = Math.min(...craft.nodes.map((n) => n.y)) + 0.01;
  const deck = craft.nodes
    .map(({ x, y, z }, node) => ({ x, y, z, node }))
    .filter((n) => n.y < floor)
    .sort((a, b) => a.z - b.z || a.x - b.x);
  const left = deck.filter((n) => n.x < 0);
  const right = deck.filter((n) => n.x > 0);
  const road: [number, number, number][] = [];
  for (let k = 0; k + 1 < left.length; k++) {
    const [a, b, c, d] = [left[k]!.node, right[k]!.node, left[k + 1]!.node, right[k + 1]!.node];
    road.push([a, c, d], [a, d, b]);
  }
  return {
    setup,
    ground,
    skin: makeSkin(road, craft.beams),
    beamRadius: 0.07,
    camera: { eye: [38, 11, 15], target: [0, -1, -1] },
    loaded: deck.filter((n) => Math.abs(n.z) < (SPAN / BAYS) * 1.01).map((n) => n.node),
  };
}

/** Pushes down on the middle of the deck with the weight of `tonnes()`. A force lasts one step, so it is sent on each. */
export function loadDrive(nodes: readonly number[], tonnes: () => number): Drive {
  return (batch) => {
    const each = (tonnes() * 1000 * GRAVITY) / nodes.length;
    if (each > 0) for (const node of nodes) batch.addForce(node, 0, -each, 0);
  };
}
