// Plan 035 small tank fire. Numbers are the exporter's (core/examples/fire_frames.rs), read 2026-12-19.
export default {
  audio: "fire",
  frameMin: 0.01,
  segments: [
    ["drop", "Here are three copies of one craft, about to land too hard. Nothing explodes. But each one cracks the fuel tank in its belly, and the leaking fuel catches fire."],
    ["small", "The left craft has only three kilograms of fuel. After fifty seconds its fire runs dry, and the craft is still standing."],
    ["back", "The other two have twelve kilograms, so they keep burning. The frame above the flames gets hot and weak. At sixty five seconds, both backs break, and the heavy ends come down."],
    ["burst", "The right hand tank is a weaker one, set to burst at a lower temperature. At ninety seconds its wall gets too hot, and it bursts."],
    ["split", "The middle tank never bursts. Its fire slowly eats through the beams that are left, until, after about two and a half minutes, the folded half breaks off completely."],
    ["close", "One hard landing, three different endings. Splitting in two is still rare. Most of the craft we tried folded and stayed in one piece."],
  ],
};
