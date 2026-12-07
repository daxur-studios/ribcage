#!/usr/bin/env bash
# Phase 26.4 checks (plan 026): the site build, the page list test, the Debug page's headless test
# (hash match with every category on, browser cost), the Craft page test, then the narrated video
# and its audio checks. Needs STOP_MOTION_CLI and STOP_MOTION_LIB for the video.
# Full output goes to artifacts/debug-view/; one summary line per step goes to stdout.
set -u
cd "$(dirname "$0")/.."
out=artifacts/debug-view
mkdir -p "$out"
status=0
total=7
progress() { echo "{\"type\":\"progress\",\"done\":$1,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $2\"}"; }
summary() { grep -aE '(pass|fail) [0-9]+$' "$1" | tail -2 | tr '\n' ' '; }

progress 0 "build web"
node scripts/build-web.mjs > "$out/build.log" 2>&1 || status=1
echo "build web: exit $?"

progress 1 "debug page test"
node --test --experimental-strip-types test/debug-page.test.ts > "$out/page.log" 2>&1 || status=1
echo "debug page: $(summary "$out/page.log")"
grep -aE 'debug page |debug cost' "$out/page.log"
grep -aE '^not ok' "$out/page.log" | head -10

progress 2 "craft page test"
node --test --experimental-strip-types test/craft-page.test.ts > "$out/craft.log" 2>&1 || status=1
echo "craft page: $(summary "$out/craft.log")"
grep -aE '^not ok' "$out/craft.log" | head -10

progress 3 "site test"
node --test --experimental-strip-types test/site.test.ts > "$out/site.log" 2>&1 || status=1
echo "site: $(summary "$out/site.log")"
grep -aE '^not ok' "$out/site.log" | head -10

progress 4 "narrated video"
v=0
node scripts/explainers/run.mjs debugview --skip-build > "$out/video.log" 2>&1 || v=1
[ $v = 0 ] || status=1
echo "video: exit $v"
grep -aE "^frames" "$out/video.log"

mp4=$(ls -t artifacts/videos/debug-view/run-*/demo.mp4 2>/dev/null | head -1)
progress 5 "audio stream"
if [ -n "$mp4" ]; then
  echo "video file: $mp4"
  a=$(ffprobe -v error -select_streams a -show_entries stream=codec_name -of csv=p=0 "$mp4" 2>&1)
  [ -n "$a" ] || status=1
  echo "audio stream: ${a:-none}"
  progress 6 "volume"
  ffmpeg -hide_banner -i "$mp4" -vn -af volumedetect -f null - > "$out/volume.log" 2>&1
  grep -aE 'mean_volume|max_volume' "$out/volume.log"
  grep -aq 'max_volume: -91' "$out/volume.log" && { echo "audio is silent"; status=1; }
else
  echo "no video file"; status=1
fi
exit $status
