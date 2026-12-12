#!/usr/bin/env bash
# Plan 025, phase 25.6: typecheck, the Warp and Stability scene tests, build the site, record the three narrated shorts
# (Warp, the milestone 19 leftovers, and Stability) on the craft page with local Kokoro, and check each clip has a non-silent
# audio stream. Full logs in artifacts/25-6-video/. Needs STOP_MOTION_CLI and STOP_MOTION_LIB (a file:///
# URL on Windows) for the videos. Arguments name the steps to run (default: all), e.g. `build leftovers leftovers-audio`.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/25-6-video artifacts/videos/warp artifacts/videos/engine-leftovers artifacts/videos/stability
: "${STOP_MOTION_CLI:?set STOP_MOTION_CLI to the stop-motion-ui bin}"; export STOP_MOTION_CLI
: "${STOP_MOTION_LIB:?set STOP_MOTION_LIB to its lib/index.mjs}"; export STOP_MOTION_LIB
audio_check() {
  echo "clip=\$(ls -t artifacts/videos/$1/run-*/demo.mp4 | head -1) && echo \"clip: \$(pwd)/\$clip\" &&
  ffprobe -v error -show_entries stream=codec_type,codec_name:format=duration -of default=nw=1 \"\$clip\" &&
  ffprobe -v error -select_streams a -show_entries stream=codec_type -of csv=p=0 \"\$clip\" | grep -q audio &&
  ffmpeg -hide_banner -i \"\$clip\" -af volumedetect -vn -f null - 2>&1 | grep -E 'mean_volume|max_volume' | tee /dev/stderr | grep -vq 'mean_volume: -91'"
}
steps=(typecheck tests build warp warp-audio leftovers leftovers-audio stability stability-audio)
cmds=(
  "pnpm typecheck"
  "node --experimental-strip-types --test test/warp-scene.test.ts test/stability-scene.test.ts"
  "node scripts/build-web.mjs"
  "node scripts/explainers/run.mjs warp --skip-build"
  "$(audio_check warp)"
  "node scripts/explainers/run.mjs leftovers --skip-build"
  "$(audio_check engine-leftovers)"
  "node scripts/explainers/run.mjs stability --skip-build"
  "$(audio_check stability)"
)
want=" ${*:-${steps[*]}} "
total=0; for name in "${steps[@]}"; do [[ $want == *" $name "* ]] && total=$((total + 1)); done
fail=0; done_n=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  [[ $want == *" $name "* ]] || continue
  echo "{\"type\":\"progress\",\"done\":$done_n,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  done_n=$((done_n + 1))
  if bash -c "${cmds[$i]}" > "artifacts/25-6-video/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/25-6-video/$name.log)"; fail=1; fi
done
grep -h "clip:\|unpacked\|after the knock" artifacts/25-6-video/*.log | cut -c1-260
exit $fail
