/** Shared analytic Ground Wave mirror and FractureCity foundation-shear bridge (Stage 1).
 * Matches `core/src/ground_wave.rs` so earthquakes and meteor ground shocks use one wave
 * description across both the Rust core and `FractureCity` masonry buildings. */
import { memberMass, type FractureCity } from './fracture.ts';
import type { Contact } from './rubble.ts';
import type { Site, Vec } from './structures.ts';

export const WAVE_IMPACT = 1;
export const WAVE_QUAKE = 2;
export const GROUND_WAVE_WAKE_SPEED = 0.05;
export const GROUND_WAVE_REF_DIST = 10;
export const IMPACT_WAVE_SPEED = 400;
export const QUAKE_P_SPEED = 500;
export const QUAKE_S_SPEED = 260;

const STEP_SECONDS = 1 / 60;

export interface GroundWaveSpec {
  kind: typeof WAVE_IMPACT | typeof WAVE_QUAKE;
  seed: number;
  origin: Vec;
  peakSpeed: number;
  radius: number;
  duration: number;
  startTick: number;
}

export function effDuration(w: GroundWaveSpec): number {
  return w.duration > STEP_SECONDS ? w.duration : STEP_SECONDS;
}

export function waveExpired(w: GroundWaveSpec, tick: number): boolean {
  if (tick < w.startTick) return false;
  const t = (tick - w.startTick) * STEP_SECONDS;
  const slow = w.kind === WAVE_QUAKE ? QUAKE_S_SPEED : IMPACT_WAVE_SPEED;
  return t > w.radius / slow + effDuration(w) + STEP_SECONDS;
}

export function waveAttenuation(w: GroundWaveSpec, r: number): number {
  if (!(r < w.radius) || !(w.radius > 0)) return 0;
  const tail = 1 - r / w.radius;
  return (tail * tail) / (1 + r / GROUND_WAVE_REF_DIST);
}

export function peakSpeedInSphere(w: GroundWaveSpec, centre: Vec, boundRadius: number, tick: number): number {
  if (tick < w.startTick || !(w.peakSpeed > 0) || !(w.radius > 0)) return 0;
  const dx = centre[0] - w.origin[0];
  const dz = centre[2] - w.origin[2];
  const dist = Math.hypot(dx, dz);
  const rNear = dist > boundRadius ? dist - boundRadius : 0;
  if (rNear >= w.radius) return 0;
  const rFar = dist + boundRadius;
  const t0 = (tick - w.startTick) * STEP_SECONDS;
  const t1 = t0 + STEP_SECONDS;
  const fast = w.kind === WAVE_QUAKE ? QUAKE_P_SPEED : IMPACT_WAVE_SPEED;
  const slow = w.kind === WAVE_QUAKE ? QUAKE_S_SPEED : IMPACT_WAVE_SPEED;
  if (t1 < rNear / fast || t0 > rFar / slow + effDuration(w)) return 0;
  return w.peakSpeed * waveAttenuation(w, rNear);
}

export function waveVelocityAt(w: GroundWaveSpec, p: Vec, t: number): Vec {
  if (!(t >= 0) || !(w.peakSpeed > 0) || !(w.radius > 0)) return [0, 0, 0];
  const dx = p[0] - w.origin[0];
  const dz = p[2] - w.origin[2];
  const r = Math.hypot(dx, dz);
  const att = waveAttenuation(w, r);
  if (!(att > 0)) return [0, 0, 0];
  const rx = r > 1e-6 ? dx / r : 1;
  const rz = r > 1e-6 ? dz / r : 0;
  const dur = effDuration(w);

  if (w.kind === WAVE_IMPACT) {
    const u = (t - r / IMPACT_WAVE_SPEED) / dur;
    if (!(u > 0 && u < 1)) return [0, 0, 0];
    const s = Math.sin(Math.PI * u);
    const amp = w.peakSpeed * att;
    const vRad = amp * s * s;
    const vUp = amp * 0.75 * Math.sin(2 * Math.PI * u) * s;
    return [rx * vRad, vUp, rz * vRad];
  }

  if (w.kind === WAVE_QUAKE) {
    const amp = w.peakSpeed * att;
    let vx = 0, vy = 0, vz = 0;
    const theta = (w.seed % 360) * (Math.PI / 180);
    const sx = Math.cos(theta), sz = Math.sin(theta);
    const tx = -rz, tz = rx;

    const pDur = Math.max(dur * 0.6, STEP_SECONDS);
    const tp = t - r / QUAKE_P_SPEED;
    if (tp > 0 && tp < pDur) {
      const up = tp / pDur;
      const vp = amp * 0.35 * Math.sin(Math.PI * up) * Math.exp(-2 * up) * Math.sin(2 * Math.PI * 5.2 * tp + theta);
      vx += rx * vp * 0.7;
      vz += rz * vp * 0.7;
      vy += vp;
    }

    const ts = t - r / QUAKE_S_SPEED;
    if (ts > 0 && ts < dur) {
      const us = ts / dur;
      const ramp = us < 0.12 ? us / 0.12 : 1;
      const env = ramp * (1 - us) * Math.exp(-1.8 * us);
      const w1 = Math.sin(2 * Math.PI * 2.4 * ts + theta);
      const w2 = Math.cos(2 * Math.PI * 4.1 * ts - 0.5 * theta);
      const vShear = amp * env * (0.72 * w1 + 0.28 * w2);
      const vTrans = amp * env * 0.45 * Math.sin(2 * Math.PI * 3.1 * ts + 1.3 + theta);
      const vVert = amp * env * 0.32 * Math.cos(2 * Math.PI * 3.6 * ts + theta);
      vx += sx * vShear + tx * vTrans;
      vz += sz * vShear + tz * vTrans;
      vy += vVert;
    }
    return [vx, vy, vz];
  }
  return [0, 0, 0];
}

