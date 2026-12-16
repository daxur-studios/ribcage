#!/usr/bin/env bash
# Plan 022, phase 22.4 checks: every blast scene gives one hash on 1, 2 and 8 threads and in
# WebAssembly. The tapes step runs the scenes in WebAssembly and saves them as recordings
# (test/blast-threads.test.ts); the native step replays each on 1, 2 and 8 threads against its
# WebAssembly hash (the ignored replay test of core/tests/planet_threads.rs, which replays whatever
# tapes RC_TAPE_DIR holds). The fuel tapes of 21.6 share the tape helper, so their test runs too.
# Functional, not timed: a shared queue slot is enough. Logs and tapes in artifacts/22-4/ (local).
set -u
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/22-4
mkdir -p "$dir/tapes"
rm -f "$dir"/tapes/*.rcrd
export RC_TAPE_DIR=$dir/tapes
steps=(typecheck wasm-build tapes native-replay fuel-tapes)
cmds=(
  "pnpm typecheck"
  "pnpm build:wasm"
  "node --test test/blast-threads.test.ts"
  "cd core && cargo test --release --test planet_threads r9_every_saved_planet_tape -- --ignored --nocapture"
  "RC_TAPE_DIR= node --test test/fuel-threads.test.ts"
)
keep='^(22\.4|21\.6|R9|# (pass|fail)|ℹ (pass|fail)|test result)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "$dir/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/22-4/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | sed 's/^/  /'
done
exit $fail
