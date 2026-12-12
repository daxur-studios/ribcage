#!/usr/bin/env bash
# Plan 025, phase 25.6 (milestone 19 end): the full suites. wasm build, typecheck, the full TypeScript run (refreshes
# artifacts/test-times/), then the full Rust run in release. Full logs in artifacts/25-6/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/25-6
steps=(build-wasm typecheck pnpm-test cargo-test)
cmds=(
  "pnpm build:wasm"
  "pnpm typecheck"
  "pnpm test"
  "cargo test --release"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/25-6/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/25-6/$name.log)"; fail=1; fi
done
grep -hE "^# (pass|fail)|^test result: FAILED|^failures:|^    [a-z_0-9:]+$" artifacts/25-6/pnpm-test.log artifacts/25-6/cargo-test.log | sort | uniq -c | head -30
exit $fail
