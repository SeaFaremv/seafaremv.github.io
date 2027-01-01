// The start screen: a motor yacht seen from above drives over the sea while the
// app connects, with white foam behind it. When the app is ready the boat
// speeds off and its path cuts the water open down the middle, over the app.
// Loaded right after #startup-loading, long before the app itself.
const startBoat = (() => {
  const el = document.getElementById('startup-loading'), canvas = el?.querySelector('canvas'), view = canvas?.getContext('2d');
  if(!view) return { open: x => x.remove() };
  const still = matchMedia('(prefers-reduced-motion:reduce)').matches, OPEN = 1250, NAME = 1400;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const SEA = dark ? ['#0d4a50', '#072b31'] : ['#1fa59d', '#0b6f6d'];
  let c = view, W, H, L, picture, water, deep, ripples, lace, wakeMask, wakePart, wakeBack, last = 0, from = 0, foam = [], owed = 0;
  // The same "random" for the same number, so that waves and foam don't jump about.
  const rnd = n => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
  function size(){
    const d = Math.min(devicePixelRatio || 1, 2);
    // The screen as it is drawn. An iPhone's home screen app says a shorter
    // innerHeight when it opens, and the boat then sat above its own foam.
    W = el.clientWidth || innerWidth; H = el.clientHeight || innerHeight; L = Math.min(300, Math.max(Math.min(210, W * .56), W * .2));
    el.style.setProperty('--boat', `${L}px`);
    canvas.width = W; canvas.height = H; // water and foam are soft: no need for every dot of the screen
    // The boat is sharp. It is drawn once and then only moved, as a layer of its own.
    picture?.remove(); picture = document.createElement('canvas'); picture.width = L * 1.3 * d; picture.height = L * .5 * d;
    c = picture.getContext('2d'); c.scale(d, d); c.translate(L * .15, L * .25); boat(d); c = view;
    picture.style.cssText = `position:absolute;left:0;top:0;width:${picture.width / d}px;height:${picture.height / d}px;opacity:1;will-change:transform`;
    canvas.after(picture);
    foamShape();
    deep = layer(W / 3, H / 3); deep.getContext('2d').scale(deep.width / W, deep.height / H);
    water = c.createLinearGradient(0, 0, 0, H); water.addColorStop(0, SEA[0]); water.addColorStop(1, SEA[1]);
  }
  const round = (x, y, w, h, r) => { c.beginPath(); c.roundRect ? c.roundRect(x, y, w, h, r) : c.rect(x, y, w, h); };
  const layer = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.ceil(w), height: Math.ceil(h) });
  const soft = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
  // Smooth noise from 0 to 1, at any place, that starts again after w and h.
  function noises(w, h){
    const made = {};
    return (x, y, size, seed) => {
      const nx = w / size, ny = h / size, at = made[size + '/' + seed] ||= Float32Array.from({ length: nx * ny }, (_, i) => rnd(i + seed * 991));
      const u = x / size + nx * 4, v = y / size + ny * 4, i = Math.floor(u), j = Math.floor(v), fx = u - i, fy = v - j, a = fx * fx * (3 - 2 * fx), b = fy * fy * (3 - 2 * fy);
      const i0 = i % nx, i1 = (i + 1) % nx, j0 = j % ny * nx, j1 = (j + 1) % ny * nx;
      return (at[i0 + j0] * (1 - a) + at[i1 + j0] * a) * (1 - b) + (at[i0 + j1] * (1 - a) + at[i1 + j1] * a) * b;
    };
  }
  // A picture, made point by point: paint(x, y, put) puts red, green, blue, alpha.
  function painted(w, h, paint){
    const t = layer(w, h), k = t.getContext('2d'), image = k.createImageData(t.width, t.height), to = image.data;
    let n = 0;
    const put = (r, g, b, a) => { to[n] = r; to[n + 1] = g; to[n + 2] = b; to[n + 3] = a; };
    for(let y = 0; y < t.height; y++) for(let x = 0; x < t.width; x++, n += 4) paint(x, y, put);
    k.putImageData(image, 0, 0);
    return t;
  }
  // The two pictures of the water, which go on where they end: soft light and
  // shade, and foam: white threads with holes between them.
  function textures(){
    const n = noises(64, 64), m = noises(256, 128), thread = v => 1 - Math.abs(2 * v - 1);
    ripples = painted(64, 64, (x, y, put) => {
      const v = n(x, y, 16, 1) * .5 + n(x, y, 8, 2) * .3 + n(x, y, 4, 3) * .2;
      if(v > .5) put(190, 255, 246, (v - .5) * 330); else put(0, 40, 48, (.5 - v) * 420);
    });
    lace = painted(256, 128, (x, y, put) => {
      // Pushed about by a slower noise, so that it curls like churned water.
      const a = x + (m(x, y, 32, 11) - .5) * 30 + (m(x, y, 8, 12) - .5) * 9, b = y + (m(x, y, 32, 13) - .5) * 30 + (m(x, y, 8, 14) - .5) * 9;
      const v = thread(m(a, b, 16, 4)) * .42 + thread(m(a, b, 8, 5)) * .33 + thread(m(a, b, 4, 6)) * .25, light = m(b, a, 16, 7) * .5 + m(a, b, 4, 8) * .5;
      put(196 + light * 70, 224 + light * 36, 232 + light * 28, 255 * soft(.42, .74, v));
    });
  }
  // The sea is soft, so it is drawn small and stretched.
  function sea(time){
    const k = deep.getContext('2d');
    k.globalAlpha = 1; k.fillStyle = water; k.fillRect(0, 0, W, H);
    for(const [wide, high, speed, alpha] of [[420, 190, .12, dark ? .3 : .55], [230, 90, .17, dark ? .2 : .35]]){
      k.globalAlpha = alpha;
      for(let x = -(time * speed % wide); x < W; x += wide) for(let y = 0; y < H; y += high) k.drawImage(ripples, x, y, wide, high);
    }
    c.drawImage(deep, 0, 0, W, H);
  }
  // Where there is foam: along both sides from the bow, and behind the engines.
  // Made once; the threads of foam run through it.
  function foamShape(){
    wakeBack = Math.max(W, 2.4 * L);
    const DOT = 5, w = Math.round((wakeBack + L) / DOT), h = Math.round(L * 2.6 / DOT), n = noises(1024, 512);
    wakeMask = painted(w, h, (i, j, put) => {
      // The edges are rough, and more so further back.
      const x = (i * DOT - wakeBack) / L, rough = ((n(i, j, 16, 21) - .5) * .09 + (n(i, j, 4, 22) - .5) * .1) * Math.min(1.5, 1 - x), v = Math.abs(Math.abs(j + .5 - h / 2) * DOT / L + rough), d = .93 - x, e = -x;
      const wave = d > 0 ? soft(1, .1, Math.abs(v - .05 - .43 * Math.sqrt(d)) / (.04 + .2 * Math.pow(d, .7))) * Math.exp(-d * .22) : 0;
      const wash = e > -.05 ? soft(1, .3, v / (.1 + .11 * Math.max(0, e))) * Math.exp(-Math.max(0, e) * .22) : 0, between = d > 0 && v < .03 + .43 * Math.sqrt(d) ? .16 * soft(0, .8, e) : 0;
      put(255, 255, 255, 255 * Math.max(wave, wash, between) * soft(0, .12, i / w));
    });
    wakePart = layer(wakeBack + L, L * 2.6);
  }
  function wake(x, y, time){
    const k = wakePart.getContext('2d'), w = wakePart.width, h = wakePart.height;
    k.globalCompositeOperation = 'source-over'; k.clearRect(0, 0, w, h);
    for(const [wide, high, speed] of [[L * 1.5, L * .87, .2], [L * .9, L * .52, .26]])
      for(let at = -(time * speed % wide); at < w; at += wide) for(let top = 0; top < h; top += high) k.drawImage(lace, at, top, wide + 1, high + 1);
    k.globalCompositeOperation = 'destination-in'; k.drawImage(wakeMask, 0, 0, w, h);
    k.globalCompositeOperation = 'destination-over'; k.globalAlpha = .42; k.drawImage(wakeMask, 0, 0, w, h); k.globalAlpha = 1;
    c.drawImage(wakePart, x - wakeBack, y - h / 2);
  }
  function move(step, x, y, speed){
    owed += step * .2 * speed;
    for(; owed > 1 && foam.length < 320; owed--){
      const bow = Math.random() < .28, side = Math.random() < .5 ? -1 : 1;
      foam.push(bow ? { x: x + L * (.3 + Math.random() * .35), y: y + side * L * .2, vy: side * (.03 + Math.random() * .03), r: .5 + Math.random() * 1.1, age: 0, life: 700 + Math.random() * 500 }
        : { x: x - Math.random() * 6, y: y + (Math.random() - .5) * L * .22, vy: (Math.random() - .5) * .05, r: .6 + Math.random() * 1.9, age: 0, life: 900 + Math.random() * 900 });
    }
    foam = foam.filter(b => (b.age += step) < b.life && b.x > -20);
    for(const b of foam){ if(!from) b.x -= step * .19; b.y += b.vy * step; }
  }
  function spray(){
    c.fillStyle = '#fff';
    for(const b of foam){
      const u = b.age / b.life;
      c.globalAlpha = (1 - u) * .8; c.beginPath(); c.arc(b.x, b.y, b.r * (1 + u * .8), 0, 7); c.fill();
    }
    c.globalAlpha = 1;
  }
  function boat(d){ // from its back at 0, pointing to the right
    c.save(); c.scale(L / 200, L / 200);
    const fill = (style, x0, y0, x1, y1) => { if(typeof style === 'string') c.fillStyle = style; else { const g = c.createLinearGradient(x0, y0, x1, y1); style.forEach(([at, v]) => g.addColorStop(at, v)); c.fillStyle = g; } c.fill(); };
    const line = (v, wide) => { c.strokeStyle = v; c.lineWidth = wide; c.stroke(); };
    // A shape that is the same on both sides: from the back, over the top, to its front.
    const both = (x, half, curves, tip) => { c.beginPath(); c.moveTo(x, half); for(const [a, b, e, f] of curves) c.quadraticCurveTo(a, b, e, f); if(tip) c.lineTo(tip, 0); const pts = [[x, half], ...curves]; for(let i = curves.length; i > 0; i--){ const [a, b] = curves[i - 1], to = pts[i - 1].slice(-2), at = pts[i].slice(-2); if(i === curves.length) c.lineTo(at[0], -at[1]); c.quadraticCurveTo(a, -b, to[0], -to[1]); } c.closePath(); };
    const hull = o => both(6 + o, 27 - o, [[60, 32 - o, 112, 29.5 - o], [158, 25 - o, 200 - o * 2.2, 0]]);
    // Everything that stands up throws a small shadow to the lower left, as the sun is in front.
    const raised = (v, far, blur, f) => { c.save(); c.shadowColor = v; c.shadowBlur = blur * L / 200 * d; c.shadowOffsetX = -far * L / 200 * d; c.shadowOffsetY = far * 1.2 * L / 200 * d; f(); c.restore(); };
    raised('rgba(0,32,38,.6)', 4, 9, () => { hull(0); fill('#e9eff0'); });
    // The bathing platform with its wooden floor.
    raised('rgba(0,32,38,.4)', 1, 3, () => { round(-7, -24, 20, 48, 4); fill('#dfe6e7'); });
    round(-5, -22, 12, 44, 2.5); fill([[0, '#b98d5c'], [1, '#a27646']], 0, -22, 0, 22);
    c.beginPath(); for(let y = -18.5; y < 21; y += 3.5){ c.moveTo(-4.5, y); c.lineTo(6.5, y); } line('rgba(60,34,10,.35)', .5);
    // The hull: lit from above, its far side in the shade, with a turquoise line.
    hull(0); fill([[0, '#fff'], [.5, '#f7fafa'], [.8, '#dfe7e9'], [1, '#a9bdc2']], 0, -31, 0, 31);
    hull(1.6); line('#18b5a9', 1.1);
    hull(4); fill([[0, '#fdfefe'], [.6, '#f1f5f5'], [1, '#d3dee0']], 0, -28, 0, 28); line('rgba(70,98,106,.45)', .6);
    // The rail around the front.
    both(96, 26.5, [[150, 24, 191, 1.5]]); line('rgba(255,255,255,.95)', 1); both(96, 27.2, [[151, 24.5, 192, 1.5]]); line('rgba(60,84,92,.4)', .4);
    for(const [x, y] of [[104, 26.3], [120, 24.8], [136, 21.7], [152, 17.2], [168, 11.3]]) for(const s of [-1, 1]){ c.beginPath(); c.arc(x, y * s, .9, 0, 7); fill('#51666d'); }
    // Front deck: sun bed, hatch and anchor.
    both(135, 15.5, [[152, 14.5, 168, 7]]); fill('rgba(70,84,84,.28)');
    raised('rgba(60,60,50,.4)', .7, 2, () => { both(136, 14.5, [[152, 13.5, 166, 6.5]]); fill([[0, '#d3c3a9'], [1, '#b8a486']], 136, -14, 150, 14); });
    c.beginPath(); c.moveTo(137, 0); c.lineTo(166, 0); c.moveTo(151, -12.5); c.lineTo(151, 12.5); line('rgba(92,74,48,.45)', .7);
    round(137.5, -13, 4, 11.5, 1.8); fill('#e8dcc8'); round(137.5, 1.5, 4, 11.5, 1.8); fill('#e2d5bf');
    round(169, -3.5, 7, 7, 1.6); fill('#f6f9f9'); line('rgba(70,98,106,.5)', .5); round(170.2, -2.3, 4.6, 4.6, 1); fill([[0, '#3d6470'], [1, '#12303a']], 170, -2, 175, 2);
    c.beginPath(); c.moveTo(180, 0); c.lineTo(194, 0); line('#6d8087', 1.3); c.beginPath(); c.arc(181, 0, 1.7, 0, 7); fill('#8ea0a6');
    // The cockpit at the back, open to the sky: floor, sofa, table and the sun bed over the engines.
    round(36, -20.5, 30, 41, 4); fill([[0, '#9a7a53'], [1, '#c6a273']], 36, 0, 66, 0);
    c.beginPath(); for(let y = -17; y < 20; y += 3.4){ c.moveTo(37, y); c.lineTo(65, y); } line('rgba(70,42,14,.3)', .5);
    raised('rgba(40,26,8,.5)', .8, 2, () => { round(37, -19.5, 8, 39, 3); fill('#efe7da'); round(44, -19.5, 15, 7.5, 3); fill('#efe7da'); });
    round(38.5, -18, 2.4, 36, 1.2); fill('#d2c2a6'); c.beginPath(); for(const y of [-9, 0, 9]){ c.moveTo(38, y); c.lineTo(45, y); } line('rgba(92,74,48,.35)', .5);
    raised('rgba(40,26,8,.45)', .8, 2, () => { round(49, -6, 8, 13, 2); fill([[0, '#c08c52'], [1, '#9c6b36']], 49, -6, 57, 7); });
    raised('rgba(40,60,66,.45)', 1, 3, () => { round(13, -19.5, 23, 39, 4); fill([[0, '#fff'], [1, '#d9e2e4']], 0, -19, 0, 19); });
    round(15.5, -17, 18, 34, 3); line('rgba(70,98,106,.3)', .5); round(17, -2, 12, 4, 2); fill([[0, '#0f2c36'], [1, '#31525d']], 17, 0, 29, 0);
    // Glass: the side windows and the big windscreen with the sky in it.
    both(62, 22.5, [[96, 24.5, 124, 18], [136, 11, 136, 0]]); fill('#eef3f4'); line('rgba(70,98,106,.35)', .5);
    both(66, 20.8, [[96, 22.8, 121, 16.8], [132.5, 10, 132.5, 0]]); fill([[0, '#0a2029'], [.55, '#143642'], [1, '#2f5f6e']], 66, 0, 132, 0);
    c.save(); both(104, 20, [[116, 18, 121, 16], [131.5, 10, 131.5, 0]]); c.clip();
    c.beginPath(); c.moveTo(104, -22); c.lineTo(128, -22); c.lineTo(116, 2); c.lineTo(104, 2); c.closePath(); fill([[0, 'rgba(190,232,240,.5)'], [1, 'rgba(190,232,240,.05)']], 122, -20, 106, 0);
    c.beginPath(); c.moveTo(122, 22); c.lineTo(127, 22); c.lineTo(133, 6); c.lineTo(130, 4); c.closePath(); fill('rgba(190,232,240,.22)'); c.restore();
    c.beginPath(); c.moveTo(105, 0); c.lineTo(132, 0); c.moveTo(105, -19); c.lineTo(108, -7); c.moveTo(105, 19); c.lineTo(108, 7); line('rgba(225,236,238,.75)', .8);
    // The hard roof over the middle, with an open hatch and the radar.
    raised('rgba(0,22,28,.7)', 2, 5, () => { both(61, 17.5, [[64, 19.5, 92, 18.5], [107, 16, 107, 0]]); fill('#f4f8f8'); });
    both(61, 17.5, [[64, 19.5, 92, 18.5], [107, 16, 107, 0]]); fill([[0, '#fff'], [.45, '#f6f9f9'], [1, '#c6d3d6']], 70, -19, 84, 19);
    both(65, 14.5, [[78, 16, 91, 15], [102, 12.5, 102, 0]]); line('rgba(90,118,126,.28)', .6);
    round(83, -8.5, 13, 17, 2.5); fill([[0, '#12333e'], [1, '#3b6a78']], 83, 8, 96, -8); line('rgba(255,255,255,.9)', .9); c.beginPath(); c.moveTo(85, -7); c.lineTo(91, -7); c.lineTo(86, 7); c.lineTo(85, 7); c.closePath(); fill('rgba(205,240,246,.25)');
    raised('rgba(0,22,28,.5)', 1.2, 2.5, () => { round(67, -14, 4, 28, 2); fill('#fbfdfd'); c.beginPath(); c.arc(69, 0, 4.6, 0, 7); fill('#fff'); });
    c.beginPath(); c.arc(69, 0, 2.8, 0, 7); line('rgba(90,118,126,.4)', .5);
    c.restore();
  }
  // The water opens behind the boat: a wedge from its back, wider all the time.
  function cut(x, y, u, time){
    const slope = Math.min(1, u * 5) * (.13 + 1.9 * u * u * u), gap = at => Math.max(0, (x - at) * slope), wave = (at, side) => Math.sin(at / 23 + side * 2) * 5 + Math.sin(at / 9 + side) * 2.5;
    if(slope <= 0) return;
    const end = Math.min(x, W + 30), edge = side => { const p = []; for(let at = -20; at < end; at += 8) p.push([at, y + side * (gap(at) + Math.min(1, gap(at) / 30) * wave(at, side))]); p.push([end, y + side * gap(end)]); return p; };
    const up = edge(-1), down = edge(1);
    c.globalCompositeOperation = 'destination-out'; c.fillStyle = '#000'; c.beginPath();
    up.forEach(p => c.lineTo(...p)); down.reverse().forEach(p => c.lineTo(...p)); c.fill();
    c.globalCompositeOperation = 'source-over';
    for(const [side, line] of [[-1, up], [1, down]]) line.forEach(([px, py], i) => { // foam along both edges
      const n = Math.round(px / 8) + side * 500, size = Math.min(1, gap(px) / 24 + .25);
      for(let k = 0; k < 3; k++){
        c.globalAlpha = [.95, .75, .45][k]; c.fillStyle = '#fff';
        c.beginPath(); c.arc(px + rnd(n + k) * 8, py + side * (k * 7 + rnd(n + k * 9) * 6) * size, (7 - k * 1.7 + rnd(n + k * 5) * 3 + Math.sin(time / 90 + n + k)) * size, 0, 7); c.fill();
      }
    });
    c.globalAlpha = 1;
  }
  function draw(now){
    const step = Math.min(50, now - (last || now)), y = H / 2 + Math.sin(now / 520) * 3, home = (W - L) / 2;
    last = now;
    const u = from ? Math.min(1, (now - from) / OPEN) : 0, x = home + u * u * (W - home + 20) * 3.4;
    c.clearRect(0, 0, W, H);
    sea(now);
    wake(x, y, now);
    move(step, x, y, from ? 3 : 1); spray();
    if(from) cut(x - 4, y, u, now);
    picture.style.transform = `translate3d(${x - L * .15}px, ${y - L * .25}px, 0) rotate(${Math.sin(now / 610) * .018}rad)`;
  }
  let going = true;
  const began = performance.now();
  const loop = now => { if(!going) return; draw(now); requestAnimationFrame(loop); };
  textures(); size(); const fit = new ResizeObserver(() => { if(el.clientWidth && (el.clientWidth !== W || el.clientHeight !== H)){ size(); draw(last); } });
  fit.observe(el);
  // The foam is already there in the first picture.
  for(let i = 0; i < 40; i++) move(40, (W - L) / 2, H / 2, 1);
  draw(performance.now());
  canvas.style.opacity = 1;
  if(!still) requestAnimationFrame(loop);
  return { open(screen){
    const done = () => { going = false; fit.disconnect(); screen.remove(); };
    if(still || document.hidden) return done();
    // An app that is ready at once still lets the name come up first.
    setTimeout(() => {
      screen.classList.add('open');
      from = performance.now();
      setTimeout(done, OPEN);
    }, Math.max(0, NAME - (performance.now() - began)));
  } };
})();
