// Writes test/fixtures/grid-fin-rocket.craft.json (plan 018, phase 18.5): the hopper with four grid
// fins, custom parts whose skeleton is data, on the top bay of its tank. The fins' params are what
// `gridFinParams` writes, as a CAD converter would; the craft-file test keeps the fixture equal to
// this script's output. Run: node --experimental-strip-types scripts/grid-fin-fixture.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { parseCraft, saveCraft } from '../src/parts/craft-file.ts';
import { gridFinRocket } from '../src/parts/grid-fin.ts';

const hopper = parseCraft(readFileSync(new URL('../test/fixtures/hopper.craft.json', import.meta.url), 'utf8'));
writeFileSync(new URL('../test/fixtures/grid-fin-rocket.craft.json', import.meta.url), saveCraft(gridFinRocket(hopper)));
