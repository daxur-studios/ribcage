// Plan 024, phase 24.5: the version rule. The last row of the version table in
// docs/research/consumer-api.md must name package.json's version and the loader's ABI_VERSION,
// so an ABI change cannot ship without a version bump and a row saying what changed.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ABI_VERSION } from '../src/core.ts';

test('the version table names the package version and the ABI', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  const doc = readFileSync(new URL('../docs/research/consumer-api.md', import.meta.url), 'utf8');
  const rows = [...doc.matchAll(/^\| (\d+\.\d+\.\d+) \| (\d+) \|/gm)].map((m) => [m[1], Number(m[2])] as const);
  assert.ok(rows.length > 0, 'consumer-api.md has a version table');
  const [version, abi] = rows[rows.length - 1]!;
  assert.equal(abi, ABI_VERSION, 'the last row names the current ABI: add a row and bump the version');
  // A patch release keeps the ABI, so only the major and minor numbers must match.
  const minor = (v: string): string => v.split('.').slice(0, 2).join('.');
  assert.equal(minor(version!), minor(pkg.version), 'the last row names package.json\'s minor version');
  // A row per ABI change: the ABI rises from row to row.
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i]![1] > rows[i - 1]![1], 'the ABI rises row by row');
});
