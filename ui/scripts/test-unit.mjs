// Purpose: every UI test in order: types (TypeScript 7), then pure logic in Node, then components in headless Chromium.
import { spawnSync } from 'node:child_process';

function run(tool, ...args) {
  const result = spawnSync(process.execPath, [tool, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Vitest transpiles without checking types. The library's TypeScript 7 checks them.
run('../node_modules/typescript/bin/tsc', '-p', 'tsconfig.vitest.json');
run('node_modules/vitest/vitest.mjs', 'run');
run('node_modules/@angular/cli/bin/ng.js', 'test', '--watch=false');
