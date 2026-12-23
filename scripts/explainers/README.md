# Recording an explainer

For a standalone take on a dedicated machine, run `node scripts/explainers/run.mjs threads` from the checkout. Use any short name from `scripts/explainers/shorts/` (each `<name>.mjs` is discovered automatically by `run.mjs`). A local Stop Motion UI installation with `kokoroSpeech` or an approved build is required. For a separate build set `STOP_MOTION_CLI` to its absolute `bin/stop-motion-ui.mjs` path and `STOP_MOTION_LIB` to its `lib/index.mjs` file URL. Have the local Kokoro voice, Chrome, FFmpeg and FFprobe available.

Build the current page with `node scripts/build-web.mjs` and generate any scene data **before** starting a shared run. Build once in a checkout where no other build is rewriting `dist/`. A standalone run can build a missing page unless given `--skip-build`. Staged runs always consume an existing build. The snapshot protects against later rebuilds. It cannot tell if you started with an old build.

## Shared machines

Use the workspace's staged launcher directly. A machine scheduler can also drive the following interface. Assign a fresh UUID to `EXPLAINER_TAKE` in the three child environments. Keep the working directory, short name and recorder version fixed. Wait for success before submitting each following command and stop on failure, cancellation or timeout.

| Slot | Example command | Work |
| --- | --- | --- |
| Shared GPU | `node scripts/explainers/run.mjs threads --stage prepare` | Snapshot the site and recipe, synthesize local speech, check the recorder |
| Shared GPU (stepped) | `node scripts/explainers/run.mjs colony --stage capture` | Record a stepped recipe (`captureMode: 'stepped'` + `stepFrame`); pass `--stepped` to the staged launcher (not `run.mjs`) so capture runs in a shared GPU slot |
| Exclusive (real-time) | `node scripts/explainers/run.mjs threads --stage capture` | Record a real-time continuous browser session without a step hook (do not pass `--stepped`) |
| Shared GPU | `node scripts/explainers/run.mjs threads --stage render` | Encode, check the audio stream and volume, sample every segment for blank frames |

The take folder under the short's video directory holds the prepared inputs and capture receipt. The final `clip` line identifies the verified MP4 in a new `run-*` directory. Use that path for review. A failed encode or check leaves the captured frames available for a manual retry of the render stage with the same UUID. Successful verification removes those frames.

Unchanged speech is reusable by voice and text. `--no-voice` skips synthesis and still requires narrated audio. If no matching cache entry exists it trusts the old `audio/<segment>.wav` supplied by the operator. Check those words yourself when using this option.

To repeat the visual check on a saved Threads video, use `node scripts/check-video-frames.mjs <run-directory> --threads-grid`. In its opening diagram each of the four columns has to pass the contrast check at every sample. The other segments use the usual scene crop.

The old phase scripts combine other work with recording. Avoid them on a shared machine. The separate gear-flight and parts video tools have their own workflows.
