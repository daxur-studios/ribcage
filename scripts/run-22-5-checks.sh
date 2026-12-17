#!/usr/bin/env bash
# Plan 022, phase 22.5 checks (scoped, AGENTS.md "Which tests"): typecheck, the wasm and page builds,
# the effect unit tests (the new explosion effect and every effect that reads the frame input), the
# wall (every committed recording replayed to its hash with the frame input read each step, which now
# also reads the blast rows), the blast and tank scenes, then the timed groups alone: the explosion
# effect's scene costs, the whole layer's budget, and the plane page with its effects on (the page
# builds the blast meshes and reads the blast rows). Each group is queued only after the last returns.
# Full logs in artifacts/22-5/.
set -u
cd "$(dirname "$0")/.."
dir=artifacts/22-5
mkdir -p "$dir"
steps=(typecheck wasm-build web-build effects wall scenes timed page)
cmd_of() {
  case $1 in
    typecheck) echo "pnpm typecheck" ;;
    wasm-build) echo "pnpm build:wasm" ;;
    web-build) echo "pnpm build:web" ;;
    effects) echo "node --test test/effects-scan.test.ts test/debris.test.ts test/debris-select.test.ts test/dust.test.ts test/fx-rig.test.ts test/gap-particles.test.ts test/triggers.test.ts test/tear.test.ts test/tear-vessels.test.ts test/water-balls.test.ts test/seams.test.ts test/render-origin.test.ts test/craft-pairs.test.ts test/sim-host.test.ts" ;;
    wall) echo "node --test test/effects-wall.test.ts test/effects-wall-2.test.ts test/effects-wall-3.test.ts test/effects-wall-4.test.ts" ;;
    scenes) echo "node --test test/blast-scenes.test.ts test/tank-scenes.test.ts" ;;
    timed) echo "node --test --test-concurrency=1 test/explosion-effect.test.ts test/effects-all.test.ts" ;;
    page) echo "node --test --test-concurrency=1 test/plane-browser.test.ts test/effects-browser.test.ts" ;;
  esac
}
mode_of() {
  case $1 in
    typecheck) echo "--parallel --short" ;;
    timed | page) echo "--exclusive" ;;
    *) echo "--parallel" ;;
  esac
}
keep='^(# |  page effects|ℹ (pass|fail|skipped|cancelled)|not ok)'
fail=0
for i in "${!steps[@]}"; do
  name=${steps[$i]}
  echo "{\"type\":\"progress\",\"done\":$i,\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: $name\"}"
  printf '%s\n' "$(cmd_of "$name")" > "$dir/$name.cmd.sh"
  t0=$SECONDS
  # shellcheck disable=SC2046
  ae queue run $(mode_of "$name") --label "ribcage 22.5 $name" -- bash "$dir/$name.cmd.sh" > "$dir/$name.log" 2>&1
  code=$?
  if [ $code -eq 0 ]; then echo "$name: ok ($((SECONDS - t0)) s)"; else echo "$name: FAILED, exit $code ($dir/$name.log)"; fail=1; fi
  grep -E "$keep" "$dir/$name.log" | grep -v '"type":"progress"' | sed 's/^/  /' | head -30
  if [ $code -eq 3 ]; then echo "stopping: queue timeout or cancel"; break; fi
  if [ $code -ne 0 ] && { [ "$name" = typecheck ] || [ "$name" = wasm-build ] || [ "$name" = web-build ]; }; then echo "stopping after $name"; break; fi
done
echo "{\"type\":\"progress\",\"done\":${#steps[@]},\"total\":${#steps[@]},\"unit\":\"steps\",\"message\":\"steps: done\"}"
exit $fail
