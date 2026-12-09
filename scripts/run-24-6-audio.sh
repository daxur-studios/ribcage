#!/usr/bin/env bash
# Plan 024, phase 24.6: print duration and audio levels of the newest Events demo clip; fail when
# it has no audio stream or the audio is silent.
set -eu
cd "$(dirname "$0")/.."
clip=$(ls -t artifacts/videos/events/run-*/demo.mp4 | head -1)
echo "clip: $(pwd)/$clip"
ffprobe -v error -show_entries stream=codec_type,codec_name:format=duration -of default=nw=1 "$clip"
ffprobe -v error -select_streams a -show_entries stream=codec_type -of csv=p=0 "$clip" | grep -q audio
ffmpeg -hide_banner -i "$clip" -af volumedetect -vn -f null - 2>&1 | grep -E "mean_volume|max_volume" | tee /dev/stderr | grep -vq "mean_volume: -91"
