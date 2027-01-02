/* The round QR button in the middle of the bottom bar, open on every page.
   It reads a ticket, an agent's code or a boat's code and does what belongs to
   it. Also here: starting to board before the time. */
const SCAN_HOSTS = [location.origin, 'https://seeplan.viyafaari.app', 'https://seafaremv.github.io'];
// What a code is: { agent }, { ticket }, { boat, hash } or null.
function readCode(text){
  const s = String(text || '').trim(), agent = /^SEAFARE:AGENT:(\d{7})$/.exec(s), ticket = /^SEAFARE:([A-Z0-9]{10})$/i.exec(s);
  if(agent) return { agent: agent[1] };
  if(ticket) return { ticket: ticket[1].toUpperCase() };
  try{
    const url = new URL(s), [kind, id] = url.hash.slice(1).split('/');
    if(!SCAN_HOSTS.includes(url.origin) || !id) return null;
    if(kind === 't') return { ticket: id.toUpperCase() };
    if(kind === 'c' || kind === 'book') return { boat: decodeURIComponent(id), hash: url.hash.slice(1) };
  }catch(e){ /* not a link */ }
  return null;
}
function scanAnything(){
  openQrScanner({ title: 'Scan a QR code', hint: 'Point the camera at a ticket, an agent\u2019s code or a boat\u2019s code.', wrong: 'That doesn\u2019t look like a seePlan QR code. Try again.',
    onCode: text => { const what = readCode(text); if(what) setTimeout(() => scannedCode(what)); return !!what; } });
}
const scanFailed = e => { if(e.kept) return; console.error('scan failed', e); alert(t(e.status && e.status < 500 ? e.message : 'Could not load. Check your connection and try again.')); };
async function scannedCode(what){
  try{
    if(what.ticket) await scannedTicket(what.ticket);
    else if(what.agent) await scannedAgent(what.agent);
    else await scannedBoat(what);
  }catch(e){ scanFailed(e); }
  finally{ if(state.tab === 'booking' && !popupOpen()) booking.draw(); } // a page is not drawn while a question is open
}
async function scannedAgent(mobile){
  const speed = window.isSpeedboat?.() || window.ownsBoth?.();
  if(!isTripLead() || !speed) return askChoice(t('This is an agent\u2019s QR code'), t(speed ? 'Only the owner or a manager can add an agent.' : 'Agents sell seats on speedboats. You have no speedboat yet.'), [], null, t('OK'));
  if(!(await agentsOn())) return;
  if(state.tab !== 'agents'){ agents.show(''); location.hash = 'agents'; }
  await findAgent(mobile);
}
async function scannedBoat({ boat, hash }){
  const mine = state.role === 'owner' && (state.orgBoats || []).find(b => b.id === boat);
  if(mine) return await askChoice(mine.name || t('Your boat'), t('This is the QR code of your boat. Customers scan it to book or to send cargo.'), [{ label: t('Open this boat'), value: true, main: true }]) && openFleetBoat(boat);
  if(await askChoice(t('This is a boat\u2019s QR code'), t('Customers scan it to book or to send cargo. Open the customer page?'), [{ label: t('Open the customer page'), value: true, main: true }])) location.href = siteLink(hash);
}

