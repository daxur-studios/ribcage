// Synthetic giant for Plan 034. All angles are radians in the climate
// frame. A storm follows a parallel at a signed angular speed.
import { type AirColumn, type AirForecast, type AirRegion, type ClimateWind, planetAir } from './planet-air.ts';

export interface Site {
  latitude: number;
  longitude: number;
}

export interface Storm extends Site {
  drift: number; // radians/s
  radius: number; // angular footprint
  swirlMS: number;
  riseMS: number;
}

const turn = 2 * Math.PI;
const longitudeAt = (s: Storm, seconds: number) => s.longitude + (s.drift * seconds) % turn;
function checkStorm(s: Storm) {
  if (![s.latitude, s.longitude, s.drift, s.radius, s.swirlMS, s.riseMS].every(Number.isFinite) ||
      Math.abs(s.latitude) > Math.PI / 2 || s.radius <= 0 || s.radius > Math.PI) {
    throw new RangeError('Invalid storm');
  }
}

/** First possible contact with a fixed site in [from, until], in 60 Hz
 * ticks. Stop on or before entry so normal stepping sees the whole event.
 * This is only a bound on these storms, not permission to skip live physics. */
export function stormStop(storm: Storm, site: Site, from: number, until: number): number | null {
  checkStorm(storm);
  if (![from, until].every(Number.isSafeInteger) || from < 0 || from > until ||
      ![site.latitude, site.longitude].every(Number.isFinite) || Math.abs(site.latitude) > Math.PI / 2) {
    throw new RangeError('Invalid site or date');
  }
  const half = longitudeSpan(storm, site);
  return half === null ? null : entry(storm, site.longitude, half, from, until);
}

// Solve haversine(distance) <= haversine(radius) for longitude.
function longitudeSpan(storm: Storm, site: Site) {
  const gap = Math.abs(site.latitude - storm.latitude);
  if (gap > storm.radius) return null;
  const scale = Math.cos(site.latitude) * Math.cos(storm.latitude);
  const room = Math.sin(storm.radius / 2) ** 2 - Math.sin(gap / 2) ** 2;
  if (room >= scale || scale < Number.EPSILON) return Math.PI;
  return 2 * Math.asin(Math.sqrt(room / scale));
}

function distanceAhead(storm: Storm, longitude: number, tick: number) {
  const delta = (longitude - longitudeAt(storm, tick / 60)) * Math.sign(storm.drift || 1);
  return ((delta % turn) + turn) % turn;
}

function entry(storm: Storm, longitude: number, half: number, from: number, until: number) {
  const ahead = distanceAhead(storm, longitude, from);
  // Phase resolution declines at very late dates. Expand the bound only,
  // never the wind footprint.
  const slack = 1e-12 + 8 * Number.EPSILON * (Math.abs(storm.longitude) + Math.abs(storm.drift) * (until / 60));
  if (Math.min(ahead, turn - ahead) <= half + slack) return from;
  if (!storm.drift) return null;
  // Err on the early side when an exact entry tick rounds up.
  const ticks = (ahead - half - slack) * 60 / Math.abs(storm.drift);
  return ticks > until - from ? null : from + Math.floor(ticks);
}

/** Fixed occupied regions on a sphere. Each ball receives its centre's
 * sample, so forecast those exact directions. Rebuild on site, track,
 * column or origin edits. The date is always supplied by RegionalAir. */
