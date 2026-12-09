#!/usr/bin/env bash
# Plan 021, phase 21.6 checks: every new fuel and staging scene gives one hash on 1, 2 and 8
# threads and in WebAssembly, and fuel flow's cost on the tall rocket's step. The tapes step runs
# the scenes in WebAssembly and saves them as recordings; the native step replays each on 1, 2 and
# 8 threads against its WebAssembly hash (the ignored replay test of core/tests/planet_threads.rs,
# which replays whatever tapes RC_TAPE_DIR holds); the cost step times the tall rocket's tape with
# and without its fuel, and the step's own fuel timer (core/examples/fuel_cost.rs); the core-fuel
# step runs the native fuel and decoupler tests, since the timer touches the step. Timed, so queue
# it --exclusive.
# Logs and tapes in artifacts/21-6/ (local).
set -u
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/21-6
mkdir -p "$dir/tapes"
rm -f "$dir"/tapes/*.rcrd
export RC_TAPE_DIR=$dir/tapes
steps=(typecheck wasm-build core-fuel tapes native-replay cost)
cmds=(
  "pnpm typecheck"
  "pnpm build:wasm"
  "cd core && cargo test --release --test fuel --test decoupler"
  "node --test test/fuel-threads.test.ts"
  "cd core && cargo test --release --test planet_threads r9_every_saved_planet_tape -- --ignored --nocapture"
  "cd core && cargo run --release -p beam-core --example fuel_cost -- --runs 9 $dir/tapes/fuel-tall-rocket-burn.rcrd"
)
keep='^(21\.6|R9|  runs|# (pass|fail)|ℹ (pass|fail)|test result)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "$dir/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/21-6/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | sed 's/^/  /'
done
exit $fail
