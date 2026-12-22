/**
 * Purpose: put many compiled craft into one world (plan 015, phase 15.0). Each craft is compiled
 * alone (its indices from zero); `Merger.add` renumbers every index in its command records after
 * what the scene already holds, for every command kind a craft can carry (nodes, beams, segments,
 * thrusters, joints, sliders, wheels, wheel units, aero elements, hull, compartments, collide
 * flags, coarse shapes, break groups, tanks; not feeds).
 * Value: the scale scenes (S1 to S8) can stack hoppers, rovers, arms, towers and trusses without a
 * per-kind special case in each scene; `collision-scenes.ts append` knows too few kinds for them.
 * No file access, no core change: the output is plain command bytes.
 */

import {
  COMMAND_BYTES, CMD_ADD_HEAT_POINT, CMD_ADD_TANK, CMD_LEAK_TANK, CMD_RETIRE_VESSEL, CMD_SET_FUEL, CMD_SET_TANK_EXPLOSIVE, CMD_SET_TANK_FIRE, CMD_SET_TANK_FLAME, CMD_SET_BEAM_HEAT, CMD_SET_HEAT, CMD_SET_HEAT_MATERIAL, CMD_SET_HEAT_POWER, CMD_SET_NODE_HEAT,
  CMD_SET_STREAM, CMD_SET_TEMPERATURE, CMD_SET_THERMAL, CMD_SET_VORTEX, CMD_SET_WEATHER,
} from './commands.ts';

const NONE = 0xffff_ffff;
const F = (i: number): number => 16 + 8 * i;

/** What a merged scene holds so far; also the bases the next craft is numbered after. */
export interface Bases {
  nodes: number;
  beams: number;
  segments: number;
  thrusters: number;
  elements: number;
  joints: number;
  groups: number;
  compartments: number;
  parts: number;
  wheels: number;
  characters: number;
  tanks: number;
}

const zero = (): Bases => ({ nodes: 0, beams: 0, segments: 0, thrusters: 0, elements: 0, joints: 0, groups: 0, compartments: 0, parts: 0, wheels: 0, characters: 0, tanks: 0 });

/** Command kinds that carry no index into a craft (ground, air, sleeping, contact settings). */
const NO_INDEX = new Set([7, 8, 17, 19, 24, 25, 26, 27, 28, 29, 35, 50, CMD_SET_WEATHER, CMD_SET_THERMAL, CMD_SET_VORTEX, CMD_SET_HEAT, CMD_SET_HEAT_MATERIAL, CMD_ADD_HEAT_POINT]);

export class Merger {
  readonly records: Uint8Array[] = [];
  readonly n: Bases = zero();

