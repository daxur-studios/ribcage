//! Events out (layout rule 8): fixed-layout records appended in a fixed order and read by the
//! host after each step. Each island writes its own list during the solve; the lists are joined
//! in island order, and inside an island in ascending beam order. Later kinds (split,
//! wake, contact) are new constants, not new layouts.

use crate::real::Real;

/// A beam first reached its yield force; its rest length started to move.
pub const EVENT_YIELD: u32 = 1;
/// A beam's total strain passed its break value; it is now flagged broken.
pub const EVENT_BREAK: u32 = 2;

/// An island met a bad number (non-finite position or velocity) and was frozen. `index` is the
/// island's lowest movable node (a node, not a beam) and `value` is the substep number (1-based,
/// as a `Real`) at whose end the bad value was found.
pub const EVENT_FREEZE: u32 = 3;

/// A sleeping segment woke (phase 5.8). `index` is the segment; `value` is the reason, a
/// `sleep::WAKE_*` number as a `Real`.
pub const EVENT_WAKE: u32 = 4;
/// A segment went to sleep (phase 5.8). `index` is the segment; `value` is its last reading as a
/// fraction of yield.
pub const EVENT_SLEEP: u32 = 5;
/// The structure fell apart and a new vessel was split off (phase 5.10). `index` is the new
/// vessel's id; `value` is the id of the vessel it came from, as a `Real` (`u32::MAX` for a piece
/// made only of nodes added since the last check). The new vessel's segments follow at once, as
/// [`EVENT_VESSEL_SEGMENT`] records. One per new vessel, in order of each piece's lowest node.
pub const EVENT_SPLIT: u32 = 6;
/// One segment of the vessel just split off (phase 5.10): `index` is the segment; `value` is the
/// vessel's id as a `Real`. In ascending segment order, right after their [`EVENT_SPLIT`].
pub const EVENT_VESSEL_SEGMENT: u32 = 7;

/// A compartment opened (plan 007, phase 7.8): a beam along one of its hull triangles' edges
/// broke. `index` is the compartment; `value` is the area of its opening in m². One per
/// compartment, the step it opens, in ascending compartment order, after the island events.
pub const EVENT_COMPARTMENT_BREACHED: u32 = 8;

/// Two vessels began to touch (plan 008, phase 8.6): at least one craft pair between them was
/// listed by this step's contact search and none at the last search. `index` is the lower vessel
/// id; `value` is the higher, as a `Real`. One per vessel pair, in ascending `(lower, higher)`
/// order, after any wake events of the craft contact wake and before the island events.
pub const EVENT_CONTACT_BEGAN: u32 = 9;

/// A joint's lock reached its break torque and let go (ABI 27, plan 014, phase 14.1; see
/// [`crate::joint`]). `index` is the joint; `value` is its break torque in newton-metres. One per
/// broken lock, after its island's beam events, in ascending joint order. The joint is free from
/// the end of that step.
pub const EVENT_JOINT_BROKEN: u32 = 10;

/// An island parked (ABI 37, plan 020, phase 20.3; see [`crate::park`]). `index` is its lowest
/// movable node; `value` its movable node count. After the step's wake and sleep events of the
/// step start, in island order.
pub const EVENT_PARK: u32 = 11;

/// A parked island woke (ABI 37; see [`crate::park`]). `index` is its lowest movable node;
/// `value` the reason, a `sleep::WAKE_*` or [`crate::park::WAKE_COMMAND`].
pub const EVENT_UNPARK: u32 = 12;

/// Two craft hit, or a craft hit the ground (ABI 40, plan 024, phase 24.1; see [`crate::hooks`]).
/// `index` is the row in this step's impact table (`rc_impacts_ptr`, [`crate::hooks::Impact`]);
/// `value` is its summed normal impulse, N·s. After the island events (each island's rows in
/// ascending `(vessel_a, vessel_b)` order, islands in order) and before the group breaks.
pub const EVENT_IMPACT: u32 = 13;

/// Nodes of a vessel went into or out of the water fast (ABI 40; see [`crate::hooks`]). `index`
/// is the row in this step's splash table (`rc_splashes_ptr`, [`crate::hooks::Splash`]); `value`
/// is the fastest crossing's speed through the surface, m/s, positive entering and negative
/// leaving. Right after the impacts, in ascending `(vessel, entering first)` order.
pub const EVENT_SPLASH: u32 = 14;

/// Two vessels stopped touching (ABI 40, plan 024, phase 24.1): a vessel pair listed at the last
/// search has no craft pair at this one (or a teleport moved one of them away). `index` is the
/// lower vessel id; `value` the higher. Ascending, just before this step's [`EVENT_CONTACT_BEGAN`]
/// events; a teleport's come at the step's start with its other events.
pub const EVENT_CONTACT_ENDED: u32 = 15;

/// An engine ran out of fuel (ABI 43, plan 021, phase 21.1; see [`crate::fuel::drain`]).
pub const EVENT_FLAMEOUT: u32 = 16;
/// A decoupler fired (ABI 45, plan 021, phase 21.3; see [`crate::stage`]): `index` is its break
/// group, `value` the push impulse in newton-seconds. At the start of the step after the command,
/// before that step's other events.
pub const EVENT_STAGED: u32 = 17;
/// A blast went off (ABI 51, plan 022, phases 22.1 and 22.2b; see [`crate::blast`]): `index` is
/// its front's row in the step's blast list (`rc_blast_ptr`: centre, yield, radius, vessel, nodes
/// reached and impulse given so far, the front's radius and time), `value` the yield in kilograms
/// of TNT. Once per blast, at the start of the step after the command, before that step's other
/// events; the front's row stays in the list each step until it has passed (ABI 56).
pub const EVENT_EXPLOSION: u32 = 18;

