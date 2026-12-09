/**
 * Purpose: an example of what a game does with the core's events (plan 024, phase 24.4). `GameFx`
 * listens on an `EventStream`, turns crashes, scrapes, snaps, creaks and splashes into generated
 * tones scaled by the event's size, and spawns sparks and dust in a fixed particle pool.
 * `webAudioSink` plays the tones in a browser with oscillators and one noise buffer: no assets.
 * It reads events only and never writes to the world, so a world hashes the same with it on or off
 * (`test/game-fx.test.ts`).
 * Value: a consuming game can copy this file as a starting point; it shows the listener, filter
 * and per-step patterns the events guide describes, at a stated cost per step.
 */

import { EVENT_BREAK, EVENT_IMPACT, EVENT_SPLASH, EVENT_YIELD, IMPACT_GROUND } from '../core.ts';
import { GRAVITY, STEP_SECONDS } from '../design.ts';
import type { EventStream, GameEvent } from '../events.ts';

/** The sounds this example makes. */
export type ToneKind = 'thud' | 'scrape' | 'snap' | 'creak' | 'splash';

/** One sound to play: what, how loud (0 to 1), its base pitch, how long, and where. */
export interface Tone {
  kind: ToneKind;
  /** 0 to 1, from the event's size on a log scale. */
  gain: number;
  /** Base frequency in Hz; bigger events sound lower. */
  freq: number;
  seconds: number;
  x: number;
  y: number;
  z: number;
  /** The step the event fired in. */
  step: number;
}

/** Where tones go. `webAudioSink` plays them; a test or a log can just keep them. */
export interface ToneSink {
  play(tone: Tone): void;
}

/** Particle kinds in the pool. */
export const SPARK = 1;
export const DUST = 2;
export const SPRAY = 3;

export interface GameFxOptions {
  /** Where tones go (default: nowhere; the counters still count). */
  sink?: ToneSink;
  /** Particles kept at once (default 2048). New ones replace the oldest. */
  maxParticles?: number;
  /** Tones played per step at most, loudest first (default 6). The rest are dropped and counted. */
  maxTonesPerStep?: number;
  /** Impacts below this impulse (N·s) make no sound (default 5). */
  minImpulse?: number;
}

/** Size where a kind's gain reaches 0.5: impulse N·s, strain, speed m/s. */
const HALF_GAIN: Record<ToneKind, number> = { thud: 400, scrape: 200, snap: 0.02, creak: 0.005, splash: 4 };
/** Closing speed (m/s) below which an impact is a scrape rather than a thud. */
const SCRAPE_SPEED = 1;

