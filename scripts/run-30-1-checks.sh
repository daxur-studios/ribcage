#!/usr/bin/env bash
# Plan 030, phase 30.1 checks: the surface-load tests; the ground tests the stamp path and the
# planet tangent refactor touch; the save, wire and ABI tests (ABI 53); every Rust test that
# replays a committed recording to its hash (the ground pass is a new step stage); clippy; then
# wasm, package, typecheck and the TypeScript files that pin the ABI or replay recordings.
# Full logs in artifacts/30-1/.
set -u
cd "$(dirname "$0")/.."
mkdir -p artifacts/30-1
steps=(surface-load ground save-wire replays clippy build-web package typecheck ts)
cmds=(
  "cargo test --release -p beam-core --test surface_load"
  "cargo test --release -p beam-core --test deform --test planet_ground --test terrain --test ground --test planet --test sleep --test parked"
  "cargo test --release -p beam-core --lib && cargo test --release -p beam-core --test world_save --test ffi --test event_bytes --test pack"
  "cargo test --release -p beam-core --test ground_shift --test teleport --test teleport_matrix --test flight_g6 --test self_l6 --test collide_scenes --test mech_scenes --test plane_flight --test planet_drive --test raft --test seam_dump --test structural_damping --test threads --test planet_threads"
  "cargo clippy --release -p beam-core --all-targets -- -D warnings"
  "pnpm build:web"
  "pnpm build:package && node --test test/package.test.ts test/package-version.test.ts"
  "pnpm typecheck"
  "node --test test/surface-load.test.ts test/recording.test.ts test/world-save.test.ts test/event-bytes.test.ts test/events.test.ts test/ground-shift.test.ts test/far-shift.test.ts test/teleport.test.ts test/teleport-k8.test.ts test/threads.test.ts test/aero-plate.test.ts test/self-collision-l6.test.ts test/ground-scenes.test.ts"
)
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "artifacts/30-1/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/30-1/$name.log)"; fail=1; fi
done
exit $fail
