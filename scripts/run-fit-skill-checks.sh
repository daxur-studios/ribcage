#!/usr/bin/env bash
# Package 0.14.1 (ER 025, 2026-12-12: the fit speed-up and the agent skill): typecheck, the package
# build, the tests of gap.ts and its callers (parts, probe, contract, custom parts, recordings that
# build parts), the skill and version tests, the packed-package test, and the packed file list.
# Full logs in artifacts/fit-skill/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/fit-skill
T="node --experimental-strip-types --test"
steps=(typecheck build-package gap-and-parts recordings skill-and-version packed pack-list)
cmds=(
  "pnpm typecheck"
  "pnpm build:package"
  "$T test/gap-fit.test.ts test/probe.test.ts test/collide-surface.test.ts test/parts.test.ts test/part-contract.test.ts test/custom-part.test.ts test/conformance.test.ts test/craft-file.test.ts test/legs.test.ts test/wing.test.ts"
  "$T test/recording.test.ts"
  "$T test/skill.test.ts test/package-version.test.ts"
  "$T test/package.test.ts"
  "npm pack --dry-run --json | node -e \"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const f=JSON.parse(s)[0].files.map(x=>x.path);for(const p of ['skills/ribcage/SKILL.md','docs/research/consumer-api.md','pkg/index.js'])if(!f.includes(p)){console.log('missing '+p);process.exit(1)}console.log(f.length+' files, skill and API page present')})\""
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/fit-skill/$name.log" 2>&1; then echo "$name: ok $(grep -hE '^# (pass|fail)' artifacts/fit-skill/$name.log | tr '\n' ' ')"; else echo "$name: FAILED (artifacts/fit-skill/$name.log) $(grep -hE '^# (pass|fail)' artifacts/fit-skill/$name.log | tr '\n' ' ')"; fail=1; fi
done
exit $fail
