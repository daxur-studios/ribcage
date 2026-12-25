export default {
  audio: 'agent-bench',
  page: 'agent-bench.html',
  out: ['artifacts', 'videos', 'agent-bench'],
  segments: [
    ['intro', 'This is an AI agent designing a lander inside RibCage, with no access to the physics source code. Attempt one drops the stock four thousand six hundred kilogram hopper at five metres a second onto rough terrain. Thirty seven beams snap and it tips onto its side.'],
    ['preflight', 'Instead of raw coordinates, RibCage returns a compact Markdown report naming each broken part. On attempts two and three, pre-flight catches invalid leg geometry and an over-budget engine before spending a single physics tick.'],
    ['attempt4', 'By attempt four, the agent has trimmed mass to two thousand eight hundred seventy kilograms and switched the engine to aluminium. The craft validates and drops, but the softer legs bottom out on rough terrain and snap twenty two beams.'],
    ['attempt5', 'Reading that strain report, the agent lowers the centre of mass and matches leg stiffness to the impact energy. Attempt five lands cleanly on rough terrain. The crush bays yield in magenta to absorb the shock, zero beams break, and it settles under two degrees of tilt.'],
    ['outro', 'Five turns from crash to clean pass, driven purely by part-attributed telemetry and deterministic physics.'],
  ],
};
