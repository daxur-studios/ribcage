---
type: Plan
title: UI cleanup and the growth video
description: One home page, one navigation bar and one stylesheet on every page, plain titles and status lines, a craft page toolbar cut to a scene picker and three menus, then one narrated video of how the library grew from milestone 0 to 9.
timestamp: 2026-11-26T12:00:00.000Z
status: done
record: /docs/engineering-records/011_ui_cleanup_and_growth_video.md
tags: [ui, navigation, craft-page, video, demo, milestone-10]
---

# Plan 011: UI cleanup and the growth video

Milestone 10. **No engine change and no hash change**: every phase touches pages, styles, scripts and videos only. Every state hash on every page must end where it did before.

## Why

A survey of the six pages (local, `artifacts/survey/`) found that no page links to any other, `/` opens the oldest page (the 2D bridge editor), the craft page has 46 controls in a quarter of the screen and scrolls sideways at 1024 px, and every page prints engine numbers where a newcomer looks for feedback. The three check pages have no label. Fixing this comes before the video, because a video recorded now would show the crowded toolbar.

## Settled before building

- **One new page, not a family.** `web/home.html` is the home page and the structure of the growth story: one card per milestone 0 to 9 with a one-sentence outcome and a link to the page (and scene) that shows it. Videos stay local (public repo), so cards link to pages, not clips.
- **One bar, one stylesheet.** `web/site.css` (the dark palette pasted six times today) and `web/nav.ts` (one function that writes the bar). Bar entries: Home, Bridge editor, Terrain, Craft lab, Checks (a small menu: threads, effects, separation). The trace player (`demo/player.html`) stays out: it needs local traces.
- **`/` lands on the home page.** The bridge editor keeps its own address.
- **Status line rule.** The visible line says what is happening in plain words ("running, step 734", "paused", "replay matches the recording"). Substeps, ms per step, hash, GPU backend and pool state go behind a "details" toggle, closed by default, remembered per page.
- **Pool failure is a quiet note**, never an error colour, worded "running on one thread" with the reason inside details. Whether it happens in a normal browser is settled in 11.4 before any wording is fixed.
- **Aspect ratio for the video: landscape 1280 x 800 (16:10).** Every main clip (M3 to M9) and recipe already uses it, the pages are wide, and a vertical frame would shrink the craft page to a strip. The two vertical explainers (probe, threads) are short: re-take them in landscape or leave them out. Vertical shorts are a separate later cut.
- **One voice, one level of detail.** Kokoro `af_heart`, one clip per segment, every segment two short plain sentences: what was added, then what to look at. No plan or phase numbers spoken. Numbers appear on screen only when they are the point.
- **Always narrated** (AGENTS.md): one Kokoro wav per segment passed as the segment's `audio:`; never `--narration off`; the encoded file is checked for an audio stream that is not silent (ffprobe, volumedetect).
- **Recorded after the UI work.** Phases 11.10 onward start only when 11.0 to 11.9 are done.

## Checks that guard every phase

One headless script (`test/site.test.ts`, built in 11.0) loads each built page in a headless browser and asserts:

- **C1 links resolve:** every `<a href>` returns 200 from `pnpm serve`.
- **C2 no dead ends:** every page has the bar and a link back to Home (no page without an outgoing `<a>`).
- **C3 no horizontal overflow** at 1024 px and at 390 px (document width at most viewport width).
- **C4 hashes unchanged:** the scenes with a recorded hash end on it (the existing browser tests keep running; none may be edited to fit).
- **C5 titles:** each page has an `<h1>`, one sentence under it, and no engine number in the first screen with details closed.

It is built first and run against the current pages to record the failing baseline; the baseline is committed as expected failures that flip to required as each phase lands.

## Phases

"Haiku" means mechanical: the spec is complete in the phase text. "Sonnet" means design judgment the owner will see and may overrule. Each phase ends with a screenshot kept local in `artifacts/ui/` and named in the engineering record.

### Part A: cleanup

- [x] **11.0 Check script and baseline** (Sonnet). `test/site.test.ts` with C1 to C5, run on today's pages. *Owner sees:* a table of what fails now (no links, overflow at 1024 on the craft page, jargon on the first screen). Done when the baseline is committed.
- [x] **11.1 The bar and the stylesheet on the bridge editor** (Sonnet). `web/site.css`, `web/nav.ts`; the editor page uses both and its own CSS shrinks to what is its own. The build and serve scripts copy them. *Owner sees:* the editor with the bar, a title and one sentence, otherwise the same. C2, C3 on this page.
- [x] **11.2 Roll the bar out** (Haiku). The same two lines added to terrain, craft, threads, effects and separation, each page's pasted palette removed. *Owner sees:* every page with the same bar and colours and a Home link. C1, C2, C3 (the craft page may still overflow until 11.7).
- [x] **11.3 The home page** (Sonnet). `web/home.html`: a title, one sentence on what ribcage is, three big doors (Bridge editor, Terrain, Craft lab), then ten milestone cards (0 to 9), each with a one-sentence outcome and a link to the page and scene that shows it (M0 to M2 the editor and the docs; M3 terrain; M4 to M9 craft scenes by a `?scene=` address that the picker in 11.6 reads). `/` redirects here. *Owner sees:* the new front door at `/`.
- [x] **11.4 Plain titles and status lines on editor, terrain and craft** (Haiku after a Sonnet pass on the wording list). Title, one sentence, the plain status line, the details toggle. **First, the normal-browser check:** run threads and the craft page in a normal desktop browser and in the headless harness and record whether "pool worker could not start" appears there. If it shows only in the built-in pane, the note appears only when a pool was asked for and failed; if it shows in a normal browser too, it is the quiet "running on one thread" note and the cause becomes a logged follow-up. *Owner sees:* the first screen of each page with no engine numbers, and the answer to the pool question. C5.
- [x] **11.5 Terrain page first view** (Haiku). A visible Start button before the run begins (or a one-second hold on the standing tower), a one-line prompt for Knock ("click a node"), and actions that are off say why in text. *Owner sees:* the tower standing before it falls. C4 (the pause is in the page, not in the steps).

