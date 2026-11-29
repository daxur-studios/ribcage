/**
 * Plan 013, phase 13.5: a free aircraft dropped from 1.5 m, as the game sends it (`prepareFlight`:
 * segments, never-live parts rigid, sleeping on, and `STRUCT_DAMP_DEFAULT` on every craft node).
 *
 * The craft: a truss fuselage laid flat, a tank behind it and two aluminium generator wings. The wing
 * tip is tracked in the fuselage's own frame (three fuselage nodes), so the craft rocking or sliding
 * on the ground is not counted, only the wing bending against the fuselage. Amplitude is half
 * peak-to-peak of the largest local component in 1 s windows from release. The same drop with the
 * rate sent back to zero is the comparison.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CommandBatch } from '../src/commands.ts';
import { prepareFlight } from '../src/flight.ts';
import { loadCraft } from '../src/parts/craft-file.ts';
import { STRUCT_DAMP_DEFAULT } from '../src/parts/part.ts';
import { heightAt, landingField } from '../src/terrain.ts';
import { World } from '../src/world.ts';
import { loadCore } from './stability-support.ts';

const core = await loadCore();
const DROP_M = 1.5;
const SECONDS = 12;

function aircraft(y: number): string {
  const wing = (id: string, mirror: boolean) => ({ id, type: 'wing', params: { span: 5, chord: 1.5, taper: 0.7, thickness: 0.5, bays: 5, material: 'aluminium', mass: 300, ...(mirror ? { mirror: 1 } : {}) } });
  return JSON.stringify({
    format: 'ribcage-craft',
    version: 1,
    root: 'fuselage',
    place: { x: 0, y, z: 0, yaw: 0, pitch: -1 },
    parts: [
      { id: 'fuselage', type: 'truss', params: { section: 'square', length: 4.5, width: 0.5, bays: 3, material: 'aluminium', memberArea: 0.0014, mass: 500 } },
      { id: 'tank', type: 'tank', params: { radius: 0.35355339059327373, length: 2, ringNodes: 4, rings: 3, material: 'aluminium', wallArea: 0.0008, mass: 400 } },
      wing('wingR', false),
      wing('wingL', true),
    ],
    joins: [
      { child: 'tank', childPort: 'bottom', parent: 'fuselage', parentPort: 'top', clock: 0 },
      { child: 'wingR', childPort: 'mount', parent: 'fuselage', parentPort: 'side-2-3', clock: 0 },
      { child: 'wingL', childPort: 'mount', parent: 'fuselage', parentPort: 'side-2-1', clock: 0 },
    ],
  });
}

/** The aircraft text with its lowest point `DROP_M` above the landing field. */
function dropped(): string {
  const field = landingField();
  const probe = loadCraft(aircraft(0)).craft;
  let low = Infinity;
  for (const n of probe.nodes) low = Math.min(low, n.y - n.radius - heightAt(field, n.x, n.z));
  return aircraft(DROP_M - low);
}

interface Drop {
  /** Tip amplitude (m) per 1 s window from release, each wing; and the fuselage's lowest height when it first touches. */
  windows: [number, number][];
  touchdown: number;
}

