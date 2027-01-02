// Speedboat booking for the boat's own people: the day's trips, selling and
// checking tickets, boarding, parcels, and the owner's seats, prices and times.

const speedPath = more => `/api/speed/${CURRENT_BOAT_ID}${more || ''}`;
const tripPath = id => speedPath(`/trips/${id}`);
const PARCEL_NAMES = { waiting: 'On the jetty', loaded: 'On the boat', arrived: 'Arrived', collected: 'Collected' };
const TICKET_WORDS = {
  valid: ['Good ticket', 'good'], unpaid: ['Not paid yet', 'warn'], used: ['Already on board', 'warn'], wrong: ['For another trip', 'bad'], cancelled: ['This ticket is cancelled', 'bad'], unknown: ['No such ticket', 'bad'],
};
const sale = { tripId: '', from: 0, to: 1, seats: [] }; // seats being picked
// Whose place on the boat is being filled. `path` is where the trip's crew is
// kept and `from` the page it was opened on: booking, or plan for a cargo boat.
const place = { tripId: '', boatId: '', day: '', personId: '', job: '', path: '', from: null };
const crewPath = () => `/api/staff/${place.boatId}/crew?day=${place.day}`;
let fromMore = false; // the seats, prices and times were opened from the settings under More
function setupFromSettings(){ return fromMore && ['setup', 'seats', 'routes', 'times', 'places', 'reserved', 'parcelset', 'sales', 'hireset'].includes(booking.view); }
const setupBack = () => fromMore ? sfBack(arDo('more'), fromSetup ? t('Setup') : inBoatSettings() ? settingsBoatName() : settingsName()) : sfBack(arGo(''), t('Speedboat booking'));
function openBookingSetting(view, arg){ fromMore = true; seatEdit.boatId = ''; held.for = ''; booking.show(view, arg); goTab('booking'); }
const move = { booking: null, day: '', tripId: '', seats: [] };
// Reserved seats being picked: `for` is the boat, or the boat and one trip.
const held = { for: '', seats: [], some: false, trips: [], days: 7 };
const seatEdit = { boatId: '', layout: null, undo: [], passengers: '' };
let scanned = null, foundText = '';
const leg = { from: '', to: '' }; // the islands asked for on the first page, '' for all

// A trip opened from Fleet is shown there, to manage it: who sails and when it
// leaves. Selling and boarding stay on the Speedboat booking page.
// The day somebody chose, for as long as it is the same date. Without one the
// server opens today, or the day of the next trip when today has none left.
const dayPicked = () => booking.day && booking.pickedOn === todayHere() ? `?day=${booking.day}` : '';
function pickDay(day){ booking.day = day; booking.pickedOn = todayHere(); booking.go(''); }
const tripInFleet = () => state.entryMode === 'internal' && state.tab === 'fleet' && fleet.view === 'trip' && !fleet.form;
const booking = createArea({
  tab: 'booking',
  seen: (path, data) => withLater(path, data), keep: (path, data) => keepPage(path, data), // no-signal.js
  isOpen: () => (state.entryMode === 'internal' && state.tab === 'booking') || tripInFleet(),
  reset: () => { Object.assign(leg, { from: '', to: '' }); scanned = null; foundText = ''; seatEdit.boatId = ''; held.for = ''; sale.tripId = ''; booking.day = ''; myTripFirst(); },
  soft: path => !booking.view && path.includes('/trips/'),
  source: (view, arg) => {
    if(['trip', 'sell', 'scan', 'list', 'board'].includes(view)) return tripPath(arg);
    if(['ticket', 'parcel'].includes(view)) return tripPath(arg.split('|')[0]);
    if(view === 'move') return [speedPath(`?day=${move.day}`), tripPath(move.booking.tripId)];
    if(view === 'moveseats') return [tripPath(arg), tripPath(move.booking.tripId)];
    if(view === 'reserved' && arg) return `/api/speed/${arg.split('|')[0]}/reserved`;
    if(['owed', 'owes'].includes(view)) return owedPath();
    if(view === 'refunded') return speedPath('/refunded');
    if(['hires', 'hire'].includes(view)) return hiresPath();
    if(view === 'hireset') return [hiresPath(), speedPath()];
    if(view === 'find') return speedPath(`/find?q=${encodeURIComponent(foundText)}`);
    return view ? speedPath() : [homePath(), ...myTripPath()];
  },
  screens: { '': bookingHome, trip: tripScreen, sell: sellScreen, ticket: ticketScreen, scan: scanScreen, board: (...a) => boardingScreen(...a), list: passengerList, parcel: parcelScreen, find: findScreen, refunded: data => refundedScreen(data), hires: data => hiresScreen(data), hire: (data, id) => hireScreen(data, id), hireset: (data, id) => hireSettings(data, id), owed: data => owedScreen(data), owes: (data, id) => owesScreen(data, id), move: moveScreen, moveseats: moveSeats, setup: setupScreen, seats: seatsScreen, routes: routesScreen, times: timesScreen, places: placesScreen, reserved: reservedScreen, parcelset: parcelSettings, sales: salesScreen },
  on: {
    // The boats that are boarding (boarding.js, which is loaded later).
    ...Object.fromEntries(['boardhome', 'boardboat', 'boardscan'].map(k => [k, (...a) => boardingDo[k](...a)])),
    ...Object.fromEntries(['alltrips', 'mytrip'].map(k => [k, () => myTripDo[k]()])),
    day: d => pickDay(d), pickday: d => { if(d) pickDay(d); },
    setup: view => { fromMore = false; booking.go(view); },
    // Who sails: `arg` is a person to replace, or the job to fill.
    crew: arg => {
      const [id, job, personId] = arg.split('|'), x = booking.get(tripPath(id)).trip;
      openDeck({ tripId: id, boatId: x.boatId, day: x.day, job, personId: personId || '', path: `${tripPath(id)}/crew`, from: booking });
    },
    tofleet: () => { booking.show(''); fleet.loadedAt = 0; if(booking.fromList){ fleetHome(); render(); } else fleetGo('boat'); },
    tickets: id => { fleet.view = ''; booking.show('trip', id); location.hash = 'booking'; },
    tight: async key => {
      const x = booking.get(speedPath(dayPicked())).tight.find(y => y.key === key), id = x.trip.id;
      const pick = await askTight(x);
      if(!pick) return;
      if(pick === 'keep') return void booking.act('POST', speedPath('/fits'), { key }, { say: 'It stays as it is' });
      if(pick === 'move') return void booking.act('PUT', `${tripPath(id)}/time`, { day: x.trip.day, leaves: x.could }, { say: 'The trip has a new time' });
      // The trip itself, with the form or the question on top of it.
      booking.go('trip', id);
      for(let i = 0; i < 200 && !booking.get(tripPath(id)) && !booking.failed && booking.arg === id; i++) await new Promise(r => setTimeout(r, 100));
      if(booking.view === 'trip' && booking.arg === id && booking.get(tripPath(id)) && pick !== 'open') booking.run(pick === 'cancel' ? 'canceltrip' : 'time', id);
    },
    newtrip: () => booking.openForm(tripForm()),
    more: () => backToSettings(),
    next: async (id, b) => {
      const trip = booking.get(tripPath(id)).trip, step = nextStepWords(trip), left = booking.get(tripPath(id)).bookings.filter(x => x.status !== 'cancelled' && x.from * 2 === trip.step).flatMap(x => x.people).filter(p => !p.boardedAt).length;
      if(!(await booking.ask(step.ask, step.leaving && left ? countOf(left, '1 passenger is not on board yet.', '{n} passengers are not on board yet.') : '', step.yes))) return;
      if(await seaAct({ what: 'next', tripId: id, say: step.label, path: `${tripPath(id)}/next`, body: { step: trip.step } }, b)) seaChanged();
    },
    time: id => { const trip = booking.get(tripPath(id)).trip; booking.openForm({ title: 'Change the departure', sub: tripTitle(trip), fields: [{ id: 'day', label: 'Day', type: 'date', value: trip.day }, { id: 'leaves', label: 'Leaves at', type: 'time', value: trip.leaves, hint: booking.get(tripPath(id)).ticketRules?.unpaidMoved ? 'Tickets and bookings go along. Passengers who use the app get a notification. Whoever has paid can also choose another trip or a refund, and whoever has not paid another trip at the same price. Call the others.' : 'Tickets go along. Passengers who use the app get a notification, and whoever has paid can also choose another trip or a refund. Call the others.' }], check: v => !v.day ? 'Choose the day.' : v.leaves ? '' : 'Enter the time it leaves.', submit: v => sfSend('PUT', `${tripPath(id)}/time`, v) }); },
    canceltrip: async (id, b) => {
      const x = booking.get(tripPath(id)), live = x.bookings.filter(y => y.status !== 'cancelled'), way = `${sfWay(x.trip.stops)}\n${dayName(x.trip.day)}, ${x.trip.leaves}, ${x.trip.boatName}`;
      const why = await askCancel(`${way}\n\n${live.length ? countOf(live.length, '1 booking is cancelled too. Whoever has paid chooses another trip or a refund.', '{n} bookings are cancelled too. Whoever has paid chooses another trip or a refund.') : t('Nobody has booked it yet.')} ${x.ticketRules && live.some(y => !y.paidAt && !y.hasSlip && !y.agent) ? `${t(x.ticketRules.unpaidCancel ? 'Whoever has not paid can go on another trip at the same price.' : 'Bookings not paid yet end, and there is nothing to pay.')} ` : ''}${t(live.length ? 'You can reschedule the trip later, but the bookings do not come back by themselves.' : 'You can reschedule it later.')}`);
      if(why === null) return;
      if(await booking.send('POST', `${tripPath(id)}/cancel`, { reason: why }, { button: b, say: 'Trip cancelled' })) booking.go('trip', id);
    },
    again: async (id, b) => {
      const x = booking.get(tripPath(id)), trip = x.trip, lost = x.bookings.filter(y => y.ended === 'trip').length;
      const pick = await askAgain(trip, `${sfWay(trip.stops)}\n${trip.boatName}`, tripTime(trip), x.crew, lost ? `${countOf(lost, '1 booking was cancelled with it and does not come back by itself.', '{n} bookings were cancelled with it and do not come back by themselves.')} ${t(x.ticketRules?.unpaidCancel ? 'The customer can choose this trip on their ticket.' : 'Whoever has paid can choose this trip on their ticket.')}` : '');
      if(!pick) return;
      const open = async answer => { booking.closeForm(); booking.show('trip', answer.id); booking.stale(); fleet.loadedAt = 0; await booking.refresh(); booking.draw(); };
      if(pick === 'same'){ const r = await booking.send('POST', `${tripPath(id)}/reschedule`, {}, { button: b, say: 'Trip rescheduled' }); if(r) await open(r); return; }
      booking.openForm({ ...againForm(trip, passed(trip)), submit: v => sfSend('POST', `${tripPath(id)}/reschedule`, v), done: answer => { showToast(t('Trip rescheduled')); open(answer); } });
    },
    legfrom: v => { leg.from = v; if(!legStops(booking.get(speedPath(dayPicked())).trips).to.some(s => sameStop(s, leg.to))) leg.to = ''; booking.draw(); },
    legto: v => { leg.to = v; booking.draw(); },
    legall: () => { Object.assign(leg, { from: '', to: '' }); booking.draw(); },
    sell: id => {
      startSale(id);
      const at = !sale.seats.length && (leg.from || leg.to) && legOf(booking.get(tripPath(id)).trip); // the islands they looked for
      if(at) Object.assign(sale, at);
      booking.go('sell', id);
    },
    from: v => { sale.from = +v; if(sale.to <= sale.from) sale.to = sale.from + 1; sale.seats = []; booking.draw(); },
    to: v => { sale.to = +v; sale.seats = []; booking.draw(); },
    pick: n => { sale.seats = sale.seats.includes(n) ? sale.seats.filter(x => x !== n) : [...sale.seats, n]; booking.draw(); },
    auto: () => { const free = sellFree(booking.get(tripPath(sale.tripId))); sale.seats = pickMore(booking.get(tripPath(sale.tripId)).trip.layout, free, sale.seats, 30) || sale.seats; booking.draw(); },
    back: (_, b) => bookBack(b),
    names: id => booking.openForm(passengersForm(booking.get(tripPath(id)).trip, sale, {
      method: true, known: true, again: sale.again, submit: body => sfSend('POST', `${tripPath(id)}/bookings`, body), taken: () => { booking.closeForm(); },
      done: async (answer, v) => { showToast(t(v.method ? 'Sold' : answer.added ? 'Added to the booking' : 'Booked')); booking.show('trip', id); booking.stale(); await booking.refresh(); const b = booking.get(tripPath(id)).bookings.find(x => x.code === answer.code); booking.go(b ? 'ticket' : 'trip', b ? `${id}|${b.id}` : id); },
    })),
    pay: async (arg, b) => {
      const [id, method] = arg.split('|'), x = openTicket().b;
      if(!(await booking.ask(method === 'cash' ? 'Did you get the cash?' : 'Has the money arrived in the bank?', bothWord(x.due, x.dueUsd), x.hasSlip && method !== 'cash' ? 'Approve' : 'Yes'))) return;
      booking.act('POST', speedPath(`/bookings/${id}/pay`), { method }, { button: b, say: 'Marked as paid' });
    },
    // Private hire (hire.js, which is loaded later).
    ...Object.fromEntries(['hireset', 'hireon', 'hiredeposit', 'hirefree', 'hirerule', 'hirerate', 'hireadd', 'hireyes', 'hireno', 'hireprice', 'hirewant', 'payall', 'depositslip'].map(k => [k, (...a) => hireDo[k](...a)])),
    slip: (id, b) => showPhotoIn(document.getElementById('slip-box'), speedPath(`/bookings/${id}/slip`), b),
    // After the trip (owed.js, which is loaded later).
    ...Object.fromEntries(['remind', 'remindall', 'owedapp', 'owedpay', 'owedcancel'].map(k => [k, (...a) => owedDo[k](...a)])),
    share: () => shareText(ticketWords()),
    addplace: () => { const { trip: x, places } = openTicket(); booking.openForm(placesForm(x.boatId, x.boatName, x.stops, places)); },
    picture: (_, b) => sendPicture(ticketPicture, b, 'The picture could not be made. Check your connection and try again.'),
    whatsapp: () => sendInApp('whatsapp', openTicket().b.mobile, ticketWords()),
    viber: () => sendInApp('viber', openTicket().b.mobile, ticketWords()),
    refuse: async (id, b) => { if(await booking.ask('Ask for another slip?', t('This photo is removed. The customer sees that the slip was not accepted and can send a new one.'), 'Ask for another slip')) booking.act('POST', speedPath(`/bookings/${id}/refuse`), {}, { button: b, say: 'The customer can send a new slip' }); },
    board: async (arg, btn) => {
      const [id, person, on] = arg.split('|'), { bookings, trip } = booking.get(booking.paths()[0]);
      if(await seaAct(boardItem(trip.id, bookings.find(x => x.id === id), person ? [person] : null, on !== 'no'), btn, on === 'no' ? 'Taken off the list' : 'On board') && booking.view === 'scan') rescan();
    },
    cancel: async id => {
      const x = openTicket().b;
      if(x.paidAt || (x.hire && x.hire.got)){ booking.openForm(refundForm(x)); return; }
      if(await booking.ask('Cancel this booking?', [x.people.map(p => p.name).join(', '), x.guestPaid ? tf('The guest has paid {name}. Tell them, so that the guest gets the money back.', { name: x.agentName }) : ''].filter(Boolean).join('\n\n'), 'Yes, cancel the booking', 'No, keep the booking')) booking.act('POST', speedPath(`/bookings/${id}/cancel`), {}, { say: 'Booking cancelled' });
    },
    // A trip nobody marked, another trip for a customer, money back (ticket-plans.js, which is loaded later).
    ...Object.fromEntries(['copy', 'sailed', 'changeslip', 'changeyes', 'changeno', 'refunded'].map(k => [k, (...a) => changeDo[k](...a)])),
    move: () => { const { b, trip } = openTicket(); Object.assign(move, { booking: b, day: trip.day, tripId: trip.id, seats: [] }); booking.go('move'); },
    moveday: d => { if(d){ move.day = d; booking.draw(); } },
    movetrip: id => { move.seats = []; booking.go('moveseats', id); },
    movepick: n => { move.seats = move.seats.includes(n) ? move.seats.filter(x => x !== n) : move.seats.length < move.booking.people.length ? [...move.seats, n] : move.seats; booking.draw(); },
    movesave: async (id, b) => {
      const ok = await booking.send('POST', speedPath(`/bookings/${move.booking.id}/move`), { tripId: id, seats: move.seats }, { button: b, say: 'Moved' });
      if(ok) booking.go('ticket', `${id}|${move.booking.id}`); else { move.seats = []; booking.draw(); }
    },
    boardnow: async (id, b) => { if(await booking.ask('Start boarding now?', t('The staff of this trip are told that they can board the passengers.'), 'Yes, start boarding now')) startBoarding(id, true, b); },
    boardlater: (id, b) => startBoarding(id, false, b),
    boardask: (id, b) => askBoarding(id, b),
    camera: id => openQrScanner({ title: 'Scan a ticket', hint: 'Point the camera at the ticket\u2019s QR code.', onCode: text => { if(!/^SEAFARE:/.test(text)) return false; checkCode(id, text); return true; } }),
    typed: () => {},
    reserved: arg => { held.for = ''; booking.go('reserved', arg); },
    hold1: key => { held.seats = held.seats.includes(key) ? held.seats.filter(k => k !== key) : [...held.seats, key]; booking.draw(); },
    holdfor: v => { held.some = v === 'some'; booking.draw(); },
    holdtrip: id => { held.trips = held.trips.includes(id) ? held.trips.filter(x => x !== id) : [...held.trips, id]; booking.draw(); },
    holdmore: () => { held.days += 7; booking.draw(); },
    holdsave: async (_, b) => {
      const [boat, trip] = booking.arg.split('|');
      if(!(await booking.send('PUT', `/api/speed/${boat}/reserved`, { seats: held.seats, trips: trip ? [trip] : held.some ? held.trips : null }, { button: b }))) return;
      held.for = '';
      if(trip){ booking.go('trip', trip); return; }
      booking.drop(booking.paths()[0]); booking.draw(); // shown again as it was saved
    },
    takeparcels: async (id, b) => { await booking.act('PUT', `/api/speed/${id}/parcels`, { on: b.getAttribute('aria-checked') !== 'true' }, { button: b, say: 'Saved' }); },
    parcel: id => { const d = booking.get(tripPath(id)); booking.openForm(parcelForm(d.trip, (d.can || EVERYTHING).pay)); },
    parcelstep: (arg, b) => { const [id, status] = arg.split('|'); booking.act('POST', speedPath(`/parcels/${id}`), { status }, { button: b }); },
    parcelpay: async (arg, b) => { const [id, method] = arg.split('|'); if(await booking.ask(method === 'cash' ? 'Did you get the cash?' : 'Has the money arrived in the bank?')) booking.act('POST', speedPath(`/parcels/${id}`), { method }, { button: b, say: 'Marked as paid' }); },
    parceldrop: async (arg, b) => { const [trip, id] = arg.split('|'); if(await booking.ask('Delete this parcel?', '', 'Delete') && await booking.send('DELETE', speedPath(`/parcels/${id}`), {}, { button: b, say: 'Deleted' })) booking.go('trip', trip); },
    sharelist: id => shareText(listText(booking.get(tripPath(id)))),
    print: () => { document.body.classList.add('printing-list'); window.print(); document.body.classList.remove('printing-list'); },
    editseats: id => { openSeatEditor(id); },
    seat: key => changeSeats(l => { l.off = l.off.includes(key) ? l.off.filter(k => k !== key) : [...l.off, key]; }),
    size: arg => { const [side, what, n] = arg.split('|'); changeSeats(l => { l[side][what] = Math.max(what === 'rows' ? 1 : 0, Math.min(what === 'rows' ? 15 : 4, l[side][what] + Number(n))); }); },
    undo: () => { if(seatEdit.undo.length){ seatEdit.layout = JSON.parse(seatEdit.undo.pop()); booking.draw(); } },
    passengers: v => { seatEdit.passengers = v.replace(/\D/g, ''); booking.draw(); },
    saveseats: async (id, b) => {
      const r = await booking.send('PUT', `/api/speed/${id}/seats`, { ...seatEdit.layout, passengers: Number(seatEdit.passengers) || 0 }, { button: b });
      if(r){ seatEdit.undo = []; if(fromMore && fromSetup) backToSettings(); else if(booking.get(speedPath()).boats.length > 1 && !(fromMore && inBoatSettings())) booking.go('setup'); else if(fromMore) booking.draw(); else booking.go(''); }
    },
    route: id => booking.openForm(id ? pricesForm(booking.get(speedPath()).routes.find(r => r.id === id)) : stopsForm()),
    schedule: id => booking.openForm(scheduleForm(booking.get(speedPath()).schedules.find(s => s.id === id), id)),
    places: id => { const data = booking.get(speedPath()), b = data.boats.find(x => x.id === id), stops = boatStops(data); booking.openForm(placesForm(id, b.name, stops, stops.map(s => placeAt(b, s)))); },
    ahead: async v => { await booking.act('PUT', speedPath('/ahead'), { days: Number(v) }, { say: 'Saved' }); },
    hold: async v => { await booking.act('PUT', speedPath('/sales'), { holdHours: Number(v) }); },
    sharepage: () => shareText(`${t('Book a seat on our speedboat')}: ${pageLink('book/' + CURRENT_BOAT_ID)}`),
    bank: () => { state.settingsTab = 'owner'; location.hash = 'settings'; },
  },
});

