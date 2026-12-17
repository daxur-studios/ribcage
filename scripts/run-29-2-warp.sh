#!/usr/bin/env bash
# Purpose: Plan 029, phase 29.2: builds, typechecks and runs the warp tests: the page's new warp
# (test/warp-page.test.ts: cap from measured cost, policy, status line, Max on three scenes and the page),
# the catch-up hash test (test/physics-warp.test.ts) and the craft page tests that pin recorded hashes
# (test/craft-scenes.test.ts, test/craft-page.test.ts, test/browser.test.ts).
# Value: proves the warp changes how many steps run per frame and nothing else, and that the page
# says why it is limited.
# Usage: start it directly, not queued: bash scripts/run-29-2-warp.sh. It queues each group only after
# the last returns: functional groups in shared slots, the timing test exclusively. Logs go to
# artifacts/29-2/ (local).
set -u
cd "$(dirname "$0")/.."
dir=artifacts/29-2
mkdir -p "$dir"
steps=(build typecheck hash-tests warp-page)
[ $# -gt 0 ] && steps=("$@")

mode_of() {
  case $1 in
    warp-page) echo "--exclusive" ;;
    typecheck) echo "--parallel --short" ;;
    *) echo "--parallel" ;;
  esac
}
cmd_of() {
  case $1 in
    build) echo "pnpm build:web" ;;
    typecheck) echo "pnpm typecheck" ;;
    hash-tests) echo "node --test test/physics-warp.test.ts test/browser.test.ts test/craft-scenes.test.ts test/craft-page.test.ts" ;;
    warp-page) echo "node --test test/warp-page.test.ts" ;;
  esac
}

keep='^(  cap|  rover|  plane|  rocket|# (pass|fail)|ℹ (pass|fail)|not ok|error)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  printf '%s\n' "$(cmd_of "$name")" > "$dir/$name.cmd.sh"
  t0=$SECONDS
  # shellcheck disable=SC2086
  ae queue run $(mode_of "$name") --label "ribcage 29.2 $name" -- bash "$dir/$name.cmd.sh" > "$dir/$name.log" 2>&1
  code=$?
  if [ $code -eq 0 ]; then echo "$name: ok ($((SECONDS - t0)) s)"; else echo "$name: FAILED, exit $code ($dir/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | grep -v '"type":"progress"' | sed 's/^/  /' | head -40
  if [ $code -ne 0 ] && { [ $code -eq 3 ] || [ "$name" = build ]; }; then echo "stopping after $name"; break; fi
done
echo "{\"type\":\"progress\",\"done\":${#steps[@]},\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: done\"}"
exit $fail
