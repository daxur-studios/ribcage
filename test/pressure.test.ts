import assert from 'node:assert/strict';
import test from 'node:test';
import {Cabin, type CabinSetup, HZ, Port, Room, SUBSTEPS, Tank, transfer} from '../web/pressure-sim.ts';

const setup: CabinSetup = {hole: 'window', load: 'free', distance: 0.25, door: false, outside: 25_000};

function close(a: number, b: number, tolerance = 1e-8) {
  assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`);
}

function run(changes: Partial<CabinSetup>, seconds = 5, substeps = SUBSTEPS) {
  const c = new Cabin({...setup, ...changes});
  const total = c.front.kg + c.rear.kg;
  for (let i = 0; i < HZ * seconds; i++) {
    c.tick(substeps);
    close(c.front.kg + c.rear.kg + c.lostKg, total);
    assert.ok(c.front.kg >= 0 && c.rear.kg >= 0);
  }
  return c;
}

test('sealed, pinhole, equal pressures and vacuum are distinct controls', () => {
  for (const c of [run({hole: 'sealed'}), run({outside: 100_000})]) {
    assert.equal(c.lostKg, 0);
    assert.equal(c.jetImpulse, 0);
    assert.equal(c.distance, setup.distance);
  }
  const pin = run({hole: 'pinhole'});
  assert.ok(pin.lostKg > 0 && pin.front.pressure > 99_000);
  assert.equal(pin.distance, setup.distance);
  const vacuum = run({outside: 0, hole: 'hatch'});
  assert.ok(vacuum.front.pressure < 0.001 && vacuum.equalAt !== null);
  close(vacuum.rear.pressure, 100_000);
});

test('choking caps identical holes and both read the original pressure', () => {
  const room = new Room(24, 100_000);
  const initial = room.kg;
  const a = new Port(room, 0, 0.1), b = new Port(room, 25_000, 0.1);
  const c = new Port(room, 90_000, 0.1);
  transfer([a, b, c], 1 / HZ);
  assert.equal(a.kg, b.kg);
  assert.ok(a.kg > c.kg && c.kg > 0);
  close(room.kg + a.kg + b.kg + c.kg, initial);
});

test('oversized competing holes stay bounded and a room can refill', () => {
  const a = new Room(0.01, 100_000), b = new Room(0.03, 0);
  const total = a.kg;
  const ports = [new Port(a, b, 200), new Port(b, a, 500), new Port(a, b, 900)];
  for (let i = 0; i < HZ; i++) {
    transfer(ports, 1 / HZ);
    close(a.kg + b.kg, total);
    assert.ok(a.kg >= 0 && b.kg >= 0 && a.pressure >= b.pressure - 1e-8);
  }
  close(a.pressure, 25_000);
  const refill = new Port(a, 100_000, 200);
  transfer([refill], 1 / HZ);
  assert.ok(refill.kg < 0);
  close(a.pressure, 100_000);
});

test('a shut bulkhead protects the rear, an open one doubles gas loss and the flow stops', () => {
  const shut = run({load: 'seated'}), open = run({load: 'seated', door: true});
  close(shut.rear.pressure, 100_000);
  close(open.rear.pressure, 25_000, 1e-6);
  close(open.lostKg, 2 * shut.lostKg);
  assert.ok(shut.equalAt && open.equalAt && open.equalAt > shut.equalAt);
  assert.equal(open.flow, 0);
  assert.ok(shut.peakSeatForce > 0);
  assert.equal(shut.distance, setup.distance);
});

test('reach and fit are independent, a jam throttles the leak', () => {
  const jam = run({});
  assert.equal(jam.state, 'jammed');
  assert.ok(jam.rimForce > 0);
  close(jam.rimForce, (jam.front.pressure - setup.outside) * 0.144);
  close(run({}, 20).rimForce, 0, 0.01);
  assert.ok(jam.front.pressure > run({load: 'case'}).front.pressure + 10_000);
  assert.equal(run({load: 'case'}).state, 'escaped');
  assert.equal(run({hole: 'hatch'}).state, 'escaped');
  for (const hole of ['window', 'hatch'] as const) {
    assert.equal(run({hole, distance: 3}).distance, 3);
  }
});

test('closing the bulkhead during discharge saves only the pressure still in the rear', () => {
  const c = new Cabin({...setup, door: true, load: 'seated'});
  for (let i = 0; i < HZ; i++) c.tick();
  const saved = c.rear.pressure;
  assert.ok(saved > setup.outside && saved < 100_000);
  c.door.area = 0;
  for (let i = 0; i < HZ * 3; i++) c.tick();
  close(c.rear.pressure, saved);
  close(c.front.pressure, setup.outside);
  assert.ok(c.equalAt !== null);
});

test('repeatable vent and stable outcomes against a finer clock', () => {
  for (const hole of ['window', 'hatch'] as const) {
    for (const door of [false, true]) {
      const c = run({hole, door});
      assert.deepEqual(c, run({hole, door}));
      const finer = run({hole, door}, 5, 64);
      assert.equal(c.state, finer.state);
      assert.ok(c.hitAt && finer.hitAt);
      close(c.hitAt, finer.hitAt, 1 / HZ);
      const control = run({hole, door, load: 'seated'});
      const reference = run({hole, door, load: 'seated'}, 5, 64);
      assert.ok(control.equalAt && reference.equalAt);
      close(control.equalAt, reference.equalAt, 1 / HZ);
      close(control.jetImpulse / reference.jetImpulse, 1, 0.01);
    }
  }
});

test('only the sealed, evacuated tank fails when outside pressure returns', () => {
  for (const substeps of [SUBSTEPS, 64]) {
    for (const mode of ['sealed empty', 'refill', 'stay in vacuum', 'pressurised']) {
      const tank = new Tank(100_000, mode === 'pressurised' ? 0 : 0.2);
      const total = tank.gas.kg;
      for (let i = 0; i < HZ * 3; i++) tank.tick(0, substeps);
      assert.ok(!tank.failed);
      if (mode !== 'pressurised') assert.ok(tank.gas.pressure < 100);
      tank.valve.area = mode === 'refill' ? 0.3 : 0;
      for (let i = 0; i < HZ * 4; i++) {
        tank.tick(mode === 'stay in vacuum' ? 0 : 100_000 * Math.min(1, i / (3 * HZ)), substeps);
        close(tank.gas.kg + tank.exchangedKg, total);
      }
      assert.equal(tank.failed, mode === 'sealed empty');
      if (mode === 'refill') close(tank.gas.pressure, 100_000, 1);
    }
  }
});
