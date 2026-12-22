import { decks, radiusM, type FlightPoint } from '../src/giant-descent.ts';

export const approach = 9, release = 20, duration = release + 24;
export const focal = .76;
const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t*t*(3-2*t);
};

function between(path: FlightPoint[], progress: number): FlightPoint {
  const k = progress * (path.length - 1), i = Math.floor(k);
  const a = path[i], b = path[Math.min(i+1,path.length-1)];
  const mix = (x: number,y: number) => x+(y-x)*(k-i);
  const pair = (x: readonly number[], y: readonly number[]) => x.map((v,j) => mix(v,y[j]));
  return {seconds:mix(a.seconds,b.seconds), km:pair(a.km,b.km), wind:pair(a.wind,b.wind),
    bar:mix(a.bar,b.bar), cloudKm:a.cloudKm.map((d,j)=>pair(d,b.cloudKm[j]))};
}

// Reconstruct any frame directly, including a seek backwards. Before the
// probe is released, extrapolate the first measured velocity of each deck.
export function cameraAt(path: FlightPoint[], time: number, aspect: number, yaw=0, pitch=0) {
  const survey = time < approach, flying = time >= release;
  const point = between(path, Math.max(0,(time-release)/(duration-release)));
  const f = Math.min(1,time/approach);
  // Slow the survey clock over its last second to match the approach.
  const rate = 96/(release-approach);
  const remaining = approach-time;
  const surveyRate = (86400-96-.5*rate)/(approach-.5);
  const date = flying ? point.seconds : !survey ? (time-release)*rate :
    -96-rate*remaining-(surveyRate-rate)*(remaining<1 ? .5*remaining**2 : remaining-.5);
  if (!flying) {
    point.cloudKm = path[1].cloudKm.map(d => d.map(km => km*date/path[1].seconds));
  }

  // The orthographic globe and the nadir lens cover exactly the same
  // north-up patch at the ice deck. Complete the swap before pitching up.
  const wide = radiusM/1000 / (Math.min(.418,.44*aspect)*(1+1.65*f**7));
  const narrow = (path[0].km[1]-decks[0])/focal;
  const u = Math.max(0,Math.min(1,(time-approach)/9.5));
  const span = wide*Math.pow(narrow/wide, smooth(u)) * Math.exp(-.485*9.5*u*(1-u)**2);
  const volume = smooth(Math.log(500/span)/Math.log(500/120));
  if (!flying) point.km[1] = decks[0]+span*focal;
  const tilt = smooth((time-release+3.2)/3.2);
  const settle = 1-smooth((time-7)/2);
  // Preserve the original replay's camera, lighting and capsule motion.
  const clockS = time-release+approach;
  const view = {
    date, clockS, zoom: radiusM/1000/span, volume,
    yaw: settle*(yaw-.47*(1-f)) + tilt*(yaw+.16*Math.sin(clockS*.41)),
    pitch: settle*(pitch+.46*Math.sin(f*2*Math.PI)) +
      tilt*(pitch+Math.PI/2-.23+.32*Math.sin(clockS*.59)+.51*Math.max(0,(clockS-28)/5)),
    probe: smooth((time-release+2)/2),
  };
  return { survey, flying, span, point, view };
}
