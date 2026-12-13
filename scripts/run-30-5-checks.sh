#!/usr/bin/env bash
# Plan 030, phase 30.5 checks: the erosion bands (prints each preset's mass, depth, radius and the
# hashes to pin), the surface-load tests (its pinned scene hash must not move), clippy on the new
# test and example, the native cost, the wasm build and its cost, then the TypeScript surface-load
# test and typecheck. Queue it exclusively: two steps are timings. Full logs in artifacts/30-5/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/30-5
steps=(erosion-bands surface-load clippy cost-native build-wasm cost-wasm ts typecheck)
cmds=(
  "cargo test --release -p beam-core --test erosion_bands -- --nocapture"
  "cargo test --release -p beam-core --test surface_load"
  "cargo clippy --release -p beam-core --all-targets 2>&1 | tee /dev/stderr | grep -E -- '--> core.(tests.erosion_bands|examples.surface_cost).rs' && exit 1 || exit 0"
  "cargo run --release -p beam-core --example surface_cost -- --runs 5"
  "cargo build --release --target wasm32-unknown-unknown -p beam-core"
  "node --experimental-strip-types scripts/surface-cost.mjs 5"
  "node --test test/surface-load.test.ts"
  "pnpm typecheck"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/30-5/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/30-5/$name.log)"; fail=1; fi
done
exit $fail
