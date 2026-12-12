#!/usr/bin/env bash
# Plan 021, phase 21.7: typecheck, build the site, record the narrated Rockets demo (local Kokoro)
# on the craft page, and check the clip has a non-silent audio stream. Full logs in artifacts/21-7-video/.
# Needs STOP_MOTION_CLI and STOP_MOTION_LIB (the stop-motion-ui checkout) for the video.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/21-7-video artifacts/videos/rockets
: "${STOP_MOTION_CLI:?set STOP_MOTION_CLI to the stop-motion-ui bin}"; export STOP_MOTION_CLI
: "${STOP_MOTION_LIB:?set STOP_MOTION_LIB to its lib/index.mjs}"; export STOP_MOTION_LIB
audio_check='clip=$(ls -t artifacts/videos/rockets/run-*/demo.mp4 | head -1) && echo "clip: $(pwd)/$clip" &&
  ffprobe -v error -show_entries stream=codec_type,codec_name:format=duration -of default=nw=1 "$clip" &&
  ffprobe -v error -select_streams a -show_entries stream=codec_type -of csv=p=0 "$clip" | grep -q audio &&
  ffmpeg -hide_banner -i "$clip" -af volumedetect -vn -f null - 2>&1 | grep -E "mean_volume|max_volume" | tee /dev/stderr | grep -vq "mean_volume: -91"'
steps=(typecheck video audio)
cmds=(
  "pnpm typecheck"
  "node scripts/build-web.mjs && node scripts/explainers/run.mjs rockets --skip-build"
  "$audio_check"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/21-7-video/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/21-7-video/$name.log)"; fail=1; fi
done
grep -h -E "as the test pins|^framing |^frames" artifacts/21-7-video/video.log
exit $fail
