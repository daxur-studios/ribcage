#!/usr/bin/env bash
# Plan 020 phase 20.7: R9 (one hash on 1, 2 and 8 threads, natively and in WebAssembly) and R10
# (planet mode's cost), one step after the other. Run it through the test queue with --exclusive:
# the cost steps are timed. Output goes to artifacts/planet-r9/ (local, gitignored); the summary
# lists each step's exit code, its wall time and its result lines.
#
# Progress: one {"type":"progress"} line per finished step on stdout, and a heartbeat every 10 s
# while the running step's log grows, so the queue ticket shows where the run is.
# Resume: `--resume` skips every step that passed in an earlier run (marked `<step>.ok`); without
# it every step runs and the marks are cleared.
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/planet-r9
mkdir -p "$dir"
export RC_TAPE_DIR=$dir
out=$dir/20-7-checks
total=8
if [ "$1" = "--resume" ]; then
  echo "resuming; marks: $(cd "$dir" && ls *.ok 2>/dev/null | tr '\n' ' ')" >> "$out.summary"
else
  : > "$out.summary"
  rm -f "$dir"/*.ok
fi
run() { # name, pattern of the lines to keep, command...
  name=$1; keep=$2; shift 2
  if [ -e "$dir/$name.ok" ]; then
    echo "$name skipped (passed earlier)" >> "$out.summary"
  else
    log=$out.$name.log
    : > "$log"
    ( last=0; while sleep 10; do s=$(wc -c < "$log"); [ "$s" != "$last" ] && echo '{"type":"heartbeat"}'; last=$s; done ) &
    beat=$!
    t0=$SECONDS
    "$@" > "$log" 2>&1
    code=$?
    kill $beat 2>/dev/null; wait $beat 2>/dev/null
    echo "$name exit $code ($((SECONDS - t0)) s)" >> "$out.summary"
    grep -E "$keep" "$log" | sed 's/^/  /' >> "$out.summary"
    [ $code = 0 ] && : > "$dir/$name.ok"
  fi
  n=$(grep -cE ' (exit|skipped)' "$out.summary")
  echo "{\"type\":\"progress\",\"done\":$n,\"total\":$total,\"unit\":\"steps\",\"message\":\"steps: $name\"}"
}
# The tape step writes the recordings the next two steps replay; if it reruns, so must they.
[ -e "$dir/tapes.ok" ] || rm -f "$dir/native-replay.ok" "$dir/wasm-replay.ok"
(cd core && run tapes '^(R9|tape|test result)' cargo test --release --no-fail-fast --test parked --test planet_drive --test planet_threads -- --nocapture)
(cd core && run native-replay '^(R9|test result)' cargo test --release --test planet_threads -- --ignored --nocapture)
run wasm-build 'error' pnpm build:wasm
run wasm-replay '(R9|^# (pass|fail|skipped)|^ℹ (pass|fail))' node --test test/planet-r9.test.ts
(cd core && run cost-4 '^R10' cargo run --release -p beam-core --example planet_cost -- --threads 4 --runs 5 ../artifacts/timing-m8/b3.rcrd)
(cd core && run cost-1 '^R10' cargo run --release -p beam-core --example planet_cost -- --threads 1 --runs 5 ../artifacts/timing-m8/b3.rcrd)
# The whole suite in release: the debug build took over 55 min (one binary alone 324 s).
(cd core && run cargo-test '^test result: FAILED|panicked' env -u RC_TAPE_DIR cargo test --release --no-fail-fast)
run typecheck 'error' pnpm typecheck
cat "$out.summary"
