// Purpose: one command per explainer short: narrate (local Kokoro, as AGENTS.md asks), make sure the
// page is built into dist/, then record and render with stop-motion-ui.
// Value: an explainer of headless work is re-runnable from the repo like any other scenario, while
// the clip itself stays local in artifacts/.
// Usage: node scripts/explainers/run.mjs <threads|probe|catch|catchram|selfcollision|roundplanets|debugview|events|worldsave|characters-assist|characters-walking|characters-injury|characters-eyes> [--no-voice] [--skip-build]
// Env: STOP_MOTION_CLI (the stop-motion-ui bin) and STOP_MOTION_LIB (its lib/index.mjs) when the
// package is not installed in this repo; local paths stay in the environment, never in the repo.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [name, ...flags] = process.argv.slice(2);
const noVoice = flags.includes('--no-voice');
const skipBuild = flags.includes('--skip-build');

/** The words spoken in each phase; the recipe holds the same beat order and the pages hold the art. */
const SHORTS = {
  selfcollision: {
    audio: 'self-collision',
    page: 'craft.html',
    segments: [
      ['intro', 'Plan sixteen: the parts of one craft now collide with each other once the craft is damaged. Two scenes, each shown with self-collision off, then on.'],
      ['legoff', 'A hopper leg cut down to one beam at a hard landing. Self-collision off: nothing stops the leg passing into the hull, and the status line shows zero self pairs. Core step time is on the status line.'],
      ['legon', 'The same landing with self-collision on. Self pairs now hold the leg outside the hull, with forty three active nodes, and the status line shows what the extra work costs per step.'],
      ['wingoff', 'A soft crash landing that breaks one wing root spar. Off, nothing stops the wing folding into the fuselage. Zero self pairs.'],
      ['wingon', 'On, the wing stops on the fuselage. Two self pairs, and the step time is on the status line.'],
      ['close', 'This ran at sixty hertz. At the thirty hertz stand in, the leg still stays outside, and the wing needs a looser bound. On the hopper and rover scene the cost is five to nineteen percent, and one cut part per craft costs sixty to a hundred and thirty percent. Both miss their budgets.'],
    ],
  },
  threads: {
    audio: 'threads',
    segments: [
      ['intro', 'Sixteen hoppers land on sand. Each one is its own island, so each one can be solved on its own.'],
      ['step', 'One step packs each island into bytes, solves it anywhere, and merges the answers back in one fixed order.'],
      ['lanes', 'Run it on one lane, two, four or eight. The islands move between lanes. The numbers do not.'],
      ['hash', 'Six hundred steps later, every run ends on the same hash. Reversed, shuffled, natively or in the browser.'],
      ['close', 'Same bits, every thread count. That is what lets the game use every core without ever changing the outcome.'],
    ],
  },
  probe: {
    audio: 'probe',
    segments: [
      ['intro', 'Can anything get through? A probe the width of the gap rule limit, fired at real parts.'],
      ['shot', 'At twenty metres a second it meets the tank face, and the contact stops it. It never passes inside.'],
      ['aims', 'Face centre, edge, node. Three parts, nine aims. Nothing gets in.'],
      ['speeds', 'Then faster. Three hundred. Eight hundred. Fifteen hundred. The movement clamp catches it, and it still stays outside.'],
      ['close', 'Ninety-nine shots. None got in. No triangle tests were needed.'],
    ],
  },
  catchram: {
    audio: 'catch-ram',
    segments: [
      ['intro', 'A second booster, flung at the catch tower. Both are live beams that can bend, yield and break, no rigid stand ins. One shortcut: the rammer is launched by a one step force impulse from a pinned start. And the tower carries opt in surface flags, so contact works.'],
      ['slow', 'First, a one and a half tonne booster at five metres a second, mid height, into the stock tower. It bounces off. In this run nothing yields. Colour is strain: grey, then amber, then red at yield.'],
      ['crush', 'Now sixty metres a second. The rammer tank is the weak part, and it crumples: thirty nine members yield, forty break. The tower does not yield at all, and stands.'],
      ['break', 'Full scale. A two hundred tonne booster at thirty metres a second, hitting at twenty metres. Now the tower gives: thirty members yield, four break. The rammer tank yields thirty three, and breaks none.'],
      ['caught', 'The same hit, with a second two hundred tonne booster already caught on the arms. The tower yields thirty one members, each arm five. The caught booster yields thirty, breaks sixteen, and ends on the ground. Reported, not tuned.'],
      ['fall', 'Sixty metres a second, full scale, tower alone. Fifty four tower members yield, sixteen break, and the tower falls. Its head comes down more than fifteen metres.'],
      ['close', 'Slow is a bounce. Fast crushes a stock rammer first. At full scale the tower gives before the rammer. Not shown: a real flight, since the launch is an impulse, and anything beyond the seconds after impact.'],
    ],
  },
  catch: {
    audio: 'catch',
    segments: [
      ['intro', 'A launch tower, rebuilt as a live steel lattice pinned at its base. Two hinged arms. And a booster that is a thin-walled tank. Everything can bend, yield and break.'],
      ['stock', 'First the stock case. A one and a half tonne booster is dropped between the arms. They close and lock. Sixty seconds later nothing has yielded, and the tower head has moved seven centimetres.'],
      ['full', 'Now full scale. A two hundred tonne, twenty seven metre booster. The arms bend where you can see it, and the tower head moves one point six metres, but it holds. The steel peaks just under yield.'],
      ['over', 'Overload. A fifteen tonne tank, dropped six metres. The tank is the weak part. A hundred and twenty seven of its members yield, eighty seven break, and it crushes. The tower and arms are untouched.'],
      ['shove', 'Last, the tower itself. A twenty four meganewton shove, high up. The lowest bays buckle. Over twenty members yield, two break, and the head swings nearly ten metres.'],
      ['close', 'Live steel, live arms, a crushable tank. The catch holds, and the failures are real. The same hash on one, two or eight threads.'],
    ],
  },
};

