// Plan 042 experiment. Keep the same skin, sealed ends and longitudinal
// members. Only the chords of the intermediate rings change.
import { DEFAULT_NODE_RADIUS, distributeMass } from './shared.ts';
import { fitSurfaceRadius } from './gap.ts';
import { pressureTank, type TankParams } from './tank.ts';

export type Framing = 'braced' | 'frames' | 'skin';

export function cylindricalHull(p: Omit<TankParams, 'material'>, framing: Framing) {
  const n = p.ringNodes;
  if (n < 12 || p.rings < 3) throw Error('Use at least 12 points and one intermediate frame');
  const part = pressureTank({ ...p, material: 'aluminium', nodeRadius: p.nodeRadius ?? DEFAULT_NODE_RADIUS });
  part.beams = part.beams.filter(b => {
    const ring = Math.floor(b.a / n);
    const cap = b.ring && (ring === 0 || ring === p.rings - 1);
    // Reinforced bulkheads. Effective member strains for this experiment,
    // not a measured material law. All three layouts have the same limits.
    if (cap) {
      b.area *= 2;
      // All bulkhead chords lie on the end surface. Include them in the
      // collision net so sparse fan edges don't force a thick cabin wall.
      b.surface = true;
    }
    b.override = { yieldStrain: cap ? 0.04 : 0.016, breakStrain: 0.35 };
    if (!b.ring || cap || framing === 'braced') return true;
    const d = Math.abs(b.a - b.b);
    // One short chord bridges each pair of neighbouring wall panels.
    // Only interior members are removed. The collision skin is unchanged.
    return Math.min(d, n - d) <= (framing === 'frames' ? 2 : 1);
  });
  if (p.nodeRadius === undefined) fitSurfaceRadius(part);
  distributeMass(part, p.mass);
  return part;
}
