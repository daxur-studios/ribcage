// All angles are radians in the climate frame. A storm follows a
// parallel at a signed angular speed.
import { type AirColumn, type AirForecast, type AirRegion, type ClimateWind, type PlanetAir, planetAir } from './planet-air.ts';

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

/** Unit direction in climate axes. Compare chord to straight-line distance
 * on the unit sphere. The source track starts at the revision's first tick. */
export interface StormEye {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly chord: number;
  readonly storm: Readonly<Storm>;
}

/** Global background at one date, independent of the active physics sites.
 * Local receivers still see regional averaging, blends and native weather. */
export interface StormFrame {
  readonly eyes: readonly StormEye[];
  readonly wind: ClimateWind;
  /** Planet-relative metres in Ribcage axes, including below the reference level. */
  sample(offsetM: AirRegion['centre']): PlanetAir;
}

export interface StormTimeline extends Required<AirForecast> {
  /** Seek without stepping the world. After a step, display driver.tick - 1. */
  frameAtTick(tick: number): StormFrame;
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

export interface StormSite extends Omit<AirRegion, 'sample'> {
  /** Move the sampling window along a parallel in radians/s, east positive.
   * This moves only the climate window. Vehicles still follow physics. */
  drift?: number;
}

/** Each ball receives its centre's sample. For drifting sites, predict
 * weather relative to the centre and check the whole window's path against
 * parked loads. Without a spatial query use ordinary climate steps. */
export function stormRegions(column: AirColumn, planetCentre: AirRegion['centre'],
    sites: readonly StormSite[], storms: readonly Storm[], jetMS = 100): AirForecast & { frameAt(seconds: number): StormFrame } {
  if (sites.length > 32) throw new RangeError('Too many air regions');
  const read = planetAir(column);
  const tracks = storms.map(s => Object.freeze({ ...s }));
  const initial = giantWind(0, tracks, jetMS);
  const paths: { storm: Storm; longitude: number; half: number; bit: number; moving: boolean }[] = [];
  const [cx, cy, cz] = planetCentre;
  const windows = sites.map(({ centre: [x, y, z], radiusM, blendM, drift = 0 }, i) => {
    const edge = blendM ?? 0;
    if (!Number.isFinite(drift) || !(radiusM > 0 && radiusM ** 2 > 0 && Number.isFinite(radiusM ** 2)) ||
        !Number.isFinite(edge) || edge < 0 || edge > radiusM) {
      throw new RangeError('Invalid storm site');
    }
    const offset = [x - cx, y - cy, z - cz] as const;
    const sample = read(offset, initial);
    const longitude = Math.atan2(offset[0], offset[1]);
    const parallel = Math.hypot(offset[0], offset[1]);
    const latitude = Math.atan2(-offset[2], parallel);
    const speed = parallel * Math.abs(drift);
    if (sample.densityKgM3 > 0) {
      for (const storm of tracks) {
        if (!storm.swirlMS && !storm.riseMS) continue;
        const relative = speed ? { ...storm, drift: storm.drift - drift } : storm;
        if (!relative.drift) continue;
        const half = longitudeSpan(storm, { latitude, longitude });
        if (half !== null) paths.push({ storm: relative, longitude, half, bit: 1 << i, moving: speed > 0 });
      }
    }
    const start = { centre: [x, y, z] as const, offset };
    const position = (seconds: number) => {
      if (!speed || !seconds) return start;
      const a = (drift * seconds) % turn;
      const c = Math.cos(a), s = Math.sin(a);
      const dx = offset[0] * c + offset[1] * s, dy = offset[1] * c - offset[0] * s;
      return { centre: [cx + dx, cy + dy, z] as const, offset: [dx, dy, offset[2]] as const };
    };
    return { radiusM, blendM, position, speed, scale: Math.abs(x) + Math.abs(y) + parallel };
  });
  const moving = windows.filter(w => w.speed > 0);
  // A moving window can jump only through empty space, even in a storm.
  // If occupied it must already step, regardless of the entry prediction.
  const fixed = paths.filter(p => !p.moving);
  // During live motion only sub-tick crossings need a separate check.
  const fast = paths.filter(({ storm, half }) => half > 0 && Math.abs(storm.drift) / 60 >= 2 * half);
  return {
    frameAt(seconds) {
      const eyes = stormEyes(seconds, tracks);
      const wind = windFromEyes(eyes, jetMS);
      return { eyes, wind, sample: offset => read(offset, wind) };
    },
    at(seconds) {
      const wind = giantWind(seconds, tracks, jetMS);
      return windows.map(({ position, radiusM, blendM }) => {
        const { centre, offset } = position(seconds);
        return { centre, radiusM, blendM, sample: read(offset, wind) };
      });
    },
    stop(from, through, clear) {
      let tick = through, swept = 0;
      if (through > from) {
        for (const { storm, longitude, half } of fixed) {
          const hit = entry(storm, longitude, half, from, through);
          if (hit !== null && hit < tick) tick = hit;
          if (tick === from) break;
        }
        for (const w of moving) {
          if (tick === from || !clear) { tick = from; break; }
          // Arc length bounds displacement even across the seam or many
          // revolutions. Grow a local query before bisecting the first
          // possible contact, so a long deadline needn't scan the planet.
          const pad = 32 * Number.EPSILON * (w.scale + w.speed * (through / 60));
          const limit = tick - from;
          let lo = 0, hi = 1;
          // Centring on the middle of the arc excludes stations behind
          // us. Every sample is at most half the arc length from here.
          const free = (n: number) => {
            const halfSeconds = n / 120;
            const centre = w.position(from / 60 + halfSeconds).centre;
            return clear(...centre, w.radiusM + pad + w.speed * halfSeconds);
          };
          while (free(hi)) {
            lo = hi;
            if (hi === limit) break;
            hi = Math.min(limit, hi * 4);
          }
          while (hi - lo > 1) {
            const mid = lo + Math.floor((hi - lo) / 2);
            if (free(mid)) lo = mid;
            else hi = mid;
          }
          tick = from + lo;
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

export interface StormRevision {
  /** Inclusive 60 Hz date. Centres and longitudes are poses at this date. */
  tick: number;
  column: AirColumn;
  sites: readonly StormSite[];
  storms: readonly Storm[];
  jetMS?: number;
}

/** Complete, piecewise climate snapshots, saved by the host. A new
 * revision replaces the previous one exactly at its first tick. Never
 * project a cancelled storm or interpolate a site edit across the cut. */
export function stormTimeline(centre: AirRegion['centre'], revisions: readonly StormRevision[]): StormTimeline {
  if (revisions[0]?.tick !== 0) throw new RangeError('Missing initial climate');
  const spans = revisions.map(({ tick, column, sites, storms, jetMS }, i) => {
    if (!Number.isSafeInteger(tick) || (i && tick <= revisions[i - 1].tick)) {
      throw new RangeError('Invalid climate revision date');
    }
    return { tick, field: stormRegions(column, centre, sites, storms, jetMS) };
  });
  const index = (tick: number) => {
    let lo = 0, hi = spans.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (spans[mid].tick <= tick) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const atTick = (tick: number) => {
    const span = spans[index(tick)];
    return span.field.at((tick - span.tick) / 60);
  };
  return {
    atTick,
    frameAtTick(tick) {
      if (!Number.isSafeInteger(tick) || tick < 0) throw new RangeError('Invalid climate date');
      const span = spans[index(tick)];
      return span.field.frameAt((tick - span.tick) / 60);
    },
    at(seconds) {
      const nearest = Math.round(seconds * 60);
      if (seconds === nearest / 60) return atTick(nearest);
      const span = spans[index(seconds * 60)];
      return span.field.at(seconds - span.tick / 60);
    },
    stop(from, through, clear) {
      const i = index(from);
      const { tick: start, field } = spans[i];
      const last = i + 1 < spans.length ? Math.min(through, spans[i + 1].tick - 1) : through;
      const { tick, swept } = field.stop(from - start, last - start, clear);
      return { tick: start + tick, swept };
    },
  };
}

/** Alternating east/west jets, altitude shear, drifting vortices with
 * rising cores and sinking rims. Prepare once per date for all sites.
 * Each storm vanishes smoothly at its edge. No longitude seam. */
export function giantWind(seconds: number, storms: readonly Storm[], jetMS = 100): ClimateWind {
  if (!Number.isFinite(jetMS)) throw new RangeError('Invalid jet');
  return windFromEyes(stormEyes(seconds, storms), jetMS);
}

/** Positions for the wind solver and any host's cloud renderer. */
export function stormEyes(seconds: number, storms: readonly Storm[]): StormEye[] {
  if (!Number.isFinite(seconds)) throw new RangeError('Invalid date');
  return storms.map(s => {
    checkStorm(s);
    const lon = longitudeAt(s, seconds);
    const c = Math.cos(s.latitude);
    return { x: c * Math.sin(lon), y: Math.sin(s.latitude), z: c * Math.cos(lon),
      chord: 2 * Math.sin(s.radius / 2), storm: s };
  });
}

function windFromEyes(eyes: readonly StormEye[], jetMS: number): ClimateWind {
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
      const spin = eye.storm.swirlMS * shear * (25 * Math.sqrt(5) / 16) * edge / eye.chord;
      const lift = eye.storm.riseMS * (1 - 4 * t) * edge;
      x += spin * (eye.y * p.z - eye.z * p.y) + lift * p.x;
      y += spin * (eye.z * p.x - eye.x * p.z) + lift * p.y;
      z += spin * (eye.x * p.y - eye.y * p.x) + lift * p.z;
    }
    return { x, y, z };
  };
}
