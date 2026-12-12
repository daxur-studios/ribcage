#!/usr/bin/env bash
# Plan 025, phase 25.2: the self-collision checks behind Plan 016's 16.2 (L3 seams at rest, L4 partial
# break, L5 crush) and 16.4 (the guard's L1/L2 scenes and fold sweep), plus the render-origin test,
# on today's tree. Functional, so queue it --parallel. Logs in artifacts/25-2/ (local).
set -u
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/25-2
mkdir -p "$dir"
steps=(render-origin seam-l4-l5 l3 guard)
cmds=(
  "node --test test/render-origin.test.ts"
  "node --test test/self-collision-seam.test.ts"
  "node --test test/self-collision-l3.test.ts"
  "node --test test/self-collision-guard.test.ts"
)
keep='^(# (pass|fail)|ℹ (pass|fail)|not ok|ok |.*\[16\.[0-9]\]|.*drawn error|.*L[345]|error)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "$dir/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/25-2/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | grep -v '"type":"progress"' | sed 's/^/  /' | head -40
done
exit $fail
