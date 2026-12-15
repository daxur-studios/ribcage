/**
 * Plan 022, phase 22.2: "Blast near a tower". The tower near the blast loses walls on the face
 * looking at it, and nothing else; the tower farther away only sways, with no break. The same
 * world and blast give one hash on two runs.
 * Phase 22.2c: "Blast near a bare tower". The same blast and towers with no walls, every member as
 * wide as itself to the blast: the near tower is torn down, the far one stands, and the same bare
 * towers with no blast width break nothing.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK } from '../src/core.ts';
import { blastAction, buildBareBlastTowers, buildBlastTowers, type BlastLayout, type BlastTower } from '../src/blast-scenes.ts';
import { STANDARD_TOWER } from '../src/scenes3d.ts';
import { World } from '../src/world.ts';
import { checkpoint, heartbeat } from './progress.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));

/** Seconds simulated: the blast at 2 s, then 6 s for walls to fall and the far tower to sway. */
const SECONDS = 8;
/** The near tower loses at least this many of its six blast-facing walls (all four ties gone). */
const NEAR_WALLS_OFF_MIN = 3;
/** The far tower's roof moves at least this far (it felt the blast) and at most this far. */
const FAR_SWAY_MIN = 0.01;
const FAR_SWAY_MAX = 0.15;
/** Bare towers: the near tower loses at least this many of its 114 members (44 when chosen). */
const BARE_NEAR_BROKEN_MIN = 20;
/** Bare towers: the near tower's roof comes down at least this far, metres (17.7 when chosen; it is 18 m up). */
const BARE_NEAR_DROP_MIN = 3;
/** Bare towers: the far roof moves at least this far and at most this far (0.23 m when chosen). */
const BARE_FAR_SWAY_MIN = 0.05;
const BARE_FAR_SWAY_MAX = 0.5;

interface TowerResult {
  frameBroken: number;
  faceTiesBroken: number;
  otherTiesBroken: number;
  wallsOff: number;
  sway: number;
  /** How far the roof's middle came down below where it stood when the run began, metres. */
  drop: number;
}

function run(build: (b: CommandBatch) => BlastLayout = (b) => buildBlastTowers(b)): { near: TowerResult; far: TowerResult; hash: bigint } {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    const lay = build(b);
    assert.equal(w.apply(b).rejected, 0, 'the scene builds');
    const storeys = STANDARD_TOWER.storeys;
    const towers: BlastTower[] = [lay.near, lay.far];
    const res: TowerResult[] = towers.map(() => ({ frameBroken: 0, faceTiesBroken: 0, otherTiesBroken: 0, wallsOff: 0, sway: 0, drop: 0 }));
    const tiesLeft = towers.map(() => new Array<number>(4 * storeys).fill(4));
    const roof = (t: BlastTower, p: Float64Array): number => {
      let sx = 0;
      for (let c = 0; c < 4; c++) sx += p[3 * t.node(storeys, c)]!;
      return sx / 4 - t.x;
    };
    const roofY = (t: BlastTower, p: Float64Array): number => {
      let sy = 0;
      for (let c = 0; c < 4; c++) sy += p[3 * t.node(storeys, c) + 1]!;
      return sy / 4;
    };
    const p0 = w.positions();
    const y0 = towers.map((t) => roofY(t, p0));
    for (let s = 0; s < SECONDS * 60; s++) {
      const c = new CommandBatch();
      blastAction(c, s);
      w.apply(c);
      w.step();
      for (const e of w.events()) {
        if (e.kind !== EVENT_BREAK) continue;
        towers.forEach((t, k) => {
          if (e.index < t.beam0 || e.index >= t.beam0 + t.beamCount) return;
          const r = res[k]!;
          if (e.index < t.tie0) {
            r.frameBroken++;
            return;
          }
          const panel = (e.index - t.tie0) >> 2;
          tiesLeft[k]![panel]!--;
          if ((panel & 3) === t.blastFace) r.faceTiesBroken++;
          else r.otherTiesBroken++;
        });
      }
      const p = w.positions();
      towers.forEach((t, k) => {
        res[k]!.sway = Math.max(res[k]!.sway, Math.abs(roof(t, p)));
        res[k]!.drop = Math.max(res[k]!.drop, y0[k]! - roofY(t, p));
      });
      heartbeat(s / 60);
    }
    towers.forEach((_, k) => (res[k]!.wallsOff = tiesLeft[k]!.filter((n) => n === 0).length));
    return { near: res[0]!, far: res[1]!, hash: w.stateHash };
  } finally {
    w.free();
  }
}

test('blast near a tower: the near side goes, the far tower only sways, one hash on two runs', () => {
  checkpoint(0, 2, 'first run');
  const a = run();
  checkpoint(1, 2, 'second run');
  const b = run();
  checkpoint(2, 2, 'done');
  assert.ok(a.near.wallsOff >= NEAR_WALLS_OFF_MIN, `near walls off: ${a.near.wallsOff}`);
  assert.equal(a.near.otherTiesBroken, 0, 'the near tower keeps its other walls');
  assert.equal(a.near.frameBroken, 0, 'the near tower keeps its frame');
  assert.deepEqual(
    [a.far.frameBroken, a.far.faceTiesBroken, a.far.otherTiesBroken],
    [0, 0, 0],
    'the far tower breaks nothing',
  );
  assert.ok(a.far.sway >= FAR_SWAY_MIN && a.far.sway <= FAR_SWAY_MAX, `far sway ${a.far.sway}`);
  assert.equal(a.hash, b.hash, 'one hash on two runs');
});

test('blast near a bare tower: the near tower comes down, the far one stands, no width breaks nothing, one hash on two runs', () => {
  checkpoint(0, 3, 'first run');
  const a = run((b) => buildBareBlastTowers(b));
  checkpoint(1, 3, 'second run');
  const b = run((b) => buildBareBlastTowers(b));
  checkpoint(2, 3, 'bare towers with no blast width');
  const none = run((b) => buildBareBlastTowers(b, { beamWidth: 0 }));
  checkpoint(3, 3, 'done');
  assert.ok(a.near.frameBroken >= BARE_NEAR_BROKEN_MIN, `near members broken: ${a.near.frameBroken}`);
  assert.ok(a.near.drop >= BARE_NEAR_DROP_MIN, `near roof down: ${a.near.drop}`);
  assert.equal(a.far.frameBroken, 0, 'the far tower breaks nothing');
  assert.ok(a.far.sway >= BARE_FAR_SWAY_MIN && a.far.sway <= BARE_FAR_SWAY_MAX, `far sway ${a.far.sway}`);
  assert.equal(a.hash, b.hash, 'one hash on two runs');
  assert.deepEqual([none.near.frameBroken, none.far.frameBroken], [0, 0], 'with no blast width the bare towers break nothing');
});
