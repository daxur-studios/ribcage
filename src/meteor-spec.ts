/** Unified deterministic Meteor / Impact Specification and swept Mach cone arrival law (Stage 3).
 * Resolves a preset + optional independent trajectory parameters into one specification driving
 * Blast, Ground Wave, Shared Air BlastWind, Crater presentation, and directional Ejecta. */
import { WAVE_IMPACT, WAVE_QUAKE } from './ground-wave.ts';
import type { Vec } from './structures.ts';

export type ImpactSource = 'meteor' | 'airburst' | 'quake' | 'volcano' | 'burst';
export type ImpactScale = 'small' | 'medium' | 'large';

export interface MeteorParams {
  size?: number;
  angleDeg?: number;
  burstAltitude?: number;
}

export interface CraterSpec {
  origin: Vec;
  radius: number;
  depth: number;
  molten: boolean;
  startTick: number;
}

export interface BlastWindSpec {
  origin: Vec;
  radius: number;
  outwardSpeed: number;
  outwardDuration: number;
  riseSpeed: number;
  recoveryDuration: number;
}

export interface EjectaSpec {
  downrangeDir: [number, number];
  /** Directional bias in `[0, 1]`, proportional to `cos(angleDeg)` for shallow entries. */
  angleBias: number;
  hotRatio: number;
}

export interface ResolvedImpactSpec {
  source: ImpactSource;
  scale: ImpactScale;
  origin: Vec;
  groundWave?: {
    kind: typeof WAVE_IMPACT | typeof WAVE_QUAKE;
    peakSpeed: number;
    radius: number;
    duration: number;
    seed: number;
  };
  blastWind?: BlastWindSpec;
  crater?: CraterSpec;
  ejecta: EjectaSpec;
  mushroom: boolean;
}

export interface MeteorTrail {
  startPos: Vec;
  endPos: Vec;
  dir: Vec;
  length: number;
  speed: number;
  angleDeg: number;
  startTick: number;
  impactTick: number;
}

const SCALE_PARAMS: Record<ImpactScale, { radius: number; size: number }> = {
  small: { radius: 14, size: 1.1 },
  medium: { radius: 28, size: 1.8 },
  large: { radius: 54, size: 2.7 },
};

/** Closed-form earliest acoustic arrival time (s) at ground point `p` from a finite supersonic
 * entry segment `x0 + s * dir` (`0 <= s <= length`, unit `dir`, speed `speed`, start time `t0`).
 * For `M = speed / soundSpeed > 1`, the stationary point is `s* = clamp(q - rho / sqrt(M^2 - 1), 0, length)`.
 * For subsonic speeds (`M <= 1`), evaluates the segment endpoints. */
export function machArrivalTime(
  p: Vec,
  x0: Vec,
  dir: Vec,
  length: number,
  speed: number,
  soundSpeed: number,
  t0 = 0,
): number {
  if (!(length > 0) || !(speed > 0) || !(soundSpeed > 0)) return Infinity;
  const rx = p[0] - x0[0];
  const ry = p[1] - x0[1];
  const rz = p[2] - x0[2];
  const evalAt = (s: number) => {
    const dx = rx - dir[0] * s;
    const dy = ry - dir[1] * s;
    const dz = rz - dir[2] * s;
    return t0 + s / speed + Math.hypot(dx, dy, dz) / soundSpeed;
  };
  const tStart = evalAt(0);
  const tEnd = evalAt(length);
  let best = tStart < tEnd ? tStart : tEnd;
  const mach = speed / soundSpeed;
  if (mach > 1.0001) {
    const q = rx * dir[0] + ry * dir[1] + rz * dir[2];
    const px = rx - dir[0] * q;
    const py = ry - dir[1] * q;
    const pz = rz - dir[2] * q;
    const rho = Math.hypot(px, py, pz);
    const sStar = Math.max(0, Math.min(length, q - rho / Math.sqrt(mach * mach - 1)));
    const tStar = evalAt(sStar);
    if (tStar < best) best = tStar;
  }
  return best;
}

/** Resolves a single deterministic impact specification from source, scale, impact origin,
 * optional incoming velocity, and tick. */
export function resolveImpactSpec(
  source: ImpactSource,
  scale: ImpactScale,
  origin: Vec,
  tick: number,
  entryVel?: Vec,
  params?: MeteorParams,
  airbursted = false,
): ResolvedImpactSpec {
  const base = SCALE_PARAMS[scale];
  const size = params?.size ?? base.size;
  const radius = base.radius;

  let downrangeDir: [number, number] = [1, 0];
  let angleBias = 0;
  if (entryVel) {
    const horiz = Math.hypot(entryVel[0], entryVel[2]);
    const total = Math.hypot(entryVel[0], entryVel[1], entryVel[2]);
    if (horiz > 1e-4 && total > 1e-4) {
      downrangeDir = [entryVel[0] / horiz, entryVel[2] / horiz];
      // cos(entryAngleAboveHorizontal) = horiz / total; only apply explicit bias when angleDeg
      // was requested or entry is noticeably oblique (< 65 deg).
      const cosAngle = horiz / total;
      if (params?.angleDeg !== undefined) {
        angleBias = Math.max(0, Math.min(0.85, cosAngle));
      } else if (cosAngle > 0.42) {
        angleBias = Math.max(0, Math.min(0.85, cosAngle * 0.7));
      }
    }
  }

  const hotRatio = scale === 'large' ? 0.75 : scale === 'medium' ? 0.35 : 0.15;
  const ejecta: EjectaSpec = { downrangeDir, angleBias, hotRatio };

  if (source === 'quake') {
    return {
      source,
      scale,
      origin,
      groundWave: {
        kind: WAVE_QUAKE,
        peakSpeed: 2.4 + size * 1.4,
        radius: radius * 1.6,
        duration: 1.2 + size * 0.4,
        seed: 42,
      },
      ejecta: { downrangeDir: [1, 0], angleBias: 0, hotRatio: 0 },
      mushroom: false,
    };
  }

  const isAirburst = source === 'airburst' || airbursted;
  const isGroundHit = !isAirburst;
  const large = scale === 'large';
  const medium = scale === 'medium';

  const groundWave =
    !isAirburst && isGroundHit
      ? {
          kind: WAVE_IMPACT as typeof WAVE_IMPACT,
          peakSpeed: 2.8 + size * 1.6,
          radius: radius * 1.35,
          duration: 0.14,
          seed: 1,
        }
      : undefined;

  const blastWind: BlastWindSpec = {
    origin: [...origin] as Vec,
    radius: radius * (isAirburst ? 1.55 : large ? 1.5 : 1.25),
    outwardSpeed: isAirburst ? 42 + size * 14 : large ? 78 : medium ? 48 : 26,
    outwardDuration: large ? 0.9 : medium ? 0.55 : 0.3,
    riseSpeed: large && !isAirburst ? 24 : medium && !isAirburst ? 10 : 0,
    recoveryDuration: large && !isAirburst ? 5.5 : medium && !isAirburst ? 2.2 : 0,
  };

  const crater: CraterSpec | undefined =
    !isAirburst && isGroundHit && (source === 'meteor' || source === 'burst')
      ? {
          origin: [origin[0], 0, origin[2]],
          radius: large ? 7.6 : medium ? 4.4 : 2.5,
          depth: large ? 1.8 : medium ? 0.9 : 0.45,
          molten: large,
          startTick: tick,
        }
      : undefined;

  return {
    source,
    scale,
    origin,
    groundWave,
    blastWind,
    crater,
    ejecta,
    mushroom: large && !isAirburst,
  };
}
