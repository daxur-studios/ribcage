import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { EVENT_BREAK, EVENT_SLEEP } from "../src/core.ts";
import { clearance, PAD, prepareDrop } from "../src/landing.ts";
import { World } from "../src/world.ts";
import { loadCore } from "./landing-lib.ts";

const ROCKET = readFileSync(new URL("./fixtures/tall-rocket.craft.json", import.meta.url), "utf8");
/** `QUIET_STEPS` in `core/src/sleep.rs`. */
const QUIET_STEPS = 60;

// ER 006: quiet time gathered in flight let the upper parts fall asleep on the touchdown step, so the
// top half met the landing shock rigid and 30 beams broke where none do with sleeping off.
for (const mode of [false, true, "park"] as const) {
  test(`the tall rocket lands at 20 m/s and breaks nothing, sleeping ${mode}`, async () => {
    const f = prepareDrop(ROCKET, PAD, 20);
    f.setup.setSleeping(mode);
    const w = new World(await loadCore());
    assert.equal(w.apply(f.setup).rejected, 0);
    let [touch, broken, early, flew] = [-1, 0, 0, false];
    for (let s = 0; touch < 0 ? s < 600 : s <= touch + 240; s++) {
      w.step();
      flew ||= w.sleep().flying.some((x) => x !== 0);
      if (touch < 0 && clearance(f.loaded.craft, w.positions(), f.field) <= 0.002) touch = s;
      for (const e of w.events()) {
        if (e.kind === EVENT_BREAK) broken++;
        if (e.kind === EVENT_SLEEP && (touch < 0 || s < touch + QUIET_STEPS - 1)) early++;
      }
    }
    w.free();
    assert.ok(touch > 0, "it touched down");
    if (mode !== false) assert.ok(flew, "the flight rule was on");
    assert.equal(early, 0, `${early} parts slept in flight or within ${QUIET_STEPS} steps of touchdown`);
    assert.equal(broken, 0, `${broken} beams broke`);
  });
}
