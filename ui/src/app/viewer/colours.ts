/** Purpose: one palette for beam strain, shared by the 3D view and its legend. */
export type Rgb = readonly [number, number, number];

export const CALM: Rgb = [0x9f, 0xb1, 0xbd];
/** Squeezed. */
export const PUSH: Rgb = [0x1f, 0x6f, 0xeb];
/** Stretched. */
export const PULL: Rgb = [0xe5, 0x38, 0x3b];
/** Bent for good. */
export const BENT: Rgb = [0xf5, 0x9e, 0x0b];

/** The colour for a strain as a share of yield: negative is squeezed, positive is stretched. */
export function strainColour(ratio: number): Rgb {
  const t = Math.min(1, Math.abs(ratio));
  const to = ratio < 0 ? PUSH : PULL;
  return [0, 1, 2].map((k) => Math.round(CALM[k]! + (to[k]! - CALM[k]!) * t)) as unknown as Rgb;
}

export const css = ([r, g, b]: Rgb): string => `rgb(${r} ${g} ${b})`;