SHORTS.roundplanets = {
  audio: 'round-planets',
  page: 'planet.html',
  out: ['artifacts', 'videos', 'round-planets'],
  segments: [
    ['north', 'A tiny planet, two hundred and fifty metres across. Its gravity comes from the core, toward the centre, never from the host. This is the north pole: a craft on legs settles, and the label turns to parked.'],
    ['south', 'The south pole is the same, upside down from here. Down is always toward the centre of the planet.'],
    ['equator', 'Four more craft rest on the equator: a rover, a catch tower, a stack and a tank. Each parks once it is still, and the tower keeps its four static nodes.'],
    ['knock', 'Now a knock. One push on the rover, and only the rover wakes. The other five stay parked. Then it settles, and parks again.'],
    ['lap', 'The rover drives once round the planet. Its wheels cut ruts into the fine patch, which follows it across the seams of the cube sphere.'],
    ['hop', 'A hopper leaps toward the far side and lands there, still falling toward the centre of the planet.'],
    ['raft', 'And a raft on a round sea, wrapped around a hundred metre planet. It settles and parks. The hash on the page is the hash Node gets for the same scene.'],
  ],
};

SHORTS.debugview = {
  audio: 'debug-view',
  page: 'debug.html',
  out: ['artifacts', 'videos', 'debug-view'],
  segments: [
    ['intro', 'The Debug page. Pick a scene, then switch on what you want drawn over it. Everything here is read from the core, and drawing it never changes the simulation. A hopper is landing, with nothing drawn yet.'],
    ['hopper', 'Colliders first: the green shapes the core collides with. Then contacts in red, where the legs meet the ground as they take the landing.'],
    ['headon', 'Two craft meet head on. Contacts show craft against craft, and joints show the hinges and arms that hold each one together as they crush.'],
    ['rover', 'A rover on soft sand. The ground patch shows the part of the ground the core is using. Contacts show the wheels, and forces show what pushes on each node.'],
    ['raft', 'A raft on a wavy sea. Forces show the water pushing up on the hull, and gravity shows which way is down.'],
    ['planet', 'Six craft on a tiny planet. Sleep shows which nodes are parked and which are awake, gravity points to the centre, and islands group the nodes that move together.'],
    ['close', 'All is one click, none is another. The hash on the page matches Node for the same scene with every category on, so the drawing is only a view.'],
  ],
};