/* ---------------- Tickets ---------------- */
// A page of a trip, from anywhere: on the owner's boat, or from the staff's own.
async function openBooking(boatId, view, arg){
  if(window.visiting?.()) await leaveVisit();
  if(state.role === 'owner' && !(await switchBoat(boatId))) return;
  booking.show(view, arg); booking.stale();
  if(state.tab === 'booking') render(); else location.hash = 'booking';
}
const NEXT = () => ({ label: t('Scan the next ticket'), value: 'next' });
async function scannedTicket(code){
  const r = await lookTicket(code), b = r.booking, x = r.trip;
  const trip = x ? `${(b ? bookedWay(x, b) : sfWay(x.stops))}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}` : '';
  const who = b ? `${b.name}, ${tf('Seat {n}', { n: b.people.map(p => p.seat).join(', ') })}\n${trip}` : trip;
  const ask = async (title, more, choices = [], close) => {
    const pick = await askChoice(title, more, choices, null, close || t('Close'));
    if(pick === 'next') scanAnything();
    else if(pick === 'ticket') await openBooking(x.boatId, 'ticket', `${x.id}|${b.id}`);
    else if(pick === 'trip') await openBooking(x.boatId, 'trip', x.id);
    return pick;
  };
  const open = main => ({ label: t('Open the ticket'), value: 'ticket', main });
  if(r.state === 'nosignal') return ask(t('No signal'), t('This ticket is not in the passenger lists on this phone. Scan it again when there is a signal.'), [NEXT()]);
  if(r.state === 'unknown') return ask(t('No such ticket'), t('This code is not a ticket of your company.'), [NEXT()]);
  if(r.state === 'wrong') return ask(t('For another trip'), `${trip}\n\n${t('You are not on this trip, so you can\u2019t board its passengers.')}`, [NEXT()]);
  if(r.state === 'cancelled') return ask(t('This ticket is cancelled'), who, [open(), NEXT()]);
  if(x.status === 'cancelled') return ask(t('This trip is cancelled'), who, [open(), NEXT()]);
  if(x.status === 'done' || x.late) return ask(t('This trip is finished'), who, [open(), NEXT()]);
  // Booked by the boat's own people: on board first, paid later.
  const owes = b.paidAt ? '' : tf('Not paid yet: {n}.', { n: bothWord(b.due, b.dueUsd) }), whoOwes = owes ? `${who}\n\n${owes}` : who;
  if(r.state === 'used') return ask(t('Already on board'), whoOwes, [open(), NEXT()]);
  if(r.state === 'unpaid') return ask(t('Not paid yet'), `${who}\n\n${b.payFirst ? `${t(whyFirst(b))}\n` : ''}${t(r.can.sell ? 'Take the payment first. Then the passengers can board.' : 'Ask the captain, a manager or the ticket office to take the payment.')}`, [open(r.can.sell), NEXT()]);
  if(!r.can.board) return ask(t(owes ? 'Not paid yet' : 'Good ticket'), `${whoOwes}\n\n${t(state.role === 'owner' ? '' : 'You can\u2019t board passengers. The owner can turn this on for you in the staff settings.')}`.trim(), [open(), NEXT()]);
  if(!x.boardOpen){
    const lead = startsBoarding(r.can), pick = await askChoice(t('Boarding has not started yet'), `${who}\n\n${notYet(x, r.can)}`, x.boardEarly ? [{ label: t(lead ? 'Start boarding now' : 'Ask to start boarding now'), value: true, main: true }] : [], null, t('OK'));
    if(!pick) return;
    if(!(await (lead ? startBoarding(x.id, true) : askBoarding(x.id)))) return;
    return lead ? scannedTicket(code) : undefined;
  }
  const left = b.people.filter(p => !p.boardedAt);
  const pick = await askChoice(tf(left.length === 1 ? 'Board {n}?' : 'Board {n} passengers?', { n: left.length === 1 ? left[0].name : left.length }), `${left.map(p => `${tf('Seat {n}', { n: p.seat })}: ${p.name}`).join('\n')}\n\n${trip}${owes ? `\n\n${owes} ${t('They can board now and pay later.')}` : ''}`,
    [{ label: t(left.length === 1 ? 'Yes, board' : 'Board all'), value: 'all', main: true }, ...(left.length > 1 ? [{ label: t('Choose who boards'), value: 'some' }] : [])], null, t('No'));
  if(pick === 'some') return openBooking(x.boatId, 'ticket', `${x.id}|${b.id}`);
  if(pick !== 'all') return;
  const sent = await seaSend(boardItem(x.id, b, left.map(p => p.id)));
  if(sent.later) showToast(t(LATER_TOAST), 3500);
  booking.stale(); if(state.tab === 'booking') booking.draw();
  return ask(t('On board'), `${left.map(p => p.name).join(', ')}\n${trip}${owes ? `\n\n${owes}` : ''}`, [{ ...NEXT(), main: true }, ...(owes && r.can.sell ? [open()] : []), { label: t('Open the trip'), value: 'trip' }]);
}

