/**
 * Plan 043. Build a tearable strip between two chains of sheet edges.
 * Each pair has a real tie. Its two incident triangles span the current
 * separation and disappear together on failure. Pressure, flooding and
 * rendering can all use the ordinary hull edge map. Never join opposite
 * banks with extra diagonals (they would bridge a failed tie).
 */
import { ZETA_STRUCTURE, type Part, type PartBeam } from './part.ts';
import { fitSurfaceRadius } from './gap.ts';
import { distributeMass, markSurface } from './shared.ts';
import { tank, type TankParams } from './tank.ts';

type Member = Omit<PartBeam, 'a' | 'b'>;

/** Banks in boundary order from the shared start to end, excluding those tips.
 * The return edge runs back along the second bank. Use fresh, distinct nodes. */
export function stitchPanel(part: Part, compartment: number, start: number, end: number,
  left: number[], right: number[], tie: Member) {
  const n = left.length;
  const ids = [start, end, ...left, ...right];
  if (!n || n !== right.length || new Set(ids).size !== ids.length ||
      ids.some(i => !part.nodes[i]) || !part.compartments[compartment]) throw Error('Invalid panel boundary');
  const face = (a: number, b: number, c: number) => part.hull.push({ nodes: [a, b, c], compartment });
  face(start, right[0], left[0]);
  for (let i = 1; i < n; i++) {
    face(left[i - 1], right[i - 1], left[i]);
    face(left[i], right[i - 1], right[i]);
  }
  face(left[n - 1], right[n - 1], end);
  return left.map((a, i) => part.beams.push({ ...tie, a, b: right[i] }) - 1);
}

/**
 * Experimental ribbed aluminium head on an octagonal tank. The two banks
 * can fold independently once the strip tears. The braces to the previous
 * ring carry bending as plastic axial shortening. These effective member
 * strains describe a folding section, not tensile limits for bulk metal.
 * No changes to stock tanks or the global material table.
 */
export function seamedTank(p: Pick<TankParams, 'radius' | 'length' | 'rings' | 'wallArea' | 'mass'>) {
  const part = tank({ ...p, material: 'aluminium', ringNodes: 8 });
  const rim = part.rings.find(r => r.id === 'top')!.nodes;
  const at = (i: number) => rim[(i + 8) % 8];
  part.hull = part.hull.filter(t => !t.nodes.every(i => rim.includes(i)));
  const width = 0.016 * p.radius;
  const stock = { material: 'aluminium', area: p.wallArea * 0.88, zeta: ZETA_STRUCTURE,
    ring: false, surface: false } as const;
  function bank(side: number) {
    const [a, b, c] = [0.48, 0, -0.48].map(t =>
      part.nodes.push({ ...part.nodes[at(0)], x: t * p.radius, z: side * width / 2 }) - 1);
    const d = at(side), e = at(2 * side), f = at(3 * side);
    function face(i: number, j: number, k: number) {
      part.hull.push({ nodes: side > 0 ? [i, k, j] : [i, j, k], compartment: 0 });
    }
    face(at(0), d, a);
    face(d, e, a);
    face(e, b, a);
    face(e, c, b);
    face(e, f, c);
    face(f, at(4), c);
    for (const [u, v] of [[at(0), a], [d, a], [e, a], [e, b], [e, c], [f, c], [at(4), c],
      [a, b], [b, c], [d, b], [f, b]]) {
      part.beams.push({ ...stock, a: u, b: v, override: { yieldStrain: 0.012, breakStrain: 0.3 } });
    }
    return [a, b, c];
  }
  const left = bank(1), right = bank(-1);
  for (let j = 0; j < left.length; j++) {
    for (const side of [1, -1]) {
      part.beams.push({ ...stock, a: (side === 1 ? left : right)[j], b: at(side * (j + 1)) - 8,
        area: p.wallArea * 0.75, override: { yieldStrain: 0.012, breakStrain: 0.4 } });
    }
  }
  // Identical joints. A nominal 100 mm² wall has 1.7 MN/m per tie,
  // with 5.6 mm travel to yield and 7 mm to failure on a 1 m diameter.
  const ties = stitchPanel(part, 0, at(0), at(4), left, right, { ...stock,
    override: { ea: width * 1.7e6 * (p.wallArea / 1e-4), yieldStrain: 0.7, breakStrain: 0.875 } });
  markSurface(part);
  fitSurfaceRadius(part);
  distributeMass(part, p.mass);
  return { part, rim, left, right, ties };
}
