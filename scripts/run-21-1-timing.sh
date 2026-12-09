#!/usr/bin/env bash
# Plan 021, phase 21.1: rerun the two timing budgets that missed under load in the full run.
set -u
cd "$(dirname "$0")/.."
steps=(debug-page estimate)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if node --test "test/$name.test.ts" > "artifacts/21-1/timing-$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/21-1/timing-$name.log)"; fail=1; fi
done
exit $fail
