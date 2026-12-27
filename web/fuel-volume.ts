// Plan 043. Reachable centres of a fixed volume in a smooth cylinder.
// For any direction, the furthest centre fills the tank from a plane out
// to the wall. Sample these limiting fills once, rotate about the axis at
// query time. Nothing depends on the clocking of the structural beams.
const clamp = (x: number) => Math.max(0, Math.min(1, x));

export function fuelVolume(radius: number, length: number, fraction: number, resolution = 96) {
  if (!(Number.isFinite(radius) && Number.isFinite(length) && radius > 0 && length > 0 && fraction > 0 && fraction < 1
    && Number.isInteger(resolution) && resolution >= 4)) throw Error('Invalid partial cylinder');
  const depth = length*fraction;
  // Exact area and first moment between parallel cuts through the unit disk.
  const area = (x: number) => (Math.asin(x) + x*Math.sqrt(1-x*x))/Math.PI;
  const moment = (x: number) => -2*(1-x*x)**1.5/(3*Math.PI);
  const strips = Array.from({length: resolution}, (_,i) => {
    const a = 2*i/resolution-1, b = 2*(i+1)/resolution-1;
    const weight = area(b)-area(a);
    return { weight, x: radius*(moment(b)-moment(a))/weight };
  });
  const profiles: {r: number; y: number; heights: number[]}[] = [];
  for (let i = 0; i <= resolution; i++) {
    // A clipped linear depth per strip. Solve its intercept for the fill.
    // The last slope leaves at most one partially filled strip.
    const slope = length/radius * i/Math.max(.5, resolution-i);
    let lo = -radius*slope, hi = length+radius*slope;
    for (let j = 0; j < 48; j++) {
      const h = (lo+hi)/2;
      let volume = 0;
      for (const s of strips) volume += s.weight*clamp((h+slope*s.x)/length);
      if (volume < fraction) lo = h;
      else hi = h;
    }
    const heights = strips.map(s => i === 0 ? depth : length*clamp(((lo+hi)/2+slope*s.x)/length));
    let r = 0, y = 0;
    for (const [j,s] of strips.entries()) {
      const share = s.weight*heights[j]/depth;
      r += share*s.x;
      y += share*heights[j]/2;
    }
    if (!i || r > profiles.at(-1)!.r + 1e-12) profiles.push({ r: i ? r : 0, y, heights });
  }

  // Conservative chords in (radial offset, distance from the nearer end).
  const planes = profiles.slice(1).map((b,i) => {
    const a = profiles[i], dr = b.r-a.r, dy = b.y-a.y, norm = Math.hypot(dr,dy);
    return { radial: dy/norm, axial: dr/norm, limit: (a.r*dy-a.y*dr)/norm };
  });
  // Keep the exact end tangent so an on-axis impact sees a unit normal
  // and its full axial approach distance, independent of resolution.
  planes.unshift({radial: 0, axial: 1, limit: -depth/2});
  const maxR = profiles.at(-1)!.r;
  planes.push({radial: 1, axial: 0, limit: maxR});

  // Reconstruct a connected volume for diagnostics. Project any solver
  // overshoot onto the nearest feasible chord before interpolating depths,
  // then slide each column through the same fraction of its empty space.
  // The minimum y depends on squared depth, so it lies below the chord.
  function shape(r: number, y: number) {
    const h = Math.min(y,length-y);
    if (planes.some(p => p.radial*r-p.axial*h > p.limit)) {
      let best = Infinity, nearR = maxR, nearH = length/2;
      for (let j = 0; j < profiles.length; j++) {
        const a = profiles[j], b = profiles[j+1] ?? {r: maxR, y: length/2};
        const dr = b.r-a.r, dy = b.y-a.y;
        const f = clamp(((r-a.r)*dr+(h-a.y)*dy)/(dr*dr+dy*dy || 1));
        const x = a.r+f*dr, z = a.y+f*dy;
        const dist = (x-r)**2 + (z-h)**2;
        if (dist < best) { best = dist; nearR = x; nearH = z; }
      }
      r = nearR;
      y = y < length/2 ? nearH : length-nearH;
    }
    let i = 1;
    while (i < profiles.length-1 && profiles[i].r < r) i++;
    const a = profiles[i-1], b = profiles[i], t = clamp((r-a.r)/(b.r-a.r));
    const heights = a.heights.map((h,j) => h+t*(b.heights[j]-h));
    const min = heights.reduce((m,h,j) => m+strips[j].weight*h*h/(2*depth), 0);
    const shift = length-2*min > 1e-10 ? clamp((y-min)/(length-2*min)) : .5;
    return strips.map(({weight,x},j) => {
      const h = heights[j], start = shift*(length-h);
      return { x, area: weight*Math.PI*radius**2, start, end: start+h };
    });
  }
  return { planes, maxR, shape };
}
