#!/usr/bin/env bash
# Plan 024, phase 24.5: build pkg/ from the existing release wasm (no wasm rebuild) and run the
# packed-package consumer test and the version-rule test. Logs in artifacts/24-5/.
cd "$(dirname "$0")/.."
mkdir -p artifacts/24-5
echo '{"type":"progress","done":0,"total":2,"unit":"steps","message":"steps: build package"}'
node scripts/build-package.mjs > artifacts/24-5/build.log 2>&1; echo "build: exit $?"
echo '{"type":"progress","done":1,"total":2,"unit":"steps","message":"steps: package tests"}'
node --test test/package.test.ts test/package-version.test.ts > artifacts/24-5/tests.log 2>&1; r=$?
echo "tests: exit $r; $(grep -E '^# (pass|fail)' artifacts/24-5/tests.log | tr '\n' ' ')"
exit $r
