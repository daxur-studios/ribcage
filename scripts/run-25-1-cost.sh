#!/usr/bin/env bash
# Plan 025, phase 25.1: B3 and the self-collision cost, measured, plus the C4 guard check after its
# baseline moved. Native rows replay the m8 recordings (median of 5, from step 70) on 4 and 1
# threads with the machine's busy share read before each; the browser row is the threads page
# harness. Timing, so queue it --exclusive. Logs and recordings in artifacts/25-1/ (local).
set -u
cd "$(dirname "$0")/.."
dir=$PWD/artifacts/25-1
mkdir -p "$dir/rec"
busy='node -e "const o=require(\"os\");const s=()=>o.cpus().reduce((a,c)=>[a[0]+c.times.idle,a[1]+Object.values(c.times).reduce((x,y)=>x+y,0)],[0,0]);const a=s();setTimeout(()=>{const b=s();console.log(\"cpu_busy_pct \"+(100*(1-(b[0]-a[0])/(b[1]-a[1]))).toFixed(1))},1000)"'
recs="$dir/rec/b3.rcrd $dir/rec/b3-self-on.rcrd $dir/rec/b3-self-one.rcrd $dir/rec/b16-self-on.rcrd"
bench="target/release/examples/m8_bench --from 70 --runs 5"
steps=(build-web c4-guard recordings bench-build native-4 native-1 browser)
cmds=(
  "pnpm build:web"
  "node --test --test-name-pattern=C4 test/site.test.ts"
  "node --experimental-strip-types scripts/m8-recordings.mjs $dir/rec"
  "cargo build --release -p beam-core --example m8_bench"
  "$busy && $bench --threads 4 $recs && $busy"
  "$busy && $bench --threads 1 $recs && $busy"
  "$busy && node --test test/threads-browser.test.ts && $busy"
)
keep='^(cpu_busy|run |b3|b16|  +median|.*median ms|B3 |# (pass|fail)|ℹ (pass|fail)|not ok|error)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  if bash -c "${cmds[$i]}" > "$dir/$name.log" 2>&1; then echo "$name: ok"; else echo "$name: FAILED (artifacts/25-1/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | grep -v '"type":"progress"' | sed 's/^/  /' | head -40
done
exit $fail
