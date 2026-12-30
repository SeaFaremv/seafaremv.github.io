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
const scanFailed = e => { console.error('scan failed', e); alert(t(e.status && e.status < 500 ? e.message : 'Could not load. Check your connection and try again.')); };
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
  const r = await sfSend('POST', speedPath('/scan'), { code }), b = r.booking, x = r.trip;
  const trip = x ? `${sfWay(b ? [x.stops[b.from], x.stops[b.to]] : x.stops)}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}` : '';
  const who = b ? `${b.name}, ${tf('Seat {n}', { n: b.people.map(p => p.seat).join(', ') })}\n${trip}` : trip;
  const ask = async (title, more, choices = [], close) => {
    const pick = await askChoice(title, more, choices, null, close || t('Close'));
    if(pick === 'next') scanAnything();
    else if(pick === 'ticket') await openBooking(x.boatId, 'ticket', `${x.id}|${b.id}`);
    else if(pick === 'trip') await openBooking(x.boatId, 'trip', x.id);
    return pick;
  };
  const open = main => ({ label: t('Open the ticket'), value: 'ticket', main });
  if(r.state === 'unknown') return ask(t('No such ticket'), t('This code is not a ticket of your company.'), [NEXT()]);
  if(r.state === 'wrong') return ask(t('For another trip'), `${trip}\n\n${t('You are not on this trip, so you can\u2019t board its passengers.')}`, [NEXT()]);
  if(r.state === 'cancelled') return ask(t('This ticket is cancelled'), who, [open(), NEXT()]);
  if(x.status === 'cancelled') return ask(t('This trip is cancelled'), who, [open(), NEXT()]);
  if(x.status === 'done' || x.late) return ask(t('This trip is finished'), who, [open(), NEXT()]);
  if(r.state === 'used') return ask(t('Already on board'), who, [open(), NEXT()]);
  if(r.state === 'unpaid') return ask(t('Not paid yet'), `${who}\n\n${t(r.can.sell ? 'Take the payment first. Then the passengers can board.' : 'Ask the captain, a manager or the ticket office to take the payment.')}`, [open(r.can.sell), NEXT()]);
  if(!r.can.board) return ask(t('Good ticket'), `${who}\n\n${t(state.role === 'owner' ? '' : 'You can\u2019t board passengers. The owner can turn this on for you in the staff settings.')}`.trim(), [open(), NEXT()]);
  if(!x.boardOpen){
    const lead = isTripLead(), pick = await askChoice(t('Boarding has not started yet'), `${who}\n\n${notYet(x)}`, x.boardEarly ? [{ label: t(lead ? 'Start boarding now' : 'Ask to start boarding now'), value: true, main: true }] : [], null, t('OK'));
    if(!pick) return;
    if(!(await (lead ? startBoarding(x.id, true) : askBoarding(x.id)))) return;
    return lead ? scannedTicket(code) : undefined;
  }
  const left = b.people.filter(p => !p.boardedAt);
  const pick = await askChoice(tf(left.length === 1 ? 'Board {n}?' : 'Board {n} passengers?', { n: left.length === 1 ? left[0].name : left.length }), `${left.map(p => `${tf('Seat {n}', { n: p.seat })}: ${p.name}`).join('\n')}\n\n${trip}`,
    [{ label: t(left.length === 1 ? 'Yes, board' : 'Board all'), value: 'all', main: true }, ...(left.length > 1 ? [{ label: t('Choose who boards'), value: 'some' }] : [])], null, t('No'));
  if(pick === 'some') return openBooking(x.boatId, 'ticket', `${x.id}|${b.id}`);
  if(pick !== 'all') return;
  await sfSend('POST', speedPath(`/bookings/${b.id}/board`), { people: left.map(p => p.id), on: true });
  booking.stale(); if(state.tab === 'booking') booking.draw();
  return ask(t('On board'), `${left.map(p => p.name).join(', ')}\n${trip}`, [{ ...NEXT(), main: true }, { label: t('Open the trip'), value: 'trip' }]);
}

/* ---------------- Boarding before its time ---------------- */
const notYet = x => !x.boardEarly ? tf('Boarding starts at {time}. Scan the ticket again then.', { time: boardingWord(x) })
  : tf(isTripLead() ? 'Boarding starts at {time}. You can start it now.' : x.boardAsk ? 'Boarding starts at {time}. {name} has asked to start it now. Wait for the owner or a manager, or scan the ticket again then.' : 'Boarding starts at {time}. Scan the ticket again then, or ask the owner and the manager to start it now.', { time: boardingWord(x), name: x.boardAsk && x.boardAsk.name });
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
// Opened from the notification: the owner or a manager answers.
async function answerBoarding(id){
  try{
    const { trip: x } = await fleetGet(tripPath(id));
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
  if(isTripLead()) return x.boardAsk ? `<div class="fl-stop"><b>${esc(tf('{name} asks to start boarding now', { name: x.boardAsk.name }))}</b>${esc(tf('Otherwise boarding starts at {time}.', { time: boardingWord(x) }))}</div><div class="fl-pair" style="margin-bottom:12px;">${sfBtn(t('Start boarding now'), arDo('boardnow', x.id), 'btn-primary')}${sfBtn(t('Not yet'), arDo('boardlater', x.id))}</div>`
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
  b.innerHTML = `<i>${uiIcon('qr')}</i><span>${t('Scan a QR code')}</span>`;
  b.addEventListener('click', scanAnything);
  pages[half - 1].after(b);
}
new MutationObserver(drawScanButton).observe(document.getElementById('tabs'), { childList: true });
