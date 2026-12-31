// The start screen: a speedboat seen from above drives over the sea while the
// app connects, with white foam behind it. When the app is ready the boat
// speeds off and its path cuts the water open down the middle, over the app.
// Loaded right after #startup-loading, long before the app itself.
const startBoat = (() => {
  const el = document.getElementById('startup-loading'), canvas = el?.querySelector('canvas'), view = canvas?.getContext('2d');
  if(!view) return { open: x => x.remove() };
  const still = matchMedia('(prefers-reduced-motion:reduce)').matches, OPEN = 1250;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const SEA = dark ? ['#0d4a50', '#072b31'] : ['#43d9cb', '#17aaa3'];
  let c = view, W, H, L, picture, water, last = 0, from = 0, foam = [], owed = 0;
  // The same "random" for the same number, so that waves and foam don't jump about.
  const rnd = n => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
  function size(){
    const d = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight; L = Math.min(190, Math.max(124, W * .13));
    canvas.width = W * d; canvas.height = H * d; c.setTransform(d, 0, 0, d, 0, 0);
    // The boat and the colour of the sea are drawn once, and used in every picture.
    picture = document.createElement('canvas'); picture.width = L * 1.3 * d; picture.height = L * .5 * d;
    c = picture.getContext('2d'); c.scale(d, d); c.translate(L * .15, L * .25); boat(); c = view;
    water = c.createLinearGradient(0, 0, 0, H); water.addColorStop(0, SEA[0]); water.addColorStop(1, SEA[1]);
  }
  const round = (x, y, w, h, r) => { c.beginPath(); c.roundRect ? c.roundRect(x, y, w, h, r) : c.rect(x, y, w, h); };
  function sea(time){
    c.fillStyle = water; c.fillRect(0, 0, W, H);
    // Soft light and shade on the water, moving past the boat.
    const wide = W + 320, many = Math.min(60, Math.round(W * H / 9000));
    for(let i = 0; i < many; i++){
      const x = ((rnd(i) * wide - time * (.11 + rnd(i + 50) * .05)) % wide + wide) % wide - 160, y = rnd(i + 99) * H;
      c.fillStyle = i % 3 ? `rgba(255,255,255,${dark ? .035 : .11})` : 'rgba(0,60,66,.07)';
      c.beginPath(); c.ellipse(x, y + Math.sin(time / 700 + i) * 3, 34 + rnd(i + 7) * 60, 3 + rnd(i + 3) * 6, 0, 0, 7); c.fill();
    }
  }
  function wake(x, y, length){
    // The churned water right behind the engines, wider and thinner further back.
    const g = c.createLinearGradient(x, 0, x - length, 0);
    g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(.35, 'rgba(255,255,255,.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.beginPath(); c.moveTo(x, y - L * .07); c.quadraticCurveTo(x - length * .4, y - L * .16, x - length, y - L * .3);
    c.lineTo(x - length, y + L * .3); c.quadraticCurveTo(x - length * .4, y + L * .16, x, y + L * .07); c.fill();
    for(const side of [-1, 1]){ // the two bow waves
      const b = c.createLinearGradient(x + L * .7, 0, x - length * .7, 0);
      b.addColorStop(0, 'rgba(255,255,255,.9)'); b.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = b; c.beginPath(); c.moveTo(x + L * .78, y + side * L * .1); c.quadraticCurveTo(x + L * .2, y + side * L * .26, x - length * .7, y + side * L * .8);
      c.quadraticCurveTo(x + L * .1, y + side * L * .36, x + L * .78, y + side * L * .1); c.fill();
    }
  }
  function move(step, x, y, speed){
    owed += step * .16 * speed;
    for(; owed > 1 && foam.length < 320; owed--){
      const bow = Math.random() < .28, side = Math.random() < .5 ? -1 : 1;
      foam.push(bow ? { x: x + L * (.3 + Math.random() * .35), y: y + side * L * .2, vy: side * (.03 + Math.random() * .03), r: 1 + Math.random() * 2, age: 0, life: 700 + Math.random() * 500 }
        : { x: x - Math.random() * 6, y: y + (Math.random() - .5) * L * .22, vy: (Math.random() - .5) * .05, r: 1.5 + Math.random() * 4, age: 0, life: 900 + Math.random() * 900 });
    }
    foam = foam.filter(b => (b.age += step) < b.life && b.x > -20);
    for(const b of foam){ if(!from) b.x -= step * .19; b.y += b.vy * step; }
  }
  function bubbles(){
    for(const b of foam){
      const u = b.age / b.life, r = b.r * (1 + u * 1.3);
      c.globalAlpha = (1 - u) * .9; c.fillStyle = '#fff'; c.beginPath(); c.arc(b.x, b.y, r, 0, 7); c.fill();
      if(r > 3){ c.globalAlpha *= .5; c.fillStyle = SEA[0]; c.beginPath(); c.arc(b.x + r * .15, b.y + r * .15, r * .55, 0, 7); c.fill(); } // hollow, like a bubble
    }
    c.globalAlpha = 1;
  }
  function boat(){ // from its back at 0, pointing to the right
    c.save(); c.scale(L / 200, L / 200);
    const hull = (o = 0) => { c.beginPath(); c.moveTo(o, -29 + o); c.quadraticCurveTo(70, -38 + o, 125, -30 + o); c.quadraticCurveTo(172, -20 + o * .6, 200 - o * 2, 0); c.quadraticCurveTo(172, 20 - o * .6, 125, 30 - o); c.quadraticCurveTo(70, 38 - o, o, 29 - o); c.quadraticCurveTo(o - 5, 0, o, -29 + o); c.closePath(); };
    c.save(); c.translate(-3, 9); c.filter = 'blur(4px)'; c.fillStyle = 'rgba(0,40,46,.35)'; hull(); c.fill(); c.restore();
    for(const s of [-13, 13]){ // two outboard engines
      c.fillStyle = '#1b2b31'; round(-17, s - 7, 22, 14, 5); c.fill();
      c.fillStyle = '#4c626a'; round(-13, s - 4, 11, 8, 3); c.fill();
    }
    let g = c.createLinearGradient(0, -34, 0, 34); g.addColorStop(0, '#fff'); g.addColorStop(.55, '#f3f8f9'); g.addColorStop(1, '#bfd2d6');
    c.fillStyle = g; hull(); c.fill();
    c.lineWidth = 3; c.strokeStyle = '#0a6b66'; hull(3.5); c.stroke();
    g = c.createLinearGradient(110, 0, 192, 0); g.addColorStop(0, '#e2ecee'); g.addColorStop(1, '#fff'); // front deck
    c.fillStyle = g; c.beginPath(); c.moveTo(118, -23); c.quadraticCurveTo(162, -16, 186, 0); c.quadraticCurveTo(162, 16, 118, 23); c.closePath(); c.fill();
    c.fillStyle = '#2dd4c4'; c.beginPath(); c.moveTo(134, -4); c.lineTo(180, 0); c.lineTo(134, 4); c.closePath(); c.fill();
    c.fillStyle = '#c9a779'; round(8, -24, 104, 48, 8); c.fill(); // the wooden floor
    c.strokeStyle = 'rgba(90,58,24,.28)'; c.lineWidth = 1; for(let i = -18; i <= 18; i += 6){ c.beginPath(); c.moveTo(10, i); c.lineTo(110, i); c.stroke(); }
    for(const [sx, sy, w, h] of [[14, -20, 13, 40], [36, -21, 14, 17], [36, 4, 14, 17], [82, -20, 13, 15], [82, 5, 13, 15]]){ // seats
      c.fillStyle = 'rgba(60,36,10,.3)'; round(sx - 1, sy + 2, w, h, 4); c.fill();
      c.fillStyle = '#fff'; round(sx, sy, w, h, 4); c.fill(); c.fillStyle = '#2dd4c4'; round(sx + 4, sy + 2.5, w - 6, h - 5, 3); c.fill();
    }
    g = c.createLinearGradient(56, -20, 78, 20); g.addColorStop(0, '#fff'); g.addColorStop(1, '#d5e3e6'); // the roof
    c.fillStyle = 'rgba(40,24,6,.28)'; round(53, -22, 27, 48, 7); c.fill(); c.fillStyle = g; round(54, -24, 25, 48, 7); c.fill();
    c.fillStyle = '#0c3b42'; c.beginPath(); c.moveTo(104, -25); c.quadraticCurveTo(130, -16, 130, 0); c.quadraticCurveTo(130, 16, 104, 25); c.quadraticCurveTo(116, 12, 116, 0); c.quadraticCurveTo(116, -12, 104, -25); c.fill(); // the windscreen
    c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = 2; c.beginPath(); c.moveTo(112, -18); c.quadraticCurveTo(123, -11, 124, -2); c.stroke();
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
    wake(x, y, Math.max(home + 40, W * .6));
    move(step, x, y, from ? 3 : 1); bubbles();
    if(from) cut(x - 4, y, u, now);
    if(x < W + 40){ c.save(); c.translate(x, y); c.rotate(Math.sin(now / 610) * .018); c.drawImage(picture, -L * .15, -L * .25, L * 1.3, L * .5); c.restore(); }
  }
  let going = true;
  const loop = now => { if(!going) return; draw(now); requestAnimationFrame(loop); };
  size(); addEventListener('resize', size);
  // The foam is already there in the first picture.
  for(let i = 0; i < 40; i++) move(40, (W - L) / 2, H / 2, 1);
  draw(performance.now());
  canvas.style.opacity = 1;
  if(!still) requestAnimationFrame(loop);
  return { open(screen){
    const done = () => { going = false; removeEventListener('resize', size); screen.remove(); };
    if(still || document.hidden) return done();
    screen.classList.add('open');
    from = performance.now();
    setTimeout(done, OPEN);
  } };
})();