/* ---------------- Boarding before its time ---------------- */
// The owner, a manager, or a captain they let do it.
const startsBoarding = can => isTripLead() || !!(can && can.early);
const notYet = (x, can) => !x.boardEarly ? tf('Boarding starts at {time}. Scan the ticket again then.', { time: boardingWord(x) })
  : tf(startsBoarding(can) ? 'Boarding starts at {time}. You can start it now.' : x.boardAsk ? 'Boarding starts at {time}. {name} has asked to start it now. Wait for the owner or a manager, or scan the ticket again then.' : 'Boarding starts at {time}. Scan the ticket again then, or ask the owner and the manager to start it now.', { time: boardingWord(x), name: x.boardAsk && x.boardAsk.name });
async function askBoarding(id, b){
  const r = await booking.send('POST', `${tripPath(id)}/boarding/ask`, {}, { button: b, say: '' });
  if(r) showToast(t(r.open ? 'Boarding has started' : 'Sent to the owner and the manager. You get a notification when it can start.'), 5000);
  if(state.tab === 'booking') booking.draw();
  return r;
}
async function startBoarding(id, start, b){
  const r = await booking.send('POST', `${tripPath(id)}/boarding`, { start }, { button: b, say: '' });
  if(r) showToast(t(start || r.open ? 'Boarding has started' : 'They are told that it does not start yet'), 4000);
  if(state.tab === 'booking') booking.draw();
  return r;
}
// Opened from the notification: whoever may start it answers.
async function answerBoarding(id){
  try{
    const { trip: x, can } = await fleetGet(tripPath(id));
    if(!startsBoarding(can)) return;
    if(x.boardOpen || x.boardEarly === undefined) return x.boardBy ? showToast(tf('{name} has started boarding already', { name: x.boardBy }), 4000) : undefined;
    if(!x.boardEarly) return;
    const pick = await askChoice(t('Start boarding now?'), `${x.boardAsk ? `${tf('{name} asks for it.', { name: x.boardAsk.name })}\n` : ''}${sfWay(x.stops)}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}\n\n${tf('Otherwise boarding starts at {time}.', { time: boardingWord(x) })}`,
      [{ label: t('Yes, start boarding now'), value: 'yes', main: true }, ...(x.boardAsk ? [{ label: t('Not yet'), value: 'no' }] : [])], null, t('Close'));
    if(pick) await startBoarding(id, pick === 'yes');
  }catch(e){ scanFailed(e); }
  finally{ if(state.tab === 'booking') booking.draw(); }
}
// On the page of the trip and where tickets are scanned.
function boardingCard(x, can){
  if(!x.boardEarly || x.status !== 'open') return '';
  if(startsBoarding(can)) return x.boardAsk ? `<div class="fl-stop"><b>${esc(tf('{name} asks to start boarding now', { name: x.boardAsk.name }))}</b>${esc(tf('Otherwise boarding starts at {time}.', { time: boardingWord(x) }))}</div><div class="fl-pair" style="margin-bottom:12px;">${sfBtn(t('Start boarding now'), arDo('boardnow', x.id), 'btn-primary')}${sfBtn(t('Not yet'), arDo('boardlater', x.id))}</div>`
    : `${sfBtn(t('Start boarding now'), `${arDo('boardnow', x.id)} style="width:100%;margin-bottom:12px;"`)}`;
  if(!can.board) return '';
  return x.boardAsk ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(tf('{name} has asked to start boarding now. Wait for the owner or a manager.', { name: x.boardAsk.name }))}</p>` : sfBtn(t('Ask to start boarding now'), `${arDo('boardask', x.id)} style="width:100%;margin-bottom:12px;"`);
}

/* ---------------- The button ---------------- */
// In the middle of the bottom bar: the pages before it and those after it get
// the same width together.
function drawScanButton(){
  const bar = document.getElementById('tabs'), pages = [...bar.querySelectorAll('[data-tab]')];
  if(bar.querySelector('.scan-tab') || !pages.length || state.entryMode !== 'internal' || !INTERNAL_ROLES.includes(state.role)) return;
  const half = Math.ceil(pages.length / 2);
  pages.forEach((b, i) => b.style.setProperty('--w', (i < half ? pages.length - half : half) || 1));
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'scan-tab'; b.setAttribute('aria-label', t('Scan a QR code'));
  b.innerHTML = `<svg class="scan-edge" viewBox="0 0 140 60"><path/></svg><i>${uiIcon('qr')}</i><span>${t('Scan a QR code')}</span>`;
  b.addEventListener('click', scanAnything);
  pages[half - 1].after(b);
  shapeBar();
}
// The curve of the bar around the button: its size, how far its middle is under
// the edge, and the room around it. The corners of the curve are round too.
function shapeBar(){
  const small = innerWidth <= 350, d = small ? 54 : 64, y = small ? 9 : 12, r = d / 2 + 6, round = 10;
  const dx = Math.sqrt((r + round) ** 2 - (y - round) ** 2), k = r / (r + round), n = v => v.toFixed(2);
  const curve = `H${n(70 - dx)}A${round} ${round} 0 0 1 ${n(70 - dx * k)} ${n(y - (y - round) * k)}A${r} ${r} 0 ${y > round ? 1 : 0} 0 ${n(70 + dx * k)} ${n(y - (y - round) * k)}A${round} ${round} 0 0 1 ${n(70 + dx)} 0H140`;
  const root = document.documentElement.style;
  root.setProperty('--scan-d', `${d}px`); root.setProperty('--scan-r', `${r}px`); root.setProperty('--scan-y', `${y}px`);
  root.setProperty('--notch', `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='140' height='60' viewBox='0 0 140 60'><path d='M0 0${curve}V60H0Z'/></svg>`)}")`);
  document.querySelector('.scan-edge path')?.setAttribute('d', `M${n(70 - dx)} .5${curve.slice(curve.indexOf('A'), curve.lastIndexOf('H'))}`);
}
// Locked buttons that stand right above the bar are cut out in the same circle.
function cutAbove(){
  const ring = document.querySelector('.scan-tab i')?.getBoundingClientRect(), on = ring && ring.width && matchMedia('(max-width:900px)').matches;
  const x = on && ring.left + ring.width / 2, y = on && ring.top + ring.height / 2, r = on && ring.width / 2 + 6;
  document.querySelectorAll('.sf-foot .btn').forEach(b => {
    const at = on && b.getBoundingClientRect(), near = on && Math.hypot(Math.max(at.left - x, 0, x - at.right), Math.max(at.top - y, 0, y - at.bottom)) < r + 1;
    b.classList.toggle('scan-cut', !!near);
    if(near){ b.style.setProperty('--cut-x', `${x - at.left}px`); b.style.setProperty('--cut-y', `${y - at.top}px`); }
  });
}
let cutUntil = 0, cutting = 0;
// Followed for a moment, as a new page still moves in.
function followCut(ms){
  cutUntil = Math.max(cutUntil, Date.now() + ms);
  const step = () => { cutAbove(); cutting = Date.now() < cutUntil ? requestAnimationFrame(step) : 0; };
  if(!cutting) step();
}
for(const id of ['panel', 'gate-area']) new MutationObserver(() => followCut(500)).observe(document.getElementById(id), { childList: true, subtree: true });
document.addEventListener('scroll', () => followCut(100), { capture: true, passive: true });
addEventListener('resize', () => { shapeBar(); followCut(500); });
new MutationObserver(drawScanButton).observe(document.getElementById('tabs'), { childList: true });

