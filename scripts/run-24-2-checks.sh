#!/usr/bin/env bash
# Plan 024 phase 24.2: the TypeScript gate (no core change, so no cargo run), one step after another. Full output goes to
# artifacts/hooks/ (local, gitignored); stdout gets one progress line as each step starts and one
# summary line as it ends.
cd "$(dirname "$0")/.."
mkdir -p artifacts/hooks
out=$PWD/artifacts/hooks/24-2
total=2; done=0
run() { # name, command...
  name=$1; shift
  echo "{\"type\":\"progress\",\"done\":$done,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  start=$SECONDS
  "$@" > "$out.$name.log" 2>&1
  code=$?
  done=$((done + 1))
  echo "$name exit $code in $((SECONDS - start)) s: $(grep -E '^test result|^# (pass|fail) ' "$out.$name.log" | awk '/FAILED|fail [1-9]/{bad++} END{print NR" result lines, "bad+0" failing"}')"
}
run typecheck pnpm typecheck
run pnpm-test pnpm test
