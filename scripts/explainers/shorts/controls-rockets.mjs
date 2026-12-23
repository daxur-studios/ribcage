// Plan 023, phase 23.9: two control-parts videos (the recorder caps one at 120 s), one recipe
// (`controls.demo.mjs`) picks the scenes by the name in `SHORT`.
export default {
  audio: "controls-rockets",
  recipe: "controls",
  page: "craft.html",
  out: ["artifacts","videos","controls","rockets"],
  segments: [
    ["gimbal", "Plan twenty three: control parts, on the craft page. Gimbal hold, in the Rockets group. The tall rocket lifts off in a fifteen metre a second side wind, and the gimbal controller swings the engine to hold it upright."],
    ["gimbaloff", "Six seconds in, the page ends on the same hash as its recording. Now press Gimbal off. The engine centres, and the wind starts to tip the rocket."],
    ["rcs", "The new Control group. RCS turn: the hopper with four RCS blocks, in empty space. Short pulses turn it ninety degrees, and opposite pulses stop it."],
    ["rcsturn", "Six seconds in, it has turned and stopped. Press Turn minus ninety, and the controller brings it back the other way."],
    ["gridfin", "Grid fin steering, in the Rockets group. A booster dropped from fifteen hundred metres steers on four grid fins for a point forty metres aside. One shortcut: the booster has its legs off, so it does not land, it hits."],
  ],
};
