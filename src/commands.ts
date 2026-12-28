/**
 * Purpose: the command buffer (layout rule 8) on the TypeScript side: a list of fixed-layout
 * records that the host fills and the core applies, in order, before a step.
 * Value: every change to a running world is one of these records, so a recording is just "the
 * list per step" and a replay applies the same lists again (milestone 2.4). Nothing here talks
 * to the core; a batch is plain bytes you can copy, save and compare.
 *
 * Layout (`command::Command` in core/src/command.rs, 64 bytes, little endian):
 *   0 kind u32 | 4 a u32 | 8 b u32 | 12 reserved u32 | 16..64 six f64 numbers
 */

export const CMD_ADD_NODE = 1;
export const CMD_ADD_BEAM = 2;
export const CMD_DELETE_NODE = 3;
export const CMD_DELETE_BEAM = 4;
export const CMD_ADD_FORCE = 5;
export const CMD_SET_INV_MASS = 6;
export const CMD_SET_TERRAIN = 7;
export const CMD_TERRAIN_HEIGHTS = 8;
export const CMD_ADD_THRUSTER = 9;
export const CMD_SET_THROTTLE = 10;
export const CMD_ADD_SEGMENT = 11;
export const CMD_SET_NODE_SEGMENT = 12;
export const CMD_MAKE_RIGID = 13;
export const CMD_RELEASE_RIGID = 14;
/** Adds a hinge joint (plan 005, phase 5.5). See `CommandBatch.addJoint`. */
export const CMD_ADD_JOINT = 15;
/** Sets a joint's drive. See `CommandBatch.setJointTarget`. */
export const CMD_SET_JOINT_TARGET = 16;
/** Switches sleeping on or off (plan 005, phase 5.8). See `CommandBatch.setSleeping`. */
export const CMD_SET_SLEEPING = 17;
/** Breaks a beam as if it had snapped (plan 005, phase 5.10). See `CommandBatch.breakBeam`. */
export const CMD_BREAK_BEAM = 18;
/** Sets the air: density, scale height, wind, speed of sound (plan 006, phase 6.1). See `CommandBatch.setAir`. */
export const CMD_SET_AIR = 19;
/** Adds an aero element (plan 006, phase 6.2). See `CommandBatch.addAeroElement`. */
export const CMD_ADD_AERO_ELEMENT = 20;
/** Adds a weighted node to the newest aero element. See `CommandBatch.addAeroNode`. */
export const CMD_ADD_AERO_NODE = 21;
/** Sets an aero element's frame nodes. See `CommandBatch.setAeroFrame`. */
export const CMD_SET_AERO_FRAME = 22;
/** Sets a wing strip's deflection (radians) or a plate's deploy fraction (0 to 1). See `CommandBatch.setAeroDeflection`. */
export const CMD_SET_AERO_DEFLECTION = 23;
/** Writes one row of the ground material table (plan 007, phase 7.1). See `CommandBatch.setSurface`. */
export const CMD_SET_SURFACE = 24;
/** Writes a run of per-cell ground material ids. See `CommandBatch.surfaceCells`. */
export const CMD_SURFACE_CELLS = 25;
/** Places the deformable ground grid (plan 007, phase 7.2). See `CommandBatch.setDeformGrid`. */
export const CMD_SET_DEFORM_GRID = 26;
/** Shifts the deformable grid by whole cells. See `CommandBatch.moveDeformGrid`. */
export const CMD_MOVE_DEFORM_GRID = 27;
/** Sets the water level and density, clearing any waves (plan 007, phase 7.4). See `CommandBatch.setWater`. */
export const CMD_SET_WATER = 28;
/** Adds one Gerstner wave. See `CommandBatch.addWave`. */
export const CMD_ADD_WAVE = 29;
/** Adds one hull triangle. See `CommandBatch.addHullTri`. */
export const CMD_ADD_HULL_TRI = 30;
/** Adds one compartment. See `CommandBatch.addCompartment`. */
export const CMD_ADD_COMPARTMENT = 31;
/** Sets collision surface flags. See `CommandBatch.setCollide`. */
export const CMD_SET_COLLIDE = 32;
/** Adds a coarse capsule. See `CommandBatch.addCoarseShape`. */
export const CMD_ADD_COARSE_SHAPE = 33;
/** Docks one node pair with a beam at its current length. See `CommandBatch.dock`. */
export const CMD_DOCK = 34;
/** Sets the craft contact friction and recovery cap. See `CommandBatch.setContact`. */
export const CMD_SET_CONTACT = 35;
/** Sets structural damping on a node range. See `CommandBatch.setStructDamp`. */
export const CMD_SET_STRUCT_DAMP = 36;
/** Adds a break group. See `CommandBatch.addBreakGroup`. */
export const CMD_ADD_BREAK_GROUP = 37;
/** Adds beams to a break group. See `CommandBatch.addGroupBeams`. */
export const CMD_ADD_GROUP_BEAMS = 38;
/** Locks or unlocks a joint. See `CommandBatch.setJointLock`. */
export const CMD_SET_JOINT_LOCK = 39;
/** Adds a sliding joint (plan 014, phase 14.2). See `CommandBatch.addSlider`. */
export const CMD_ADD_SLIDER = 40;
/** Sets a slider's spring and damper. See `CommandBatch.setSliderSpring`. */
export const CMD_SET_SLIDER_SPRING = 41;
/** Adds a wheel (plan 014, phase 14.3). See `CommandBatch.addWheel`. */
export const CMD_ADD_WHEEL = 42;
/** Adds a wheel unit (plan 014, phase 14.9). See `CommandBatch.addWheelUnit`. */
export const CMD_ADD_WHEEL_UNIT = 43;
/** Sets a wheel unit's suspension, steering stops and break load. See `CommandBatch.setUnit`. */
export const CMD_SET_UNIT = 44;
/** Sets a wheel unit's spin drive. See `CommandBatch.setUnitSpin`. */
export const CMD_SET_UNIT_SPIN = 45;
/** Stages a rigid move for this step (plan 015, phase 15.7). See `CommandBatch.setMove`. */
export const CMD_SET_MOVE = 46;
/** Moves the vessel holding a node by the staged move. See `CommandBatch.moveVessel`. */
export const CMD_MOVE_VESSEL = 47;
/** Shifts the whole ground, keeping every stored height (plan 015, phase 15.9). See `CommandBatch.shiftGround`. */
export const CMD_SHIFT_GROUND = 48;
/** Tags a run of nodes with a part (plan 016, phase 16.1). See `CommandBatch.setPartTags`. */
export const CMD_SET_PART = 49;
/** Sets the self-collision mode (plan 016, phase 16.1). See `CommandBatch.setSelfCollide`. */
export const CMD_SET_SELF_COLLIDE = 50;
/** Sets or removes the round planet (plan 020, phase 20.1). See `CommandBatch.setPlanet`. */
export const CMD_SET_PLANET = 51;
/** Sets or removes the planet's sphere of rock (plan 020, phase 20.3). See `CommandBatch.setPlanetGround`. */
export const CMD_SET_PLANET_GROUND = 52;
/** Writes up to six radial heights of the planet ground (plan 020, phase 20.4). See `CommandBatch.planetHeights`. */
export const CMD_PLANET_HEIGHTS = 53;
/** Makes a tank, or adds nodes to one (plan 021, phase 21.1). See `CommandBatch.addTank` and `addTankNodes`. */
export const CMD_ADD_TANK = 57;
/** Feeds a thruster from tanks (plan 021, phase 21.1). See `CommandBatch.addFeed`. */
export const CMD_ADD_FEED = 58;
/** Sets a tank's fuel at once (plan 021, phase 21.1). See `CommandBatch.setFuel`. */
export const CMD_SET_FUEL = 59;
/** Fires a decoupler (plan 021, phase 21.3). See `CommandBatch.fireDecoupler`. */
export const CMD_FIRE_DECOUPLER = 60;
/** Sets the movement clamp's limit (plan 025, phase 25.3a). See `CommandBatch.setMaxSpeed`. */
export const CMD_SET_MAX_SPEED = 61;
/** Packs a vessel for rails (plan 025, phase 25.4). See `CommandBatch.packVessel`. */
export const CMD_PACK_VESSEL = 62;
/** Unpacks a packed vessel. See `CommandBatch.unpackVessel`. */
export const CMD_UNPACK_VESSEL = 63;
/** Sets up or steers a thruster's gimbal (plan 023, phase 23.1). See `CommandBatch.setupGimbal` and `CommandBatch.setGimbal`. */
export const CMD_SET_GIMBAL = 64;
/** Makes a beam a rope or a beam again (plan 023, phase 23.3). See `CommandBatch.setBeamRope`. */
export const CMD_SET_BEAM_ROPE = 65;
/** Adds a character on a rigid body (plan 028, phase 28.0). See `CommandBatch.addCharacter`. */
export const CMD_ADD_CHARACTER = 54;
/** Sets a character's heading and speed. See `CommandBatch.setCharacterMove`. */
export const CMD_SET_CHARACTER_MOVE = 55;
/** Sets a character's assist dial. See `CommandBatch.setCharacterAssist`. */
export const CMD_SET_CHARACTER_ASSIST = 56;
/** Sets a character's gait, or adds a leg to it (plan 028, phase 28.2). See `CommandBatch.setCharacterGait` and `addCharacterLeg`. */
export const CMD_SET_CHARACTER_GAIT = 66;
/** Sets how a character balances (plan 028, phase 28.3). See `CommandBatch.setCharacterBalance`. */
export const CMD_SET_CHARACTER_BALANCE = 67;
/** Sets the force that tears a hinge apart (plan 028, phase 28.4). See `CommandBatch.setJointPinBreak`. */
export const CMD_SET_JOINT_PIN_BREAK = 68;
/** Makes a hinge hurtable (plan 028, phase 28.5). See `CommandBatch.setJointHurt`. */
export const CMD_SET_JOINT_HURT = 69;
/** Sets when a character's landings count and hurt its legs (plan 028, phase 28.5). See `CommandBatch.setCharacterDamage`. */
export const CMD_SET_CHARACTER_DAMAGE = 70;
/** Seats a character in a rover (plan 028, phase 28.6). See `CommandBatch.seatCharacter`. */
export const CMD_SEAT_CHARACTER = 71;
/** Throws a seated character out (plan 028, phase 28.6). See `CommandBatch.ejectCharacter`. */
export const CMD_EJECT_CHARACTER = 72;
export const CMD_REBASE = 73;
export const CMD_REBASE_NODE = 74;
export const CMD_PLANET_MESH = 75;
export const CMD_MESH_VERTICES = 76;
export const CMD_MESH_INDICES = 77;
export const CMD_REMOVE_PLANET_MESH = 78;
/** Makes a plate a packed parachute (plan 023, phase 23.4). See `CommandBatch.addChute`. */
export const CMD_ADD_CHUTE = 79;
/** Opens a parachute toward a deploy fraction over a time. See `CommandBatch.deployChute`. */
export const CMD_DEPLOY_CHUTE = 80;
/** A force on the ground over a disk for one step (plan 030, phase 30.1). See `CommandBatch.surfaceLoad`. */
export const CMD_SURFACE_LOAD = 82;
/** A point or vector `surfaceLoad` takes: any `{ x, y, z }`, a Three.js `Vector3` included. */
export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
/** Largest `surfaceLoad` radius, metres. */
export const MAX_SURFACE_LOAD_RADIUS = 1000;
/** Erosion columns of a material row (plan 030, phase 30.2). See `CommandBatch.setErosion`. */
export const CMD_SET_EROSION = 83;
/** Writes patch vertices' compaction depths (plan 030, phase 30.3). See `CommandBatch.patchCompaction`. */
export const CMD_PATCH_COMPACTION = 84;
/** Writes patch vertices' eroded depths (plan 030, phase 30.3). See `CommandBatch.patchRemoved`. */
export const CMD_PATCH_REMOVED = 85;
/** Most depths one `patchCompaction` or `patchRemoved` record carries. */
export const DEPTHS_PER_RECORD = 6;
/** A blast (plan 022, phase 22.1). See `CommandBatch.blast`. */
export const CMD_BLAST = 81;
/** A beam's blast width (plan 022, phase 22.2c). See `CommandBatch.setBeamBlastWidth`. */
export const CMD_SET_BEAM_BLAST_WIDTH = 86;
/** Tags a tank as explosive, or clears its tag (plan 022, phase 22.3). See `CommandBatch.setTankExplosive`. */
export const CMD_SET_TANK_EXPLOSIVE = 87;
/** Sets off a tagged tank (plan 022, phase 22.3). See `CommandBatch.explode`. */
export const CMD_EXPLODE = 88;
/** A ground material row's crater law (plan 022, phase 22.3b). See `CommandBatch.setCrater`. */
export const CMD_SET_CRATER = 89;
export const CMD_SET_WEATHER = 90;
export const CMD_SET_THERMAL = 91;
export const CMD_SET_HEAT = 92;
export const CMD_SET_HEAT_MATERIAL = 93;
export const CMD_ADD_HEAT_POINT = 94;
export const CMD_SET_NODE_HEAT = 95;
export const CMD_SET_BEAM_HEAT = 96;
export const CMD_SET_TEMPERATURE = 97;
export const CMD_SET_HEAT_POWER = 98;
export const CMD_SET_VORTEX = 99;
/** Lets a tank leak and burn, or clears that (plan 035, phase 35.2b). See `CommandBatch.setTankFire`. */
export const CMD_SET_TANK_FIRE = 100;
/** A burning tank's flame, sent by `setTankFire`. */
export const CMD_SET_TANK_FLAME = 101;
/** Opens a leak. See `CommandBatch.leakTank`. */
export const CMD_LEAK_TANK = 102;
/** Takes a whole vessel out of the world. See `CommandBatch.retireVessel`. */
export const CMD_RETIRE_VESSEL = 103;
/** The wind a thruster blows. See `CommandBatch.setStream`. */
export const CMD_SET_STREAM = 104;
/** A rigid solid made of shapes, and shapes on a rigid part. See `CommandBatch.addSolid`. */
export const CMD_ADD_SOLID = 105;
export const CMD_ADD_SHAPES = 106;
export const CMD_SHAPE = 107;
export const CMD_SHAPE_TURN = 108;
export const CMD_HULL_POINTS = 109;
export const CMD_REMOVE_SHAPES = 110;
export const CMD_ADD_GROUND_WAVE = 111;
export const CMD_ADD_BLAST_WIND = 112;
/** Sets how wide a broken hull edge gapes, and makes water inside run. See `CommandBatch.setCrack`. */
export const CMD_SET_CRACK = 113;
/** Adds an opening between two compartments. See `CommandBatch.addPassage`. */
export const CMD_ADD_PASSAGE = 114;

