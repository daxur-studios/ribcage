//! The boundary (layout rule 8) as a C-style interface: plain integers and floats in, raw
//! pointers into the core's own arrays out. The WebAssembly build exports these functions and the
//! TypeScript host (`src/core.ts`) calls them; native tests call the same functions, so the
//! boundary is exercised without a browser. No `wasm-bindgen`: fewer moving parts, no generated
//! glue to keep deterministic, and the host reads output arrays in place.
//!
//! Rules of the interface:
//! - A [`Host`] owns one world (no global state). `rc_host_new` makes it, `rc_host_free` ends it.
//! - Indices are the world's stable `u32` indices. Integers are `u32` and `u64` only.
//! - Every pointer returned points into the host and stays valid until the next call that
//!   changes the thing it points at (a step, an add, `rc_write_render`). WebAssembly memory can
//!   also move when it grows, so the host re-reads its memory view after every call that may
//!   allocate and never keeps a view across one.
//! - A bad argument (a beam between the same node twice, a dead node) traps, as a panic does.
//!   The editor checks first; the trap is only the last line.
//!
//! **[assumption]** Output positions are `f32` relative to the world origin, which is also the
//! floating origin until a scene is large enough to need one (milestone 3 or later).

use crate::bench::{apply_gust, bench_scene, BenchSpec};
use crate::command::{apply_commands, Command, COMMAND_BYTES};
use crate::event::Event;
use crate::maths::Quat;
use crate::real::{Real, Vec3};
use crate::sim::{physics_hash, state_hash, step};
use crate::world::{BeamSpec, World};

/// Bumped by any change to an exported function's signature, to a record layout or to the set of
/// command kinds. 3 added the terrain commands (kinds 7 and 8); 4 added the thruster commands
/// (kinds 9 and 10) and puts thrusters in the state hash (only when there are any). 5 added the
/// segment commands (kinds 11 and 12), the segment readers and `rc_physics_hash`, and puts segments
/// in the state hash (only once a segment exists). 6 added the rigid-body commands (kinds 13 and
/// 14) and the body readers, and puts bodies in both hashes (only while a body is alive). 7 added
/// the joint commands (kinds 15 and 16) and the joint readers, and puts joints in both hashes (only
/// once a joint exists). 8 added the stress estimate's switch and readers (`rc_set_estimate`,
/// `rc_est_*`), which touch neither hash nor any command. 9 added sleeping (command kind 17,
/// `CMD_SET_SLEEPING`, the wake and sleep events, kinds 4 and 5) and its readers (`rc_sleep_*`),
/// and puts the sleep state in the state hash (only once the command has run). 10 added splitting
/// into vessels (command kind 18, `CMD_BREAK_BEAM`, the split and vessel-segment events, kinds 6
/// and 7) and its readers (`rc_vessel_*`), and puts each node's vessel in the state hash (only
/// once a split has happened). 11 added the air settings (command kind 19, `CMD_SET_AIR`) and the
/// segment flag never-sleep (bit 1), and puts the air settings in both hashes (only once the
/// command has run). 12 added the aero elements (command kinds 20 to 22, `CMD_ADD_AERO_ELEMENT`,
/// `CMD_ADD_AERO_NODE`, `CMD_SET_AERO_FRAME`) and puts them in both hashes (only once an element
/// exists). 13 added the plate element kind (3) and `CMD_SET_AERO_DEFLECTION` (kind 23). 14 added
/// the readers of each aero element's last force and airflow (`rc_aero_*`), which touch neither
/// hash nor any command. 15 added the ground materials (command kinds 24 and 25,
/// `CMD_SET_SURFACE`, `CMD_SURFACE_CELLS`) and puts the material table and cell ids in both
/// hashes (only once a surface command has run). 16 added the deformable grid (kinds 26 and 27,
/// `CMD_SET_DEFORM_GRID`, `CMD_MOVE_DEFORM_GRID`) and puts its heights in both hashes (only once
/// a grid is placed). 17 added the water (kinds 28 and 29, `CMD_SET_WATER`, `CMD_ADD_WAVE`), puts
/// its level, density and waves in both hashes (only once water is set) and the reader
/// `rc_water_sample`. 18 added the hull triangles and compartments (kinds 30 and 31,
/// `CMD_ADD_HULL_TRI`, `CMD_ADD_COMPARTMENT`), puts them in both hashes (only once one exists) and
/// adds buoyancy to the step (nothing acts until water is set and a compartment has triangles).
/// 19 added the beams along each hull triangle's edges (`f[2..4]` of `CMD_ADD_HULL_TRI`, written
/// as the index plus one, zero for none), the event `EVENT_COMPARTMENT_BREACHED` (kind 8), the
/// flood update and buoyancy scaled by `1 - flooded`, and puts the edge beams, breach flags and
/// flooded fractions in both hashes (only once a triangle declares an edge beam), with the reader
/// `rc_compartment_flooded`. Nothing else changed, so a recording made at ABI 2 to 18 still means the same thing and replays
/// (`src/recording.ts`).
/// 20 added only the reader `rc_water_drag_capped` (how many elements had their water drag capped
/// in the last step); no command, no state and no hash changed, so every older recording replays.
/// 21 added the collision surface flags and coarse shapes (kinds 32 and 33, `CMD_SET_COLLIDE`,
/// `CMD_ADD_COARSE_SHAPE`) and puts them in both hashes (only once one has run); nothing searches
/// for contacts from them yet, so every older recording replays.
/// 22 solves the contact search's pairs as craft contacts (phase 8.5), adds `CMD_SET_CONTACT`
/// (kind 35: friction and recovery cap between craft), which goes in both hashes only once sent,
/// and the test-only `rc_set_test_join`. Craft meet only inside one island (no merging yet), which
/// no older recording can make, so every older recording replays.
/// 23 joins touching craft into one island (phase 8.6), wakes sleeping segments a live craft
/// touches (wake reason 10), adds the event `EVENT_CONTACT_BEGAN` (kind 9) and removes the
/// test-only `rc_set_test_join`. A recording with collide flags can now end on another hash (its
/// craft meet); one without them replays unchanged.
/// 24 adds `CMD_DOCK` (kind 34, phase 8.7): a beam whose rest length is the pair's current
/// distance, and ghosting: two collide-flagged vessels that first meet already overlapping deeper
/// than one step's recovery are moved apart, positions only, with a hash section that exists only
/// while a pair is ghosted. A list with collide flags whose craft spawn deep inside each other can
/// now end on another hash; every other older recording replays unchanged.
/// 25 adds `CMD_SET_STRUCT_DAMP` (kind 36, phase 13.4): a per-node structural damping rate that
/// damps each beam-connected piece's motion about its own rigid motion once per step, with a hash
/// section that exists only once a rate has been non-zero. Every older recording replays
/// unchanged.
/// 26 adds break groups (phase 13.5b): `CMD_ADD_BREAK_GROUP` (kind 37) and `CMD_ADD_GROUP_BEAMS`
/// (kind 38). A group that has lost its share of beams breaks the rest after the merge, with a
/// break event each, and a hash section exists only once a group does. Every older recording
/// replays unchanged.
/// 27 adds joint locks (plan 014, phase 14.1): `CMD_SET_JOINT_LOCK` (kind 39) holds a joint at its
/// angle up to a break torque, and `EVENT_JOINT_BROKEN` (kind 10) reports a lock letting go. A hash
/// section exists only once a lock command has run. Every older recording replays unchanged.
/// 28 adds sliders (plan 014, phase 14.2): `CMD_ADD_SLIDER` (kind 40) and `CMD_SET_SLIDER_SPRING`
/// (kind 41). A slider's `rc_joint_angle_ptr` entry is its position in metres and its torque entry
/// a force in newtons. A hash section exists only once a slider has been added. Every older
/// recording replays unchanged.
/// 29 adds wheels (plan 014, phase 14.3): `CMD_ADD_WHEEL` (kind 42) makes a hub-node pair into a
/// wheel whose body meets the ground as a true circle. A hash section exists only once a wheel has
/// been added. Every older recording replays unchanged.
/// 30 adds wheel units (plan 014, phase 14.9): `CMD_ADD_WHEEL_UNIT` (kind 43), `CMD_SET_UNIT` (44)
/// and `CMD_SET_UNIT_SPIN` (45). One joint holds a wheel body on the chassis' strut line (spring,
/// damper, stops, break load) with a steering servo and a spin drive. A unit's `rc_joint_angle_ptr`
/// entry is its steering angle. A hash section exists only once a unit has been added. Every older
/// recording replays unchanged.
/// 31 gives `rc_write_render` a render origin (plan 015, phase 15.6): three `f64` the host
/// subtracts from every position in `f64` before the `f32` cast, so what is drawn keeps its
/// precision far from the world origin. No command, record or hash changes; an origin of zero
/// writes what 30 wrote.
/// 32 adds the teleport (plan 015, phase 15.7): `CMD_SET_MOVE` (kind 46) stages a shift and a
/// rotation for the step, `CMD_MOVE_VESSEL` (kind 47) moves the vessel holding a node by it. A hash
/// section exists only once one has run. Every older recording replays unchanged.
/// 33 adds the ground shift (plan 015, phase 15.9): `CMD_SHIFT_GROUND` (kind 48) moves the terrain
/// and deform grid corners and heights by a shift and keeps every stored height, so a rebase keeps
/// the dents. No new hash section: the ground's corners and heights are hashed already. Every older
/// recording replays unchanged.
/// 34 adds the part tag and the self-collision spike (plan 016, phase 16.1): `CMD_SET_PART`
/// (kind 49) tags a run of nodes with a part, `CMD_SET_SELF_COLLIDE` (kind 50) turns same-vessel
/// pairs on (mode 2, forced, test-only). The mode and the tags are hashed only once that command
/// has run. Readers `rc_self_impulse`, `rc_self_pair_count` and `rc_self_filtered_count`. Every
/// older recording replays unchanged.
/// 35 adds activation (plan 016, phase 16.3): `CMD_SET_SELF_COLLIDE` accepts mode 1 (on, with
/// activation: damaged, folded and driven parts only), whose active flags, pending list and fold
/// table are hashed in that mode only. Readers `rc_self_active_nodes` and `rc_self_fold_cos`. The
/// forced mode and every older recording replay unchanged.
/// (35, plan 016, phase 16.4, no bump) the wrong-side guard (plan 016, phase 16.4): a self pair keeps the side it came from
/// and is pushed back along it once it has crossed the other's centre line; the record is hashed
/// while a self pair is listed. Older recordings without a listed self pair replay unchanged.
/// 36 adds the round planet (plan 020, phase 20.1): `CMD_SET_PLANET` (kind 51) sets gravity toward
/// a centre, and with a planet `CMD_SHIFT_GROUND` moves the centre in whole 1,024 m steps on all
/// three axes, with or without terrain; `CMD_SET_MOVE` takes an angle of exactly π. The planet is
/// hashed only once that command has run. Every older recording replays unchanged.
/// 37 adds the planet's ground and the parked tier (plan 020, phase 20.3): `CMD_SET_PLANET_GROUND`
/// (kind 52) puts an exact sphere of rock at the planet radius, and `CMD_SET_SLEEPING` mode 2 parks
/// grounded islands at rest (events 11 park and 12 unpark, node flag 8 parked). Both are hashed only
/// once sent. Every older recording replays unchanged.
/// 38 gives the planet's ground height (plan 020, phase 20.4): `CMD_SET_PLANET_GROUND` takes the
/// face grid size in `b`, `CMD_PLANET_HEIGHTS` (kind 53) writes the radial heights, the surface and
/// deform grid commands act on the planet ground when there is no flat terrain (the deform grid
/// becomes the fine patch), and `rc_ground_sample` reads the ground under a point. All of it is
/// hashed only once there is a grid, a surface or a patch. Every older recording replays unchanged.
/// 39 adds the debug view's writer (plan 026, phase 26.1): `rc_write_debug` writes what the physics
/// sees (colliders, contacts, joints, sleep, islands, forces, gravity, ground patch) for a category
/// mask into a buffer read from `rc_debug_ptr`, in the record layout of [`crate::debug`]. No
/// command, record or hash changes; every older recording replays unchanged.
/// 40 adds the game hooks (plan 024, phase 24.1): events 13 impact, 14 splash and 15 contact
/// ended, with impact and splash tables read from `rc_impact_count`/`rc_impacts_ptr` (64-byte
/// records) and `rc_splash_count`/`rc_splashes_ptr` (48-byte records, see [`crate::hooks`]),
/// `rc_event_overflow`, and `rc_set_event_floors` for the speed and impulse floors. Events and
/// floors are in no hash; no command or record changes. Every older recording replays unchanged.
/// 41 adds the world save (plan 024, phase 24.7): `rc_save` writes the whole world as bytes read
/// from `rc_save_ptr`, and `rc_load` replaces the world with a save copied into the inbox, or
/// refuses it with a reason (see [`crate::save`]). No command, record or hash changes.
/// 42 adds characters (plan 028, phase 28.0): `CMD_ADD_CHARACTER` (kind 54), `CMD_SET_CHARACTER_MOVE`
/// (55) and `CMD_SET_CHARACTER_ASSIST` (56), the balance assist in the solve and event 19 (a
/// character fell). The character section is hashed only once a character exists; a save carries them.
/// 43 adds fuel (plan 021, phase 21.1): `CMD_ADD_TANK` (kind 57), `CMD_ADD_FEED` (kind 58) and `CMD_SET_FUEL` (kind 59),
/// event 16 flameout, and the readers `rc_tank_count` and `rc_tank_fuel_ptr`. Tanks and feeds are
/// hashed and saved once one exists. Every older recording replays unchanged.
/// 44 is the merge of 42 (characters) and 43 (fuel); no command, record or hash changes of its own.
/// 45 adds decouplers (plan 021, phase 21.3): `CMD_FIRE_DECOUPLER` (kind 60) and event 17 staged. A
/// fire waiting for its step is saved with the tanks. Every older recording replays unchanged.
/// 46 makes the movement clamp measure from each island's mean velocity, so a craft can coast at
/// orbital speed (plan 025, phase 25.3a), and adds `CMD_SET_MAX_SPEED` (kind 61). An island with a
/// pinned node clamps as before; the committed recordings replay to the same hashes.
/// 47 adds packing for rails (plan 025, phase 25.4): `CMD_PACK_VESSEL` (62) and
/// `CMD_UNPACK_VESSEL` (63), node flag 16 packed, and `rc_pack_count` / `rc_pack_ptr`. A world
/// that never packs hashes as before.
/// 48 adds the gimbal (plan 023, phase 23.1): `CMD_SET_GIMBAL` (64). A world with no gimbal hashes
/// and steps as before; a save carries the gimbal state.
/// 49 adds rope lines (plan 023, phase 23.3): `CMD_SET_BEAM_ROPE` (65) and beam flag 8. A world
/// with no rope hashes and steps as before.
/// 50 adds characters that move (plan 028, phases 28.1 to 28.6, built on a branch and numbered here
/// as one step). Get-up: state 2 (rising), a step timer in the character record and event 20,
/// `EVENT_CHARACTER_STOOD`. Walking: `CMD_SET_CHARACTER_GAIT` (kind 66), legs with optional ankles,
/// `EVENT_FOOTSTEP` (21) and `EVENT_CHARACTER_STUCK` (22). Balance: `CMD_SET_CHARACTER_BALANCE` (67).
/// Breaking pins: `CMD_SET_JOINT_PIN_BREAK` (68); dead joints now split their vessel and no longer
/// keep segments awake. Damage: `CMD_SET_JOINT_HURT` (69), `CMD_SET_CHARACTER_DAMAGE` (70), events
/// 23 to 25. Seats: `CMD_SEAT_CHARACTER` (71), `CMD_EJECT_CHARACTER` (72), events 26 and 27.
/// All new state is hashed only once used.
/// 51 adds atomic whole-world rebasing and indexed planet meshes (73 to 78).
/// 52 adds parachutes (plan 023, phase 23.4): `CMD_ADD_CHUTE` (79), `CMD_DEPLOY_CHUTE` (80) and
/// event 28, `EVENT_CHUTE_DEPLOYED`. A world with no chute hashes and steps as before; a save
/// carries the chutes.
/// 53 adds surface loads (plan 030, phase 30.1): `CMD_SURFACE_LOAD` (82), event 29,
/// `EVENT_GROUND_CHANGED`, wake reason 13 and `rc_ground_changed`. A world that never sends a load
/// hashes and steps as before; a save carries the loads' state and the last changed rectangle.
/// 54 adds erosion and site restore (plan 030, phases 30.2 and 30.3): `CMD_SET_EROSION` (83),
/// `CMD_PATCH_COMPACTION` (84), `CMD_PATCH_REMOVED` (85), the erosion table (`rc_erosion_count`,
/// `rc_erosion_ptr`), the patch readers (`rc_patch_heights_ptr`, `rc_patch_removed_ptr`,
/// `rc_patch_compaction_ptr`, `rc_patch_corner`), `EVENT_GROUND_CHANGED`'s index and value, and
/// the depths in the save.

