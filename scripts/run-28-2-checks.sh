#!/usr/bin/env bash
# Plan 028, phase 28.2 checks: the walking tests, the character tests of 28.0 and 28.1, the
# golden-hash and wire tests (nothing may move for a world with no character), the save and ABI
# tests, then wasm, package and TypeScript. Full logs in artifacts/28-2/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/28-2
steps=(gait character getup fuel threads planet-threads game-hooks wire-save ffi build-wasm package typecheck ts)
cmds=(
  "cargo test --release -p beam-core --test character_gait"
  "cargo test --release -p beam-core --test character_assist"
  "cargo test --release -p beam-core --test character_getup"
  "cargo test --release -p beam-core --test fuel"
  "cargo test --release -p beam-core --test threads"
  "cargo test --release -p beam-core --test planet_threads"
  "cargo test --release -p beam-core --test game_hooks"
  "cargo test --release -p beam-core --lib && cargo test --release -p beam-core --test world_save"
  "cargo test --release -p beam-core --test ffi --test event_bytes --test parked --test sleep"
  "pnpm build:wasm"
  "pnpm build:package && node --test test/package.test.ts test/package-version.test.ts"
  "pnpm typecheck"
  "pnpm test"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/28-2/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/28-2/$name.log)"; fail=1; fi
done
exit $fail
