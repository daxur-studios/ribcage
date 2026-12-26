import { BEAM_BROKEN, BEAM_YIELDED, Core, STEP_SECONDS } from '../src/index.ts';
import { hullEdges } from '../src/parts/hull.ts';
import type { Craft } from '../src/parts/assemble.ts';
import { centre, duration, feedDuration, inlet, launches, n, rings, type Flight, type LaunchFrame } from './max-q-trial.ts';

const el = (id: string) => document.getElementById(id)!;
const slider = el('time') as HTMLInputElement;
const speed = el('speed') as HTMLSelectElement;
const colours = ['#65eed0', '#ffca62', '#94bdff', '#c7a8ff'];
const stepped = new URLSearchParams(location.search).has('stepped');
const feed = new URLSearchParams(location.search).has('feed');
const wet = feed || new URLSearchParams(location.search).has('fuel');
if (wet) {
  const mode = el('mode') as HTMLAnchorElement;
  mode.href = './max-q.html';
  mode.textContent = 'Dry shell & wind';
  document.title = 'Fuel & pressure · Ribcage';
  document.querySelector('h1')!.textContent = 'Fuel burn · Will the tank hold?';
  el('rescue').hidden = true;
  el('caption').textContent = 'Blue = liquid volume · pale = gas space';
  el('plots').setAttribute('aria-label', 'Tank pressure minus ambient in kPa over 45 seconds');
}
if (feed) {
  const link = el('feed') as HTMLAnchorElement;
  link.href = '?fuel=1';
  link.textContent = 'Fuel & pressure →';
  document.title = 'Engine starvation · Ribcage';
  document.querySelector('h1')!.textContent = 'Engine starvation · Fuel left, no thrust';
  el('peak').textContent = 'Engine cutoff';
  el('caption').textContent = 'Bypass ignores the inlet pressure limit';
  el('key').textContent = 'Full flow at ' + inlet.fullFlowPa / 1000 + ' kPa · cutoff below ' +
    Math.round(inlet.tripBelow * 100) + '% capacity';
  el('plots').setAttribute('aria-label', 'Delivered thrust as a percentage of rated thrust');
}

function surface(canvas: HTMLCanvasElement) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(2, 2);
  return { ctx, w, h };
}