/* ---------------- The drawings around the camera ---------------- */
// Small line drawings that drift over the page while a code is scanned. None
// has a fixed route: each one keeps turning a little by chance, and heads back
// when it gets far from where it began, so that the page stays filled.
const SEA_ART = ['<path d="M2 12q2.500-4 5 0t5 0 5 0 5 0M5 17q2.300-3.500 4.700 0t4.700 0 4.600 0"/>', '<path d="M3 12q7-8 14 0-7 8-14 0zM17 12l4.500-4v8zM7.500 11v.1"/>',
  '<path d="M12 7v14M5 13a7 7 0 0014 0M8.500 10.500h7M12 7a2 2 0 100-4 2 2 0 000 4"/>', '<path d="M4 21q8-4 16 0M12 19q-1-6 1-11M13 8q-5-3-8 1M13 8q-3 1-4 5M13 8q3-5 7-2M13 8q4 0 5 4"/>',
  '<path d="M6.500 18H18a3.500 3.500 0 00.500-7 5.500 5.500 0 00-10.500-1.500A4.300 4.300 0 006.500 18z"/>', '<path d="M2 11q4.500-4 10 2 5.500-6 10-2"/>',
  '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M9.500 3.500l1 4.700M14.500 3.500l-1 4.700M9.500 20.500l1-4.700M14.500 20.500l-1-4.700"/>', '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600L7 7M17 17l1.400 1.400M18.400 5.600L17 7M7 17l-1.400 1.400"/>'];