/// 55 adds blasts (plan 022, phases 22.0 and 22.1): `CMD_BLAST` (81), wake reason 14
/// (`WAKE_BLAST`), `EVENT_EXPLOSION` (18) now sent, and `rc_blast_count` / `rc_blast_ptr`. A save
/// carries pending blasts. A world with no blast hashes and steps as before.
///
/// 56 sends a blast as a travelling shock front (plan 022, phase 22.2b): each node and surface
/// takes its impulse from when the front reaches it, over its positive phase, so a blast lasts
/// as many steps as its front takes to pass. The blast list has a row for every front live in the
/// step (14 numbers: the running totals, the front's radius and the time since the blast), not
/// only for the step a blast starts. Live fronts are in the save and the state hash.
///
/// 57 lets beams catch a blast (plan 022, phase 22.2c): `CMD_SET_BEAM_BLAST_WIDTH` (86) gives a
/// beam a width, and a beam with one takes `I · width · length · facing` from a front, half on
/// each end. The widths and the beams a front has reached are in the save, and in the state hash
/// once a width has been set; a world with none hashes and steps as before.
///
/// 58 lets fuelled tanks burst or blast (plan 022, phase 22.3): `CMD_SET_TANK_EXPLOSIVE` (87) tags
/// a tank, `CMD_EXPLODE` (88) sets one off, and `EVENT_TANK_RUPTURED` (30) reports each. A tagged
/// tank ruptures from a hard contact, a blast or its own torn beams, and blasts or bursts by its
/// mixing curve. The tags, the tanks gone and the ruptures waiting are in the save, and in the
/// state hash once a tank has been tagged; a world with no tag hashes and steps as before.
///
/// 59 lets blasts leave craters (plan 022, phase 22.3b): `CMD_SET_CRATER` (89) gives a ground
/// material row its crater law, and a blast whose front starts low enough over such ground cuts a
/// bowl into the patch in that step, its material in the erosion table's rows after erosion's and
/// in `EVENT_GROUND_CHANGED`'s mass. `CMD_PATCH_REMOVED` takes depths to the row's dig depth. The
/// crater columns are in the save, and in the state hash once a row craters; a world with none
/// hashes and steps as before.
///
/// 60 adds optional weather (90), a thermal (91) and a wind probe.
/// Saves carry both sources. Without either, old recordings keep their hashes.
///
/// 61 adds heat (plan 035, phases 35.1 and 35.2): `CMD_SET_HEAT` (92) to
/// `CMD_SET_HEAT_POWER` (98), `EVENT_MELTED` (31) and the temperature and strength reads. Saves
/// carry it, and it is hashed once a heat command has run; without one, old recordings keep their
/// hashes.
///
/// 62 lets hot metal crumple further before it breaks and keep that shape when it cools. Each beam's
/// extra give is saved and hashed with the other heat state, and [`rc_beam_strain_ptr`] reads strain.
///
/// 63 adds a moving vortex (99). Saves include its start tick and track.
///
/// 64 lets a hurt tank leak and burn (plan 035, phase 35.2b): `CMD_SET_TANK_FIRE` (100),
/// `CMD_SET_TANK_FLAME` (101), `CMD_LEAK_TANK` (102), events 32 to 34 and [`rc_tank_fire_ptr`].
/// Saves carry it, and it is hashed once a tank is tagged; without one, old recordings keep their
/// hashes.
///
/// 65 lets one command take a whole vessel out of the world (plan 038, phase 38.3):
/// `CMD_RETIRE_VESSEL` (103) and `EVENT_VESSEL_RETIRED` (35). The save's layout and the hash of a
/// world that never retires are as before.
///
/// 66 changes when parked pieces rest and wake (plan 038, phase 38.1; [`crate::park`]): they park on
/// soft ground, a command wakes only the craft it names, and a pile creeping under 1 mm/s, or under 20 mm/s
/// for five seconds, parks. The still count in the hash holds the creep too. No command, event or save field is new. A world that never parks hashes as before.
///
/// 67 adds rest in flight (plan 040, phase 40.1): `CMD_SET_SLEEPING` mode 3 is mode 2 plus sleep
/// for craft coasting in vacuum. Saves carry the switch, and it is hashed only while on, so a world
/// in modes 0 to 2 hashes as before.
///
/// 68 lets engines blow wind (plan 034, phase 34.8): `CMD_SET_STREAM` (104) and the loose drag
/// element (kind 4). Saves carry the streams. A world with neither steps and hashes as before.
///
/// 69 adds rigid solids (plan 031, phase 31.1): `CMD_ADD_SOLID` to `CMD_REMOVE_SHAPES` (105 to 110).
/// Saves carry the shapes. A world with none steps and hashes as before.
///
/// 70 gives loose pieces their own rest rules (plan 038, phase 38.6; [`crate::park`]):
/// `CMD_SET_SLEEPING` in modes 2 and 3 takes the still steps they need and the slide a blast must beat
/// to wake one. Saves carry both, and they are hashed only while set, so a world that leaves them at
/// zero steps and hashes as before.
///
/// 71 lets blasts push rigid solids (plan 038, phase 38.8; [`crate::blast_solid`]), and the loose
/// pieces' rest rules reach solids of shapes alone. Saves carry what a live front has given them. A
/// world with no solid steps and hashes as before.
///
/// 72 can keep loose pieces whole until something could hurt them (plan 038, phase 38.10;
/// [`crate::whole`]): `CMD_SET_SLEEPING`'s third value. Saves carry the setting and the pieces kept,
/// and they are hashed only while in use, so a world that leaves it at zero steps and hashes as before.
///
/// 73 adds opt-in resting in steady air flight (plan 040, phase 40.2; [`crate::sleep`]):
/// `CMD_SET_SLEEPING` mode 4 is mode 3 plus whole-vessel resting in steady air while keeping the
/// awake substep count. Saves carry the switch, and it is hashed only while on, so modes 0 to 3
/// step and hash as before.
///
/// 74 lets water inside a hull lie level, run between compartments and leak through cracks (plan 041,
/// phase 41.16; [`crate::pool`]): `CMD_SET_CRACK` (113) and `CMD_ADD_PASSAGE` (114). Saves carry both,
/// and they are hashed only while in use, so a world without them steps and hashes as before.
pub const ABI_VERSION: u32 = 74;

