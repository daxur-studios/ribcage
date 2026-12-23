export default {
  audio: "self-collision",
  page: "craft.html",
  segments: [
    ["intro", "Plan sixteen: the parts of one craft now collide with each other once the craft is damaged. Two scenes, each shown with self-collision off, then on."],
    ["legoff", "A hopper leg cut down to one beam at a hard landing. Self-collision off: nothing stops the leg passing into the hull, and the status line shows zero self pairs. Core step time is on the status line."],
    ["legon", "The same landing with self-collision on. Self pairs now hold the leg outside the hull, with forty three active nodes, and the status line shows what the extra work costs per step."],
    ["wingoff", "A soft crash landing that breaks one wing root spar. Off, nothing stops the wing folding into the fuselage. Zero self pairs."],
    ["wingon", "On, the wing stops on the fuselage. Two self pairs, and the step time is on the status line."],
    ["close", "This ran at sixty hertz. At the thirty hertz stand in, the leg still stays outside, and the wing needs a looser bound. On the hopper and rover scene the cost is five to nineteen percent, and one cut part per craft costs sixty to a hundred and thirty percent. Both miss their budgets."],
  ],
};
