// Synthetic giant for Plan 034. All angles are radians in the climate
// frame. A storm follows a parallel at a signed angular speed.
import type { ClimateWind } from './planet-air.ts';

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
  // Solve haversine(distance) <= haversine(radius) for longitude.
  const gap = Math.abs(site.latitude - storm.latitude);
  if (gap > storm.radius) return null;
  const scale = Math.cos(site.latitude) * Math.cos(storm.latitude);
  const room = Math.sin(storm.radius / 2) ** 2 - Math.sin(gap / 2) ** 2;
  if (room >= scale || scale < Number.EPSILON) return from;
  const half = 2 * Math.asin(Math.sqrt(room / scale));
  const delta = (site.longitude - longitudeAt(storm, from / 60)) * Math.sign(storm.drift || 1);
  const ahead = ((delta % turn) + turn) % turn;
  if (Math.min(ahead, turn - ahead) <= half + 1e-12) return from;
  if (!storm.drift) return null;
  // Err on the early side when an exact entry tick rounds up.
  const ticks = (ahead - half - 1e-12) * 60 / Math.abs(storm.drift);
  return ticks > until - from ? null : from + Math.floor(ticks);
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