function projection(craft: Craft) {
  const edges = craft.hull.map(hullEdges(craft));
  return (canvas: HTMLCanvasElement, f: LaunchFrame, angle: number, beams: boolean, stopped: boolean) => {
    const { ctx, w, h } = surface(canvas);
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#0d243e');
    sky.addColorStop(1, '#396982');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    const scale = Math.min(h / 19, w / 10);
    const p = f.points, c = Math.cos(angle), s = Math.sin(angle);
    const origin = [0, 1, 2].map(k => centre(p, 3, k));
    const vertices = craft.nodes.map((_, i) => {
      const x = p[3*i] - origin[0], z = p[3*i+2] - origin[2];
      return { x: w/2 + scale * (x*c + z*s), y: h/2 - scale*(p[3*i+1] - origin[1]), depth: z*c - x*s };
    });
    ctx.font = '12px system-ui';
    ctx.fillStyle = '#c4def1';
    ctx.fillText((f.altitude / 1000).toFixed(2) + ' km', 12, 21);
    ctx.fillText(Math.round(f.speed) + ' m/s', 12, 39);
    if (w > 300) {
      ctx.fillText('In   ' + f.inside.toFixed(1) + ' kPa', 12, h - 55);
      ctx.fillText('Out ' + f.outside.toFixed(1) + ' kPa', 12, h - 37);
    }
    ctx.textAlign = 'right';
    ctx.fillText('Fuel  ' + Math.round(f.fuelKg) + ' kg', w - 12, 21);
    ctx.fillText(Math.round(f.delivered * 100) + '% thrust', w - 12, 39);
    if (wet) {
      const x = w - 36, top = h * 0.25, length = h * 0.46;
      const fill = length * (1 - f.gasM3 / f.tankM3);
      ctx.fillStyle = '#cee5f7';
      ctx.fillRect(x, top, 12, length);
      ctx.fillStyle = '#128fff';
      ctx.fillRect(x, top + length - fill, 12, fill);
      ctx.fillStyle = '#eff7ff';
      ctx.fillText(Math.round(100 * fill / length) + '%', x + 8, top + length + 17);
      if (w > 270) {
        ctx.fillText('Liquid', x - 7, top + length - 3);
        ctx.fillText('Gas', x - 7, top + 10);
      }
    }
    ctx.fillStyle = '#c3e5ff50';
    for (let i = 0; i < 9; i++) {
      const y = (i + (f.altitude / 500) % 1) * h / 9;
      ctx.fillRect(0, y, 10, 1);
      ctx.fillRect(w - 10, y, 10, 1);
    }
    if (f.wind > 0) {
      ctx.fillStyle = '#a3d9ff';
      for (let i = 0; i < 5; i++) {
        const y = h * (0.32 + i * 0.09), x = 15 + f.wind * w * Math.abs(c) / 400;
        ctx.save();
        if (c < 0) { ctx.translate(w, 0); ctx.scale(-1, 1); }
        ctx.fillRect(10, y, x - 10, 1.5);
        ctx.beginPath();
        ctx.moveTo(x, y - 4); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 5); ctx.fill();
        ctx.restore();
      }
    }
    // A thrust indicator on the actual aft axis, independent of the hull mesh.
    const base = vertices[rings*n];
    const x = vertices.slice(n, 2*n).reduce((v, a) => v + a.x, 0) / n;
    const y = vertices.slice(n, 2*n).reduce((v, a) => v + a.y, 0) / n;
    ctx.save();
    ctx.translate(base.x, base.y);
    ctx.rotate(Math.atan2(x - base.x, base.y - y));
    const plume = ctx.createLinearGradient(0, 0, 0, 4*scale);
    plume.addColorStop(0, '#fffbce'); plume.addColorStop(0.42, '#ffad5f'); plume.addColorStop(1, '#ff7e3910');
    ctx.fillStyle = plume;
    ctx.beginPath();
    ctx.moveTo(-0.8*scale, -0.4*scale); ctx.lineTo(0, f.delivered * 4*scale);
    ctx.lineTo(0.8*scale, -0.4*scale);
    if (f.delivered > 0) ctx.fill();
    ctx.restore();

    const faces = craft.hull.map(({ nodes }, i) => {
      const [a, b, d] = nodes.map(k => vertices[k]);
      return { a, b, d, i, z: a.depth + b.depth + d.depth };
    }).sort((a, b) => a.z - b.z);
    if (!beams) for (const { a, b, d, z, i } of faces) {
      if (edges[i].some(k => f.flags[k] & BEAM_BROKEN)) continue;
      const yielded = edges[i].some(k => f.flags[k] & BEAM_YIELDED);
      const bay = Math.floor(i / (2*n));
      const light = Math.max(46, Math.min(94, 54 + z * 9 - (a.x + b.x + d.x - 1.5*w) / scale * 4));
      // Colour a single column of material panels to make roll visible.
      const stripe = bay < rings - 1 && Math.floor(i / 2) % n === 2;
      ctx.fillStyle = yielded ? 'hsl(39,96%,59%)' : stripe ? '#176b87' : bay === 0 || bay === 5 ?
        'hsl(208,45%,' + light * 0.55 + '%)' : 'hsl(202,38%,' + light + '%)';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(d.x, d.y); ctx.closePath();
      ctx.fill(); ctx.strokeStyle = '#112b413d'; ctx.lineWidth = 0.65; ctx.stroke();
    }
    craft.beams.forEach(({ a, b }, k) => {
      const u = vertices[a], v = vertices[b];
      if (f.flags[k] & BEAM_BROKEN) {
        ctx.fillStyle = '#ff654b';
        for (const point of [u, v]) {
          ctx.beginPath(); ctx.arc(point.x, point.y, 3, 0, Math.PI*2); ctx.fill();
        }
        return;
      }
      const yielded = f.flags[k] & BEAM_YIELDED;
      if (!beams && !yielded) return;
      ctx.strokeStyle = yielded ? '#ffc347' : u.depth + v.depth > 0 ? '#daeeff' : '#7fb4ce77';
      ctx.lineWidth = yielded ? 2 : 1;
      ctx.beginPath(); ctx.moveTo(u.x, u.y); ctx.lineTo(v.x, v.y); ctx.stroke();
    });
    if (stopped) {
      ctx.fillStyle = '#091726de'; ctx.fillRect(0, h - 26, w, 26);
      ctx.textAlign = 'center'; ctx.fillStyle = 'white';
      ctx.fillText('Recording ended at ' + canvas.dataset.end + ' s', w/2, h - 9);
    }
  };
}

