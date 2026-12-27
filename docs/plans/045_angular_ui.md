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
- [ ] **45.1 App and three examples.** Home page, drop test, bridge load and blast, on live beams. Logic and scene tests on the real core, component tests in a browser, production build. A narrated demo is reviewed before it lands.
- [ ] **45.2 Hosting.** Point the shared app host at `ui/` and give the package a production address.
- [ ] **45.3 Move the rest.** Decide which of the old pages deserve an example here, rebuild those, and remove `web/` once nothing else uses it.

## Structure

| Folder in `ui/src/app` | Holds |
| --- | --- |
| `sim/` | A scene, its fixed step clock, and the session that runs it in a worker. No Angular and no drawing. |
| `viewer/` | The 3D view, and `<rc-stage>`, the only component that touches a session. |
| `controls/` | Choice, readout and colour key. Sliders, side panels, menu and theme come from the shared UI library. |
| `examples/<name>/` | One scene file that also runs in Node, and one page that fills the areas `page`, `main`, `settings` and `action`. |

A new example is a folder and one line in [the catalog](../../ui/src/app/examples/catalog.ts), which feeds the menu, the gallery and the routes.
