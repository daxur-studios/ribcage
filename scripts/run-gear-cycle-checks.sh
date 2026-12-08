#!/usr/bin/env bash
# Plan 017, G3: the gear-cycle circuit in four variants (scripts/gear-cycle-probe.mjs), one after another,
# then the runway flight test with its committed recording unchanged (the trim is off in FLIGHT).
# Full output goes to artifacts/gear-cycle/; one summary line per step goes to stdout.
set -u
cd "$(dirname "$0")/.."
out=artifacts/gear-cycle
mkdir -p "$out"
total=5
progress() { echo "{\"type\":\"progress\",\"done\":$1,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $2\"}"; }
for k in 0 1 2 3; do
  progress "$k" "variant $k"
  node --experimental-strip-types scripts/gear-cycle-probe.mjs "$k" "$out" > "$out/variant-$k.out" 2> "$out/variant-$k.log" || echo "variant $k: failed, see $out/variant-$k.log"
  cat "$out/variant-$k.out"
done
progress 4 "runway flight test"
node --test --experimental-strip-types test/runway-flight.test.ts > "$out/runway-flight.log" 2>&1
echo "runway flight test: $(grep -aE '^(# |ℹ )(pass|fail) [0-9]+$' "$out/runway-flight.log" | tr '\n' ' ')"
progress 5 "done"
