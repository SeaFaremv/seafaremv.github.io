/* The boats that are boarding right now. When boarding starts, the main screen
   shows them: all the boats in a row at the top, and the passengers of the one
   that is chosen. Every other page stays open to go to; a line at the top of it
   leads back here. The boats at sea have a line of their own at the top of every
   page, until their trip has ended. */
// `want`: go to the page as soon as nothing is in the way. `told`: trips already shown or announced.
const onBoard = { trips: [], sea: [], who: '', fresh: true, want: false, told: new Set(), next: 0, away: 0, busy: false, asked: '' };
const boardAgain = seconds => { onBoard.next = Date.now() + seconds * 1000; };
const boardReader = () => typeof state !== 'undefined' && state.entryMode === 'internal' && INTERNAL_ROLES.includes(state.role) && CURRENT_BOAT_ID && authToken() && !window.visiting?.();
// A boat left, arrived or ended its trip: look again at once.
function seaChanged(){ onBoard.next = 0; }
async function loadBoarding(){
  if(onBoard.busy) return;
  onBoard.busy = true;
  const who = onBoard.who;
  try{
    const r = await fleetGet(speedPath('/boarding'));
    if(who !== onBoard.who) return; // somebody else by now
    const now = boardingLater(r.trips || [], laterList()), started = now.filter(x => !onBoard.told.has(x.id));
    onBoard.trips = now; onBoard.sea = r.sea || [];
    now.forEach(x => onBoard.told.add(x.id));
    if(started.length && now.length){
      onBoard.want = atMain();
      if(!onBoard.want && !onBoard.fresh && !boardingShown()) showToast(tf('{boat} is boarding now', { boat: started.map(x => x.boatName).join(', ') }), 4000);
    }
    onBoard.fresh = false;
    // Soon again while a boat is boarding, otherwise when the next one starts.
    boardAgain(now.length ? boardingShown() ? 15 : 40 : onBoard.sea.length ? 40 : r.off ? 120 : Math.min(120, Math.max(5, (r.next || 1e9) / 1000 + 1)));
  }catch(e){
    if(!e.status || e.status >= 500) console.error('boarding not loaded', e);
    boardAgain(e.status === 404 ? 300 : 60); // 404: a server without it yet
  }finally{ onBoard.busy = false; }
}
// The first screen of the app, with nothing started on it.
const boardingShown = () => state.entryMode === 'internal' && state.tab === 'booking' && booking.view === 'board';
function atMain(){
  if(state.tab === 'booking') return !booking.view && !booking.form;
  return state.tab === defaultTab(state.role) && !(state.tab === 'fleet' && (fleet.view || fleet.form));
}
function openBoarding(id){
  onBoard.want = false;
  const x = onBoard.trips.find(y => y.id === id) || onBoard.trips[0];
  if(!x) return;
  booking.show('board', x.id); booking.stale();
  goTab('booking');
}
// The boat on the page has left, or its trip was cancelled: the next boat that is
// boarding, and the usual first screen when there is none.
function boardingOver(){
  if(!boardingShown() || onBoard.trips.some(x => x.id === booking.arg)) return;
  if(onBoard.trips.length) booking.go('board', onBoard.trips[0].id); else boardingDo.boardhome();
}
function boardTick(){
  if(document.visibilityState !== 'visible') return;
  const who = boardReader() ? `${state.role}|${authToken()}|${state.role === 'owner' ? '' : CURRENT_BOAT_ID}` : '';
  if(who !== onBoard.who) Object.assign(onBoard, { who, trips: [], sea: [], fresh: true, want: false, told: new Set(), next: 0 });
  if(who && !document.getElementById('startup-loading')){
    if(Date.now() >= onBoard.next) loadBoarding().then(() => { if(boardingShown() && !popupOpen()){ boardingOver(); if(boardingShown()){ booking.stale(); booking.draw(); } } drawBoardingBar(); });
    if(onBoard.want){
      if(!atMain()) onBoard.want = false;
      else if(!popupOpen() && !notices.goTo && !document.activeElement?.matches('input,select,textarea')) openBoarding();
    }
  }
  drawBoardingBar();
}
setInterval(boardTick, 1500);
// Opened again after a while: the boats that are boarding come first, like on opening the app.
document.addEventListener('visibilitychange', () => {
  if(document.visibilityState !== 'visible'){ onBoard.away = Date.now(); return; }
  onBoard.next = 0;
  if(onBoard.away && Date.now() - onBoard.away > 300000) onBoard.told = new Set();
});
window.addEventListener('hashchange', () => setTimeout(drawBoardingBar));

