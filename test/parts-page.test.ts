/**
 * Purpose: plan 018. The "Parts" page (`web/parts.html`) reads the same contracts the unit tests do: in a real (headless)
 * browser it reports, for every part type, the hash of the compiled part, its mass, centre of mass and datum ids, and each
 * must be what Node gets from the same code. Skips when there is no browser or no built page (`pnpm build:web`).
 * Value: the page draws the contract a CAD drawing must match, not a copy that could drift.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { PART_TYPES } from '../src/parts/craft-file.ts';
import { generatePart } from '../src/parts/contract.ts';
import { PART_EXAMPLES } from '../src/parts/part-examples.ts';
import { compilePart } from '../src/parts/part.ts';
import { partsPageReport, partsPageSkip as skip } from './parts-page-lib.ts';

interface ContractReport {
  ok: boolean;
  error?: string;
  contracts: Record<string, { bytes: string; mass: number; centreOfMass: number[]; datums: string }>;
}

test('the parts page shows the contract Node computes, for every part type', { skip, timeout: 180_000 }, async () => {
  const r = await partsPageReport<ContractReport>('view=contract');
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.contracts), [...PART_TYPES]);
  for (const type of PART_TYPES) {
    const { part, contract } = generatePart(PART_EXAMPLES[type]);
    const batch = new CommandBatch();
    compilePart(batch, part);
    const page = r.contracts[type]!;
    assert.equal(page.bytes, createHash('sha256').update(batch.bytes).digest('hex').slice(0, 16), `${type} compiled bytes`);
    assert.equal(page.mass, contract.mass, `${type} mass`);
    assert.deepEqual(page.centreOfMass, contract.centreOfMass, `${type} centre of mass`);
    assert.equal(page.datums, contract.datums.map((d) => d.id).join(' '), `${type} datums`);
  }
});
