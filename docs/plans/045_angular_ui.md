---
type: Plan
title: Angular example app
description: A new example app on Angular 22 and TypeScript 7 that uses ribcage only through its public package.
timestamp: 2026-12-27T00:00:00Z
status: active
record: /docs/engineering-records/045_angular_ui.md
tags: [ui, tooling]
---

# Plan 045 — Angular example app

**TL;DR.** Replace the hand-written pages under `web/` with one clean app in `ui/`. It is built like any other game that uses ribcage, on the published package alone. The library moves to TypeScript 7 too. [ER 045](../engineering-records/045_angular_ui.md) records the choices.

- [x] **45.0 Library on TypeScript 7.** Type check and package build pass with the new compiler.
- [x] **45.1 App and three examples.** Home page, drop test, bridge load and blast, on live beams. Logic and scene tests on the real core, component tests in a browser, production build. A narrated demo is reviewed before it lands.
- [ ] **45.2 Standard setup.** The shared app host builds and serves `ui/` with the fast compiler. Type check, tests and agent rules match a newly created app. The old pages stay reachable under their own name.
- [ ] **45.3 Groups and scenes.** The menu, gallery and addresses use the groups in the [example inventory](../research/example-inventory.md). A choice of preset is part of the address, so a link or a video opens an exact scene. Scene code has one home, following the rule in the inventory.
- [ ] **45.4 Aircraft.** Take off and land, then break-up, gliding, rotors and airships. The first proves flying with the keys and a longer scene.
- [ ] **45.5 Rockets.** Launch and staging, landing, fuel in flight and engine exhaust.
- [ ] **45.6 Water and lava.** Flood, lava and afloat. First decide whether the flood keeps its own WebAssembly module.
- [ ] **45.7 The other groups**, one at a time: structures, impacts, vehicles, weather and heat, space, characters.
- [ ] **45.8 Lab, and the end of `web/`.** Move the developer tools, then remove `web/`, its build script and the old host entry. Update the package scripts and the full test run to match.
- [ ] **45.9 To orbit.** New work, a live rocket from the pad to orbit. It does not hold up 45.8.

An old page is removed with the last example that needs it, once its tests and videos point at the app. Each group ends with a narrated demo for review.

## Structure

| Folder in `ui/src/app` | Holds |
| --- | --- |
| `sim/` | A scene, its fixed step clock, and the session that runs it in a worker. No Angular and no drawing. |
| `viewer/` | The 3D view, and `<rc-stage>`, the only component that touches a session. |
| `controls/` | Choice, readout and colour key. Sliders, side panels, menu and theme come from the shared UI library. |
| `examples/<name>/` | One scene file that also runs in Node, and one page that fills the areas `page`, `main`, `settings` and `action`. |

A new example is a folder and one line in [the catalog](../../ui/src/app/examples/catalog.ts), which feeds the menu, the gallery and the routes.