export function sampleWaveStep(w: GroundWaveSpec, p: Vec, tick: number): Vec {
  if (tick < w.startTick) return [0, 0, 0];
  const t0 = (tick - w.startTick) * STEP_SECONDS;
  const v0 = waveVelocityAt(w, p, t0);
  const vm = waveVelocityAt(w, p, t0 + 0.5 * STEP_SECONDS);
  const v1 = waveVelocityAt(w, p, t0 + STEP_SECONDS);
  return [
    (v0[0] + 4 * vm[0] + v1[0]) / 6,
    (v0[1] + 4 * vm[1] + v1[1]) / 6,
    (v0[2] + 4 * vm[2] + v1[2]) / 6,
  ];
}

function toLocalDir(s: Site, [x, y, z]: Vec): Vec {
  return s.turn ? [-z, y, x] : [x, y, z];
}

/** Applies multi-point foundation shear from active ground waves to ground-floor members of
 * `FractureCity`. Each ground-floor support samples the wave at its own world `(x, z)` footprint
 * so buildings experience differential base shear instead of uniform translation.
 * Returns the number of building sites woken/hit this tick. */
export function applyGroundWavesToCity(
  city: FractureCity,
  waves: GroundWaveSpec[],
  tick: number,
  shearThreshold = 0.35,
): number {
  if (!waves.length) return 0;
  let affected = 0;
  for (let id = 0; id < city.sites.length; id++) {
    const s = city.sites[id];
    const siteCentre: Vec = [s.x, 0, s.z];
    let peak = 0;
    for (const w of waves) {
      const p = peakSpeedInSphere(w, siteCentre, 6, tick);
      if (p > peak) peak = p;
    }
    if (peak < shearThreshold) continue;

    const hits: Contact[] = [];
    const damaged = city.damaged.get(id);
    for (let member = 0; member < s.model.parts.length; member++) {
      const p = s.model.parts[member];
      // Ground-floor foundation members only (no lower supports, resting on ground).
      if (!p.solid || p.fixed || p.supports.length > 0) continue;
      const live = damaged?.remaining.get(member) ?? [p.solid];
      if (!live.length) continue;

      const wx = s.x + (s.turn ? p.center[2] : p.center[0]);
      const wz = s.z + (s.turn ? -p.center[0] : p.center[2]);
      let vx = 0, vy = 0, vz = 0;
      for (const w of waves) {
        const v = sampleWaveStep(w, [wx, 0, wz], tick);
        vx += v[0];
        vy += v[1];
        vz += v[2];
      }
      const speed = Math.hypot(vx, vy, vz);
      if (speed < shearThreshold) continue;

      const shape = live.reduce((a, b) => (a.volume >= b.volume ? a : b));
      const fraction = live.reduce((sum, x) => sum + x.volume, 0) / p.solid.volume;
      const localV = toLocalDir(s, [vx, vy, vz]);
      const invLen = 1 / speed;
      const dir: Vec = [localV[0] * invLen, localV[1] * invLen, localV[2] * invLen];
      // Base shear impulse calibrated for unreinforced masonry (PGV >= 0.5 m/s cracks foundations).
      const mass = memberMass(p) * fraction;
      const shearSpeed = speed * 4.5;
      const impulse = mass * shearSpeed * 1.4;
      const [wSize, hSize, dSize] = p.size;
      const radius = Math.min(wSize, hSize, dSize) / 2;
      // Contact applied at the base of the foundation member.
      const point: Vec = [p.center[0] + shape.center[0], Math.max(0.05, p.center[1] - hSize * 0.45), p.center[2] + shape.center[2]];
      hits.push({
        member,
        shape,
        point,
        normal: [-dir[0], -dir[1], -dir[2]],
        wave: [localV[0] * 0.85, Math.max(0, localV[1] * 0.5), localV[2] * 0.85],
        radius,
        impulse,
        speed: shearSpeed,
        fraction: 1,
      });
    }
    if (hits.length) {
      city.receive(id, hits);
      affected++;
    }
  }
  return affected;
}
