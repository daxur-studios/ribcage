/**
 * Purpose: the package entry. It exports what a host needs to build a craft, step the world, read
 * the render buffers, record and replay, and run the simulation on workers: nothing from the pages,
 * panels or effects, and nothing that imports Three.js.
 * Value: a consuming game imports one module; everything not listed here is internal and may change
 * between releases. The list and the buffer layout are in docs/research/consumer-api.md.
 */

// The core wrapper and the world on top of it.
export * from './core.ts';
export * from './commands.ts';
export * from './world.ts';
export * from './events.ts';
export { STEP_SECONDS, GRAVITY } from './design.ts';

// The render origin for a far scene: pass it to `World.snapshot` (Plan 015).
export { renderOriginFor, sameOrigin, relativeTo, RenderOrigin, RENDER_ORIGIN_SNAP, WORLD_ORIGIN, type Vec3 } from './render-origin.ts';

// Record and replay (the same bytes replay to the same hash).
export * from './recording.ts';

// Parts, materials, assembly and the craft file.
export { MATERIALS, type MaterialId, type PartMaterial } from './parts/material.ts';
export { wing, WING_CONTROLS, type WingParams } from './parts/wing.ts';
export { tank, type TankParams } from './parts/tank.ts';
export { truss, type TrussParams } from './parts/truss.ts';
export { pod, type PodParams } from './parts/pod.ts';
export { engine, type EngineParams } from './parts/engine.ts';
export { leg, type LegParams } from './parts/leg.ts';
export { wheel, type WheelParams } from './parts/wheel.ts';
export { rover, compileRover, driveRover, roverCraftFile, type RoverParams, type Rover } from './parts/rover.ts';
export { chassis, type ChassisParams } from './parts/chassis.ts';
// Characters (Plan 028): a balancing capsule, the human, the robot and the cat, their damage
// tables, and googly eyes that are drawn by the host and never read by the core.
export { addCapsule, type CapsuleSpec, type Capsule } from './parts/character.ts';
export { addWalker, restArms, type Walker, type WalkerStyle, type WalkerAt } from './parts/walker.ts';
export { addHuman, HUMAN_WALKER } from './parts/human.ts';
export { addRobot, ROBOT_WALKER } from './parts/robot.ts';
export { addCat, type Cat } from './parts/cat.ts';
export { addDamage, HUMAN_DAMAGE, ROBOT_DAMAGE, type DamageProfile } from './parts/damage.ts';
export { GooglyEyes, walkerEyes, catEyes, type Eye, type EyeMount } from './googly.ts';
export { sendAction, lockJoint, JOINT_MODES, type CraftAction, type ActionTarget, type JointMode } from './parts/actions.ts';
export { unitRoverCraftFile, unitFragment, type UnitRoverParams, type UnitSpec, type UnitFragment } from './parts/unit.ts';
export { armCraftFile, armFragment, armLink, rotorHub, type ArmSpec, type ArmFragment, type ArmLinkParams, type RotorHubParams } from './parts/arm.ts';
export { withCompactLegs, withGear, legFragment, swingActions, type LegSpec, type LegFragment } from './parts/legs.ts';
export { assemble, compileCraft, AssemblyError, WELD_TOLERANCE, type CompileCraftOptions, type Assembly, type AssemblyPart, type AssemblyJoin, type Craft, type CraftJoint, type HingeLimits } from './parts/assemble.ts';
export {
  parseCraft,
  saveCraft,
  loadCraft,
  buildAssembly,
  CraftFileError,
  CRAFT_FORMAT,
  CRAFT_VERSION,
  craftVersion,
  type CraftFile,
  type CraftPartSpec,
  type LoadedCraft,
} from './parts/craft-file.ts';

// Plain-number drawing helpers (no Three.js): where a beam's cylinder goes, terrain triangles.
export { placeBeam, newPlacement, rotateBy, lerpPositions, pickNode, terrainTriangles, type BeamPlacement } from './render3d.ts';

// The simulation on workers: the host serves the two worker files and the wasm, and passes their URLs.
export { SimClient, type SimOptions, type SimStats } from './sim-client.ts';
export { PoolFailure } from './sim-host.ts';