/* ---------------- The boats at sea ---------------- */
// Before the last block of the header: that one is hidden for being the last.
const headerLine = x => document.getElementById('role-pill').parentElement.before(x);
function drawSeaBar(){
  let box = document.getElementById('sea-bar');
  const own = myTripShown(), list = onBoard.who && state.entryMode === 'internal' ? onBoard.sea.filter(x => !own || x.id !== own.id) : [];
  if(!list.length){ box?.remove(); return; }
  const where = x => x.at ? tf('At {place}', { place: placeOf(x.at).name }) : x.next ? tf('Next stop: {place}', { place: placeOf(x.next).name }) : sfWay(x.stops);
  const words = list.map(x => `<button type="button" data-sea="${esc(x.id)}">${uiIcon(x.kind === 'speedboat' ? 'speed' : 'cargo')}<div><b>${esc(x.boatName)}</b><small>${esc(where(x))}</small></div><span>${t('At sea')}</span></button>`).join('');
  if(!box){
    box = document.createElement('section');
    box.id = 'sea-bar'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', t('Boats at sea'));
    box.addEventListener('click', e => { const b = e.target.closest('[data-sea]'); if(b) openSea(onBoard.sea.find(x => x.id === b.dataset.sea)); });
    headerLine(box);
  }
  if(box.dataset.words !== words){ box.dataset.words = words; box.innerHTML = words; box.classList.toggle('many', list.length > 1); }
}
async function openSea(x){
  if(!x) return;
  // A cargo trip is on the Trip page of its boat.
  if(x.kind === 'cargo' && (state.role === 'owner' || x.boatId === CURRENT_BOAT_ID)){
    if(state.role === 'owner' && !(await switchBoat(x.boatId))) return;
    closePlan(); goTab('dashboard');
    return;
  }
  notices.goTo = `${x.boatId}/${x.id}`;
  goToNotice();
}

/* ---------------- The line on every other page ---------------- */
function drawBoardingBar(){
  drawSeaBar();
  const there = document.getElementById('boarding-bar'), list = onBoard.trips, shown = onBoard.who && list.length && !boardingShown() && state.entryMode === 'internal';
  if(!shown){ there?.remove(); return; }
  const words = `<i></i><div><b>${t('Boarding now')}</b><small>${esc(list.length > 1 ? countOf(list.length, '1 boat', '{n} boats') : list[0].boatName)}, ${esc(tf('{a} of {b} on board', { a: list.reduce((n, x) => n + x.boarded, 0), b: list.reduce((n, x) => n + x.sold, 0) }))}</small></div>${uiIcon('chev', 'chev')}`;
  if(there){ if(there.dataset.words !== words){ there.dataset.words = words; there.innerHTML = words; } return; }
  const b = document.createElement('button');
  b.type = 'button'; b.id = 'boarding-bar'; b.dataset.words = words; b.innerHTML = words;
  b.addEventListener('click', () => openBoarding());
  headerLine(b); // the pages already leave room for the header
}