### Part B: the craft page

- [x] **11.6 Scene picker** (Sonnet). Replace the Fly, Drop and scripted buttons by one picker grouped by milestone (Fly yourself, Scripted flights, Collisions, Water, Visual layer, Assemble), a one-line description under it, and the `?scene=` address. Buttons that need a scene (Breach, Drop a tank, Pause, Step) show only when the scene uses them, with the reason as text. *Owner sees:* the toolbar in one row and a grouped list. C4 on every scene by name.
- [x] **11.7 Menus, hint and overflow** (Sonnet). Recording, Craft file and View become three menus; the keyboard hint gets a readable panel; the status line is plain with details closed; the page fits at 1024 and 390 px; the "effects" checkbox is renamed "visual layer" with a cue when on. *Owner sees:* the craft page at 1024 and phone width with nothing clipped. C3, C5.
- [x] **11.8 Check pages labelled** (Haiku; the separation picker is Sonnet). *Done: each page says "Developer check", one plain sentence, a pass or fail line; threads and effects wait for a Run the checks button (`?report=1` still starts them for the headless tests); separation has an S1–S7 picker, a caption per scene, its numbers behind a closed details and fits 390 px. Site checks 68 of 68, no expected failures (see ER 011).* Threads, effects and separation get a "Developer check" label, one sentence on what each proves, and a pass or fail summary at the top; separation gets a scene picker for S1 to S7 and a caption saying what the picture is; threads and effects wait for a Start button before a long run. *Owner sees:* three pages that say what they are. C4 on the existing check tests.
- [x] **11.9 Wrap of parts A and B** (Haiku). *Done: C1 to C5 pass on every page and the full suite ran 596 pass, 4 fail, 4 skipped; all four failures were headless page stalls or one timing check under load, and each passed when re-run alone (see ER 011). Roadmap milestone 10 ticked and the two percentages updated.* Run C1 to C5 and every existing test, tick the roadmap checks, log the numbers and the before and after screenshots. *Owner sees:* before and after for each page.

### Part C: the growth video

Recorded only after 11.9, from the cleaned pages. The recipes live in the local artifacts folders and may be reused; the recorder version is pinned in the record.

- [x] **11.10 Storyboard, voice and cards** (Sonnet). *Storyboard written and approved by the owner in chat, with up to 25 s per segment (the tick was missed at the time and is applied in 11.9's wrap).* One storyboard of ten segments (milestone 0 to 9), each marked reuse, retake or new; a title card and a milestone card (number, one line "what this added"); every narration line written (two sentences each) for the owner's approval before any recording. *Owner sees:* the storyboard and script; nothing is recorded until they agree.
- [x] **11.11 New footage for milestones 0 to 2** (Sonnet). *Done: title, M0, M1 and M2 clips recorded, each under 25 s (see ER 011).* M0 a title card; M1 a capture of the trace player or the cantilever, snap and same-hash demonstrations; M2 the bridge editor drawing, the truck crossing and the weak bridge failing. *Owner sees:* three narrated clips, each under 25 s.
- [x] **11.12 Milestones 3 to 8** (Haiku to run existing recipes; Sonnet for the narration). *Done: six narrated clips recorded from the cleaned pages, each 11.6 to 22.8 s (see ER 011).* Reuse M3 tower and bridge, M4 hopper and M7 wrap if they still look right on the cleaned pages, else retake; retake M5 (hinges, rover, cut craft, sleeping; its three silent clips are unusable), M6 wrap, and M8 wrap with today's numbers (B3 is met), all in the one voice. *Owner sees:* one narrated clip per milestone.
- [x] **11.13 Milestone 9** (Sonnet). *Done: one narrated clip, 22.5 s, the wing tearing away close up at quarter then half speed, no stretched faces in the frames viewed (see ER 011).* Re-record the plane's hard pull after the face fixes, closer than before so the tear can be judged; match the audio level of the others (the old clip is about 7 dB quieter). *Owner sees:* the tear with no stretched faces.
- [x] **11.14 Stitch and verify** (Haiku). *Done: one 3 min 01 s video (8.2 MB, 1280 x 800, one AAC stream), loudness -23.0 LUFS and peaks -3.0 dB; the owner waived retakes (see ER 011).* Join the ten segments with cards, match loudness, run ffprobe for an audio stream and volumedetect for non-silence on every file, check length and size, share through the media skill. The video stays local. *Owner sees:* the finished video.

## Out of scope

Engine behaviour, any hash, new features, phone controls beyond no overflow, the video in the repository, the WebGL fallback and Firefox or Safari (follow-ups if found).

## Where to start

Phase 11.0, the check script and baseline. It changes no page, and it turns the survey's complaints into numbers each later phase must improve.
