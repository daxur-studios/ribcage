#!/usr/bin/env bash
# Phase 26.1 checks (plan 026): the debug writer's Rust tests (categories, hash on every mask on
# 1, 2 and 8 threads, mask-0 cost), then the WebAssembly build and the TypeScript test that replays
# recordings while writing the debug view. With --full, then the whole Rust suite and `pnpm test`
# (the island split the writer reads is shared with the step).
# Full output goes to artifacts/debug-view/; one summary line per step goes to stdout.
set -u
cd "$(dirname "$0")/.."
out=artifacts/debug-view
mkdir -p "$out"
status=0
total=3
[ "${1:-}" = "--full" ] && total=5
progress() { echo "{\"type\":\"progress\",\"done\":$1,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $2\"}"; }
summary() { grep -aE '(pass|fail) [0-9]+$' "$1" | tail -2 | tr '\n' ' '; }

progress 0 "rust debug_view"
(cd core && cargo test --release --test debug_view -- --nocapture) > "$out/rust.log" 2>&1 || status=1
echo "rust debug_view: $(grep -E 'test result' "$out/rust.log" | tail -1)"
grep -E 'hash [0-9a-f]{16}|mask 0:' "$out/rust.log"

progress 1 "wasm build"
w=0
pnpm build:wasm > "$out/wasm.log" 2>&1 || w=1
[ $w = 0 ] || status=1
echo "wasm build: exit $w"

progress 2 "ts debug view"
node --test --experimental-strip-types test/debug-view-core.test.ts > "$out/ts.log" 2>&1 || status=1
echo "ts debug view: $(summary "$out/ts.log")"

if [ "${1:-}" = "--full" ]; then
  progress 3 "rust full suite"
  (cd core && cargo test --release) > "$out/rust-full.log" 2>&1 || status=1
  echo "rust full: $(grep -cE 'test result: ok' "$out/rust-full.log") binaries ok, $(grep -cE 'test result: FAILED' "$out/rust-full.log") failed"
  grep -E '^test .* FAILED' "$out/rust-full.log" | head -20
  progress 4 "pnpm test"
  pnpm test > "$out/ts-full.log" 2>&1 || status=1
  echo "pnpm test: $(summary "$out/ts-full.log")"
  grep -aE '^not ok|✖' "$out/ts-full.log" | head -20
fi
exit $status
