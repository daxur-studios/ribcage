#!/usr/bin/env bash
# Plan 023, phase 23.2 (RCS: custom-part thrusters, no ABI change): the wasm build, typecheck, the Rust thruster files,
# and the TypeScript tests of custom parts, craft files, the package exports and the controller scenes. Full logs in artifacts/23-2/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/23-2
steps=(build-wasm typecheck cargo-tests ts-tests)
cmds=(
  "pnpm build:wasm"
  "pnpm typecheck"
  "cd core && cargo test --release --test rcs --test thrust --test gimbal"
  "node --experimental-strip-types --test --test-concurrency=1 test/rcs-turn.test.ts test/custom-part.test.ts test/craft-file.test.ts test/conformance.test.ts test/part-contract.test.ts test/craft-rocket.test.ts test/parts-page.test.ts test/package.test.ts test/package-version.test.ts test/gimbal-hold.test.ts test/recording.test.ts"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/23-2/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/23-2/$name.log)"; fail=1; fi
done
grep -hE "^# (pass|fail)|^test result:|^not ok" artifacts/23-2/cargo-tests.log artifacts/23-2/ts-tests.log | sort | uniq -c | head -30
exit $fail