/// Bytes per command record, for the host to check against its own layout.
#[no_mangle]
pub extern "C" fn rc_command_bytes() -> u32 {
    COMMAND_BYTES as u32
}

/// One world plus the buffers handed out to the host.
pub struct Host {
    world: World,
    /// Optional local destruction demo geometry, including shared debris.
    ruin: Option<Box<crate::fracture::contacts::Scene>>,
    /// Node positions as `f32`, three per node, filled by [`rc_write_render`].
    render: Vec<f32>,
    /// Command records the host writes into, applied by [`rc_apply_commands`].
    commands: Vec<Command>,
    results: Vec<u32>,
    /// Beam ends (two per beam slot) and strain ratios, filled by [`rc_write_beams`].
    beam_ends: Vec<u32>,
    beam_ratio: Vec<f32>,
    /// Signed total strain per beam slot, filled by [`rc_write_beams`].
    beam_strain: Vec<f32>,
    /// Nodes that [`rc_bench_step`] pushes (empty for an ordinary host).
    load_nodes: Vec<u32>,
    /// One segment's mass, centre and inertia, filled by [`rc_segment_props`].
    segment_props: Vec<Real>,
    /// Vessel per node slot or per segment, filled by [`rc_vessel_nodes`] and [`rc_vessel_segments`].
    vessel_ids: Vec<u32>,
    /// One vessel's mass, momentum and angular momentum, filled by [`rc_vessel_props`].
    vessel_props: Vec<Real>,
    /// Optional pressure reader. The host owns the gas, the world owns the hull.
    pressure_surface: [Real; 2],
    /// The last water sample, seven `Real`, filled by [`rc_water_sample`].
    water_out: Vec<Real>,
    wind_out: [Real; 3],
    fire_out: [Real; 4],
    /// The last search's craft pairs, [`CRAFT_PAIR_REALS`] each, filled by [`rc_craft_pairs`].
    craft_pairs: Vec<Real>,
    /// A step between [`rc_step_begin`] and [`rc_step_finish`], and its tasks' outputs so far.
    begun: Option<crate::sim::Begun>,
    outs: Vec<Option<crate::task::IslandOut>>,
    /// The last packet made here (a task or a reply), read by the host from [`rc_packet_ptr`].
    packet: crate::wire::Out,
    /// Bytes the host copied in (a task or a reply), sized by [`rc_inbox_reserve`].
    inbox: Vec<u8>,
    // Prepared geometry is not world state until activated. One outstanding build per host.
    terrain_ticket: u32,
    terrain_pending: Option<Box<crate::static_mesh::Volume>>,
    /// The debug view's primitives, [`crate::debug::RECORD_F32`] each, filled by [`rc_write_debug`].
    debug: Vec<f32>,
    /// The last save made by [`rc_save`], or the reason [`rc_load`] refused one.
    save: Vec<u8>,
}

impl Host {
    fn with(world: World, load_nodes: Vec<u32>) -> Host {
        Host {
            world,
            ruin: None,
            render: Vec::new(),
            commands: Vec::new(),
            results: Vec::new(),
            beam_ends: Vec::new(),
            beam_ratio: Vec::new(),
            beam_strain: Vec::new(),
            load_nodes,
            segment_props: Vec::new(),
            vessel_ids: Vec::new(),
            vessel_props: Vec::new(),
            pressure_surface: [0.0; 2],
            water_out: Vec::new(),
            wind_out: [0.; 3],
            fire_out: [0.; 4],
            craft_pairs: Vec::new(),
            save: Vec::new(),
            begun: None,
            outs: Vec::new(),
            packet: crate::wire::Out::default(),
            inbox: Vec::new(),
            terrain_ticket: 0,
            terrain_pending: None,
            debug: Vec::new(),
        }
    }

    pub fn world(&self) -> &World {
        &self.world
    }
}

#[no_mangle]
pub extern "C" fn rc_abi_version() -> u32 {
    ABI_VERSION
}

/// A new empty host. The pointer is an integer to JavaScript.
#[no_mangle]
pub extern "C" fn rc_host_new() -> *mut Host {
    Box::into_raw(Box::new(Host::with(World::new(), Vec::new())))
}

/// A host holding the benchmark scene (`standard` non-zero: the reported scene; zero: the small
/// test scene), stepped with [`rc_bench_step`].
#[no_mangle]
pub extern "C" fn rc_bench_new(standard: u32) -> *mut Host {
    let spec = if standard != 0 {
        BenchSpec::STANDARD
    } else {
        BenchSpec::SMALL
    };
    let (world, load_nodes) = bench_scene(spec).into_parts();
    Box::into_raw(Box::new(Host::with(world, load_nodes)))
}

/// # Safety
/// `h` came from `rc_host_new` or `rc_bench_new` and is not used again.
#[no_mangle]
pub unsafe extern "C" fn rc_host_free(h: *mut Host) {
    if !h.is_null() {
        drop(Box::from_raw(h));
    }
}

/// Adds a node and returns its index. `inv_mass` of zero pins it.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_add_node(
    h: *mut Host,
    x: Real,
    y: Real,
    z: Real,
    inv_mass: Real,
    radius: Real,
) -> u32 {
    (*h).world
        .add_node(Vec3::new(x, y, z), inv_mass, radius)
        .index
}

/// Adds a beam between two live, different nodes and returns its index.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_add_beam(
    h: *mut Host,
    a: u32,
    b: u32,
    rest: Real,
    compliance: Real,
    damping: Real,
    yield_strain: Real,
    break_strain: Real,
) -> u32 {
    let spec = BeamSpec {
        rest,
        compliance,
        damping,
        yield_strain,
        break_strain,
    };
    (*h).world.add_beam(a, b, spec).index
}

/// Adds an external force to a node for the coming step (rule 7).
///
/// # Safety
/// `h` is a live host pointer and `node` an index below `rc_node_count`.
#[no_mangle]
pub unsafe extern "C" fn rc_add_force(h: *mut Host, node: u32, fx: Real, fy: Real, fz: Real) {
    (*h).world.add_force(node, Vec3::new(fx, fy, fz));
}

/// One fixed 60 Hz step with the default substep rule. Returns the largest substep count used.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_step(h: *mut Host) -> u32 {
    step(&mut (*h).world)
}

/// Optional single-host step. Inbox holds previous then current air regions,
/// each centre xyz, radius, wind xyz, density and sound speed in SI units.
/// Returns u32::MAX for bad samples or unsupported environments.
/// # Safety
/// A live host between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_air_regions_step(h: *mut Host, previous: u32) -> u32 {
    let host = &mut *h;
    assert!(host.begun.is_none());
    crate::regions::update(&mut host.world, &host.inbox, Some(previous as usize), false, 0).unwrap_or(u32::MAX)
}

/// Current regions only, same units as rc_air_regions_step plus edge width
/// in metres per row. Mode 1 restores the last input without stepping.
/// Mode 2 advances the external clock across parked time. Native weather
/// follows the world clock, so a jump with it enabled is unsafe.
/// # Safety
/// A live host between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_air_regions_update(h: *mut Host, mode: u32) -> u32 {
    let host = &mut *h;
    assert!(host.begun.is_none());
    if mode > 2 || (mode == 2 && host.world.weather.enabled()) { return u32::MAX; }
    crate::regions::update(&mut host.world, &host.inbox, None, mode == 1, 0).unwrap_or(u32::MAX)
}

/// May an external forecast consider skipping parked time?
/// # Safety
/// A live host between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_air_can_jump(h: *const Host) -> u32 {
    let world = &(*h).world;
    (!world.weather.enabled() && world.air_can_jump()) as u32
}

/// Maximum safe skipped weather ticks before the next physics step.
/// # Safety
/// A live host between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_air_weather_limit(h: *mut Host) -> u64 {
    let host = &mut *h;
    assert!(host.begun.is_none());
    host.world.weather_limit()
}

/// Advance local weather by skipped ticks then step with the regional
/// sample. On restore, ticks is the total offset since driver creation.
/// # Safety
/// A live host between steps. Restore only alongside a loaded world.
#[no_mangle]
pub unsafe extern "C" fn rc_air_weather_update(h: *mut Host, ticks: u64, swept: u32, restore: u32) -> u32 {
    let host = &mut *h;
    assert!(host.begun.is_none());
    let world = &mut host.world;
    if ticks > (1_u64 << 53) - 1 { return u32::MAX; }
    let previous = world.weather_skip;
    world.weather_skip = match restore {
        0 if ticks <= world.weather_limit() => previous + ticks,
        1 if swept == 0 => ticks,
        _ => return u32::MAX,
    };
    crate::regions::update(world, &host.inbox, None, restore == 1, swept).unwrap_or_else(|| {
        world.weather_skip = previous;
        u32::MAX
    })
}

/// Is a ball in world metres free of parked aerodynamic loads?
/// # Safety
/// A live host between steps. Only use after a parked jump or weather limit check.
#[no_mangle]
pub unsafe extern "C" fn rc_parked_air_clear(h: *mut Host, x: Real, y: Real, z: Real, radius: Real) -> u32 {
    let host = &mut *h;
    assert!(host.begun.is_none());
    host.world.parked_air_clear(Vec3::new(x, y, z), radius) as u32
}

/// One ordinary regional step. Bit i marks a storm that crossed sample i
/// entirely between ticks. Wake exposed loads without adding a fake impulse.
/// # Safety
/// A live host between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_air_regions_swept(h: *mut Host, swept: u32) -> u32 {
    let host = &mut *h;
    assert!(host.begun.is_none());
    crate::regions::update(&mut host.world, &host.inbox, None, false, swept).unwrap_or(u32::MAX)
}

/// Ambient velocity xyz in m/s at the start of the next step.
/// # Safety
/// A live host between steps. Copy the three values before reusing the host.
#[no_mangle]
pub unsafe extern "C" fn rc_wind_at(h: *mut Host, x: Real, y: Real, z: Real) -> *const Real {
    let host = &mut *h;
    let p = Vec3::new(x, y, z);
    let v = if host.world.regions.is_empty() {
        host.world.field_on(None).velocity(p) + host.world.stream_at(p)
    } else { host.world.regional_wind(p) };
    host.wind_out = [v.x, v.y, v.z];
    host.wind_out.as_ptr()
}

/// One `f64` per node slot: its temperature in K. Null until a heat command has run.
/// # Safety
/// A live host. Valid until the next step, command or node.
#[no_mangle]
pub unsafe extern "C" fn rc_temperature_ptr(h: *const Host) -> *const Real {
    let heat = &(*h).world.heat;
    if heat.ever { heat.temp.as_ptr() } else { std::ptr::null() }
}

/// One `f64` per beam slot: the share of its cold strength heat has left it, 0 once melted. Null
/// until a heat command has run.
/// # Safety
/// A live host. Valid until the next step, command or beam.
#[no_mangle]
pub unsafe extern "C" fn rc_beam_strength_ptr(h: *const Host) -> *const Real {
    let heat = &(*h).world.heat;
    if heat.ever { heat.share.as_ptr() } else { std::ptr::null() }
}