/* ---------------- The page ---------------- */
function leavesIn(x){
  const mins = Math.ceil((new Date(`${x.day}T${x.leaves}:00+05:00`) - Date.now()) / 60000);
  return mins > 60 ? tf('Leaves at {time}', { time: x.leaves }) : mins > 0 ? tf(mins === 1 ? 'Leaves in 1 minute' : 'Leaves in {n} minutes', { n: mins }) : tf('Should have left at {time}', { time: x.leaves });
}
function boardingScreen(data, id){
  const x = data.trip, can = data.can || EVERYTHING, open = x.status === 'open' && x.boardOpen && !x.late, all = data.bookings.filter(b => b.status !== 'cancelled'), here = all.filter(b => b.from === 0);
  const sum = (list, f = () => true) => list.reduce((n, b) => n + b.people.filter(f).length, 0), sold = sum(all), aboard = sum(all, p => p.boardedAt);
  // Marked as left: off the list at once, here and on the main screen.
  if(x.status !== 'open' && onBoard.trips.some(y => y.id === id)){ onBoard.trips = onBoard.trips.filter(y => y.id !== id); setTimeout(boardingOver); }
  onBoard.trips = onBoard.trips.map(y => y.id === id ? { ...y, sold, boarded: aboard } : y); // the line on the other pages says the same
  const boats = onBoard.trips, chosen = boats.some(y => y.id === id);
  const seats = b => b.hire ? hireWhole(b.people.length) : `${tf('Seat {n}', { n: b.people.map(p => p.seat).join(', ') })}${x.stops.length > 2 ? `, ${tf('to {place}', { place: x.stops[b.to] })}` : ''}`;
  const waits = b => b.people.some(p => !p.boardedAt), waiting = here.filter(waits), first = placeOf(x.stops[0]).name, done = all.filter(b => b.people.every(p => p.boardedAt));
  const row = b => {
    const left = b.people.filter(p => !p.boardedAt).length, may = can.board && mayBoard(b, x);
    return `<div class="board-row"><button type="button" ${arGo('ticket', `${id}|${b.id}`)}><b>${esc(b.name)}</b><small>${esc(seats(b))}${left < b.people.length ? `, ${esc(tf('{a} of {b} on board', { a: b.people.length - left, b: b.people.length }))}` : ''}</small>${b.paidAt ? '' : fleetPill('pending', t('Not paid'))}</button>${may ? sfBtn(left > 1 ? tf('Board {n}', { n: left }) : t('Board'), arDo('board', `${b.id}|`), 'btn-primary') : ''}</div>`;
  };
  const early = open ? leavingEarly(x.day, x.leaves, () => { if(boardingShown() && !popupOpen()) booking.draw(); }) : '';
  return `${sfBack(arDo('boardhome'), t(defaultTab(state.role) === 'fleet' ? (state.role === 'owner' ? 'Fleet' : 'Boat') : 'Speedboat booking'))}<h2>${t('Boarding')}</h2>
    ${boats.length > 1 || (boats.length && !chosen) ? `<div class="board-boats${boats.length > 2 ? ' many' : ''}" role="group" aria-label="${t('Boats that are boarding')}">${boats.map(y => `<button type="button" aria-pressed="${y.id === id}" ${arDo('boardboat', y.id)}><b>${esc(y.boatName)}</b><small>${esc(`${y.leaves}, ${sfWay(y.stops)}`)}</small><span>${esc(tf('{a} of {b} on board', { a: y.boarded, b: y.sold }))}</span></button>`).join('')}</div>` : ''}
    <div class="fl-card board-now"><div class="fl-top"><div><b>${esc(x.boatName)}</b><small>${esc(`${sfWay(x.stops)}, ${x.leaves}`)}</small></div>${open ? fleetPill(leavingEarly(x.day, x.leaves, () => {}) ? 'delivered' : 'pending', leavesIn(x)) : tripPill(x)}</div>
      <p><b>${aboard}</b> ${esc(tf('of {n} on board', { n: sold }))}</p><div class="board-bar" role="presentation"><i style="width:${sold ? Math.round(aboard / sold * 100) : 0}%"></i></div></div>
    ${!open ? `<div class="fl-stop">${esc(t(x.status === 'cancelled' ? 'This trip is cancelled.' : ['sea', 'done'].includes(x.status) ? 'The boat has left.' : 'This boat is not boarding now.'))}</div>` : ''}
    ${waiting.length ? sfGroup(open ? t('Still to board') : t('Not on board')) + (open ? `<div class="fl-list">${waiting.map(row).join('')}</div>` : sfList(waiting.map(b => sfLine(b.name, seats(b), '', arGo('ticket', `${id}|${b.id}`))))) : `<div class="slip-ok board-all">${esc(!sold ? t('Nobody has booked yet.') : !all.some(waits) ? t('Everybody is on board') : tf(here.length ? 'Everybody from {place} is on board' : 'Nobody gets on at {place}', { place: first }))}</div>`}
    ${x.stops.map((stop, i) => { // those of the next islands, by island
      const list = i ? all.filter(b => b.from === i && waits(b)) : [];
      return list.length ? sfGroup(tf('Getting on at {place}', { place: placeOf(stop).name })) + sfList(list.map(b => sfLine(b.name, seats(b), b.paidAt ? '' : fleetPill('pending', t('Not paid')), arGo('ticket', `${id}|${b.id}`)))) : '';
    }).join('')}
    ${done.length ? `<details class="sf-details"><summary>${esc(`${t('On board')} (${aboard})`)}</summary>${sfList(done.map(b => sfLine(b.name, seats(b), b.paidAt ? '' : fleetPill('pending', t('Not paid')), arGo('ticket', `${id}|${b.id}`))))}</details>` : ''}
    ${sfBtn(t('Open the trip'), `${arGo('trip', id)} style="width:100%;margin-bottom:14px;"`)}
    ${open && early ? `<p class="fl-hint" style="margin:0 0 14px;">${esc(early)}</p>` : ''}
    ${open ? `<div class="sf-foot page-foot"><div class="fl-pair">${can.board ? sfBtn(t('Scan tickets'), arDo('boardscan'), early || !can.sail ? 'btn-primary' : '') : ''}${can.sail && !early ? sfBtn(nextStepWords(x).label, arDo('next', id), 'btn-primary') : ''}</div></div>` : ''}`;
}
const boardingDo = {
  boardhome: () => { const tab = defaultTab(state.role); myTripFirst(); booking.show(''); if(tab === 'fleet') fleetHome(); goTab(tab); },
  boardboat: id => { booking.show('board', id); booking.draw(); },
  boardscan: () => scanAnything(),
};