type Triple = readonly [number, number, number];
/** One collision shape, placed in the world (plan 031). Give `density` (kg/m³) or `mass` (kg); a static solid needs neither. */
export type SolidShape = (
  | { kind: 'sphere'; radius: number }
  | { kind: 'box'; half: Triple }
  /** Along its own y; `halfLength` is half the distance between the centres of its round ends. */
  | { kind: 'capsule'; radius: number; halfLength: number }
  /** The convex hull of 4 to 64 points given from `at`, with at most 64 faces. */
  | { kind: 'hull'; points: readonly Triple[] }
) & {
  at: Triple;
  /** Quaternion `[w, x, y, z]`. Default: not turned. */
  rot?: readonly [number, number, number, number];
  density?: number;
  mass?: number;
};
const SHAPE_KINDS = { sphere: 0, box: 1, capsule: 2, hull: 3 } as const;

/** No heat material, for `setBeamHeat`. */
export const NO_HEAT_MATERIAL = 0xffff_ffff;

/** What a world's parts cool into (`setHeat`). */
export interface HeatSurroundings {
  /** Air temperature, K. Default 288. */
  air?: number;
  /** What the sky radiates at under thick air, K. Default: the air. Fades to 288 K as the air thins. */
  sky?: number;
  /** Heat the air takes at sea-level density, W/(m²·K). Default 10, still air; a gale is nearer 100. */
  exchange?: number;
  /** Share of black-body radiation given off and taken in, 0 to 1. Default 0.85. */
  emissivity?: number;
  /** Water temperature, K. Default 288. */
  water?: number;
}
/**
 * Self-collision modes: off (the core's default), on with activation (16.3: damaged, folded and
 * driven parts collide with the rest of their craft; the assembler's default), or every tagged
 * part active (tests only).
 */
export const SELF_OFF = 0;
export const SELF_ON = 1;
export const SELF_FORCED = 2;
/** Velocity modes of `moveVessel`: turned with the craft, zeroed, or kept in the world frame. */
export const MOVE_ROTATE = 0;
export const MOVE_ZERO = 1;
export const MOVE_KEEP = 2;

/** One vessel of a `sendMove`: a live node of it, the pivot (default the origin) and the velocity mode (default `MOVE_ROTATE`). */
export interface VesselMove {
  readonly node: number;
  readonly pivot?: readonly [number, number, number];
  readonly mode?: number;
}
/** Slots one `CMD_SET_COLLIDE` record carries (six numbers of 24 bits). */
export const COLLIDE_SLOTS_PER_RECORD = 144;
/** The compartment of a hull triangle that bounds none, an open shell (`hull::NO_COMPARTMENT`). */
export const NO_COMPARTMENT = -1;
/** Vertices along one side of the deformable grid, and their spacing in metres (`terrain::GRID_N`, `GRID_CELL`). */
export const DEFORM_GRID_N = 128;
export const DEFORM_GRID_CELL = 0.25;
/** Cell ids one surface-cells record carries: 16 base-8 digits in each of its six numbers. */
export const CELLS_PER_RECORD = 96;
/** Material rows the table holds (row 0 is rock, fixed). */
export const MAX_MATERIALS = 8;
/** Joint drive modes (`joint::JOINT_FREE`, `JOINT_SERVO`, `JOINT_ROTOR`). */
export const JOINT_FREE = 0;
export const JOINT_SERVO = 1;
export const JOINT_ROTOR = 2;

/** No segment: a root's parent, a node with no segment (`segment::NO_SEGMENT`). */
export const NO_SEGMENT = 0xffff_ffff;
/** No body: a loose node, a segment that is not rigid (`body::NO_BODY`). */
export const NO_BODY = 0xffff_ffff;
/** Body flag: the slot holds a live body (`body::BODY_ALIVE`). */
export const BODY_ALIVE = 1;
/** Segment flag: never simulated as a live lattice once rigid bodies exist (`segment::SEG_NEVER_LIVE`). */
export const SEG_NEVER_LIVE = 1;
/** Segment flag: the sleep module never puts it to sleep (`segment::SEG_NEVER_SLEEP`; a wing in flight). */
export const SEG_NEVER_SLEEP = 2;
/**
 * Segment flag: a blast takes each of its nodes by the node's own radius, with no 5 cm footprint
 * floor (`segment::SEG_BLAST_OWN_RADIUS`, plan 028, phase 28.9). For a small body of many small
 * nodes, such as the cat. Changes nothing but the blast.
 */
export const SEG_BLAST_OWN_RADIUS = 4;

/** Most grid points along one side of a terrain (`terrain::MAX_GRID`). */
export const MAX_TERRAIN_GRID = 257;
/** Most heights one `CMD_TERRAIN_HEIGHTS` record carries. */
export const HEIGHTS_PER_RECORD = 6;

/** The result slot of a rejected record (`command::REJECTED`). */
export const REJECTED = 0xffff_ffff;

/** Bytes per record; the loader checks this against the core's own number. */
export const COMMAND_BYTES = 64;

/** Parameters of a beam, as in `world::BeamSpec`. */
export interface BeamSpec {
  rest: number;
  compliance: number;
  damping: number;
  yieldStrain: number;
  breakStrain: number;
}

/** An explosive tank's numbers (plan 022, phase 22.3); see `CommandBatch.setTankExplosive`. */
export interface TankExplosive {
  /** kg of TNT per kg of fuel fully mixed. */
  tnt: number;
  /** Contact or wall speed that ruptures the tank, m/s. */
  ruptureSpeed: number;
  /** The mixing share is 0 at or below this speed, m/s. */
  mixLo: number;
  /** The mixing share is 1 at or above this speed, m/s. */
  mixHi: number;
  /** Wall mass per area, kg/m²: a blast's impulse over it is the wall's speed. */
  skin: number;
  /** Share of its own beams that, broken, rupture the tank. */
  share: number;
}

/** How a tank leaks and burns (plan 035, phase 35.2b); see `CommandBatch.setTankFire`. */
export interface TankFire {
  /** Contact speed that opens a leak, m/s. Any broken beam of the tank opens one too. */
  leakSpeed: number;
  /** Contact speed that lights the leak it opens, m/s. */
  sparkSpeed: number;
  /** Fuel lost through a leak, kg/s. */
  leakRate: number;
  /** Heat that lands on the craft per kg burned, J. Most of a flame's heat leaves with the smoke. */
  heat: number;
  /** A wall this hot lights a leak, K. */
  ignition: number;
  /** A wall this hot, with fuel still behind it, ruptures the tank, K. Needs `setTankExplosive` too. */
  cookOff: number;
  /** The tank holds its own oxidiser, so it burns in a vacuum. Never under water. Default false. */
  ownOxidiser?: boolean;
  /** Metres round the flame that its heat lands on. Default 1.2. */
  reach?: number;
  /** Metres from the leak up to the middle of the flame. Default 1.1. */
  rise?: number;
  /** The fuel's specific heat, J/(kg·K): fuel behind a hot wall keeps it cool. Default 2000. */
  specificHeat?: number;
  /** The mixing share of a cook-off: 0 bursts the tank, up to 1 blasts it. Default 0. */
  cookMix?: number;
}

/** Indexed terrain relative to a double precision, planet-centred anchor in metres. */
export interface PlanetMesh {
  id: number;
  revision: number;
  material?: number;
  anchorM: readonly [number, number, number];
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}

function uint32(x: number): number {
  if (!Number.isInteger(x) || x < 0 || x > 0xffffffff) throw new RangeError('Expected an unsigned 32-bit index');
  return x;
}

/** The origin in body-fixed axes. Subtract the new origin from the previous one for sendRebase. */
export function planetPhysicsOrigin(point: readonly [number, number, number]): [number, number, number] {
  const snap = (v: number) => Math.round(v / 1024) * 1024 || 0;
  if (!point.every(Number.isFinite)) throw new RangeError('Expected a finite origin');
  return [snap(point[0]), snap(point[1]), snap(point[2])];
}

/** Sleeping modes accepted by {@link CommandBatch.setSleeping}. */
export type SleepMode = boolean | 'park' | 'coast' | 'air';

/** Recommended loose-piece settings for real-time game worlds (used by `setFastGameMode`). */
export const GAME_FAST_LOOSE: Readonly<LooseRest> = { settleSteps: 15, nudge: 0.01, whole: true };

