// Plan 042. Compare independent free vessels. Only the outside pressure is prescribed.
import { BEAM_BROKEN, BEAM_YIELDED, CommandBatch, Core, PressureHull, World, assemble, compileCraft, tank } from '../src/index.ts';
import { hullEdges } from '../src/parts/hull.ts';
import { Room } from '../src/gas.ts';
import { seamedTank } from '../src/parts/seamed-panel.ts';
import { cylindricalHull, type Framing } from '../src/parts/cylindrical-hull.ts';

export const specimens = [
  { name: 'Sealed', area: 100, vent: 0 },
  { name: 'Vented', area: 100, vent: 0.1 },
  { name: 'Weakened', area: 45, vent: 0 },
];

type Specimen = typeof specimens[number] & { framing?: Framing };

export const cylinders: Specimen[] = [
  { name: 'Cross-braced', framing: 'braced', area: 400, vent: 0 },
  { name: 'Cabin frames', framing: 'frames', area: 400, vent: 0 },
  { name: 'Skin only', framing: 'skin', area: 400, vent: 0 },
];

// Minimum distance between opposite material points of the middle ring.
// Independent of the craft pose. This is not a measure of walkable clearance.
export function middleSpan(points: Float64Array, n: number) {
  const first = (points.length / 3 - n) / 2;
  let min = Infinity;
  for (let i = first; i < first + n / 2; i++) {
    const a = 3 * i, b = 3 * (i + n / 2);
    min = Math.min(min, Math.hypot(points[a] - points[b], points[a+1] - points[b+1], points[a+2] - points[b+2]));
  }
  return min;
}

export function recordTank(core: Core, specimen: Specimen, rise = 30, peakBar = specimen.framing ? 1.45 : 3.8,
  ringNodes = specimen.framing ? 16 : 8, seamed = false) {
  const params = { radius: 0.5, length: 1.4, rings: 4, wallArea: specimen.area * 1e-6, mass: 120 };
  const panel = seamed && !specimen.framing ? seamedTank(params) : null;
  const part = specimen.framing ? cylindricalHull({ ...params, radius: 1.5, length: 6, rings: 7, mass: 3000, ringNodes },
    specimen.framing) : panel?.part ?? tank({ ...params, ringNodes, material: 'aluminium' });
  const craft = assemble({ root: 'body', parts: [{ id: 'body', part }], joins: [] });
  const edges = craft.hull.map(hullEdges(craft));
  const batch = new CommandBatch();
  batch.setPlanet({ centre: [0, -10000, 0], radius: 1000, g0: 0 });
  compileCraft(batch, craft, { hull: true });
  const world = new World(core);
  try {
    if (world.apply(batch).rejected) throw Error('Tank assembly failed');
    const gas = new PressureHull(world, 0, 100000);
    const gauge = new Room(1, 0);
    // Read after the solve so a newly torn face and the first breach agree.
    // The gas can only start to flow through that opening on the next step.
    function sample(bar: number) {
      const surface = core.pressureSurface(world.host, 0);
      if (!surface) throw Error('Trial exceeded the connected compartment range');
      const [volume, opening] = surface;
      gauge.volume = volume;
      gauge.kg = gas.kg;
      const { flags } = world.snapshot().beams;
      const torn = edges.map(ids => ids.some(id => (flags[id] & BEAM_BROKEN) !== 0));
      const points = world.positions();
      // Displacement of seam midpoint from rim centroid, invariant under free spin.
      const dent = panel ? Math.hypot(...[0, 1, 2].map(k => {
        const at = (n: number) => points[3 * n + k];
        return (at(panel.left[1]) + at(panel.right[1])) / 2 -
          panel.rim.reduce((sum, i) => sum + at(i), 0) / panel.rim.length;
      })) : 0;
      return { bar, inside: gauge.pressure / 1e5, kg: gas.kg, volume, opening, torn, flags,
        span: specimen.framing ? middleSpan(points, ringNodes) : 0,
        points, dent, yielded: flags.filter(f => f & BEAM_YIELDED).length,
        broken: flags.filter(f => f & BEAM_BROKEN).length };
    }
    const frames = [sample(1)];
    for (let t = 1; t <= 2 * rise + 60; t++) {
      const bar = 1 + (peakBar - 1) * Math.max(0, 1 - Math.abs(t - rise) / rise);
      if (!gas.apply(bar * 1e5, specimen.vent)) throw Error('Tank lost its enclosure');
      world.step();
      frames.push(sample(bar));
    }
    return { specimen, craft, panel, frames, rise, ringNodes, breach: frames.findIndex(f => f.opening > 0) };
  } finally {
    world.free();
  }
}

export type Trial = ReturnType<typeof recordTank>;
export type Frame = Trial['frames'][number];
