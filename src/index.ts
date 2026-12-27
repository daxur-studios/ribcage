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
// What the game does with its wreckage: keep, fade, cap or trim (plan 038). Guide: docs/guides/wreckage.md.
export { Wreckage, WreckageFeed, fadeAfter, capPieces, trimWhenBusy, type WreckPiece, type WreckageView, type WreckagePolicy, type WreckageState, type WreckageOptions, type WreckageInput, type WreckageReads, type WreckageEvents } from './wreckage.ts';
export { STEP_SECONDS, GRAVITY } from './design.ts';
export { PressureHull, type PressureReading } from './pressure-hull.ts';
export { PressureFeed, type FeedLimits } from './pressure-feed.ts';

// Planetary background air and opt-in single-host weather. No camera, assets or graphics API.
export { planetAir, RegionalAir, type AirColumn, type AirForecast, type AirRegion, type ClimateWind, type PlanetAir } from './planet-air.ts';
export { giantWind, stormEyes, stormTimeline, type Storm, type StormEye, type StormFrame, type StormRevision, type StormSite, type StormTimeline } from './giant-wind.ts';

// The render origin for a far scene: pass it to `World.snapshot` (Plan 015).
export { renderOriginFor, sameOrigin, relativeTo, RenderOrigin, RENDER_ORIGIN_SNAP, WORLD_ORIGIN, type Vec3 } from './render-origin.ts';

// Ground erosion rows (Plan 030): starting presets and the helper that writes one into the table.
export { EROSION_PRESETS, setErosionRow, type ErosionMaterial } from './surface.ts';
// Ground crater rows (plan 022, phase 22.3b): starting presets and their writer.
export { CRATER_PRESETS, setCraterRow, type CraterMaterial } from './surface.ts';

// Rivers and floods on one square of ground (ER 033), in their own wasm; the host applies their push.
export { FlowWater, FlowObstacles, FLOW_CELLS, FLOW_HZ, RUNNY_LAVA, THICK_LAVA, type FlowLava, type FlowObstacle, type FlowOptions, type FlowSample } from './flow-water.ts';

// Tools for while the world runs: a cable to tow or winch with, and a charge with a fuse.
export { Cable, type CableOptions, type CableState } from './cable.ts';
export { BendingCable, type BendingCableOptions } from './bending-cable.ts';
export { Charge, type ChargeOptions, type ChargePlace } from './charge.ts';

// Several craft in one world: compile each alone, then append its records renumbered after the rest.
export { append as appendCraft, counts as craftCounts, type Counts as CraftCounts, type Span as CraftSpan } from './collision-scenes.ts';

// Record and replay (the same bytes replay to the same hash).
export * from './recording.ts';

// Parts, materials, assembly and the craft file.
export { compileHeat, heatMaterials, HEAT_ROW, type CompileHeatOptions } from './parts/heat.ts';
// What each fuel blasts and burns like, for a craft's tanks.
export { PROPELLANTS, TANK_FIRES, tagTank, tagTankFire, tankYield, type PropellantKind } from './propellants.ts';
export { MATERIALS, type MaterialId, type PartMaterial } from './parts/material.ts';
// What a part will cost the core (substeps, mass ratio, gap problems): skills/ribcage/SKILL.md, trap 1.
export { partBudget, type PartBudget } from './parts/part.ts';
export { wing, WING_CONTROLS, type WingParams } from './parts/wing.ts';
export { tank, pressureTank, type TankParams } from './parts/tank.ts';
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
export { addCat, CAT_BLAST_AREA, type Cat, type CatOptions } from './parts/cat.ts';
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
  type CraftTank,
  type CraftFeed,
  type CraftStageAction,
} from './parts/craft-file.ts';
export { makeSolid, SOLID_TYPES } from './parts/solid.ts';
// Part contract, custom parts and the CAD conformance check (plan 018): what each part promises, a part given as data, and the check a consuming game runs against its CAD export.
export { generatePart, partParams, paramProblem, centreOfMass, partDatums, partContacts, type PartContract, type ParamDecl, type ParamKind, type Datum, type DatumKind, type PartContacts } from './parts/contract.ts';
export { customPart, CUSTOM_SHAPE_TOLERANCE, type CustomParams, type CustomPoint, type CustomMember, type CustomRing, type CustomPatch, type CustomAero, type CustomAeroKind, type CustomControl, type CustomThruster } from './parts/custom.ts';
export { gridFinParams, gridFinRocket, gridFinSteerRocket, GRID_FIN_PORTS, GRID_FIN_ASPECT, GRID_FIN_CD0, GRID_FIN_FACE, GRID_FIN_SHAFT } from './parts/grid-fin.ts';
export { rcsParams, rcsHopper, RCS_NOZZLES, RCS_PORTS, RCS_THRUST } from './parts/rcs.ts';
export { toCad, fromCad, contractToCad, checkConformance, exampleExports, DEFAULT_TOLERANCE, type CadDatum, type CadPart, type CadSheet, type Tolerance, type ConformanceIssue, type ConformanceResult, type IssueKind } from './parts/conformance.ts';
// Rockets (plan 021): decouplers, tanks and feeds from a craft file, and the staging list.
export { decoupler, type DecouplerParams } from './parts/decoupler.ts';
export { addChute, chuteBase, CHUTE_RING, CHUTE_CANOPY_BEAMS, type ChuteSpec, type ChuteBase, type ChuteParts } from './parts/chute.ts';
export { addAnchorLine, addCable, addLineDrag, cableSpec, chainSpec, CABLE_CD, CABLE_MATERIALS, type AnchorLineOptions, type AnchorLineParts, type CableBase, type CableEnd, type CableMaterial, type CableMaterialId, type CableParts, type CableStringing, type CableSpec } from './parts/cable.ts';
export { addAirbrake, driveAirbrake, type AirbrakeSpec, type AirbrakeBase, type AirbrakeMount, type AirbrakeParts } from './parts/airbrake.ts';
export { addControlPanel, driveControlPanel, shortenStrip, type ControlPanelSpec, type ControlPanelMount, type ControlPanelParts } from './parts/control-surface.ts';
export { decouplerGroup, type CraftDecoupler } from './parts/assemble.ts';
export { Staging, compileFuel, fuelled, stagingList, pushDirection, ownNodes, partThruster, type StagingList, type StageAction, type FuelBase } from './staging.ts';
export { FLIGHT_FEEDS, FLIGHT_STAGING, FLIGHT_TANKS, STAGE_ALTITUDE, prepareTwoStageFlight, runTwoStageFlight, twoStageFlightAssembly, type FlightRun, type FlightSample, type TwoStageFlight } from './two-stage-flight.ts';

// Plain-number drawing helpers (no Three.js): where a beam's cylinder goes, terrain triangles.
export { placeBeam, newPlacement, rotateBy, lerpPositions, pickNode, terrainTriangles, type BeamPlacement } from './render3d.ts';

// The simulation on workers: the host serves the two worker files and the wasm, and passes their URLs.
export { SimClient, type SimOptions, type SimStats } from './sim-client.ts';
export { PoolFailure } from './sim-host.ts';