SHORTS.events = {
  audio: 'events',
  page: 'events.html',
  out: ['artifacts', 'videos', 'events'],
  segments: [
    ['intro', 'The Events page. The core reports what happens in every step: beams yielding and breaking, crashes, splashes. A game reads them as events. Here a ram is about to hit a tower. The log is empty, and sound is off.'],
    ['play', 'Play. Each ring is an event, and each row in the log is one: the step, the kind, how big, which vessels, and where. Beams break first, then the ram and the tower hit each other, and the crash fills the log in a few seconds.'],
    ['filter', 'Filters. Switch off yield and break, and only the impacts are left. Then ask for a minimum size of one thousand, and the small touches drop out of the list.'],
    ['vessel', 'Or follow one vessel. Pick one vessel, and the log keeps only what touched it, while everything else fades in the picture.'],
    ['sound', 'Sound starts off, because a browser needs a click first. Turn it on, and the same crash plays again with generated thuds, snaps and sparks, louder for bigger events. The sound only listens. It never touches the simulation.'],
    ['twice', 'Now the check that matters. Replay the crash twice from scratch. Both runs give the same events, byte for byte, with the same digest, and that digest equals the one the native test holds.'],
    ['close', 'Same crash, same events, every time. That is what lets a game hang sound, damage and effects on them.'],
  ],
};

SHORTS.worldsave = {
  audio: 'world-save',
  page: 'craft.html',
  out: ['artifacts', 'videos', 'world-save'],
  segments: [
    ['intro', 'World save. A game needs to save a world in the middle of a wreck and load it later, exactly as it was. The craft page has Save world and Load world in its Recording menu. Two scenes.'],
    ['crashsave', 'Two rovers drive into each other at twenty five metres a second. Twenty steps in, while the fronts are crushing, save the world. The file holds every node, beam, contact and break.'],
    ['crashrun', 'Let the crash play on to step three hundred. Beams have broken, and the fronts have folded. Note the hash on the status line.'],
    ['crashload', 'Now load the save. The picture jumps back to step twenty, mid crash, with the same beams broken as when it was saved.'],
    ['crashsame', 'Run on to step three hundred again. The wreck folds the same way, and the run ends on the same hash, bit for bit.'],
    ['mudsave', 'Next, a rover driving through mud. The wheels dig ruts, so the ground itself has changed. Save the world partway through the drive.'],
    ['mudrun', 'Let it drive on and stop. Note the hash.'],
    ['mudload', 'Load the save. The rover is back where it was. The ruts are in the save too, since the ground is part of the world.'],
    ['mudsame', 'Drive on to the same step. Same hash, so the ground and the rover match bit for bit.'],
    ['close', 'Broken craft, folded fronts and dented ground all save and load, and a loaded world runs on exactly as the original would.'],
  ],
};

// Plan 028, phase 28.10: four Characters videos, one recipe (`characters.demo.mjs`) picks the beats
// by the name in the `SHORT` environment variable.
for (const [name, segments] of Object.entries({
  'characters-assist': [
    ['stand', 'A human, a robot and a cat, live in the physics core. Each one is rigid parts on hinges, held up by motors.'],
    ['getup', 'Knock them down. Each one falls, then gets back up by itself.'],
    ['ragdoll', 'Now turn the assist down to nothing. The motors give up, and they drop like rag dolls.'],
    ['back', 'Turn the assist back up, and they climb to their feet again.'],
  ],
  'characters-walking': [
    ['flat', 'Walking on flat ground, and turning. The feet are placed by the controller, and everything else follows from the physics.'],
    ['slope', 'A fifteen degree slope, with the same controller.'],
    ['rocks', 'A field of rocks. They can stumble, and the counters show it.'],
    ['crowd', 'Fifty of them at once. They stand, walk for three seconds, stop, and park, so the core stops spending time on them.'],
  ],
  'characters-injury': [
    ['drop', 'A drop. The human and the robot fall three metres, the cat eight. The human hurts both legs. The robot keeps its legs, and the cat is unhurt.'],
    ['crash', 'A crash. A two hundred kilogram block hits each of them. Joints are hurt, and the robot loses an arm at the hinge.'],
    ['rover', 'A robot riding a rover into a wall. The seat lets go, and they are thrown out.'],
    ['hash', 'Each of these scripted scenes ends on the same hash in the page as it does under Node.'],
  ],
  'characters-eyes': [
    ['close', 'Googly eyes. Standing still, they look straight ahead, and movement jiggles them. The page draws them; the core never reads them.'],
    ['knock', 'Knock them down, and the pupils swing with the fall.'],
    ['toss', 'Toss the cat, and watch its eyes.'],
    ['off', 'They can be switched off.'],
  ],
})) {
  SHORTS[name] = { audio: name, recipe: 'characters', page: 'characters.html', out: ['artifacts', 'videos', 'characters', name.slice('characters-'.length)], segments };
}

