#!/usr/bin/env bash
# Phase 17.6 recheck (plan 017): the debug-page and site test files alone, to see whether the
# suite's hopper timeout, debug view cost and s2-16 timeout were load-only.
# Run: daxur queue run --label "ribcage 17.6 recheck" --parallel -- sh scripts/run-17-6-recheck.sh
set -u
cd "$(dirname "$0")/.."
out=artifacts/suite-17-6
mkdir -p "$out"
status=0
progress() { echo "{\"type\":\"progress\",\"done\":$1,\"total\":2,\"unit\":\"steps\",\"message\":\"steps: $2\"}"; }
pnpm build:web > "$out/recheck-build.log" 2>&1 || { echo "build:web failed"; exit 1; }
for f in debug-page site; do
  [ "$f" = debug-page ] && progress 0 "$f" || progress 1 "$f"
  node scripts/run-ts-tests.mjs "test/$f.test.ts" > "$out/recheck-$f.log" 2>&1 || status=1
  echo "$f: $(grep -aE '^(# |ℹ )?(pass|fail) [0-9]+' "$out/recheck-$f.log" | tr '\n' ' ') $(grep -aE '^\s*not ok|✖' "$out/recheck-$f.log" | head -8 | tr '\n' ';')"
done
progress 2 done
exit $status