/** How loose pieces rest, solids made by `addSolid` included: see {@link CommandBatch.setSleeping}. */
export interface LooseRest {
  /** Still steps before one rests: 10 to 60. Default 60, one second. */
  settleSteps?: number;
  /**
   * A blast that would slide a resting one less than this leaves it asleep, unmoved, m: 0 to 0.1.
   * Default 1 mm. Something the blast does move still wakes whatever it touches.
   */
  nudge?: number;
  /**
   * A sleeping piece made of beams that is pushed stays one rigid body until something could hurt
   * it, and only then bends or breaks (ABI 72). It costs less while many are pushed at once, and
   * moves a little differently from a live one. Default false.
   */
  whole?: boolean;
}

export class CommandBatch {
  #buf = new ArrayBuffer(COMMAND_BYTES * 64);
  #view = new DataView(this.#buf);
  #count = 0;

  /** Records in the batch. */
  get count(): number {
    return this.#count;
  }

  /** The used bytes (a view, valid until the next add). Copy it to keep it. */
  get bytes(): Uint8Array {
    return new Uint8Array(this.#buf, 0, this.#count * COMMAND_BYTES);
  }

  clear(): void {
    this.#count = 0;
  }

  /** A batch holding exactly these bytes (a recording read back). */
  static fromBytes(bytes: Uint8Array): CommandBatch {
    if (bytes.byteLength % COMMAND_BYTES !== 0) {
      throw new Error(`command bytes (${bytes.byteLength}) are not a whole number of ${COMMAND_BYTES}-byte records`);
    }
    const b = new CommandBatch();
    b.#reserve(bytes.byteLength / COMMAND_BYTES);
    new Uint8Array(b.#buf).set(bytes);
    b.#count = bytes.byteLength / COMMAND_BYTES;
    return b;
  }

  /** Adds a copy of `bytes`, whole records (another batch's, or part of a recording), at the end. */
  append(bytes: Uint8Array): void {
    if (bytes.byteLength % COMMAND_BYTES !== 0) throw new Error(`command bytes (${bytes.byteLength}) are not a whole number of ${COMMAND_BYTES}-byte records`);
    const records = bytes.byteLength / COMMAND_BYTES;
    this.#reserve(this.#count + records);
    new Uint8Array(this.#buf).set(bytes, this.#count * COMMAND_BYTES);
    this.#count += records;
  }

  #reserve(records: number): void {
    const need = records * COMMAND_BYTES;
    if (need <= this.#buf.byteLength) return;
    let size = this.#buf.byteLength;
    while (size < need) size *= 2;
    const next = new ArrayBuffer(size);
    new Uint8Array(next).set(new Uint8Array(this.#buf, 0, this.#count * COMMAND_BYTES));
    this.#buf = next;
    this.#view = new DataView(next);
  }

  #push(kind: number, a: number, b: number, f: readonly number[]): number {
    this.#reserve(this.#count + 1);
    const o = this.#count * COMMAND_BYTES;
    const v = this.#view;
    v.setUint32(o, kind, true);
    v.setUint32(o + 4, a, true);
    v.setUint32(o + 8, b, true);
    v.setUint32(o + 12, 0, true);
    for (let i = 0; i < 6; i++) v.setFloat64(o + 16 + i * 8, f[i] ?? 0, true);
    return this.#count++;
  }

  /** Returns the record's position in the batch; the core's result for it is at that slot. */
  addNode(x: number, y: number, z: number, invMass: number, radius: number): number {
    return this.#push(CMD_ADD_NODE, 0, 0, [x, y, z, invMass, radius]);
  }

  addBeam(a: number, b: number, s: BeamSpec): number {
    return this.#push(CMD_ADD_BEAM, a, b, [s.rest, s.compliance, s.damping, s.yieldStrain, s.breakStrain]);
  }

  deleteNode(node: number): number {
    return this.#push(CMD_DELETE_NODE, node, 0, []);
  }

  deleteBeam(beam: number): number {
    return this.#push(CMD_DELETE_BEAM, beam, 0, []);
  }

  /** Newtons on a node for the coming step only. */
  addForce(node: number, fx: number, fy: number, fz: number): number {
    return this.#push(CMD_ADD_FORCE, node, 0, [fx, fy, fz]);
  }

  /** Zero pins the node; anything else frees it with that inverse mass. */
  setInvMass(node: number, invMass: number): number {
    return this.#push(CMD_SET_INV_MASS, node, 0, [invMass]);
  }

  /**
   * Sets a flat terrain (all heights zero) of `nx` by `nz` points, `cell` metres apart, its first
   * point at `(x0, z0)`, with one friction coefficient. Replaces any terrain the world had.
   */
  setTerrain(nx: number, nz: number, x0: number, z0: number, cell: number, friction: number): number {
    return this.#push(CMD_SET_TERRAIN, nx, nz, [x0, z0, cell, friction]);
  }

  /** Writes up to six heights starting at grid index `start` (`i + j * nx`). */
  terrainHeights(start: number, heights: readonly number[]): number {
    if (heights.length < 1 || heights.length > HEIGHTS_PER_RECORD) {
      throw new Error(`a terrain record carries 1 to ${HEIGHTS_PER_RECORD} heights, not ${heights.length}`);
    }
    return this.#push(CMD_TERRAIN_HEIGHTS, start, heights.length, heights);
  }

  /**
   * Adds a thruster from node `tail` to node `head` with a maximum thrust in newtons; its throttle
   * starts at zero. The core's result for it is the thruster's index (numbered in the order added).
   */
  addThruster(tail: number, head: number, maxThrust: number): number {
    return this.#push(CMD_ADD_THRUSTER, tail, head, [maxThrust]);
  }

  /**
   * Gives `thruster` a gimbal (phase 23.1): each of its two angles held within ±`limit` radians
   * (0 to 0.5) and turned at most `rate` radians a second. `refNode` (not the tail or head) fixes
   * the engine's frame: `z` tail to head, `x` toward `refNode` square to `z`, `y = z × x`. Angles
   * and targets start at 0.
   */
  setupGimbal(thruster: number, limit: number, rate: number, refNode: number): number {
    return this.#push(CMD_SET_GIMBAL, thruster, 1, [limit, rate, refNode]);
  }

  /**
   * Steers a gimballed thruster (phase 23.1): target angles `p` about the engine frame's x and `q`
   * about its y, radians, held within the limit. The push runs along
   * `sin(q)cos(p) x − sin(p) y + cos(p)cos(q) z`; the angles move toward the targets at the rate.
   */
  setGimbal(thruster: number, p: number, q: number): number {
    return this.#push(CMD_SET_GIMBAL, thruster, 0, [p, q]);
  }

  /**
   * Makes `beam` a rope (`rope` true) or a beam again (phase 23.3). A rope pulls when stretched
   * past its rest length and gives no force, and no damping, when slack; it breaks at its own
   * break strain, in tension only.
   */
  setBeamRope(beam: number, rope: boolean): number {
    return this.#push(CMD_SET_BEAM_ROPE, beam, rope ? 1 : 0, []);
  }

  /** Sets a thruster's throttle, 0 to 1. It pushes every step from now until it is set again. */
  setThrottle(thruster: number, throttle: number): number {
    return this.#push(CMD_SET_THROTTLE, thruster, 0, [throttle]);
  }

  /**
   * Makes a tank holding `fuel` of at most `capacity` kg (plan 021, ABI 43). Result: the tank's
   * index. Its nodes are added with {@link addTankNodes}.
   */
  addTank(capacity: number, fuel: number): number {
    return this.#push(CMD_ADD_TANK, 0, 0, [capacity, fuel]);
  }

  /**
   * Adds nodes to a tank, each with its share of the fuel (shares meant to sum to 1 over the
   * tank). Send it after the nodes' masses are set: a node's mass as it joins is its fuel-free
   * mass plus its share of the fuel held then. Longer lists are split into records of three.
   * Returns the index of the last record.
   */
  addTankNodes(tank: number, nodes: readonly (readonly [node: number, share: number])[]): number {
    if (nodes.length === 0) throw new Error('a tank record needs at least one node');
    let last = -1;
    for (let i = 0; i < nodes.length; i += 3) {
      const part = nodes.slice(i, i + 3);
      last = this.#push(CMD_ADD_TANK, tank, part.length, part.flat());
    }
    return last;
  }

  /**
   * Feeds `thruster` from up to five tanks, drawn in the order given, at `flow` kg/s at full
   * throttle. When the tanks run dry the thruster flames out (event 16) and its throttle goes to
   * zero. Result: the feed's index.
   */
  addFeed(thruster: number, flow: number, tanks: readonly number[]): number {
    if (tanks.length < 1 || tanks.length > 5) throw new Error(`a feed draws from 1 to 5 tanks, not ${tanks.length}`);
    return this.#push(CMD_ADD_FEED, thruster, tanks.length, [flow, ...tanks]);
  }

  /** Sets a tank's fuel at once, 0 to capacity: a valve, a dump or a refuel. */
  setFuel(tank: number, fuel: number): number {
    return this.#push(CMD_SET_FUEL, tank, 0, [fuel]);
  }

  /**
   * Fires a decoupler (plan 021, phase 21.3): breaks every live beam of break group `group`, then
   * pushes the two sides apart with `impulse` newton-seconds each, along `(dx, dy, dz)` (any length
   * above zero) from the side pushed back to the side pushed ahead, as forces over the coming step.
   * The pair adds no momentum. The core sends `EVENT_STAGED` at the start of that step. Rejected
   * for an unknown group, one already fired, a negative impulse or a zero direction.
   */
  fireDecoupler(group: number, impulse: number, dx: number, dy: number, dz: number): number {
    return this.#push(CMD_FIRE_DECOUPLER, group, 0, [impulse, dx, dy, dz]);
  }

  /**
   * Sets the movement clamp's limit (plan 025, phase 25.3a): the largest speed, in m/s, a node may
   * move at relative to the mean velocity of its island (default 1000). A craft coasting at orbital
   * speed is not clamped; only parts flying apart within it are. An island holding a pinned node
   * measures from rest. Rejected unless above zero and finite.
   */
  setMaxSpeed(speed: number): number {
    return this.#push(CMD_SET_MAX_SPEED, 0, 0, [speed]);
  }

  /**
   * Packs the vessel holding `node` for rails (plan 025, phase 25.4): it leaves the solve and the
   * contact search, frozen as it is, and its rigid state is listed by `Core.packed`. The host moves
   * that state along its own path. Rejected for a dead or packed node, a vessel with a pinned node,
   * a thruster on it with its throttle above zero, or a rigid segment lying partly in another vessel.
   */
  packVessel(node: number): number {
    return this.#push(CMD_PACK_VESSEL, node, 0, []);
  }

  /**
   * Takes the vessel holding `node` out of the world for good (plan 038, phase 38.3): wreckage a
   * game no longer wants. Craft joined by a live joint are one vessel and go together. Its node and
   * beam indices are free for the next piece, so drop any the host kept. Parked pieces within about
   * 0.1 m wake, in case they leaned on it; the rest stay asleep. The coming step sends
   * `EVENT_VESSEL_RETIRED`. Rejected, and nothing removed, for a dead or packed node or a vessel
   * holding a character.
   */
  retireVessel(node: number): number {
    return this.#push(CMD_RETIRE_VESSEL, node, 0, []);
  }

  /**
   * Unpacks the vessel holding packed `node` (phase 25.4) with the rigid velocity `vel` and spin
   * `spin` (world frame, about its centre). Stage `setMove(shift, rot)` first in the same batch to
   * put it back elsewhere: the shift from the pack centre and the rotation (vector, at most π) since
   * the pack, turned about the pack centre. With no staged move it unpacks where it packed.
   */
  unpackVessel(node: number, vel: readonly [number, number, number], spin: readonly [number, number, number] = [0, 0, 0]): number {
    return this.#push(CMD_UNPACK_VESSEL, node, 0, [vel[0], vel[1], vel[2], spin[0], spin[1], spin[2]]);
  }

  /**
   * Adds a segment (plan 005). `parent` is a segment already added, or `NO_SEGMENT` for a root;
   * `area` and `bending` describe the seam to the parent (finite, zero or more; a root's are checked
   * and not stored). The core's result is the segment's index, numbered in the order added.
   */
  addSegment(parent: number, flags: number, area: number, bending: number): number {
    return this.#push(CMD_ADD_SEGMENT, parent, flags, [area, bending]);
  }

  /** Puts a node in a segment; its mass joins the segment's stored mass. A node has one segment. */
  setNodeSegment(node: number, segment: number): number {
    return this.#push(CMD_SET_NODE_SEGMENT, node, segment, []);
  }

  /**
   * Makes a segment rigid (plan 005, phase 5.2), merged with `withSegment`'s group when given (and
   * with any body either already rides). Keeps momentum and spin; no node moves. The core's result
   * is the body's slot (its lowest segment), or rejected for a rod, a single node or no mass.
   */
  makeRigid(segment: number, withSegment: number = NO_SEGMENT): number {
    return this.#push(CMD_MAKE_RIGID, segment, withSegment, []);
  }

  /** Releases a rigid segment: its nodes go loose with the body's velocity, the rest stays rigid. */
  releaseRigid(segment: number): number {
    return this.#push(CMD_RELEASE_RIGID, segment, 0, []);
  }

  /**
   * Adds a hinge joint (plan 005, phase 5.5). Each side is two nodes on the axis and one reference
   * node off it; each node may be loose, pinned or riding a rigid body. `a0` is pinned to `b0` and
   * `a1` to `b1`, so only the turn about the axis is free. The angle is zero in the current pose;
   * `min` and `max` are limits in radians, `-pi <= min <= 0 <= max <= pi` (`-pi` and `pi` for none).
   * The core's result is the joint's index, or rejected for a dead or repeated node, all six on one
   * body, a limit out of range, or a zero-length axis or arm.
   */
  addJoint(a0: number, a1: number, refA: number, b0: number, b1: number, refB: number, min: number = -Math.PI, max: number = Math.PI): number {
    return this.#push(CMD_ADD_JOINT, a0, b0, [a1, b1, refA, refB, min, max]);
  }

  /**
   * Sets a joint's drive: `JOINT_FREE`, `JOINT_SERVO` (target angle in [-pi, pi], moved toward at
   * `rate` rad/s) or `JOINT_ROTOR` (target speed in rad/s), with the drive torque capped at `cap`
   * newton-metres in every substep.
   */
  setJointTarget(joint: number, mode: number, target: number, rate: number, cap: number): number {
    return this.#push(CMD_SET_JOINT_TARGET, joint, mode, [target, rate, cap]);
  }

  /**
   * Locks a joint at the angle it has now, held up to `breakTorque` newton-metres (above zero;
   * `Infinity` never breaks), or unlocks it (ABI 27). Past its break torque the lock lets go in one
   * step with an `EVENT_JOINT_BROKEN` and the joint is free. Result: 1, or rejected.
   */
  setJointLock(joint: number, lock: boolean, breakTorque = Infinity): number {
    return this.#push(CMD_SET_JOINT_LOCK, joint, lock ? 1 : 0, [breakTorque]);
  }

  /**
   * Sets the pin force in newtons that tears a hinge apart (ABI 50; above zero, `Infinity` never
   * does). A step whose mean pin force passes it leaves the joint dead with an
   * `EVENT_JOINT_BROKEN` (value: the threshold), and the two sides become separate vessels.
   * Result: 1, or rejected (not a hinge, already dead).
   */
  setJointPinBreak(joint: number, force: number): number {
    return this.#push(CMD_SET_JOINT_PIN_BREAK, joint, 0, [force]);
  }

  /**
   * Makes a hinge hurtable (ABI 50, plan 028, phase 28.5). A step whose mean pin force passes
   * `force` newtons (`Infinity` never) hurts it once: its limits widen by `widen` radians each way
   * and its servo cap is multiplied by `weak` (0 to 1), with an `EVENT_JOINT_HURT`. Tearing is
   * still `setJointPinBreak`; a torn hurtable joint also sends `EVENT_LIMB_LOST`.
   * Result: 1, or rejected (not a hinge, dead, or numbers out of range).
   */
  setJointHurt(joint: number, force: number, widen: number, weak: number): number {
    return this.#push(CMD_SET_JOINT_HURT, joint, 0, [force, widen, weak]);
  }

  /**
   * Turns on a character's fall damage (ABI 50): a landing at `landingSpeed` m/s downward or more
   * sends one `EVENT_HARD_LANDING` (0 for none), and one at `hurtSpeed` or more also hurts every
   * hurtable leg joint. Result: 1, or rejected.
   */
  setCharacterDamage(character: number, landingSpeed: number, hurtSpeed: number): number {
    return this.#push(CMD_SET_CHARACTER_DAMAGE, character, 0, [landingSpeed, hurtSpeed]);
  }

  /**
   * Seats a character in a rover (plan 028, phase 28.6, ABI 50). `seat`, `ref0` and `ref1` are three
   * nodes of the rover not on a line (the rover's `seat` field). At the next step the character
   * becomes one rigid body held to them by six beams, its mass joins the rover's and
   * `EVENT_SEATED` is sent. It is thrown out by `ejectCharacter`, or when the seat node's velocity
   * changes by more than `limit` m/s in one step (a crash; `Infinity` for command only), with
   * `EVENT_EJECTED`: the pieces fly on at the seat's velocity before the impact, as a ragdoll.
   * Result: 1, or rejected (unknown, dead or already seated character, bad nodes, `limit <= 0`).
   */
  seatCharacter(character: number, seat: number, ref0: number, ref1: number, limit: number = Infinity): number {
    return this.#push(CMD_SEAT_CHARACTER, character, seat, [ref0, ref1, limit]);
  }

  /** Throws a seated character out at the next step. Result: 1, or rejected if it is not seated. */
  ejectCharacter(character: number): number {
    return this.#push(CMD_EJECT_CHARACTER, character, 0, []);
  }

  /**
   * Makes plate `plate` a parachute (plan 023, phase 23.4, ABI 52). The canopy is the `canopy` beams
   * from `firstBeam`, built at their open lengths, then the `lines` rope beams that follow them. The
   * canopy beams are packed to `packed` (in (0, 1]) of their open length and the plate's deploy
   * fraction is set to 0. `tieGroup` is a break group holding the packed canopy to the craft
   * (`-1` for none); the first `deployChute` breaks it. Result: the chute's index, or rejected
   * (not a plate, already a chute, bad counts or share, beams dead, broken or in another chute,
   * canopy beams that are ropes, lines that are not, an unknown group).
   */
  addChute(plate: number, firstBeam: number, canopy: number, lines: number, packed: number, tieGroup = -1): number {
    return this.#push(CMD_ADD_CHUTE, plate, firstBeam, [canopy, lines, packed, tieGroup]);
  }

  /**
   * Opens parachute `chute` toward deploy fraction `target` over `seconds` (zero opens it in one
   * step). The plate's area follows the fraction and the canopy beams grow from packed to open as
   * its square root. Each call is a stage, so a reefed opening is two calls; a target must be above
   * the last one and at most 1. The first call breaks the tie group. The core sends
   * `EVENT_CHUTE_DEPLOYED` (value: the target) on the next step. Result: 1, or rejected.
   */
  deployChute(chute: number, target: number, seconds: number): number {
    return this.#push(CMD_DEPLOY_CHUTE, chute, 0, [target, seconds]);
  }

  /**
   * Puts `force` (newtons, world frame: what the gas or the weight does to the ground) on the
   * ground for the coming step, spread evenly over a disk of `radiusMetres` around `centre` on the
   * ground's own plane there (plan 030, phase 30.1). Send it again every step it acts; many may
   * overlap, in any order. The part along the ground's normal into it compacts soft ground in the
   * deformable grid or the planet patch, by the same bearing law as a wheel's rut; rock and pads
   * (a cell of stiffness or max depth zero, and the vertices touching one) hold. No node is pushed:
   * thrust and any pressure back on parts stay ordinary forces. The radius is rounded to whole
   * millimetres, 0.001 to 1000 m. The world sends `ground-changed` after a step that moved the
   * ground; `World.groundChanged()` gives the vertices. Result: how many patch vertices the disk
   * reaches now (0 off the patch, not an error), or rejected for a number not finite, a radius out
   * of range, or no ground.
   */
  surfaceLoad(centre: Vec3Like, force: Vec3Like, radiusMetres: number): number {
    const mm = Math.round(radiusMetres * 1000);
    // Out of range or not a number: 0 makes the core reject it.
    const a = Number.isFinite(mm) && mm >= 1 && mm <= MAX_SURFACE_LOAD_RADIUS * 1000 ? mm : 0;
    return this.#push(CMD_SURFACE_LOAD, a, 0, [centre.x, centre.y, centre.z, force.x, force.y, force.z]);
  }

  /**
   * Sets material row `row`'s erosion (plan 030, phase 30.2; `EROSION_PRESETS` in `surface.ts`
   * holds a starting set): `looseDepth` metres of it can erode (0: never), `density` kg/m³ as it
   * lies, scouring starts above `scourThreshold` Pa and removes `erosionRate` metres per second per
   * pascal over it, and `pressureShare` (0 to 1) of the normal pressure scours as tangential stress
   * does. Each step, the surface loads' stresses erode the patch's vertices of that material, at
   * most 1 cm a step each; `World.erosion()` gives what went, per 1 m tile. One table for the
   * world's ground, flat or planet; the rows match `setSurface`'s. Result: 1, or rejected for row
   * 0 or past 7, a number not finite or below zero, a share above 1, or no ground.
   */
  setErosion(row: number, looseDepth: number, density: number, scourThreshold: number, erosionRate: number, pressureShare: number): number {
    return this.#push(CMD_SET_EROSION, row, 0, [looseDepth, density, scourThreshold, erosionRate, pressureShare]);
  }

  /**
   * Sets material row `row`'s crater law (plan 022, phase 22.3b; `CRATER_PRESETS` in `surface.ts`
   * holds a starting set): a blast of W kg of TNT at the surface cuts a bowl of radius
   * `radiusK · W^0.3` metres (0: never craters) and depth `depthRatio` times that, shrinking as the
   * blast is raised and gone above a cut-off height; no vertex is cut more than `digDepth` metres in
   * all, and `density` kg/m³ turns the volume into the mass the erosion table and the ground event
   * report. One table for the world's ground, flat or planet; the rows match `setSurface`'s. A
   * blast whose front starts while any row craters cuts its crater the same step. Result: 1, or
   * rejected for row 0 or past 7, a number not finite or below zero, or no ground.
   */
  setCrater(row: number, radiusK: number, depthRatio: number, digDepth: number, density: number): number {
    return this.#push(CMD_SET_CRATER, row, 0, [radiusK, depthRatio, digDepth, density]);
  }

  /**
   * Writes the compaction depth (metres below `base − removed`) of up to six patch vertices from
   * `first` (`i + 128 j`) on, the flat deform grid's or the planet patch's (plan 030, phase 30.3);
   * each height becomes `base − removed − compaction` at once. With `patchRemoved` it puts back a
   * site read with `World.groundPatch()`, bit for bit; `World.restorePatch` does both for a whole
   * patch. Result: 1, or rejected with no patch, a run past it, more than six values, or a depth not
   * finite, below zero or past the vertex material's max depth (0 beside a hard cell).
   */
  patchCompaction(first: number, depths: readonly number[]): number {
    return this.#push(CMD_PATCH_COMPACTION, first, depths.length, depths);
  }

  /** As `patchCompaction`, for the eroded depth; the limit is the material's loose depth. */
  patchRemoved(first: number, depths: readonly number[]): number {
    return this.#push(CMD_PATCH_REMOVED, first, depths.length, depths);
  }

  /**
   * A blast of `yieldKg` kilograms of TNT at `(x, y, z)` (plan 022, phases 22.1 and 22.2b, ABI 56).
   * Every free node within `radius` metres (and within 40 m per cube root of a kilogram) takes the
   * impulse of the stated law, Kingery-Bulmash scaled impulse times its footprint
   * `π·max(r, 0.05 m)²` (and walls and wings their facing area), away from the centre; its speed
   * change is clipped to the max speed. The impulse travels as a shock front: a node takes it from
   * when the front reaches it (the source's arrival time), over the positive phase that follows,
   * so 100 kg reaches 60 m about 0.13 s after 6 m. A rigid solid takes it on every face that looks
   * at the centre, so it is pushed and turned (plan 038, ABI 71); it is not in the count
   * returned. Pinned nodes and static solids take nothing, there is no shielding. The craft it
   * reaches wake. The core sends `EVENT_EXPLOSION` at the start of the coming step, and the front has a row in `Core.blasts` each step until it has passed. `vessel`
   * is kept in the row (0xFFFFFFFF for none). Result: the number of nodes within reach at the
   * command. Rejected for a centre that is not finite or a yield or radius not finite and above
   * zero.
   */
  blast(x: number, y: number, z: number, yieldKg: number, radius: number, vessel: number = 0xffffffff): number {
    return this.#push(CMD_BLAST, vessel, 0, [x, y, z, yieldKg, radius]);
  }

  /**
   * Gives `beam` a blast width, metres (plan 022, phase 22.2c, ABI 57). A beam with a width above
   * 0 catches a blast along its length: `I · width · length · facing`, the facing the sine of the
   * angle between the beam and the line to the centre, pushed square to the beam and away from
   * the centre, half on each end. 0, the default, catches nothing; leave it 0 on a member that
   * already carries walls, or their area is caught twice. Result 1. Rejected for a beam out of
   * range or dead, or a width that is not finite or is below 0.
   */
  setBeamBlastWidth(beam: number, width: number): number {
    return this.#push(CMD_SET_BEAM_BLAST_WIDTH, beam, 0, [width]);
  }

  /**
   * Tags `tank` as explosive (plan 022, phase 22.3, ABI 58); `src/propellants.ts` has the table
   * of kinds. A tagged tank ruptures when one of its nodes meets anything at `ruptureSpeed` m/s or
   * more, when a blast gives its wall `impulse / skin` m/s or more, or when `share` of its own
   * beams have broken; it acts in the coming step, at most four a step, in tank order. On rupture
   * its beams break and its fuel is gone. It blasts with `fuel · tnt · mix` kg of TNT if a spread
   * hashed from the step and the tank falls under `mix`, the mixing share, which rises from 0 at
   * `mixLo` to 1 at `mixHi` m/s of the speed that ruptured it; otherwise it bursts with no blast.
   * `EVENT_TANK_RUPTURED` says which. Result 1. Rejected for a tank out of range or ruptured, a
   * value not finite, `tnt` below 0, a speed or `skin` not above 0, `mixHi` not above `mixLo`, or
   * `share` outside (0, 1].
   */
  setTankExplosive(tank: number, p: TankExplosive): number {
    return this.#push(CMD_SET_TANK_EXPLOSIVE, tank, 1, [p.tnt, p.ruptureSpeed, p.mixLo, p.mixHi, p.skin, p.share]);
  }

  /** Clears a tank's explosive tag (ABI 58), with any rupture it was waiting on. Result 1. */
  clearTankExplosive(tank: number): number {
    return this.#push(CMD_SET_TANK_EXPLOSIVE, tank, 0, []);
  }

  /**
   * Sets off a tagged tank in the coming step with mixing share `mix`, 0 to 1 (ABI 58): 1 always
   * blasts with all its fuel, 0 always bursts. Result 1. Rejected for a tank not tagged or already
   * ruptured, or a share outside 0 to 1.
   */
  explode(tank: number, mix: number): number {
    return this.#push(CMD_EXPLODE, tank, 0, [mix]);
  }

  /**
   * Adds a sliding joint (plan 014, phase 14.2, ABI 28), nodes as for `addJoint`: `a0 → a1` is the
   * line of travel on side A, and side B (`b0`, `b1`, `refB`) slides along it without turning. The
   * position is zero in the current pose; `min` and `max` are travel limits in metres,
   * `min <= 0 <= max` (infinite for none). It is a joint like a hinge: `setJointTarget` (servo only,
   * target in metres, rate in m/s, cap in newtons), `setJointLock` (break force in newtons) and the
   * joint outputs (metres and newtons) all take its index. Result: the index, or rejected.
   */
  addSlider(a0: number, a1: number, refA: number, b0: number, b1: number, refB: number, min: number = -Infinity, max: number = Infinity): number {
    return this.#push(CMD_ADD_SLIDER, a0, b0, [a1, b1, refA, refB, min, max]);
  }

  /**
   * Adds a wheel (plan 014, phase 14.3, ABI 29) on the two hub nodes `a` and `b` (the axle; both
   * ride one rigid body). `radius` is the rolling radius in metres, rim nodes included; `patch` the
   * footprint radius on soft ground; `crr` the rolling resistance coefficient; `gripLong` and
   * `gripLat` the grip along and across the rolling direction, each in 0 to 1. The body meets the
   * ground as a true circle in the wheel plane, and its rim nodes stop touching the ground (they
   * still collide with other craft). Result: the wheel index, or rejected.
   */
  addWheel(a: number, b: number, radius: number, patch: number = 0, crr: number = 0, gripLong: number = 1, gripLat: number = 1): number {
    return this.#push(CMD_ADD_WHEEL, a, b, [radius, patch, crr, gripLong, gripLat]);
  }

  /**
   * Sets a slider's spring: `rate` N/m toward `rest` metres from the build pose, and a damper of
   * `damping` N·s/m (ABI 28). Both zero (the default) is a free slide. Result: 1, or rejected for a
   * hinge or a negative number.
   */
  setSliderSpring(joint: number, rate: number, damping: number, rest = 0): number {
    return this.#push(CMD_SET_SLIDER_SPRING, joint, 0, [rate, damping, rest]);
  }

  /**
   * Adds a wheel unit (plan 014, phase 14.9, ABI 30): one wheel body hung on the chassis by one joint.
   * `a0 → a1` is the strut line on the chassis and `refA` its steering reference; `b0 → b1` is the
   * wheel's axle (the hub is its midpoint, which must lie on the strut line, the axle square to it)
   * and `refB` a rim node. Suspension travel along `a0 → a1` is limited to `min <= 0 <= max` metres
   * from the current pose (infinite for none). Steering is the usual joint servo
   * (`setJointTarget`); the spin drive is `setUnitSpin`. Result: the joint's index, or rejected.
   */
  addWheelUnit(a0: number, a1: number, refA: number, b0: number, b1: number, refB: number, min: number = -Infinity, max: number = Infinity): number {
    return this.#push(CMD_ADD_WHEEL_UNIT, a0, b0, [a1, b1, refA, refB, min, max]);
  }

  /**
   * Sets a wheel unit's spring `rate` N/m toward `rest` metres from the build pose, its `damping`
   * N·s/m, the hub `load` in newtons that breaks the unit (the mean over a step, like
   * `setJointPinBreak`; above zero, `Infinity` never), and its
   * steering limits in radians from the build pose (`-pi <= steerMin <= 0 <= steerMax <= pi`).
   * Result: 1, or rejected for a joint that is not a wheel unit or a bad number.
   */
  setUnit(joint: number, rate: number, damping: number, rest: number, load: number, steerMin: number, steerMax: number): number {
    return this.#push(CMD_SET_UNIT, joint, 0, [rate, damping, rest, load, steerMin, steerMax]);
  }

  /**
   * Sets a wheel unit's spin drive: target speed `speed` rad/s about the axle, torque capped at
   * `cap` newton-metres (zero: the wheel spins free; speed zero with a cap is a brake). Result: 1,
   * or rejected for a joint that is not a wheel unit.
   */
  setUnitSpin(joint: number, speed: number, cap: number): number {
    return this.#push(CMD_SET_UNIT_SPIN, joint, 0, [speed, cap]);
  }

  /**
   * Switches sleeping on or off (plan 005, phase 5.8): barely loaded segments go rigid and wake
   * under load or on a trigger. On also switches the stress estimate on. Off wakes every sleeping
   * segment at the start of the next step. Off by default. `'park'` is on with parking (ABI 37,
   * plan 020, phase 20.3): a grounded island at rest is frozen whole and skipped until a force, a
   * throttle, a touch, soft ground sinking beside it, a terrain height changed under it, a deleted
   * node it was joined to or leaned on, or a command that names it wakes it. Commands that change the
   * world (a new terrain, water, air, contact settings) or move a vessel wake everything.
   * `'coast'` is `'park'` plus rest in flight (ABI 67, plan 040): a craft coasting in vacuum,
   * around a planet too, may go rigid until something loads it. A craft with joints rests there
   * while they hold still, one body a side; a joint that moves wakes it (plan 040, phase 40.3).
   * In air the flight rule of the other modes holds.
   * `'air'` is `'coast'` plus opt-in whole-vessel resting during steady air flight (ABI 73,
   * plan 040, phase 40.2): a vessel in air rests all eligible segments at once while keeping its
   * awake substep count so air integration stays on the same step size. A craft with joints
   * stays awake in air.
   *
   * `loose` (ABI 70, plan 038) is for a world covered in loose things, with `'park'`, `'coast'`
   * or `'air'` only. It applies to rocks, crates and wreckage: pieces of at most 64 nodes with no
   * engine, wheel, character, hull or working joint. Craft keep the usual rules, and so does
   * everything when it is left out. Each call sets it anew.
   */
  setSleeping(on: SleepMode, loose: LooseRest = {}): number {
    const mode = on === 'air' ? 4 : on === 'coast' ? 3 : on === 'park' ? 2 : on ? 1 : 0;
    return this.#push(CMD_SET_SLEEPING, mode, 0, [loose.settleSteps ?? 0, loose.nudge ?? 0, loose.whole ? 1 : 0]);
  }

  /**
   * Turns on every opt-in real-time game speedup in one call: grounded parking, vacuum coasting,
   * resting in steady air flight (with full substeps preserved), and fast whole-body resting for
   * loose rocks, crates and wreckage (`GAME_FAST_LOOSE`). Pass `loose` to override any loose-piece
   * field. Emits a single `CMD_SET_SLEEPING` command (mode 4, ABI 73).
   */
  setFastGameMode(loose: LooseRest = {}): number {
    return this.setSleeping('air', { ...GAME_FAST_LOOSE, ...loose });
  }

  /**
   * Breaks a beam as if it had snapped (plan 005, phase 5.10): it stays in its slot, flagged
   * broken, and carries nothing. The coming step checks whether the structure fell into separate
   * vessels. Rejected for a beam that is not live or is already broken. No break event.
   */
  breakBeam(beam: number): number {
    return this.#push(CMD_BREAK_BEAM, beam, 0, []);
  }

  /**
   * Sets the air (plan 006, phase 6.1): sea-level density in kg/m^3 (default 1.225), scale height
   * in metres (8500; 0 means constant density), wind velocity in m/s (zero) and speed of sound in
   * m/s (340, above zero). Density at height y is `rho0 * exp(-y / H)`. Replaces the settings whole;
   * a world that never sends it has no air entry in its hash.
   */
  setAir(rho0: number, scaleHeight: number, wind: readonly [number, number, number], soundSpeed: number): number {
    return this.#push(CMD_SET_AIR, 0, 0, [rho0, scaleHeight, wind[0], wind[1], wind[2], soundSpeed]);
  }

  /**
   * Optional tangent wind added to setAir's uniform vector. East and north
   * in m/s (±500). Shear is fractional growth up to 100 m (−1 to 2).
   * Gust is fractional amplitude (0 to 1) of an eight-second travelling wave.
   * Both default to zero. Null removes only this layer.
   */
  setWeather(wind: { east: number; north: number; shear?: number; gust?: number; seed?: number } | null): number {
    if (wind === null) return this.#push(CMD_SET_WEATHER, 0, 0, []);
    const seed = wind.seed ?? 0;
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Invalid wind seed');
    return this.#push(CMD_SET_WEATHER, 1, seed, [wind.east, wind.north, wind.shear ?? 0, wind.gust ?? 0]);
  }

  /**
   * One column at a local base point, rising along local up. Radius in
   * metres includes the sinking ring (0.1 to 100000). The rising core
   * uses half that radius. Rise is signed m/s (±200). Null clears it.
   */
  setThermal(column: { base: readonly [number, number, number]; radius: number; rise: number } | null): number {
    if (column === null) return this.#push(CMD_SET_THERMAL, 0, 0, []);
    const [x, y, z] = column.base;
    return this.#push(CMD_SET_THERMAL, 1, 0, [x, y, z, column.radius, column.rise]);
  }

  /**
   * Start one vortex here on this tick, replacing any previous track. Radius
   * in metres, rounded to mm. Peak swirl speed 0–500 m/s. Optional travel
   * components ±500 m/s. Travel follows a great circle on a planet and
   * wraps the cylinder in a wall frame. Null clears the track.
   */
  setVortex(storm: { base: readonly [number, number, number]; radius: number; speed: number;
    east?: number; north?: number } | null): number {
    if (storm === null) return this.#push(CMD_SET_VORTEX, 0, 0, []);
    const { base, radius, speed, east = 0, north = 0 } = storm;
    if (!(radius >= 0.1 && radius <= 100_000)) throw new RangeError('Invalid vortex radius');
    return this.#push(CMD_SET_VORTEX, 1, Math.round(radius * 1000), [...base, speed, east, north]);
  }

  /**
   * Switches heat on and says what parts cool into (plan 035). Send it again when the surroundings
   * change, such as on entering another planet's air. Null pauses heat: temperatures and the
   * strength they left stay as they are. Nodes and beams take part once `setNodeHeat` and
   * `setBeamHeat` (or `compileHeat`, for a whole craft) have described them.
   */
  setHeat(around: HeatSurroundings | null): number {
    const air = around?.air ?? 288;
    return this.#push(CMD_SET_HEAT, around === null ? 0 : 1, 0,
      [air, around?.sky ?? air, around?.exchange ?? 10, around?.emissivity ?? 0.85, around?.water ?? 288]);
  }

  /**
   * Heat material `row` (the next free one, or one to replace): conductivity in W/(m·K) and its
   * strength table, `[kelvin, share of cold strength]` with temperatures rising and shares never
   * rising. A last share of 0 is the melting point. `keepsLoss`: strength does not return on
   * cooling. At most 16 points. Beams read their conductivity when `setBeamHeat` runs.
   */
  setHeatMaterial(row: number, m: { conductivity: number; strength: readonly (readonly [number, number])[]; keepsLoss?: boolean }): number {
    const first = this.#push(CMD_SET_HEAT_MATERIAL, row, m.keepsLoss ? 1 : 0, [m.conductivity]);
    for (const [kelvin, share] of m.strength) this.#push(CMD_ADD_HEAT_POINT, row, 0, [kelvin, share]);
    return first;
  }

  /** A node's heat capacity in J/K (0 takes no part) and the area it cools from, m². */
  setNodeHeat(node: number, capacity: number, area: number): number {
    return this.#push(CMD_SET_NODE_HEAT, node, 0, [capacity, area]);
  }

  /** A beam's heat material row (or `NO_HEAT_MATERIAL`) and the section heat flows through, m². */
  setBeamHeat(beam: number, row: number, section: number): number {
    return this.#push(CMD_SET_BEAM_HEAT, beam, row, [section]);
  }

  /** Sets a node's temperature, K. */
  setTemperature(node: number, kelvin: number): number {
    return this.#push(CMD_SET_TEMPERATURE, node, 0, [kelvin]);
  }

  /** Watts put into a node from now on, until sent again: a fire, sunlight, a laser. */
  setHeatPower(node: number, watts: number): number {
    return this.#push(CMD_SET_HEAT_POWER, node, 0, [watts]);
  }

  /**
   * Lets a tank leak and burn (plan 035, phase 35.2b). A hit or a broken beam opens one leak; a
   * harder hit, a hot wall or a running engine beside it lights it, and the flame heats the craft
   * until the fuel runs out. Needs `setHeat` and the craft's `compileHeat` to weaken anything.
   * Send it again to change the numbers of a live fire. Returns the first of its two records.
   */
  setTankFire(tank: number, p: TankFire): number {
    const first = this.#push(CMD_SET_TANK_FIRE, tank, p.ownOxidiser ? 3 : 1, [p.leakSpeed, p.sparkSpeed, p.leakRate, p.heat, p.ignition, p.cookOff]);
    this.#push(CMD_SET_TANK_FLAME, tank, 0, [p.reach ?? 1.2, p.rise ?? 1.1, p.specificHeat ?? 2000, p.cookMix ?? 0]);
    return first;
  }

  /** Takes a tank's fire away: any leak closes and any flame goes out. */
  clearTankFire(tank: number): number {
    return this.#push(CMD_SET_TANK_FIRE, tank, 0, []);
  }

  /**
   * Opens a leak in a tank `setTankFire` has tagged, at its node `node` (any of its nodes if left
   * out), and lights it if `lit` and it can burn there. Rejected for an empty or ruptured tank.
   */
  leakTank(tank: number, lit = true, node = 0xffff_ffff): number {
    return this.#push(CMD_LEAK_TANK, tank, node, [lit ? 1 : 0]);
  }

  /**
   * Makes a rigid solid from shapes alone, with no nodes or beams (plan 031): a crate, a rock, a
   * platform. A static one never moves, but shifts with the ground. The core's result for the
   * returned record is the solid's segment, which is also its slot in the world's body arrays.
   *
   * They collide with craft that have collision flags, the ground, water and each other.
   */
  addSolid(shapes: readonly SolidShape[], options: { fixed?: boolean; vel?: Triple; spin?: Triple } = {}): number {
    const { fixed = false, vel = [0, 0, 0], spin = [0, 0, 0] } = options;
    return this.#shapes(CMD_ADD_SOLID, fixed ? 1 : 0, [...vel, ...spin], shapes, fixed);
  }

  /**
   * Adds shapes to a segment made with `SEG_NEVER_LIVE`, which goes rigid with them and moves with its
   * nodes, or to a static solid. Their mass adds to the nodes'. One with no density and no mass is a
   * skin: the nodes keep the weight and the buoyancy, and it stands for them and the beams between
   * them against everything outside their own craft.
   */
  addShapes(segment: number, shapes: readonly SolidShape[]): number {
    return this.#shapes(CMD_ADD_SHAPES, segment, [], shapes, false);
  }

  /** Takes every shape off a segment; a solid made by `addSolid` is gone. */
  removeShapes(segment: number): number {
    return this.#push(CMD_REMOVE_SHAPES, segment, 0, []);
  }

  #shapes(kind: number, a: number, f: readonly number[], shapes: readonly SolidShape[], fixed: boolean): number {
    let records = 0;
    for (const s of shapes) {
      if (!fixed && kind === CMD_ADD_SOLID && (s.density === undefined) === (s.mass === undefined)) {
        throw new Error('a shape needs a density or a mass, and not both');
      }
      if (s.kind === 'hull' && (s.points.length < 4 || s.points.length > 64)) throw new Error('a hull needs 4 to 64 points');
      records += 2 + (s.kind === 'hull' ? Math.ceil(s.points.length / 2) : 0);
    }
    const head = this.#push(kind, a, records, f);
    for (const s of shapes) {
      const size = s.kind === 'sphere' ? [s.radius] : s.kind === 'box' ? s.half : s.kind === 'capsule' ? [s.radius, s.halfLength] : [];
      this.#push(CMD_SHAPE, SHAPE_KINDS[s.kind], s.kind === 'hull' ? s.points.length : 0, [...s.at, ...size]);
      this.#push(CMD_SHAPE_TURN, s.mass === undefined ? 0 : 1, 0, [...(s.rot ?? [1, 0, 0, 0]), s.mass ?? s.density ?? 0]);
      if (s.kind === 'hull') {
        for (let i = 0; i < s.points.length; i += 2) this.#push(CMD_HULL_POINTS, 0, 0, [...s.points[i]!, ...(s.points[i + 1] ?? [])]);
      }
    }
    return head;
  }

  /**
   * Makes thruster `thruster` blow wind (plan 034, phase 34.8), or stop with null. Send it once: each
   * step the core works the wind out from the thrust that thruster delivers. It is a column against the
   * push, as wide as a disc of `radius` metres (0.05 to 100) and `reach` radii long (1 to 40), that turns
   * outward along ground within four radii. Every aero element feels it on top of the weather, except
   * those of the craft's own nodes (`count` of them from `first`; leave `craft` out to push everything).
   */
  setStream(thruster: number, stream: { radius: number; reach: number; craft?: { first: number; count: number } } | null): number {
    if (stream === null) return this.#push(CMD_SET_STREAM, thruster, 0, []);
    return this.#push(CMD_SET_STREAM, thruster, 1, [stream.radius, stream.reach, stream.craft?.first ?? 0, stream.craft?.count ?? 0]);
  }

  /**
   * Adds an aero element (plan 006, phase 6.2). Kind 1 is a body station; `coef` is
   * `[A_front, C_A, A_base, A_plan, C_base]`; kind 2 is a wing strip, `[S, A, C_D0, tau, C_f]`, kind 3 a plate, `[A, C_f]`, kind 4 loose drag, `[drag area]`, which needs no frame (finite, zero or more; missing ones are zero). The
   * return value is the record's position in the batch (the core's result slot holds the element index; elements count up from 0 in the order added). Follow with `addAeroNode` for each node and `setAeroFrame`.
   * Set `coef[5]` to 1 to require that the frame and weighted nodes remain on one vessel.
   */
  addAeroElement(kind: number, coef: readonly number[]): number {
    const f = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < Math.min(coef.length, 6); i++) f[i] = coef[i]!;
    return this.#push(CMD_ADD_AERO_ELEMENT, kind, 0, f);
  }

  /** Adds a weighted node to the newest aero element (weight above zero; weights are normalised). */
  addAeroNode(element: number, node: number, weight: number): number {
    return this.#push(CMD_ADD_AERO_NODE, element, node, [weight]);
  }

  /** Sets an aero element's frame nodes; a station needs `[tail, nose]`, a strip `[trailing edge, leading edge, root, tip]`, a plate `[edge A start, edge A end, edge B start, edge B end]` (normal is A x B). Unused slots are omitted. */
  setAeroFrame(element: number, frame: readonly number[]): number {
    const f = [frame[1] ?? 0, frame[2] ?? 0xffffffff, frame[3] ?? 0xffffffff];
    return this.#push(CMD_SET_AERO_FRAME, element, frame[0] ?? 0xffffffff, f);
  }

  /**
   * Sets an aero element's control deflection (plan 006, phase 6.5): radians on a wing strip, the
   * deploy fraction 0 to 1 on a plate. Acts from the next step. A station, an unknown element, a
   * non-finite value or a plate fraction outside 0..1 is rejected.
   */
  setAeroDeflection(element: number, value: number): number {
    return this.#push(CMD_SET_AERO_DEFLECTION, element, 0, [value]);
  }

  /**
   * Writes material row `row` (1 to 7; row 0 is rock and fixed) of the ground table (plan 007,
   * phase 7.1): pressure stiffness `kp` (Pa/m, above zero), pressure damping `cp` (Pa·s/m),
   * friction, bearing strength (Pa) and greatest sink depth (m), none negative. Under a rigid
   * solid `cp` is raised to what stops the mass on each corner from rocking. Needs a terrain; a new
   * terrain resets the table to rock.
   */
  setSurface(row: number, kp: number, cp: number, friction: number, bearing: number, maxDepth: number): number {
    return this.#push(CMD_SET_SURFACE, row, 0, [kp, cp, friction, bearing, maxDepth]);
  }

  /**
   * Sets the material id (0 to 7) of up to 96 terrain cells from cell `start` (cell `i + j·(nx−1)`).
   * The ids travel as base-8 digits, 16 to a number, least significant first.
   */
  surfaceCells(start: number, ids: readonly number[]): number {
    const f: number[] = [];
    for (let k = 0; k < ids.length; k++) {
      const n = k >> 4;
      if (f.length <= n) f.push(0);
      const id = ids[k]!;
      if (!Number.isInteger(id) || id < 0 || id >= MAX_MATERIALS) throw new RangeError(`material id ${id} is not 0 to ${MAX_MATERIALS - 1}`);
      // Exact: every partial sum is a whole number below 2^48.
      f[n]! += id * 8 ** (k & 15);
    }
    return this.#push(CMD_SURFACE_CELLS, start, ids.length, f);
  }

  /**
   * Places the deformable grid (plan 007, phase 7.2) with its corner at `(x, z)`: 128 by 128
   * vertices 0.25 m apart (32 m square), heights sampled from the terrain. The corner must be a
   * whole number of 0.25 m from the terrain's own corner and the grid must lie inside the terrain,
   * or it is rejected. Soft ground under it keeps what presses it.
   */
  setDeformGrid(x: number, z: number): number {
    return this.#push(CMD_SET_DEFORM_GRID, 0, 0, [x, z]);
  }

  /**
   * Sets the water: still level (m) and density (kg/m3, zero or more); clears any waves. Result 1,
   * or rejected for a number that is not finite or a negative density.
   */
  setWater(level: number, density = 1025): number {
    return this.#push(CMD_SET_WATER, 0, 0, [level, density]);
  }

  /**
   * Adds a Gerstner wave travelling along `(dx, dz)` (any nonzero length) with the given wavelength
   * (m), amplitude (m) and steepness (0 to 1, horizontal orbit over amplitude). The result is the
   * wave's index; rejected when no water is set, four waves exist, an input is bad, the period
   * would snap outside 2 to 2^24 steps, or the summed steepness * wavenumber * amplitude passes 0.9.
   */
  addWave(dx: number, dz: number, wavelength: number, amplitude: number, steepness: number): number {
    return this.#push(CMD_ADD_WAVE, 0, 0, [dx, dz, wavelength, amplitude, steepness]);
  }

  /**
   * Adds a hull triangle on nodes `a`, `b`, `c`, wound outward (`(b - a) x (c - a)` points out of
   * the body), bounding compartment `compartment` (`NO_COMPARTMENT` for an open shell, which gives
   * no buoyancy). The result is the triangle's index; rejected for a node that is not live, two
   * the same, or a compartment that does not exist (send compartments first).
   * `edgeBeams` (ABI 19) are the beams along the edges `a→b`, `b→c`, `c→a`, each a beam index or -1
   * for none (written as the index plus one, so an older list's zeros still mean none): the
   * compartment breaches when one breaks.
   */
  addHullTri(a: number, b: number, c: number, compartment: number, edgeBeams: readonly [number, number, number] = [-1, -1, -1]): number {
    return this.#push(CMD_ADD_HULL_TRI, a, b, [c, compartment, edgeBeams[0] + 1, edgeBeams[1] + 1, edgeBeams[2] + 1]);
  }

  /**
   * Sets the collision surface flags (ABI 21) of one window of slots, nodes or beams, from `flags`
   * (at most 144, one per slot from `start`; a missing slot is clear). Overwrites the window.
   */
  setCollide(target: 'nodes' | 'beams', start: number, flags: readonly boolean[]): number {
    const f: number[] = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < flags.length; i++) if (flags[i]) f[Math.floor(i / 24)]! += 2 ** (i % 24);
    return this.#push(CMD_SET_COLLIDE, target === 'beams' ? 1 : 0, start, f);
  }