function graph(flights: Flight[], selected: number[], tick: number) {
  const { ctx, w, h } = surface(el('plots') as HTMLCanvasElement);
  const x = (i: number) => i * w / (flights[0].frames.length - 1);
  const y = (q: number) => h - 2 - (h - 9) * (feed ? q : wet ? (q + 22) / 72 : q / 70);
  ctx.fillStyle = '#122538'; ctx.fillRect(0, 0, w, h);
  ctx.font = '12px system-ui';
  ctx.fillStyle = colours[0];
  if (feed) {
    ctx.fillStyle = '#acc3d7';
    ctx.fillText('Thrust · %', 10, h - 10);
    ctx.fillText('100', w - 32, 23);
  } else if (wet) {
    ctx.fillStyle = '#acc3d7';
    ctx.fillRect(0, y(0), w, 1);
    ctx.fillText('ΔP · kPa', 10, 14);
    ctx.fillText('0', w - 14, y(0) - 4);
  } else ctx.fillText('Dynamic pressure · kPa', 10, 17);
  const normal = flights[0], peak = normal.peak;
  if (!feed) ctx.fillText(wet ? 'Max Q' : 'Peak ' + normal.frames[peak].q.toFixed(1), Math.max(10, x(peak) - 65), h - 9);
  if (wet && !feed) ctx.fillRect(x(peak), 0, 1, h);
  for (const k of selected.slice().reverse()) {
    ctx.beginPath(); ctx.strokeStyle = colours[k]; ctx.lineWidth = 2;
    flights[k].frames.forEach((f, i) => ctx.lineTo(x(i), y(feed ? f.delivered : wet ? f.inside - f.outside : f.q)));
    ctx.stroke();
  }
  ctx.fillStyle = 'white';
  ctx.fillRect(x(tick) - 1, 0, 2, h);
}