function driftArt(box){
  const wide = box.clientWidth, high = box.clientHeight, cell = wide > 900 ? 92 : 56, cols = Math.max(4, Math.round(wide / cell)), rows = Math.max(5, Math.round(high / cell));
  const names = ['speed', 'cargo', 'fleet', 'seat', 'trip', 'pin', 'route', 'qr'], still = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const by = (low, more) => low + Math.random() * more, all = SEA_ART.length + names.length;
  for(let n = 0; n < cols * rows; n++){
    const kind = (n * 7 + (n / cols | 0) * 3) % all, size = by(20, 14), home = { x: (n % cols + by(.2, .6)) * wide / cols - size / 2, y: ((n / cols | 0) + by(.2, .6)) * high / rows - size / 2 };
    box.insertAdjacentHTML('beforeend', kind < SEA_ART.length ? `<svg viewBox="0 0 24 24">${SEA_ART[kind]}</svg>` : uiIcon(names[kind - SEA_ART.length]));
    const el = box.lastElementChild, at = { ...home, way: by(0, 6.28), turn: 0, tilt: by(-12, 24) }, speed = by(7, 8); // pixels in a second
    el.style.cssText = `width:${size}px;height:${size}px;opacity:${by(.4, .45).toFixed(2)}`;
    const place = () => `translate(${at.x.toFixed(1)}px,${at.y.toFixed(1)}px) rotate(${at.tilt.toFixed(1)}deg)`;
    el.style.transform = place();
    if(still || !el.animate) continue;
    // The next minute of its way, one step a second.
    const drift = () => {
      if(!el.isConnected) return;
      const steps = [{ transform: place() }];
      for(let s = 0; s < 60; s++){
        const dx = home.x - at.x, dy = home.y - at.y, back = Math.hypot(dx, dy) > cell * 1.4 ? Math.sin(Math.atan2(dy, dx) - at.way) * .3 : 0;
        at.turn = at.turn * .8 + by(-.14, .28); at.way += at.turn + back;
        at.x += Math.cos(at.way) * speed; at.y += Math.sin(at.way) * speed;
        at.tilt += Math.sin(at.way * 2) * 1.2 - at.tilt * .04;
        steps.push({ transform: place() });
      }
      el.style.transform = place();
      el.animate(steps, { duration: 60000 }).onfinish = drift;
    };
    drift();
  }
}
