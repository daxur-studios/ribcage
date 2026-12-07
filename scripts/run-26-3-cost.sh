#!/usr/bin/env bash
# Phase 26.3 cost (plan 026): the debug view's cost on B3's 16 craft, median of 5. Native: the core
# writer after each step with every core category on, and with mask 0. WebAssembly under Node: the
# adapter's update() (write, read and line-buffer fill). Full output goes to artifacts/debug-view/;
# one summary line per step goes to stdout. Needs artifacts/timing-m8/b3.rcrd (scripts/m8-recordings.mjs).
set -u
cd "$(dirname "$0")/.."
out=artifacts/debug-view
mkdir -p "$out"
status=0
total=3
progress() { echo "{\"type\":\"progress\",\"done\":$1,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $2\"}"; }

progress 0 "native debug_cost"
(cd core && cargo run --release -p beam-core --example debug_cost -- --threads 4 --runs 5 ../artifacts/timing-m8/b3.rcrd) > "$out/cost-native.log" 2>&1 || status=1
echo "native: exit $status"; grep -a '^26.3\|^  ' "$out/cost-native.log"

progress 1 "wasm build"
w=0
pnpm build:wasm > "$out/cost-wasm-build.log" 2>&1 || w=1
[ $w = 0 ] || status=1
echo "wasm build: exit $w"

progress 2 "wasm debug-cost"
node --experimental-strip-types scripts/debug-cost-wasm.mjs 5 > "$out/cost-wasm.log" 2>&1 || status=1
grep -a '^26.3\|^  ' "$out/cost-wasm.log"
exit $status