/// Tank `t`'s fire: `[state, node, lost, burned]`. State 0 is whole, 1 leaking, 2 burning; `node` is
/// where it leaks from; kg lost through the leak and kg of that burned. Null for a tank never
/// tagged.
/// # Safety
/// A live host. Copy the four values before reusing the host.
#[no_mangle]
pub unsafe extern "C" fn rc_tank_fire_ptr(h: *mut Host, t: u32) -> *const Real {
    let host = &mut *h;
    let (w, u) = (&host.world, t as usize);
    let f = &w.fire;
    if u >= f.spec.len() {
        return std::ptr::null();
    }
    let leaks = f.leak[u] != crate::fire::NO_LEAK;
    let node = if leaks { w.fuel.nodes[u][f.leak[u] as usize] as Real } else { -1.0 };
    let state = if f.lit[u] { 2.0 } else if leaks && w.fuel.fuel[u] > 0.0 { 1.0 } else { 0.0 };
    host.fire_out = [state, node, f.lost[u], f.burned[u]];
    host.fire_out.as_ptr()
}

/// Nodes moving heat now: what a heat tick costs.
/// # Safety
/// A live host.
#[no_mangle]
pub unsafe extern "C" fn rc_hot_count(h: *const Host) -> u32 {
    (*h).world.heat.hot.len() as u32
}

/// Optional single-host step in a moving frame. The motion is an input, like
/// the host's orbital rails, and is outside command recordings and world saves.
/// # Safety
/// A live flat-world host between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_frame_step(
    h: *mut Host, changed: u32,
    px: Real, py: Real, pz: Real, gx: Real, gy: Real, gz: Real,
    wx: Real, wy: Real, wz: Real, ax: Real, ay: Real, az: Real,
) -> u32 {
    let host = &mut *h;
    assert!(host.begun.is_none());
    crate::frame::Frame {
        pivot: Vec3::new(px, py, pz),
        residual: Vec3::new(gx, gy, gz),
        omega: Vec3::new(wx, wy, wz),
        alpha: Vec3::new(ax, ay, az),
    }.step(&mut host.world, changed != 0)
}

/// Optional wall-relative wind for a single-host frame. Axis bit 0
/// selects X instead of Z. Bit 1 selects the exterior.
/// # Safety
/// A live host between steps. Returns u32::MAX for unsupported worlds.
#[no_mangle]
pub unsafe extern "C" fn rc_cylinder_step(
    h: *mut Host, changed: u32,
    px: Real, py: Real, pz: Real, gx: Real, gy: Real, gz: Real,
    wx: Real, wy: Real, wz: Real, ax: Real, ay: Real, az: Real,
    radius: Real, bearing: Real, along_x: u32,
) -> u32 {
    rc_channel_step(h, changed, px, py, pz, gx, gy, gz, wx, wy, wz, ax, ay, az,
                    radius, bearing, along_x, 0., 0., 0.)
}

/// # Safety
/// Same host rules as rc_cylinder_step. Reject unsupported free surfaces.
#[no_mangle]
pub unsafe extern "C" fn rc_channel_step(
    h: *mut Host, changed: u32,
    px: Real, py: Real, pz: Real, gx: Real, gy: Real, gz: Real,
    wx: Real, wy: Real, wz: Real, ax: Real, ay: Real, az: Real,
    radius: Real, bearing: Real, along_x: u32, east: Real, axial: Real, half_width: Real,
) -> u32 {
    let host = &mut *h;
    assert!(host.begun.is_none());
    if host.world.planet.is_some() || along_x > 3 {
        return u32::MAX;
    }
    let wall = air_wall(px, py, pz, radius, bearing, along_x);
    crate::frame::Frame {
        pivot: wall.pivot,
        residual: Vec3::new(gx, gy, gz),
        omega: Vec3::new(wx, wy, wz),
        alpha: Vec3::new(ax, ay, az),
    }.step_at_wall(&mut host.world, changed != 0, wall.cylinder, wall.outside, [east, axial, half_width])
}

/// One 30 Hz face of a uniform reach with maintained head and equal supply
/// and outflow. The transported volume per second divided by area is speed.
#[no_mangle]
pub extern "C" fn rc_river_speed(speed: Real, head: Real, depth: Real, gravity: Real) -> Real {
    crate::pipe::rate(speed * depth, 1. / 30., gravity, head.clamp(-depth, depth),
                      depth, depth, depth) / depth
}

/// # Safety
/// A live host. The returned view lasts until the next water query.
#[no_mangle]
pub unsafe extern "C" fn rc_channel_sample(
    h: *mut Host, x: Real, y: Real, z: Real,
    px: Real, py: Real, pz: Real, gx: Real, gy: Real, gz: Real,
    wx: Real, wy: Real, wz: Real, ax: Real, ay: Real, az: Real,
    radius: Real, bearing: Real, along_x: u32, east: Real, axial: Real, half_width: Real,
) -> *const Real {
    let host = &mut *h;
    if along_x > 1 { return std::ptr::null(); }
    let wall = crate::weather::Cylinder { radius, bearing, along_x: along_x != 0 };
    let frame = crate::frame::Frame {
        pivot: Vec3::new(px, py, pz), residual: Vec3::new(gx, gy, gz),
        omega: Vec3::new(wx, wy, wz), alpha: Vec3::new(ax, ay, az),
    };
    let Some(sea) = frame.sea(&host.world, wall, [east, axial, half_width]) else {
        return std::ptr::null();
    };
    let (d, n, v) = sea.sample(Vec3::new(x, y, z));
    host.water_out.clear();
    host.water_out.extend_from_slice(&[d, n.x, n.y, n.z, v.x, v.y, v.z]);
    host.water_out.as_ptr()
}

fn air_wall(px: Real, py: Real, pz: Real, radius: Real, bearing: Real, flags: u32) -> crate::weather::Wall {
    crate::weather::Wall {
        cylinder: crate::weather::Cylinder { radius, bearing, along_x: flags & 1 != 0 },
        pivot: Vec3::new(px, py, pz), outside: flags & 2 != 0,
    }
}

/// Restore the previous patch for edits made before the next step.
/// # Safety
/// A live host immediately after loading a frame save.
#[no_mangle]
pub unsafe extern "C" fn rc_restore_air_wall(
    h: *mut Host, px: Real, py: Real, pz: Real, radius: Real, bearing: Real, flags: u32,
) {
    (*h).world.restore_air_wall(air_wall(px, py, pz, radius, bearing, flags));
}

/// # Safety
/// A live host. Zero radius selects the ordinary flat or planetary field.
#[no_mangle]
pub unsafe extern "C" fn rc_air_density_at(
    h: *mut Host, x: Real, y: Real, z: Real, px: Real, py: Real, pz: Real,
    radius: Real, bearing: Real, flags: u32,
) -> Real {
    let w = &(*h).world;
    let p = Vec3::new(x, y, z);
    let height = if radius == 0. { crate::planet::altitude(&w.planet, p) }
        else if w.planet.is_some() { return Real::NAN; }
        else { air_wall(px, py, pz, radius, bearing, flags).height(p) };
    if radius == 0. { w.background_at(p) } else { w.air }.density(height)
}

/// # Safety
/// Same lifetime as rc_wind_at. Null for unsupported worlds.
#[no_mangle]
pub unsafe extern "C" fn rc_cylinder_wind_at(
    h: *mut Host, x: Real, y: Real, z: Real, px: Real, py: Real, pz: Real,
    radius: Real, bearing: Real, along_x: u32,
) -> *const Real {
    let host = &mut *h;
    if host.world.planet.is_some() || along_x > 3 {
        return std::ptr::null();
    }
    let wall = air_wall(px, py, pz, radius, bearing, along_x);
    let v = host.world.field_on(Some(wall)).velocity(Vec3::new(x, y, z));
    host.wind_out = [v.x, v.y, v.z];
    host.wind_out.as_ptr()
}

/// Install the convex boundaries in the inbox after a failure wave.
/// # Safety
/// A live host dedicated to one ruin, between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_ruin_geometry(h: *mut Host) -> u32 {
    let host = &mut *h;
    assert!(host.begun.is_none());
    let mut scene = crate::fracture::contacts::Scene::read(&host.world, &host.inbox);
    if let (Some(fresh), Some(old)) = (&mut scene, &mut host.ruin) {
        fresh.retain_ground(old);
    }
    host.ruin = scene.map(Box::new);
    host.ruin.is_some() as u32
}

use crate::fracture::contacts::debris::Debris;

/// One city tick. No world pointers are stored in the scratch buffer.
#[no_mangle]
pub extern "C" fn rc_debris_new() -> *mut Debris {
    Box::into_raw(Box::default())
}

/// # Safety
/// Live scratch and ruin, between local steps with current geometry.
#[no_mangle]
pub unsafe extern "C" fn rc_debris_gather(d: *mut Debris, h: *const Host, x: Real, z: Real, turn: u32) {
    let host = &*h;
    (*d).gather(host.ruin.as_ref().unwrap(), &host.world, Vec3::new(x, 0.0, z), turn != 0);
}

/// # Safety
/// Live scratch after all plots have been gathered.
#[no_mangle]
pub unsafe extern "C" fn rc_debris_solve(d: *mut Debris) {
    (*d).solve();
}

/// # Safety
/// Live solved scratch and the unchanged ruin at this gather ordinal.
#[no_mangle]
pub unsafe extern "C" fn rc_debris_apply(d: *const Debris, h: *mut Host, plot: u32) {
    let host = &mut *h;
    (*d).apply_shared(plot as usize, &mut host.world, host.ruin.as_mut().unwrap());
}

/// Sleeping rigid bodies still participate in shared contact detection.
/// # Safety
/// A live ruin host between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_ruin_sleeping(h: *const Host) -> u32 {
    (*h).ruin.as_ref().map_or(0, |scene| scene.sleeping() as u32)
}

/// # Safety
/// A live allocation from rc_debris_new, freed exactly once.
#[no_mangle]
pub unsafe extern "C" fn rc_debris_free(d: *mut Debris) {
    drop(Box::from_raw(d));
}

/// Normal local step with additional fixed planes before the island solves.
/// # Safety
/// A live ruin host after rc_ruin_geometry, with the same node topology.
#[no_mangle]
pub unsafe extern "C" fn rc_ruin_step(h: *mut Host) -> u32 {
    let host = &mut *h;
    assert!(host.begun.is_none(), "a step is already begun");
    let scene = host.ruin.as_mut().expect("missing ruin geometry");
    let b = crate::sim::begin_with_environment(
        &mut host.world, crate::task::Substeps::Rule(crate::solver::SubstepRule::DEFAULT),
        None, Some(&mut scene.scratch),
    );
    let count = prepare_step(host, b);
    host.packet.bytes.clear();
    for i in 0..count {
        let host = &mut *h;
        let scene = host.ruin.as_mut().expect("missing ruin geometry");
        let isl = &mut host.begun.as_mut().unwrap().islands[i as usize];
        // A parked island holds only its node list; the solve passes over it.
        if !isl.skipped && scene.skip_resting(isl) {
            isl.skipped = true;
            host.outs[i as usize] = Some(crate::task::IslandOut::default());
            continue;
        }
        let ground_contacts = isl.contact_node.len();
        let patch = scene.prepare(isl);
        rc_island_solve_local(h, i);
        let host = &mut *h;
        let isl = &mut host.begun.as_mut().unwrap().islands[i as usize];
        if !isl.skipped && !host.outs[i as usize].as_ref().unwrap().frozen {
            patch.write(isl, &mut host.packet.bytes);
            host.ruin.as_mut().unwrap().settle(isl, ground_contacts);
        }
    }
    let host = &mut *h;
    let (stats, buffers) = finish_local(host);
    host.ruin.as_mut().unwrap().scratch = buffers;
    stats.max_substeps
}