/** 0 to 1, saturating: `half` gives 0.5, a tenth of it about 0.09, ten times it about 0.91. */
function gainOf(size: number, half: number): number {
  if (!(size > 0)) return 0;
  const x = size / half;
  return x / (1 + x);
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Sounds and particles from a stream's events. Call `update()` once after each `stream.pull()`.
 * Never feeds back: it holds no world and no core, only the stream it listens on.
 */
export class GameFx {
  readonly #sink: ToneSink | null;
  readonly #maxTones: number;
  readonly #minImpulse: number;
  readonly #offs: (() => void)[] = [];
  // Tones of the current step, from a reused pool.
  readonly #pending: Tone[] = [];
  #nPending = 0;
  // Particles: position, velocity, age left (s), kind.
  readonly #cap: number;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly life: Float32Array;
  readonly kind: Uint8Array;
  #next = 0;
  #rng = 0x9e37_79b9;

  /** Tones handed to the sink, by kind. */
  readonly played: Record<ToneKind, number> = { thud: 0, scrape: 0, snap: 0, creak: 0, splash: 0 };
  /** Tones dropped by `maxTonesPerStep`. */
  dropped = 0;
  /** Particles spawned, by kind (index `SPARK`, `DUST`, `SPRAY`). */
  readonly spawned = [0, 0, 0, 0];
  /** The loudest tone of each kind so far (for tests and tuning). */
  readonly loudest: Record<ToneKind, number> = { thud: 0, scrape: 0, snap: 0, creak: 0, splash: 0 };

  constructor(stream: EventStream, options: GameFxOptions = {}) {
    this.#sink = options.sink ?? null;
    this.#maxTones = options.maxTonesPerStep ?? 6;
    this.#minImpulse = options.minImpulse ?? 5;
    this.#cap = options.maxParticles ?? 2048;
    this.pos = new Float32Array(this.#cap * 3);
    this.vel = new Float32Array(this.#cap * 3);
    this.life = new Float32Array(this.#cap);
    this.kind = new Uint8Array(this.#cap);
    for (let i = 0; i < this.#maxTones * 4; i++) this.#pending.push({ kind: 'thud', gain: 0, freq: 0, seconds: 0, x: 0, y: 0, z: 0, step: 0 });
    this.#offs.push(stream.on(EVENT_IMPACT, (e) => this.#impact(e), { minSize: this.#minImpulse }));
    this.#offs.push(stream.on(EVENT_BREAK, (e) => this.#snap(e)));
    this.#offs.push(stream.on(EVENT_YIELD, (e) => this.#tone('creak', e, 0.4, 180)));
    this.#offs.push(stream.on(EVENT_SPLASH, (e) => this.#splash(e)));
  }

  /** Particles alive now. */
  get alive(): number {
    let n = 0;
    for (let i = 0; i < this.#cap; i++) if (this.life[i] > 0) n++;
    return n;
  }

  /** Plays this step's loudest tones and moves the particles one step. */
  update(dt = STEP_SECONDS): void {
    const n = this.#nPending;
    if (n > 0) {
      // Loudest first; the pool is small, so an insertion sort over it is cheap.
      const p = this.#pending;
      for (let i = 1; i < n; i++) {
        const t = p[i];
        let j = i - 1;
        while (j >= 0 && p[j].gain < t.gain) {
          p[j + 1] = p[j];
          j--;
        }
        p[j + 1] = t;
      }
      const play = Math.min(n, this.#maxTones);
      for (let i = 0; i < play; i++) {
        const t = p[i];
        this.played[t.kind]++;
        if (t.gain > this.loudest[t.kind]) this.loudest[t.kind] = t.gain;
        this.#sink?.play(t);
      }
      this.dropped += n - play;
      this.#nPending = 0;
    }
    const g = GRAVITY * dt;
    for (let i = 0; i < this.#cap; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = this.kind[i];
      const o = i * 3;
      // Sparks fall; dust drifts and slows; spray falls and slows a little.
      if (k !== DUST) this.vel[o + 1] -= g;
      const drag = k === DUST ? 1 - 2 * dt : k === SPRAY ? 1 - 0.5 * dt : 1;
      this.vel[o] *= drag;
      this.vel[o + 1] *= drag;
      this.vel[o + 2] *= drag;
      this.pos[o] += this.vel[o] * dt;
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt;
    }
  }

  /** Stops listening. */
  dispose(): void {
    for (const off of this.#offs) off();
    this.#offs.length = 0;
  }

  #impact(e: GameEvent): void {
    const scrape = e.speed < SCRAPE_SPEED;
    const t = this.#tone(scrape ? 'scrape' : 'thud', e, scrape ? 0.5 : 0.35, scrape ? 900 : 140);
    if (t === null) return;
    const ground = e.vesselB === IMPACT_GROUND;
    // Metal on metal throws sparks; anything on the ground raises dust.
    const count = Math.round(4 + t.gain * 40);
    this.#burst(ground ? DUST : SPARK, e, count, ground ? 1.5 + e.speed * 0.3 : 3 + e.speed * 0.6);
  }

  #snap(e: GameEvent): void {
    const t = this.#tone('snap', e, 0.15, 2400);
    if (t !== null) this.#burst(SPARK, e, Math.round(3 + t.gain * 12), 4);
  }

  #splash(e: GameEvent): void {
    // Only entering water splashes loudly; leaving it drips.
    const t = this.#tone('splash', e, e.speed > 0 ? 0.6 : 0.3, 500);
    if (t !== null) this.#burst(SPRAY, e, Math.round(6 + t.gain * 50), 1 + Math.abs(e.speed) * 0.5);
  }

  /** Queues a tone for this step; bigger events get more gain and a lower pitch. */
  #tone(kind: ToneKind, e: GameEvent, seconds: number, freq: number): Tone | null {
    const gain = gainOf(e.size, HALF_GAIN[kind]);
    if (gain <= 0) return null;
    if (this.#nPending === this.#pending.length) this.#pending.push({ kind, gain: 0, freq: 0, seconds: 0, x: 0, y: 0, z: 0, step: 0 });
    const t = this.#pending[this.#nPending++];
    t.kind = kind;
    t.gain = gain;
    t.freq = freq * (1.4 - 0.7 * gain);
    t.seconds = seconds * (0.6 + 0.8 * gain);
    t.x = e.x;
    t.y = e.y;
    t.z = e.z;
    t.step = e.step;
    return t;
  }

  #burst(kind: number, e: GameEvent, count: number, speed: number): void {
    if (!Number.isFinite(e.x)) return;
    for (let c = 0; c < count; c++) {
      const i = this.#next;
      this.#next = (i + 1) % this.#cap;
      const o = i * 3;
      this.pos[o] = e.x;
      this.pos[o + 1] = e.y;
      this.pos[o + 2] = e.z;
      // A random direction in the upper half, from a small xorshift (no Math.random: runs repeat).
      const ux = this.#rand() * 2 - 1;
      const uz = this.#rand() * 2 - 1;
      const uy = 0.3 + this.#rand();
      const s = speed * (0.5 + this.#rand()) / Math.hypot(ux, uy, uz);
      this.vel[o] = ux * s;
      this.vel[o + 1] = uy * s;
      this.vel[o + 2] = uz * s;
      this.life[i] = kind === SPARK ? 0.4 + this.#rand() * 0.4 : kind === DUST ? 1.2 + this.#rand() : 0.8 + this.#rand() * 0.5;
      this.kind[i] = kind;
      this.spawned[kind]++;
    }
  }

  #rand(): number {
    let x = this.#rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rng = x >>> 0;
    return this.#rng / 4294967296;
  }
}

/** Plays tones in a browser: oscillators for thuds, snaps and creaks, filtered noise for scrapes and splashes. */
export interface WebAudioSink extends ToneSink {
  /** Where the listener stands; tones fade with distance and pan left and right of it. */
  listener: { x: number; y: number; z: number };
  /** Master volume, 0 to 1. */
  volume: number;
}

/** A sink on an `AudioContext`. Sounds are generated, so the example ships no audio files. */
export function webAudioSink(ctx: AudioContext): WebAudioSink {
  // One second of white noise, made once.
  const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const data = noise.getChannelData(0);
  let r = 0x2545_f491;
  for (let i = 0; i < data.length; i++) {
    r ^= r << 13;
    r ^= r >>> 17;
    r ^= r << 5;
    data[i] = ((r >>> 0) / 4294967296) * 2 - 1;
  }
  const sink: WebAudioSink = {
    listener: { x: 0, y: 0, z: 0 },
    volume: 0.6,
    play(t: Tone): void {
      const l = sink.listener;
      const d = Number.isFinite(t.x) ? Math.hypot(t.x - l.x, t.y - l.y, t.z - l.z) : 0;
      const level = sink.volume * t.gain / (1 + d / 15);
      if (level < 0.002) return;
      const now = ctx.currentTime;
      const end = now + t.seconds;
      const amp = ctx.createGain();
      amp.gain.setValueAtTime(level, now);
      amp.gain.exponentialRampToValueAtTime(0.0001, end);
      const pan = ctx.createStereoPanner();
      pan.pan.value = Number.isFinite(t.x) ? clamp01((t.x - l.x) / 30 + 0.5) * 2 - 1 : 0;
      amp.connect(pan).connect(ctx.destination);
      if (t.kind === 'scrape' || t.kind === 'splash') {
        const src = ctx.createBufferSource();
        src.buffer = noise;
        src.playbackRate.value = 0.7 + Math.random() * 0.6;
        const f = ctx.createBiquadFilter();
        f.type = t.kind === 'splash' ? 'lowpass' : 'bandpass';
        f.frequency.setValueAtTime(t.freq * 2, now);
        f.frequency.exponentialRampToValueAtTime(Math.max(40, t.freq * 0.5), end);
        f.Q.value = t.kind === 'scrape' ? 4 : 0.7;
        src.connect(f).connect(amp);
        src.start(now, Math.random() * 0.5, t.seconds);
        return;
      }
      const osc = ctx.createOscillator();
      osc.type = t.kind === 'thud' ? 'sine' : t.kind === 'snap' ? 'square' : 'sawtooth';
      osc.frequency.setValueAtTime(t.freq, now);
      // A thud drops in pitch like a struck body; a snap is a short falling click; a creak wobbles down.
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, t.freq * (t.kind === 'creak' ? 0.8 : 0.4)), end);
      osc.connect(amp);
      osc.start(now);
      osc.stop(end);
    },
  };
  return sink;
}