  /** Every slot's flag from slot 0, as records of 144. */
  allCollide(target: 'nodes' | 'beams', flags: readonly boolean[]): void {
    for (let i = 0; i < flags.length; i += COLLIDE_SLOTS_PER_RECORD) this.setCollide(target, i, flags.slice(i, i + COLLIDE_SLOTS_PER_RECORD));
  }

  /** Adds a coarse capsule on nodes `a` and `b` of radius `radius` for part `part` (ABI 21). Result: its index. */
  addCoarseShape(a: number, b: number, radius: number, part: number): number {
    return this.#push(CMD_ADD_COARSE_SHAPE, a, b, [radius, part]);
  }

  /**
   * Sets the craft contact settings (ABI 22): `friction` between craft (zero or more) and the
   * `recovery` cap, the fastest a contact drains overlap in m/s (above zero). Until sent, 0.5 and 2.
   */
  setContact(friction: number, recovery: number): number {
    return this.#push(CMD_SET_CONTACT, 0, 0, [friction, recovery]);
  }

  /**
   * Docks node `a` to node `b` (ABI 24, phase 8.7): a beam whose rest length is the pair's current
   * distance, so it carries no force when made. A dock is one record per matched ring pair; the
   * coming step merges the two vessels. Undock with `breakBeam` on the returned beams. Result: the
   * beam's index.
   */
  dock(a: number, b: number, compliance: number, damping: number, yieldStrain: number, breakStrain: number): number {
    return this.#push(CMD_DOCK, a, b, [compliance, damping, yieldStrain, breakStrain]);
  }

