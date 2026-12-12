/**
 * The conformance check and an example converter (Plan 018, phase 18.6). Both read only a part's
 * contract (`contract.ts`), never its nodes or its generator, so a consuming game can run the same
 * recipe against its own CAD realization of a part:
 *
 * 1. `contractToCad(contract)` writes the CAD side's sheet: every parameter with its unit, and every
 *    datum in CAD units (millimetres, Z up), which is what a CAD program draws the part to.
 * 2. The CAD program exports its own datums (the frames of its rings, mount faces, axles, wheels and
 *    thrust lines) in the same units, plus its mass and centre of mass if it computes them.
 * 3. `checkConformance(contract, cad)` brings that list back to ribcage's frame (metres, Y up) and
 *    compares it datum by datum: same ids, same kinds, origins within a distance, axes within an
 *    angle, sizes within a share. Every difference is reported, not only the first.
 *
 * Frames: ribcage is metres, Y up, right handed; the CAD side is millimetres, Z up, right handed.
 * A CAD point (x, y, z) is the ribcage point (x, z, -y) / 1000.
 */

import type { Datum, DatumKind, PartContract } from './contract.ts';
import type { V3 } from './part.ts';

/** One datum as the CAD side states it: millimetres, Z up (a thrust's size stays in newtons). */
export interface CadDatum {
  id: string;
  kind: DatumKind;
  origin: V3;
  axis: V3;
  size: number;
}

/** What a CAD program exports for one part. */
export interface CadPart {
  type: string;
  datums: CadDatum[];
  /** Kilograms, if the CAD side computes it. */
  mass?: number;
  /** Millimetres, Z up, if the CAD side computes it. */
  centreOfMass?: V3;
}

/** The CAD side's sheet for one part, written from the contract alone. */
export interface CadSheet extends CadPart {
  params: { key: string; value: unknown; unit: string; meaning: string }[];
}

export interface Tolerance {
  /** Largest origin (and centre of mass) distance, metres. */
  position: number;
  /** Largest angle between axes, degrees. */
  angle: number;
  /** Largest size and mass difference, as a share of ribcage's value. */
  share: number;
}

/** A tenth of a millimetre, a tenth of a degree, a tenth of a percent: tighter than any CAD bake loses. */
export const DEFAULT_TOLERANCE: Tolerance = { position: 1e-4, angle: 0.1, share: 1e-3 };

export type IssueKind = 'missing' | 'extra' | 'kind' | 'origin' | 'axis' | 'size' | 'mass' | 'centre of mass';

export interface ConformanceIssue {
  /** The datum id, or `part` for mass and centre of mass. */
  id: string;
  kind: IssueKind;
  /** How far off, in the check's own unit (metres, degrees or share); 0 for a missing, extra or kind issue. */
  off: number;
  detail: string;
}

export interface ConformanceResult {
  ok: boolean;
  /** Datums compared (present on both sides with the same kind). */
  checked: number;
  issues: ConformanceIssue[];
}

/** Sizes in metres for every kind but thrust (newtons). */
const isLength = (kind: DatumKind): boolean => kind !== 'thrust';

/** Ribcage (m, Y up) to CAD (mm, Z up). */
export function toCad(p: V3, scale = 1000): V3 {
  return [p[0] * scale, -p[2] * scale, p[1] * scale];
}

/** CAD (mm, Z up) to ribcage (m, Y up). */
export function fromCad(p: V3, scale = 1000): V3 {
  return [p[0] / scale, p[2] / scale, -p[1] / scale];
}

/** The example converter: the CAD side's sheet for a part, from its contract alone. */
export function contractToCad(contract: PartContract): CadSheet {
  return {
    type: contract.type,
    params: contract.params.filter((d) => contract.values[d.key] !== undefined).map((d) => ({ key: d.key, value: contract.values[d.key], unit: d.unit, meaning: d.meaning })),
    datums: contract.datums.map((d) => ({ id: d.id, kind: d.kind, origin: toCad(d.origin), axis: toCad(d.axis, 1), size: isLength(d.kind) ? d.size * 1000 : d.size })),
    mass: contract.mass,
    centreOfMass: toCad(contract.centreOfMass),
  };
}

const dist = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function angleDeg(a: V3, b: V3): number {
  const la = Math.hypot(...a);
  const lb = Math.hypot(...b);
  if (la === 0 || lb === 0) return 180;
  const c = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb);
  return (Math.acos(Math.min(1, Math.max(-1, c))) * 180) / Math.PI;
}

const shareOff = (want: number, got: number): number => (want === 0 ? Math.abs(got) : Math.abs(got - want) / Math.abs(want));

const mm = (m: number): string => `${(m * 1000).toFixed(2)} mm`;

