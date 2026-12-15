import type { FractureCity, Ruin } from './fracture.ts';

/** Track the slowest two seconds anywhere in a collapse. Late timber
 * failures can release much more debris than the first broken post. */
export class CollapseMeter {
  private samples: {ms: number; age: number}[] = [];
  private elapsed = 0;
  fps = Infinity;
  hz = Infinity;
  worst = 0;

  frame(ms: number, age: number) {
    this.elapsed += ms;
    this.worst = Math.max(this.worst, ms);
    const samples = this.samples;
    samples.push({ms: this.elapsed, age});
    while (samples.length > 1 && this.elapsed - samples[1].ms >= 2000) samples.shift();
    const span = this.elapsed - samples[0].ms;
    if (span < 2000) return;
    this.fps = Math.min(this.fps, (samples.length - 1) * 1000 / span);
    this.hz = Math.min(this.hz, (age - samples[0].age) * 1000 / span);
  }
}

/** Convert elapsed time to fixed steps. Keep the last pose for each visible
 * site so all of them can interpolate between the same two physics ticks. */
export class FracturePlayback {
  slow = false;
  private phase = 0;
  private backlog = 0;
  private clockOwner?: Ruin;
  private previous = new WeakMap<Ruin, { from: Float64Array; to: Float64Array }>();
  private buffer = new Float64Array(0);

  advance(city: FractureCity, focus: Ruin | undefined, elapsedMs: number, showAll = false) {
    // A long frame used to trigger up to six consecutive world updates,
    // which could make the next frame just as expensive. Give drawing a
    // turn after two steps and pay off a short hitch over several frames.
    // Keep at most 100 ms of work, even when permanently overloaded.
    const owner = focus ?? (city.active.size ? city.damaged.get(city.active.values().next().value!) : undefined);
    if (this.clockOwner !== owner) {
      this.clockOwner = owner;
      this.phase = this.backlog = 0;
    }
    let remaining = Math.min(6, this.backlog + Math.max(0,elapsedMs) * .06);
    let steps = 0;
    while (remaining > 0 && city.active.size) {
      // The first frame after a split establishes the new topology. Start
      // stretching time when both samples contain the new vertices.
      const slow = this.slow && focus?.fragments.length && focus.age > focus.lastChange &&
        focus.age - focus.lastChange <= 33;
      const duration = slow ? 5 : 1;
      const needed = (1-this.phase)*duration;
      if (remaining + 1e-9 < needed) {
        this.phase += remaining/duration;
        remaining = 0;
        break;
      }
      if (steps === 2) break;
      remaining -= needed;
      this.phase = 0;
      const visible = showAll ? Array.from(city.active, id => city.damaged.get(id)!) : focus ? [focus] : [];
      const poses = visible.map(r => r.positions);
      city.step();
      visible.forEach((r, i) => {
        const from = poses[i];
        if (from && r.positions && from !== r.positions) this.previous.set(r, {from, to:r.positions});
      });
      steps++;
    }
    this.backlog = city.active.size ? Math.max(0,remaining) : 0;
    return steps > 0 || (!!focus?.world && this.previous.get(focus)?.to === focus.positions);
  }

  /** The interpolated result is scratch storage, consumed before the next call. */
  positions(focus: Ruin | undefined) {
    const current = focus?.positions;
    if (!current || focus.finished) return current;
    const pose = this.previous.get(focus);
    if (!pose || pose.to !== current || pose.from.length !== current.length) return current;
    const {from} = pose;
    if (this.buffer.length !== current.length) this.buffer = new Float64Array(current.length);
    for (let i = 0; i < current.length; i++) {
      this.buffer[i] = from[i] + this.phase*(current[i]-from[i]);
    }
    return this.buffer;
  }
}
