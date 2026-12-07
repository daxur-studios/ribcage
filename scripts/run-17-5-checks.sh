#!/usr/bin/env bash
# Phase 17.5 checks (plan 017): build the page, the pure unit tests of the Flight scenes, the headless
# browser test (every new scene ends on its hash with no errors), and the existing craft page test.
# Full output goes to artifacts/flight-17-5/; one summary line per step goes to stdout.
set -u
cd "$(dirname "$0")/.."
out=artifacts/flight-17-5
mkdir -p "$out"
status=0
total=4
progress() { echo "{\"type\":\"progress\",\"done\":$1,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $2\"}"; }
summary() { grep -aE '^(# |ℹ )(pass|fail) [0-9]+$' "$1" | tr '\n' ' '; }

progress 0 "build web"
node scripts/build-web.mjs > "$out/build.log" 2>&1 || status=1
echo "build web: done"

progress 1 "flight page unit test"
node --test --experimental-strip-types test/flight-page.test.ts > "$out/unit.log" 2>&1 || status=1
echo "unit: $(summary "$out/unit.log")"
grep -aE '^not ok' "$out/unit.log" | head -10

progress 2 "flight browser test"
node --test --experimental-strip-types test/flight-browser.test.ts > "$out/browser.log" 2>&1 || status=1
echo "browser: $(summary "$out/browser.log")"
grep -aE '^(not )?ok ' "$out/browser.log" | head -20
grep -aE 'expected|actual|Error' "$out/browser.log" | head -20

progress 3 "craft page test"
node --test --experimental-strip-types test/craft-page.test.ts > "$out/craft.log" 2>&1 || status=1
echo "craft page: $(summary "$out/craft.log")"
grep -aE '^not ok' "$out/craft.log" | head -10
progress 4 "done"
exit $status