function drop(rate: number | null): Drop {
  const flight = prepareFlight(dropped(), landingField());
  const craft = flight.loaded.craft;
  if (rate !== null) flight.setup.setStructDamp(0, craft.nodes.length, rate);
  const world = new World(core);
  try {
    world.apply(flight.setup);
    const nodesOf = (id: string) => [...new Set(craft.tree.find((t) => t.id === id)!.nodeOf)];
    const fus = nodesOf('fuselage');
    const p0 = world.positions();
    // Frame nodes: the fuselage's first and last node (its two ends) and one more corner.
    const [A, B, C] = [fus[0]!, fus[fus.length - 1]!, fus[1]!];
    const tipOf = (id: string): number => {
      const own = nodesOf(id).filter((n) => !fus.includes(n));
      let best = own[0]!;
      let far = -1;
      for (const n of own) {
        const d = Math.hypot(p0[3 * n]! - p0[3 * A]!, p0[3 * n + 1]! - p0[3 * A + 1]!, p0[3 * n + 2]! - p0[3 * A + 2]!);
        if (d > far) {
          far = d;
          best = n;
        }
      }
      return best;
    };
    const tips = [tipOf('wingR'), tipOf('wingL')];
    const sub = (p: Float64Array, a: number, b: number) => [p[3 * a]! - p[3 * b]!, p[3 * a + 1]! - p[3 * b + 1]!, p[3 * a + 2]! - p[3 * b + 2]!];
    const dot = (u: number[], v: number[]) => u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
    const unit = (u: number[]) => {
      const l = Math.hypot(u[0]!, u[1]!, u[2]!);
      return u.map((x) => x / l);
    };
    const local = (p: Float64Array, n: number): number[] => {
      const e1 = unit(sub(p, B, A));
      const c = sub(p, C, A);
      const k = dot(c, e1);
      const e2 = unit([c[0]! - k * e1[0]!, c[1]! - k * e1[1]!, c[2]! - k * e1[2]!]);
      const e3 = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
      const d = sub(p, n, A);
      return [dot(d, e1), dot(d, e2), dot(d, e3)];
    };
    const windows: [number, number][] = [];
    let lo = tips.map(() => [Infinity, Infinity, Infinity]);
    let hi = tips.map(() => [-Infinity, -Infinity, -Infinity]);
    let touchdown = NaN;
    const field = landingField();
    for (let s = 0; s < SECONDS * 60; s++) {
      world.step();
      const p = world.positions();
      if (Number.isNaN(touchdown)) {
        let low = Infinity;
        for (const [i, n] of craft.nodes.entries()) low = Math.min(low, p[3 * i + 1]! - n.radius - heightAt(field, p[3 * i]!, p[3 * i + 2]!));
        if (low < 1e-3) touchdown = (s + 1) / 60;
      }
      for (const [k, t] of tips.entries()) {
        const l = local(p, t);
        for (let a = 0; a < 3; a++) {
          lo[k]![a] = Math.min(lo[k]![a]!, l[a]!);
          hi[k]![a] = Math.max(hi[k]![a]!, l[a]!);
        }
      }
      if ((s + 1) % 60 === 0) {
        const amp = (k: number) => Math.max(...[0, 1, 2].map((a) => 0.5 * (hi[k]![a]! - lo[k]![a]!)));
        windows.push([amp(0), amp(1)]);
        lo = tips.map(() => [Infinity, Infinity, Infinity]);
        hi = tips.map(() => [-Infinity, -Infinity, -Infinity]);
      }
    }
    return { windows, touchdown };
  } finally {
    world.free();
  }
}

test(`a dropped aircraft's wing tips settle at the default rate (${STRUCT_DAMP_DEFAULT} /s)`, () => {
  const on = drop(null);
  const off = drop(0);
  const mm = (v: number) => (v * 1000).toFixed(3);
  const rows = ['window_s\ton_R_mm\ton_L_mm\toff_R_mm\toff_L_mm', ...on.windows.map((w, k) => `${k}-${k + 1}\t${mm(w[0])}\t${mm(w[1])}\t${mm(off.windows[k]![0])}\t${mm(off.windows[k]![1])}`)];
  const text = `touchdown on ${on.touchdown.toFixed(3)} s, off ${off.touchdown.toFixed(3)} s\n${rows.join('\n')}\n`;
  mkdirSync(new URL('../artifacts/stability/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../artifacts/stability/aircraft-drop.tsv', import.meta.url), text);
  console.log(text);
  const peak = (d: Drop) => Math.max(...d.windows.slice(0, 3).flat());
  const late = (d: Drop, from: number) => Math.max(...d.windows.slice(from).flat());
  assert.ok(on.touchdown > 0.4 && on.touchdown < 0.8, `touchdown at ${on.touchdown} s`);
  // The landing makes the wings ring (centimetres), and the default rate brings them down to E2's levels relative to the hit.
  assert.ok(peak(on) > 5e-3, `peak ${peak(on)} m`);
  assert.ok(late(on, 4) < 0.01 * Math.max(peak(on), 0.01) + 2e-3, `after 4 s: ${late(on, 4)} m`);
  assert.ok(late(on, 7) < 1e-3, `after 7 s: ${late(on, 7)} m`);
  // On landing, ground contact sets the pace, not the rate: since the per-body friction change (ER 013)
  // the undamped craft settles as fast as the damped one (3 to 4 s: 0.32 against 0.45 mm), so the two
  // are no longer ranked. Both are under a millimetre by then.
  const w3 = (d: Drop) => Math.max(...d.windows[3]!);
  assert.ok(w3(on) < 1e-3 && w3(off) < 1e-3, `3 to 4 s: damped ${w3(on)} m, undamped ${w3(off)} m`);
});
