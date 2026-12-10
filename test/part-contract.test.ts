// Plan 018, phase 18.2: every part generator returns its contract (parameters, datums, mass and
// centre of mass, contacts), one test per generator, and the part it builds is byte for byte the
// one it built before the contract existed (the compiled command bytes are pinned).

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { buildPart, PART_FIELDS, PART_TYPES, type CraftPartSpec, type CraftPartType } from '../src/parts/craft-file.ts';
import { generatePart, paramProblem, partParams, type ParamDecl } from '../src/parts/contract.ts';
import { PART_EXAMPLES } from '../src/parts/part-examples.ts';
import { compilePart, partBudget, partMass, type V3 } from '../src/parts/part.ts';

/** Per type: the first 16 hex digits of the SHA-256 of the compiled example, and its datum ids in order. */
const PINNED: Readonly<Record<CraftPartType, readonly [string, string]>> = {
  tank: ['ca0d536bc51989ea', 'bottom top side-0-0 side-0-1 side-0-2 side-0-3 side-0-4 side-0-5 side-0-6 side-0-7 side-1-0 side-1-1 side-1-2 side-1-3 side-1-4 side-1-5 side-1-6 side-1-7 side-2-0 side-2-1 side-2-2 side-2-3 side-2-4 side-2-5 side-2-6 side-2-7 side-3-0 side-3-1 side-3-2 side-3-3 side-3-4 side-3-5 side-3-6 side-3-7'],
  pod: ['a15d2f3565d8009f', 'bottom'],
  engine: ['6543e38e8643ec0b', 'top thrust0'],
  leg: ['f61f3997cf0fa166', 'mount'],
  custom: ['823c6d213dad6438', 'mount'],
  truss: ['1fbbdd73f3419e38', 'bottom top side-0-0 side-0-1 side-0-2 side-0-3 side-1-0 side-1-1 side-1-2 side-1-3 side-2-0 side-2-1 side-2-2 side-2-3'],
  wing: ['8dcd34b0d6173c65', 'root mount carry'],
  chassis: ['e55d36d83cb955c4', 'axle0 axle1 axle2 axle3 steer0 steer1 steer2 steer3'],
  wheel: ['9c403ff82a8412b9', 'hub wheel0'],
  decoupler: ['01a9f3e6c46c01d8', 'bottom top side-0-0 side-0-1 side-0-2 side-0-3 side-0-4 side-0-5 side-0-6 side-0-7'],
  catchtower: ['d25e17e7e255ddf0', 'hingeL hingeR'],
  catcharm: ['176908a18a89e29b', 'hinge'],
  catchpin: ['f42278c797fcd788', 'mount'],
  armlink: ['2e992f5d245d410c', 'base tip'],
  legbracket: ['ba5b1c25934bc582', 'mount hinge'],
  legstrut: ['60898144519813d2', 'hinge shock'],
  legfoot: ['4cae2a8f9e5a4457', 'shock'],
  legcarriage: ['fe582ee045480c8f', 'shock hubL hubR'],
  rotorhub: ['721ddb8fb2e1df1e', 'shaft'],
};

const close = (a: V3, b: V3, what: string): void => {
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i]! - b[i]!) < 1e-12, `${what}: ${a.join(',')} vs ${b.join(',')}`);
};

/** Values that break one declared limit: each must be refused by the generator itself. */
function breaking(d: ParamDecl, example: unknown): number[] {
  if (d.kind !== 'number') return [];
  const out: number[] = [];
  if (d.choices !== undefined) out.push(Math.max(...(d.choices as number[])) + 1, -1);
  if (d.min !== undefined) out.push(d.minOpen === true ? d.min : d.min - 1);
  if (d.max !== undefined) out.push(d.maxOpen === true ? d.max : d.max + 0.5);
  if (d.integer === true) out.push((typeof example === 'number' ? example : (d.min ?? 0) + 1) + 0.5);
  return out;
}

test('every craft-file parameter of every type is declared, in file order', () => {
  assert.deepEqual([...PART_TYPES].sort(), Object.keys(PART_EXAMPLES).sort());
  for (const type of PART_TYPES) {
    const decls = partParams(type);
    assert.deepEqual(decls.map((d) => d.key), PART_FIELDS[type].map((f) => f.key), type);
    for (const d of decls) {
      assert.ok(d.meaning.length > 0, `${type}.${d.key} has a meaning`);
      assert.ok(d.kind !== 'number' || d.unit.length > 0, `${type}.${d.key} has a unit`);
    }
  }
});

