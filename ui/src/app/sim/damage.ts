/** Purpose: what the beams went through, in the numbers a page shows. */
import { BEAM_ALIVE, BEAM_BROKEN, BEAM_YIELDED, type BeamView } from '@daxur-studios/ribcage';

export interface Damage {
  beams: number;
  broken: number;
  /** Bent past yield but still holding. */
  bent: number;
  /** The largest load on a holding beam as a share of its yield strain. */
  peak: number;
}

/** A broken beam keeps its place in the list, so "alive" alone is not enough. */
export function holds(flags: number): boolean {
  return (flags & BEAM_ALIVE) !== 0 && (flags & BEAM_BROKEN) === 0;
}

export function readDamage({ flags, ratio }: Pick<BeamView, 'flags' | 'ratio'>): Damage {
  let broken = 0;
  let bent = 0;
  let peak = 0;
  for (let i = 0; i < flags.length; i++) {
    if (!holds(flags[i]!)) {
      broken++;
      continue;
    }
    if (flags[i]! & BEAM_YIELDED) bent++;
    peak = Math.max(peak, Math.abs(ratio[i]!));
  }
  return { beams: flags.length, broken, bent, peak };
}