/// Bytes of landing records at rc_packet_ptr, valid until the next pack.
/// # Safety
/// A live ruin host immediately after rc_ruin_step.
#[no_mangle]
pub unsafe extern "C" fn rc_ruin_hits_len(h: *const Host) -> u32 {
    (*h).packet.bytes.len() as u32
}

/// The benchmark scene's gust, then one step. Same as `rc_step` for a host with no load nodes.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_bench_step(h: *mut Host) -> u32 {
    let host = &mut *h;
    apply_gust(&mut host.world, &host.load_nodes);
    step(&mut host.world)
}

/// The state hash (FNV-1a over the raw bits, see `sim::state_hash`), as a 64-bit integer.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_state_hash(h: *const Host) -> u64 {
    state_hash(&(*h).world)
}

/// The state hash without the segment section (`sim::physics_hash`): equal to [`rc_state_hash`]
/// until a segment exists. The hash that proves segments change no physics.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_physics_hash(h: *const Host) -> u64 {
    physics_hash(&(*h).world)
}

/// Steps taken so far.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_step_count(h: *const Host) -> u64 {
    (*h).world.step_count
}

/// Node slots, live or dead.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_node_count(h: *const Host) -> u32 {
    (*h).world.node_count()
}

/// Beam slots, live, broken or dead.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_beam_count(h: *const Host) -> u32 {
    (*h).world.beam_count()
}

/// Node positions at full precision: `rc_node_count` triples of `Real`. For tests and the
/// recorder; rendering reads [`rc_write_render`] instead.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_pos_ptr(h: *const Host) -> *const Vec3 {
    (*h).world.pos.as_ptr()
}

/// Events of the last step: `rc_event_count` records of 24 bytes (`u32 kind`, `u32 index`,
/// `u64 step`, `f64 value`, see `event::Event`). Valid until the next step.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_event_count(h: *const Host) -> u32 {
    (*h).world.events.len() as u32
}

/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_events_ptr(h: *const Host) -> *const Event {
    (*h).world.events.as_ptr()
}

/// The blast fronts live in the last step (ABI 56): `rc_blast_count` rows of
/// [`crate::blast::BLAST_ROW`] `f64`s (centre x, y, z; yield kg TNT; cut-off radius m; vessel,
/// `u32::MAX` for none; nodes reached so far; impulses clipped so far; impulse given so far x, y,
/// z N·s; the sum of its sizes N·s; the front's radius at the step's end m; the time since the
/// blast at the step's end s). An [`crate::event::EVENT_EXPLOSION`] names its front's row in the
/// step it starts. Valid until the next step.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_blast_count(h: *const Host) -> u32 {
    ((*h).world.blast.last.len() / crate::blast::BLAST_ROW) as u32
}

/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_blast_ptr(h: *const Host) -> *const Real {
    (*h).world.blast.last.as_ptr()
}

/// The last step's impact table (ABI 40): `rc_impact_count` records of 64 bytes
/// ([`crate::hooks::Impact`]: `u32` vessel A, vessel B (`0xFFFFFFFE` the ground), node A, node B,
/// material, contacts; `f64` impulse N·s, closing speed m/s, then the point's x, y, z). An
/// [`crate::event::EVENT_IMPACT`] names its row. Valid until the next step.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_impact_count(h: *const Host) -> u32 {
    (*h).world.hooks.impacts.len() as u32
}

/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_impacts_ptr(h: *const Host) -> *const crate::hooks::Impact {
    (*h).world.hooks.impacts.as_ptr()
}

/// The last step's splash table (ABI 40): `rc_splash_count` records of 48 bytes
/// ([`crate::hooks::Splash`]: `u32` vessel, node, nodes, entering; `f64` speed m/s (positive
/// entering), then the point's x, y, z). An [`crate::event::EVENT_SPLASH`] names its row.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_splash_count(h: *const Host) -> u32 {
    (*h).world.hooks.splashes.len() as u32
}

/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_splashes_ptr(h: *const Host) -> *const crate::hooks::Splash {
    (*h).world.hooks.splashes.as_ptr()
}

/// Impacts and splashes the last step dropped past its caps (ABI 40).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_event_overflow(h: *const Host) -> u32 {
    (*h).world.hooks.overflow
}

/// Sets the hooks' floors (ABI 40): the closing speed a contact needs to count toward an impact
/// (m/s), the summed impulse an impact needs (N·s) and the speed through the water surface a
/// splash needs (m/s). A negative or non-finite value keeps the current one. Events only: in no
/// hash and not on a tape, so a replay that wants the same events sets the same floors.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_set_event_floors(h: *mut Host, impact_speed: Real, impact_impulse: Real, splash_speed: Real) {
    let k = &mut (*h).world.hooks;
    let ok = |v: Real| v.is_finite() && v >= 0.0;
    if ok(impact_speed) {
        k.impact_speed = impact_speed;
    }
    if ok(impact_impulse) {
        k.impact_impulse = impact_impulse;
    }
    if ok(splash_speed) {
        k.splash_speed = splash_speed;
    }
}

/// Makes room for `count` command records (see `command::Command`, [`COMMAND_BYTES`] each) and
/// returns a pointer to the first. The host writes the records there, then calls
/// [`rc_apply_commands`]. The records are zeroed (kind 0, always rejected) until written. Memory
/// may move on this call, so the host re-reads its view afterwards.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_commands_reserve(h: *mut Host, count: u32) -> *mut Command {
    let host = &mut *h;
    host.commands.clear();
    host.commands.resize(count as usize, Command::default());
    host.commands.as_mut_ptr()
}

/// Applies the `count` records last reserved, in order (layout rule 8), and returns how many were
/// rejected. Per-record results are at [`rc_results_ptr`].
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_apply_commands(h: *mut Host) -> u32 {
    let host = &mut *h;
    use crate::command::{CMD_SET_TERRAIN, CMD_SHIFT_GROUND, CMD_SET_PLANET, CMD_SET_PLANET_GROUND, CMD_REBASE};
    if host.terrain_pending.is_some() && host.commands.iter().any(|c| matches!(c.kind,
        CMD_SET_TERRAIN | CMD_SHIFT_GROUND | CMD_SET_PLANET | CMD_SET_PLANET_GROUND | CMD_REBASE)) {
        host.terrain_pending = None;
    }
    apply_commands(&mut host.world, &host.commands, &mut host.results)
}

/// One `u32` per applied record: the new index for an add, 1 for another accepted command,
/// `u32::MAX` for a rejected one. Valid until the next apply.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_results_ptr(h: *const Host) -> *const u32 {
    (*h).results.as_ptr()
}

/// Node flags, one `u32` per node slot (`world::NODE_*`).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_node_flags_ptr(h: *const Host) -> *const u32 {
    (*h).world.node_flags.as_ptr()
}

/// Beam flags, one `u32` per beam slot (`world::BEAM_*`: alive, broken, yielded).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_beam_flags_ptr(h: *const Host) -> *const u32 {
    (*h).world.beam_flags.as_ptr()
}

/// Fills the beam buffers, one entry per beam slot, and returns the ends: two `u32` per beam
/// (node indices). Strain ratios are then at [`rc_beam_ratio_ptr`]. Dead and broken beams read
/// zero. Call once per rendered frame, after the step.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_write_beams(h: *mut Host) -> *const u32 {
    let host = &mut *h;
    let w = &host.world;
    host.beam_ends.clear();
    host.beam_ratio.clear();
    host.beam_strain.clear();
    for k in 0..w.beam_count() as usize {
        host.beam_ends.push(w.beam_a[k]);
        host.beam_ends.push(w.beam_b[k]);
        let live = w.beam_alive(k as u32) && w.rest0[k] != 0.0;
        let (ratio, strain) = if live {
            let len = (w.pos[w.beam_b[k] as usize] - w.pos[w.beam_a[k] as usize]).length();
            let total = (len - w.rest0[k]) / w.rest0[k];
            let unit = if w.yield_strain[k] > 0.0 {
                w.hot_yield(k)
            } else {
                w.hot_break(k)
            };
            (total / unit, total)
        } else {
            (0.0, 0.0)
        };
        host.beam_ratio.push(ratio as f32);
        host.beam_strain.push(strain as f32);
    }
    host.beam_ends.as_ptr()
}

/// One `f32` per beam slot, filled by [`rc_write_beams`]: the beam's signed total strain
/// `(length - rest0) / rest0` in units of its yield strain (1 is at yield; negative is
/// compression), or in units of its break strain when it has no yield strain.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_beam_ratio_ptr(h: *const Host) -> *const f32 {
    (*h).beam_ratio.as_ptr()
}

/// One `f32` per beam slot, filled by [`rc_write_beams`]: signed total strain,
/// `(length - rest0) / rest0`; negative is shorter than it was built.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_beam_strain_ptr(h: *const Host) -> *const f32 {
    (*h).beam_strain.as_ptr()
}

/// Fills the render buffer with node positions relative to the render origin `(ox, oy, oz)` as
/// `f32` triples (one per node slot) and returns a pointer to it. Call once per rendered frame,
/// not per step.
///
/// The contract (ABI 31, plan 015 phase 15.6): each coordinate is `(p - o)` taken in `f64` and
/// only then rounded to `f32`, so a node within 2,048 m of the origin is drawn within half an
/// `f32` step there (1.2e-4 m) however far both are from the world origin. The host picks the
/// origin (the camera target snapped to 1,024 m; zero near the world origin, where this writes
/// exactly the positions cast to `f32`). Nothing in the world is read differently or changed: the
/// origin lives only in this call, so state and hashes do not depend on it. A non-finite origin
/// is the host's error and is written through as non-finite positions.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_write_render(h: *mut Host, ox: Real, oy: Real, oz: Real) -> *const f32 {
    let host = &mut *h;
    host.render.clear();
    for p in &host.world.pos {
        host.render.push((p.x - ox) as f32);
        host.render.push((p.y - oy) as f32);
        host.render.push((p.z - oz) as f32);
    }
    host.render.as_ptr()
}

/// Writes the debug view's primitives for the categories in `mask` (bits of [`crate::debug`]),
/// positions relative to the origin `(ox, oy, oz)` as [`rc_write_render`], and returns how many
/// there are; [`rc_debug_ptr`] reads them. Reads the world only: no mask changes state or hash.
/// The forces bit also asks the following steps to keep each node's force for the next call;
/// mask 0 writes nothing and stops that.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_write_debug(h: *mut Host, mask: u32, ox: Real, oy: Real, oz: Real) -> u32 {
    let host = &mut *h;
    let keep = mask & crate::debug::CAT_FORCES != 0;
    if host.world.debug_keep_forces != keep {
        host.world.debug_keep_forces = keep;
        if !keep {
            host.world.debug_force = Vec::new();
            host.world.debug_env_force = Vec::new();
        }
    }
    if mask & crate::debug::CAT_CORE == 0 {
        host.debug.clear();
        return 0;
    }
    crate::debug::write_debug(&host.world, mask, Vec3::new(ox, oy, oz), &mut host.debug)
}

