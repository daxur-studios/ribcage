#!/usr/bin/env bash
# Plan 023, phase 23.6 (surfaces that move, host only): the scoped checks. Typecheck, then the moving-surfaces scene's test, the airbrake test (its panel builder moved),
# the plane circuit (its hash must not move) and the tests that read the package entry. No core change, so no wasm build or Rust tests.
# Full logs in artifacts/23-6/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/23-6
steps=(typecheck node-test)
cmds=(
  "pnpm typecheck"
  "node --experimental-strip-types --test test/control-surface.test.ts test/airbrake.test.ts test/plane-flight.test.ts test/index.test.ts test/skill.test.ts"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/23-6/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/23-6/$name.log)"; fail=1; fi
done
grep -hE "^# (pass|fail)|^not ok|airbrake: |surfaces: |circuit|hash" artifacts/23-6/node-test.log | head -20
exit $fail