/* ---------------- The day ---------------- */
const tripTitle = x => `${sfWay(x.stops)}, ${dayName(x.day)}, ${x.leaves}`;
function tripPill(x){
  if(x.status === 'cancelled') return fleetPill('bad', t('Cancelled'));
  if(x.status === 'done') return fleetPill('loaded', t('Finished'));
  if(x.status === 'sea') return fleetPill('in_transit', x.step % 2 ? t('At sea') : tf('At {place}', { place: x.stops[x.step / 2] }));
  if(x.late) return fleetPill('pending', t('Not marked as left'));
  if(x.hire) return fleetPill('delivered', t('Private hire'));
  return x.left ? fleetPill('delivered', countOf(x.left, '1 seat left', '{n} seats left')) : fleetPill('pending', t('Full'));
}
function nextStepWords(x){
  const leaving = x.step % 2 === 0, place = x.stops[leaving ? x.step / 2 : (x.step + 1) / 2];
  return leaving ? { leaving, label: tf('Leave {place}', { place }), ask: tf('Is the boat leaving {place} now?', { place }), yes: 'Yes, leaving' } : { leaving, label: tf('Arrived at {place}', { place }), ask: tf('Has the boat arrived at {place}?', { place }), yes: 'Yes, arrived' };
}
// Where a trip goes from and to for the islands asked for, or null: both have
// to be on this one trip, in this order.
function legOf(x){
  const at = name => x.stops.findIndex(s => sameStop(s, name)), from = leg.from ? at(leg.from) : 0, to = leg.to ? at(leg.to) : x.stops.length - 1;
  return from >= 0 && to > from ? { from, to } : null;
}
// The islands to choose from: where these trips start or stop, and where one of
// them goes on to from the island chosen.
function legStops(trips){
  const once = stops => stops.reduce((all, s) => {
    const i = all.findIndex(x => sameStop(x, s));
    if(i < 0) all.push(s); else if(s.length > all[i].length && placeOf(s).atoll) all[i] = s; // the one with its atoll
    return all;
  }, []).sort((a, b) => a.localeCompare(b));
  const on = trips.filter(x => x.status !== 'cancelled'), at = x => leg.from ? x.stops.findIndex(s => sameStop(s, leg.from)) : 0;
  return { from: once(on.flatMap(x => x.stops.slice(0, -1))), to: once(on.flatMap(x => at(x) < 0 ? [] : x.stops.slice(at(x) + 1))) };
}
function legBar(trips){
  if(!trips.length && !leg.from && !leg.to) return '';
  const stops = legStops(trips);
  const pick = (id, label, act, list, v) => {
    const on = v && list.find(s => sameStop(s, v)), all = v && !on ? [v, ...list] : list; // chosen on another day
    return `<div><label for="${id}">${t(label)}</label><select id="${id}" ${arDo(act)}><option value="">${t('All islands')}</option>${all.map(s => `<option value="${esc(s)}" ${s === (on || v) ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>`;
  };
  return `<div class="sf-two leg-bar">${pick('leg-from', 'From', 'legfrom', stops.from, leg.from)}${pick('leg-to', 'To', 'legto', stops.to, leg.to)}</div>`;
}
// The next trip comes first; what was cancelled, has ended or was never marked goes under it.
const tightLines = data => (data.tight || []).length ? sfGroup(t('The boat can\u2019t be there in time')) + sfList(data.tight.map(x => `<button type="button" class="fl-line tight-line" ${arDo('tight', x.key)}><div><small>${esc([dayShort(x.trip.day) + (x.more ? ` ${tf('+{n} days', { n: x.more })}` : ''), data.boats.length > 1 ? x.boatName : ''].filter(Boolean).join(', '))}<em>${esc(tightWords(x))}</em></small>${wayLine(x.trip, true)}</div></button>`)) : '';
// What to do with a trip the boat can't be in time for.
function askTight(x){
  const { trip, could } = x;
  const more = [trip.booked && !trip.hired ? t('Bookings go along to the new time.') : '', x.more ? t('Only for this day.') : ''].filter(Boolean).join(' ');
  return askChoice(t('What should happen with this trip?'), { html: `${wayCard(trip, tightWords(x))}${more ? `<p class="fl-hint" style="margin:0 0 14px;">${more}</p>` : ''}` }, trip.hired ? [{ label: t('Open the hire'), value: 'open', main: true }, { label: t('Keep it as it is'), value: 'keep' }] : [
    could && { label: tf('Move it to {time}', { time: could }), value: 'move', main: true }, { label: t('Choose another time'), value: 'time', main: !could }, { label: t('Cancel this trip'), value: 'cancel' }, { label: t('Keep it as it is'), value: 'keep' },
  ].filter(Boolean), '', t('Close'));
}
const islandTimes = x => x.mins && ['open', 'sea'].includes(x.status) ? sfGroup(t('Times at the islands')) + `<div class="fl-card way-card">${wayLine(x)}</div>` : '';
const tripIsOver = x => ['done', 'cancelled'].includes(x.status) || !!x.late;
function bookingHome(data){
  const mine = myTripOf(data);
  if(mine) return myTripScreen(data, mine);
  const owner = state.role === 'owner', lead = isTripLead(), ready = { seats: data.boats.some(b => b.layout), route: data.routes.length > 0, time: data.schedules.length > 0 || data.trips.length > 0 };
  const card = x => `<button type="button" class="fl-card fl-tap trip-shade" ${arGo('trip', x.id)}><div class="fl-top"><b class="trip-time">${x.leaves}</b><div><b>${esc(sfWay(x.stops))}</b><small class="trip-boat">${uiIcon('speed')}${esc(x.boatName)}</small><small>${esc([x.hire ? hireWhole(x.sold) : tf('{a} of {b} seats sold', { a: x.sold, b: x.seats }), x.parcels ? countOf(x.parcels, '1 parcel', '{n} parcels') : '', x.otherCrew ? t('other crew') : ''].filter(Boolean).join(' \u00b7 '))}</small>${owingLine(x)}</div>${tripPill(x)}</div></button>`;
  const trips = hiresApart(data) ? data.trips.filter(x => !x.hire) : data.trips; // private hires are behind their own line
  const some = trips.filter(legOf), over = some.filter(tripIsOver), foot = `${data.canSell || (data.can || EVERYTHING).board ? sfBtn(t('Find a ticket'), arGo('find')) : ''}${lead && ready.seats && ready.route ? sfBtn(t('Add a trip'), arDo('newtrip')) : ''}`;
  const steps = owner && !(ready.seats && ready.route && ready.time) ? [['seats', 'Set up the seats', 'Rows and columns on each side', ready.seats], ['routes', 'Add a route and its prices', 'Where you go and what a ticket costs', ready.route], ['times', 'Add the times', 'Which days and when the boat leaves', ready.time]] : null;
  return `${data.deck && (allTrips || dayPicked()) ? sfBack(arDo('mytrip'), t('Your trip')) : ''}<h2>${t('Speedboat booking')}</h2>
    ${steps ? `<p class="sub">${t('Three steps and you can sell tickets.')}</p>${sfList(steps.map(([view, title, more, done], i) => sfLine(`${i + 1}. ${t(title)}`, t(more), done ? fleetPill('delivered', t('Done')) : '', arDo('setup', view))))}` : ''}
    ${!data.boats.length ? sfEmpty(t('You have no speedboat yet. Add one under Fleet.')) : ''}
    ${owner && data.tight && data.routes.some(r => !r.mins) ? sfList([sfLine(t('How long do your routes take?'), t('Enter the minutes, so the app knows when a boat is back for its next trip.'), fleetPill('pending', t('To do')), arDo('setup', 'routes'))]) : ''}
    ${owner ? sfList(data.routes.filter(r => needsAtoll(r.stops)).map(r => sfLine(sfWay(r.stops), t('Choose the atoll, so customers find these trips.'), fleetPill('pending', t('To do')), arDo('route', r.id)))) : ''}
    ${tightLines(data)}${lateLines(data)}${hireLine(data)}
    ${[...data.slips, ...(data.changes || [])].length ? sfGroup(t('Payments to check')) + sfList([...data.slips, ...(data.changes || [])].map(b => sfLine(b.name, [bothWord(b.total, b.totalUsd), b.agentName, spaced(b.code)].filter(Boolean).join(', '), fleetPill('pending', t('Check')), arGo('ticket', `${b.trip_id}|${b.id}`)))) : ''}
    ${owedLine(data)}
    ${data.refunds.length ? sfGroup(t('Money to give back')) + sfList(data.refunds.map(b => sfLine(b.name, `${bothWord(b.refund, b.refundUsd)}, ${spaced(b.code)}`, b.choosing && b.asked === false ? fleetPill('pending', t('Customer chooses')) : fleetPill('bad', t('To give')), arGo('ticket', `${b.trip_id}|${b.id}`)))) : ''}
    ${sfStepper(data.day === data.today ? t('Today') : data.day === dayPlus(data.today, 1) ? t('Tomorrow') : esc(dayName(data.day)), arDo('day', dayPlus(data.day, -1)), arDo('day', dayPlus(data.day, 1)), { day: data.day, act: 'pickday' })}
    ${legBar(trips)}
    ${data.skipped ? `<p class="fl-hint day-skipped">${t({ cancelled: 'Today\u2019s trips are cancelled. This is the next trip.', over: 'No more trips today. This is the next trip.', none: 'No trips today. This is the next trip.' }[data.skipped] || '')} <button type="button" class="btn-link" ${arDo('day', data.today)}>${t('Show today')}</button></p>` : ''}
    ${some.filter(x => !tripIsOver(x)).map(card).join('')}${over.length ? (over.length < some.length ? sfGroup(t('Earlier and cancelled')) : '') + over.map(card).join('') : ''}${some.length ? '' : sfEmpty(!trips.length && data.trips.length ? t('Only private hires on this day. Open Private hire to see them.') : !trips.length || !(leg.from || leg.to) ? t('No trips on this day.') : leg.from && leg.to ? tf('No trip goes from {a} to {b} on this day.', { a: leg.from, b: leg.to }) : tf(leg.from ? 'No trip goes from {a} on this day.' : 'No trip goes to {a} on this day.', { a: leg.from || leg.to }))}
    ${trips.length && !trips.some(legOf) ? sfBtn(t('Show all trips'), `${arDo('legall')} style="width:100%;margin-bottom:14px;"`) : ''}
    ${refundedLines(data.refunded)}
    ${(data.mine || []).length ? sfGroup(t('Your other trips')) + `<div class="trip-scroll">${sfList(data.mine.map(x => sfLine(sfWay(x.stops), `${dayName(x.day)}, ${x.leaves}, ${x.boatName}`, '', arGo('trip', x.id))))}</div>` : ''}
    ${foot ? `<div class="sf-foot page-foot"><div class="fl-pair">${foot}</div></div>` : ''}`;
}
function findScreen(data){
  return `${sfBack(arGo(''), t('Speedboat booking'))}<h2>${t('Find a ticket')}</h2>
    <form id="find-form" class="cargo-search">${uiIcon('search')}<input type="search" id="find-text" value="${esc(foundText)}" placeholder="${esc(t('Name, mobile number or ticket code'))}" autocomplete="off" aria-label="${esc(t('Name, mobile number or ticket code'))}"></form>
    ${sfList(data.bookings.map(b => sfLine(b.name, `${bookedWay(b.trip, b)}, ${dayName(b.trip.day)}, ${b.trip.leaves}`, ticketPill(b), arGo('ticket', `${b.tripId}|${b.id}`)))) || (foundText.length > 2 ? sfEmpty(t('Nothing found.')) : '')}`;
}

/* ---------------- One trip ---------------- */
// An agent's money is on their account: nothing is given back by hand.
const toGiveBack = b => b.status === 'cancelled' && b.refund + b.refundUsd > 0 && !b.refundedAt, isRefunded = b => b.status === 'cancelled' && b.refund + b.refundUsd > 0 && !!b.refundedAt && !b.agent;
function ticketPill(b){
  if(b.status === 'cancelled') return isRefunded(b) ? fleetPill('delivered', t('Refunded')) : fleetPill('bad', toGiveBack(b) ? t('Money to give back') : t('Cancelled'));
  if(b.people.every(p => p.boardedAt)) return b.paidAt ? fleetPill('in_transit', t('On board')) : fleetPill('pending', t('On board, not paid'));
  return b.paidAt ? fleetPill('delivered', t('Paid')) : !b.hasSlip && b.hire && b.hire.got ? fleetPill('delivered', t('Deposit paid')) : b.hasSlip ? fleetPill('pending', t('Slip sent')) : fleetPill('pending', t('Not paid'));
}
// Paid, or booked by the boat's own people while the owner lets those pay later.
const mayBoard = (b, x) => !!b.paidAt || !!x.boardUnpaid && b.payFirst === false;
// An older server doesn't say what this person may do.
const EVERYTHING = { sell: true, board: true, sail: true, cargo: true, pay: true, fuel: true };
// Who takes a place on a trip: a popup over the trip.
let deckDo; // also used by the duty roster
const deck = createArea({
  tab: 'booking',
  root: () => document.getElementById('deck-box'),
  isOpen: () => !!document.getElementById('deck-box'),
  source: () => [crewPath(), place.path],
  screens: { '': tripCrew },
  on: deckDo = {
    close: () => closeDeck(),
    // Only for the place that was tapped: a captain for the captain's.
    newperson: () => {
      const p = place.personId && crewNow().here.find(x => x.id === place.personId);
      closeDeck();
      openPerson(null, place.boatId, place.job === 'captain' ? ['captain'] : p ? [p.job] : ['crew', 'engineer']);
    },
    // Somebody takes the place, on this trip only. Whole boats are changed with
    // Change staff on the boat's card (crew.js).
    put: async (id, b) => {
      const data = crewNow(), q = data.people.find(x => x.id === id), p = data.here.find(x => x.id === place.personId);
      if(place.personId && !p){ alert(t('Someone else just changed this. Look at it again.')); return; }
      const island = data.where[id]; // they will be there when this trip leaves from another one
      if(island && !data.sea[id] && !(await askChoice(tf('{name} is in {island}', { name: q.name, island }), `${tf('This trip leaves from {island}.', { island: data.from })}\n${tf('Do you want to assign {name} to this trip anyway?', { name: q.name })}`, [{ label: t('Yes, assign anyway'), value: true, main: true }]))) return;
      const go = data.goes[id] || [], kindOf = x => (data.boats.find(y => y.id === x.boatId) || {}).kind, more = [
        go.length ? goesToo(q, go) + needsOther(q) : '',
        !q.boatId ? tf('{name} is on no boat, so they can\u2019t open this trip in the app.', { name: q.name })
          : kindOf(q) !== kindOf(place) ? tf(kindOf(q) === 'cargo' ? '{name} is on a cargo boat, so they can\u2019t open this trip in the app.' : '{name} is on a speedboat, so they can\u2019t open this trip in the app.', { name: q.name }) : ''].filter(Boolean).join('\n');
      const how = await askTrip(p ? tf('{a} in place of {b}?', { a: q.name, b: p.name }) : tf('Put {name} on this trip?', { name: q.name }), more, p ? 'Change' : 'Put on this trip', data, p, q);
      if(how) deckDone(await tripOnly({ out: p ? p.id : null, in: id, ...how }, b));
    },
    takeoff: async (id, b) => {
      const data = crewNow(), p = data.here.find(x => x.id === id);
      const how = await askTrip(tf('Take {name} off this trip?', { name: p.name }), t('They stay off until you put them back.'), 'Take off', data, p, null);
      if(how) deckDone(await tripOnly({ out: id, in: null, ...how }, b));
    },
  },
});
let deckOpening = null;
async function openDeck(what){
  Object.assign(place, what);
  const mine = deckOpening = {}, view = place.from.view;
  deck.forget();
  // Usually the names are there before the popup is.
  await Promise.race([deck.refresh(), new Promise(r => setTimeout(r, 400))]);
  if(deckOpening !== mine || deck.isOpen() || (place.from === booking ? !booking.isOpen() || booking.view !== 'trip' || booking.arg !== place.tripId : state.tab !== 'dashboard' || plan.view !== view)) return;
  const overlay = document.createElement('div');
  overlay.id = 'deck-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = '<div class="panel" id="deck-box" role="dialog" aria-modal="true" style="width:100%;max-width:440px;min-height:180px;max-height:86vh;overflow-y:auto;margin:0;"></div>';
  overlay.addEventListener('click', e => { if(e.target === overlay) closeDeck(); });
  lockBodyScroll();
  document.body.appendChild(overlay);
  deck.draw();
}
function closeDeck(){
  deckOpening = null;
  const overlay = document.getElementById('deck-overlay');
  if(overlay){ overlay.remove(); unlockBodyScroll(); }
}
function deckDone(ok){
  if(place.from === staff){ staff.stale(); staff.draw(); return; } // from the duty roster
  if(ok){ closeDeck(); if(place.from === booking) booking.draw(); else tripsChanged().then(renderDashboard); } else { deck.stale(); deck.draw(); } }
window.addEventListener('hashchange', closeDeck);

// The captain and crew of the boat, under the trip's date. Owner and managers.
const onDeck = p => ['crew', 'engineer'].includes(p.job);
// What is missing on a boat or a trip, in words.
function staffGaps(people){
  if(!staffOn('crew')) return ''; // trips go without staff in the app
  const captain = people.some(p => p.job === 'captain'), crews = people.filter(onDeck).length;
  if(!captain && !crews) return t('No captain or crew assigned');
  if(!captain) return t(crews === 1 ? 'No captain assigned, only 1 crew assigned' : 'No captain assigned');
  return crews > 1 ? '' : t(crews ? 'Only 1 crew assigned' : 'No crew assigned');
}
const gapLine = people => { const words = staffGaps(people); return words ? `<small class="fl-gap">${esc(words)}</small>` : ''; };
// "Bakku (C), Salman. No crew assigned"
const sailsWords = people => !staffOn('crew') ? '' : [people.filter(p => p.job === 'captain' || onDeck(p)).map(p => p.name + (p.job === 'captain' ? ' (C)' : '')).join(', '), staffGaps(people)].filter(Boolean).join('. ');
const awayPill = list => list.length ? dayPill(list[0].status) : '';
// Asks before a change of one trip, and whether the next trip back gets the same
// change. Answers {}, { back: its id } or null.
async function askTrip(title, more, yes, data, p, q){
  const back = data.back, on = id => back.on.includes(id), captain = back && q && q.job === 'captain' && data.people.find(x => x.job === 'captain' && x.id !== q.id && on(x.id));
  if(!back || !((q && !on(q.id)) || (p && on(p.id)) || captain) || (q && state.role !== 'owner' && q.boatId !== place.boatId && back.goes[q.id])) return (await askChoice(title, [more, more && lent(q) ? '' : t('Other trips stay as they are.')].filter(Boolean).join('\n'), [{ label: t(yes), value: true, main: true }])) ? {} : null;
  const also = (q && back.goes[q.id]) || [];
  const lines = [t('Do the same on the return trip?'), `${sfWay(back.stops)}, ${dayName(back.day)}, ${back.leaves}`,
    captain && (!p || captain.id !== p.id) ? tf('{name} is captain there now.', { name: captain.name }) : '',
    also.length ? goesToo(q, also) : '',
    lent(q) ? tf('{name} is off {boat} until the return trip arrives, and on its next trip from there.', { name: q.name, boat: (data.boats.find(x => x.id === q.boatId) || {}).name || '' }) : '',
    t('After the return trip, the usual staff are back.')].filter(Boolean);
  const which = await askChoice(title, [more, lines.join('\n')].filter(Boolean).join('\n\n'), [{ label: t('Yes, also the return trip'), value: 'both', main: true }, { label: t('No, this trip only'), value: 'one' }]);
  return which ? which === 'both' ? { back: back.id } : {} : null;
}
// Put on another boat: their own trips that day need somebody else.
const lent = q => !!q && !!q.boatId && q.boatId !== place.boatId;
const goesToo = (q, list) => tf(lent(q) ? '{name} is then taken off: {trips}.' : '{name} also goes that day: {trips}.', { name: q.name, trips: list.map(x => `${x.boatName} ${x.leaves}`).join(', ') });
const needsOther = q => lent(q) ? ` ${t('Assign other staff there. The app reminds you 30 and 15 minutes before it leaves.')}` : '';
async function tripOnly(change, button){
  const ok = await deck.send('PUT', place.path, change, { button, say: change.back ? 'Changed for this trip and the return trip' : 'Changed for this trip' });
  crewChanged();
  return ok;
}
// Names one after the other; each opens the popup.
function crewLines(list, id, left){ // `left`: the boat has gone, so they stay as they are
  if(!list || !staffOn('crew')) return '';
  const name = (words, arg, p) => `<span class="deck-name">${left ? `<b>${esc(words)}</b>` : `<button type="button" aria-haspopup="dialog" ${arDo('crew', `${id}|${arg}`)}>${esc(words)}</button>`}${p ? awayPill(p.away) || (p.standIn ? fleetPill('in_transit', t('This trip only')) : '') : ''}</span>`;
  const row = (label, some, job, empty) => `<div><span class="deck-job">${t(label)}</span><div>${some.map(p => name(p.name, `${job}|${p.id}`, p)).join('')}${left ? some.length ? '' : `<span class="deck-name">${t('Nobody')}</span>` : job === 'crew' || !some.length ? name(t(some.length ? 'Add' : empty), job) : ''}</div></div>`;
  return `<div class="deck">${row('Captain', list.filter(p => p.job === 'captain'), 'captain', 'Choose the captain')}${row('Crew', list.filter(onDeck), 'crew', 'Add crew')}${left ? '' : gapLine(list)}</div>`;
}
// Everybody who can sail, with who is on this trip (`here`) and who usually is.
function crewNow(){
  const [data, trip] = deck.paths().map(x => deck.get(x)), here = data.people.filter(p => trip.on.includes(p.id));
  const usual = p => p.boatId === place.boatId && trip.off.includes(p.id) && !trip.on.includes(p.id);
  const canSail = q => q.canMove && (state.role === 'owner' || q.boatId === place.boatId || !trip.goes[q.id]);
  return { ...data, where: trip.where || {}, sea: trip.sea || {}, from: trip.from, goes: trip.goes, back: trip.back, here, usual, canSail };
}
function tripCrew(){
  const data = crewNow(), { here, usual, canSail } = data, p = here.find(x => x.id === place.personId), boat = x => (data.boats.find(y => y.id === x.boatId) || {}).name || t('No boat'), captain = place.job === 'captain';
  const fits = x => captain ? x.job === 'captain' : p ? x.job === p.job : onDeck(x);
  const others = data.people.filter(x => !here.includes(x) && fits(x) && canSail(x));
  const line = (x, more, attr) => sfLine(x.name, more, awayPill(x.away), attr);
  const goes = x => (data.goes[x.id] || []).map(y => y.leaves).join(', ');
  const list = (label, some) => some.length ? sfGroup(t(label)) + sfList(some.map(x => line(x, [t(JOB_NAMES[x.job]), x.boatId && !usual(x) ? boat(x) : '', data.where[x.id] ? tf('in {island}', { island: data.where[x.id] }) : '', data.sea[x.id] ? tf('at sea now with {boat}', { boat: data.sea[x.id].boatName }) : goes(x) ? tf('goes {time}', { time: goes(x) }) : ''].filter(Boolean).join(', '), arDo('put', x.id)))) : '';
  return `<div class="deck-top"><h2>${esc(p ? tf(captain ? 'Change the captain' : 'Change {name}', { name: p.name }) : t(captain ? 'Choose the captain' : 'Add crew'))}</h2><button type="button" class="btn btn-ghost" ${arDo('close')} aria-label="${t('Close')}">\u2715</button></div>
    <p class="sub">${esc([boat({ boatId: place.boatId }), p && captain ? tf('now {name}', { name: p.name }) : '', t('this trip only')].filter(Boolean).join(', '))}</p>
    ${list('Usually on this boat', others.filter(usual))}
    ${list('On no boat', others.filter(x => !x.boatId))}
    ${list('On another boat', others.filter(x => x.boatId && !usual(x)))}
    ${others.length ? '' : sfEmpty(t(captain ? 'No other captain on the staff list.' : 'No other staff on the list.'))}
    <div class="fl-stack">${sfBtn(t('Add new staff'), arDo('newperson'))}${p ? sfBtn(tf('Take {name} off this trip', { name: p.name }), arDo('takeoff', p.id)) : ''}</div>
    <p class="fl-hint">${t('To change all trips, open Fleet and tap Change staff on the boat.')}</p>`;
}
/* A cancelled trip that goes after all, on speedboats and supply boats. */
const passed = x => !!x.day && new Date(`${x.day}T${x.leaves || '23:59'}:00+05:00`) <= new Date();
const tripTime = x => [x.day && dayName(x.day), x.leaves].filter(Boolean).join(', ');
// 'same': its own day and time, 'other': choose them, null: no.
// Cancelling a trip, with the reason the passengers read. null: keep it, '': no reason.
function askCancel(message){
  const answer = askChoice(t('Cancel this trip?'), message, [{ label: t('Yes, cancel the trip'), value: true, main: true }], t('No, keep the trip'));
  const box = [...document.querySelectorAll('[role=dialog] .trip-main')].pop();
  box.insertAdjacentHTML('beforebegin', `<div class="why-box"><label for="why">${t('Reason (optional)')}</label><div class="why-picks">${['Bad weather', 'Rough sea', 'Engine problem', 'Not enough passengers'].map(w => `<button type="button" aria-pressed="false">${t(w)}</button>`).join('')}</div>
    <input type="text" id="why" maxlength="60" autocomplete="off" placeholder="${t('Or write it yourself')}"></div>`);
  const input = document.getElementById('why'), picks = [...box.previousElementSibling.querySelectorAll('.why-picks button')], show = () => picks.forEach(p => p.setAttribute('aria-pressed', p.textContent === input.value.trim()));
  picks.forEach(p => p.addEventListener('click', () => { input.value = input.value === p.textContent ? '' : p.textContent; show(); }));
  input.addEventListener('input', show);
  return answer.then(yes => yes ? input.value.trim() : null);
}
async function askAgain(x, about, when, people, more){
  if(passed(x)) return 'other';
  const names = people.filter(p => p.job === 'captain' || onDeck(p)).map(p => p.name + (p.job === 'captain' ? ' (C)' : '')).join(', ');
  return askChoice(t('Reschedule this trip?'), `${about}\n\n${t('Same date and time')}: ${when}${staffOn('crew') ? `\n${t('Same staff')}: ${names || t('no staff assigned')}` : ''}${more ? `\n\n${more}` : ''}`,
    [{ label: t(staffOn('crew') ? 'Yes, same date, time and staff' : 'Yes, same date and time'), value: 'same', main: true }, { label: t('Another date or time'), value: 'other' }], '', t('No, keep it cancelled'));
}
const againForm = (x, late, more) => ({
  title: 'Reschedule the trip', sub: `${sfWay(x.stops)}. ${[late ? t('Its time has passed, so choose a new one.') : '', staffOn('crew') ? t('The staff stay the same.') : ''].filter(Boolean).join(' ')}`.trim(), save: 'Reschedule',
  fields: [{ id: 'day', label: 'Day', type: 'date', value: late ? todayHere() : x.day }, ...(more || []), { id: 'leaves', label: 'Leaves at', type: 'time', value: x.leaves }],
  check: v => !v.day ? 'Choose the day.' : !v.leaves ? 'Enter the time it leaves.' : v.loading && v.loading > v.leaves ? 'Departure time cannot be before loading time.' : passed(v) ? 'This time has passed. Choose another day or time.' : '',
});
function manageTrip(data, id){
  const x = data.trip, open = ['open', 'sea'].includes(x.status), waits = x.status === 'open';
  return `${sfBack(arDo('tofleet'), t(booking.fromList ? 'Fleet' : 'Back'))}
    <div class="fl-top" style="margin-bottom:10px;"><div><h2>${esc(sfWay(x.stops))}</h2><small>${esc(`${dayName(x.day)}, ${x.boatName}`)}</small></div>${tripPill(x)}</div>
    ${overHint(x, true)}${staffOn('crew') ? sfGroup(t('Who sails')) + (crewLines(data.people, id, x.status === 'sea' || x.late) || sfEmpty(t(open ? 'Not entered' : x.status === 'cancelled' ? 'This trip was cancelled.' : 'This trip has ended.'))) : ''}
    ${sfGroup(t('Times'))}${sfList([
      sfLine(t('Departure'), waits ? t('Day and time it leaves') : '', `<b>${esc(`${dayName(x.day)}, ${x.leaves}`)}</b>`, waits ? arDo('time', id) : ''),
      waits && x.boards ? sfLine(t('Boarding starts'), '', `<b>${esc(boardingWord(x))}</b>`) : '',
      waits ? sfLine(t('Cancel this trip'), x.hire ? t('You cancel: the customer gets everything back or a new date') : '', '', arDo('canceltrip', id)) : '',
    ].filter(Boolean))}
    ${islandTimes(x)}${againBtn(x, id)}
    ${sfSums([x.hire ? x.sold ? [t('Private hire'), countOf(x.sold, '1 guest', '{n} guests')] : null : [t('Sold'), tf('{a} of {b} seats', { a: x.sold, b: x.seats })], [t('On board'), x.boarded], x.owing ? [t('Not paid'), owingWords(x)] : null])}
    ${sfBtn(t('Tickets and passengers'), `${arDo('tickets', id)} style="width:100%;"`)}`;
}
// Why nothing can be done with a trip whose time is long gone.
function overHint(x, lead){
  const words = x.missed && x.status === 'cancelled' ? 'Trip cancelled, as the boat did not depart from {place}.'
    : !x.late ? '' : lead ? 'The boat has not departed from {place}. Change the departure or cancel the trip.' : 'The boat has not departed from {place}.';
  if(x.late && lead && x.id && !(x.missed && x.status === 'cancelled')) return whatHappened(x, x.id);
  return words ? `<div class="fl-stop">${esc(tf(words, { place: x.stops[0] }))}</div>` : x.reason ? `<div class="fl-stop">${esc(tf('Trip cancelled. Reason: {why}', { why: x.reason }))}</div>` : '';
}
const againBtn = (x, id) => x.status === 'cancelled' && isTripLead() ? sfBtn(t('Reschedule'), `${arDo('again', id)} style="width:100%;margin-bottom:14px;"`, 'btn-primary') : '';
const boardingWord = x => `${x.boards.day === x.day ? '' : `${dayName(x.boards.day)}, `}${x.boards.time}`;
function tripScreen(data, id){
  if(tripInFleet()) return manageTrip(data, id);
  const x = data.trip, live = data.bookings.filter(b => b.status !== 'cancelled'), gone = data.bookings.filter(b => b.status === 'cancelled'), lead = isTripLead(), open = ['open', 'sea'].includes(x.status);
  const waits = x.status === 'open' && !x.late; // what can't be done any more once the boat has left
  const sells = data.canSell && waits && !x.hire, sees = data.canSell, counter = data.counterOpen !== false, can = data.can || EVERYTHING, early = open && x.step === 0 ? leavingEarly(x.day, x.leaves, () => { if(booking.view === 'trip') booking.draw(); }) : '', noBoarding = (x.boards || x).day > todayHere(), step = open && nextStepWords(x), stop = Math.ceil(x.step / 2);
  const line = b => sfLine(b.name + (b.people.length > 1 && !b.hire ? ` +${b.people.length - 1}` : ''), b.hire ? hireWhole(b.people.length) : `${tf('Seat {n}', { n: b.people.map(p => p.seat).join(', ') })}${x.stops.length > 2 ? `, ${sfWay([x.stops[b.from], x.stops[b.to]])}` : ''}`, ticketPill(b), arGo('ticket', `${id}|${b.id}`));
  const passengersOf = list => list.length < live.length && !list.length ? '' : sfGroup(t(list.length < live.length ? 'Other passengers' : 'Passengers')) + (sfList(list.map(line)) || sfEmpty(t('Nobody has booked yet.')));
  return `${x.hire && can.hire ? sfBack(arGo('hires'), t('Private hire')) : sfBack(arGo(''), t('Speedboat booking'))}
    <div class="fl-top" style="margin-bottom:10px;"><div><h2>${esc(sfWay(x.stops))}</h2><small>${esc(`${dayName(x.day)}, ${x.leaves}, ${x.boatName}`)}</small></div>${tripPill(x)}</div>
    <div class="cols"><div>${overHint(x, lead)}${crewLines(data.people, id, x.status === 'sea' || x.late)}
    ${x.status === 'sea' && x.stops.length > 2 ? `<ol class="trip-steps">${x.stops.map((s, i) => `<li class="${i < stop ? 'done' : i === stop && !(x.step % 2) ? 'now' : ''}">${esc(s)}</li>`).join('')}</ol>` : ''}
    ${hireWant(data, id)}${sfSums([x.hire ? x.sold ? [t('Private hire'), countOf(x.sold, '1 guest', '{n} guests')] : null : [t('Sold'), tf('{a} of {b} seats', { a: x.sold, b: x.seats })], x.boards && waits ? [t(x.boardBy ? 'Boarding started' : 'Boarding starts'), boardingWord(x) + (x.boardBy ? `, ${x.boardBy}` : '')] : null, x.reserved && waits ? [t('Reserved'), countOf(x.reserved, '1 seat', '{n} seats')] : null, [t('On board'), x.boarded], lead && x.owing ? [t('Not paid'), owingWords(x)] : x.unpaid ? [t('Bookings not paid'), x.unpaid] : null])}
    ${againBtn(x, id)}${boardingCard(x, can)}
    ${open && !x.late ? `<div class="fl-pair">${sells && counter ? sfBtn(t('Sell tickets'), arDo('sell', id), 'btn-primary') : ''}${noBoarding || !can.board ? '' : sfBtn(t('Scan tickets'), arGo('scan', id), sells && counter ? '' : 'btn-primary')}</div>${sells && !counter ? `<p class="fl-hint" style="margin:0 0 12px;">${t('Ticket sales are switched off by seePlan right now.')}</p>` : ''}${!waits ? `<p class="fl-hint" style="margin:0 0 12px;">${t(data.takesParcels ? 'The boat has left. Tickets, parcels, the staff and the time of this trip can\u2019t be changed any more.' : 'The boat has left. Tickets, the staff and the time of this trip can\u2019t be changed any more.')}</p>` : sells || x.hire ? '' : `<p class="fl-hint" style="margin:0 0 12px;">${t('You can\u2019t book seats. The boat owner can turn this on for you.')}</p>`}${!can.sail ? '' : early ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(early)}</p>` : sfBtn(step.label, `${arDo('next', id)} style="width:100%;"`)}` : ''}
    </div><div>${sees || can.board ? owesHere(x, live) + passengersOf(live.filter(b => !(x.status === 'done' && lead && hasToPay(b)))) : ''}
    ${can.cargo && (data.parcels.length || (waits && data.takesParcels && !x.hire)) ? sfGroup(t('Parcels')) : ''}${sfList(data.parcels.map(p => sfLine(p.what, `${p.receiver}, ${x.stops[p.to]}`, fleetPill(p.status === 'collected' ? 'delivered' : 'loaded', t(PARCEL_NAMES[p.status])), arGo('parcel', `${id}|${p.id}`))))}
    ${waits && can.cargo && data.takesParcels && !x.hire ? sfBtn(t('Add a parcel'), `${arDo('parcel', id)} style="width:100%;margin-bottom:14px;"`) : ''}
    ${islandTimes(x)}${sfList([
      sees || can.board ? sfLine(t('Passenger list'), t('For the harbour, to print or send'), '', arGo('list', id)) : '',
      lead && waits && x.held && !x.hire ? sfLine(t('Reserved seats'), t('Seats nobody can book on this trip'), '', arDo('reserved', `${x.boatId}|${id}`)) : '',
      lead && x.status === 'open' ? sfLine(t('Change the departure'), t('Day and time it leaves'), '', arDo('time', id)) : '', lead && x.status === 'open' ? sfLine(t('Cancel this trip'), x.hire ? t('You cancel: the customer gets everything back or a new date') : '', '', arDo('canceltrip', id)) : '',
    ].filter(Boolean))}
    ${[['Money to give back', toGiveBack], ['Refunded', isRefunded], ['Cancelled bookings', b => !toGiveBack(b) && !isRefunded(b)]].map(([title, is]) => gone.some(is) ? sfGroup(t(title)) + sfList(gone.filter(is).map(line)) : '').join('')}</div></div>`;
}
function startSale(id){ if(sale.tripId !== id) Object.assign(sale, { tripId: id, from: 0, to: 0, seats: [] }); if(sale.again?.tripId !== id) sale.again = null; }
// Which stops can still be boarded at.
const stopsLeft = x => x.stops.map((s, i) => [i, s]).filter(([i]) => i < x.stops.length - 1 && x.step <= 2 * i);
function stopPickers(x, now){
  if(x.stops.length < 3) return '';
  const from = stopsLeft(x), pick = (name, label, list, v) => `<div><label for="pick-${name}">${t(label)}</label><select id="pick-${name}" ${arDo(name)}>${list.map(([i, s]) => `<option value="${i}" ${i === v ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>`;
  return `<div class="sf-two">${pick('from', 'From', from, now.from)}${pick('to', 'To', x.stops.map((s, i) => [i, s]).filter(([i]) => i > now.from), now.to)}</div>`;
}
const seatKey = `<div class="seat-key"><span><i class="seat"></i>${'{free}'}</span><span><i class="seat taken"></i>${'{taken}'}</span><span><i class="seat picked"></i>${'{yours}'}</span></div>`;
const heldKey = `<span><i class="seat held"></i>{held}</span>`;
const seatWords = (yours, some) => seatKey.replace('</div>', some ? `${heldKey.replace('{held}', t('Reserved'))}</div>` : '</div>').replace('{free}', t('Free')).replace('{taken}', t('Taken')).replace('{yours}', t(yours));
function pickMap(layout, taken, picked, action, kept = []){
  return seatMap(layout, n => kept.includes(n) && !taken.has(n) ? { cls: 'taken held', say: tf('Seat {n}, reserved', { n }) } : taken.has(n) ? { cls: 'taken', say: tf('Seat {n}, taken', { n }) } : { cls: picked.includes(n) ? 'picked' : '', attr: `${arDo(action, n)} aria-pressed="${picked.includes(n)}"` });
}
function sellScreen(data, id){
  const x = data.trip, from = x.status === 'open' ? stopsLeft(x) : [];
  startSale(id);
  if(!from.length) return `${sfBack(arGo('trip', id), t('Back'))}${sfEmpty(t('Seats on this trip are no longer sold.'))}`;
  if(!from.some(([i]) => i === sale.from)) Object.assign(sale, { from: from[0][0], to: 0 });
  if(sale.to <= sale.from) sale.to = x.stops.length - 1;
  const taken = new Set(data.taken.filter(s => s.leg >= sale.from && s.leg < sale.to).map(s => s.seat));
  const kept = x.held || [], anyKept = kept.some(n => !taken.has(n));
  sale.seats = sale.seats.filter(n => !taken.has(n) && !kept.includes(n));
  const fare = x.fares[`${sale.from}-${sale.to}`], free = sellFree(data), left = Object.values(seatNumbers(x.layout)).filter(free).length;
  // The trip back of a booking: as many seats as there, together. Once; after that they are changed by hand.
  if(sale.again && !sale.again.picked){ sale.again.picked = true; sale.seats = bestSeats(x.layout, free, sale.again.n) || []; }
  return `${sfBack(arGo('trip', id), t('Back'))}<h2>${t('Sell tickets')}</h2><p class="sub">${esc(tripTitle(x))}</p><div class="cols"><div>${stopPickers(x, sale)}
    <p class="sub">${[fareWord(fare), ...littleFares(x, fare)].map(esc).join('<br>')}</p>
    ${x.oldSeats ? `<p class="fl-hint" style="margin:0 0 10px;">${t('This trip was sold with the old seats, so it keeps them.')}</p>` : ''}
    </div><div><div class="fl-card">${pickMap(x.layout, taken, sale.seats, 'pick', kept)}${seatWords('Picked', anyKept)}</div>${pickForMe(sale.seats.length, left > sale.seats.length)}
    ${sfBtn(sale.seats.length ? countOf(sale.seats.length, 'Continue with 1 seat', 'Continue with {n} seats') : t('Tap the seats'), `${arDo('names', id)} ${sale.seats.length ? '' : 'disabled'}`, 'btn-primary btn-lg')}</div></div>`;
}
// Is this seat free from where to where they are selling?
function sellFree(data){
  const taken = new Set(data.taken.filter(s => s.leg >= sale.from && s.leg < sale.to).map(s => s.seat)), kept = data.trip.held || [];
  return n => !taken.has(n) && !kept.includes(n);
}
// Who sits where. The same form for the counter and for passengers buying themselves.
function passengersForm(trip, pick, o){
  const id = newEntryId(), fare = trip.fare || trip.fares[`${pick.from}-${pick.to}`], seats = [...pick.seats].sort((a, b) => a - b);
  const KINDS = kindsOf(trip, fare), price = k => kindPrice(trip, fare, k);
  const kind = i => `<label for="sf-kind-${i}">${t('Who is it?')}</label><select id="sf-kind-${i}">${KINDS.map(([k, w]) => `<option value="${k}">${esc(`${w}, ${kindCost(trip, fare, k)}`)}</option>`).join('')}</select>`;
  const idNo = i => `<label for="sf-id-${i}">${t('ID card or passport number (optional)')}</label><input type="text" id="sf-id-${i}" maxlength="40" autocomplete="off">`;
  // The person booking fills in their own details. The other seats stay closed
  // and go under that name, unless somebody opens one to write who sits there.
  const first = `<div class="sf-person"><label for="sf-name-0">${t('Full name')}</label><input type="text" id="sf-name-0" maxlength="80" autocomplete="name" value="${esc((o.again || o.me || {}).name || '')}">${kind(0)}${idNo(0)}</div>`;
  const other = (n, i) => `<details class="sf-seat"><summary><div><b>${esc(tf('Seat {n}', { n }))}</b><small id="sf-say-${i}"></small></div>${uiIcon('chev', 'chev')}</summary><label for="sf-name-${i}">${t('Full name (optional)')}</label><input type="text" id="sf-name-${i}" maxlength="80" autocomplete="off">${kind(i)}${idNo(i)}</details>`;
  const val = x => document.getElementById(`sf-${x}`).value.trim();
  return {
    title: seats.length > 1 ? 'Who is booking?' : 'Passenger', sub: `${sfWay([trip.stops[pick.from], trip.stops[pick.to]])}, ${dayName(trip.day)}, ${trip.leaves}. ${tf('Seat {n}', { n: seats.join(', ') })}`, save: 'Book these seats',
    fields: [
      { id: 'mobile', label: o.guest ? 'Guest\u2019s mobile number (optional)' : 'Mobile number', type: 'tel', value: o.again ? o.again.mobile : o.me && o.me.mobile }, { id: 'people', type: 'html', html: first },
      seats.length > 1 ? { id: 'others', type: 'html', html: `<b class="week-name">${t('Other seats')}</b><p class="fl-hint" style="margin:2px 0 10px;">${t('They are booked under the same name. Open a seat to add another passenger\u2019s details.')}</p>${seats.slice(1).map((n, i) => other(n, i + 1)).join('')}` } : null,
      o.method ? { id: 'method', label: 'Payment', type: 'select', value: '', options: [['', t('Not paid yet')], ['cash', t('Paid in cash')], ['transfer', t('Paid by bank transfer')]], hint: 'If it is not paid yet, you can send the customer a payment link next.', ...o.method } : null,
      o.after || o.note ? { id: 'told', type: 'html', html: `${o.after ? '<p class="fl-hint" id="sf-after" style="margin-top:0;color:var(--ink);"></p>' : ''}${o.note ? `<p class="fl-hint" id="sf-note" style="margin-top:0;">${esc(typeof o.note === 'function' ? '' : o.note)}</p>` : ''}` } : null,
      { id: 'sum', type: 'html', foot: true, html: `<div class="load-total"><span>${t('Total')}</span><b id="sf-total"></b></div>` },
    ],
    wire: root => {
      const chosen = new Set(); // seats whose kind was picked by hand; the others follow the person booking
      const update = () => {
        seats.forEach((_, i) => {
          if(!i) return;
          if(!chosen.has(i)) document.getElementById(`sf-kind-${i}`).value = val('kind-0').replace(/[ci]/, '');
          const k = val(`kind-${i}`);
          document.getElementById(`sf-say-${i}`).textContent = [val(`name-${i}`) || val('name-0'), KINDS.find(x => x[0] === k)[1], kindCost(trip, fare, k)].filter(Boolean).join(', ');
        });
        document.getElementById('sf-total').textContent = bothWord(...[false, true].map(usd => seats.reduce((n, _, i) => { const k = val(`kind-${i}`); return k.includes('v') === usd ? n + price(k) : n; }, 0)));
        if(o.after) document.getElementById('sf-after').textContent = o.after(seats.map((_, i) => { const k = val(`kind-${i}`); return { fare: price(k), usd: k.includes('v') }; }), o.method && val('method'));
        if(typeof o.note === 'function') document.getElementById('sf-note').textContent = o.note(o.method && val('method'));
      };
      if(o.method) document.getElementById('sf-method').addEventListener('change', update);
      seats.forEach((_, i) => {
        document.getElementById(`sf-kind-${i}`).addEventListener('change', () => { chosen.add(i); update(); });
        document.getElementById(`sf-name-${i}`).addEventListener('input', update);
      });
      update();
      if(o.again) samePassengers(root, o.again.people, KINDS);
      if(o.known) knownPassenger(root);
    },
    check: v => !val('name-0') ? 'Enter the name.' : o.guest && !v.mobile ? '' : v.mobile.replace(/\D/g, '').length < 7 ? 'Check the mobile number.' : '',
    submit: v => sendBooking(o, { id, from: pick.from, to: pick.to, mobile: v.mobile, name: val('name-0'), method: v.method || undefined, people: seats.map((seat, i) => ({ seat, name: val(`name-${i}`) || val('name-0'), idNo: val(`id-${i}`), visitor: val(`kind-${i}`).includes('v'), child: val(`kind-${i}`).includes('c'), infant: val(`kind-${i}`).includes('i') })) }),
    done: (answer, v) => { pick.seats = []; pick.again = null; o.done(answer, v); },
    failed: e => { if(e.data && e.data.taken){ alert(t(e.message)); pick.seats = []; o.taken(); } },
  };
}

// An unpaid booking of the same name and number is there already: one booking to pay, or two?
async function sendBooking(o, body){
  if(o.guest || body.method) return o.submit(body); // an agent's, or paid at once: always its own booking
  try{ return await o.submit({ ...body, ask: true }); }
  catch(e){
    const x = e.data && e.data.same;
    if(!x) throw e;
    const add = await askChoice(t('Add to the booking made before?'), `${tf('{name} has a booking on this trip that is not paid yet.', { name: x.name })}\n${tf('Seat {n}', { n: x.seats.join(', ') })}, ${bothWord(x.total, x.totalUsd)}\n\n${t('In the same booking, all seats are paid together.')}`,
      [{ label: t('Add to the same booking'), value: 'add', main: true }, { label: t('Keep as a separate booking'), value: 'own' }]);
    if(!add) throw Object.assign(e, { kept: true });
    const answer = await o.submit(add === 'add' ? { ...body, join: x.code } : body);
    return add === 'add' ? { ...answer, added: true } : answer;
  }
}

/* ---------------- One ticket ---------------- */
// A number as WhatsApp and Viber want it: with the country, without signs.
function worldNumber(mobile){ const n = mobile.replace(/\D/g, '').replace(/^00/, ''); return /^[79]\d{6}$/.test(n) ? '960' + n : n; }
function sendInApp(app, mobile, words){
  if(app === 'whatsapp'){ window.open(`https://wa.me/${worldNumber(mobile)}?text=${encodeURIComponent(words)}`, '_blank'); return; }
  // Viber opens the chat with this number; not every version fills in the text, so it is copied too.
  navigator.clipboard?.writeText(words).then(() => showToast(t('Message copied. Paste it in the chat if it is empty.')), () => {});
  location.href = `viber://chat?number=${encodeURIComponent('+' + worldNumber(mobile))}&draft=${encodeURIComponent(words)}`;
}
// What the customer gets: the ticket, or the link to pay for it. The same page shows both.
function ticketWords(){
  const { b, trip: x, places, tracking } = openTicket();
  if(b.status === 'cancelled') return cancelledWords(b, x);
  const link = pageLink('t/' + b.code), seats = b.hire ? hireWhole(b.people.length) : countOf(b.people.length, '1 seat', '{n} seats'), now = b.hire ? bothWord(b.due, b.dueUsd) : bothWord(b.total, b.totalUsd);
  return [`${t(b.paidAt ? 'Your ticket' : 'Your booking')}: ${seats}, ${bookedWords(x, b)}, ${dayName(x.day)}`, `${t('Boat')}: ${x.boatName}`,
    `${t('Leaves from')}: ${leavesFrom(x.stops[b.from], places[b.from])}${b.from ? '' : `, ${x.leaves}`}`,
    b.paidAt ? `${t('Open your ticket:')} ${link}` : `${tf(b.hire && b.hire.deposit && !b.hire.got ? 'Deposit to pay: {n}.' : 'To pay: {n}.', { n: now })} ${t('Open this link to pay:')} ${link}`, tracking ? `${t('Track the boat:')} ${tracking}` : ''].filter(Boolean).join('\n');
}
function openTicket(){ const [trip, id] = booking.arg.split('|'), data = booking.get(tripPath(trip)); return { places: data.places || [], tracking: data.tracking, trip: data.trip, b: data.bookings.find(x => x.id === id) }; }
const ENDED = { late: 'Not paid in time.', trip: 'The trip was cancelled.', staff: 'Cancelled by the boat.', passenger: 'Cancelled by the passenger.' };
// Why this one has to be paid before boarding.
const whyFirst = b => b.hire ? 'A private hire must be paid in full before boarding.' : b.agent ? 'An agent booked this. It must be paid before boarding.' : b.payFirst ? 'The customer booked this in the app. It must be paid before boarding.' : 'It must be paid before boarding.';
function ticketScreen(data, arg){
  const [tripId, id] = arg.split('|'), b = data.bookings.find(x => x.id === id), x = data.trip;
  if(!b) return `${sfBack(arGo('trip', tripId), t('Back'))}${sfEmpty(t('This booking is no longer here.'))}`;
  const sells = data.canSell, live = b.status !== 'cancelled', lead = isTripLead(), boarded = b.people.some(p => p.boardedAt), open = ['open', 'sea'].includes(x.status);
  // Boarding by hand, without the QR code.
  const boards = (data.can || EVERYTHING).board, board = boards && live && open && mayBoard(b, x) && (x.boards || x).day <= todayHere(), waiting = b.people.filter(p => !p.boardedAt);
  const slip = `<div id="slip-box">${b.hasSlip && sells ? sfBtn(t('See the payment slip'), `${arDo('slip', id)} style="width:100%;margin-bottom:12px;"`) : ''}</div>`;
  return `${sfBack(arGo('trip', tripId), t('Trip'))}
    <div class="fl-top" style="margin-bottom:10px;"><div><h2>${esc(b.name)}</h2><small>${telLink(b.mobile)}</small><small>${esc(`${bookedWay(x, b)}, ${dayName(x.day)}, ${x.leaves}`)}</small></div>${ticketPill(b)}</div>
    ${b.status === 'held' && b.keepUntil ? `<p class="fl-hint" style="margin:0 0 10px;">${esc(tf(b.hire ? 'The boat is kept until {time}, then it is free again.' : 'Kept until {time}, then the seats go back on sale.', { time: fleetWhen(b.keepUntil) }))}</p>` : ''}
    ${!live ? `<p class="fl-hint" style="margin:0 0 10px;">${t(ENDED[b.ended] || '')}</p>` : ''}
    ${sells ? changeCard(b) : ''}${b.movedFrom && live ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(tf('You changed the time of this trip. Before: {n}.', { n: `${dayName(b.movedFrom.slice(0, 10))}, ${b.movedFrom.slice(11)}` }))}</p>` : ''}${sells ? refundCard(b, data) : ''}
    ${b.hire && live && !b.paidAt ? `<div class="fl-card pay-total"><span>${t(b.hire.got ? 'Left to pay before boarding' : b.hire.deposit ? 'Deposit to pay now' : 'To pay now')}</span><b>${esc(bothWord(b.due, b.dueUsd))}</b></div>` : ''}
    ${live && !b.paidAt && sells ? b.hasSlip ? `${slip}<div class="fl-stack" style="margin-bottom:14px;">${sfBtn(t('Approve the payment'), arDo('pay', `${id}|transfer`), 'btn-primary btn-lg')}${sfBtn(t('The slip is not right'), arDo('refuse', id))}</div>`
      : `${b.agent ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(tf(b.guestPaid ? 'The guest has paid {name}. Now {name} pays you and sends the slip.' : b.collect ? 'The guest pays {name}, then {name} pays you.' : '{name} pays for this booking and sends the slip.', { name: b.agentName }))}</p>` : sendCard(b, data)}${sfGroup(t('Paid to you already?'))}<div class="fl-pair" style="margin-bottom:14px;">${sfBtn(t('Paid in cash'), arDo('pay', `${id}|cash`))}${sfBtn(t('Money is in the bank'), arDo('pay', `${id}|transfer`))}</div>${b.hire && b.hire.deposit && !b.hire.got ? sfBtn(t('All of it is paid'), `${arDo('payall', id)} style="width:100%;margin-bottom:14px;"`) : ''}` : ''}
    ${b.hire ? `<details class="sf-details"><summary>${t('Guests')} (${b.people.length})</summary>` : ''}${sfList(b.people.map(p => sfLine(p.name, b.hire ? tf('Seat {n}', { n: p.seat }) : [tf('Seat {n}', { n: p.seat }), t(p.visitor ? 'Tourist' : 'Local') + (p.infant ? `, ${t('infant')}` : p.child ? `, ${t('child')}` : ''), p.idNo, p.fare ? priceWord(p.fare, p.usd) : t('free')].filter(Boolean).join(' \u00b7 '), p.boardedAt ? fleetPill('in_transit', t('On board')) : board && waiting.length > 1 ? fleetPill('delivered', t('Board')) : '', !p.boardedAt && board && waiting.length > 1 ? arDo('board', `${id}|${p.id}`) : '')))}${b.hire ? '</details>' : ''}
    ${board && waiting.length && !b.paidAt ? `<p class="fl-hint" style="margin:0 0 10px;">${t('Not paid yet. They can board now and pay later.')}</p>` : ''}${boards && live && open && x.boardUnpaid !== undefined && !b.paidAt && !mayBoard(b, x) ? `<p class="fl-hint" style="margin:0 0 12px;">${t(whyFirst(b))}</p>` : ''}
    ${board && waiting.length ? sfBtn(waiting.length > 1 ? tf('Board all {n}', { n: waiting.length }) : t('Put on board'), `${arDo('board', `${id}|`)} style="width:100%;margin-bottom:12px;"`, 'btn-primary btn-lg') : ''}
    ${b.hire ? hireMoney(b) : sfSums([[t('Total'), bothWord(b.total, b.totalUsd)], b.commission || b.commissionUsd ? [t('Commission of the agent'), bothWord(b.commission, b.commissionUsd)] : null, b.commission || b.commissionUsd ? [t('You get'), bothWord(b.due, b.dueUsd), 'sum'] : null, b.paidAt ? [t('Paid'), `${t(b.onAccount ? 'On the agent\u2019s account' : b.method === 'transfer' ? 'Bank transfer' : 'Cash')}, ${fleetWhen(b.paidAt)}`] : null, !live && b.refund + b.refundUsd ? [t(b.onAccount ? 'Taken off the account' : b.agent ? 'You owe the agent' : b.refundedAt ? 'Refunded' : 'Money to give back'), bothWord(b.refund, b.refundUsd)] : null, [t('Ticket code'), spaced(b.code)], [t(b.agent ? 'Agent' : 'Sold by'), b.isPublic ? t('Booked by the passenger') : b.by]])}
    ${b.paidAt || !live ? slip + (live && sells ? sendCard(b, data) : '') : ''}
    ${live ? `<div class="fl-stack">${sells ? '' : sfBtn(t('Send the ticket'), arDo('share'))}
      ${sells && !b.hire && !b.agent && x.status !== 'done' ? sfBtn(t('Book the return trip'), arDo('back')) : ''}
      ${open && !boarded && sells && !b.hire ? sfBtn(t(x.status === 'open' ? 'Move to other seats or another trip' : 'Move to another trip'), arDo('move', id)) : ''}
      ${boarded && boards ? sfBtn(t('Not on board after all'), arDo('board', `${id}||no`)) : ''}
      ${!boarded && (b.paidAt || (b.hire && b.hire.got) ? lead : sells) ? sfBtn(t(b.hire ? 'The customer cancels' : 'Cancel the booking'), arDo('cancel', id), 'btn-danger') : ''}</div>` : ''}
    ${!live && b.refund + b.refundUsd > 0 && !b.refundedAt && lead ? `<div class="sf-foot page-foot">${sfBtn(t('Refunded'), arDo('refunded', id), 'btn-primary btn-lg')}</div>` : ''}`;
}
// The same as a picture: what to pay and where, with the link as a QR code; or,
// once paid, the ticket with the code for boarding. For a cancelled one it is
// the link to choose what happens with the money, and never a boarding code.
const ticketPicture = { name: '', html: '', qr: '', file: null, making: null };
function drawTicketPicture(b, data){
  const x = data.trip, bank = data.bank || {}, off = b.status === 'cancelled', paid = !!b.paidAt && !off, link = pageLink('t/' + b.code), both = b.total && b.totalUsd, [now, nowUsd] = b.hire ? [b.due, b.dueUsd] : [b.total, b.totalUsd];
  const accounts = paid || off ? [] : [[now, bank.number, 'Account number', fmtMoney(now)], [nowUsd, bank.usd, 'USD account number', usdWord(nowUsd)]].filter(([n, account]) => n && account);
  const html = ticketCard({
    way: bookedWay(x, b), when: `${dayName(x.day)}, ${x.leaves}`, side: `<i>${t(off ? 'Cancelled' : paid ? 'Paid' : 'Not paid')}</i>`, // an agent's guest is not told the price
    rows: [[t('Name'), b.name], [t('Boat'), x.boatName], [t('Leaves from'), leavesFrom(x.stops[b.from], (data.places || [])[b.from])], b.hire ? [t('Private hire'), countOf(b.people.length, '1 guest', '{n} guests')] : [t('Seats'), seatsWord(b.people)],
      ...(off ? [[t('Refund'), bothWord(b.refund, b.refundUsd), 1]] : paid ? [b.agent ? [t('Booked by'), b.agentName, 1] : [t('Paid'), bothWord(b.total, b.totalUsd), 1]] : [[t(b.hire && b.hire.deposit && !b.hire.got ? 'Deposit to pay' : 'To pay'), bothWord(now, nowUsd), !accounts.length || !bank.name], accounts.length && bank.name ? [t('Account name'), bank.name] : null]),
      ...accounts.map(([, account, label, amount]) => [t(label), both ? `${account} (${amount})` : account, 1])],
    qr: '<img data-qr alt="">', code: paid ? spaced(b.code) : t(!off ? 'Scan this to pay and send the slip' : b.hire ? 'Scan this for a new date or a refund' : b.canChoose ? 'Scan this to choose another trip' : b.ended === 'trip' ? 'Scan this to choose another trip or ask for a refund' : 'Scan this to write the account for your money'),
    under: [paid ? t('Show this when you board.') : link, !paid && b.status === 'held' && b.keepUntil ? tf('Pay before: {time}', { time: fleetWhen(b.keepUntil) }) : '', data.tracking && !off ? `${t('Track the boat:')} ${data.tracking}` : '', data.contact ? `${t('Questions? Call the boat:')} ${data.contact}` : ''],
  });
  if(html === ticketPicture.html && (ticketPicture.file || ticketPicture.making)) return;
  Object.assign(ticketPicture, { html, name: `seePlan ${t(off ? 'Cancelled' : paid ? 'Ticket' : 'Booking')} ${b.code}`, qr: paid ? 'SEAFARE:' + b.code : link });
  makePicture(ticketPicture);
}
// Sends the customer the link, straight to the number in the booking.
function sendCard(b, data){
  drawTicketPicture(b, data);
  return `<div class="fl-card send-card"><b class="week-name">${t(b.paidAt ? 'Send the ticket' : 'Send the payment link')}</b><p class="sub" style="margin:2px 0 12px;">${esc(tf(b.paidAt ? 'To {n}. The link shows the ticket with its QR code.' : 'To {n}. The customer opens it, pays and sends the slip. You then approve it here.', { n: b.mobile }))}</p>
    <div class="fl-pair" style="margin-bottom:10px;"><button type="button" class="btn btn-app" ${arDo('whatsapp')}>${appIcon('whatsapp')}WhatsApp</button><button type="button" class="btn btn-app" ${arDo('viber')}>${appIcon('viber')}Viber</button></div><div class="fl-pair" style="margin:0;">${sfBtn(t('Save as image'), arDo('picture'))}${sfBtn(t('Another way'), arDo('share'))}</div>
    ${isTripLead() && data.places && !data.places[b.from] ? `<button type="button" class="btn-link" style="margin-top:6px;" ${arDo('addplace')}>${t('Add where the boat leaves from')}</button>` : ''}</div>`;
}
function refundForm(b){
  const due = b.hire ? { mvr: b.ruleBack ? b.ruleBack.mvr : 0, usd: b.ruleBack ? b.ruleBack.usd : 0, inUsd: b.hire.usd } : { mvr: b.due, usd: b.dueUsd, inUsd: !!b.dueUsd };
  return {
    title: b.hire ? 'The customer cancels' : 'Cancel the booking', sub: b.hire ? t('This is for when the customer cancels. If you cancel, use Cancel this trip: the customer then gets everything back or a new date.') : b.people.map(p => p.name).join(', '), save: 'Cancel the booking',
    fields: [
      b.rulePct === undefined ? null : { id: 'rule', type: 'html', html: `<p class="fl-hint" style="margin-top:0;">${esc(b.fault ? t('You changed the time of this trip, so the customer can get a full refund.') : tf(b.hire ? 'By the rules of this hire the customer gets {n} back now. You can give more or less.' : 'By your ticket rules the customer gets {n} back now. You can give more or less.', { n: b.ruleBack ? bothWord(b.ruleBack.mvr, b.ruleBack.usd) : `${b.rulePct}%` }))}</p>` },
      (b.hire ? !due.inUsd : b.due || !b.dueUsd) ? { id: 'refund', label: b.onAccount ? 'How much comes off the agent\u2019s account, MVR?' : 'How much do you give back, MVR?', type: 'num', value: due.mvr, hint: b.onAccount ? '' : b.agent ? 'You owe this to the agent. Pay it in More, Agents.' : 'Enter 0 to give nothing back.' } : null,
      due.inUsd ? { id: 'refundUsd', label: b.onAccount ? 'How much comes off the agent\u2019s account, USD?' : 'How much do you give back, USD?', type: 'num', value: due.usd, hint: b.onAccount ? '' : b.agent ? 'You owe this to the agent. Pay it in More, Agents.' : 'Enter 0 to give nothing back.' } : null,
    ],
    submit: v => sfSend('POST', speedPath(`/bookings/${b.id}/cancel`), { refund: Number(v.refund || 0), refundUsd: Number(v.refundUsd || 0) }),
  };
}
function moveScreen(data){
  const b = move.booking, old = booking.get(tripPath(b.tripId)).trip, names = [old.stops[b.from], old.stops[b.to]];
  const fits = data.trips.filter(x => { const [a, z] = names.map(n => x.stops.findIndex(s => sameStop(s, n))); return a >= 0 && z > a && x.status === 'open' && x.step <= 2 * a; });
  return `${sfBack(arGo('ticket', `${b.tripId}|${b.id}`), t('Back'))}<h2>${t('Move to other seats or another trip')}</h2><p class="sub">${esc(`${b.name}, ${sfWay(names)}`)}</p>
    <label for="move-day">${t('Day')}</label><input type="date" id="move-day" value="${esc(move.day)}" ${arDo('moveday')}>
    ${sfList(fits.map(x => sfLine(x.leaves, `${sfWay(x.stops)}, ${x.boatName}${x.id === b.tripId ? `, ${t('this trip')}` : ''}`, tripPill(x), arDo('movetrip', x.id)))) || sfEmpty(t('No trip goes this way on that day.'))}`;
}
function moveSeats(data, id){
  const b = move.booking, old = booking.get(tripPath(b.tripId)).trip, x = data.trip, [from, to] = [b.from, b.to].map(i => x.stops.findIndex(s => sameStop(s, old.stops[i])));
  const taken = new Set(data.taken.filter(s => s.leg >= from && s.leg < to && s.bookingId !== b.id).map(s => s.seat)), left = b.people.length - move.seats.length, mine = b.tripId === id ? b.people.map(p => p.seat) : [], kept = (x.held || []).filter(n => !mine.includes(n));
  return `${sfBack(arGo('move'), t('Back'))}<h2>${t('Choose the new seats')}</h2><p class="sub">${esc(tripTitle(x))}</p>
    <div class="fl-card">${pickMap(x.layout, taken, move.seats, 'movepick', kept)}${seatWords('Picked', kept.some(n => !taken.has(n)))}</div>
    <p class="fl-hint" style="margin:0 0 12px;">${t('The price stays the same.')}</p>
    ${sfBtn(left ? tf('Pick {n} more', { n: left }) : t('Move here'), `${arDo('movesave', id)} ${left ? 'disabled' : ''}`, 'btn-primary btn-lg')}`;
}

/* ---------------- Boarding ---------------- */
let scanCode = '';
async function checkCode(tripId, code){
  scanCode = code;
  try{ scanned = await sfSend('POST', `${tripPath(tripId)}/scan`, { code }); }
  catch(e){ console.error('scan failed', e); scanned = { state: '', error: e.status && e.status < 500 ? e.message : 'Could not load. Check your connection and try again.' }; }
  if(booking.view === 'scan') booking.draw();
}
function rescan(){ if(scanCode) checkCode(booking.arg, scanCode); }
function scanScreen(data, id){
  const x = data.trip, s = scanned, b = s && s.booking, owes = b && !b.paidAt && ['valid', 'unpaid', 'used'].includes(s.state);
  const words = s && (owes && s.state === 'valid' ? ['Not paid yet, can board', 'warn'] : owes && s.state === 'used' ? ['On board, not paid', 'warn'] : TICKET_WORDS[s.state]);
  const waiting = b && b.people.filter(p => !p.boardedAt);
  return `${sfBack(arGo('trip', id), t('Trip'))}<h2>${t('Scan tickets')}</h2><p class="sub">${esc(`${sfWay(x.stops)}, ${x.leaves}. ${tf('{a} of {b} on board', { a: x.boarded, b: x.sold })}`)}</p>
    ${x.boards && x.status === 'open' && !x.boardOpen ? boardingCard(x, data.can || EVERYTHING) : ''}${x.boards && x.status === 'open' && !x.boardOpen && !s ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(tf('Boarding starts at {time}. You can check tickets before that.', { time: boardingWord(x) }))}</p>` : ''}
    ${s ? `<div class="scan-card ${words ? words[1] : 'bad'}" role="status"><b>${t(words ? words[0] : s.error)}</b>${b ? `<span>${esc(`${b.name}, ${tf('Seat {n}', { n: b.people.map(p => p.seat).join(', ') })}`)}</span>` : ''}${s.trip ? `<span>${esc(tripTitle(s.trip))}</span>` : ''}</div>
      ${owes && s.state === 'unpaid' ? `<p class="sub">${t(whyFirst(b))}</p>` : ''}${owes && s.state === 'unpaid' && !data.canSell ? `<p class="sub">${t('Ask the captain, a manager or the ticket office to take the payment.')}</p>` : ''}${owes && data.canSell ? sfBtn(tf('Take {n} in cash', { n: bothWord(b.due, b.dueUsd) }), `data-scan-pay="${esc(b.id)}" style="width:100%;margin-bottom:12px;"`, s.state === 'unpaid' ? 'btn-primary btn-lg' : undefined) : ''}
      ${b && s.state === 'valid' ? sfList(b.people.map(p => sfLine(p.name, tf('Seat {n}', { n: p.seat }), p.boardedAt ? fleetPill('in_transit', t('On board')) : fleetPill('delivered', t('Board')), p.boardedAt ? '' : arDo('board', `${b.id}|${p.id}`)))) + (waiting.length > 1 ? sfBtn(tf('Board all {n}', { n: waiting.length }), arDo('board', `${b.id}|`), 'btn-primary btn-lg') : '') : ''}` : ''}
    <div class="fl-stack">${sfBtn(s ? t('Scan the next one') : t('Scan with the camera'), arDo('camera', id), s && ['valid', 'unpaid'].includes(s.state) ? '' : 'btn-primary btn-lg')}</div>
    <form id="scan-form"><label for="scan-text">${t('Or type the ticket code')}</label><div class="sf-two"><input type="text" id="scan-text" autocapitalize="characters" autocomplete="off" maxlength="14"><button type="submit" class="btn btn-ghost">${t('Check')}</button></div></form>`;
}
// Forms that live inside these screens.
const drawBooking = booking.wire;
booking.wire = root => {
  drawBooking(root);
  const boat = root.querySelector('.board-boats.many [aria-pressed=true]'); // the chosen boat, when the row is longer than the page
  if(boat) boat.parentElement.scrollLeft = boat.offsetLeft - (boat.parentElement.clientWidth - boat.offsetWidth) / 2;
  root.querySelector('#find-form')?.addEventListener('submit', e => { e.preventDefault(); foundText = document.getElementById('find-text').value.trim(); booking.draw(); });
  root.querySelector('#scan-form')?.addEventListener('submit', e => { e.preventDefault(); const code = document.getElementById('scan-text').value; if(code.trim()) checkCode(booking.arg, code); });
  root.querySelector('[data-scan-pay]')?.addEventListener('click', async e => { if(await booking.send('POST', speedPath(`/bookings/${e.currentTarget.dataset.scanPay}/pay`), { method: 'cash' }, { button: e.currentTarget, say: 'Marked as paid' })) rescan(); booking.draw(); });
};

/* ---------------- The harbour's list, and parcels ---------------- */
const listPeople = data => data.bookings.filter(b => b.status !== 'cancelled').flatMap(b => b.people.map(p => ({ ...p, from: b.from, to: b.to }))).sort((a, b) => a.seat - b.seat);
function listText(data){
  const x = data.trip;
  return [`${x.boatName}${x.registration ? ` (${x.registration})` : ''}`, tripTitle(x), data.crew.length && staffOn('crew') ? `${t('Crew')}: ${data.crew.map(c => c.name).join(', ')}` : '', ...listPeople(data).map((p, i) => `${i + 1}. ${p.name}${p.idNo ? `, ${p.idNo}` : ''}, ${tf('Seat {n}', { n: p.seat })}${x.stops.length > 2 ? `, ${sfWay([x.stops[p.from], x.stops[p.to]])}` : ''}`)].filter(Boolean).join('\n');
}
function passengerList(data, id){
  const x = data.trip, people = listPeople(data), via = x.stops.length > 2;
  return `<div class="no-print">${sfBack(arGo('trip', id), t('Trip'))}</div><h2>${t('Passenger list')}</h2><p class="sub">${esc(`${x.boatName}${x.registration ? `, ${x.registration}` : ''}`)}<br>${esc(tripTitle(x))}</p>
    ${data.crew.length && staffOn('crew') ? `<p class="sub">${esc(`${t('Crew')}: ${data.crew.map(c => `${c.name} (${t(JOB_NAMES[c.job])})`).join(', ')}`)}</p>` : ''}
    <div class="fl-card list-table"><table><thead><tr><th>${t('Seat')}</th><th>${t('Name')}</th><th>${t('ID number')}</th>${via ? `<th>${t('To')}</th>` : ''}</tr></thead><tbody>${people.map(p => `<tr><td>${p.seat}</td><td>${esc(p.name)}${p.infant ? ` (${t('infant')})` : p.child ? ` (${t('child')})` : ''}</td><td>${esc(p.idNo)}</td>${via ? `<td>${esc(x.stops[p.to])}</td>` : ''}</tr>`).join('')}</tbody></table>${people.length ? '' : sfEmpty(t('Nobody has booked yet.'))}</div>
    <div class="fl-pair no-print">${sfBtn(t('Print'), arDo('print'))}${sfBtn(t('Send'), arDo('sharelist', id), 'btn-primary')}</div>`;
}
function parcelScreen(data, arg){
  const [tripId, id] = arg.split('|'), p = data.parcels.find(x => x.id === id), x = data.trip, steps = Object.keys(PARCEL_NAMES);
  if(!p) return `${sfBack(arGo('trip', tripId), t('Trip'))}${sfEmpty(t('This entry is no longer here.'))}`;
  const next = steps[steps.indexOf(p.status) + 1], person = (name, mobile) => `${esc(name)}, ${telLink(mobile)}`;
  return `${sfBack(arGo('trip', tripId), t('Trip'))}<div class="fl-top" style="margin-bottom:10px;"><div><h2>${esc(p.what)}</h2><small>${esc(`${sfWay([x.stops[p.from], x.stops[p.to]])}, ${dayName(x.day)}, ${x.leaves}`)}</small></div>${fleetPill(p.status === 'collected' ? 'delivered' : 'loaded', t(PARCEL_NAMES[p.status]))}</div>
    <div class="fl-card fl-stats"><div><span>${t('From')}</span><b>${person(p.sender, p.senderMobile)}</b></div><div><span>${t('To')}</span><b>${person(p.receiver, p.receiverMobile)}</b></div><div><span>${t('Price')}</span><b>${fmtMoney(p.price)}${p.paidAt ? `, ${t('Paid')}` : ''}</b></div><div><span>${t('Code')}</span><b>${spaced(p.code)}</b></div></div>
    ${next ? sfBtn(t({ loaded: 'It is on the boat', arrived: 'It has arrived', collected: 'It has been collected' }[next]), arDo('parcelstep', `${id}|${next}`), 'btn-primary btn-lg') : ''}
    <div class="fl-stack">${!p.paidAt && p.price && (data.can || EVERYTHING).pay ? `<div class="fl-pair" style="margin:0;">${sfBtn(t('Paid in cash'), arDo('parcelpay', `${id}|cash`))}${sfBtn(t('Money is in the bank'), arDo('parcelpay', `${id}|transfer`))}</div>` : ''}
      ${sfBtn(t('Send the parcel link'), `data-parcel-share="${esc(p.code)}" ${arDo('share', p.code)}`)}${isTripLead() && !['sea', 'done'].includes(x.status) ? sfBtn(t('Delete'), arDo('parceldrop', arg), 'btn-danger') : ''}</div>`;
}
function parcelForm(x, mayPay){
  const id = newEntryId(), from = stopsLeft(x);
  return {
    title: 'Add a parcel', sub: tripTitle(x),
    fields: [
      { id: 'what', label: 'What is it?', type: 'text', max: 200 }, { id: 'sender', label: 'Sender\u2019s name', type: 'text' }, { id: 'senderMobile', label: 'Sender\u2019s mobile number', type: 'tel' },
      { id: 'receiver', label: 'Receiver\u2019s name', type: 'text' }, { id: 'receiverMobile', label: 'Receiver\u2019s mobile number', type: 'tel' },
      x.stops.length > 2 ? { id: 'from', label: 'From', type: 'select', value: from[0] && from[0][0], options: from } : null, x.stops.length > 2 ? { id: 'to', label: 'To', type: 'select', value: x.stops.length - 1, options: x.stops.map((s, i) => [i, s]).slice(1) } : null,
      { id: 'price', label: 'Price, MVR', type: 'num', value: x.parcel || '' }, !mayPay ? null : { id: 'method', label: 'Payment', type: 'select', value: 'cash', options: [['cash', t('Paid in cash')], ['transfer', t('Paid by bank transfer')], ['', t('Not paid yet')]] },
    ],
    check: v => v.what && v.sender && v.receiver ? '' : 'Please fill in every box.',
    submit: v => sfSend('POST', `${tripPath(x.id)}/parcels`, { ...v, id, from: v.from === undefined ? 0 : Number(v.from), to: v.to === undefined ? x.stops.length - 1 : Number(v.to) }),
    done: () => { showToast(t('Saved')); booking.go('trip', x.id); },
  };
}

/* ---------------- Set-up: seats, routes, times, selling to the public ---------------- */
const SELLS = {
  no: ['Passengers can\u2019t book by themselves yet.', 'Add a speedboat first.'], waiting: ['Waiting for seePlan to allow public booking.', 'We look at every new speedboat owner before passengers can book by themselves. You can already sell tickets here.'],
  yes: ['Passengers can book by themselves.', 'Send this link, or put it on your page. They see your trips, pick seats and send the payment slip.'], refused: ['Passengers can\u2019t book by themselves.', 'seePlan has not allowed public booking for your boats. You can still sell tickets here.'],
};
function setupScreen(data){
  if(data.boats.length === 1){ setTimeout(() => openSeatEditor(data.boats[0].id), 0); return ''; }
  return `${setupBack()}<h2>${t('Seats')}</h2>
    ${sfList(data.boats.map(b => sfLine(b.name, b.seats ? countOf(b.seats, '1 seat', '{n} seats') : t('Not entered'), b.seats ? '' : fleetPill('pending', t('Add')), arDo('editseats', b.id))))}`;
}
function openSeatEditor(id){
  const b = booking.get(speedPath()).boats.find(x => x.id === id);
  if(!b) return;
  const big = b.passengers > 40 ? 3 : 2, rows = Math.max(1, Math.min(15, Math.ceil((b.passengers || 20) / (big * 2))));
  Object.assign(seatEdit, { boatId: id, undo: [], passengers: String(b.passengers || ''), layout: JSON.parse(JSON.stringify(b.layout || { port: { rows, cols: big }, star: { rows, cols: big }, off: [] })), isNew: !b.layout });
  booking.go('seats', id);
}
function changeSeats(change){
  const before = JSON.stringify(seatEdit.layout), l = JSON.parse(before);
  change(l);
  l.off = l.off.filter(k => { const [side, r, c] = k.split('-'), s = side === 'p' ? l.port : l.star; return +r < s.rows && +c < s.cols; });
  if(JSON.stringify(l) !== before) seatEdit.undo.push(before);
  seatEdit.layout = l;
  booking.draw();
}
function seatsScreen(data, id){
  if(!id){ // from the first steps: the only boat, or a list to choose from
    const without = data.boats.filter(b => !b.layout);
    if(data.boats.length === 1 || without.length === 1){ setTimeout(() => openSeatEditor((without[0] || data.boats[0]).id), 0); return ''; }
    return setupScreen(data);
  }
  if(seatEdit.boatId !== id){ setTimeout(() => openSeatEditor(id), 0); return ''; }
  const b = data.boats.find(x => x.id === id), l = seatEdit.layout, n = Object.keys(seatNumbers(l)).length, max = Number(seatEdit.passengers) || 0;
  const step = (side, what, label, v) => `<div class="seat-step"><span>${t(label)}</span><button type="button" aria-label="${t('Less')}" ${arDo('size', `${side}|${what}|-1`)}>\u2212</button><b>${v}</b><button type="button" aria-label="${t('More')}" ${arDo('size', `${side}|${what}|1`)}>+</button></div>`;
  const side = (k, title) => `<div class="fl-card seat-side"><b>${t(title)}</b>${step(k, 'rows', 'Rows', l[k].rows)}${step(k, 'cols', 'Columns', l[k].cols)}</div>`;
  const wrong = !max ? t('First enter how many passengers the boat is registered for.') : n > max ? tf('Too many: registered for {n}', { n: max }) : '';
  return `${data.boats.length > 1 && !(fromMore && inBoatSettings()) ? sfBack(arGo('setup'), t('Back')) : setupBack()}<h2>${esc(tf('Seats on {boat}', { boat: b.name }))}</h2>
    <label for="seat-max">${t('Passengers the boat is registered for')}</label><input type="text" inputmode="numeric" id="seat-max" value="${esc(seatEdit.passengers)}" ${arDo('passengers')}>
    <div class="sf-two">${side('port', 'Port (left)')}${side('star', 'Starboard (right)')}</div>
    <div class="fl-card"><p class="sub" style="margin-bottom:10px;">${t('Tap a seat to remove it. Tap + to put it back.')}</p>${seatMap(l, (no, key) => ({ cls: no ? '' : 'off', attr: arDo('seat', key), say: no ? tf('Seat {n}, tap to remove', { n: no }) : t('No seat here, tap to add') }), true)}
      <div class="load-total" style="padding-bottom:0;"><span>${countOf(n, '1 seat', '{n} seats')}</span><small class="${wrong ? 'seat-wrong' : ''}">${esc(wrong || (seatEdit.undo.length || seatEdit.isNew ? t('Not saved yet') : t('Saved')))}</small></div></div>
    <div class="fl-pair">${sfBtn(t('Undo'), `${arDo('undo')} ${seatEdit.undo.length ? '' : 'disabled'}`)}${sfBtn(t('Save seats'), `${arDo('saveseats', id)} ${wrong ? 'disabled' : ''}`, 'btn-primary')}</div>
    <p class="fl-hint" style="margin:0 0;">${t('Trips that already have tickets keep the seats they were sold with.')}</p>`;
}
function routesScreen(data){
  return `${setupBack()}<h2>${t('Routes and prices')}</h2>
    ${sfList(data.routes.map(r => { const f = r.fares[`0-${r.stops.length - 1}`]; return sfLine(sfWay(r.stops), [fareWord(f), ...littleFares(r, f)].join('. '), '', arDo('route', r.id)); })) || sfEmpty(t('No routes yet.'))}
    ${sfBtn(t('Add a route'), `${arDo('route')} style="width:100%;"`, 'btn-primary')}`;
}
function stopsForm(){
  const way = {}, VIA = ['via1', 'via2', 'via3', 'via4'], list = () => [way.first, ...VIA.map(k => way[k]), way.last].filter(Boolean);
  // One empty box after the last stop. A stop taken out closes the gap.
  const show = root => {
    const full = VIA.filter(k => way[k]).map(k => [way[k], way[k + 'In']]);
    VIA.forEach((k, i) => { [way[k], way[k + 'In']] = full[i] || ['', '']; root.querySelector(`#find-${k}`).parentElement.hidden = i > full.length; });
  };
  return {
    title: 'Add a route', save: 'Continue', sub: t('The way back is included.'),
    fields: [{ id: 'way', type: 'html', html: placeFields(way, [[['first', 'Starts at'], ['last', 'Ends at']], 'Stops on the way (optional)', [['via1', 'Stop 1'], ['via2', 'Stop 2']], [['via3', 'Stop 3'], ['via4', 'Stop 4']]]) }],
    wire: (root, _, fail) => { show(root); wirePlaceFields(root, () => { show(root); fail(''); }, VIA); },
    check: () => !way.first || !way.last ? 'Choose where the route starts and ends.' : list().some((s, i, all) => all.findIndex(x => samePlace(x, s)) !== i) ? 'The same stop is there twice.' : '',
    submit: async () => list(),
    done: stops => booking.openForm(pricesForm(null, stops)),
  };
}
// The same route with other islands or in another order: what is known for two
// islands stays, the rest is entered new.
function routeWith(r, stops){
  const at = s => r.stops.findIndex(x => sameStop(x, s)), fares = {};
  stops.forEach((x, a) => stops.forEach((y, b) => { const [i, j] = [at(x), at(y)].sort((m, n) => m - n); if(a < b && i >= 0) fares[`${a}-${b}`] = r.fares[`${i}-${j}`]; }));
  const mins = r.mins && stops.slice(1).map((s, i) => { const [x, y] = [at(stops[i]), at(s)]; return x >= 0 && y >= 0 && Math.abs(x - y) === 1 ? r.mins[Math.min(x, y)] : ''; });
  return { ...r, stops, fares, mins, moved: true };
}
// `way`: { back, done }, when it was opened from a regular trip.
function islandsForm(r, way){
  const at = {}, stops = [...r.stops];
  const rows = () => stops.map((s, i) => `<div class="isle-row"><button type="button" class="isle-grip" data-grip="${i}" aria-label="${esc(tf('Move {name}', { name: s }))}"><i></i><i></i><i></i></button><span>${esc(s)}</span><button type="button" class="isle-off" data-off="${i}" aria-label="${esc(tf('Take {name} out', { name: s }))}" ${stops.length > 2 ? '' : 'disabled'}>\u00d7</button></div>`).join('');
  return {
    title: 'Islands of the route', save: 'Continue', sub: t('Hold the 3 lines and slide an island up or down.'),
    fields: [{ id: 'isles', type: 'html', html: `<div id="isle-rows"></div><div id="isle-add">${placeFields(at, [[['more', 'Add an island']]])}</div>` }],
    wire: (root, _, fail) => {
      const box = root.querySelector('#isle-rows'), draw = () => { box.innerHTML = rows(); root.querySelector('#isle-add').hidden = stops.length >= 6; };
      const put = (from, to) => { stops.splice(to, 0, ...stops.splice(from, 1)); fail(''); draw(); box.querySelector(`[data-grip="${to}"]`).focus({ preventScroll: true }); };
      box.addEventListener('click', e => {
        const b = e.target.closest('[data-off]');
        if(b){ stops.splice(+b.dataset.off, 1); fail(''); draw(); }
      });
      box.addEventListener('keydown', e => {
        const b = e.target.closest('[data-grip]'), to = b && +b.dataset.grip + ({ ArrowUp: -1, ArrowDown: 1 }[e.key] || NaN);
        if(to >= 0 && to < stops.length){ e.preventDefault(); put(+b.dataset.grip, to); }
      });
      // Held by its three lines an island follows the finger, and the others make room.
      box.addEventListener('pointerdown', e => {
        const grip = e.target.closest('[data-grip]');
        if(!grip || e.button || box.querySelector('.held')) return;
        const all = [...box.children], from = +grip.dataset.grip, row = all[from], spot = all.map(x => ({ top: x.offsetTop, h: x.offsetHeight })), me = spot[from], end = spot[spot.length - 1];
        let to = from;
        grip.setPointerCapture(e.pointerId);
        row.classList.add('held');
        const move = ev => {
          if(ev.pointerId !== e.pointerId) return;
          const dy = Math.max(spot[0].top - me.top, Math.min(end.top + end.h - me.top - me.h, ev.clientY - e.clientY)), mid = x => x.top + x.h / 2;
          to = spot.filter((x, i) => i < from ? me.top + dy > mid(x) : i > from && me.top + me.h + dy > mid(x)).length;
          row.style.transform = `translateY(${dy}px)`;
          all.forEach((x, i) => { if(i !== from) x.style.transform = i > from && i <= to ? `translateY(${-me.h}px)` : i < from && i >= to ? `translateY(${me.h}px)` : ''; });
        };
        const drop = ev => {
          if(ev.pointerId !== e.pointerId) return;
          grip.removeEventListener('pointermove', move);
          ['pointerup', 'pointercancel'].forEach(k => grip.removeEventListener(k, drop));
          put(from, ev.type === 'pointerup' ? to : from);
        };
        grip.addEventListener('pointermove', move);
        ['pointerup', 'pointercancel'].forEach(k => grip.addEventListener(k, drop));
      });
      draw();
      wirePlaceFields(root, () => {
        const s = at.more;
        if(!s) return;
        at.more = at.moreIn = ''; // the box is empty again for the next one
        if(stops.some(x => sameStop(x, s))){ fail('The same stop is there twice.'); return; }
        stops.push(s); fail(''); draw();
      });
    },
    back: () => way && !r.moved ? way.back() : booking.openForm(pricesForm(r, null, way)),
    submit: async () => stops,
    done: list => booking.openForm(pricesForm(list.every((s, i) => s === r.stops[i]) && list.length === r.stops.length ? r : routeWith(r, list), null, way)),
  };
}
function pricesForm(r, newStops, way){
  const stops = r ? r.stops : newStops, id = r ? r.id : newEntryId(), pairs = stops.flatMap((_, a) => stops.map((_, b) => [a, b])).filter(([a, b]) => a < b);
  const val = k => document.getElementById(`sf-${k}`).value.replace(/[,\s]/g, ''), ages = (r && r.ages) || (booking.get(speedPath()).routes.find(x => x.ages) || {}).ages || { infant: 2, child: 12 };
  // A route from before children had their own prices: what they pay now.
  const before = (f, k) => f[k] && r.childPct < 100 ? Math.round(f[k] * r.childPct) / 100 : '';
  const price = (f, who, k) => !f ? '' : !who ? f[k] || '' : r.ages ? (f[who] && f[who][k] !== null && (who === 'child' || f[who][k]) ? f[who][k] : '') : who === 'child' ? before(f, k) : '';
  const WHO = [['', 'Adult', ''], ['child', 'Child', 'As adult'], ['infant', 'Infant', 'Free']], CASH = [['local', 'Local, MVR'], ['usd', 'Tourist, USD']];
  const box = (a, b, who, name, empty, k, cash) => { const f = r && r.fares[`${a}-${b}`]; return `<input type="text" inputmode="decimal" autocomplete="off" id="sf-${who || 'adult'}-${k}-${a}-${b}" aria-label="${esc(`${sfWay([stops[a], stops[b]])}, ${t(name)}, ${t(cash)}`)}" placeholder="${esc(t(empty))}" value="${esc(price(f, who, k))}">`; };
  const table = ([a, b]) => `<div class="sf-person">${stops.length > 2 ? `<b>${esc(sfWay([stops[a], stops[b]]))}</b>` : ''}<div class="fare-grid"><i></i>${CASH.map(c => `<span>${t(c[1])}</span>`).join('')}
    ${WHO.map(([who, name, empty]) => `<div class="fare-row" data-who="${who}"><div class="fare-who">${t(name)}<small data-age="${who || 'adult'}"></small></div>${CASH.map(([k, cash]) => box(a, b, who, name, empty, k, cash)).join('')}</div>`).join('')}</div></div>`;
  const off = (r && r.off) || [], isOn = k => document.getElementById(`sf-on-${k}`).getAttribute('aria-checked') === 'true';
  const age = (k, title, label) => `<button type="button" role="switch" class="fl-line sf-switch fare-switch" id="sf-on-${k}" aria-checked="${!off.includes(k)}"><div><b>${t(title)}</b></div><i></i></button>
    <div data-who="${k}" class="fare-age"><label for="sf-age-${k}">${t(label)}</label><input type="text" inputmode="numeric" autocomplete="off" maxlength="2" id="sf-age-${k}" value="${ages[k]}"></div>`;
  // Islands that share their name with one in another atoll.
  const twins = stops.map((s, i) => [i, placeOf(s)]).filter(([, p]) => p.atolls && (r || !p.atoll));
  const named = () => stops.map((s, i) => { const x = twins.find(([n]) => n === i); return x ? placeName(x[1].name, document.getElementById(`sf-atoll-${i}`).value) : s; });
  const two = (a, b, who) => ({ local: val(`${who}-local-${a}-${b}`), usd: val(`${who}-usd-${a}-${b}`) });
  return {
    title: 'Times and ticket prices', sub: `${sfWay(stops)}. ${t('Locals pay in MVR, tourists in USD. Leave the tourist price empty if you don\u2019t sell to tourists.')}`,
    fields: [
      r ? { id: 'isles', type: 'html', html: `<div class="sf-person"><b>${t('Islands')}</b><p class="way-words">${esc(sfWay(stops))}</p>${r.moved ? `<p class="fl-hint" style="margin:0 0 12px;">${t('Check the minutes and prices below, then save. Regular trips on this route change too. Trips with bookings keep their old islands.')}</p>` : ''}<button type="button" class="btn btn-ghost" id="isles-change" style="width:100%;margin-bottom:14px;">${t('Change the islands or their order')}</button></div>` } : null,
      twins.length ? { id: 'atolls', type: 'html', html: `<div class="sf-person"><p class="fl-hint" style="margin:0 0 12px;">${t('More than one atoll has an island with this name. Customers find your trips by the atoll.')}</p>${twins.map(([i, p]) => `<label for="sf-atoll-${i}">${esc(tf('Which {place}?', { place: p.name }))}</label><select id="sf-atoll-${i}"><option value="">${t('Choose the atoll')}</option>${p.atolls.map(a => `<option ${a === p.atoll ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>`).join('')}</div>` } : null,
      { id: 'mins', type: 'html', html: `<div class="sf-person"><b>${t('How long does it take?')}</b><p class="fl-hint" style="margin:4px 0 12px;">${t('In minutes. The app then knows when the boat arrives and when it is back for its next trip.')}</p>
        ${stops.slice(1).map((s, i) => `<div class="way-mins"><label for="sf-mins-${i}">${esc(sfWay([stops[i], s]))}</label><input type="text" inputmode="numeric" autocomplete="off" maxlength="3" id="sf-mins-${i}" placeholder="60" value="${r && r.mins ? r.mins[i] : ''}"></div>`).join('')}
        ${stops.length > 2 ? `<div class="way-mins"><label for="sf-stay">${t('Stop at each island on the way')}</label><input type="text" inputmode="numeric" autocomplete="off" maxlength="3" id="sf-stay" placeholder="0" value="${r && r.mins ? r.stay : ''}"></div>` : ''}</div>` },
      { id: 'ages', type: 'html', html: `<div class="sf-person">${age('child', 'Child tickets', 'Under how many years?')}${age('infant', 'Infant tickets', 'Under how many years?')}</div>` },
      { id: 'fares', type: 'html', html: pairs.map(table).join('') },
      booking.get(speedPath()).boats.some(b => b.parcels) ? { id: 'parcel', label: 'Small parcel, MVR (optional)', type: 'num', value: r && r.parcel ? r.parcel : '' } : null,
    ].filter(Boolean),
    check: () => twins.some(([i]) => !document.getElementById(`sf-atoll-${i}`).value) ? 'Choose the atoll.' : '',
    ...(way && { back: way.back }),
    wire: root => {
      root.querySelector('#isles-change')?.addEventListener('click', () => booking.openForm(islandsForm(r, way)));
      const show = () => {
        const now = { infant: +val('age-infant'), child: +val('age-child') }, infants = isOn('infant'), children = isOn('child'), fine = (!infants || now.infant >= 1) && (!children || now.child > (infants ? now.infant : 0));
        const words = { infant: fine ? tf('under {n}', { n: now.infant }) : '', child: fine ? childAges(now, infants) : '', adult: fine && (children || infants) ? tf('{n} and over', { n: children ? now.child : now.infant }) : '' };
        root.querySelectorAll('[data-who]').forEach(x => { x.hidden = !!x.dataset.who && !isOn(x.dataset.who); });
        root.querySelectorAll('[data-age]').forEach(x => { x.textContent = words[x.dataset.age]; });
      };
      for(const k of ['infant', 'child']){
        const b = document.getElementById(`sf-on-${k}`);
        b.addEventListener('click', () => { b.setAttribute('aria-checked', !isOn(k)); show(); });
        document.getElementById(`sf-age-${k}`).addEventListener('input', show);
      }
      show();
    },
    submit: v => sfSend('PUT', speedPath(`/routes/${id}`), { stops: named(), mins: stops.slice(1).map((s, i) => val(`mins-${i}`)), stay: stops.length > 2 ? val('stay') : 0, ages: { infant: val('age-infant'), child: val('age-child') }, off: ['child', 'infant'].filter(k => !isOn(k)), parcel: v.parcel === undefined ? (r && r.parcel) || '' : v.parcel, fares: Object.fromEntries(pairs.map(([a, b]) => [`${a}-${b}`, { ...two(a, b, 'adult'), child: two(a, b, 'child'), infant: two(a, b, 'infant') }])) }),
    done: answer => { showToast(answer && answer.kept ? `${t('Saved')}. ${countOf(answer.kept, '1 trip with bookings keeps its old islands.', '{n} trips with bookings keep their old islands.')}` : t('Saved')); if(way) return void way.done(); booking.go(timesBoat() && !r ? 'times' : r ? 'routes' : booking.get(speedPath()).schedules.length ? 'routes' : ''); },
    ...(r && !way && { remove: { label: 'Remove this route', ask: 'Remove this route?', more: 'Its regular times go too. Trips that already have tickets stay.', path: speedPath(`/routes/${id}`), done: () => booking.go('routes') } }),
  };
}
const daysWords = days => days.length === 7 ? t('Every day') : days.map(d => t(WEEK[d])).join(', ');
// The trips made by themselves, those of every day first. `line` draws one.
function regularTrips(list, line, none){
  const daily = list.filter(x => x.days.length === 7), some = list.filter(x => x.days.length < 7), part = (title, rows, empty) => sfGroup(t(title)) + (rows.length ? sfTrips(rows.map(line)) : `<p class="fl-hint">${t(empty)}</p>`);
  return part('Daily trips', daily, 'No daily trips yet.') + part('Weekly trips', some, 'No weekly trips yet.');
}
const TRIP_SETTINGS = 'Tap a trip to change or remove it.';
// How many days ahead the trips of a boat are made. An older server doesn't say.
const aheadPick = days => !days ? '' : `<label for="days-ahead">${t('Trips are made for the next')}</label><select id="days-ahead" ${arDo('ahead')}>${[7, 14, 30, 60, 90].map(n => `<option value="${n}" ${n === days ? 'selected' : ''}>${tf('{n} days', { n })}</option>`).join('')}</select>
  <p class="fl-hint" style="margin:6px 0 14px;">${t('With fewer days, later trips without bookings are taken out.')}</p>`;
// The settings of one boat hold the regular trips of that boat only.
const timesBoat = () => fromMore && inBoatSettings() ? CURRENT_BOAT_ID : '';
function timesScreen(data){
  const line = s => { const r = data.routes.find(x => x.id === s.routeId), b = data.boats.find(x => x.id === s.boatId), stops = r ? (s.back ? [...r.stops].reverse() : r.stops) : []; return sfLine(`${s.leaves} ${sfWay(stops)}`, [daysWords(s.days), data.boats.length > 1 && b && !timesBoat() ? b.name : '', s.from > data.today ? tf('from {date}', { date: fmtDMY(s.from) }) : '', s.to ? tf('until {date}', { date: fmtDMY(s.to) }) : ''].filter(Boolean).join(', '), '', arDo('schedule', s.id)); };
  const own = data.boats.find(b => b.id === timesBoat());
  if(own) return `${setupBack()}<h2>${t('Trip settings')}</h2><p class="sub">${t(TRIP_SETTINGS)}</p>
    ${aheadPick(own.ahead)}${regularTrips(data.schedules.filter(s => s.boatId === own.id), line)}
    ${!data.routes.length ? `<p class="fl-hint">${t('First add a route.')}</p>${sfBtn(t('Add a route'), `${arDo('route')} style="width:100%;"`, 'btn-primary')}` : !own.layout ? `<p class="fl-hint">${t('First add the seats of this boat, under Boat seats.')}</p>`
      : `<div class="fl-pair">${sfBtn(t('Add a daily trip'), arDo('schedule', 'daily'), 'btn-primary')}${sfBtn(t('Add a weekly trip'), arDo('schedule', 'weekly'), 'btn-primary')}</div>`}`;
  const can = data.routes.length && data.boats.some(b => b.layout);
  return `${setupBack()}<h2>${t('Times')}</h2><p class="sub">${t('Trips are made from these by themselves.')}</p>
    ${sfList(data.schedules.map(line)) || sfEmpty(t('No regular trips yet.'))}
    ${can ? sfBtn(t('Add a time'), `${arDo('schedule')} style="width:100%;"`, 'btn-primary') : `<p class="fl-hint" style="margin:0 0;">${t('First add the seats and a route.')}</p>`}`;
}
// The boat and the way, for a schedule and for one extra trip.
function boatAndWay(data, s){
  const boats = data.boats.filter(b => b.layout), ways = data.routes.flatMap(r => [[`${r.id}|`, sfWay(r.stops)], [`${r.id}|back`, sfWay([...r.stops].reverse())]]);
  return [
    { id: 'boatId', label: 'Boat', type: 'select', value: s ? s.boatId : boats[0] && boats[0].id, options: boats.map(b => [b.id, b.name]) },
    { id: 'way', label: 'Route', type: 'select', value: s ? `${s.routeId}|${s.back ? 'back' : ''}` : ways[0] && ways[0][0], options: ways },
  ];
}
const wayOf = v => { const [routeId, back] = v.way.split('|'); return { routeId, back: back === 'back' }; };
function scheduleForm(s, kind){
  const data = booking.get(speedPath()), id = s ? s.id : newEntryId(), boatId = timesBoat(), daily = kind === 'daily', ALL = [0, 1, 2, 3, 4, 5, 6];
  return {
    title: s ? 'Regular trip' : daily ? 'Add a daily trip' : kind === 'weekly' ? 'Add a weekly trip' : 'Add a time', sub: boatId ? settingsBoatName() : '',
    fields: [...boatAndWay(data, s).filter(f => !boatId || f.id !== 'boatId'), s && state.role === 'owner' ? { id: 'isles', type: 'html', html: `<button type="button" class="btn btn-ghost" id="way-edit" style="width:100%;margin-bottom:14px;">${t('Change the islands or their order')}</button>` } : null, ...(daily ? [] : [{ id: 'days', label: 'Days', type: 'days', value: s ? s.days : kind === 'weekly' ? [] : ALL }]), { id: 'leaves', label: 'Leaves at', type: 'time', value: s ? s.leaves : '' }, { id: 'from', label: 'First day', type: 'date', value: s ? s.from : data.today }, { id: 'to', label: 'Last day (optional)', type: 'date', value: s && s.to }].filter(Boolean),
    wire: root => root.querySelector('#way-edit')?.addEventListener('click', () => {
      // Back to this trip afterwards, with the route as it is then.
      const id = root.querySelector('#sf-way').value.split('|')[0], again = () => booking.openForm(scheduleForm(s, kind));
      booking.openForm(islandsForm(data.routes.find(r => r.id === id), { back: again, done: async () => { booking.stale(); await booking.fresh(); again(); } }));
    }),
    check: v => !daily && !v.days.length ? 'Choose at least one day.' : v.leaves ? '' : 'Enter the time it leaves.',
    submit: v => sfSend('PUT', speedPath(`/schedules/${id}`), { ...v, ...(boatId && { boatId }), ...(daily && { days: ALL }), ...wayOf(v) }),
    done: () => { showToast(t('Saved')); booking.go('times'); },
    ...(s && { remove: { label: 'Remove this time', ask: 'Remove this time?', more: 'Trips that already have tickets stay.', path: speedPath(`/schedules/${id}`), done: () => booking.go('times') } }),
  };
}
// The last day of a regular trip that goes on for some months from its first day.
function monthsOn(day, months){
  const [y, m, d] = day.split('-').map(Number), last = new Date(Date.UTC(y, m + months, 0)).getUTCDate(); // of that month
  return dayPlus(new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10), -1);
}
// One trip, or a regular one for a month or a year: that one is kept with the
// other regular trips, in the trip settings.
function tripForm(){
  const data = booking.get(booking.paths()[0]), id = newEntryId(), lastOf = v => monthsOn(v.day, +v.repeat);
  const aheadOf = v => (data.boats.find(b => b.id === v.boatId) || {}).ahead || 30;
  // The trip back on the same days, as one more tick.
  const backId = newEntryId(), both = () => document.getElementById('trip-back')?.getAttribute('aria-checked') === 'true';
  const routeIn = v => data.routes.find(r => r.id === wayOf(v).routeId), backWay = v => { const s = (routeIn(v) || { stops: [] }).stops; return wayOf(v).back ? s : [...s].reverse(); };
  // When it is there, if the route has its minutes. '' also when that is on the next day.
  const thereAt = v => {
    const r = routeIn(v);
    if(!r || !r.mins) return '';
    const n = r.mins.reduce((a, b) => a + b, 0) + (r.mins.length - 1) * (r.stay || 0), [h, m] = v.leaves.split(':').map(Number);
    return h * 60 + m + n < 1440 ? clockPlus(v.leaves, n) : '';
  };
  return {
    title: 'Add a trip', fields: [...boatAndWay(data),
      { id: 'repeat', label: 'Regular trip?', type: 'select', value: '', options: [['', t('No, only one day')], ['1', t('Yes, for 1 month')], ['12', t('Yes, for 1 year')]] },
      { id: 'days', label: 'Days', type: 'days', value: [0, 1, 2, 3, 4, 5, 6] },
      { id: 'day', label: 'Day', type: 'date', value: data.day < data.today ? data.today : data.day }, { id: 'leaves', label: 'Leaves at', type: 'time' },
      { id: 'until', type: 'html', html: '<p class="fl-hint" id="trip-until" role="status"></p>' },
      { id: 'tick', type: 'html', html: `<button type="button" role="switch" aria-checked="false" class="fl-line sf-switch trip-back" id="trip-back"><div><b>${t('Add the trip back too')}</b><small id="trip-back-way"></small></div><i></i></button>` },
      { id: 'backAt', label: 'Leaves back at', type: 'time' }],
    wire: (root, read) => {
      const q = x => root.querySelector(x), show = () => {
        const v = read(), again = !!v.repeat;
        for(const x of [q('[for="sf-days"]'), q('#sf-days'), q('#trip-until')]) x.style.display = again ? '' : 'none';
        q('[for="sf-day"]').textContent = t(again ? 'First day' : 'Day');
        for(const x of [q('[for="sf-backAt"]'), q('#sf-backAt')]) x.style.display = both() ? '' : 'none';
        q('#trip-back-way').textContent = sfWay(backWay(v));
        if(!again || !v.day) return;
        q('#trip-until').textContent = [v.days.length ? tf('{days}, until {date}.', { days: daysWords(v.days), date: fmtDMY(lastOf(v)) }) : t('Choose at least one day.'),
          lastOf(v) > dayPlus(data.today, aheadOf(v)) ? tf('You see the trips of the next {n} days. New ones are added every day.', { n: aheadOf(v) }) : ''].filter(Boolean).join(' ');
      };
      q('#trip-back').addEventListener('click', e => {
        const b = e.currentTarget, v = read(), at = b.getAttribute('aria-checked') !== 'true';
        b.setAttribute('aria-checked', at);
        if(at && v.leaves && !v.backAt) q('#sf-backAt').value = thereAt(v) || '';
      });
      for(const on of ['change', 'input', 'click']) q('#sf-form').addEventListener(on, show);
      show();
    },
    check: v => both() && v.day && v.leaves && (!v.backAt || v.backAt <= v.leaves || v.backAt < (thereAt(v) || '')) ? !v.backAt ? 'Enter the time it leaves back.' : thereAt(v) ? tf('The boat is there at {time}. Choose a later time for the trip back.', { time: thereAt(v) }) : 'The trip back must leave after the trip there.' : !v.day || !v.leaves ? 'Enter the day and the time.' : v.repeat && !v.days.length ? 'Choose at least one day.' : '',
    submit: async ({ repeat, days, day, backAt, ...v }) => {
      const add = (id, x) => repeat ? sfSend('PUT', speedPath(`/schedules/${id}`), { ...x, days, from: day, to: monthsOn(day, +repeat) }) : sfSend('POST', speedPath('/trips'), { ...x, day, id });
      const there = { ...v, ...wayOf(v) }, answer = await add(id, there);
      if(!both()) return answer;
      // The first one is there by now: what is wrong with the second one is said on its own.
      try{ await add(backId, { ...there, back: !there.back, leaves: backAt }); return { ...answer, both: true }; }
      catch(e){
        if(!e.kept) console.error('trip back not added', e);
        await askChoice(t('The trip back was not added'), `${e.kept ? '' : `${t(e.status && e.status < 500 ? e.message : 'Could not save. Check your connection and try again.')}\n\n`}${t('The trip there is added. Add the trip back again with another time.')}`, [], null, t('OK'));
        return answer;
      }
    },
    done: (answer, v) => {
      if(!v.repeat){ showToast(t(answer.both ? 'Both trips added' : 'Saved')); if(answer.both) pickDay(v.day); else booking.go('trip', id); return; }
      showToast(t(answer.both ? 'Both regular trips added. Change them in the trip settings.' : 'Regular trip added. Change it in the trip settings.'), 4000);
      let first = v.day;
      while(!v.days.includes(new Date(first).getUTCDay())) first = dayPlus(first, 1);
      if(first <= dayPlus(data.today, aheadOf(v))) pickDay(first); else booking.go('');
    },
  };
}
// Where each speedboat lies at each island. Customers see it with their booking.
const boatStops = data => data.routes.flatMap(r => r.stops).filter((s, i, all) => all.findIndex(x => sameStop(x, s)) === i);
const placeAt = (b, stop) => ((b.places || []).find(p => sameStop(p.stop, stop)) || {}).place || '';
function placesScreen(data, boatId){
  const stops = boatStops(data), boats = data.boats.filter(b => !boatId || b.id === boatId);
  return `${setupBack()}<h2>${t('Where the boat leaves from')}</h2><p class="sub">${t('The jetty or harbour at each island. Customers get it with their booking.')}</p>
    ${stops.length ? boats.map(b => `${boats.length > 1 ? sfGroup(b.name) : ''}${sfList(stops.map(s => sfLine(s, placeAt(b, s) || t('Not entered'), '', arDo('places', b.id))))}`).join('') : sfEmpty(t('First add a route.'))}`;
}
// Seats that staff, agents and customers can't book. `arg` is a boat, for all or
// chosen trips, or "boat|trip" for that trip alone.
function reservedScreen(data, arg){
  if(!arg){
    if(data.boats.length === 1){ setTimeout(() => booking.go('reserved', data.boats[0].id), 0); return ''; }
    return `${setupBack()}<h2>${t('Reserved seats')}</h2><p class="sub">${t('Choose the boat.')}</p>${sfList(data.boats.map(b => sfLine(b.name, b.seats ? countOf(b.seats, '1 seat', '{n} seats') : t('Not entered'), '', arGo('reserved', b.id))))}`;
  }
  const [boatId, tripId] = arg.split('|'), one = tripId && data.trips.find(x => x.id === tripId), layout = one ? one.layout : data.boat.layout;
  const several = !tripId && !!booking.get(speedPath()) && booking.get(speedPath()).boats.length > 1 && !(fromMore && inBoatSettings());
  const head = `${tripId ? sfBack(arGo('trip', tripId), t('Back')) : several ? sfBack(arGo('reserved'), t('Back')) : setupBack()}<h2>${t('Reserved seats')}</h2><p class="sub">${esc(one ? tripTitle({ ...one, boatName: data.boat.name }) : data.boat.name)}</p>`;
  if(tripId && !one) return head + sfEmpty(t('Seats on this trip are no longer sold.'));
  if(!layout) return head + sfEmpty(t('First add the seats of this boat, under Boat seats.'));
  if(held.for !== arg) Object.assign(held, { for: arg, seats: [...(one || data.boat).reserved], some: false, trips: [], days: 7 });
  const numbers = seatNumbers(layout), booked = new Set(one ? one.booked : []);
  held.seats = held.seats.filter(k => numbers[k]); held.trips = held.trips.filter(id => data.trips.some(x => x.id === id));
  const names = keys => keys.map(k => numbers[k]).filter(Boolean).sort((a, b) => a - b).join(', ');
  // Tickets sold before stay good: say which seats that is about.
  const sold = one ? [] : [...new Set(data.trips.filter(x => !held.some || held.trips.includes(x.id)).flatMap(x => x.booked))].filter(k => held.seats.includes(k));
  const map = seatMap(layout, (n, key) => booked.has(key) ? { cls: 'taken', say: tf('Seat {n}, taken', { n }) } : { cls: held.seats.includes(key) ? 'held' : '', attr: `${arDo('hold1', key)} aria-pressed="${held.seats.includes(key)}"`, say: tf(held.seats.includes(key) ? 'Seat {n}, reserved' : 'Seat {n}', { n }) });
  const last = dayPlus(todayHere(), held.days - 1), near = data.trips.filter(x => x.day <= last), days = [...new Set(near.map(x => x.day))];
  const line = x => `<button type="button" role="checkbox" class="fl-line hold-trip" aria-checked="${held.trips.includes(x.id)}" ${arDo('holdtrip', x.id)}><i>${uiIcon('check')}</i><div><b>${esc(`${x.leaves} ${sfWay(x.stops)}`)}</b><small>${esc(x.reserved.length ? tf('Reserved now: {n}', { n: namesOn(x) }) : t('No reserved seats now'))}</small></div></button>`;
  const namesOn = x => { const no = seatNumbers(x.layout); return x.reserved.map(k => no[k]).filter(Boolean).sort((a, b) => a - b).join(', '); };
  const own = data.trips.filter(x => x.own).length, ready = one || !held.some || held.trips.length;
  return `${head}<div class="cols"><div><p class="fl-hint" style="margin:0 0 12px;">${t('Tap the seats to reserve. Staff, agents and customers can\u2019t book them. Tap again to free a seat.')}</p>
    <div class="fl-card">${map}<div class="seat-key"><span><i class="seat"></i>${t('Free')}</span><span><i class="seat held"></i>${t('Reserved')}</span>${one ? `<span><i class="seat taken"></i>${t('Sold')}</span>` : ''}</div>
      <div class="load-total" style="padding-bottom:0;"><span>${held.seats.length ? countOf(held.seats.length, '1 seat reserved', '{n} seats reserved') : t('No reserved seats')}</span><small>${esc(names(held.seats))}</small></div></div>
    ${sold.length ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(tf('Already sold on some trips: {n}. Those tickets stay good.', { n: names(sold) }))}</p>` : ''}</div><div>
    ${one ? '' : `<label for="hold-for">${t('For which trips')}</label><select id="hold-for" ${arDo('holdfor')}><option value="all" ${held.some ? '' : 'selected'}>${t('All trips')}</option><option value="some" ${held.some ? 'selected' : ''}>${t('Selected trips')}</option></select>
    ${held.some ? days.map(d => sfGroup(dayName(d)) + `<div class="fl-list">${near.filter(x => x.day === d).map(line).join('')}</div>`).join('') + (near.length ? '' : sfEmpty(t('No trips in these days.'))) + (near.length < data.trips.length ? sfBtn(t('Show more days'), `${arDo('holdmore')} style="width:100%;margin-bottom:14px;"`) : '')
      : `<p class="fl-hint" style="margin:8px 0 12px;">${t('Also for the trips added later.')}${own ? ` ${countOf(own, '1 trip has its own reserved seats now. It changes too.', '{n} trips have their own reserved seats now. They change too.')}` : ''}</p>`}`}</div></div>
    <div class="sf-foot page-foot">${sfBtn(ready ? one ? t('Save for this trip') : held.some ? countOf(held.trips.length, 'Save for 1 trip', 'Save for {n} trips') : t('Save for all trips') : t('Choose the trips'), `${arDo('holdsave')} ${ready ? '' : 'disabled'}`, 'btn-primary btn-lg')}</div>`;
}
// Small parcels on the trips of one speedboat, on or off.
function parcelSettings(data, boatId){
  const b = data.boats.find(x => x.id === boatId);
  return `${setupBack()}<h2>${t('Parcels')}</h2><p class="sub">${t('Small parcels sent with a speedboat trip.')}</p>
    ${!b ? '' : sfList([`<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${!!b.parcels}" ${arDo('takeparcels', b.id)}><div><b>${t('Take parcels')}</b><small>${t(b.parcels ? 'Add a parcel shows on every trip of this boat.' : 'Off: trips of this boat show no parcels.')}</small></div><i></i></button>`])}
    ${b && b.parcels ? `<p class="fl-hint">${t('The price of a parcel is with the ticket prices of each route.')}</p>` : ''}`;
}
function placesForm(id, name, stops, now){
  return {
    title: 'Where the boat leaves from', sub: name,
    fields: stops.map((s, i) => ({ id: `place-${i}`, label: s, raw: true, type: 'text', max: 120, value: now[i] || '' })),
    submit: v => sfSend('PUT', `/api/speed/${id}/places`, { places: stops.map((stop, i) => ({ stop, place: v[`place-${i}`] })) }),
    // The page behind it, and the picture on it, are drawn with the new places.
    done: async () => { await booking.refresh(); showToast(t('Saved')); booking.closeForm(); },
  };
}
function salesScreen(data){
  const [title, more] = data.sells === 'yes' && data.customersOpen === false ? ['Booking by passengers is not open yet.', data.counterOpen === false ? 'seePlan has switched off ticket sales for all boats right now.' : 'seePlan has switched it off for all boats. You can still sell tickets here.'] : SELLS[data.sells];
  return `${setupBack()}<h2>${t('Booking by passengers')}</h2><div class="fl-card"><b class="week-name">${t(title)}</b><p class="sub" style="margin:4px 0 0;">${t(more)}</p></div>
    ${data.sells === 'yes' && data.customersOpen !== false ? sfBtn(t('Send the booking link'), arDo('sharepage'), 'btn-primary btn-lg') : ''}
    <label for="hold-hours" style="margin-top:18px;">${t('Keep unpaid seats for')}</label><select id="hold-hours" ${arDo('hold')}>${[1, 2, 6, 24].map(h => `<option value="${h}" ${h === data.holdHours ? 'selected' : ''}>${h === 1 ? t('1 hour') : tf('{n} hours', { n: h })}</option>`).join('')}</select>
    ${sfList([sfLine(t('Bank account'), t('Passengers are told to pay into the account under Payment Details.'), '', arDo('bank'))])}`;
}