const short = SHORTS[name];
if (!short) {
  console.error(`usage: node scripts/explainers/run.mjs <${Object.keys(SHORTS).join('|')}> [--no-voice] [--skip-build]`);
  process.exit(2);
}

const outDir = short.out ? join(root, ...short.out) : join(root, 'artifacts', 'videos', 'explainers', short.audio);
const audioDir = join(outDir, 'audio');
mkdirSync(audioDir, { recursive: true });

if (!noVoice) {
  // Windows resolves `daxur` through a .cmd shim, which Node only runs with a shell; quote each
  // argument ourselves so narration text with spaces survives.
  const win = process.platform === 'win32';
  const daxur = win ? 'daxur.cmd' : 'daxur';
  const q = s => `"${String(s).replace(/"/g, '""')}"`;
  for (const [id, text] of short.segments) {
    const wav = join(audioDir, `${id}.wav`);
    if (existsSync(wav) && statSync(wav).size > 20_000) { console.log(`voice: ${id}.wav (kept)`); continue; }
    const args = ['tts', '--engine', 'kokoro', '--voice', 'af_heart', '--out', wav, text];
    const r = spawnSync(daxur, win ? args.map(q) : args, { stdio: 'inherit', shell: win });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`daxur tts failed for ${id} (status ${r.status})`);
    if (!existsSync(wav) || statSync(wav).size <= 20_000) throw new Error(`narration ${id} is empty or too short: ${wav}`);
    console.log(`voice: ${id}.wav`);
  }
}

const page = short.page ? join(root, 'dist', 'web', short.page) : join(root, 'dist', 'web', 'explainers', `${short.audio}.html`);
if (!existsSync(page) && !skipBuild) {
  if (!existsSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))) {
    throw new Error('beam_core.wasm is missing: run `pnpm build:wasm` (or `pnpm build:web`) first');
  }
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'build-web.mjs')], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) throw new Error('build-web failed');
}
if (!existsSync(page)) throw new Error(`${page} is missing: run \`node scripts/build-web.mjs\` first`);

const recipe = join(root, 'scripts', 'explainers', `${short.recipe ?? short.audio}.demo.mjs`);
const cli = process.env.STOP_MOTION_CLI;
const cmd = cli ? [process.execPath, resolve(cli)] : ['npx', '--no-install', 'stop-motion-ui'];
if (!cli) console.log('STOP_MOTION_CLI is not set; trying `npx --no-install stop-motion-ui`');

const args = [...cmd.slice(1), 'run', recipe, '--out', outDir, '--fps', '30', '--timeout-ms', '900000', '--json'];
const r = spawnSync(cmd[0], args, { cwd: root, stdio: 'inherit', env: { ...process.env, SHORT: name } });
if (r.error) throw r.error;
if (r.status !== 0) throw new Error(`stop-motion-ui failed (status ${r.status})`);
// The newest run is the one just recorded: check no segment shows an empty scene before anyone watches it.
const runs = readdirSync(outDir).filter((d) => d.startsWith('run-')).map((d) => join(outDir, d)).filter((d) => existsSync(join(d, 'demo.mp4')));
const latest = runs.sort((a, b) => statSync(join(b, 'demo.mp4')).mtimeMs - statSync(join(a, 'demo.mp4')).mtimeMs)[0];
if (!latest) throw new Error(`no demo.mp4 under ${outDir}`);
console.log(`clip: ${join(latest, 'demo.mp4')}`);
const frames = spawnSync(process.execPath, [join(root, 'scripts', 'check-video-frames.mjs'), latest], { cwd: root, stdio: 'inherit' });
if (frames.status !== 0) throw new Error(`the clip has an empty segment (scripts/check-video-frames.mjs ${latest})`);
