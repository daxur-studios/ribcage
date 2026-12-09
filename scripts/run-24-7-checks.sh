#!/usr/bin/env bash
# Plan 024, phase 24.7 checks: wasm build (ABI 41), the WebAssembly world-save and recording tests,
# the package (rebuilt) and its version rule, typecheck, then the Rust tests that save worlds or
# read the committed recordings' ABI. Full logs in artifacts/24-7/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/24-7
steps=(build-wasm world-save recording package wasm event-bytes typecheck rust)
cmds=(
  "pnpm build:wasm"
  "node --test test/world-save.test.ts"
  "node --test test/recording.test.ts"
  "pnpm build:package && node --test test/package.test.ts test/package-version.test.ts"
  "node --test test/wasm.test.ts"
  "node --test test/event-bytes.test.ts"
  "pnpm typecheck"
  "cargo test --release -p beam-core --test world_save --test ffi --test event_bytes --test flight_g6 --test ground_shift --test self_l6 --test teleport --test teleport_matrix"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/24-7/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/24-7/$name.log)"; fail=1; fi
done
exit $fail
