#!/usr/bin/env bash
# Plan 025, phase 25.6: rerun the page tests the full run failed on (mud timed out, s4-16 hit a file lock), one file at
# a time. Full log in artifacts/25-6/page-rerun.log.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/25-6
echo '{"type":"progress","done":0,"total":1,"unit":"steps","message":"steps: page tests"}'
node --experimental-strip-types --test --test-concurrency=1 test/craft-scenes.test.ts test/pages-scale-browser.test.ts \
  test/pages-scale-browser-2.test.ts test/pages-scale-browser-3.test.ts > artifacts/25-6/page-rerun.log 2>&1
code=$?
grep -E "^not ok|^# (tests|pass|fail)" artifacts/25-6/page-rerun.log
exit $code
