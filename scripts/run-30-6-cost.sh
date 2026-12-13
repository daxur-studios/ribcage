#!/usr/bin/env bash
# Plan 030, phase 30.6: the cost of realistic footprints, native then WebAssembly (the wasm build
# must be current). Queue it exclusively: ae queue run --exclusive --label "ribcage 30.6 cost" -- bash scripts/run-30-6-cost.sh
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/30-6
steps=(cost-native cost-wasm)
cmds=(
  "cargo run --release -p beam-core --example surface_cost -- --runs 5"
  "node --experimental-strip-types scripts/surface-cost.mjs 5"
)
fail=0
for i in "${!steps[@]}"; do
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: ${steps[$i]}\"}"
  if bash -c "${cmds[$i]}" > "artifacts/30-6/${steps[$i]}.log" 2>&1; then echo "${steps[$i]}: ok"; else echo "${steps[$i]}: FAILED"; fail=1; fi
done
echo "{\"type\":\"progress\",\"done\":${#steps[@]},\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: done\"}"
exit $fail
