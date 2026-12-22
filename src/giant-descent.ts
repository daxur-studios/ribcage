// Plan 034. A fictional hydrogen-rich planet. The visual experiment can seek
// freely through a flight because it records the fixed-step solution once.
import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { giantWind, type Storm } from './giant-wind.ts';
import { planetAir, RegionalAir } from './planet-air.ts';
import { World } from './world.ts';

export const radiusM = 70_000_000;
const gravityMS2 = 25;
const read = planetAir({
  radiusM, gravityMS2, pressurePa: 100000, gasConstant: 3600, gamma: 1.4,
  layers: [[-60000, 345], [0, 160], [50000, 120], [300000, 130]],
});

// Entry on the northern flank of the large vortex. Drift is planet-relative.
export const storms: Storm[] = [
  { latitude: -.067, longitude: -.05, drift: .0000013, radius: .24, swirlMS: 150, riseMS: 42 },
  ...Array.from({ length: 16 }, (_, i) => ({
    latitude: [.38, -.48, .24, -.73, .63, -.31, .09, .86][i % 8],
    longitude: ((i * 2.4 + .45) % (2 * Math.PI)) - Math.PI,
    drift: .000001 * (i % 3 ? -1 : 1), radius: .065 + .02 * (i % 4),
    swirlMS: i % 2 ? 85 : -97, riseMS: 12,
  })),
];

// Deck centres in kilometres above the one-bar radius, in descending order.
export const decks = [24, 1, -26];
export interface FlightPoint {
  seconds: number;
  km: number[]; // east, up, south in the tangent frame at entry
  wind: readonly number[];
  bar: number;
  cloudKm: number[][]; // integrated east/south drift per deck
}

export function descent(core: Core): FlightPoint[] {
  const world = new World(core);
  try {
    const b = new CommandBatch();
    b.setPlanet({ centre: [0, -radiusM, 0], radius: radiusM, g0: gravityMS2 });
    for (const x of [-.5, .5]) b.addNode(x, 48000, 0, 1 / 300, .1);
    b.addBeam(0, 1, { rest: 1, compliance: 1e-6, damping: 5, yieldStrain: 5, breakStrain: 10 });
    b.addAeroElement(1, [1, 1, 0, 1, 0]);
    b.addAeroNode(0, 0, 1);
    b.addAeroNode(0, 1, 1);
    b.setAeroFrame(0, [0, 1]);
    if (world.apply(b).rejected) throw Error('Probe setup failed');
    const driver = new RegionalAir(world);
    const points: FlightPoint[] = [];
    const offsets = decks.map(() => [0, 0]);
    // The same prepared field drives both the aerodynamic station and the
    // cloud transport. Sample the latter at 6 Hz over a small tangent patch.
    const at = (seconds: number) => {
      const p = world.positions();
      const centre = [(p[0]+p[3])/2, (p[1]+p[4])/2, (p[2]+p[5])/2] as const;
      const [x, y, z] = centre;
      const wind = giantWind(seconds, storms);
      const sample = read([x, y + radiusM, z], wind);
      if (driver.tick % 10 === 0) {
        points.push({ seconds, km: centre.map(v => v / 1000), wind: sample.wind,
          bar: sample.pressurePa / 100000, cloudKm: offsets.map(d => d.slice()) });
        decks.forEach((h, i) => {
          const v = read([x, radiusM + h * 1000, z], wind).wind;
          offsets[i][0] += v[0] / 6000;
          offsets[i][1] += v[2] / 6000;
        });
      }
      return [{ centre, radiusM: 10, sample }];
    };
    while (driver.tick < 600 * 60) {
      driver.step(at);
      if (points[points.length - 1].km[1] < -43) return points;
    }
    throw Error('Probe did not cross all three decks');
  } finally {
    world.free();
  }
}
