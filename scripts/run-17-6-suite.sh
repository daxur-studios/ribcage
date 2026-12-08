#!/usr/bin/env bash
# Phase 17.6 suite (plan 017): the Rust suite in release, the TypeScript typecheck and the TypeScript tests.
# Full output goes to artifacts/suite-17-6/<step>.log; one summary line per step goes to stdout.
# Run through the queue: daxur queue run --label "ribcage 17.6 suite" --parallel -- sh scripts/run-17-6-suite.sh
set -u
cd "$(dirname "$0")/.."
out=artifacts/suite-17-6
mkdir -p "$out"
status=0
total=3
progress() { echo "{\"type\":\"progress\",\"done\":$1,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $2\"}"; }

# Cargo prints one "test result:" line per test binary; sum them and list every FAILED test.
cargo_summary() {
  awk '/^test result:/ { for (i = 1; i <= NF; i++) { if ($i == "passed;") p += $(i-1); if ($i == "failed;") f += $(i-1) } }
       END { printf "passed %d, failed %d", p, f }' "$1"
  failed=$(grep -aE '\.\.\. FAILED$' "$1" | sed -e 's/ \.\.\. FAILED$//' -e 's/^test //' | tr '\n' ';')
  [ -n "$failed" ] && printf ' | failing: %s' "$failed"
  echo
}

# The TypeScript runners print pass/fail counts and "not ok" or FAIL rows; keep those.
ts_summary() {
  counts=$(grep -aE '^(# |ℹ )?(tests|pass|fail|passed|failed) [0-9]+' "$1" | tr '\n' ' ')
  failed=$(grep -aE '^\s*(not ok|FAIL)\b' "$1" | head -40 | sed -e 's/^\s*//' | tr '\n' ';')
  echo "${counts:-no count lines}${failed:+ | failing: $failed}"
}

progress 0 "cargo test --release"
cargo test --release --no-fail-fast > "$out/cargo-test.log" 2>&1 || status=1
echo "cargo test --release: $(cargo_summary "$out/cargo-test.log")"

progress 1 "pnpm typecheck"
pnpm typecheck > "$out/typecheck.log" 2>&1
tc_status=$?
[ "$tc_status" = 0 ] || status=1
if [ "$tc_status" = 0 ]; then
  echo "pnpm typecheck: clean (exit 0)"
else
  echo "pnpm typecheck: FAILED (exit $tc_status), $(grep -ac 'error TS' "$out/typecheck.log") errors: $(grep -a 'error TS' "$out/typecheck.log" | head -10 | cut -c1-160 | tr '\n' ';')"
fi

progress 2 "pnpm test"
pnpm test > "$out/ts-test.log" 2>&1
ts_status=$?
[ "$ts_status" = 0 ] || status=1
echo "pnpm test (exit $ts_status): $(ts_summary "$out/ts-test.log")"

progress 3 "done"
exit $status