/// The buffer [`rc_write_debug`] filled.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_debug_ptr(h: *const Host) -> *const f32 {
    (*h).debug.as_ptr()
}

/// Segments added so far (plan 005).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_segment_count(h: *const Host) -> u32 {
    (*h).world.segment_count()
}

/// Seams added so far: one per segment that has a parent.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_seam_count(h: *const Host) -> u32 {
    (*h).world.seam_count()
}

/// Each node slot's segment, one `u32` (`u32::MAX` for none).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_node_segment_ptr(h: *const Host) -> *const u32 {
    (*h).world.node_segment.as_ptr()
}

/// Segment flags, one `u32` per segment (`segment::SEG_*`).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_segment_flags_ptr(h: *const Host) -> *const u32 {
    (*h).world.seg_flags.as_ptr()
}

/// Each segment's parent segment, one `u32` (`u32::MAX` for a root).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_segment_parent_ptr(h: *const Host) -> *const u32 {
    (*h).world.seg_parent.as_ptr()
}

/// Each segment's seam to its parent, one `u32` (`u32::MAX` for a root).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_segment_seam_ptr(h: *const Host) -> *const u32 {
    (*h).world.seg_seam.as_ptr()
}

/// Each segment's stored mass, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_segment_mass_ptr(h: *const Host) -> *const Real {
    (*h).world.seg_mass.as_ptr()
}

/// Each seam's parent segment, one `u32`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_seam_a_ptr(h: *const Host) -> *const u32 {
    (*h).world.seam_a.as_ptr()
}

/// Each seam's child segment, one `u32`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_seam_b_ptr(h: *const Host) -> *const u32 {
    (*h).world.seam_b.as_ptr()
}

/// Each seam's axial area, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_seam_area_ptr(h: *const Host) -> *const Real {
    (*h).world.seam_area.as_ptr()
}

/// Each seam's bending section, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_seam_bending_ptr(h: *const Host) -> *const Real {
    (*h).world.seam_bending.as_ptr()
}

/// Body slots, live or not (plan 005, phase 5.2): the segment count once a body was made, else zero. A slot is numbered as its body's lowest segment.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_body_slot_count(h: *const Host) -> u32 {
    (*h).world.body_slot_count()
}

/// Each body slot's flags, one `u32` (`body::BODY_ALIVE`).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_body_flags_ptr(h: *const Host) -> *const u32 {
    (*h).world.body_flags.as_ptr()
}

/// Each body slot's centre of mass, world frame.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_body_centre_ptr(h: *const Host) -> *const Vec3 {
    (*h).world.body_centre.as_ptr()
}

/// Each body slot's rotation, four `Real` `w x y z` (body frame to world).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_body_rot_ptr(h: *const Host) -> *const Quat {
    (*h).world.body_rot.as_ptr()
}

/// Each body slot's linear velocity.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_body_vel_ptr(h: *const Host) -> *const Vec3 {
    (*h).world.body_vel.as_ptr()
}

/// Each body slot's angular velocity, world frame.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_body_omega_ptr(h: *const Host) -> *const Vec3 {
    (*h).world.body_omega.as_ptr()
}

/// Each body slot's mass, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_body_mass_ptr(h: *const Host) -> *const Real {
    (*h).world.body_mass.as_ptr()
}

/// Opt in before stepping. Turning off drops the output buffer.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_track_engines(h: *mut Host, enabled: u32) {
    let out = &mut (*h).world.engine_burns;
    if enabled == 0 {
        *out = None;
    } else {
        out.get_or_insert_with(Vec::new);
    }
}

/// Count captured at the last step, independent of later commands.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_burn_count(h: *const Host) -> u32 {
    (*h).world.engine_burns.as_ref().map_or(0, |rows| rows.len() as u32)
}

/// Seven consecutive reals per thruster, see [`World::engine_burns`].
///
/// # Safety
/// `h` is a live host pointer. Copy before mutating the host.
#[no_mangle]
pub unsafe extern "C" fn rc_burn_ptr(h: *const Host) -> *const Real {
    (*h).world.engine_burns.as_ref().map_or(std::ptr::null(), |rows| rows.as_ptr().cast())
}

/// Number of tanks (never removed, so an index is stable; plan 021, phase 21.1).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_tank_count(h: *const Host) -> u32 {
    (*h).world.fuel.tank_count()
}

/// Each tank's fuel at the end of the last step, kg, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_tank_fuel_ptr(h: *const Host) -> *const Real {
    (*h).world.fuel.fuel.as_ptr()
}

/// Number of joints (never removed, so an index is stable).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_joint_count(h: *const Host) -> u32 {
    (*h).world.joint_count()
}

/// Each joint's angle at the end of the last step, radians from its build pose, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_joint_angle_ptr(h: *const Host) -> *const Real {
    (*h).world.joint_angle.as_ptr()
}

/// Each joint's drive torque in the last substep of the last step, newton-metres, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_joint_torque_ptr(h: *const Host) -> *const Real {
    (*h).world.joint_torque.as_ptr()
}

/// Each joint's largest drive torque magnitude over the last step's substeps, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_joint_peak_ptr(h: *const Host) -> *const Real {
    (*h).world.joint_peak.as_ptr()
}

/// Each node slot's body, one `u32` (`u32::MAX` for a loose node).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_node_body_ptr(h: *const Host) -> *const u32 {
    (*h).world.node_body.as_ptr()
}

/// Each segment's body, one `u32` (`u32::MAX` when not rigid).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_segment_body_ptr(h: *const Host) -> *const u32 {
    (*h).world.seg_body.as_ptr()
}

/// Computes one segment's mass, centre and inertia from the current positions and returns ten
/// `Real`: mass, centre x y z, then inertia `xx yy zz xy xz yz` (products negated, see
/// `segment::SegmentProps`). Null when the segment does not exist or has no mass. Valid until the
/// next call to this function.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_segment_props(h: *mut Host, segment: u32) -> *const Real {
    let host = &mut *h;
    match host.world.segment_centre_and_inertia(segment) {
        None => std::ptr::null(),
        Some(p) => {
            host.segment_props.clear();
            host.segment_props
                .extend_from_slice(&[p.mass, p.centre.x, p.centre.y, p.centre.z]);
            host.segment_props.extend_from_slice(&p.inertia);
            host.segment_props.as_ptr()
        }
    }
}

/// Switches the stress estimate on (`on != 0`) or off (phase 5.7). Read-only: it changes no
/// hash and is not a command, so recordings do not hold it. Its outputs fill from the next step.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_set_estimate(h: *mut Host, on: u32) {
    let est = &mut (*h).world.est;
    est.on = on != 0;
    if !est.on {
        *est = crate::estimate::Estimate::default();
    }
}

/// Seams the estimate covered in the last step (0 when off or before a step with it on); the
/// length of every `rc_est_seam_*` array. The segment array has `rc_segment_count` entries then.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_est_seam_count(h: *const Host) -> u32 {
    (*h).world.est.seam_ratio.len() as u32
}

/// Per seam: force from the parent side on the child's subtree over the last step, three `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_est_seam_force_ptr(h: *const Host) -> *const Vec3 {
    (*h).world.est.seam_force.as_ptr()
}

/// Per seam: the matching moment about the seam's centre, three `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_est_seam_moment_ptr(h: *const Host) -> *const Vec3 {
    (*h).world.est.seam_moment.as_ptr()
}

/// Per seam: the point the moment is taken about, three `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_est_seam_centre_ptr(h: *const Host) -> *const Vec3 {
    (*h).world.est.seam_centre.as_ptr()
}

/// Per seam: the estimated worst load ratio of its beams, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_est_seam_ratio_ptr(h: *const Host) -> *const Real {
    (*h).world.est.seam_ratio.as_ptr()
}

/// Per seam: the measured worst load ratio of the same beams (NaN when none is solved), one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_est_seam_measured_ptr(h: *const Host) -> *const Real {
    (*h).world.est.seam_measured.as_ptr()
}

/// Per segment: the worst estimated ratio over the seams it touches, one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_est_segment_ratio_ptr(h: *const Host) -> *const Real {
    (*h).world.est.seg_ratio.as_ptr()
}

/// Aero elements (the length of `rc_aero_force_ptr` and `rc_aero_flow_ptr`, three `Real` each), as
/// of the last step with air on; zero before any element exists.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_aero_count(h: *const Host) -> u32 {
    (*h).world.aero_force.len() as u32
}

/// Per aero element: the force it applied in the last step, newtons (zero when inert).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_aero_force_ptr(h: *const Host) -> *const Vec3 {
    (*h).world.aero_force.as_ptr()
}

/// Per aero element: the air velocity relative to it in the last step, m/s (zero when inert).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_aero_flow_ptr(h: *const Host) -> *const Vec3 {
    (*h).world.aero_flow.as_ptr()
}

/// Packed vessels (plan 025, phase 25.4): the number of records at `rc_pack_ptr`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_pack_count(h: *const Host) -> u32 {
    (*h).world.pack.list.len() as u32
}

/// Packed vessels, [`crate::pack::PACK_REALS`] `Real` each, by lowest node ascending: node,
/// vessel, mass, centre (3), velocity (3), spin (3), inertia about the centre in the world frame
/// at pack (xx, yy, zz, xy, xz, yz). Valid until the next command or step.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_pack_ptr(h: *const Host) -> *const Real {
    (*h).world.pack.list.as_ptr() as *const Real
}

/// Segments the sleep state covers (phase 5.8): the segment count once sleeping was switched on
/// and a step ran, else zero. The length of `rc_sleep_asleep_ptr` and `rc_sleep_ratio_ptr`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_sleep_segment_count(h: *const Host) -> u32 {
    (*h).world.sleep.asleep.len() as u32
}

/// Per segment: 1 when sleeping put it to sleep and it is still rigid, one `u32`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_sleep_asleep_ptr(h: *const Host) -> *const u32 {
    (*h).world.sleep.asleep.as_ptr()
}

/// Per segment: the last step's load reading as a fraction of yield (measured when live, the
/// estimate with its margin when rigid), one `Real`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_sleep_ratio_ptr(h: *const Host) -> *const Real {
    (*h).world.sleep.ratio.as_ptr()
}

/// Per segment: 1 while its vessel is in flight (plan 006, phase 6.7), one `u32`; the length is
/// `rc_sleep_segment_count`. A reader only: no command, no ABI change.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_sleep_flying_ptr(h: *const Host) -> *const u32 {
    (*h).world.sleep.flying.as_ptr()
}

/// Switch passes in the last step (each a wake pass or a sleep pass).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_sleep_check_count(h: *const Host) -> u32 {
    (*h).world.sleep.checks.len() as u32
}

/// The last step's switch passes, 15 `Real` each: kind (1 wake, 2 sleep), then momentum,
/// angular momentum about the origin and kinetic energy before, then the same after.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_sleep_checks_ptr(h: *const Host) -> *const Real {
    (*h).world.sleep.checks.as_ptr() as *const Real
}

/// Vessel ids handed out so far (phase 5.10): one more than the highest, 1 before the first split.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_vessel_ids(h: *const Host) -> u32 {
    (*h).world.vessel_ids()
}

