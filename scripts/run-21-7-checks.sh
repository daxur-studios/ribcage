#!/usr/bin/env bash
# Plan 021, phase 21.7 checks (milestone 15's end): the page's Rockets scenes in Node
# (test/rocket-page.test.ts), every fuel and staging tape (now with the page's "Burn to empty")
# replayed natively on 1, 2 and 8 threads against its WebAssembly hash, then the full TypeScript and
# Rust suites, as a milestone end asks. Heavy, so queue it --exclusive.
# Logs and tapes in artifacts/21-7/ (local).
set -u
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/21-7
mkdir -p "$dir/tapes"
rm -f "$dir"/tapes/*.rcrd
export RC_TAPE_DIR=$dir/tapes
steps=(typecheck wasm-build rocket-page tapes native-replay pnpm-test cargo-test)
cmds=(
  "pnpm typecheck"
  "pnpm build:wasm"
  "node --test test/rocket-page.test.ts"
  "node --test test/fuel-threads.test.ts"
  "cd core && cargo test --release --test planet_threads r9_every_saved_planet_tape -- --ignored --nocapture"
  "pnpm test"
  "cd core && cargo test --release"
)
keep='^(21\.[67]|R9|# (pass|fail)|ℹ (pass|fail)|test result: FAILED|not ok)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "$dir/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/21-7/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | grep -v '^# {"type"' | sed 's/^/  /' | head -40
done
exit $fail