  /**
   * Sets the structural damping rate (ABI 25, phase 13.4) of `count` nodes from `first` to `rate`
   * (1/s, zero or more). Once per step each beam-connected piece's flex about its own rigid motion
   * is divided by `1 + rate dt` (mass-weighted over the piece); rigid motion and momentum are kept,
   * and a piece tied to a pinned node damps toward rest. Result: 1.
   */
  setStructDamp(first: number, count: number, rate: number): number {
    return this.#push(CMD_SET_STRUCT_DAMP, first, count, [rate]);
  }

  /**
   * Adds a break group (ABI 26, phase 13.5b) with release share `share` in (0, 1]. Once a step's
   * breaks leave at least that share of its live members broken, the core breaks the rest in the
   * same step, so a part that has lost most of its hold lets go instead of hanging on a strand.
   * Result: the group's index (groups are numbered from 0 in the order they are added).
   */
  addBreakGroup(share: number): number {
    return this.#push(CMD_ADD_BREAK_GROUP, 0, 0, [share]);
  }

  /**
   * Adds one to six live beams, none already in a group, to break group `group` (ABI 26). A bad
   * record changes nothing and is rejected. Result: 1.
   */
  addGroupBeams(group: number, beams: readonly number[]): number {
    if (beams.length < 1 || beams.length > 6) throw new Error(`addGroupBeams: ${beams.length} beams; one to six per record`);
    return this.#push(CMD_ADD_GROUP_BEAMS, group, beams.length, beams);
  }

