---
type: EngineeringRecord
title: UI cleanup and the growth video
description: Findings and decisions for the cleanup of the pages and the narrated video of how ribcage grew.
timestamp: 2026-11-26T12:00:00.000Z
plans: [/docs/plans/011_ui_cleanup_and_growth_video.md]
tags: [ui, navigation, craft-page, video, demo, milestone-10]
---

# ER 011: UI cleanup and the growth video

Entries start with the plan's phases (11.0 onward). The phases and checks C1 to C5 are in [Plan 011](/docs/plans/011_ui_cleanup_and_growth_video.md).

## 2026-11-26 (planning)

- **[decision]** **Planning only.** No page, script or engine file changed; the plan comes from a read-only survey of the six pages and the video folders (kept local).
- **[decision]** **Cleanup before video.** The craft page toolbar is crowded and overflows, so footage recorded now would show it.
- **[decision]** **One new page.** A home page that is also the milestone story; check pages are labelled and sit under a "Checks" entry, not in the main path.
- **[decision]** **Landscape 1280 x 800 for the video.** All main clips and recipes already use it; the vertical explainers are re-taken or dropped.
- **[decision]** **Weights.** Milestone 10 takes weight 4, taken as 2 from milestone 5 (16 to 14) and 2 from milestone 8 (12 to 10) so the total stays 100; overall progress reads 96% until milestone 10 is done. Reason: a milestone is added, the one case the roadmap allows re-balancing.
- **[finding]** **Open:** whether the pool-worker failure appears outside the built-in pane (the survey ran only there). Settled first in 11.4.
- **[finding]** **Video gaps from the survey:** no footage for milestones 0 to 2; the three milestone 5 clips are silent; the milestone 5, 6 and 8 wraps are one word per segment; the milestone 8 caption is stale (B3 is now met); the milestone 9 clip predates the face fixes and is quiet.
- **[verified]** Nothing run.

## 2026-11-27 (11.0, check script and baseline)

- **[decision]** **`test/site.test.ts` built; no page, script or hash changed.** It starts `scripts/serve.mjs` (what `pnpm serve` runs) on a spare port against the existing `dist/`, drives headless Chrome over the DevTools protocol (no new dependency) and keeps a screenshot per page and width in `artifacts/ui/` (local). It never builds or deletes `dist/`; it skips with a reason when there is no browser or no built page.
- **[decision]** **Contract for 11.1:** the bar is `<nav data-site-nav>` and its Home link goes to `/` or `/web/home.html`. C5 "engine number" means ms figures, hashes, substeps, backend and pool names, plan and phase labels, node and beam counts, airspeed, angle of attack, dynamic pressure and load factor seen in text that meets the first 1024 x 768 screen with every `<details>` closed. C4 is checked as "the seven hash-bearing browser tests are unchanged since commit 30d16ec"; they run unedited under `pnpm test`, this script only references them.
- **[decision]** **Baseline as expected failures.** The 30 failing checks are listed in `EXPECTED_FAIL` in the test and run as `todo`, each with the phase that fixes it. A phase deletes the lines it fixes, and from then on they are required. Home is skipped until 11.3 builds it (8 checks).
- **[verified]** Run on today's built pages (64 checks: 26 pass, 30 expected failures, 8 skipped, 0 unexpected failures). Baseline:

  | Check | Fails now | Pages and numbers | Fixed in |
  | --- | --- | --- | --- |
  | C1 links resolve | 0 | no page has a link, so the check holds with nothing to follow; `/` answers 200 | stays green as links appear |
  | C2 no dead ends | 12 of 12 | all six pages: no bar and 0 outgoing links | 11.1 (index), 11.2 (rest) |
  | C3 overflow | 4 of 12 | craft 1024: 57 px; craft 390: 691 px; index 390: 46 px; separation 390: 570 px (fixed 960 px picture). Terrain, threads and effects fit at both widths | 11.1 index, 11.7 craft, 11.8 separation |
  | C4 hashes | 0 of 7 | the seven hash-bearing browser tests are unchanged | stays green |
  | C5 titles | 14 of 18 | no `<h1>` on index, terrain, craft, separation (a and b fail on those four); engine terms in the first screen: effects 25, terrain 8, craft 8, threads 4, index 2, separation 2 (c fails on all six). Threads and effects have an `<h1>` and one sentence | 11.4 (index, terrain, craft), 11.7 (craft status), 11.8 (check pages) |

- **[finding]** The survey's "no links" and "craft overflows at 1024" are confirmed as numbers; the craft page also overflows at phone width by 691 px. Threads and effects do not overflow today; the first screen of effects is mostly engine terms (25).
- **[finding]** The headless run uses software GL, so pages print "WebGL 2" where the survey's real-GPU pane printed "WebGPU"; both count as engine terms. The pool question of 11.4 is untouched.
- **[verified]** `pnpm typecheck` clean. Screenshots: `artifacts/ui/<page>-1024.png` and `-390.png` for the six pages.

