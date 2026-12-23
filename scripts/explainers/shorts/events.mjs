export default {
  audio: "events",
  page: "events.html",
  out: ["artifacts","videos","events"],
  segments: [
    ["intro", "The Events page. The core reports what happens in every step: beams yielding and breaking, crashes, splashes. A game reads them as events. Here a ram is about to hit a tower. The log is empty, and sound is off."],
    ["play", "Play. Each ring is an event, and each row in the log is one: the step, the kind, how big, which vessels, and where. Beams break first, then the ram and the tower hit each other, and the crash fills the log in a few seconds."],
    ["filter", "Filters. Switch off yield and break, and only the impacts are left. Then ask for a minimum size of one thousand, and the small touches drop out of the list."],
    ["vessel", "Or follow one vessel. Pick one vessel, and the log keeps only what touched it, while everything else fades in the picture."],
    ["sound", "Sound starts off, because a browser needs a click first. Turn it on, and the same crash plays again with generated thuds, snaps and sparks, louder for bigger events. The sound only listens. It never touches the simulation."],
    ["twice", "Now the check that matters. Replay the crash twice from scratch. Both runs give the same events, byte for byte, with the same digest, and that digest equals the one the native test holds."],
    ["close", "Same crash, same events, every time. That is what lets a game hang sound, damage and effects on them."],
  ],
};
