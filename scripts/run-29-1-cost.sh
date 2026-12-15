#!/usr/bin/env bash
# Purpose: Plan 029, phase 29.1: the cost sweep. Builds, runs the catch-up hash test, records the
# scenes (scripts/warp-cost-recordings.ts), times one step natively on 1 and 4 threads
# (core/examples/m8_bench.rs, median of 5) and in WebAssembly in a headless browser with a pool of 4
# (scripts/scale-browser.mjs), and writes the table (scripts/warp-cost-table.ts).
# Value: each scene's warp ceiling in a 12 ms frame budget, from measured costs.
# Usage: start it directly, not queued: bash scripts/run-29-1-cost.sh. It queues each group only after
# the last returns: functional groups in shared slots, timings exclusively. Logs, recordings and the
# table go to artifacts/29-1/ (local).
set -u
cd "$(dirname "$0")/.."
dir=artifacts/29-1
mkdir -p "$dir/rcrd"
busy='node -e "const o=require(\"os\");const s=()=>o.cpus().reduce((a,c)=>[a[0]+c.times.idle,a[1]+Object.values(c.times).reduce((x,y)=>x+y,0)],[0,0]);const a=s();setTimeout(()=>{const b=s();console.log(\"cpu_busy_pct \"+(100*(1-(b[0]-a[0])/(b[1]-a[1]))).toFixed(1))},1000)"'
bench="target/release/examples/m8_bench --runs 5"
steps=(build typecheck hash-test recordings native-1 native-4 browser table)
# Named steps only, in this order, when given: bash scripts/run-29-1-cost.sh native-1 table
[ $# -gt 0 ] && steps=("$@")

# The queue mode and command of a step; the timing commands read the recordings' index, so they are
# made when their step starts.
mode_of() {
  case $1 in
    native-*|browser) echo "--exclusive" ;;
    typecheck) echo "--parallel --short" ;;
    table) echo "" ;;
    *) echo "--parallel" ;;
  esac
}
cmd_of() {
  case $1 in
    build) echo "pnpm build:web && cargo build --release -p beam-core --example m8_bench" ;;
    typecheck) echo "pnpm typecheck" ;;
    hash-test) echo "node --test test/physics-warp.test.ts test/browser.test.ts" ;;
    recordings) echo "node --experimental-strip-types scripts/warp-cost-recordings.ts $dir/rcrd" ;;
    native-1|native-4)
      local c="$busy"
      for p in $(node -e 'for (const e of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))) console.log(e.name + ":" + e.from)' "$dir/rcrd/index.json"); do
        c="$c && $bench --threads ${1#native-} --from ${p#*:} $dir/rcrd/${p%%:*}.rcrd"
      done
      echo "$c && $busy" ;;
    browser) echo "rm -f $dir/rows.jsonl && $busy && node --experimental-strip-types scripts/scale-browser.mjs $dir/rcrd all 5 4 && $busy" ;;
    table) echo "node --experimental-strip-types scripts/warp-cost-table.ts $dir" ;;
  esac
}

keep='^(cpu_busy|rover|plane|rocket|parked|large|giant|  +median|.*median ms|\{"name"|# (pass|fail)|ℹ (pass|fail)|not ok|error|\| )'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  cmd=$(cmd_of "$name")
  mode=$(mode_of "$name")
  t0=$SECONDS
  # The command goes to a file: the queue does not pass a quoted bash -c argument through intact.
  printf '%s\n' "$cmd" > "$dir/$name.cmd.sh"
  if [ -z "$mode" ]; then
    bash "$dir/$name.cmd.sh" > "$dir/$name.log" 2>&1
  else
    # shellcheck disable=SC2086
    ae queue run $mode --label "ribcage 29.1 $name" -- bash "$dir/$name.cmd.sh" > "$dir/$name.log" 2>&1
  fi
  code=$?
  if [ $code -eq 0 ]; then echo "$name: ok ($((SECONDS - t0)) s)"; else echo "$name: FAILED, exit $code ($dir/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | grep -v '"type":"progress"' | sed 's/^/  /' | head -40
  # A queue timeout (exit 3) or a missing build or recording leaves nothing for the later steps.
  if [ $code -ne 0 ] && { [ $code -eq 3 ] || [ "$name" = build ] || [ "$name" = recordings ]; }; then echo "stopping after $name"; break; fi
done
echo "{\"type\":\"progress\",\"done\":${#steps[@]},\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: done\"}"
exit $fail
