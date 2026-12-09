#!/usr/bin/env bash
# Merge gate after characters joined master (ABI 44): wasm build, the WebAssembly fuel and character tests, the package and its
# version rule, typecheck, the whole TypeScript suite, then the whole Rust suite in release.
# Full logs in artifacts/merge-28-0/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/merge-28-0
steps=(build-wasm fuel package typecheck ts rust)
cmds=(
  "pnpm build:wasm"
  "node --test test/fuel.test.ts test/character.test.ts"
  "pnpm build:package && node --test test/package.test.ts test/package-version.test.ts"
  "pnpm typecheck"
  "pnpm test"
  "cargo test --release"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/merge-28-0/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/merge-28-0/$name.log)"; fail=1; fi
done
exit $fail
