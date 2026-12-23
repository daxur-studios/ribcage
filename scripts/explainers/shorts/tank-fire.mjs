// Plan 035, 35.2b: the Heat page's Burning tank scene, played live. Numbers are Node runs of 2026-12-19.
export default {
  audio: "tank-fire",
  page: "heat.html",
  frameMin: 0.01,
  segments: [
    ["start", "Any craft can now have a tank fire. These two rockets are the same, and both have a leaking tank. On the left the leak is burning. On the right it never lit."],
    ["weak", "The flame heats the beams around it, and hot beams get weak. After about eleven seconds they can't carry the top of the rocket, and it breaks off and falls."],
    ["down", "The rocket broke in two, and the tank has not exploded. It still has most of its fuel, so it keeps burning in the wreck. The twin has lost fuel too, but it stands."],
    ["burst", "Fuel soaks up heat and protects the tank for a while. But if the wall gets hot enough, the tank bursts. Here that takes nearly a minute."],
    ["saved", "This is a lander with the same leak. After thirty seconds the fire is put out. The metal cools down, and the lander survives."],
    ["lost", "This time nobody puts it out. The tank walls soften, and after about eighty five seconds the tank bursts and the lander drops."],
    ["close", "You can change the leak while it burns. The flames are drawn on top. The heat, the weakening and the break are simulated. Fire does not spread from tank to tank yet."],
  ],
};
