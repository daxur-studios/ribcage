// Purpose: one command per explainer short: narrate (local Kokoro, as AGENTS.md asks), make sure the
// page is built into dist/, then record and render with stop-motion-ui.
// Value: an explainer of headless work is re-runnable from the repo like any other scenario, while
// the clip itself stays local in artifacts/.
// Usage: node scripts/explainers/run.mjs <threads|probe|catch|catchram|heat|heat-craft|tank-fire|fire|blast|blastbare|selfcollision|roundplanets|debugview|events|worldsave|rockets|controls-rockets|controls-surfaces|warp|leftovers|stability|surface|characters-assist|characters-walking|characters-injury|characters-eyes|explosions|helicopters|tower|megabridge|megadome|arcology|air-streams|planet-coast> [--no-voice] [--skip-build]
// Env: STOP_MOTION_CLI (the stop-motion-ui bin) and STOP_MOTION_LIB (its lib/index.mjs) when the
// package is not installed in this repo; local paths stay in the environment, never in the repo.
import { runExplainer } from './stages.mjs';

const [name, ...flags] = process.argv.slice(2);

/** The words spoken in each phase; the recipe holds the same beat order and the pages hold the art. */
export const SHORTS = {
  rubble: {
    audio:'rubble', page:'rubble.html', out:['artifacts','videos','rubble'],
    segments:[
      ['field','Over nine hundred loose rocks and crates. Each one can move and break. Right now they are all asleep, so they cost very little.'],
      ['drive','Drive in, and only what the rover touches wakes up. Orange means awake. Once a piece stops moving, it goes back to sleep.'],
      ['crash','Now two rovers meet head on. The crates between them smash, and the broken pieces count as wreckage.'],
      ['blast','A blast is the hard case. It wakes hundreds of pieces at once. This film plays at full speed, but the live page slows down here until they settle.'],
      ['clear','What happens to wreckage is up to the game. Keep it forever, fade it out, clear it when things get busy, or, like this, keep only the newest few.'],
    ],
  },
  'rubble-blast': {
    audio:'rubble-blast', page:'rubble.html', out:['artifacts','videos','rubble-blast'],
    segments:[
      ['field','The same field twice, about to get the same blast. Old rules on the left, new rules on the right. Orange means awake, and costing time.'],
      ['blast','This is slowed down four times. On the left, the blast wakes hundreds of rocks, even ones it only nudges by a few millimetres. On the right, those stay asleep.'],
      ['settle','Rocks that stop moving now go back to sleep after a quarter of a second, instead of a full second.'],
      ['result','In our browser timing scene, the four seconds after a blast dropped from about twenty milliseconds a step to twelve. The worst step got shorter too, but it is still longer than one frame.'],
      ['games','Each game can turn this on and choose its own limits. Ships and buildings keep the old rules.'],
    ],
  },
  'rubble-slowmo': {
    audio:'rubble-slowmo', page:'rubble.html', out:['artifacts','videos','rubble-slowmo'],
    segments:[
      ['intro','When a crash costs more than the computer can keep up with, today the picture stutters. On the right, automatic slow motion.'],
      ['crash','Two rovers, head on. The left freezes and jumps. The right eases down to about half speed, stays smooth, then comes back.'],
      ['again','The same crash again, with both sides played at half speed, so every frame of the screen can be seen.'],
      ['same','Both sides run exactly the same steps, so the wreckage ends up the same. Only the pace you see is different.'],
    ],
  },
  wreckage: {
    audio:'wreckage', page:'colony.html', out:['artifacts','videos','wreckage'],
    segments:[
      ['before','This is how the crash used to end. The pieces fell straight through each other, and left a flat mat with hard edges.'],
      ['crash','Now the hull lands on itself. With the dust and plating hidden, you can see the upper beams come down on the wreckage underneath.'],
      ['settle','Pieces that stop moving leave the physics and become ground, with the same mass. So the crash gets cheaper as it settles, instead of staying expensive.'],
      ['ground','From the ground, the edge is now a bank of rubble. Anything that lands later lands on top of it.'],
      ['end','The rubble heights are real ground. The small lumps, loose plates and dust are only drawn.'],
    ],
  },
  'planet-coast': {
    audio:'planet-coast', page:'planet.html', out:['artifacts','videos','planet-coast'],
    segments:[
      ['launch','This hopper climbs off a tiny planet with its engine at full. It starts fully simulated, in orange. Once the load holds steady it rests: green and rigid.'],
      ['rest','Engine off. It goes on resting, and the solver does four passes a step instead of nineteen.'],
      ['coast','Now the coast runs four times faster. In an earlier browser timing, a resting hopper cost eighteen times less per step.'],
      ['burn','The landing burn wakes it. While the thrust holds steady it can rest again briefly. It touches down at two metres a second, with nothing broken.'],
      ['hit','Same climb, but no landing burn. It stays resting all the way down, and wakes the moment it touches.'],
      ['end','Then it breaks like any other crash. A touch, or a change of thrust, wakes it.'],
    ],
  },
  tower: {
    audio:'tower', page:'tower.html', out:['artifacts','videos','tower'],
    segments:[
      ['standing','This skyscraper is one point six kilometres tall. About two hundred and fifty real joints hold it up. It breaks and settles with the same code as the space colony.'],
      ['side','I cut the columns on three sides of the bottom storey. Nothing else is scripted. It leans, buckles, and comes down.'],
      ['settle','What falls and stops becomes rubble ground, as before. What is still standing stays live.'],
      ['base','Start again, and cut the whole base instead. It drops into itself and falls a different way.'],
      ['end','The glass, loose panes and dust are only drawn. The beams and the rubble heights are real.'],
    ],
  },
  arcology: {
    audio:'arcology', page:'arcology.html', out:['artifacts','videos','arcology'],
    segments:[
      ['standing','This is an arcology, a city in one building, six hundred and forty metres high. It uses the same crash code as the tower, the bridge and the dome.'],
      ['storey','First, demolition charges cut every column of one low storey. Everything above drops onto what is below, and it pancakes.'],
      ['drop','Next, a hundred and fifty thousand tonne block lands on the top. It drives down through the upper storeys, but the base holds.'],
      ['blast','Then a charge inside the lowest storey. It is enormous, fifteen thousand tonnes of T N T.'],
      ['corner','Last, a smaller charge at one corner, ten thousand tonnes.'],
      ['end','Only the storey cut is ordered. The walls, floor slabs, fire and dust are only drawn. The weights and steel strengths are my assumptions.'],
    ],
  },
  megadome: {
    audio:'megadome', page:'megadome.html', out:['artifacts','videos','megadome'],
    segments:[
      ['standing','This dome is one point two kilometres across, with a small city under it. It uses the same crash code as the tower and the bridge.'],
      ['overload','First, ash piles up on the crown. The colours show how hard each beam is working. It carries over a hundred thousand tonnes, then the roof gives way.'],
      ['drop','Next, a thirty thousand tonne block falls on it, seen from inside. It punches through the roof and comes down among the buildings.'],
      ['blast','Then a charge in the city, using the same blast system as the explosions. It is enormous, twenty thousand tonnes of T N T. The buildings break and the crown falls in.'],
      ['wall','Last, a charge at the foot on one side. The roof sags toward the damage.'],
      ['end','No break is scripted. The glass, walls, ash, fire and dust are only drawn. The weights and steel strengths are my assumptions.'],
    ],
  },
  megabridge: {
    audio:'megabridge', page:'megabridge.html', out:['artifacts','videos','megabridge'],
    segments:[
      ['standing','This suspension bridge has a two kilometre main span, and uses the same crash code as the tower. Standing, its hardest working beam is at about a third of its yield strength.'],
      ['overload','First, weight is piled on the middle. The colours show how hard each beam is working. It carries well over a hundred thousand tonnes before something gives way.'],
      ['drop','Next, a forty thousand tonne block lands on the middle of the span. The deck under it comes down, and the cables hold.'],
      ['blast','Then a charge on the deck, using the same blast system as the explosions. It is enormous, sixty thousand tonnes of T N T. The hangers snap and the road falls.'],
      ['pier','Last, a charge at the foot of one tower. The tower survives, but the deck around it does not.'],
      ['end','No break is scripted. The road slabs, containers, fire and dust are only drawn. The weights and steel strengths are my assumptions.'],
    ],
  },
  colony: {
    audio:'colony', page:'colony.html', out:['artifacts','videos','colony'],
    segments:[
      ['whole','This space colony is thirty two kilometres long. About eight hundred real joints and nearly five thousand beams hold it together.'],
      ['inside','Inside, the land wraps all the way around you.'],
      ['beams','These are the live beams. Spinning the colony faster stretches the hull, and the load climbs from blue towards red.'],
      ['crash','Now we drop it. It hits at five hundred metres a second. The nose crumples first, and the breakup runs back along the hull.'],
      ['ground','Here is the same crash, seen from the ground.'],
      ['burst','Spin it far too fast, and it tears itself apart without touching anything.'],
      ['end','The bending and tearing is real physics. So is wreckage landing on wreckage, and what comes to rest becomes rubble ground. The loose plates and the dust are only drawn.'],
    ],
  },
  giant: {
    audio:'giant', page:'giant.html', out:['artifacts','videos','giant'],
    segments:[
      ['orbit','A day in nine seconds. Watch the polar lights, and the red storm moving between opposing jets.'],
      ['approach','Watch the horizon as we sweep along the northern edge of the storm. The distant bands stay in view while the ice clouds below us begin to show their height.'],
      ['drop','Now we are riding with the probe. The upper clouds sweep north. Look for shafts of sunlight through gaps in the ice.'],
      ['deep','Below one bar, the wind eases. The probe keeps moving sideways as it falls into the last bank of clouds. Watch the pressure climb.'],
    ],
  },
  liquids: {
    audio:'liquids', page:'valley.html', out:['artifacts','videos','liquids'],
    segments:[
      ['release','One valley, one dam, and the same volume in every run. Watch the water race downhill.'],
      ['water','Pause ten seconds after the breach. The blue front is already well down the valley.'],
      ['runny','Switch to runny lava. The deep channel still moves quickly, but the shallow edges drag.'],
      ['thick','At the very same instant, thick lava piles up near the breach. Watch it advance as more pushes through.'],
    ],
  },
  'curved-air': {
    audio:'curved-air', page:'curved-air.html', out:['artifacts','videos','curved-air'],
    segments:[
      ['planet','Follow the gold arrows. This storm circles a small planet in six seconds. Watch the sensor at the top as it returns.'],
      ['inside','Inside a spinning habitat, the floor surrounds you. The same updraft points towards the axis. Watch the force arrow point down.'],
      ['outside','Now move outside. Lift points away from the wall again. Every arrow comes from a surface feeling the wind.'],
    ],
  },
  'plume-duct': {
    audio:'plume-duct', page:'plume-duct.html', out:['artifacts','videos','plume-duct'],
    segments:[
      ['single','Allow just one turn. The first shield redirects the jet. The second stops it and heats up.'],
      ['full','Now let all eight shields turn the exhaust. The returning jet lifts the plate by a metre, with about a third of the original thrust.'],
      ['gap','Remove shield three. The jet shoots through the gap into the pad. The plate stays put.'],
    ],
  },
  'plume-sand': {
    audio:'plume-sand', page:'plume-deflector.html', out:['artifacts','videos','plume-sand'],
    segments:[
      ['open','Fire straight into sand. The dotted line marks the original surface. Watch the centre sink by sixty seven centimetres.'],
      ['heavy','Hold the heavy shield across the jet. The blast digs to the right, leaving the sand under the nozzle untouched.'],
      ['thin','Swap in thin aluminium. When it melts, the jet punches straight through. Now there are two pits.'],
      ['sweep','Slide that same thin sheet through the exhaust. Less time in the jet keeps it intact, and spreads the damage.'],
    ],
  },
  'plume-deflector': {
    audio:'plume-deflector', page:'plume-deflector.html', out:['artifacts','videos','plume-deflector'],
    segments:[
      ['open','With the shield clear, the rocket hits the pad. Both panels slide out by seventeen centimetres.'],
      ['sweep','Slide the shield through the jet. Orange shows direct exhaust. Mint follows the gas down the slope and across the pad.'],
      ['right','Hold the shield in the middle. The right panel travels over eight metres. Almost nothing moves on the left.'],
      ['left','Flip the slope. The same rocket now sends the left panel sliding. Watch the shield heat up under the load.'],
    ],
  },
  'plume-crossing': {
    audio:'plume-crossing', page:'plume-crossing.html', out:['artifacts','videos','plume-crossing'],
    segments:[
      ['single','Engine A fires alone. Watch the dots move from the front wheel to the chassis and back to the rear wheel.'],
      ['half','Both engines at half power. The tyres keep their grip and the rover finishes just half a metre off course.'],
      ['both','Now both at full power. The second jet catches the sliding rover. It keeps moving even after the jets lose contact.'],
    ],
  },
  'plume-strike': {
    audio:'plume-strike', page:'landing-wash.html', out:['artifacts','videos','plume-strike'],
    segments:[
      ['Bare','This fuel tank already leaks. The rocket heats the wall until the leak catches fire. Watch it keep burning after cutoff.'],
      ['Thin','Now add four millimetres of aluminium. The dots mark direct hits. The middle strip melts away, exposing the tank just long enough to ignite the leak.'],
      ['Aluminium','One extra millimetre buys a little time. The shield still fails, but the tank stops five degrees short of ignition.'],
      ['Steel','With steel, all three strips hold. Watch the shield take the full thrust. The tank stays cold and much less sand blows away.'],
    ],
  },
  'exhaust-site': {
    audio:'exhaust-site', page:'landing-wash.html', out:['artifacts','videos','exhaust-site'],
    segments:[
      ['slab','The rocket lands on a hard pad. The exhaust rolls the rover and knocks down the shed. The pad stays flat.'],
      ['sand','Now expose the sand. The graph shows the cut, ten times deeper for clarity. Watch the wheels turn orange as they warm by eight degrees.'],
      ['protected','Barriers block the sideways flow. The rover stays cool and the shed stands. The same jet still cuts nearly ten centimetres into the sand.'],
    ],
  },
  'pad-yard': {
    audio:'pad-yard', page:'landing-wash.html', out:['artifacts','videos','pad-yard'],
    segments:[
      ['control','The hopper lands beside an unpowered rover and a light shed. With wash off, both stay put.'],
      ['exposed','Switch on exhaust. Watch the rover roll left. Three wall panels break loose, and the roof loses its support.'],
      ['anchors','Now strengthen just the wall anchors. The shed holds. The rover still rolls nearly three metres.'],
      ['barriers','These two barriers intercept the exhaust. The same rocket lands, but the rover stays put and the shed survives.'],
    ],
  },
  'landing-wash': {
    audio:'landing-wash', page:'landing-wash.html', out:['artifacts','videos','landing-wash'],
    segments:[
      ['control','First, switch off the push on the panels. The rocket burns fuel and lands. All five panels stay put.'],
      ['burn','Now repeat the same landing with wash on. Exhaust spreads across the pad and sends the four gold panels outwards.'],
      ['overhead','Watch from above at half speed. The arrows stop at engine cutoff. The panels keep sliding. Violet stays out of reach.'],
      ['heavy','Double the mass of each panel. The same burn now moves them just over half a metre.'],
    ],
  },
  wash: {
    audio:'wash', page:'wash.html', out:['artifacts','videos','wash'],
    segments:[
      ['smoke','The blast takes three panels off the tower. Watch the rising smoke turn as we reverse the crosswind.'],
      ['prop','Now the air pushes real objects. The propeller moves the gold panel. Behind the wall, teal stays asleep.'],
      ['rotor','Switch to a rotor. The downwash hits the ground and spreads outward. Take away the wall and both panels move.'],
      ['vacuum','Remove the air. The rotor can still spin, but nothing moves.'],
      ['rocket','A rocket brings its own exhaust. Even in vacuum, the jet pushes both panels across the deck.'],
    ],
  },
  hurricane: {
    audio: 'hurricane', page: 'harbour.html', out: ['artifacts','videos','hurricane'],
    segments: [
      ['crossing', 'We’ve squeezed a hurricane into twelve seconds. Watch the first wall of wind tear roofs off. In the eye, the arrows disappear, but waves keep rolling in. Now the wind reverses, throwing debris into the bay.'],
    ],
  },
  tornado: {
    audio: 'tornado', page: 'harbour.html', out: ['artifacts','videos','tornado'],
    segments: [
      ['weak', 'At twenty percent wind, the tornado crosses the street without pulling a single wall loose.'],
      ['full', 'Same path, full wind. Watch the cars. Four roofs tear free, and four more lose their supporting walls. The two reinforced houses stay standing.'],
      ['coast', 'Now try coastal gusts. More walls hold, even when the roof slides off. Switch off breakable walls to try the earlier experiment.'],
    ],
  },
  harbour: {
    audio: 'harbour', page: 'harbour.html', out: ['artifacts','videos','harbour'],
    segments: [
      ['street', 'Watch the yellow cars as the tornado crosses the street. Walls and roofs break loose. The two teal houses have stronger fixings.'],
      ['storm', 'Now the same street faces gusts from the bay. The waves are set separately. The rain is just for show.'],
      ['sail', 'These arrows show the crosswind. The sail catches it and the keel resists sliding sideways. Watch the boat pass the buoys without a motor.'],
      ['ship', 'The airship is free to drift. Buoyancy lifts it while the wind carries it east. Try turning the wind down to zero.'],
    ],
  },
  flare: {
    audio: 'flare', page: 'parafoil.html', out: ['artifacts','videos','flare'],
    segments: [
      ['brakes', 'Hold B for half brakes. The wing slows down, and you can still steer.'],
      ['glide', 'Now fly the same approach with no brakes. At the ground, the pilot is still dropping at five metres per second.'],
      ['pull', 'Try again. At about seven metres, hold the down arrow. Both sides pull together. Watch the wing level out and the descent slow.'],
      ['speed', 'There is still forward speed. This trial ends just as the feet reach the ground.'],
    ],
  },
  helicopters: {
    audio: 'helicopters', page: 'helicopters.html', out: ['artifacts','videos','helicopters'],
    segments: [
      ['wash', 'Rotors now blow air. As this helicopter lifts off, the wash runs out along the ground. The empty boxes tumble away, the people sway, and the cat holds on.'],
      ['cut', 'Now cut the tail. It spins, falls and rolls onto its side. The moment the blades touch the ground, they shatter. All that spin goes into the crash, and the pieces fly.'],
      ['tandem', 'The tandem, with its rear pylon cut. The loose rotor chops into the cabin, then the front one breaks as well. Nothing is left to drag the wreck along.'],
      ['blast', 'The same rotor part faces forward on this plane. The brakes are on and the engine is at full power. The person behind leans into the blast and is pushed back, and the box rolls away.'],
      ['lowpass', 'Blades hit people too. A low pass, one person in the way, and the propeller breaks.'],
      ['crash', 'And a dive into the ground. The propeller shatters, the airframe breaks up, and the wreck tumbles through the people in its path. Every beam here is simulated. Only the dust and sparks are drawn on top.'],
    ],
  },
  'air-streams': {
    audio: 'air-streams', page: 'helicopters.html', out: ['artifacts','videos','air-streams'],
    segments: [
      ['chutes', 'Two crates come down by parachute behind a plane at full power. The yellow one lands beside the blast. The red one drops into it, and gets swept away. The parachute has no special code. It just feels the wind.'],
      ['pad', 'The helicopters use the same wind now. The core works out the wash from the thrust, and the boxes, people and cat feel it like any other weather.'],
      ['tandem', 'Crashes still work as before. When a rotor breaks, its thrust stops, and its wind stops with it.'],
    ],
  },
  parafoil: {
    audio: 'parafoil', page: 'parafoil.html', out: ['artifacts','videos','parafoil'],
    segments: [
      ['approach', 'The wing is already open. Fly straight toward the green arrows and watch the vertical speed.'],
      ['rise', 'The lift builds as we reach the middle. Now the pilot is climbing, with no engine.'],
      ['turn', 'Hold right to bank. Release, and steering assist eases the wing back towards level.'],
    ],
  },
  soar: {
    audio: 'soar', page: 'soar.html', out: ['artifacts','videos','soar'],
    segments: [
      ['glide', 'This glider has no engine. The dashed line shows the same launch in calm air. Watch the climb rate as the wings cross the thermal.'],
      ['bank', 'Now give it room to circle. The pilot rolls into the turn, steers with the rudder and uses the elevator to hold speed.'],
      ['spiral', 'At four times speed, follow the green trail. Two full turns take the glider from a hundred metres to a hundred and fifty two, at almost the same airspeed.'],
      ['calm', 'Switch off the thermal and the same pilot spirals down. Bring the rising air back and the glider climbs again.'],
      ['ridge', 'A ridge can lift the glider too. A crosswind pushes air up the west slope. The dashed line shows the same wind over flat ground.'],
      ['reverse', 'Reverse the wind and this slope loses lift. Across the ridge, the east slope now carries the glider up.'],
    ],
  },
  wind: {
    audio: 'wind', page: 'wind.html', out: ['artifacts','videos','wind'],
    segments: [
      ['volume', 'The wind lab samples the air above this lake. Orange arrows rise in a thermal. Blue arrows sink around it.'],
      ['calm', 'Pause and switch to calm. The air is still, but our test wing is moving east at twenty five metres a second, so it still makes lift.'],
      ['lift', 'Here is a vertical slice. With the thermal back on, air rises at seven metres a second at the yellow probe. Watch the wing force change.'],
      ['force', 'These arrows show the force on the same wing tested at each point. The next step is to fly a glider through this air.'],
    ],
  },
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
  // Plan 035 heat trial. Numbers are the exporter's (core/examples/heat_frames.rs), read 2026-12-19.
  heat: {
    audio: 'heat',
    frameMin: 0.01,
    segments: [
      ['cold', 'Two trusses of the same shape and stiffness, each holding the same load. The left one is aluminium, the right one is steel. Now we land them on a world as hot as Venus.'],
      ['heating', 'The air is four hundred and sixty four degrees. Both metals soak up heat, and as they warm, they lose strength. Aluminium loses it much sooner, even though the steel is the hotter of the two.'],
      ['break', 'At about sixty nine seconds, the aluminium can\'t hold the load any more. It sags, the beams at the wall snap, and the truss drops and swings. By eighty eight seconds the last links have let go, and the wreck falls away.'],
      ['steel', 'The steel ends up just as hot, but keeps most of its strength. After four and a half minutes, it has not moved.'],
      ['close', 'Same shape, same load, same heat. The material decides who survives. Next up: fires, engines and re-entry, on the same heat system.'],
    ],
  },
  // Plan 035 small tank fire. Numbers are the exporter's (core/examples/fire_frames.rs), read 2026-12-19.
  fire: {
    audio: 'fire',
    frameMin: 0.01,
    segments: [
      ['drop', 'Here are three copies of one craft, about to land too hard. Nothing explodes. But each one cracks the fuel tank in its belly, and the leaking fuel catches fire.'],
      ['small', 'The left craft has only three kilograms of fuel. After fifty seconds its fire runs dry, and the craft is still standing.'],
      ['back', 'The other two have twelve kilograms, so they keep burning. The frame above the flames gets hot and weak. At sixty five seconds, both backs break, and the heavy ends come down.'],
      ['burst', 'The right hand tank is a weaker one, set to burst at a lower temperature. At ninety seconds its wall gets too hot, and it bursts.'],
      ['split', 'The middle tank never bursts. Its fire slowly eats through the beams that are left, until, after about two and a half minutes, the folded half breaks off completely.'],
      ['close', 'One hard landing, three different endings. Splitting in two is still rare. Most of the craft we tried folded and stayed in one piece.'],
    ],
  },
  // Plan 022, phase 22.2b. Tower and nuclear numbers are the dump's (scripts/explainers/blast-frames.ts), read 2026-12-14.
  blast: {
    audio: 'blast',
    segments: [
      ['intro', 'Blasts now travel. Until this phase, a blast pushed everything in range in a single step. Now it is a front, from a one kilogram charge up to a one kiloton nuclear bomb. Each node is touched when the front arrives, and pushed over the time the shock lasts. The total push is unchanged.'],
      ['tower', 'A four hundred kilogram charge between two clad towers, in slow motion. Every structure is built from live beams that can bend and break. The near tower, six metres away, is touched at once, and three of its six blast facing walls are torn off, with no frame beam broken. The front reaches the far tower, eighty metres away, a fifth of a second later. Nothing breaks there, and the roof moves eight centimetres.'],
      ['timing', 'The timing comes from published tables. For one hundred kilograms, the front reaches six metres in three and a half milliseconds, and the push lasts ten. At sixty metres it arrives after a hundred and thirty eight milliseconds. That node is pushed eight steps after the near one.'],
      ['nuclear', 'Now a one kiloton nuclear bomb, taken as five hundred tonnes of T N T, an assumption. The front reaches one kilometre after two point three seconds, then pushes for four tenths of a second. It reaches three point two kilometres and lives eight and a half seconds. At one kilometre, two walls are torn off and four frame beams break, and the roof moves half a metre. At two point two kilometres, the front arrives after five point eight seconds. Nothing breaks, and the roof moves thirteen centimetres.'],
      ['close', 'Next in plan twenty two: fuelled tanks that burst or explode and set each other off, craters in the ground, and the Explosions page. Every number here is the engine, replayed.'],
    ],
  },
  // Plan 022, phase 22.2c: the bare tower, phases 5-7 of the same page (the recipe picks them by SHORT). Numbers are
  // the dump's (scripts/explainers/blast-frames.ts), read 2026-12-15.
  blastbare: {
    audio: 'blast-bare',
    recipe: 'blast',
    page: 'explainers/blast.html',
    segments: [
      ['bareintro', 'Beams now catch the blast. Until this phase only nodes did, so a tower of bare beams caught about two square metres, and four hundred kilograms of T N T barely moved it. Now a member can be given a width. It takes the blast\'s push times its width, its length, and how squarely it faces the blast, half to each end. The width is zero by default, so every older scene is unchanged. This tower\'s members are thirty centimetres wide, and together they catch about a hundred and thirteen square metres.'],
      ['bare', 'The same four hundred kilogram blast, six metres from a bare tower. The front reaches it at once. Within two steps, a thirtieth of a second, nineteen members snap, and the frame is torn off its pinned feet. It is thrown clear, its middle rising about twenty metres, and lands about a hundred metres away four seconds later, where twenty five more members break. The far tower, eighty metres off, only sways twenty three centimetres.'],
      ['bareclose', 'So a bare frame now comes down. At a quarter of the charge, six members break and the tower folds over. Without widths, the same tower broke nothing. The limits: no member shields another yet, so this tower catches more than its outline, and it is a light test frame with pinned feet. Next: fuelled tanks that burst or explode, a wood and stone villa once the fracture work lands, then craters.'],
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

SHORTS.rockets = {
  audio: 'rockets',
  page: 'craft.html',
  out: ['artifacts', 'videos', 'rockets'],
  segments: [
    ['burn', 'Fuel and staging. The craft page has a new Rockets group, with a gauge for every tank. Burn to empty: the two stage rocket clamped to the pad, six hundred kilograms in its lower tank. The engine burns fifty kilograms a second, and the tank part gets lighter as it drains.'],
    ['empty', 'Twelve seconds in, the tank is empty and the engine flames out. The part is back at its dry mass, and the clamp held.'],
    ['tall', 'The tall rocket burn. Five fuelled tanks feed one engine. Two seconds on the clamp, then it is free, and it speeds up as it gets lighter.'],
    ['stage', 'The two stage rocket on the pad. Press Stage, or g, and the decoupler fires. One craft becomes two vessels.'],
    ['liftoff', 'And the two stage flight. The rocket lifts off on its lower engine, and the camera follows the upper stage.'],
    ['staged', 'At four hundred metres it stages by itself. The lower engine cuts, the decoupler fires, and the upper engine lights. The upper tank starts to drain.'],
    ['close', 'Out of view, the spent stage falls back and breaks on the ground. The upper stage burns until its tank is empty. Every run on this page ends on the same hash as its headless test, and on one, two or eight threads.'],
  ],
};

SHORTS.warp = {
  audio: 'warp',
  page: 'craft.html',
  out: ['artifacts', 'videos', 'warp'],
  segments: [
    ['intro', 'Time warp on rails. The craft page has a new scene, Warp on rails. The hopper arrives off a game\'s rails fifty kilometres up, rising at one point four kilometres a second and tumbling slowly. It is live: every beam is in the solve.'],
    ['warp', 'Press Warp, a hundred times. The page packs the hopper into one rigid body, out of the solve, and carries it along its own arc, the way a game\'s rails would. The status line shows the rails time, the height, the speed, and the shape, held to a fraction of a nanometre.'],
    ['unpack', 'Falling back through ninety kilometres, before the air gets thick, the rails stop the warp and unpack it. It comes back live with the arc\'s velocity and the spin it packed with. The energy per kilogram matches the pack, and no beam broke.'],
    ['stop', 'Again, at ten times, and this time Stop warp by hand on the way up. The same result: live again, the same energy, nothing broken.'],
    ['close', 'The core never flies an orbit itself. It packs, holds the shape exactly, and unpacks with the momentum and spin the game hands it. The rails belong to the game, and every move is a recorded command, so a saved flight replays to its hash.'],
  ],
};

SHORTS.leftovers = {
  audio: 'engine-leftovers',
  page: 'craft.html',
  out: ['artifacts', 'videos', 'engine-leftovers'],
  segments: [
    ['intro', 'Milestone nineteen\'s leftovers, on the craft page: the scale scenes, a rover far from the origin, the self-collision guard, and a new Stability group.'],
    ['scale', 'The Scale group: sixteen hoppers and rovers with wreckage. The status line shows the core\'s step time. Measured through the test queue, with nothing else running, this load takes nine point two milliseconds native and eight point nine in the browser; while recording, the page reads higher. That is over the old budget, so the line is restated with its cause. Self-collision on intact craft costs nothing measurable. One damaged part per craft still more than doubles the cost, and that check stays open.'],
    ['farjitter', 'A rover a thousand kilometres from the origin, drawn the old way, with thirty two bit positions measured from the world origin. It shakes by centimetres.'],
    ['farfixed', 'The same rover with the render origin, which follows the camera in steps of five hundred and twelve metres. What is drawn stays within a tenth of a millimetre of the core, at every distance tested.'],
    ['guard', 'A wing folding onto the fuselage, with self-collision on. The wrong-side guard keeps a node on the side of a surface it was last seen on. At the doubled-speed stand-in for thirty hertz, the deepest overlap is seven point seven centimetres, inside its bound of eight point four, and a unit test proves the guard pushes a node back. In every scene it stays dormant.'],
    ['close', 'Those are milestone nineteen\'s leftovers. The new Stability group has a short of its own.'],
  ],
};

SHORTS.surface = {
  audio: 'surface',
  page: 'craft.html',
  out: ['artifacts', 'videos', 'surface-loads'],
  segments: [
    ['intro', 'Plan thirty: surface loads and erosion. A scripted exhaust load, the footprint a game engine would send each step, comes down on regolith, crosses a landing pad, and settles on sand beside a parked rover.'],
    ['regolith', 'Twelve kilonewtons at one and a half metres. The regolith compacts and erodes under the plume. What it erodes leaves as small debris nodes, thrown outward, and the dug ground is drawn again as it changes.'],
    ['pad', 'Now across the grey pad. The pad has no depth to give, so nothing erodes there, and the crater stops at its edge.'],
    ['sand', 'On sand beside the rover, at one metre. Loose sand goes faster than regolith. The rover is live beams, and it stays parked.'],
    ['launch', 'Launch: sixteen kilonewtons for one second, then the load climbs away and switches off.'],
    ['close', 'The scene ends on the same hash on every run. Debris is capped at two hundred and forty nodes, and no beam broke.'],
  ],
};

SHORTS.stability = {
  audio: 'stability',
  page: 'craft.html',
  out: ['artifacts', 'videos', 'stability'],
  segments: [
    ['intro', 'The craft page\'s new Stability group, for plan thirteen: a pinned wing and a twenty metre lattice tower, each knocked once, with structural damping off and on.'],
    ['ringoff', 'A pinned wing with structural damping off, as before plan thirteen. Two seconds in, the tip is plucked by about a quarter of a metre. It rings on: eight seconds later it still moves five centimetres.'],
    ['ringon', 'The same wing and the same pluck, with the default damping. The ringing is gone within a few seconds: under half a millimetre six seconds after.'],
    ['toweroff', 'A twenty metre lattice tower, pinned at its foot and knocked at the top. Without damping it sways on by tens of centimetres, for as long as you watch.'],
    ['toweron', 'With damping it settles within six seconds. The damping pass slows only bending and stretching. A craft moving or spinning as a whole keeps its motion.'],
    ['close', 'Plan thirteen\'s guards and its energy monitor are green. The monitor flags any island whose energy rises with nothing pushing it, and it found none across forty recordings. Every scene here is live beams, so a hard enough knock still breaks them.'],
  ],
};

// Plan 023, phase 23.9: two control-parts videos (the recorder caps one at 120 s), one recipe
// (`controls.demo.mjs`) picks the scenes by the name in `SHORT`.
SHORTS['controls-rockets'] = {
  audio: 'controls-rockets',
  recipe: 'controls',
  page: 'craft.html',
  out: ['artifacts', 'videos', 'controls', 'rockets'],
  segments: [
    ['gimbal', 'Plan twenty three: control parts, on the craft page. Gimbal hold, in the Rockets group. The tall rocket lifts off in a fifteen metre a second side wind, and the gimbal controller swings the engine to hold it upright.'],
    ['gimbaloff', 'Six seconds in, the page ends on the same hash as its recording. Now press Gimbal off. The engine centres, and the wind starts to tip the rocket.'],
    ['rcs', 'The new Control group. RCS turn: the hopper with four RCS blocks, in empty space. Short pulses turn it ninety degrees, and opposite pulses stop it.'],
    ['rcsturn', 'Six seconds in, it has turned and stopped. Press Turn minus ninety, and the controller brings it back the other way.'],
    ['gridfin', 'Grid fin steering, in the Rockets group. A booster dropped from fifteen hundred metres steers on four grid fins for a point forty metres aside. One shortcut: the booster has its legs off, so it does not land, it hits.'],
  ],
};
SHORTS['controls-surfaces'] = {
  audio: 'controls-surfaces',
  recipe: 'controls',
  page: 'craft.html',
  out: ['artifacts', 'videos', 'controls', 'surfaces'],
  segments: [
    ['chute', 'Plan twenty three, part two: chutes and surfaces. Chute landing, in the Flight group. The hopper two hundred and fifty metres up. The chute opens reefed at one second, then fully at six, and the hopper comes down slowly onto its legs.'],
    ['torn', 'Chute torn. Eight seconds of free fall from two kilometres, then the chute opens in a quarter of a second. The lines snap, and the canopy tears away. Twelve seconds, on the recording\'s hash.'],
    ['airbrake', 'Airbrake. The reference plane in level flight. A servo swings the panel into the flow at one second, and stows it at two and a half. Four seconds, on the recording\'s hash.'],
    ['surfaces', 'Moving surfaces. A wing on a stand in a fifty metre a second wind. The flap and aileron run their timeline, then the flap\'s hinge pins break, and the flap tears away. Ten seconds, on the recording\'s hash.'],
    ['close', 'Every scene on this page runs the same controller as its headless test, and four of them land on their recording\'s hash in the browser. The RCS and grid fin pilots use the browser\'s own trigonometry, so they drift from the recordings by a rounding error. Each scene has a button for every action its craft has.'],
  ],
};

// Plan 022, phase 22.6: the Explosions page, each scene played live. Numbers are the page's own reports and
// test/explosion-scenes.test.ts, read 2026-12-17.
SHORTS.explosions = {
  audio: 'explosions',
  page: 'explosions.html',
  // The 1 kt law scene is nine small probes over a dark grid: drawn, but 1.6 to 5.6% of the scene area (a blank one is ~0%).
  frameMin: 0.01,
  segments: [
    ['intro', 'The Explosions page: every blast in the engine, from one kilogram of T N T to a one kiloton bomb. First, the law. A one kiloton bomb among free probes. Each one is pushed as the front arrives, within a quarter of a percent of the published curve.'],
    ['tower', 'Four hundred kilograms between two clad towers, in slow motion, all live beams. The near tower loses three of its twenty four walls, and its frame holds. The far one, eighty metres away, only sways.'],
    ['bare', 'The same blast against two bare frames. The near frame snaps and is torn off its feet. By the end of the scene, forty four of its members are broken. The far frame holds.'],
    ['crater', 'Two tonnes on sand dig a crater one point seven metres deep and three and a half wide, as the law gives. A box drops in and rests below the old ground. The world saves, loads, and runs on the same.'],
    ['rocket', 'Six full rocket tanks hit the ground at five to forty metres a second. The slowest holds. At twenty to thirty, they burst with no blast. At thirty five, three quarters of the fuel blasts, and at forty, all of it, like three hundred kilograms of T N T.'],
    ['plane', 'A plane at seventy metres a second is pushed into the ground. Its tank ruptures a third of a second in, and blasts like fourteen kilograms of T N T.'],
    ['close', 'Every scene ends on the same hash in the browser as under Node. With the effects off, the tower comes out exactly the same.'],
  ],
};

// Plan 035, 35.1 and 35.2: the Heat page, played live. Numbers are the page's own reports, read 2026-12-19.
SHORTS['heat-craft'] = {
  audio: 'heat-craft',
  page: 'heat.html',
  frameMin: 0.01,
  segments: [
    ['start', 'Heat now works on any craft. Two identical rockets stand side by side. The left one has a fire at its foot. The right one stays cold.'],
    ['weak', 'The colours are real temperatures from the simulation. As the bottom heats up, its beams lose strength. At about twenty one seconds they can\'t carry the rocket any more, and it starts to come down.'],
    ['down', 'Nothing here is scripted. Hot beams bend, snap and melt, and the rocket sinks onto its own wreckage. Its cold twin has not moved.'],
    ['venus', 'Now a small lander on a world as hot as Venus. There is no fire, only thick air at four hundred and sixty four degrees. It soaks through the whole craft, until the legs give way.'],
    ['cool', 'The same lander again. This time the air cools down after twenty seconds. The beams cool too, and it stays standing.'],
    ['hotter', 'The rocket can stand on that Venus world. But at six hundred degrees, the whole frame goes soft, and it comes down.'],
    ['close', 'Next come tank fires on any craft, then re-entry. The material numbers are still drafts, and fire does not spread yet.'],
  ],
};

// Plan 035, 35.2b: the Heat page's Burning tank scene, played live. Numbers are Node runs of 2026-12-19.
SHORTS['tank-fire'] = {
  audio: 'tank-fire',
  page: 'heat.html',
  frameMin: 0.01,
  segments: [
    ['start', 'Any craft can now have a tank fire. These two rockets are the same, and both have a leaking tank. On the left the leak is burning. On the right it never lit.'],
    ['weak', 'The flame heats the beams around it, and hot beams get weak. After about eleven seconds they can\'t carry the top of the rocket, and it breaks off and falls.'],
    ['down', 'The rocket broke in two, and the tank has not exploded. It still has most of its fuel, so it keeps burning in the wreck. The twin has lost fuel too, but it stands.'],
    ['burst', 'Fuel soaks up heat and protects the tank for a while. But if the wall gets hot enough, the tank bursts. Here that takes nearly a minute.'],
    ['saved', 'This is a lander with the same leak. After thirty seconds the fire is put out. The metal cools down, and the lander survives.'],
    ['lost', 'This time nobody puts it out. The tank walls soften, and after about eighty five seconds the tank bursts and the lander drops.'],
    ['close', 'You can change the leak while it burns. The flames are drawn on top. The heat, the weakening and the break are simulated. Fire does not spread from tank to tank yet.'],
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

if (import.meta.main) {
  if (!Object.hasOwn(SHORTS, name)) {
    console.error('usage: node scripts/explainers/run.mjs <' + Object.keys(SHORTS).join('|') + '> [--no-voice] [--skip-build]');
    process.exit(2);
  }
  await runExplainer(name, SHORTS[name], flags);
}