export function stormRegions(column: AirColumn, planetCentre: AirRegion['centre'],
    sites: readonly Omit<AirRegion, 'sample'>[], storms: readonly Storm[], jetMS = 100): AirForecast {
  if (sites.length > 32) throw new RangeError('Too many air regions');
  const read = planetAir(column);
  const tracks = storms.map(s => ({ ...s }));
  const initial = giantWind(0, tracks, jetMS);
  const paths: { storm: Storm; longitude: number; half: number; bit: number }[] = [];
  const windows = sites.map(({ centre: [x, y, z], radiusM, blendM }, i) => {
    const offset = [x - planetCentre[0], y - planetCentre[1], z - planetCentre[2]] as const;
    const sample = read(offset, initial);
    const longitude = Math.atan2(offset[0], offset[1]);
    const latitude = Math.atan2(-offset[2], Math.hypot(offset[0], offset[1]));
    if (sample.densityKgM3 > 0) {
      for (const storm of tracks) {
        if (!storm.drift || (!storm.swirlMS && !storm.riseMS)) continue;
        const half = longitudeSpan(storm, { latitude, longitude });
        if (half !== null) paths.push({ storm, longitude, half, bit: 1 << i });
      }
    }
    return { centre: [x, y, z] as const, radiusM, blendM, offset };
  });
  // During live motion only sub-tick crossings need a separate check.
  const fast = paths.filter(({ storm, half }) => half > 0 && Math.abs(storm.drift) / 60 >= 2 * half);
  return {
    at(seconds) {
      const wind = giantWind(seconds, tracks, jetMS);
      return windows.map(({ offset, centre, radiusM, blendM }) =>
        ({ centre, radiusM, blendM, sample: read(offset, wind) }));
    },
    stop(from, through) {
      let tick = through, swept = 0;
      if (through > from) {
        for (const { storm, longitude, half } of paths) {
          const hit = entry(storm, longitude, half, from, through);
          if (hit !== null && hit < tick) tick = hit;
          if (tick === from) break;
        }
      }
      // An entire passage between samples gives no endpoint force.
      // Still wake any parked group exposed to that region.
      for (const { storm, longitude, half, bit } of fast) {
        const ahead = distanceAhead(storm, longitude, tick);
        if (ahead >= half && ahead + half <= Math.abs(storm.drift) / 60) swept |= bit;
      }
      return { tick, swept: swept >>> 0 };
    },
  };
}

/** Alternating east/west jets, altitude shear, drifting vortices with
 * rising cores and sinking rims. Prepare once per date for all sites.
 * Each storm vanishes smoothly at its edge. No longitude seam. */
export function giantWind(seconds: number, storms: readonly Storm[], jetMS = 100): ClimateWind {
  if (!Number.isFinite(seconds) || !Number.isFinite(jetMS)) throw new RangeError('Invalid date or jet');
  const eyes = storms.map(s => {
    checkStorm(s);
    const lon = longitudeAt(s, seconds);
    const c = Math.cos(s.latitude);
    return { x: c * Math.sin(lon), y: Math.sin(s.latitude), z: c * Math.cos(lon),
      chord: 2 * Math.sin(s.radius / 2), s };
  });
  return (p, _clearance, altitudeM) => {
    const shear = 1 + .45 * Math.tanh(altitudeM / 15000);
    const jet = jetMS * Math.cos(6 * Math.PI * p.y) * shear;
    let x = p.z * jet, y = 0, z = -p.x * jet;
    for (const eye of eyes) {
      const d2 = (p.x - eye.x) ** 2 + (p.y - eye.y) ** 2 + (p.z - eye.z) ** 2;
      if (d2 >= eye.chord ** 2) continue;
      const t = d2 / eye.chord ** 2;
      const edge = (1 - t) ** 2;
      // r (1-r²)² peaks at 1/sqrt(5). Vertical flux integrates to zero
      // across the cap since the area element is proportional to dt.
      const spin = eye.s.swirlMS * shear * (25 * Math.sqrt(5) / 16) * edge / eye.chord;
      const lift = eye.s.riseMS * (1 - 4 * t) * edge;
      x += spin * (eye.y * p.z - eye.z * p.y) + lift * p.x;
      y += spin * (eye.z * p.x - eye.x * p.z) + lift * p.y;
      z += spin * (eye.x * p.y - eye.y * p.x) + lift * p.z;
    }
    return { x, y, z };
  };
}
