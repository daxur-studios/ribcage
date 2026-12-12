/**
 * Purpose: plan 025, phase 25.6 (Plan 013, 13.7's demo): the craft page's Stability scenes, run
 * headless on a real `World` exactly as the page runs them. The pinned wing and the tank stack are
 * knocked with structural damping off and on.
 * Value: pins what the video shows: with damping on, the knock dies within a few seconds; with it
 * off, the same knock still rings well after; neither knock breaks a beam.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { BEAM_BROKEN, Core } from '../src/core.ts';
import { World } from '../src/world.ts';
import { KNOCK_AT, stabilityScenario, type StabilityKind } from '../src/stability-scene.ts';

const wasm = () => new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const core = await Core.load(wasm());

/** Runs a scene `seconds` after the knock; returns the movement (m) at whole seconds after it, the peak and the breaks. */
function run(kind: StabilityKind, seconds: number): { at: number[]; peak: number; broken: number } {
  const world = new World(core);
  try {
    const s = stabilityScenario(kind);
    assert.equal(world.apply(s.flight.setup).rejected, 0);
    s.bind!(world);
    const at: number[] = [];
    let peak = 0;
    const end = KNOCK_AT + 60 * seconds;
    for (let step = 0; step <= end; step++) {
      const raw = s.raw!(step);
      if (raw) assert.equal(world.apply(CommandBatch.fromBytes(raw)).rejected, 0, `step ${step}`);
      world.step();
      if (step > KNOCK_AT) peak = Math.max(peak, s.movement());
      if (step > KNOCK_AT && (step - KNOCK_AT) % 60 === 0) at.push(s.movement());
    }
    let broken = 0;
    for (const f of world.snapshot().beams.flags) if (f & BEAM_BROKEN) broken++;
    return { at, peak, broken };
  } finally {
    world.free();
  }
}

for (const what of ['ring', 'tower'] as const) {
  test(`${what}: the knock dies within a few seconds with damping on and rings on without it`, () => {
    const off = run(`${what}-off`, 15);
    const on = run(`${what}-on`, 15);
    const fmt = (r: { at: number[] }) => r.at.map((m) => (m * 1000).toFixed(2)).join(' ');
    console.log(`${what} off (mm per s): ${fmt(off)} peak ${(off.peak * 1000).toFixed(1)} broken ${off.broken}`);
    console.log(`${what} on  (mm per s): ${fmt(on)} peak ${(on.peak * 1000).toFixed(1)} broken ${on.broken}`);
    assert.equal(off.broken, 0);
    assert.equal(on.broken, 0);
    // 8 s after the knock: on, under 1% of its peak is left; off, still over 15% of its own.
    assert.ok(on.at[7]! < 0.01 * on.peak, `damping on, 8 s: ${on.at[7]} of ${on.peak} m`);
    assert.ok(off.at[7]! > 0.15 * off.peak, `damping off, 8 s: ${off.at[7]} of ${off.peak} m`);
  });
}