## 2026-11-27 (11.1, the bar and the stylesheet on the bridge editor)

- **[decision]** **`web/site.css` and `web/nav.ts` added; only the bridge editor uses them.** The stylesheet holds the palette, page frame, control bar, status line and the bar (`nav[data-site-nav]`) taken from what the pages paste; `.group` now wraps, which is what fixes the phone overflow. `writeNav(current)` puts the bar first in `<body>`: Home (`/`, answers 200 until 11.3), Bridge editor, Terrain, Craft lab, and a Checks menu (threads, effects, separation) with the current page marked. The editor keeps only `button.on` and its legend CSS, gains an `<h1>` and one sentence, and `scripts/build-web.mjs` copies `site.css` (`nav.js` comes from tsc). No engine, hash or other page changed.
- **[verified]** `test/site.test.ts`: 64 checks, 31 pass (was 26), 25 expected failures (was 30), 8 skipped, 0 unexpected. Fixed and now required: C2a and C2b index, C3 index at 390 (46 px over before, none now), C5a and C5b index; C5c index (engine terms in the first screen) stays for 11.4. `pnpm typecheck` clean. A headless run of the editor (bridge preset, Run) reached step 239 with no page error; the existing browser tests touch the craft page, not the editor, so none covers this page. Screenshots (local): `artifacts/ui/index-1024.png` and `index-390.png`.
- **[finding]** At 390 px the editor's hint text and the stress legend overlap in the canvas (both are absolutely placed, as before); not fixed here, no check covers it.

## 2026-11-27 (11.2, the bar and the stylesheet on terrain, craft, threads, effects and separation)

- **[decision]** Each of the five pages gets the same two additions: `<link rel="stylesheet" href="./site.css">` in the head and `import { writeNav } from "./nav.js"; writeNav("<page>")` as a module script placed **after** the page's own module. Their pasted palette, page frame, control bar and status rules are deleted where `site.css` has the same rule; page-only rules stay. Two page rules needed a change: craft's `#hint` gets `top:auto` (its `bottom:10px` would otherwise stretch the hint over the stage), and separation's `#stage` gets `flex:none` (its fixed 960 by 480 frame would otherwise grow to fill the flex body). Threads and effects keep their light-scheme media query. `scripts/build-web.mjs` needed no change: it already copies `site.css` (11.1) and `nav.js` comes from tsc. Titles, status lines, toolbars and page logic are unchanged.
- **[decision]** The bar script is placed after the page module, not before. With it before `craft3d.js`, the craft hop test failed in its first run (no hash printed in 5 attempts); with it after, that run passed. The order was then kept on all five pages for consistency. The change is a page-load ordering only; no engine code or hash changed.
- **[verified]** `pnpm typecheck` clean. `node --test test/site.test.ts`: 64 checks, 41 pass (was 31), 15 expected failures (was 25), 8 skipped, 0 unexpected. Fixed and now required: C2a and C2b for terrain, craft, threads, effects and separation. Still listed: C3 separation 390 (fails, 11.8) and C5 on the five pages (11.4 and 11.8). C3 craft 1024 now passes as a listed todo; it stays listed because the plan leaves that check to 11.7.
- **[finding]** The existing browser tests are timing-sensitive on this machine and the failures moved between runs. The craft hop test failed on one run and passed on the next (with the script order above); the plane's circuit and hard pull, the collision scenes, the raft in the ground-water test and the threads test each failed on some runs and passed on others, with the same "no hash printed within 25 s" or thread-check message. The raft test also failed against the original HEAD `craft.html`, run on the same tree at the same time, so that failure is the environment, not this phase. Foreground results by file: effects, threads, separation and collision passed in full on a run; the craft file (hop) passed on its rerun; the plane file failed one of its two tests on each of two runs, the other test alternating; the ground-water file's raft test failed on two runs and also on the original page.
- **[not checked]** The threads and effects pages in a light operating-system colour scheme (the bar stays dark while the page goes light; headless runs are dark). Width 390 for the five pages, which is 11.7 and 11.8 work. Firefox and Safari.
- **[verified]** Screenshots at 1024 px: `artifacts/ui/<page>-1024.png` for terrain, craft, threads, effects and separation.

## 2026-11-27 (11.3, the home page)

