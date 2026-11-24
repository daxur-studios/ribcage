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
export { DebrisSelect, isSmall, leftScene, qualifying, MAX_NODES, MAX_MASS, SETTLE_SPEED, SETTLE_STEPS, TOUCH_GAP } from './debris-select.ts';
export type { DebrisDebug, DebrisDebugRow } from './debris-select.ts';
export type { DeformRead, GroundReads } from './frame-input.ts';
export type { ContactGroup, Trigger, TriggerDebug, TriggerKind, TriggerOptions, WakePoint } from './triggers.ts';
export { CONTACT_REACH, DUST_SPEED, groundHeight, IMPACT_BAND, IMPACT_SPEED, SPLASH_SPEED, surfaceHeight, TriggerTracker, triggersBetween, wakeLine, WAKE_BAND, WAKE_SECONDS, WAKE_SPEED } from './triggers.ts';
export type { DebrisPieceRow, DebrisViewDebug } from './debris.ts';
export { CHUNKS_PER_PIECE, DebrisEffect, debrisAt, debrisAtF32, drawnNodeCount, GRAVITY_HALF, landingAge, NODE_RADIUS, POOL as DEBRIS_POOL, REST_HEIGHT } from './debris.ts';
