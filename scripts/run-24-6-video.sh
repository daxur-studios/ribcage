#!/usr/bin/env bash
# Plan 024, phase 24.6: build the site and the package, run the Events page tests (typecheck, the
# headless page test, the site test), then record the narrated Events demo (local Kokoro) and
# check its audio. Full logs in artifacts/24-6/.
# Needs STOP_MOTION_CLI and STOP_MOTION_LIB (the stop-motion-ui checkout) for the video.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/24-6 artifacts/videos/events
export STOP_MOTION_CLI="${STOP_MOTION_CLI:-D:/code/stop-motion-ui/bin/stop-motion-ui.mjs}"
export STOP_MOTION_LIB="${STOP_MOTION_LIB:-file:///D:/code/stop-motion-ui/lib/index.mjs}"
steps=(build-package build-web typecheck events-test site-test video audio)
cmds=(
  "node scripts/build-package.mjs"
  "node scripts/build-web.mjs"
  "pnpm typecheck"
  "node scripts/build-web.mjs && node --test test/events-browser.test.ts"
  "node scripts/build-web.mjs && node --test test/site.test.ts"
  "node scripts/build-web.mjs && node scripts/explainers/run.mjs events --skip-build"
  "bash scripts/run-24-6-audio.sh"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/24-6/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/24-6/$name.log)"; fail=1; fi
done
exit $fail
