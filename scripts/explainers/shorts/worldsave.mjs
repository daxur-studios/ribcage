export default {
  audio: "world-save",
  page: "craft.html",
  out: ["artifacts","videos","world-save"],
  segments: [
    ["intro", "World save. A game needs to save a world in the middle of a wreck and load it later, exactly as it was. The craft page has Save world and Load world in its Recording menu. Two scenes."],
    ["crashsave", "Two rovers drive into each other at twenty five metres a second. Twenty steps in, while the fronts are crushing, save the world. The file holds every node, beam, contact and break."],
    ["crashrun", "Let the crash play on to step three hundred. Beams have broken, and the fronts have folded. Note the hash on the status line."],
    ["crashload", "Now load the save. The picture jumps back to step twenty, mid crash, with the same beams broken as when it was saved."],
    ["crashsame", "Run on to step three hundred again. The wreck folds the same way, and the run ends on the same hash, bit for bit."],
    ["mudsave", "Next, a rover driving through mud. The wheels dig ruts, so the ground itself has changed. Save the world partway through the drive."],
    ["mudrun", "Let it drive on and stop. Note the hash."],
    ["mudload", "Load the save. The rover is back where it was. The ruts are in the save too, since the ground is part of the world."],
    ["mudsame", "Drive on to the same step. Same hash, so the ground and the rover match bit for bit."],
    ["close", "Broken craft, folded fronts and dented ground all save and load, and a loaded world runs on exactly as the original would."],
  ],
};
