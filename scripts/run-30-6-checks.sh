#!/usr/bin/env bash
# Plan 030, phase 30.6 checks: the ground pass's hashes (surface loads, the tuned presets' 14 pins,
# the deform grid, the planet patch, saves and threads), clippy on the changed files, the native
# cost, the wasm build and its cost, then the TypeScript surface-load test. Queue it exclusively:
# two steps are timings. Full logs in artifacts/30-6/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/30-6
steps=(surface-load erosion-bands ground-tests clippy cost-native build-wasm cost-wasm ts)
cmds=(
  "cargo test --release -p beam-core --test surface_load"
  "cargo test --release -p beam-core --test erosion_bands"
  "cargo test --release -p beam-core --test deform --test terrain --test planet_ground --test ground --test world_save --test threads --test planet_threads"
  "cargo clippy --release -p beam-core --all-targets 2>&1 | tee /dev/stderr | grep -E -- '--> core.src.(surface_load|terrain|planet_ground|save).rs' && exit 1 || exit 0"
  "cargo run --release -p beam-core --example surface_cost -- --runs 5"
  "cargo build --release --target wasm32-unknown-unknown -p beam-core"
  "node --experimental-strip-types scripts/surface-cost.mjs 5"
  "node --test test/surface-load.test.ts"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/30-6/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/30-6/$name.log)"; fail=1; fi
done
exit $fail
