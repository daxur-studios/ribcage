#!/usr/bin/env bash
# Plan 023, after 23.9 (host trig, host only): the scoped checks. Typecheck; the own-trig test; the RCS and grid-fin
# tests (their controllers changed), the craft-controls test (imports the grid-fin scene), and every test that replays
# the two re-recorded fixtures (control-recordings in WebAssembly, control-page through the page loop, control_scenes
# natively on 1, 2 and 8 threads). No core change, so no wasm build. Full logs in artifacts/host-trig/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/host-trig
steps=(typecheck node-test cargo-control-scenes)
cmds=(
  "pnpm typecheck"
  "node --experimental-strip-types --test test/det-math.test.ts test/rcs-turn.test.ts test/grid-fin.test.ts test/craft-controls.test.ts test/control-recordings.test.ts test/control-page.test.ts"
  "cargo test --release --test control_scenes"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/host-trig/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/host-trig/$name.log)"; fail=1; fi
done
grep -hE "^# (pass|fail)|^not ok|23.9 |test result" artifacts/host-trig/node-test.log artifacts/host-trig/cargo-control-scenes.log | head -20
exit $fail
