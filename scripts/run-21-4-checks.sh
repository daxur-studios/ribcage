#!/usr/bin/env bash
# Plan 021, phase 21.4 checks (scoped, AGENTS.md "Which tests"): typecheck, the craft file tests
# (rockets, the older formats, joints, sliders, the assembly panel), the staging test, then the
# saved-format tests: recordings, world saves, and the package and its version rule.
# Full logs in artifacts/21-4/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/21-4
steps=(typecheck craft staging recording-save package)
cmds=(
  "pnpm typecheck"
  "node --test test/craft-rocket.test.ts test/craft-file.test.ts test/craft-joints.test.ts test/craft-slider.test.ts test/assembly-panel.test.ts"
  "node --test test/staging.test.ts"
  "node --test test/recording.test.ts test/world-save.test.ts"
  "pnpm build:package && node --test test/package.test.ts test/package-version.test.ts"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/21-4/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/21-4/$name.log)"; fail=1; fi
done
exit $fail
