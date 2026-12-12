#!/usr/bin/env bash
# Plan 023, phase 23.3 (rope lines: solver and break change, ABI 49): the full suites. wasm build, typecheck, the full TypeScript run (refreshes
# artifacts/test-times/), then the full Rust run in release. Full logs in artifacts/23-3/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/23-3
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
  if bash -c "${cmds[$i]}" > "artifacts/23-3/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/23-3/$name.log)"; fail=1; fi
done
grep -hE "^# (pass|fail)|^test result: FAILED|^failures:|^    [a-z_0-9:]+$" artifacts/23-3/pnpm-test.log artifacts/23-3/cargo-test.log | sort | uniq -c | head -30
exit $fail