  /** Adds a compartment of rest volume `volume` (m3, above zero). The result is its index. */
  addCompartment(volume: number): number {
    return this.#push(CMD_ADD_COMPARTMENT, 0, 0, [volume]);
  }

  /**
   * Sets how wide the broken edge of a torn hull triangle gapes, m (ABI 74), for every hull in the
   * world. Above zero, water inside a compartment also lies level, gathers at the low end, and runs
   * through a torn wall two compartments share. Zero (the default): a torn triangle is open over its
   * whole area, and water only takes lift away. Result: 1.
   */
  setCrack(width: number): number {
    return this.#push(CMD_SET_CRACK, 0, 0, [width]);
  }

  /**
   * Adds an opening of `area` m2 between compartment `from` and `to` (`null`: the sea or open air), such
   * as a door, a hatch or the gap over a bulkhead (ABI 74). It sits `along` (0 to 1) of the way from
   * node `a` to node `b`, and passes water either way. Water then lies level, as with `setCrack`.
   * Result: its index.
   */
  addPassage(from: number, to: number | null, a: number, b: number, along: number, area: number): number {
    return this.#push(CMD_ADD_PASSAGE, from, to ?? 0xffffffff, [a, b, along, area]);
  }

  /**
   * Shifts the deformable grid by whole cells `(dx, dz)` of 0.25 m: vertices still covered keep their
   * heights (dents stay at their world place), new ones are sampled from the terrain.
   */
  moveDeformGrid(dx: number, dz: number): number {
    return this.#push(CMD_MOVE_DEFORM_GRID, 0, 0, [dx, dz]);
  }

