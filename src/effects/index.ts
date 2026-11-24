/** The visual layer (plan 009). Nothing in this folder may import a command builder or a core writer. */
export type { FrameInput } from './frame-input.ts';
export { frameInput } from './frame-input.ts';
export type { Effect } from './layer.ts';
export { EffectLayer } from './layer.ts';
export { StubEffect } from './stub.ts';
export type { OpenSeam, Seam, SeamDebugRow, SeamSegments, SeamTable } from './seams.ts';
export { buildSeamTable, SeamTracker, seamColour, seamDebugLines, seamDebugRows } from './seams.ts';
export { SIDE_CHILD, SIDE_NONE, SIDE_PARENT, TearEffect, TearMesh } from './tear.ts';
export type { TearSource } from './tear.ts';
export type { GapDebug, GapDebugRow, GapOptions } from './gap-particles.ts';
export { GapParticles, PARTICLE_LIFE, particleAt, particleAtF32, POOL, SPAWN_STEPS } from './gap-particles.ts';