- **[decision]** **`web/home.html` built and `/` lands on it.** A title, one sentence, three big doors (Bridge editor, Terrain, Craft lab) and ten milestone cards (0 to 9), each with a one-sentence outcome in plain words and a link: milestones 0 to 2 the bridge editor, 3 terrain, 4 to 9 the craft page by `?scene=` (hop, rover, plane, raft, collide, pull), the scene's name also written on the card because the picker that reads the address comes in 11.6. No plan or phase numbers or engine terms on the page. `scripts/serve.mjs` redirects `/` to `/web/home.html` (was the editor); `scripts/build-web.mjs` copies the page; the bar's Home link is now `./home.html` (was `/`), so it also works on a server with no redirect. The editor keeps `/web/index.html`.
- **[verified]** `pnpm typecheck` clean. `node --test test/site.test.ts`: 64 checks, 49 pass (was 41), 15 expected failures (unchanged), 0 fail, 0 skipped. The eight home checks (C1b, C2a, C2b, C3 at 1024 and 390, C5a to C5c) now run and pass; the home skip is removed and C1a also asserts `/` ends on `/web/home.html`. No expected-failure line belonged to home, so none was deleted. No existing test reads what `/` serves; no engine, hash or hash-bearing test changed. Screenshots (local): `artifacts/ui/home-1024.png` and `home-390.png`.
- **[not checked]** The craft links open the page, but the craft page reads `?scene=` only for the scenes it already knew; the picker arrives in 11.6. The hash-bearing browser tests were not rerun for this phase (only the bar's link text changed).

## 2026-11-28 (11.4, plain titles and status lines on editor, terrain and craft)

- **[finding]** **Pool check first: "pool worker could not start" did not appear in a normal browser.** Chrome 158 with 16 cores. The craft page in a normal visible window (default flags, real GPU) and in headless Chrome both print "WebGPU · simulation in a worker + 4 pool (asked 4)", with no reason after it. The threads page in both, a 170 s run each, ends every scene on the same hash (all "same"); the only "pool worker" lines are the page's own deliberate kill and crash checks. B3 ms per step with 0, 1, 2 and 4 pool workers: normal 28.86, 15.36, 11.83, 9.23; headless 21.60, 13.80, 10.76, 8.15. So the failure belongs to the built-in preview pane, which cannot start nested pool workers; no follow-up bug is logged for a normal browser.
- **[decision]** **The quiet note shows only when a pool was asked for and failed.** `poolNote(where)` in `web/status.ts` returns "running on one thread" only when `PageSim.where` carries a reason after " · " (a pool or worker that failed); `?main=1` and `?pool=0` say nothing. It sits in the plain line in the quiet colour, never the warning colour; the reason stays in the engine line inside details.
- **[decision]** **Wording list (the three pages).** Bridge editor: "Draw a bridge from nodes and beams, then run it and watch a truck cross." Terrain: "Stand a tower or a bridge on real ground, then run it, push it and watch what gives way." Craft lab: "Fly a craft, watch it land, float or break up, or put one together part by part." Plain status line: "running, step 734", "paused, step 734", "editing" (editor); "assembling", "running in slow motion", "replaying, step N of M", "replay finished" and a plain verdict such as "replay matches the recording" (craft and terrain); the terrain action reads "column removed from step N" or "knock from step N".
- **[decision]** **One footer on each page.** `<div id="statusbar">` holds `#plain` and a `<details id="details">` (closed by default, open state remembered per page in localStorage inside try/catch). The engine line keeps its id `#status` and its text inside the details, so substeps, ms per step, hash, GPU backend, pool state and the plane, flood and contact fields are all unchanged and every browser test that reads them from the DOM still finds them. Closed details also set `#status` to `display:none` (site.css), so no browser counts it as on screen.
- **[verified]** `pnpm typecheck` clean. `node --test test/site.test.ts`: 64 checks, 56 pass (was 49), 8 expected failures (was 15), 0 fail. Now required: C5a, C5b and C5c for the terrain page and the craft page, and C5c for the editor (C5a and C5b already passed there). Still listed: craft C3 at 1024 and 390 (11.7), separation C3 at 390, C5c threads and effects, C5 separation (11.8). No existing test was edited.
- **[verified]** Hash tests, one file at a time: browser (the scripted hop), collision-browser (both scenes), ground-water-browser (rover on mud, raft) and plane-browser (circuit, hard pull) all pass on the recorded hashes. Two single tests failed once in a full-file run (the raft and the hard pull) and passed when re-run, as the headless software renderer stalls now and then (same as the 11.2 finding).
- **[not checked]** The editor's browser flow by hand (placing nodes, running, replay) beyond the site checks and a first-screen screenshot; the details toggle's remembered state across a real reload in a normal browser (the code is in a try/catch and was only exercised headless); the pages on a screen narrower than 1024 (the craft toolbar is 11.7); light colour scheme.
- **[verified]** Screenshots at 1024 and 390 px: `artifacts/ui/index-*.png`, `terrain-*.png`, `craft-*.png` (local).
