// Plan 042. Compare independent free vessels. Only the outside pressure is prescribed.
import { BEAM_BROKEN, BEAM_YIELDED, CommandBatch, Core, PressureHull, World, assemble, compileCraft, tank } from '../src/index.ts';
import { hullEdges } from '../src/parts/hull.ts';
import { Room } from '../src/gas.ts';

export const specimens = [
  { name: 'Sealed', area: 100, vent: 0 },
  { name: 'Vented', area: 100, vent: 0.1 },
  { name: 'Weakened', area: 45, vent: 0 },
];

export function recordTank(core: Core, specimen: typeof specimens[number], rise = 30, peakBar = 3.8, ringNodes = 8) {
  const part = tank({ radius: 0.5, length: 1.4, ringNodes, rings: 4, material: 'aluminium',
    wallArea: specimen.area * 1e-6, mass: 120 });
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
      return { bar, inside: gauge.pressure / 1e5, kg: gas.kg, volume, opening, torn, flags,
        points: world.positions(), yielded: flags.filter(f => f & BEAM_YIELDED).length,
        broken: flags.filter(f => f & BEAM_BROKEN).length };
    }
    const frames = [sample(1)];
    for (let t = 1; t <= 2 * rise + 60; t++) {
      const bar = 1 + (peakBar - 1) * Math.max(0, 1 - Math.abs(t - rise) / rise);
      if (!gas.apply(bar * 1e5, specimen.vent)) throw Error('Tank lost its enclosure');
      world.step();
      frames.push(sample(bar));
    }
    return { specimen, craft, frames, rise, breach: frames.findIndex(f => f.opening > 0) };
  } finally {
    world.free();
  }
}

export type Trial = ReturnType<typeof recordTank>;
export type Frame = Trial['frames'][number];
