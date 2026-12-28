/** Prints what vessel interiors cost a step (Plan 046): asleep, one room awake, everything awake. Run it alone in the queue: `--exclusive`. */
import { Interior, OUTSIDE } from '../src/interior.ts';

const DT = 1 / 60;
function vessel(rooms, each) {
  const joints = Float64Array.from({ length: (rooms + 1) * 12 }, (_, k) => k % 3 === 0 ? Math.floor(k / 12) * 10 : [[-3, -3], [3, -3], [3, 3], [-3, 3]][Math.floor(k / 3) % 4][k % 3 - 1]);
  const plan = Array.from({ length: rooms }, (_, i) => {
    const a = i * 4, ring = o => [o, o + 1, o + 2, o + 3];
    return { joints: [...ring(a), ...ring(a + 4)], pressure: 101325, walls: [
      ...[0, 1, 2, 3].map(j => ({ joints: [a + j, a + (j + 1) % 4, a + 4 + (j + 1) % 4, a + 4 + j], to: OUTSIDE })),
      { joints: ring(a), to: i ? i - 1 : OUTSIDE }, { joints: ring(a + 4), to: i < rooms - 1 ? i + 1 : OUTSIDE }] };
  });
  const things = Array.from({ length: rooms * each }, (_, k) => ({ room: Math.floor(k / each), x: Math.floor(k / each) * 10 + 1 + 8 * (k % each) / each, y: -2 + 4 * (k * 0.618 % 1), z: -2 + 4 * (k * 0.414 % 1), kg: 500, radius: 0.4, kind: 'solid', grip: 50 }));
  const hull = { pos: joints, was: joints, dt: DT, gravity: 9.81, outsidePa: 0, push() {} };
  return { inside: new Interior(joints, plan, things, () => {}), hull, joints };
}
function measure(name, rooms, each, awake) {
  const runs = [];
  for (let r = 0; r < 5; r++) {
    const { inside, hull } = vessel(rooms, each);
    inside.step(hull);
    const steps = awake ? 45 : 600;
    for (let i = 0; i < awake; i++) inside.blast(i, i * 10 + 5, 0, 0, 1e4, hull);
    const loose = inside.loose, start = performance.now();
    for (let k = 0; k < steps; k++) inside.step(hull);
    runs.push([(performance.now() - start) / steps, loose, inside.loose]);
  }
  runs.sort((a, b) => a[0] - b[0]);
  const [ms, before, after] = runs[2];
  console.log(`${name}: ${rooms} rooms, ${rooms * each} things, ${before} to ${after} loose: ${(ms * 1000).toFixed(1)} us a step (median of 5)`);
}
for (let warm = 0; warm < 2; warm++) {
  measure('asleep', 12, 16, 0);
  measure('asleep', 12, 1000, 0);
  measure('one room awake', 12, 16, 1);
  measure('all awake', 12, 16, 12);
  measure('asleep, big', 200, 50, 0);
  measure('one room awake, big', 200, 50, 1);
}
