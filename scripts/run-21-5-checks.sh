#!/usr/bin/env bash
# Plan 021, phase 21.5 checks (scoped, AGENTS.md "Which tests"): typecheck, the flight, the parts and
# craft file tests (the engine's nozzle port, rockets, older formats, joints, sliders, the assembly
# panel), the staging test, then the saved-format tests: recordings, world saves, and the package.
# Full logs in artifacts/21-5/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/21-5
steps=(typecheck flight parts craft staging recording-save package)
cmds=(
  "pnpm typecheck"
  "node --test test/two-stage-flight.test.ts"
  "node --test test/parts.test.ts test/aero-parts.test.ts"
  "node --test test/craft-rocket.test.ts test/craft-file.test.ts test/craft-joints.test.ts test/craft-slider.test.ts test/assembly-panel.test.ts"
  "node --test test/staging.test.ts"
  "node --test test/recording.test.ts test/world-save.test.ts"
  "pnpm build:package && node --test test/package.test.ts test/package-version.test.ts"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/21-5/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/21-5/$name.log)"; fail=1; fi
done
exit $fail
