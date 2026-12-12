// The agent skill ships in the package and names only what the package has (ER 025, the skill).
// skills/ribcage/SKILL.md is read by agents building apps on the package, from
// node_modules/@daxur-studios/ribcage/skills/ribcage/SKILL.md, so a renamed export or command
// must fail here rather than leave the skill pointing at nothing.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as entry from '../src/index.ts';
import { CommandBatch } from '../src/commands.ts';
import { World } from '../src/world.ts';

const skill = readFileSync(new URL('../skills/ribcage/SKILL.md', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { files: string[] };

test('the package ships the skill and the API page it points at', () => {
  assert.ok(pkg.files.includes('skills'), 'package.json "files" lists skills');
  assert.ok(pkg.files.includes('docs/research/consumer-api.md'), 'package.json "files" lists the API page');
  assert.match(skill, /^---\r?\nname: ribcage\r?\ndescription: .+\r?\n---\r?\n/, 'skill frontmatter');
});

test('every name the skill puts in backticks exists in the package', () => {
  const debugView = readFileSync(new URL('../src/debug-view.ts', import.meta.url), 'utf8');
  const batch = new Set(Object.getOwnPropertyNames(CommandBatch.prototype));
  const world = new Set(Object.getOwnPropertyNames(World.prototype));
  const missing: string[] = [];
  for (const [, code] of skill.matchAll(/`([^`\n]+)`/g)) {
    const call = /^(?:batch|world)\.(\w+)\(/.exec(code!) ?? /^(\w+)\(/.exec(code!);
    const name = call ? call[1]! : /^[A-Za-z_]\w*$/.test(code!) ? code! : null;
    if (name === null) continue;
    if (code!.startsWith('batch.') && !batch.has(name)) missing.push(code!);
    else if (code!.startsWith('world.') && !world.has(name)) missing.push(code!);
    else if (/^[A-Z]/.test(name) || name === 'partBudget' || name === 'compileCraft') {
      if (!(name in entry) && !debugView.includes(`export function ${name}`)) missing.push(code!);
    } else if (/^(set|add|pack|unpack)[A-Z]?\w*$/.test(name) && !batch.has(name)) missing.push(code!);
  }
  assert.deepEqual(missing, []);
});