function replay(craft: Craft, flights: Flight[]) {
  const draw = projection(craft);
  let angle = -0.24, tick = 0, beams = false, rescue = false;
  let playing = false, last = 0, animation = 0;
  slider.max = String(flights[0].frames.length - 1);
  const panels = [0, 1, 2].map(() => {
    const node = document.createElement('article');
    node.innerHTML = '<div class="title"><div class="row"><h2></h2><span class="status"></span></div>' +
      '<div class="note"></div></div><canvas class="view"></canvas><div class="stats">' +
      (feed ? ['Thrust', 'Fuel flow', 'Tank pressure', 'Altitude', 'Yielded', 'Broken'] :
      ['Q', wet ? 'Gas space' : 'G load', 'ΔP', 'Compression', 'Yielded', 'Broken']).map((label, i) =>
        '<div><small>' + label + '</small><b class="' + (['q','','','','yield','broken'][i]) + '"></b></div>').join('') + '</div>';
    el('flights').append(node);
    const canvas = node.querySelector('canvas')!;
    canvas.onpointerdown = e => canvas.setPointerCapture(e.pointerId);
    canvas.onpointermove = e => {
      if (canvas.hasPointerCapture(e.pointerId)) { angle += e.movementX * 0.015; paint(); }
    };
    const stats = node.querySelectorAll('b');
    return (k: number, i: number) => {
      const { name, frames } = flights[k];
      const f = frames[Math.min(i, frames.length - 1)];
      const stopped = i >= frames.length - 1 && frames.length < flights[0].frames.length;
      const title = node.querySelector('h2')!, status = node.querySelector<HTMLElement>('.status')!;
      title.textContent = name;
      title.style.color = colours[k];
      status.textContent = f.broken ? 'Torn' : f.yielded ? 'Yielded' : 'Intact';
      status.style.color = f.broken ? 'var(--red)' : f.yielded ? 'var(--amber)' : 'var(--teal)';
      const limited = f.delivered + 1e-6 < f.requested;
      const note = node.querySelector<HTMLElement>('.note')!;
      if (feed) note.style.color = f.tripped ? 'var(--red)' : limited ? 'var(--amber)' : 'var(--dim)';
      note.textContent = feed ?
        Math.round(100 * f.requested) + '% commanded · ' +
        (f.tripped ? 'Engine cutoff' : limited ? 'Flow restricted' : k === 1 ? 'Limit disabled' : 'Normal flow') :
        wet ?
        (k === 1 ? (f.broken ? 'Shell breached' : 'No gas supply') : 'Bottle ' + f.reserveKg.toFixed(1) + ' kg left') +
        ' · in tank ' + f.gasKg.toFixed(1) + ' kg gas' :
        k === 2 ? 'Crosswind ' + f.wind.toFixed(0) + ' m/s  ·  layer at 8.5 km' :
        k === 0 ? 'Relief valve · calm air' : f.venting ? 'Venting to ambient · calm air' : 'Valve opens at 7.1 km';
      canvas.dataset.end = (frames.length * STEP_SECONDS).toFixed(2);
      draw(canvas, f, angle, beams, stopped);
      const values = feed ? [Math.round(f.delivered * 100) + '%', (f.burnKg / STEP_SECONDS).toFixed(1) + ' kg/s',
        f.inside.toFixed(1) + ' kPa', Math.round(f.altitude) + ' m', String(f.yielded), String(f.broken)] :
        [f.q.toFixed(1) + ' kPa', wet ? f.gasM3.toFixed(1) + ' m³' : f.g.toFixed(2) + ' g', (f.inside - f.outside).toFixed(1) + ' kPa',
        f.compression.toFixed(2) + ' ×', String(f.yielded), String(f.broken)];
      stats.forEach((s, j) => s.textContent = values[j]);
    };
  });

  function paint() {
    const i = Math.min(+slider.max, Math.round(tick));
    slider.value = String(i);
    el('clock').textContent = ((i + 1) * STEP_SECONDS).toFixed(2) + ' s';
    const selected = [0, 1, !wet && rescue ? 3 : 2];
    panels.forEach((show, j) => show(selected[j], i));
    graph(flights, selected, i);
  }
  function pause() { cancelAnimationFrame(animation); playing = false; el('play').textContent = 'Play'; }
  function seek(to: number) { pause(); tick = to; paint(); }
  function animate(now: number) {
    if (!playing) return;
    // Use the animation clock for both timestamps. The first callback
    // can have a timestamp earlier than a click's performance.now().
    const elapsed = last ? now - last : 0;
    tick = Math.min(+slider.max, tick + elapsed / 1000 * Number(speed.value) / STEP_SECONDS);
    last = now;
    paint();
    if (tick >= +slider.max) pause();
    else animation = requestAnimationFrame(animate);
  }
  el('play').onclick = () => {
    if (playing) { pause(); return; }
    if (tick >= +slider.max) tick = 0;
    playing = true;
    el('play').textContent = 'Pause';
    last = 0;
    animation = requestAnimationFrame(animate);
  };
  slider.oninput = () => seek(+slider.value);
  el('peak').onclick = () => seek(feed ? flights[2].frames.findIndex(f => f.tripped) : flights[0].peak);
  el('fold').onclick = () => seek(flights[1].breakAt);
  el('end').onclick = () => seek(+slider.max);
  el('rotate').onclick = () => { angle += Math.PI / 2; paint(); };
  el('structure').onclick = () => {
    beams = !beams; el('structure').setAttribute('aria-pressed', String(beams)); paint();
  };
  el('rescue').onclick = () => {
    rescue = !rescue; el('rescue').setAttribute('aria-pressed', String(rescue)); paint();
  };
  window.onresize = paint;
  if (stepped) Object.assign(window, {
    launchShot: (seconds: number, yaw: number) => {
      angle = yaw;
      seek(Math.max(0, Math.round(seconds / STEP_SECONDS) - 1));
    },
  });
  el('loading').hidden = true;
  el('replay').hidden = false;
  paint();
  document.documentElement.dataset.ready = '1';
}

async function prepare() {
  const core = await Core.load(await (await fetch('./beam_core.wasm')).arrayBuffer());
  const trial = launches(core, feed ? 'feed' : wet);
  for (;;) {
    const result = trial.next();
    if (result.done) {
      replay(result.value.craft, result.value.flights);
      return;
    }
    el('loading').textContent = 'Simulating · ' + result.value.name + ' · ' + result.value.seconds.toFixed(0) + ' / ' + (feed ? feedDuration : duration) + ' s';
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}
prepare().catch(error => { el('loading').textContent = String(error); throw error; });
