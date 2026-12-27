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
