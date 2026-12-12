#!/usr/bin/env bash
# Plan 023, phase 23.4 (parachutes, ABI 52): the scoped checks. wasm build, typecheck, the Rust tests of the changed
# modules, and the TypeScript tests of the changed files and of the recording, save, package and ABI-header checks.
# Full logs in artifacts/23-4/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/23-4
steps=(build-wasm typecheck cargo-test pnpm-test)
cmds=(
  "pnpm build:wasm"
  "pnpm typecheck"
  "cargo test --release --test chute --test aero_plate --test aero_strip --test aero_station --test commands --test event_bytes --test ffi --test rope --test world_save"
  "pnpm build:web && pnpm build:package && node --experimental-strip-types --test test/chute.test.ts test/aero-plate.test.ts test/recording.test.ts test/world-save.test.ts test/package.test.ts test/package-version.test.ts test/skill.test.ts test/events.test.ts test/ground-shift.test.ts test/self-collision-l6.test.ts test/teleport.test.ts"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/23-4/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/23-4/$name.log)"; fail=1; fi
done
grep -hE "^# (pass|fail)|^test result:|^not ok" artifacts/23-4/pnpm-test.log artifacts/23-4/cargo-test.log | sort | uniq -c | head -30
exit $fail
