#!/usr/bin/env bash
# Plan 025, phase 25.3 (Plan 013's 13.7): the energy monitor, the guard list and E7 (the structural
# damping pass's share of a step). Fresh recordings (B1 = the 7.11 scenes, B3) so they carry the
# default damping commands; the native rows read the pass's own timer (profile "damp"), the
# WebAssembly row is an A/B with the damping commands dropped. Timing, so queue it --exclusive.
# Logs and recordings in artifacts/25-3/ (local).
set -u
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/25-3
mkdir -p "$dir/rec"
fixtures=$(ls test/fixtures/*.rcrd | tr '\n' ' ')
b1="$dir/rec/climb.rcrd $dir/rec/hopper-rock.rcrd $dir/rec/hopper-sand.rcrd $dir/rec/rover-mud.rcrd $dir/rec/rover-rock.rcrd"
b3="$dir/rec/b3.rcrd"
bench="target/release/examples/m8_bench --from 70 --runs 5 --profile"
tests="--test energy_monitor --test energy --test structural_damping --test stability_guard --test world_save --test threads --test commands --test guards"
steps=(build-wasm typecheck rust-tests ts-tests rec-b1 rec-b3 examples energy-scan e7-native-b1 e7-native-b3 e7-native-b1-collide e7-wasm)
cmds=(
  "pnpm build:wasm"
  "pnpm typecheck"
  "cd core && cargo test --release $tests -- --include-ignored"
  "node --test test/ring-wing.test.ts test/stability-towers.test.ts test/recording.test.ts test/replay3d.test.ts test/world-save.test.ts"
  "node --experimental-strip-types scripts/m7-recordings.mjs $dir/rec"
  "node --experimental-strip-types scripts/m8-recordings.mjs $dir/rec"
  "cargo build --release -p beam-core --example m8_bench --example energy_scan"
  "target/release/examples/energy_scan $fixtures $b1 $b3"
  "$bench --threads 1 $b1"
  "$bench --threads 1 $b3 && $bench --threads 4 $b3"
  "$bench --threads 1 --collide $b1"
  "node --experimental-strip-types scripts/damp-cost-wasm.mjs 5 70 $b1 $b3"
)
keep='(: steps|flags [1-9]|DIFFERS|  step |profile ms|median ms|^(climb|hopper|rover|b3) |difference|test result|^# (pass|fail)|ℹ (pass|fail)|not ok|panicked|^error)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "$dir/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/25-3/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | grep -v '"type":"progress"' | sed 's/^/  /' | head -40
done
exit $fail
