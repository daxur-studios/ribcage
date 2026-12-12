/**
 * Purpose: the crowd of plan 028, phase 28.7: humans, robots and cats in turn, standing in rows on
 * flat ground. Used by the crowd test, the cost measurement and the native replay.
 */

import { CMD_ADD_JOINT, CMD_ADD_NODE, CMD_ADD_SEGMENT, COMMAND_BYTES, CommandBatch } from './commands.ts';
import { addCat, type Cat } from './parts/cat.ts';
import { addHuman } from './parts/human.ts';
import { addRobot } from './parts/robot.ts';
import { restArms, type Walker } from './parts/walker.ts';

export const CROWD_KINDS = ['human', 'robot', 'cat'] as const;
export type CrowdKind = (typeof CROWD_KINDS)[number];

export interface CrowdMember {
  kind: CrowdKind;
  character: number;
  /** The member's nodes are `first` up to, not including, `end`. */
  first: number;
  end: number;
  torso: number[];
  /** The character as its builder returned it, for drawing. */
  body: Walker | Cat;
}

const ROW = 10;
const SPACING = 3;

/** How many nodes, segments and joints the commands from byte `from` on add. */
function added(batch: CommandBatch, from: number): { node: number; segment: number; joint: number } {
  const bytes = batch.bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = { node: 0, segment: 0, joint: 0 };
  for (let o = from; o < bytes.byteLength; o += COMMAND_BYTES) {
    const kind = view.getUint32(o, true);
    if (kind === CMD_ADD_NODE) out.node++;
    else if (kind === CMD_ADD_SEGMENT) out.segment++;
    else if (kind === CMD_ADD_JOINT) out.joint++;
  }
  return out;
}

/**
 * Appends flat ground, parking (sleeping mode 2) and `count` characters to `batch`, which must be for
 * an empty world. The walkers' arms are held ({@link restArms}), so that they can park.
 */
export function crowdScene(batch: CommandBatch, count: number): CrowdMember[] {
  batch.setTerrain(2, 2, -200, -200, 400, 0.8);
  batch.setSleeping('park');
  const next = { node: 0, segment: 0, joint: 0, character: 0 };
  const out: CrowdMember[] = [];
  for (let i = 0; i < count; i++) {
    const kind = CROWD_KINDS[i % CROWD_KINDS.length]!;
    const at = { x: (i % ROW) * SPACING, y: 0, z: Math.floor(i / ROW) * SPACING };
    const from = batch.bytes.byteLength;
    let body: Walker | Cat;
    if (kind === 'cat') body = addCat(batch, next, at);
    else {
      body = kind === 'human' ? addHuman(batch, next, at) : addRobot(batch, next, at);
      restArms(batch, body);
    }
    const n = added(batch, from);
    out.push({ kind, character: next.character, first: next.node, end: next.node + n.node, torso: body.torso, body });
    next.node += n.node;
    next.segment += n.segment;
    next.joint += n.joint;
    next.character++;
  }
  return out;
}
