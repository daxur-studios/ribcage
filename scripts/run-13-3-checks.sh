#!/usr/bin/env bash
# Plan 013 phase 13.3: runs the checks one after the other, never at the same time, and
# prints a summary at the end. Output goes to artifacts/stability/ (local, gitignored).
cd "$(dirname "$0")/.."
mkdir -p artifacts/stability
out=$PWD/artifacts/stability/13-3-checks
: > "$out.summary"
run() { # name, command...
  name=$1; shift
  "$@" > "$out.$name.log" 2>&1
  echo "$name exit $?" >> "$out.summary"
}
(cd core && run cargo-test cargo test --no-fail-fast)
(cd core && run guard-release cargo test --release --test stability_guard -- --nocapture)
run typecheck pnpm typecheck
cat "$out.summary"
