// Plan 018, phase 18.6: the conformance recipe. The example converter writes the CAD side's sheet
// from the contract alone; a CAD export that matches passes for every part type, and a mismatched
// one is refused with every difference named.

import assert from 'node:assert/strict';
import test from 'node:test';
import { checkConformance, contractToCad, exampleExports, fromCad, toCad, type CadPart } from '../src/parts/conformance.ts';
import { generatePart } from '../src/parts/contract.ts';
import { PART_TYPES } from '../src/parts/craft-file.ts';
import { PART_EXAMPLES } from '../src/parts/part-examples.ts';

const contractOf = (type: (typeof PART_TYPES)[number]) => generatePart(PART_EXAMPLES[type]).contract;

test('CAD frames: millimetres, Z up, and back', () => {
  assert.deepEqual(toCad([1, 2, 3]), [1000, -3000, 2000]);
  assert.deepEqual(fromCad(toCad([1, 2, 3])), [1, 2, 3]);
  // Up in ribcage is up in CAD.
  assert.deepEqual(toCad([0, 1, 0], 1), [0, -0, 1]);
});

test('the converter reads only the contract: every set parameter with its unit, every datum in millimetres', () => {
  const c = contractOf('engine');
  const sheet = contractToCad(c);
  assert.deepEqual(sheet.params.map((p) => p.key), c.params.filter((d) => c.values[d.key] !== undefined).map((d) => d.key));
  assert.equal(sheet.params.find((p) => p.key === 'maxThrust')!.unit, 'N');
  assert.deepEqual(sheet.datums.map((d) => d.id), ['top', 'thrust0']);
  const top = sheet.datums[0]!;
  assert.ok(Math.abs(top.size - c.datums[0]!.size * 1000) < 1e-9, 'a ring radius in millimetres');
  assert.equal(sheet.datums[1]!.size, c.datums[1]!.size, 'a thrust stays in newtons');
});

test('a matching CAD export passes for every part type, custom included', () => {
  for (const type of PART_TYPES) {
    const c = contractOf(type);
    const r = checkConformance(c, exampleExports(c).matching);
    assert.ok(r.ok, `${type}: ${r.issues.map((i) => i.detail).join('; ')}`);
    assert.equal(r.checked, c.datums.length);
  }
});

test('a mismatched CAD export is refused, every difference named', () => {
  const c = contractOf('leg');
  const r = checkConformance(c, exampleExports(c).mismatched);
  assert.equal(r.ok, false);
  assert.deepEqual(r.issues.map((i) => `${i.id} ${i.kind}`), ['mount axis', 'spare extra']);
  assert.ok(Math.abs(r.issues[0]!.off - 2) < 1e-6, `turned ${r.issues[0]!.off} deg`);

  const tank = contractOf('tank');
  const t = checkConformance(tank, exampleExports(tank).mismatched);
  assert.deepEqual(t.issues.map((i) => `${i.id} ${i.kind}`), ['bottom origin', 'side-0-0 axis', 'side-3-7 missing', 'spare extra']);
  assert.ok(Math.abs(t.issues[0]!.off - 0.003) < 1e-6, `moved ${t.issues[0]!.off} m`);
});

test('kind, size, mass and centre of mass differences are caught', () => {
  const c = contractOf('engine');
  const base = exampleExports(c).matching;
  const edit = (f: (p: CadPart) => void): string[] => {
    const p: CadPart = structuredClone(base);
    f(p);
    return checkConformance(c, p).issues.map((i) => `${i.id} ${i.kind}`);
  };
  assert.deepEqual(edit((p) => (p.datums[0]!.kind = 'patch')), ['top kind']);
  assert.deepEqual(edit((p) => (p.datums[0]!.size *= 1.01)), ['top size']);
  assert.deepEqual(edit((p) => (p.mass = c.mass * 1.05)), ['part mass']);
  assert.deepEqual(edit((p) => (p.centreOfMass = [p.centreOfMass![0] + 1, p.centreOfMass![1], p.centreOfMass![2]])), ['part centre of mass']);
  assert.deepEqual(edit((p) => p.datums.push({ ...p.datums[0]! })), ['top extra']);
});
