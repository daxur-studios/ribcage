import assert from 'node:assert/strict';
import test from 'node:test';
import { PressureFeed } from '../src/index.ts';

const limits = { zeroFlowPa: 80000, fullFlowPa: 120000, tripBelow: 0.5 };
const full = { insidePa: 120000 };

test('inlet capacity caps demand, persists a trip and requires a healthy restart', () => {
  const feed = new PressureFeed(limits);
  assert.equal(feed.throttle(0, null), 0);
  assert.equal(feed.tripped, false);
  assert.equal(feed.throttle(0.25, { insidePa: 90000 }), 0.25);
  assert.equal(feed.throttle(1, { insidePa: 90000 }), 0.5);
  assert.equal(feed.throttle(1, { insidePa: 150000 }), 1);
  assert.equal(feed.throttle(1, { insidePa: 89999 }), 0);
  assert.equal(feed.tripped, true);
  const resumed = new PressureFeed(limits, feed.tripped);
  assert.equal(resumed.throttle(1, full), 0);
  resumed.restart();
  assert.equal(resumed.throttle(1, null), 0);
  assert.equal(resumed.throttle(1, full), 0);
  resumed.restart();
  assert.equal(resumed.throttle(1, full), 1);
  const noMargin = new PressureFeed({ ...limits, tripBelow: 0 });
  assert.equal(noMargin.throttle(1, { insidePa: limits.zeroFlowPa }), 0);
  assert.equal(noMargin.tripped, true);
});

test('invalid pressure, demand and feed settings are rejected', () => {
  for (const bad of [{ zeroFlowPa: -1 }, { fullFlowPa: 80000 }, { fullFlowPa: Infinity },
    { tripBelow: NaN }, { tripBelow: -1 }, { tripBelow: 1.01 }])
    assert.throws(() => new PressureFeed({ ...limits, ...bad }), RangeError);
  const feed = new PressureFeed(limits);
  for (const bad of [-1, NaN, Infinity]) {
    assert.throws(() => feed.throttle(1, { insidePa: bad }), RangeError);
    assert.throws(() => feed.throttle(bad, full), RangeError);
  }
  assert.throws(() => feed.throttle(1.1, full), RangeError);
  assert.equal(feed.tripped, false);
});