for (const type of PART_TYPES) {
  test(`${type}: the generator returns its contract`, () => {
    const spec = PART_EXAMPLES[type];
    const values = spec.params as unknown as Record<string, unknown>;
    const { part, contract } = generatePart(spec);

    // The part is the generator's own, unchanged: same structure, same compiled bytes as before.
    assert.deepEqual(part, buildPart(spec));
    const batch = new CommandBatch();
    compilePart(batch, part);
    assert.equal(createHash('sha256').update(batch.bytes).digest('hex').slice(0, 16), PINNED[type][0], 'compiled bytes');

    // Parameters: the example keeps every declared limit, and the generator refuses a value past each.
    assert.equal(contract.type, type);
    assert.deepEqual(contract.values, values);
    for (const d of contract.params) {
      assert.equal(paramProblem(d, values[d.key]), null, `${type}.${d.key}`);
      for (const bad of breaking(d, values[d.key])) {
        assert.notEqual(paramProblem(d, bad), null, `${type}.${d.key} = ${bad} breaks its declaration`);
        assert.throws(() => buildPart({ ...spec, params: { ...values, [d.key]: bad } } as unknown as CraftPartSpec), `${type}.${d.key} = ${bad} is refused`);
      }
    }

    // Mass and centre of mass.
    assert.equal(contract.mass, partMass(part));
    if (typeof values.mass === 'number') assert.equal(contract.mass, values.mass);
    let m = 0;
    const s = [0, 0, 0];
    for (const n of part.nodes) {
      m += n.mass;
      s[0] += n.mass * n.x;
      s[1] += n.mass * n.y;
      s[2] += n.mass * n.z;
    }
    close(contract.centreOfMass, [s[0]! / m, s[1]! / m, s[2]! / m], 'centre of mass');
    for (let i = 0; i < 3; i++) {
      assert.ok(contract.centreOfMass[i]! >= contract.contacts.bounds.min[i]! - 1e-12 && contract.centreOfMass[i]! <= contract.contacts.bounds.max[i]! + 1e-12, 'centre of mass inside the bounds');
    }

    // Datums: the pinned ids, read back from the nodes they stand on.
    assert.equal(contract.datums.map((d) => d.id).join(' '), PINNED[type][1], 'datum ids');
    assert.equal(new Set(contract.datums.map((d) => d.id)).size, contract.datums.length, 'datum ids are unique');
    const at = (i: number): V3 => [part.nodes[i]!.x, part.nodes[i]!.y, part.nodes[i]!.z];
    for (const d of contract.datums) {
      const len = Math.sqrt(d.axis[0] ** 2 + d.axis[1] ** 2 + d.axis[2] ** 2);
      assert.ok(Math.abs(len - 1) < 1e-12, `${d.id} axis is a unit vector`);
      assert.ok(d.size > 0, `${d.id} has a size`);
      for (const n of d.nodes) assert.ok(n >= 0 && n < part.nodes.length, `${d.id} stands on real nodes`);
      if (d.kind === 'ring') {
        const r = part.rings.find((q) => q.id === d.id)!;
        assert.deepEqual([d.origin, d.axis, d.size, d.nodes], [r.centre, r.axis, r.radius, r.nodes]);
      } else if (d.kind === 'patch') {
        const p = d.nodes.map(at);
        close(d.origin, [0, 1, 2].map((i) => (p[0]![i]! + p[1]![i]! + p[2]![i]! + p[3]![i]!) / 4) as unknown as V3, `${d.id} origin`);
        const out = [0, 1, 2].map((i) => d.origin[i]! - contract.centreOfMass[i]!);
        assert.ok(out[0]! * d.axis[0] + out[1]! * d.axis[1] + out[2]! * d.axis[2] >= 0, `${d.id} faces away from the centre of mass`);
      } else if (d.kind === 'axle') {
        close(d.origin, at(d.nodes[0]!), `${d.id} origin`);
      } else if (d.kind === 'wheel') {
        assert.equal(d.size, part.wheels![0]!.radius);
      } else {
        close(d.origin, at(part.thrusters[0]!.tail), `${d.id} origin`);
        assert.equal(d.size, part.thrusters[0]!.maxThrust);
      }
    }

    // Contacts and budget.
    assert.equal(contract.contacts.surfaceNodes, part.nodes.filter((n) => n.surface).length);
    assert.equal(contract.contacts.surfaceBeams, part.beams.filter((b) => b.surface).length);
    assert.equal(contract.contacts.wheels, (part.wheels ?? []).length);
    assert.equal(contract.contacts.hullTriangles, part.hull.length);
    assert.deepEqual(contract.budget, partBudget(part));
  });
}
