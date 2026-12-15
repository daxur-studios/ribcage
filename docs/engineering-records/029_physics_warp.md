---
type: EngineeringRecord
title: Physics warp
description: Evidence and decisions for Plan 029 - step-cost ceilings per kind of craft, warp on the craft page, the host warp policy and burns on rails.
timestamp: 2026-12-12T18:00:00.000Z
plans: [/docs/plans/029_physics_warp.md]
tags: [milestone-25, warp, performance, rails]
---

# ER 029: Physics warp

Append-only. Newest section last.

## 2026-12-12 — Milestone added

- **[decision]** Added with the owner as milestone 25, weight 3, after milestone 17. Total weight goes from 126 to 129 and the overall score from 73% to 71%. Reason: the owner wants warp above 2× for long burns, with a ceiling that differs by situation. Nothing measured or allowed it.
- **[decision]**
  - Physics warp is more ordinary 1/60 s steps per frame, never a longer step, so a warped run hashes the same as 1×.
  - Situation caps (ground, thick air) are a host policy, because they only shape play.
  - A long burn in vacuum goes on rails as one rigid body.

## 2026-12-15 — 29.1 Cost sweep

- **[result]** The cost of one 1/60 s step, and how many steps fit a 12 ms budget in a 16.7 ms frame (`floor(12 / ms)`, `stepsInBudget` in `src/physics-warp.ts`). Median of 5 runs through the machine queue, exclusive; every replay ended on its recording's hash. Native is `m8_bench` on 1 and 4 threads; WebAssembly is the threads page in headless Chrome with a pool of 4 (the page's default here), timing the simulation worker's `steps` call.

| Scene | Nodes | Timed steps | Native, 1 thread: ms | Steps per 12 ms | Native, 4 threads: ms | Steps per 12 ms | WebAssembly, browser: ms | Steps per 12 ms |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| Rover on terrain | 116 | 240-480 | 0.635 | 18 | 0.644 | 18 | 0.727 | 16 |
| Plane in flight | 103 | 600-1200 | 2.052 | 5 | 1.737 | 6 | 1.978 | 6 |
| Rocket climbing in air | 147 | 240-720 | 2.481 | 4 | 2.362 | 5 | 2.866 | 4 |
| The same rocket in vacuum | 147 | 240-720 | 0.074 | 162 | 0.077 | 155 | 0.286 | 42 |
| Six parked craft, asleep | 608 | 3840-4440 | 0.621 | 19 | 0.587 | 20 | 0.908 | 13 |
| Large craft (S5 full) | 174 | 0-600 | 3.364 | 3 | 4.039 | 2 | 4.306 | 2 |
| Giant one-island craft (S8 at 16) | 1984 | 100-300 | 13.383 | 0 | 12.036 | 0 | 12.626 | 0 |

- **[result]** The scenes, built from the pages' own code and committed tapes (`src/warp-cost-scenes.ts`):
  - The rover is the craft page's Rover scene with sleeping on, driving.
  - The plane is the committed circuit tape, seconds 10 to 20 in cruise.
  - Both rockets are the page's "Tall rocket burn" at full throttle, timed from 4 s to the flame-out at 12 s: in vacuum as the page runs it (no air), in air with the air and its body stations on.
  - The parked craft are the planet tape's six craft, long after they sleep and before the first knock.
  - The large craft is milestone 12's full-scale catch tower holding its booster.
  - The giant craft is milestone 12's chain of 16 unit rovers, one island.
- **[result]** What sets the ceiling:
  - Air costs most. The same rocket takes 17 substeps in air and 4 in vacuum: 2.5 ms against 0.074 ms natively, a ceiling of 4 against 162. In the browser the vacuum rocket is 0.29 ms, four times native where other scenes are 1.1 to 1.5 times, so most of it looks like a fixed per-step cost of the worker path rather than physics: 42.
  - The plane in flight (20 substeps) fits 5 to 6. The rover fits 16 to 18. The six sleeping craft fit 13 to 20, a third of it the contact search.
  - The large craft fits 2 to 3. 58% of its step is contact search between the tower and the booster.
  - The giant craft does not fit one step in 12 ms (it fits the 16.7 ms frame). It is one island, so threads cannot share it.
  - Four threads barely help any scene. All but the parked craft (6 craft) and the large craft (2 islands) are one island.
  - The page's fixed cap of 8 steps per frame is below the measured ceiling for the rover, the vacuum rocket and the parked craft, and above it for the plane, the rocket in air, the large craft and the giant craft. 29.2 replaces the fixed 8.
- **[result]** Noise. The machine's busy share at the start of the timing steps was 41% to 62% and 8% to 12% at their end. The fastest and slowest of the 5 native runs differ by 4% to 44%. A ceiling at a boundary (the plane at 5 or 6) is within that noise.
- **[result]** The hash test, `test/physics-warp.test.ts` (about 100 s, reports progress), passes.
  - It drives every scene above through the page's catch-up into the simulation host's `frame` call, with five clocks:
    - 1×
    - 4×
    - 16× capped at 8
    - 100× with a cap of 100
    - 8× with jittered 8 to 34 ms frames and every fifth frame waiting on a pending call
  - Every run takes the same steps and refuses the same commands as 1×. Its hashes every 60 steps and its final hash equal those of 1×.
  - The plane also matches its tape's own checkpoints through the page's player (the parked tape has none).
  - The warped runs did warp: frames of 4, of the cap, of 100, and capped frames dropping their debt.
- **[decision]** The plan's "large craft (the 12.x scale craft)" is milestone 12's full-scale catch tower and booster (S5 "full", 174 nodes). "Large" could also mean many nodes, so milestone 12's one-island giant (S8 at 16 rovers, 1984 nodes) is timed as well.
- **[decision]** The page's catch-up arithmetic moved from `web/craft3d.ts` into `src/physics-warp.ts` (`catchUp`), with `stepsInBudget` and `FRAME_BUDGET_MS`. The test drives the page's own code; the page behaves as before.
- **[result]** Suites:
  - Builds: `pnpm build:web` and the release `m8_bench` example.
  - Checks: `pnpm typecheck`, `test/physics-warp.test.ts` and `test/browser.test.ts`. The last loads the craft page, whose frames run the moved catch-up; together 9 pass, 0 fail.
  - There is no core or ABI change, and no recording, fixture or hash moved.
- **[result]** To reproduce, start `bash scripts/run-29-1-cost.sh` directly. It queues each group, and output stays local in `artifacts/29-1/`. Its scenes are recorded by `scripts/warp-cost-recordings.ts` and its table is written by `scripts/warp-cost-table.ts`.