  /** Adds `part` (command bytes from zero indices), renumbered; returns the bases it was added at. */
  add(part: Uint8Array): Bases {
    const b = { ...this.n };
    let maxPart = -1;
    for (let o = 0; o < part.byteLength; o += COMMAND_BYTES) {
      const r = part.slice(o, o + COMMAND_BYTES);
      const v = new DataView(r.buffer);
      const kind = v.getUint32(0, true);
      const a = v.getUint32(4, true);
      const bb = v.getUint32(8, true);
      const g = (i: number): number => v.getFloat64(F(i), true);
      const set = (i: number, x: number): void => v.setFloat64(F(i), x, true);
      const seta = (x: number): void => v.setUint32(4, x, true);
      const setb = (x: number): void => v.setUint32(8, x, true);
      const node = (i: number): number => (i === NONE ? NONE : i + b.nodes);
      const seg = (i: number): number => (i === NONE ? NONE : i + b.segments);
      switch (kind) {
        case 1:
          this.n.nodes++;
          break;
        case 2:
          seta(node(a));
          setb(node(bb));
          this.n.beams++;
          break;
        case 5:
        case 6:
        case 36:
        case 49:
          seta(node(a));
          break;
        case 9:
          seta(node(a));
          setb(node(bb));
          this.n.thrusters++;
          break;
        case 10:
          seta(a + b.thrusters);
          break;
        case 11:
          seta(seg(a));
          this.n.segments++;
          break;
        case 12:
          seta(node(a));
          setb(seg(bb));
          break;
        case 13:
          seta(seg(a));
          setb(seg(bb));
          break;
        case 14:
          seta(seg(a));
          break;
        case 15:
        case 40:
        case 43:
          seta(node(a));
          setb(node(bb));
          for (let i = 0; i < 4; i++) set(i, node(Math.trunc(g(i))));
          this.n.joints++;
          break;
        case 16:
        case 39:
        case 41:
        case 44:
        case 45:
          seta(a + b.joints);
          break;
        case 42:
          seta(node(a));
          setb(node(bb));
          this.n.wheels++;
          break;
        case 54:
          seta(node(a));
          setb(node(bb));
          this.n.characters++;
          break;
        case 55:
        case 56:
          seta(a + b.characters);
          break;
        case 18:
          seta(a + b.beams);
          break;
        case 20:
          this.n.elements++;
          break;
        case 21:
          seta(a + b.elements);
          setb(node(bb));
          break;
        case 22:
          seta(a + b.elements);
          setb(node(bb));
          for (let i = 0; i < 3; i++) set(i, node(Math.trunc(g(i))));
          break;
        case 23:
          seta(a + b.elements);
          break;
        case 30:
          seta(node(a));
          setb(node(bb));
          set(0, node(Math.trunc(g(0))));
          if (g(1) >= 0 && g(1) < 1e9) set(1, g(1) + b.compartments);
          for (let i = 2; i < 5; i++) if (g(i) > 0) set(i, g(i) + b.beams);
          break;
        case 31:
          this.n.compartments++;
          break;
        case 32:
          setb(bb + (a === 0 ? b.nodes : b.beams));
          break;
        case 33:
          seta(node(a));
          setb(node(bb));
          maxPart = Math.max(maxPart, g(1));
          set(1, g(1) + b.parts);
          break;
        case 34:
          seta(node(a));
          setb(node(bb));
          break;
        case 37:
          this.n.groups++;
          break;
        case 38:
          seta(a + b.groups);
          for (let i = 0; i < bb; i++) set(i, g(i) + b.beams);
          break;
        case CMD_SET_STREAM:
          seta(a + b.thrusters);
          set(2, g(2) + b.nodes);
          break;
        case CMD_RETIRE_VESSEL:
        case CMD_SET_NODE_HEAT:
        case CMD_SET_TEMPERATURE:
        case CMD_SET_HEAT_POWER:
          seta(node(a));
          break;
        case CMD_ADD_TANK:
          // `b` nodes of tank `a` as [node, share] pairs, or a new tank.
          if (bb === 0) this.n.tanks++;
          else {
            seta(a + b.tanks);
            for (let i = 0; i < bb; i++) set(2 * i, node(g(2 * i)));
          }
          break;
        case CMD_LEAK_TANK:
          seta(a + b.tanks);
          setb(node(bb));
          break;
        case CMD_SET_FUEL:
        case CMD_SET_TANK_EXPLOSIVE:
        case CMD_SET_TANK_FIRE:
        case CMD_SET_TANK_FLAME:
          seta(a + b.tanks);
          break;
        case CMD_SET_BEAM_HEAT:
          // `b` is a heat material, which every craft of a scene shares.
          seta(a + b.beams);
          break;
        default:
          if (!NO_INDEX.has(kind)) throw new Error(`the merger does not renumber command kind ${kind}`);
      }
      this.records.push(r);
    }
    this.n.parts += maxPart + 1;
    return b;
  }

  /** Adds raw records that need no renumbering (ground, contact, a tail of flags). */
  raw(bytes: Uint8Array): void {
    for (let o = 0; o < bytes.byteLength; o += COMMAND_BYTES) this.records.push(bytes.slice(o, o + COMMAND_BYTES));
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(this.records.length * COMMAND_BYTES);
    this.records.forEach((r, i) => out.set(r, i * COMMAND_BYTES));
    return out;
  }
}
