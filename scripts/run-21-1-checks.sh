#!/usr/bin/env bash
# Plan 021, phase 21.1 checks: wasm build (ABI 43), the WebAssembly fuel test, the package and its
# version rule, typecheck, the whole TypeScript suite, then the whole Rust suite in release.
# Full logs in artifacts/21-1/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/21-1
steps=(build-wasm fuel package typecheck ts rust)
cmds=(
  "pnpm build:wasm"
  "node --test test/fuel.test.ts"
  "pnpm build:package && node --test test/package.test.ts test/package-version.test.ts"
  "pnpm typecheck"
  "pnpm test"
  "cargo test --release"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/21-1/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/21-1/$name.log)"; fail=1; fi
done
exit $fail
