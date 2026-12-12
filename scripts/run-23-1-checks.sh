#!/usr/bin/env bash
# Plan 023, phase 23.1 (gimbal, ABI 48): the wasm build, typecheck, the Rust files that use thrusters, commands or saves,
# and the TypeScript tests that pin recordings, saves, the package and thrusting flights. Full logs in artifacts/23-1/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/23-1
steps=(build-wasm typecheck cargo-tests ts-tests)
cmds=(
  "pnpm build:wasm"
  "pnpm typecheck"
  "cd core && cargo test --release --test gimbal --test thrust --test commands --test world_save --test ffi --test fuel --test parked --test planet --test planet_drive --test sleep --test vessel"
  "node --experimental-strip-types --test --test-concurrency=1 test/gimbal-hold.test.ts test/recording.test.ts test/world-save.test.ts test/package-version.test.ts test/package.test.ts test/conformance.test.ts test/flight.test.ts test/craft-rocket.test.ts test/tall-rocket.test.ts test/two-stage-flight.test.ts test/fuel.test.ts test/pack.test.ts test/warp-scene.test.ts"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/23-1/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/23-1/$name.log)"; fail=1; fi
done
grep -hE "^# (pass|fail)|^test result:|^not ok" artifacts/23-1/cargo-tests.log artifacts/23-1/ts-tests.log | sort | uniq -c | head -30
exit $fail
