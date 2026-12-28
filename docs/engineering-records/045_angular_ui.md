---
type: EngineeringRecord
title: Angular example app
description: Choices, checks and limits of the new example app and the move to TypeScript 7.
timestamp: 2026-12-27T00:00:00Z
plans: [/docs/plans/045_angular_ui.md]
tags: [ui, tooling]
---

# ER 045 — Angular example app

## 2026-12-27 — First three examples

- **[decision]** `ui/` has its own package file and lockfile and links the built package from the folder above. It imports nothing from `src/`, so a missing export shows up here before it reaches a consuming game. Rebuild with `pnpm build:package` after a library change.
- **[decision]** TypeScript 7 checks and compiles the library and the app's daily work. Angular's own build and test tools still need TypeScript 6, which is installed in `ui/` for them alone.
- **[decision]** Three examples on live beams: a tank dropped on a ridge, a loaded bridge and a charge beside a chimney. The stock rover was left out because it is mostly rigid bodies.
- **[decision]** Dark by default with a light mode. The 3D world has its own colours for each, and strong colours are left for strain and damage. The direction came from an outside design review by a second model, taken nearly whole.
- **[decision]** Side panels come from the shared UI library. The main slider, the action and the previous and next links are single live elements. When a panel closes they travel onto the view or the top bar, and on a phone they sit in a sheet under it.
- **[finding]** Resizing a WebGL canvas clears it. The view draws again inside the resize, so a moving panel does not flash.
- **[decision]** Each scene is a plain function that also runs in Node, so the tests check the claims a page makes on the real core.
- **[finding]** Terrain compiling, ground height and the stress palette are not exported by the package. The app has small versions of its own.
- **[finding]** A blast alone barely marks the chimney up close. The page also cuts beams within 0.5 m times the cube root of the charge in kilograms, the rule the library's own charge uses.
- **[finding]** The bridge with 10 cm² beams carries 20 t and falls at 150 t. These are gameplay numbers, not ratings.
- **[finding]** Closing a panel first left the travelling controls with nowhere to travel from. They now move out before the panel hides, and move in once it shows.
- **[finding]** Headless Chromium draws WebGL in software, 10 frames a second here against 61 on the graphics card. The demo recipe turns the card on.
- **[check]** On TypeScript 7: package build, web build, type check and the package, index and package version tests (4) pass. In `ui/`: 13 logic and scene tests, 9 browser tests and the production build pass. Not run: the full suites, a consuming game on the new package, contrast and reduced motion checks.
- **[check]** The demo was reviewed and accepted, and phase 45.1 landed. On the combined code the type check, web build and the rocket fuel tests (7) pass.

## 2026-12-27 — Standard setup and the demo inventory

- **[finding]** The fast compiler builds the app in 7 s with its type check, against 19 s for Angular's own builder. A type check alone takes 1 s.
- **[finding]** Moving the library to TypeScript 7 affects checkouts that share installed packages. Branches from before the move fail their type check and web build until they take `"types": ["node"]` in `tsconfig.json` from master.
- **[decision]** The 56 old pages and 62 craft lab scenes become 28 examples in 10 groups, listed in the [inventory](../research/example-inventory.md). Four models reviewed the draft. Their main catches are in: a rule for unlanded branches, one home for scene code, and new orbit work kept apart from the clean-up.
- **[check]** The shared app host serves the new app with the fast compiler, and its three examples open without errors in a real browser. The old pages have their own host entry. It does not start yet, because the host's package check refuses a dependency that is in fact installed.

## 2026-12-28 — Groups, and the first aircraft

- **[decision]** The menu and the gallery show only the groups that have an example. The flight a page shows is part of its address, such as `/takeoff?preset=hard`.
- **[decision]** Take off and land flies the library's plane of 950 beams live. No flight is recorded. Its four presets are a full flight, a hard landing, a landing with the wheels up, and flying by hand.
- **[finding]** The package exports neither the flight code nor the plane. The page takes them from the built package's own files and a test fixture, through one file, `sim/runway-plane.ts`. A consuming game would need them exported.
- **[finding]** Held at full power with a bare stick, the plane rears up to 50 degrees and stalls. Above 60 m/s a held turn becomes a spiral. The hand pilot holds the nose angle, limits the bank and eases the engine off between 50 and 58 m/s. The page does not say so yet.
- **[finding]** Landing with a descent angle of 4 degrees breaks nothing. At 9 degrees it breaks 10 beams and a wheel leg comes off.
- **[decision]** A camera can travel with a craft and swing round behind it, and it keeps the angle the visitor chose. The sun's shadow and the length of the view go with it.
- **[check]** In `ui/`: type check, 17 logic and scene tests, 11 browser tests and the production build pass. The page opens without errors in a real browser in dark, light and at phone width. A step costs 5 to 20 ms on a busy machine, against the 16.7 ms real time allows. The narrated demo is recorded and waits for review. Not run: the full suites, contrast and reduced motion checks, and a new recording of the first tour.
- **[check]** The take off and land demo was reviewed and accepted, and the page landed.

## 2026-12-28 — Aircraft break-up

- **[decision]** One page breaks the plane four ways: a hard pull, the right wing cut, the tail cut and a dive into the ground. Only the two cuts are made by the page. The other breaks come from the load.
- **[finding]** The library's load pilot flies live from the last two pictures. At 180 m/s its pull snaps one wing or both. Which one differs from run to run on the page, because the pilot sees the last picture and that can be a step or two old. At 90, 100 and 120 m/s the wings stall first and nothing breaks. The slider covers 80 to 200 m/s, and the speed where one turns into the other is not measured.
- **[finding]** The load also drops when a wing snaps, so the page waits half a second before it says the wings have stalled.
- **[decision]** The camera follows a tumbling plane without turning with it.
- **[finding]** The video recorder now steps the page one frame at a time unless told otherwise, and a plain wait is then left out of the recording. The break-up demo steps the page's frames and waits through the recorder. The two older demos ask for real time.
- **[check]** In `ui/`: type check, 21 logic and scene tests, 12 browser tests and the production build pass. The four break-ups open without errors in a real browser, at 3 to 6 ms a step. The narrated demo is recorded and waits for review. Not run: the full suites, contrast and reduced motion checks, and new recordings of the two older demos.
