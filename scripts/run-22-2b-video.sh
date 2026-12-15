#!/usr/bin/env bash
# Plan 022, phase 22.2b: build the site, dump the blast scenes' frames, record the narrated blast explainer with local Kokoro,
# and check the clip has a non-silent audio stream. Full logs in artifacts/22-2b-video/. Needs STOP_MOTION_CLI and
# STOP_MOTION_LIB (a file:/// URL on Windows) for the video. Arguments name the steps to run (default: all), e.g. `frames record audio`.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/22-2b-video artifacts/videos/explainers/blast
: "${STOP_MOTION_CLI:?set STOP_MOTION_CLI to the stop-motion-ui bin}"; export STOP_MOTION_CLI
: "${STOP_MOTION_LIB:?set STOP_MOTION_LIB to its lib/index.mjs}"; export STOP_MOTION_LIB
audio_check() {
  echo "clip=\$(ls -t artifacts/videos/$1/run-*/demo.mp4 | head -1) && echo \"clip: \$(pwd)/\$clip\" &&
  ffprobe -v error -show_entries stream=codec_type,codec_name:format=duration -of default=nw=1 \"\$clip\" &&
  ffprobe -v error -select_streams a -show_entries stream=codec_type -of csv=p=0 \"\$clip\" | grep -q audio &&
  ffmpeg -hide_banner -i \"\$clip\" -af volumedetect -vn -f null - 2>&1 | grep -E 'mean_volume|max_volume' | tee /dev/stderr | grep -vq 'mean_volume: -91'"
}
steps=(build frames record audio)
cmds=(
  "node scripts/build-web.mjs"
  "node --experimental-strip-types scripts/explainers/blast-frames.ts"
  "node scripts/explainers/run.mjs blast --skip-build"
  "$(audio_check explainers/blast)"
)
want=" ${*:-${steps[*]}} "
total=0; for name in "${steps[@]}"; do [[ $want == *" $name "* ]] && total=$((total + 1)); done
fail=0; done_n=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  [[ $want == *" $name "* ]] || continue
  echo "{\"type\":\"progress\",\"done\":$done_n,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  done_n=$((done_n + 1))
  if bash -c "${cmds[$i]}" > "artifacts/22-2b-video/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/22-2b-video/$name.log)"; fail=1; fi
done
grep -h "clip:\|tower \|lifetimes\|probes\|frames" artifacts/22-2b-video/*.log | cut -c1-400
exit $fail
