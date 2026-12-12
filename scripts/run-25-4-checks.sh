#!/usr/bin/env bash
# Plan 025, phase 25.4: packing for rails (ABI 47). Runs the pack tests, the suites of every changed
# core file (the island skip, the contact search, sleep, park, estimate, save, commands), every test
# that pins a recording's ABI byte (the fixtures were re-stamped 45 -> 47), the committed recordings'
# hashes (energy_scan exits non-zero if one moved) and the host's ABI and package tests.
# Logs in artifacts/25-4/ (local).
set -u
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/25-4
mkdir -p "$dir"
fixtures=$(ls test/fixtures/*.rcrd | tr '\n' ' ')
tests="--test pack --test teleport --test teleport_matrix --test flight_g6 --test ground_shift --test self_l6 --test parked --test sleep --test collide --test craft_contact --test contact_search --test collide_scenes --test estimate --test world_save --test commands --test guards --test threads --test event_bytes --test ffi --test orbital_speed"
steps=(build-wasm typecheck rust-tests ts-tests energy-scan)
cmds=(
  "pnpm build:wasm"
  "pnpm typecheck"
  "cd core && cargo test --release $tests"
  "node --test test/pack.test.ts test/recording.test.ts test/world-save.test.ts test/package.test.ts test/package-version.test.ts test/teleport.test.ts test/self-collision-l6.test.ts test/ground-shift.test.ts test/event-bytes.test.ts test/craft-contact.test.ts"
  "cargo build --release -p beam-core --example energy_scan && target/release/examples/energy_scan $fixtures"
)
keep='(: steps|flags [1-9]|DIFFERS|test result|^# (pass|fail)|ℹ (pass|fail)|not ok|panicked|^error)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "$dir/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/25-4/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | grep -v '"type":"progress"' | sed 's/^/  /' | head -40
done
exit $fail
