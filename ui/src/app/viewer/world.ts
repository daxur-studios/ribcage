/** Purpose: how the 3D world looks in each mode, so it belongs to the page around it. Strong colours are left for strain and damage. */
export type Mode = 'dark' | 'light';

export interface World {
  sky: string;
  ground: string;
  /** Every five metres. */
  line: string;
  /** Every metre. */
  faint: string;
  /** The runway and the lines painted on it. */
  tarmac: string;
  paint: string;
  beam: string;
  wall: string;
  sun: number;
  ambient: number;
  /** From 0 for none to 1 for full. */
  shadow: number;
  above: string;
  below: string;
}

export const WORLD: Record<Mode, World> = {
  dark: { sky: '#1b2833', ground: '#2f3d3b', line: '#4d605b', faint: '#384844', tarmac: '#1c252b', paint: '#aebdc0', beam: '#91aec4', wall: '#8fa3ad', sun: 2.6, ambient: 1.9, shadow: 0.7, above: '#b9d3e6', below: '#2b3836' },
  light: { sky: '#dceaf2', ground: '#b8c8bc', line: '#8fa698', faint: '#a9baae', tarmac: '#76838a', paint: '#f4f7f7', beam: '#42647e', wall: '#eef2f3', sun: 3.2, ambient: 1.5, shadow: 1, above: '#eaf4ff', below: '#7d8a80' },
};
