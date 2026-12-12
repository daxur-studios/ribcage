/**
 * One example of every part type (Plan 018, phase 18.2): the values the shipped craft files and
 * fixtures use, so every generator has a known-good input. The contract test, the Parts page and
 * the conformance recipe read them.
 */

import type { CraftPartSpec, CraftPartType } from './craft-file.ts';
import { gridFinParams } from './grid-fin.ts';

export const PART_EXAMPLES: Readonly<Record<CraftPartType, CraftPartSpec>> = {
  tank: { id: 'tank', type: 'tank', params: { radius: 1, length: 2.5, ringNodes: 8, rings: 5, material: 'aluminium', wallArea: 0.0005, mass: 2000 } },
  pod: { id: 'pod', type: 'pod', params: { ringNodes: 8, bottomRadius: 1, topRadius: 0.6, height: 1.2, material: 'aluminium', memberArea: 0.0004, mass: 1200 } },
  engine: { id: 'engine', type: 'engine', params: { ringNodes: 8, topRadius: 1, nozzleRadius: 0.5, height: 1, material: 'steel', memberArea: 0.0004, mass: 800, maxThrust: 80000 } },
  leg: { id: 'leg', type: 'leg', params: { length: 3, footOffset: 1.5, footSize: 0.35, mountWidth: 0.7653668647301797, mountHeight: 0.625, material: 'aluminium', memberArea: 0.0002, mass: 150, sprungStiffness: 300000, sprungStroke: 0.3, crushForce: 75000, crushStroke: 0.15, bodyWidth: 0.9 } },
  truss: { id: 'truss', type: 'truss', params: { section: 'square', length: 4.5, width: 0.5, bays: 3, material: 'aluminium', memberArea: 0.0014, mass: 500 } },
  wing: { id: 'wing', type: 'wing', params: { span: 5, chord: 1.5, taper: 0.7, thickness: 0.5, bays: 5, material: 'carbon', sparArea: 0.00024, skinArea: 0.00035, mass: 300, control: 1, controlBays: 2 } },
  chassis: { id: 'chassis', type: 'chassis', params: { length: 2, width: 1.2, height: 0.5, stub: 0.3, material: 'aluminium', memberArea: 0.0005, mass: 340, nodeRadius: 0.05 } },
  wheel: { id: 'wheel', type: 'wheel', params: { rimNodes: 24, radius: 0.4, axleLength: 0.3, material: 'steel', memberArea: 0.0002, mass: 30, nodeRadius: 0.05 } },
  decoupler: { id: 'decoupler', type: 'decoupler', params: { radius: 1.25, height: 0.3, ringNodes: 8, material: 'aluminium', memberArea: 0.0006, mass: 150, impulse: 1500 } },
  catchtower: { id: 'catchtower', type: 'catchtower', params: { height: 34.4, width: 5, armGap: 1.6, hingeSpan: 3, headHalfWidth: 4.7, bays: 8, material: 'steel', memberArea: 0.06, braceArea: 0.015, mass: 400000 } },
  catcharm: { id: 'catcharm', type: 'catcharm', params: { length: 9.4, width: 3, height: 3, trough: 0.2, bays: 3, railRadius: 0.2, material: 'steel', memberArea: 0.004, webArea: 0.0015, mass: 7000 } },
  catchpin: { id: 'catchpin', type: 'catchpin', params: { mountWidth: 0.7653668647301796, mountHeight: 3, offset: 2.1761204674887136, tip: 0.3, tipRadius: 0.15, material: 'steel', memberArea: 0.0004, mass: 200 } },
  armlink: { id: 'armlink', type: 'armlink', params: { length: 1.2, width: 0.3, height: 0.1, rise: 0.8, material: 'aluminium', memberArea: 0.0001, mass: 1500 } },
  legbracket: { id: 'legbracket', type: 'legbracket', params: { mountWidth: 0.7653668647301797, mountHeight: 0.625, offset: 0.3, lean: 0.45, material: 'aluminium', memberArea: 0.001, mass: 100 } },
  legstrut: { id: 'legstrut', type: 'legstrut', params: { hingeWidth: 0.7653668647301797, width: 0.3, start: 0.3, end: 2.3, shock: 0.6, material: 'aluminium', memberArea: 0.0002, mass: 60 } },
  legfoot: { id: 'legfoot', type: 'legfoot', params: { end: 2.3, shock: 0.6, width: 0.3, reach: 0.5, pad: 0.35, lean: 0.45, material: 'aluminium', memberArea: 0.0002, mass: 30 } },
  legcarriage: { id: 'legcarriage', type: 'legcarriage', params: { end: 0.8, shock: 0.5, width: 0.2, reach: 0.2, track: 1.2, stub: 0.15, material: 'aluminium', memberArea: 0.0004, mass: 60, dragArea: 0.05 } },
  rotorhub: { id: 'rotorhub', type: 'rotorhub', params: { radius: 0.3, width: 0.3, material: 'aluminium', memberArea: 0.0001, mass: 4 } },
  custom: { id: 'gridfin', type: 'custom', params: gridFinParams() },
};
