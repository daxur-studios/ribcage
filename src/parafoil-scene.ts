// Plan 034.3. Already inflated, in an empty world. The same rig flies in the browser and tests.
import { CommandBatch } from './commands.ts';
import { AERO_STRIP } from './parts/aero.ts';

export const footHeight = 0.9;

export function parafoil(east = 0, approach = false) {
  const b = new CommandBatch();
  b.setAir(1.225, 0, [0, 0, 0], 340);
  if (east) b.setWeather({ east, north: 0 });
  // 90 kg suspended 6 m below the centre. Five pairs of trailing and
  // leading edge nodes form four lifting sections. +X forward, +Y up.
  const pts: [number, number, number][] = [[0, 300, 0]];
  for (let k = -2; k <= 2; k++) {
    const tip = (k / 2) ** 2;
    for (const x of [-1.5, 1.5]) {
      pts.push([x - 2.5 * tip, 306 - 1.5 * tip - 0.1 * x, 2.25 * k]);
    }
  }
  // A short, repeatable final approach. Translate the whole release, keeping the same trim run.
  pts.forEach(([x, y, z], i) => b.addNode(x + (approach ? 480 : 0), y - (approach ? 144 : 0),
    z + (approach ? 60 : 0), 1 / (i === 0 ? 90 : 1.5), 0.05));
  // Cross-brace the inflated shape. Only links to the payload are ropes.
  let beam = 0;
  for (let i = 1; i < pts.length; i++) {
    for (let j = 0; j < i; j++) {
      const rest = Math.hypot(...pts[i].map((x, k) => x - pts[j][k]));
      const line = j === 0;
      b.addBeam(i, j, {
        rest, compliance: line ? 1e-5 : 1e-6, damping: line ? 50 : 90,
        yieldStrain: 10, breakStrain: line ? 0.1 : 10,
      });
      if (line) b.setBeamRope(beam, true);
      beam++;
    }
  }
  for (let e = 0; e < 4; e++) {
    const a = 1 + 2 * e;
    b.addAeroElement(AERO_STRIP, [6.75, 3, 0.09, 0.5, 0.12]);
    for (let j = 0; j < 4; j++) b.addAeroNode(e, a + j, 0.25);
    b.setAeroFrame(e, [a, a + 1, a + 2, a]);
  }
  return b;
}

/** Fraction of symmetric travel. One fixed 60 Hz tick, 1.2 s for a full pull or release. */
export function moveBrakes(current: number, demand: number) {
  const step = 1 / 72;
  return current + Math.max(-step, Math.min(step, Math.max(0, Math.min(1, demand)) - current));
}

/** Pull both trailing edges for lift and drag. Keep differential steering authority
 * even at full pull. Positive turn banks toward +Z (right from the chase camera). */
export function deflection(section: number, turn: number, brakes: number) {
  const selected = (section < 2) === (turn > 0);
  return 0.36 * brakes + (selected ? 0.1 * Math.min(1, Math.abs(turn)) : 0);
}

export function steer(turn: number, brakes = 0) {
  const b = new CommandBatch();
  for (let e = 0; e < 4; e++) {
    b.setAeroDeflection(e, deflection(e, turn, brakes));
  }
  return b;
}

export const column = { base: [450, 85, 0] as [number, number, number], radius: 220, rise: 9 };
export const trimSteps = 20 * 60;

/** Mean left tip height minus right, divided by the 9 m span. */
export function bankSine(p: Float64Array) {
  return (p[4] + p[7] - p[28] - p[31]) / 18;
}

/** Countersteer through the same four strips. No direct torque or velocity edits. */
export function assistedTurn(p: Float64Array, input: number) {
  return Math.max(-1, Math.min(1, input - 3.5 * bankSine(p)));
}
