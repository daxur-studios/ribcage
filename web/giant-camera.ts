import { decks, radiusM, type FlightPoint } from '../src/giant-descent.ts';

export const approach = 9, release = 25, duration = release + 24;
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

  // Open the lens as we leave the survey. The tangent to the ice sphere
  // stays in the upper third while we follow an oblique path from the south.
  const radius = radiusM/1000 + decks[0];
  const wide = radius / (Math.min(.418,.44*aspect)*(1+1.65*f**7));
  const narrow = (path[0].km[1]-decks[0])/focal;
  const u = Math.max(0,Math.min(1,(time-approach)/(release-approach)));
  const span = wide*Math.pow(narrow/wide, smooth(u)) * Math.exp(-.485*(release-approach)*u*(1-u)**2);
  const height = span*focal;
  if (!flying) point.km[1] = decks[0]+height;
  const lens = smooth((time-approach)/2.8);
  const tilt = smooth((time-approach)/3.4);
  const horizon = Math.asin(radius/(radius+height));
  const track = flying ? 0 : Math.atan(height/radius*Math.tan(.84*tilt*(horizon-.25)))*smooth((height-narrow*focal)/130);
  const settle = 1-smooth((time-7)/2);
  const clockS = time-release+approach;
  const chase = smooth((time-release)/3);
  const view = {
    date, clockS, zoom: radius/span, lens, track,
    yaw: settle*(yaw-.47*(1-f)) + chase*.16*Math.sin(clockS*.41) + (flying?yaw:0),
    pitch: settle*(pitch+.46*Math.sin(f*2*Math.PI)),
    tilt: tilt*(horizon-.25)*(1-chase) + (flying?pitch:0) +
      chase*(Math.PI/2-.23+.32*Math.sin(clockS*.59)+.51*Math.max(0,(clockS-28)/5)),
    probe: smooth((time-release+2)/2),
  };
  return { survey, flying, span, point, view };
}