/// A character fell (plan 028, phase 28.0; see [`crate::character`]): its assist sat at a cap for
/// twelve steps in a row or its tilt passed its limit. `index` is the character, `value` its tilt
/// in radians. Once per fall.
pub const EVENT_CHARACTER_FELL: u32 = 19;

/// A character stood up again (ABI 45, plan 028, phase 28.1): a get-up ended with the torso
/// within five degrees of upright. `index` is the character, `value` its tilt in radians. Once
/// per fall; a get-up that fails and starts over sends none.
pub const EVENT_CHARACTER_STOOD: u32 = 20;

/// A leg of a walking character touched down (ABI 46, plan 028, phase 28.2): its place in the
/// gait cycle passed from swing to stance. `index` is the character, `value` the leg number (the
/// order the legs were added in). Left and right alternate by the legs' offsets in the cycle.
pub const EVENT_FOOTSTEP: u32 = 21;

/// A character told to move has made no headway (ABI 46, plan 028, phase 28.2): over two seconds
/// it covered less than a quarter of the distance its speed asks for. `index` is the character,
/// `value` the distance covered, metres. Sent once; it sends none again until it has moved as
/// asked and then stuck again.
pub const EVENT_CHARACTER_STUCK: u32 = 22;

/// A hinge was hurt (ABI 50, plan 028, phase 28.5): the pin load it carried in one step passed its
/// hurt threshold, or its character landed hard. `index` is the joint, `value` the pin force in
/// newtons, or the landing speed in metres per second for a hurt landing. Sent once per joint.
pub const EVENT_JOINT_HURT: u32 = 23;

/// A limb tore off (ABI 50): a joint that can be hurt had its pin break. Sent with
/// `EVENT_JOINT_BROKEN` for the same joint; `index` is the joint, `value` the pin force limit.
pub const EVENT_LIMB_LOST: u32 = 24;

/// A character landed hard (ABI 50): after falling at least its landing speed, its torso lost over
/// half of its downward speed in one step. `index` is the character, `value` the speed it landed at,
/// metres per second. One per fall.
pub const EVENT_HARD_LANDING: u32 = 25;

/// A character took its seat in a rover (ABI 50, plan 028, phase 28.6). `index` is the character,
/// `value` the seat node.
pub const EVENT_SEATED: u32 = 26;

/// A character left its seat, thrown out by an impact or by command (ABI 50). `index` is the
/// character, `value` its speed just after, metres per second.
pub const EVENT_EJECTED: u32 = 27;

/// A chute was told to open (ABI 52, plan 023, phase 23.4; see [`crate::chute`]). `index` is the
/// chute, `value` the fraction it opens to. Sent with the step after the command.
pub const EVENT_CHUTE_DEPLOYED: u32 = 28;

/// The ground patch changed this step (ABI 53, plan 030, phase 30.1): sent once per step in which
/// any patch vertex moved, only on a world where a surface load has ever been sent. `index` is the
/// rows in the step's erosion table and `value` the mass removed, kg (both 0 until erosion, phase
/// 30.2). After the island events, the impacts and the splashes. `rc_ground_changed` gives the
/// vertices' rectangle.
pub const EVENT_GROUND_CHANGED: u32 = 29;

/// An explosive tank ruptured (ABI 58, plan 022, phase 22.3; see [`crate::explode`]): it lost its
/// fuel and every one of its own beams, each with its own [`EVENT_BREAK`]. `index` is the tank,
/// `value` the yield of the blast it made, kg of TNT, or 0 for a burst. Sent at the start of the
/// step it acts in, before that step's [`EVENT_EXPLOSION`] for its front.
pub const EVENT_TANK_RUPTURED: u32 = 30;
/// Heat melted a beam (plan 035, phase 35.2). `index` is the beam, `value` its hotter end in K. Its
/// own [`EVENT_BREAK`] follows at once, so a host that only reads breaks misses nothing.
pub const EVENT_MELTED: u32 = 31;
/// A tank tagged for fire began to leak (ABI 64, plan 035, phase 35.2b; see [`crate::fire`]).
/// `index` is the tank, `value` the speed of the hit that opened it, m/s, or 0 for a torn beam or a
/// command.
pub const EVENT_TANK_LEAK: u32 = 32;
/// A leaking tank caught fire. `index` is the tank, `value` its hottest wall in K.
pub const EVENT_TANK_LIT: u32 = 33;
/// A tank's fire went out. `index` is the tank, `value` the fuel it still holds, kg.
pub const EVENT_TANK_FIRE_OUT: u32 = 34;
/// A command took a whole vessel out of the world (ABI 65, plan 038, phase 38.3; see
/// [`crate::retire`]). `index` is the vessel's id, which is not used again, `value` how many nodes
/// went.
pub const EVENT_VESSEL_RETIRED: u32 = 35;

/// One event. `index` is a world index (a beam for yield and break, a node for freeze), never a
/// packed one.
/// `step` is the world's step count after the step that produced the event. `value` is the
/// beam's total strain `(length - rest0) / rest0` at the end of that step, for a yield and a
/// break alike. A freeze event's `value` is the substep number instead.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Event {
    pub kind: u32,
    pub index: u32,
    pub step: u64,
    pub value: Real,
}

const _: () = assert!(std::mem::size_of::<Event>() == 24);
