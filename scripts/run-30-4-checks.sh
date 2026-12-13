#!/usr/bin/env bash
# Plan 030, phase 30.4 checks: the package (built, packed, installed elsewhere; the consumer page's
# surface-loads sample type-checks against the shipped declarations and the erosion presets are
# runtime exports), the version table, the agent skill, typecheck, and the surface-load tests.
# Full logs in artifacts/30-4/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/30-4
steps=(package typecheck ts)
cmds=(
  "pnpm build:package && node --test test/package.test.ts test/package-version.test.ts test/skill.test.ts"
  "pnpm typecheck"
  "node --test test/surface-load.test.ts"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/30-4/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/30-4/$name.log)"; fail=1; fi
done
exit $fail