/** Compares a CAD export with the contract, in the contract's order, then the CAD side's extras. */
export function checkConformance(contract: PartContract, cad: CadPart, tol: Tolerance = DEFAULT_TOLERANCE): ConformanceResult {
  const issues: ConformanceIssue[] = [];
  const theirs = new Map<string, CadDatum>();
  for (const d of cad.datums) {
    if (theirs.has(d.id)) issues.push({ id: d.id, kind: 'extra', off: 0, detail: `the CAD side names datum "${d.id}" twice` });
    else theirs.set(d.id, d);
  }
  let checked = 0;
  for (const want of contract.datums as readonly Datum[]) {
    const got = theirs.get(want.id);
    if (got === undefined) {
      issues.push({ id: want.id, kind: 'missing', off: 0, detail: `the CAD side has no ${want.kind} "${want.id}"` });
      continue;
    }
    if (got.kind !== want.kind) {
      issues.push({ id: want.id, kind: 'kind', off: 0, detail: `"${want.id}" is a ${want.kind}, the CAD side says ${got.kind}` });
      continue;
    }
    checked++;
    const origin = dist(want.origin, fromCad(got.origin));
    if (origin > tol.position) issues.push({ id: want.id, kind: 'origin', off: origin, detail: `"${want.id}" origin is ${mm(origin)} off (tolerance ${mm(tol.position)})` });
    const angle = angleDeg(want.axis, fromCad(got.axis, 1));
    if (angle > tol.angle) issues.push({ id: want.id, kind: 'axis', off: angle, detail: `"${want.id}" axis is ${angle.toFixed(2)} deg off (tolerance ${tol.angle} deg)` });
    const size = shareOff(want.size, isLength(want.kind) ? got.size / 1000 : got.size);
    if (size > tol.share) issues.push({ id: want.id, kind: 'size', off: size, detail: `"${want.id}" size is ${(size * 100).toFixed(2)}% off (tolerance ${(tol.share * 100).toFixed(2)}%)` });
  }
  const named = new Set(contract.datums.map((d) => d.id));
  for (const d of theirs.values()) if (!named.has(d.id)) issues.push({ id: d.id, kind: 'extra', off: 0, detail: `the CAD side has a ${d.kind} "${d.id}" the part does not` });
  if (cad.mass !== undefined) {
    const off = shareOff(contract.mass, cad.mass);
    if (off > tol.share) issues.push({ id: 'part', kind: 'mass', off, detail: `mass is ${cad.mass} kg, the part's is ${contract.mass} kg` });
  }
  if (cad.centreOfMass !== undefined) {
    const off = dist(contract.centreOfMass, fromCad(cad.centreOfMass));
    if (off > tol.position) issues.push({ id: 'part', kind: 'centre of mass', off, detail: `centre of mass is ${mm(off)} off` });
  }
  return { ok: issues.length === 0, checked, issues };
}

/**
 * The two CAD exports the Parts page and the test check for one part: a matching one (the sheet as a
 * CAD bake returns it, every number rounded to a hundredth of a millimetre) and a mismatched one (the
 * first ring moved 3 mm along its axis, the first patch's normal turned 2 degrees, the last other datum
 * left out, a stray datum added).
 */
export function exampleExports(contract: PartContract): { matching: CadPart; mismatched: CadPart } {
  const sheet = contractToCad(contract);
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  const baked: CadPart = {
    type: sheet.type,
    datums: sheet.datums.map((d) => ({ ...d, origin: [r2(d.origin[0]), r2(d.origin[1]), r2(d.origin[2])], axis: d.axis, size: r2(d.size) })),
    mass: sheet.mass!,
    centreOfMass: sheet.centreOfMass!.map(r2) as unknown as V3,
  };
  const turn = (a: V3, deg: number): V3 => {
    // About the CAD Z axis, or about X when the axis is near Z.
    const r = (deg * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    return Math.abs(a[2]) > 0.9 ? [a[0], a[1] * c - a[2] * s, a[1] * s + a[2] * c] : [a[0] * c - a[1] * s, a[0] * s + a[1] * c, a[2]];
  };
  const datums = baked.datums.map((d) => ({ ...d }));
  const ring = datums.find((d) => d.kind === 'ring');
  if (ring !== undefined) ring.origin = [ring.origin[0] + ring.axis[0] * 3, ring.origin[1] + ring.axis[1] * 3, ring.origin[2] + ring.axis[2] * 3];
  const patch = datums.find((d) => d.kind === 'patch' || d.kind === 'thrust');
  if (patch !== undefined) patch.axis = turn(patch.axis, 2);
  const spare = datums.findLastIndex((d) => d !== ring && d !== patch);
  if (spare >= 0) datums.splice(spare, 1);
  datums.push({ id: 'spare', kind: 'patch', origin: [0, 0, 0], axis: [0, 0, 1], size: 100 });
  return { matching: baked, mismatched: { ...baked, datums } };
}