  /**
   * Stages a rigid move for this step (plan 015, phase 15.7): `shift` in metres and a rotation
   * vector `rot` (axis times angle in radians, below pi). Replaces a move staged earlier in the
   * step; cleared when the step ends. Result: 1, or 0 refused with nothing changed.
   */
  setMove(shift: readonly [number, number, number], rot: readonly [number, number, number] = [0, 0, 0]): number {
    return this.#push(CMD_SET_MOVE, 0, 0, [shift[0], shift[1], shift[2], rot[0], rot[1], rot[2]]);
  }

  /**
   * Moves the whole vessel holding `node` by the staged move: `x' = R (x - pivot) + pivot + shift`
   * (exactly `x + shift` with no rotation), velocities by `mode` (`MOVE_ROTATE`, `MOVE_ZERO`,
   * `MOVE_KEEP`). Result: 1 moved, or 0 refused with nothing changed (no staged move, node dead,
   * bad mode or pivot, the vessel already moved under this staging).
   */
  moveVessel(node: number, pivot: readonly [number, number, number] = [0, 0, 0], mode: number = MOVE_ROTATE): number {
    return this.#push(CMD_MOVE_VESSEL, node, mode, [pivot[0], pivot[1], pivot[2]]);
  }

  /**
   * A teleport in one call: stages `shift` and `rot` and moves each vessel in `vessels` by it, all
   * in this batch, so a group (a tower with its caught booster) moves together and a recording
   * replays it. The game's rebase is `sendRebase` (the ground shifted too, its dents kept).
   * Returns the indices of the commands (the staging first).
   */
  sendMove(shift: readonly [number, number, number], rot: readonly [number, number, number], vessels: readonly VesselMove[]): number[] {
    const out = [this.setMove(shift, rot)];
    for (const v of vessels) out.push(this.moveVessel(v.node, v.pivot ?? [0, 0, 0], v.mode ?? MOVE_ROTATE));
    return out;
  }