/// Per node slot: its vessel, one `u32` (`u32::MAX` for a dead slot or a node added since the
/// last check). As many as `rc_node_count`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_vessel_nodes(h: *mut Host) -> *const u32 {
    let host = &mut *h;
    let n = host.world.node_count();
    host.vessel_ids.clear();
    for i in 0..n {
        let v = host.world.node_vessel(i);
        host.vessel_ids.push(v);
    }
    host.vessel_ids.as_ptr()
}

/// Per segment: its vessel, one `u32` (`u32::MAX` for a segment with no live node). As many as
/// `rc_segment_count`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_vessel_segments(h: *mut Host) -> *const u32 {
    let host = &mut *h;
    let n = host.world.segment_count();
    host.vessel_ids.clear();
    for s in 0..n {
        let v = host.world.segment_vessel(s);
        host.vessel_ids.push(v);
    }
    host.vessel_ids.as_ptr()
}

/// One vessel now, seven `Real`: mass (its segments' stored masses plus its massive nodes with no
/// segment), momentum, then angular momentum about the origin (riders move with their body).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_vessel_props(h: *mut Host, vessel: u32) -> *const Real {
    let host = &mut *h;
    let (p, l) = host.world.vessel_momentum(vessel);
    let m = host.world.vessel_mass(vessel);
    host.vessel_props.clear();
    host.vessel_props.extend_from_slice(&[m, p.x, p.y, p.z, l.x, l.y, l.z]);
    host.vessel_props.as_ptr()
}

/// Body divisions in the last step: 0 or 1.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_vessel_check_count(h: *const Host) -> u32 {
    (*h).world.vessel.checks.len() as u32
}

/// The last step's body division, 15 `Real` (as `rc_sleep_checks_ptr`, kind 3): totals before
/// and after.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_vessel_checks_ptr(h: *const Host) -> *const Real {
    (*h).world.vessel.checks.as_ptr() as *const Real
}

/// Numbers per pair in [`rc_craft_pairs`]: kind, a, b, gap, then the two nearest points.
pub const CRAFT_PAIR_REALS: usize = 10;

/// Pairs the last contact search listed ([`World::craft_pairs`]): the step's, after a step. 0 in a
/// world that never sent collide data.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_craft_pair_count(h: *const Host) -> u32 {
    (*h).world.craft_pairs().len() as u32
}

/// The last search's pairs in their order (sorted by kind, a, b), [`CRAFT_PAIR_REALS`] `Real` each:
/// kind, a, b (exact as `Real`), gap, then the nearest point on `a`'s centre line and on `b`'s
/// (x, y, z each), all at the step's start (phase 8.12a). A copy in the host's buffer; read only,
/// nothing in the world changes.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_craft_pairs(h: *mut Host) -> *const Real {
    let host = &mut *h;
    host.craft_pairs.clear();
    for p in host.world.craft_pairs() {
        host.craft_pairs.extend_from_slice(&[
            p.kind as Real,
            p.a as Real,
            p.b as Real,
            p.gap,
            p.pa.x,
            p.pa.y,
            p.pa.z,
            p.pb.x,
            p.pb.y,
            p.pb.z,
        ]);
    }
    host.craft_pairs.as_ptr()
}

/// Summed normal impulse of craft contacts inside one vessel over the last step, N·s (plan 016,
/// 16.1). 0 while self-collision is off. A debugging number, not state.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_self_impulse(h: *const Host) -> Real {
    (*h).world.self_impulse
}

/// Of the last search's pairs, those inside one vessel (plan 016, 16.1).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_self_pair_count(h: *const Host) -> u32 {
    (*h).world.craft_search_stats().self_pairs
}

/// Same-vessel candidates of disjoint parts the last search dropped by filter 1 (plan 016, 16.1).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_self_filtered_count(h: *const Host) -> u32 {
    (*h).world.craft_search_stats().self_filtered
}

/// Nodes in an active part (plan 016, 16.3): stored flags, not the parts a joint drives.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_self_active_nodes(h: *const Host) -> u32 {
    (*h).world.collide.active_count()
}

/// The smallest fold cosine the last step measured (plan 016, 16.3), 1 with no fold entry; a part
/// pair activates below cos 10°. A debugging number.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_self_fold_cos(h: *const Host) -> Real {
    (*h).world.collide.fold_min_cos
}

/// The deformable grid's heights (`GRID_N * GRID_N` of them, row after row along `x`), or null
/// when no grid has been placed. Read only: the host measures ruts and craters with it (phase 7.3).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_deform_grid_ptr(h: *const Host) -> *const Real {
    match (*h).world.terrain.as_ref().and_then(|t| t.grid.as_ref()) {
        Some(g) => g.heights.as_ptr(),
        None => core::ptr::null(),
    }
}

/// The deformable grid's corner on one axis (0 = x, 1 = z), or NaN when there is no grid.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_deform_grid_corner(h: *const Host, axis: u32) -> Real {
    match (*h).world.terrain.as_ref().and_then(|t| t.grid.as_ref()) {
        Some(g) => {
            if axis == 0 {
                g.x0
            } else {
                g.z0
            }
        }
        None => Real::NAN,
    }
}

/// The rectangle of ground patch vertices (the flat deform grid's or the planet patch's) that moved
/// in the last step, from contact stamps and surface loads alike (plan 030, phase 30.1): `which` 0
/// to 3 gives `i0, j0, i1, j1`, inclusive, `i` along the lattice's first axis. `u32::MAX` for `i0`
/// when nothing moved. A reader only.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_ground_changed(h: *const Host, which: u32) -> u32 {
    (*h).world.loads.changed.get(which as usize).copied().unwrap_or(u32::MAX)
}

/// The ground patch's per-vertex arrays (heights, removed, compaction): the flat deform grid's,
/// else the planet patch's, else none.
unsafe fn patch_arrays(h: *const Host) -> Option<[*const Real; 3]> {
    let w = &(*h).world;
    if let Some(t) = w.terrain.as_ref() {
        let g = t.grid.as_ref()?;
        return Some([g.heights.as_ptr(), g.removed.as_ptr(), g.compaction.as_ptr()]);
    }
    let p = w.planet_ground.as_ref()?.patch.as_ref()?;
    Some([p.heights.as_ptr(), p.removed.as_ptr(), p.compaction.as_ptr()])
}

/// The ground patch's heights (the flat deform grid's, else the planet patch's: radial, metres
/// above the planet's radius), `128 * 128` of them, `i + 128 j`, or null with no patch (ABI 54,
/// plan 030). A reader only.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_patch_heights_ptr(h: *const Host) -> *const Real {
    patch_arrays(h).map_or(core::ptr::null(), |a| a[0])
}

/// The ground patch's eroded depth per vertex, metres, laid out as `rc_patch_heights_ptr` (ABI 54,
/// plan 030, phase 30.3). Zero until the world first sends a surface load, erosion or restore
/// command.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_patch_removed_ptr(h: *const Host) -> *const Real {
    patch_arrays(h).map_or(core::ptr::null(), |a| a[1])
}

/// The ground patch's compaction depth per vertex, metres below `base − removed`, as
/// `rc_patch_removed_ptr` (ABI 54, plan 030, phase 30.3).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_patch_compaction_ptr(h: *const Host) -> *const Real {
    patch_arrays(h).map_or(core::ptr::null(), |a| a[2])
}

/// Where the ground patch lies (ABI 54, plan 030): `which` 0 and 1 its corner (`x0`, `z0` for the
/// flat grid; `u0`, `v0` on the planet patch's face), 2 its spacing (metres; face units on the
/// planet), 3 its face (−1 for the flat grid). NaN with no patch or another `which`.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_patch_corner(h: *const Host, which: u32) -> Real {
    let w = &(*h).world;
    if let Some(t) = w.terrain.as_ref() {
        return match (t.grid.as_ref(), which) {
            (Some(g), 0) => g.x0,
            (Some(g), 1) => g.z0,
            (Some(_), 2) => crate::terrain::GRID_CELL,
            (Some(_), 3) => -1.0,
            _ => Real::NAN,
        };
    }
    match (w.planet_ground.as_ref().and_then(|g| g.patch.as_ref()), which) {
        (Some(p), 0) => p.u0,
        (Some(p), 1) => p.v0,
        (Some(p), 2) => p.du,
        (Some(p), 3) => p.face as Real,
        _ => Real::NAN,
    }
}

/// How many rows the last step's erosion table has (ABI 54, plan 030, phase 30.2).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_erosion_count(h: *const Host) -> u32 {
    (*h).world.loads.rows.len() as u32
}

/// The last step's erosion table, `rc_erosion_count` rows of 80 bytes
/// (`crate::surface_load::ErosionRow`: tile i, tile j, material, vertices as u32; mass, volume,
/// point (3), throw (3) as f64), or null for none. Valid until the next step.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_erosion_ptr(h: *const Host) -> *const u8 {
    let rows = &(*h).world.loads.rows;
    if rows.is_empty() {
        core::ptr::null()
    } else {
        rows.as_ptr() as *const u8
    }
}

/// The water at `(x, z)` now (plan 007, phase 7.4), seven `Real`: height, the surface normal
/// (three), then the orbital velocity (three) at `depth` metres below the surface. With no water
/// set the height is NaN, the normal is up and the velocity zero. The flat sea only: on a planet
/// the sea is the still sphere of the planet's sea radius (`water::round_depth`, phase 20.5). A
/// reader only: it changes no state and no hash.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_water_sample(h: *mut Host, x: Real, z: Real, depth: Real) -> *const Real {
    let host = &mut *h;
    host.water_out.clear();
    if host.world.water.ever {
        let s = host.world.water.sample(x, z, depth, host.world.step_count);
        host.water_out
            .extend_from_slice(&[s.height, s.normal.x, s.normal.y, s.normal.z, s.velocity.x, s.velocity.y, s.velocity.z]);
    } else {
        host.water_out.extend_from_slice(&[Real::NAN, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0]);
    }
    host.water_out.as_ptr()
}

/// Validate and build a complete replacement. Zero means refusal. A failed
/// build never changes the active geometry or the previous pending ticket.
/// # Safety
/// A live host with an inbox of little-endian f64 terrain coordinates.
#[no_mangle]
pub unsafe extern "C" fn rc_prepare_terrain_mesh(h: *mut Host) -> u32 {
    let host = &mut *h;
    if host.begun.is_some() || host.world.ground().is_none() { return 0; }
    let Some(mesh) = crate::static_mesh::Volume::decode(&host.inbox) else { return 0; };
    host.terrain_ticket = host.terrain_ticket.wrapping_add(1).max(1);
    host.terrain_pending = Some(Box::new(mesh));
    host.terrain_ticket
}

/// Swap a prepared tree between steps. Ticket zero explicitly clears both slots.
/// # Safety
/// A live host.
#[no_mangle]
pub unsafe extern "C" fn rc_activate_terrain_mesh(h: *mut Host, ticket: u32) -> u32 {
    let host = &mut *h;
    if host.begun.is_some() { return 0; }
    if ticket == 0 {
        host.terrain_pending = None;
    } else if ticket != host.terrain_ticket || host.terrain_pending.is_none() {
        return 0;
    }
    host.world.activate_terrain_mesh(host.terrain_pending.take()) as u32
}

