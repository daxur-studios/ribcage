#!/usr/bin/env bash
# Plan 028, phase 28.9 checks: the blast scene. The tape step runs it in WebAssembly, checks what it
# shows (a robot limb torn off, the human hurt, the cat on its paws and unhurt, areas and speeds
# against crates) and saves it as a recording (test/character-blast.test.ts); the native step
# replays it on 1, 2 and 8 threads against its WebAssembly hash (the ignored replay test of
# core/tests/planet_threads.rs). Then the tests of the changed files and of their users: the
# segment flag (segment, blast), the cat, the scenes, the entry, and the Characters page, which now
# has the blast scene. Functional, not timed: a shared queue slot is enough.
# Logs and tapes in artifacts/28-9/ (local).
set -u
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/28-9
mkdir -p "$dir/tapes"
rm -f "$dir"/tapes/*.rcrd
export RC_TAPE_DIR=$dir/tapes
steps=(typecheck wasm-build blast-tape native-replay rust-tests ts-tests page)
cmds=(
  "pnpm typecheck"
  "pnpm build:wasm"
  "node --test test/character-blast.test.ts"
  "cd core && cargo test --release --test planet_threads r9_every_saved_planet_tape -- --ignored --nocapture"
  "cd core && cargo test --release --test blast --test segment --test character_cat --test damage"
  "RC_TAPE_DIR= node --test test/segment.test.ts test/blast-threads.test.ts test/character-scenes.test.ts test/character.test.ts test/crowd.test.ts test/index.test.ts test/package-version.test.ts"
  "pnpm build:web && node --test test/characters-page.test.ts"
)
keep='^(28\.9|22\.4|R9|blast:|# (pass|fail|skip)|ℹ (pass|fail|skipped)|test result|not ok)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "$dir/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/28-9/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | sed 's/^/  /'
done
exit $fail
