#!/usr/bin/env bash
# Plan 025, phase 25.3a: orbital speeds. The movement clamp now measures from each island's mean
# velocity, and CMD_SET_MAX_SPEED sets it (ABI 46). Runs the clamp's own tests, every core test that
# asserts on the clamp or replicates the solve, the probe's above-the-limit shots, the committed
# recordings' hashes (energy_scan exits non-zero if one moved) and the host's ABI and package tests.
# Logs in artifacts/25-3a/ (local).
set -u
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/25-3a
mkdir -p "$dir"
fixtures=$(ls test/fixtures/*.rcrd | tr '\n' ' ')
tests="--test orbital_speed --test guards --test commands --test energy --test energy_monitor --test stability_guard --test world_save --test threads --test collide_scenes --test planet --test flutter --test water_drag --test mechanism --test ledger --test dock --test stack --test ground --test midpoint --test plane_flight --test raft --test probe"
steps=(build-wasm typecheck rust-tests probe-above-limit ts-tests energy-scan)
cmds=(
  "pnpm build:wasm"
  "pnpm typecheck"
  "cd core && cargo test --release $tests"
  "cd core && cargo test --release --test probe above_the_limit -- --ignored --nocapture"
  "node --test test/recording.test.ts test/replay3d.test.ts test/landing.test.ts test/world-save.test.ts test/package.test.ts test/package-version.test.ts"
  "cargo build --release -p beam-core --example energy_scan && target/release/examples/energy_scan $fixtures"
)
keep='(: steps|flags [1-9]|DIFFERS|test result|^# (pass|fail)|ℹ (pass|fail)|not ok|panicked|^error|Passes|Clamps)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "$dir/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/25-3a/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | grep -v '"type":"progress"' | sed 's/^/  /' | head -40
done
exit $fail
