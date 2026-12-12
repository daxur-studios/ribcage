#!/usr/bin/env bash
# Reruns the browser files that failed on harness errors in the 23.3 full run.
cd "$(dirname "$0")/.."
mkdir -p artifacts/23-3
files=(test/pages-scale-browser.test.ts test/pages-scale-browser-2.test.ts test/pages-scale-browser-3.test.ts test/site.test.ts)
n=0; rc=0
for f in "${files[@]}"; do
  echo "{\"type\":\"progress\",\"done\":$n,\"total\":${#files[@]},\"unit\":\"steps\",\"message\":\"steps: $f\"}"
  log="artifacts/23-3/recheck-$(basename "$f" .ts).log"
  if node --experimental-strip-types --test "$f" > "$log" 2>&1; then echo "$f: ok"; else echo "$f: FAILED ($log)"; rc=1; fi
  n=$((n+1))
done
exit $rc
