import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core, NODE_PARKED } from '../src/core.ts';
import { CommandBatch, NO_SEGMENT } from '../src/commands.ts';
import { World } from '../src/world.ts';
import { centre, drive, tunnel } from '../web/terrain-drive.ts';

const core = await Core.load(new Uint8Array(readFileSync('target/wasm32-unknown-unknown/release/beam_core.wasm')));
for (const planet of [false,true]) {
  const name = planet ? 'planet' : 'flat';
  test(name + ' mesh replaces ground atomically, respects origin shifts and restores ordinary ground', () => {
    const mesh = tunnel(planet);
    const w = new World(core);
    const h = w.host;
    try {
      assert.throws(() => core.setTerrainMesh(h,mesh));
      const b = new CommandBatch();
      if (planet) {
        b.setPlanet({ centre:[0,-6371000,0], radius:6371000, g0:9.81 });
        b.setPlanetGround(0.8);
      } else b.setTerrain(2,2,-60,-60,120,0.8);
      assert.equal(w.apply(b).rejected,0);
      const before = w.stateHash;
      core.setTerrainMesh(h,mesh);
      const hash = w.stateHash;
      assert.notEqual(hash,before);
      const sample = (y: number) => core.groundSample(h,0,y,0).height;
      assert.equal(sample(10),5);
      assert.ok(Math.abs(sample(1)+0.8) < 1e-6);
      assert.ok(Number.isNaN(sample(-2)));
      assert.equal(core.groundSample(h,0,7,12).height,0);
      for (const indices of [[0,0,1],[0,1,-1],[0,1,1e8],[0,1,2,3]]) {
        assert.throws(() => core.setTerrainMesh(h,{ ...mesh,indices }));
        assert.equal(w.stateHash,hash);
      }
      const stale = w.prepareTerrainMesh({...mesh,indices:[]});
      const newer = w.prepareTerrainMesh(mesh);
      assert.throws(() => w.activateTerrainMesh(stale));
      assert.throws(() => w.activateTerrainMesh(0));
      assert.equal(w.stateHash,hash);
      assert.equal(sample(7),5);
      w.activateTerrainMesh(newer);
      assert.throws(() => w.activateTerrainMesh(newer));
      const discarded = w.prepareTerrainMesh(mesh);
      core.loadWorld(h,core.saveWorld(h));
      assert.throws(() => w.activateTerrainMesh(discarded));
      const pending = w.prepareTerrainMesh(mesh);
      core.stepBegin(h);
      assert.throws(() => core.setTerrainMesh(h,null));
      core.stepAbandon(h);
      const shift = new CommandBatch();
      shift.sendRebase([1024,2048,0]);
      assert.equal(w.apply(shift).rejected,0);
      assert.throws(() => w.activateTerrainMesh(pending));
      assert.equal(core.groundSample(h,1024,2055,0).height,planet ? 5 : 2053);
      core.loadWorld(h,core.saveWorld(h));
      core.setTerrainMesh(h,null);
      assert.equal(core.groundSample(h,1024,2055,0).height,planet ? 0 : 2048);
    } finally { w.free(); }
  });
  test(name + ' two powered rover levels, a live replacement, save under the arch and identical continuation', () => {
    const {world,step} = drive(core,planet,tunnel(planet));
    const copy = new World(core);
    const ready = world.prepareTerrainMesh(tunnel(planet,2));
    let under = 0, resumed = false;
    try {
      for (let tick=0; tick<670; tick++) {
        step(tick);
        if (resumed) copy.step();
        const positions = world.positions(), [x,y] = centre(positions), [topX,topY] = centre(positions,1);
        assert.ok(Math.abs(topY-5.45)<0.02 && Math.abs(topX)<0.01);
        if (Math.abs(x)<3) {
          under++;
          assert.ok(Math.abs(y+0.35)<0.08);
          if (!resumed) {
            world.activateTerrainMesh(ready);
            core.loadWorld(copy.host,core.saveWorld(world.host));
            resumed = true;
          }
        }
        if (resumed && tick%30===0) assert.equal(world.stateHash,copy.stateHash);
      }
      assert.ok(under>30 && centre(world.positions())[0]>21);
      assert.equal(world.stateHash,copy.stateHash);
    } finally { world.free(); copy.free(); }
  });
}

test('side of a planet uses radial down and world-aligned anchor-local triangles', () => {
  const world = new World(core);
  const r = 6371000;
  const b = new CommandBatch();
  b.setPlanet({centre:[-r,0,0],radius:r,g0:9.81});
  b.setPlanetGround(0.8);
  b.addNode(0.5,0,0,1,0.1);
  try {
    assert.equal(world.apply(b).rejected,0);
    world.setTerrainMesh({anchorM:[r,0,0],minM:[-4,-5,-5],maxM:[4,5,5],
      positions:[-1,-5,-5, -1,5,-5, -1,0,5], indices:[0,1,2]});
    for (let tick=0; tick<80; tick++) world.step();
    assert.ok(Math.abs(world.positions()[0]+0.9)<0.001);
    assert.equal(core.groundSample(world.host,1,0,0).height,-1);
  } finally { world.free(); }
});

test('removing a bridge wakes a parked node and exposes the old terrain', () => {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    b.setTerrain(2,2,-60,-60,120,0.8);
    b.addNode(0,5.3,0,1,0.1);
    b.addSegment(NO_SEGMENT,0,0,0);
    b.setNodeSegment(0,0);
    b.setSleeping('park');
    assert.equal(w.apply(b).rejected,0);
    w.setTerrainMesh(tunnel(false));
    for(let i=0;i<240;i++) w.step();
    assert.ok(w.snapshot().nodeFlags[0] & NODE_PARKED);
    w.setTerrainMesh(null);
    for(let i=0;i<80;i++) w.step();
    assert.ok(Math.abs(w.positions()[1]-0.1)<0.001);
  } finally { w.free(); }
});