  /**
   * Shifts the whole ground by `shift` in metres (plan 015, phase 15.9, ABI 33): the terrain's and
   * the deform grid's corners by `x` and `z`, every height of both by `y`, every stored height kept,
   * so the dents move with the ground (`moveDeformGrid` keeps them at their world place). `x` and
   * `z` must be whole multiples of 0.25 m, each part finite and below 1e9 m. Water and air are not
   * moved. Result: 1, or rejected with nothing changed (also when there is no terrain).
   *
   * With a planet set (ABI 36) the planet's centre moves too, on all three axes, terrain or none;
   * then every part must be a whole multiple of 1,024 m.
   */
  shiftGround(shift: readonly [number, number, number]): number {
    return this.#push(CMD_SHIFT_GROUND, 0, 0, [shift[0], shift[1], shift[2]]);
  }

  /**
   * Atomic frame shift (ABI 51). Moves the ground and EVERY live piece, including debris and
   * packed craft. Optional vessel nodes are live-node guards, no longer a selection. If one is
   * dead or the shift fails shiftGround's rules nothing moves. Returns the header and guard
   * record indices. Use sendMove for selective moves.
   */
  sendRebase(shift: readonly [number, number, number], vesselNodes: readonly number[] = []): number[] {
    for (const node of vesselNodes) uint32(node);
    const out = [this.#push(CMD_REBASE, vesselNodes.length, 0, shift)];
    for (const node of vesselNodes) out.push(this.#push(CMD_REBASE_NODE, node, 0, []));
    return out;
  }

  /** Install a static window between steps. Newer revisions win, then lower id. Returns the
   * header slot. A rejected replacement leaves its predecessor in place. */
  setPlanetMesh({ id, revision, anchorM, material = 0, positions, indices }: PlanetMesh): number {
    const nv = positions.length / 3, nt = indices.length / 3;
    if (!Number.isInteger(nv) || nv < 3 || nv > 8192 || !Number.isInteger(nt) || nt < 1 || nt > 16384)
      throw new RangeError('Expected 3–8192 xyz vertices and 1–16384 index triples');
    const header = this.#push(CMD_PLANET_MESH, uint32(id), uint32(revision), [...anchorM, material, nv, nt]);
    const write = (kind: number, data: ArrayLike<number>) => {
      const values = new Array<number>(6);
      for (let i = 0; i < data.length; i += 6) {
        for (let k = 0; k < 6; k++) values[k] = i + k < data.length ? data[i + k]! : 0;
        this.#push(kind, 0, 0, values);
      }
    };
    write(CMD_MESH_VERTICES, positions);
    write(CMD_MESH_INDICES, indices);
    return header;
  }

  /** Remove only this revision, so a late eviction cannot remove a replacement. */
  removePlanetMesh(id: number, revision: number): number {
    return this.#push(CMD_REMOVE_PLANET_MESH, uint32(id), uint32(revision), []);
  }

  /**
   * Tags nodes `start .. start + count` with part `tag` (plan 016, phase 16.1, ABI 34), a whole
   * number below 2^32 - 1; dead slots are skipped. Only self-collision reads tags, and they are
   * hashed only once `setSelfCollide` has run. Result: 1, or rejected for an empty run, a run past
   * the end or a bad tag.
   */
  setPartTags(start: number, count: number, tag: number): number {
    return this.#push(CMD_SET_PART, start, count, [tag]);
  }

  /**
   * Sets the self-collision mode (plan 016, phases 16.1 and 16.3, ABI 35): `SELF_OFF`, `SELF_ON`
   * (activation) or `SELF_FORCED` (every tagged part active; tests only). Result: 1.
   */
  setSelfCollide(mode: number): number {
    return this.#push(CMD_SET_SELF_COLLIDE, mode, 0, []);
  }

  /**
   * Sets the round planet (plan 020, phase 20.1, ABI 36): gravity toward `centre` (world metres),
   * `g0` m/s² at ground radius `radius`, inverse square outside half the radius and a solid ball
   * inside it; `seaRadius` 0 for no sea. `null` removes it (flat gravity again). Hashed from the
   * first one on. Result: 1, or rejected for a radius not above zero, a negative gravity or sea
   * radius, or a value not finite.
   */
  setPlanet(planet: { centre: readonly [number, number, number]; radius: number; g0: number; seaRadius?: number } | null): number {
    if (planet === null) return this.#push(CMD_SET_PLANET, 1, 0, []);
    const c = planet.centre;
    return this.#push(CMD_SET_PLANET, 0, 0, [c[0], c[1], c[2], planet.radius, planet.g0, planet.seaRadius ?? 0]);
  }

  /**
   * Puts an exact sphere of rock at the planet radius with this friction (plan 020, phase 20.3,
   * ABI 37); `null` removes it. Acts only with a planet and no flat terrain. Result: 1, or
   * rejected with no planet, with flat terrain, or for a friction below zero or not finite.
   *
   * `n` (phase 20.4, ABI 38) gives it face grids of `n` by `n` radial heights, all zero (2 to 129,
   * `n − 1` a power of two; 0 keeps the exact sphere). With planet ground and no terrain,
   * `setSurface` and `surfaceCells` write its table and face cells, and `setPlanetPatch` /
   * `movePlanetPatch` place and move its fine patch.
   */
  setPlanetGround(friction: number | null, n = 0): number {
    if (friction === null) return this.#push(CMD_SET_PLANET_GROUND, 1, 0, []);
    return this.#push(CMD_SET_PLANET_GROUND, 0, n, [friction]);
  }

  /**
   * Adds a character (plan 028, phase 28.0): `torso` is a node of the rigid body it balances,
   * `feetFirst` and `feetCount` its consecutive foot nodes on that body, `hip` the height the
   * centre holds above the lowest foot (m), then the caps (twist N·m, hover N, push N) and the
   * tilt limit (rad, above 0 and below π) past which it falls. The result is its index.
   */
  addCharacter(torso: number, feetFirst: number, feetCount: number, hip: number, capTwist: number, capHover: number, capPush: number, tiltLimit: number): number {
    return this.#push(CMD_ADD_CHARACTER, torso, feetFirst, [feetCount, hip, capTwist, capHover, capPush, tiltLimit]);
  }

  /** Sets a character's heading (world, any length) and speed (m/s, not negative). */
  setCharacterMove(character: number, hx: number, hy: number, hz: number, speed: number): number {
    return this.#push(CMD_SET_CHARACTER_MOVE, character, 0, [hx, hy, hz, speed]);
  }

  /** Sets a character's assist dial, 0 (falls like a plain body) to 1 (full caps). */
  setCharacterAssist(character: number, dial: number): number {
    return this.#push(CMD_SET_CHARACTER_ASSIST, character, 0, [dial]);
  }

  /**
   * Sets a character's gait (plan 028, phase 28.2): the hip and knee swing in radians, the stride in
   * metres per cycle, the servo torque cap (N·m) and rate (rad/s) its legs are driven with. Add the
   * legs with `addCharacterLeg`, in order.
   */
  setCharacterGait(character: number, hipAmp: number, kneeAmp: number, stride: number, cap: number, rate: number): number {
    return this.#push(CMD_SET_CHARACTER_GAIT, character, 0, [hipAmp, kneeAmp, stride, cap, rate]);
  }

  /**
   * Sets how a character balances (plan 028, phase 28.3): `levelGround` stands it level with the
   * slope under its feet, and `airCap` (N·m, 0 for none) is the torque that turns it feet-down in mid-air.
   */
  setCharacterBalance(character: number, levelGround: boolean, airCap: number): number {
    return this.#push(CMD_SET_CHARACTER_BALANCE, character, 0, [levelGround ? 1 : 0, airCap]);
  }

  /**
   * Adds the next leg (`index` 1, 2, ... in order) to a character: its hip and knee joints, its
   * phase offset in cycles (0.5 for the second leg of a biped) and, if it has one, its ankle joint.
   */
  addCharacterLeg(character: number, index: number, hipJoint: number, kneeJoint: number, offset: number, ankleJoint = -1): number {
    return this.#push(CMD_SET_CHARACTER_GAIT, character, index, [hipJoint, kneeJoint, offset, ankleJoint + 1]);
  }

  /**
   * Writes up to six radial heights of the planet ground from index `start` (`f·n² + i + j·n`,
   * phase 20.4). A face-edge vertex takes its canonical face's write; a copy's is ignored.
   */
  planetHeights(start: number, heights: readonly number[]): number {
    return this.#push(CMD_PLANET_HEIGHTS, start, heights.length, heights);
  }

  /**
   * Places the planet ground's fine patch (phase 20.4): 128 by 128 radial heights on face `face`
   * from `(u0, v0)`, `du` apart in face coordinates (a power of two; the corner whole spacings;
   * the window inside |u|, |v| ≤ 1.25). Sampled from the faces; stamps lower it. With `carry`
   * (phase 20.6) the old patch's dents are kept where the two windows overlap, for re-anchoring
   * the patch on the next face as a craft crosses a seam.
   */
  setPlanetPatch(face: number, u0: number, v0: number, du: number, carry = false): number {
    return this.#push(CMD_SET_DEFORM_GRID, face, carry ? 1 : 0, [u0, v0, du]);
  }

  /** Shifts the planet's fine patch by whole spacings; covered vertices keep their heights. */
  movePlanetPatch(di: number, dj: number): number {
    return this.#push(CMD_MOVE_DEFORM_GRID, 0, 0, [di, dj]);
  }

  /** Every cell's material id as records of 96, in index order. */
  allSurfaceCells(ids: ArrayLike<number>): void {
    for (let i = 0; i < ids.length; i += CELLS_PER_RECORD) {
      this.surfaceCells(i, Array.from({ length: Math.min(CELLS_PER_RECORD, ids.length - i) }, (_, k) => ids[i + k]!));
    }
  }

  /** Adds an analytic ground wave (1 = meteor impact shock, 2 = earthquake). */
  addGroundWave(
    kind: 1 | 2,
    x: number,
    y: number,
    z: number,
    peakSpeed: number,
    radius: number,
    duration: number,
    seed = 0,
  ): number {
    return this.#push(CMD_ADD_GROUND_WAVE, kind, seed >>> 0, [x, y, z, peakSpeed, radius, duration]);
  }

  /** Adds a transient radial blast afterwind + optional recovery inflow & rising thermal column in Shared Air. */
  addBlastWind(
    x: number,
    y: number,
    z: number,
    radius: number,
    outwardSpeed: number,
    outwardDuration: number,
    riseSpeed = 0,
    recoveryDuration = 0,
  ): number {
    const riseDm = Math.max(0, Math.round(riseSpeed * 10)) >>> 0;
    const recDs = Math.max(0, Math.round(recoveryDuration * 10)) >>> 0;
    return this.#push(CMD_ADD_BLAST_WIND, riseDm, recDs, [x, y, z, radius, outwardSpeed, outwardDuration]);
  }

  /** The whole height array as records of six (the last may be shorter), in index order. */
  allTerrainHeights(heights: ArrayLike<number>): void {
    for (let i = 0; i < heights.length; i += HEIGHTS_PER_RECORD) {
      this.terrainHeights(i, Array.from({ length: Math.min(HEIGHTS_PER_RECORD, heights.length - i) }, (_, k) => heights[i + k]!));
    }
  }
}