/// The ground under `(x, y, z)` now (plan 020, phase 20.4), six `Real`: the contact plane's
/// normal (three) and offset, the material id, and on a planet the ground's radial height along the
/// point's direction (the patch's, inside its window), else the flat terrain's height at `(x, z)`.
/// NaN in all six with no ground. A reader only: it changes no state and no hash. The TypeScript
/// twin (`src/terrain.ts`) is checked against it.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_ground_sample(h: *mut Host, x: Real, y: Real, z: Real) -> *const Real {
    let host = &mut *h;
    host.water_out.clear();
    let p = Vec3::new(x, y, z);
    let w = &host.world;
    let out = match w.ground() {
        Some(g) => {
            let s = g.surface_at(p);
            let height = match (&w.terrain, &w.planet, &w.planet_ground) {
                (Some(t), _, _) => t.height_at(x, z),
                (None, Some(pl), Some(pg)) => pg.terrain_height(p - pl.centre, pl.radius),
                _ => Real::NAN,
            };
            let ordinary = [s.plane.normal.x, s.plane.normal.y, s.plane.normal.z, s.plane.offset, s.material as Real, height];
            if let Some(site) = crate::terrain_mesh::Site::from(g) {
                site.sample(p, height).unwrap_or(ordinary)
            } else { ordinary }
        }
        None => [Real::NAN; 6],
    };
    host.water_out.extend_from_slice(&out);
    host.water_out.as_ptr()
}

/// Dry gas compartment volume and opening, or null if the enclosure is lost.
/// # Safety
/// A live host between steps. Copy before the next call.
#[no_mangle]
pub unsafe extern "C" fn rc_pressure_surface(h: *mut Host, index: u32) -> *const Real {
    let host = &mut *h;
    if host.begun.is_some() { return std::ptr::null(); }
    match host.world.pressure_surface(index) {
        None => std::ptr::null(),
        Some(row) => {
            host.pressure_surface = row;
            host.pressure_surface.as_ptr()
        }
    }
}

/// Supply one compartment's gas load for the coming solve. Like regional air,
/// this is a host input between steps and must be supplied again on replay.
/// # Safety
/// A live host between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_pressure_load(h: *mut Host, index: u32, inside: Real, outside: Real) -> u32 {
    let host = &mut *h;
    (host.begun.is_none() && host.world.pressure_load(index, inside, outside)) as u32
}

/// Like rc_pressure_load, with fixed liquid displacement in cubic metres.
/// # Safety
/// A live host between steps.
#[no_mangle]
pub unsafe extern "C" fn rc_pressure_load_liquid(
    h: *mut Host, index: u32, inside: Real, outside: Real, liquid: Real,
) -> u32 {
    let host = &mut *h;
    (host.begun.is_none() && host.world.pressure_load_liquid(index, inside, outside, liquid)) as u32
}

/// The flooded fraction of compartment `index` (plan 007, phase 7.8), 0 to 1; 0 for an index that
/// does not exist. A reader only: it changes no state and no hash.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_compartment_flooded(h: *const Host, index: u32) -> Real {
    (&(*h).world.hull.flooded).get(index as usize).copied().unwrap_or(0.0)
}

/// How many aero elements had their water drag capped in the last step (plan 007, phase 7.10).
/// A reader only: it changes no state and no hash.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_water_drag_capped(h: *const Host) -> u32 {
    (*h).world.water_drag_capped
}

// --- The split step (plan 008, phase 8.11) ---------------------------------------------------
//
// The browser's simulation worker steps in three parts so its pool workers can solve islands:
// `rc_step_begin` builds and prepares the islands; each island is then solved either here
// (`rc_island_solve_local`) or by a pool worker from a copy (`rc_island_pack`, then on the pool
// worker's own host `rc_inbox_reserve` + `rc_task_run`, then back here `rc_inbox_reserve` +
// `rc_island_unpack`); `rc_step_finish` merges in island order. The result is bit for bit
// `rc_step`'s, wherever each island was solved.

fn begun(h: &mut Host) -> &mut crate::sim::Begun {
    h.begun.as_mut().expect("no step begun (rc_step_begin)")
}

/// Starts a step: everything before the solve, then each island's ground contacts. Returns the
/// island count. A step already begun and not finished traps.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_step_begin(h: *mut Host) -> u32 {
    let h = &mut *h;
    assert!(h.begun.is_none(), "a step is already begun");
    let b = crate::sim::begin_step(&mut h.world, crate::task::Substeps::Rule(crate::solver::SubstepRule::DEFAULT));
    prepare_step(h, b)
}

fn prepare_step(h: &mut Host, mut b: crate::sim::Begun) -> u32 {
    let shared = crate::task::Shared {
        ground: crate::terrain::ground_of(&h.world.terrain, &h.world.planet, &h.world.planet_ground),
        max_speed: h.world.max_speed,
        estimate: h.world.est.on,
        substeps: b.substeps,
        ground_waves: &h.world.ground_waves,
        step: h.world.step_count,
    };
    h.outs = b
        .islands
        .iter_mut()
        .map(|isl| {
            if isl.skipped {
                Some(crate::task::IslandOut::default())
            } else {
                crate::task::prepare_island(isl, &shared);
                None
            }
        })
        .collect();
    let n = b.islands.len() as u32;
    h.begun = Some(b);
    n
}

/// A begun island's rough cost for scheduling: zero for a skipped island, else its node, beam,
/// contact and joint count. Never changes a result, only which worker solves the island.
///
/// # Safety
/// `h` is a live host pointer with a step begun; `i` below the island count.
#[no_mangle]
pub unsafe extern "C" fn rc_island_weight(h: *mut Host, i: u32) -> u32 {
    let isl = &begun(&mut *h).islands[i as usize];
    if isl.skipped {
        return 0;
    }
    (isl.node_world.len()
        + isl.beam_a.len()
        + isl.contact_node.len()
        + isl.beam_contact.len()
        + isl.craft_radius.len()
        + isl.joint_world.len()
        + isl.wheel_world.len()
        + 1) as u32
}

/// Solves begun island `i` here, in place.
///
/// # Safety
/// `h` is a live host pointer with a step begun; `i` below the island count.
#[no_mangle]
pub unsafe extern "C" fn rc_island_solve_local(h: *mut Host, i: u32) {
    let h = &mut *h;
    let max_speed = h.world.max_speed;
    let b = begun(h);
    let substeps = b.substeps;
    let isl = &mut b.islands[i as usize];
    if isl.skipped {
        return;
    }
    let out = crate::task::solve_prepared(isl, max_speed, substeps);
    h.outs[i as usize] = Some(out);
}

/// Packs begun island `i` as a task into the packet buffer and returns its length.
///
/// # Safety
/// `h` is a live host pointer with a step begun; `i` below the island count.
#[no_mangle]
pub unsafe extern "C" fn rc_island_pack(h: *mut Host, i: u32) -> u32 {
    let h = &mut *h;
    let max_speed = h.world.max_speed;
    let b = h.begun.as_ref().expect("no step begun (rc_step_begin)");
    crate::wire::pack_task(&b.islands[i as usize], max_speed, b.substeps, &mut h.packet);
    h.packet.bytes.len() as u32
}

/// The packet buffer's start (valid until the next call that packs).
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_packet_ptr(h: *mut Host) -> *const u8 {
    (*h).packet.bytes.as_ptr()
}

/// Saves the whole world (ABI 41, [`crate::save`]) and returns the save's length; the bytes are
/// read from [`rc_save_ptr`] until the next save or load. Returns 0 between [`rc_step_begin`] and
/// [`rc_step_finish`], where a world cannot be saved.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_save(h: *mut Host) -> u32 {
    let h = &mut *h;
    if h.begun.is_some() || !h.world.pressure.is_empty() {
        return 0;
    }
    h.save = h.world.save();
    h.save.len() as u32
}

/// The save buffer's start: the last save, or the last refusal's reason as UTF-8.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_save_ptr(h: *const Host) -> *const u8 {
    (*h).save.as_ptr()
}

/// Replaces the world with the save copied into the inbox ([`rc_inbox_reserve`]). Returns 0 when
/// it loaded; otherwise the world is unchanged and the return is the length of the reason, as
/// UTF-8 at [`rc_save_ptr`]. The loaded world keeps this host's thread count.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_load(h: *mut Host) -> u32 {
    let h = &mut *h;
    let got = if h.begun.is_some() {
        Err("a step is begun; finish it before loading".to_string())
    } else {
        World::load(&h.inbox)
    };
    match got {
        Ok(mut w) => {
            w.threads = h.world.threads;
            h.world = w;
            h.terrain_pending = None;
            h.ruin = None;
            0
        }
        Err(e) => {
            h.save = e.into_bytes();
            h.save.len() as u32
        }
    }
}

/// Sizes the inbox to `len` bytes and returns its start, for the host to copy a packet into.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_inbox_reserve(h: *mut Host, len: u32) -> *mut u8 {
    let h = &mut *h;
    h.inbox.clear();
    h.inbox.resize(len as usize, 0);
    h.inbox.as_mut_ptr()
}

/// Pool side: runs the task packet in the inbox and leaves the reply in the packet buffer.
/// Returns the reply's length, or 0 for a packet that cannot be read.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_task_run(h: *mut Host) -> u32 {
    let h = &mut *h;
    match crate::wire::run_task(&h.inbox, &mut h.packet) {
        Ok(()) => h.packet.bytes.len() as u32,
        Err(_) => 0,
    }
}

/// Simulation side: reads the reply in the inbox into begun island `i`. Returns 1, or 0 for a
/// reply that cannot be read (the step must then be abandoned: the host fails loudly).
///
/// # Safety
/// `h` is a live host pointer with a step begun; `i` below the island count.
#[no_mangle]
pub unsafe extern "C" fn rc_island_unpack(h: *mut Host, i: u32) -> u32 {
    let h = &mut *h;
    let inbox = std::mem::take(&mut h.inbox);
    let b = h.begun.as_mut().expect("no step begun (rc_step_begin)");
    let r = crate::wire::unpack_reply(&inbox, &mut b.islands[i as usize]);
    h.inbox = inbox;
    match r {
        Ok(out) => {
            h.outs[i as usize] = Some(out);
            1
        }
        Err(_) => 0,
    }
}

/// Finishes a begun step once every island is solved: stamp requests, then the merge in island
/// order and the rest of the step. Returns the largest substep count, as `rc_step` does. An
/// island without an output traps.
///
/// # Safety
/// `h` is a live host pointer with a step begun.
#[no_mangle]
pub unsafe extern "C" fn rc_step_finish(h: *mut Host) -> u32 {
    finish_local(&mut *h).0.max_substeps
}

fn finish_local(h: &mut Host) -> (crate::sim::StepStats, Vec<crate::island::Island>) {
    let b = h.begun.take().expect("no step begun (rc_step_begin)");
    let mut outs: Vec<crate::task::IslandOut> = std::mem::take(&mut h.outs)
        .into_iter()
        .map(|o| o.expect("an island of the step was not solved"))
        .collect();
    if let Some(ground) = h.world.ground().filter(|g| g.deforms()) {
        for (isl, out) in b.islands.iter().zip(outs.iter_mut()) {
            if out.solved {
                out.stamps = crate::task::stamp_requests(isl, &ground);
            }
        }
    }
    crate::sim::finish_with_buffers(&mut h.world, b, outs)
}

/// Abandons a begun step (after a pool worker failed). The world is left as `rc_step_begin`
/// left it, part way through a step, so the host must not step it again; it is for freeing.
///
/// # Safety
/// `h` is a live host pointer.
#[no_mangle]
pub unsafe extern "C" fn rc_step_abandon(h: *mut Host) {
    let h = &mut *h;
    h.begun = None;
    h.outs.clear();
}
