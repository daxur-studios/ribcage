// Purpose: build the installable package into pkg/: the compiled src tree (JS and declarations,
// relative `.ts` imports rewritten to `.js`) with the core wasm beside it, ready for `pnpm pack`.
// Value: a consuming game installs one tarball and serves pkg/ files (the two worker files, the
// wasm) as static assets; nothing is bundled and nothing is generated that a person must keep in
// step. Run `pnpm build:package`, which builds the wasm first (plan 012, phase 12.1).
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = join(root, 'pkg');
const wasm = join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm');

if (!existsSync(wasm)) {
  console.error('beam_core.wasm is missing: run `pnpm build:wasm` first.');
  process.exit(1);
}

rmSync(pkg, { recursive: true, force: true });
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.package.json')], { stdio: 'inherit' });

// tsc leaves `.ts` in relative specifiers of declaration files; point them at the emitted `.js`.
function fixDeclarations(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) fixDeclarations(path);
    else if (entry.name.endsWith('.d.ts')) {
      const text = readFileSync(path, 'utf8');
      const fixed = text.replace(/(['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3');
      if (fixed !== text) writeFileSync(path, fixed);
    }
  }
}
fixDeclarations(pkg);
copyFileSync(wasm, join(pkg, 'beam_core.wasm'));
// Flowing water has its own small wasm, from the same source as the valley page.
execFileSync('rustc', ['--edition=2021', '--crate-type=cdylib', '--target=wasm32-unknown-unknown', '-O', '-C', 'strip=symbols',
  join(root, 'core', 'experiments', 'valley.rs'), '-o', join(pkg, 'flow_water.wasm')], { stdio: 'inherit' });
// The Events page loads the library from the package with `?pkg=1`; keep a built dist/ in step with it.
if (existsSync(join(root, 'dist', 'web'))) cpSync(pkg, join(root, 'dist', 'pkg'), { recursive: true });
console.log('pkg/ built');
