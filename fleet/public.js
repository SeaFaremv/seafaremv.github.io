// Booking pages for passengers, without signing in: find a trip, pick seats,
// see the ticket and send the payment slip. Links: #book, #book/<boat> for one
// owner's boats only, and #t/<code> for one ticket.

const openPath = more => `/api/public/speed${more}`;
const trip4 = { boat: '', from: '', to: '', day: '', seats: [], pick: null }; // what this passenger is choosing
const TICKETS_KEY = 'seafare_my_tickets_v1', PUBLIC_LANG = 'seafare_public_lang';
const myTickets = () => { try{ return JSON.parse(localStorage.getItem(TICKETS_KEY)) || []; }catch(e){ return []; } };
function keepTicket(x){ try{ localStorage.setItem(TICKETS_KEY, JSON.stringify([x, ...myTickets().filter(y => y.code !== x.code)].slice(0, 20))); }catch(e){ /* a private window: the link still works */ } }

const passenger = createArea({
  isOpen: () => state.entryMode === 'passenger',
  root: () => {
    let box = document.getElementById('public-panel');
    if(!box){ document.getElementById('gate-area').innerHTML = '<div class="sf-welcome" id="public-panel"></div>'; box = document.getElementById('public-panel'); }
    return box;
  },
  source: (view, arg) => {
    const boat = trip4.boat ? `boat=${encodeURIComponent(trip4.boat)}` : '';
    if(view === 'trips') return openPath(`/trips?from=${encodeURIComponent(trip4.from)}&to=${encodeURIComponent(trip4.to)}&day=${trip4.day}${boat && `&${boat}`}`);
    if(view === 'seats'){ const [id, from, to] = arg.split('|'); return openPath(`/trips/${id}?from=${from}&to=${to}`); }
    if(view === 'ticket') return openPath(`/tickets/${arg}`);
    return openPath(`/stops${boat && `?${boat}`}`);
  },
  screens: { '': searchScreen, trips: foundTrips, seats: publicSeats, ticket: publicTicket },
  on: {
    lang: v => { publicLanguage(v); passenger.clear(); passenger.draw(); },
    pick: n => { trip4.seats = trip4.seats.includes(n) ? trip4.seats.filter(x => x !== n) : [...trip4.seats, n]; if(trip4.seats.length > passenger.get(passenger.paths()[0]).trip.most) trip4.seats.shift(); passenger.draw(); },
    day: d => { trip4.day = d; passenger.go('trips'); },
    trip: arg => { trip4.seats = []; passenger.go('seats', arg); },
    names: () => {
      const x = passenger.get(passenger.paths()[0]).trip;
      trip4.from = x.stops[x.from]; trip4.to = x.stops[x.to];
      const pick = { from: x.from, to: x.to, seats: trip4.seats };
      passenger.openForm(passengersForm(x, pick, {
        note: x.holdHours === 1 ? t('We keep the seats for 1 hour. Pay by bank transfer and send a photo of the slip.') : tf('We keep the seats for {n} hours. Pay by bank transfer and send a photo of the slip.', { n: x.holdHours }),
        submit: body => sfSend('POST', openPath(`/trips/${x.id}/bookings`), body), taken: () => { trip4.seats = []; passenger.closeForm(); },
        done: answer => { trip4.seats = []; keepTicket({ code: answer.code, title: `${sfWay([x.stops[x.from], x.stops[x.to]])}, ${x.day}`, day: x.day }); location.hash = `t/${answer.code}`; },
      }));
    },
    slip: code => passenger.openForm({ title: 'Send the payment slip', sub: t('Take a photo or a screenshot of the bank transfer.'), save: 'Send', fields: [{ id: 'photo', label: 'Add photo', type: 'photo' }], check: v => v.photo ? '' : 'Add the photo first.', submit: v => sfSend('POST', openPath(`/tickets/${code}/slip`), { photo: v.photo }, true), done: () => { showToast(t('Sent')); passenger.closeForm(); } }),
    cancel: async (code, b) => { if(await passenger.ask('Cancel this booking?', '', 'Cancel the booking')) passenger.act('POST', openPath(`/tickets/${code}/cancel`), {}, { button: b, say: 'Booking cancelled' }); },
    share: code => shareText(`${t('Your ticket')}: ${pageLink('t/' + code)}`),
    copy: v => copyText(v),
    open: hash => { location.hash = hash || 'customer'; },
  },
});
// The language on the customers' side, kept on this phone.
function publicLanguage(chosen){
  try{ if(chosen) localStorage.setItem(PUBLIC_LANG, chosen); }catch(e){ /* a private window */ }
  let saved = chosen;
  try{ saved = saved || localStorage.getItem(PUBLIC_LANG); }catch(e){}
  if(saved) state.lang = saved;
  applyLangDirection(); applyStaticTranslations();
}
// Opens the passenger pages. `parts` is the link cut at its slashes.
function openPassengerPage(parts){
  state.entryMode = 'passenger'; state.role = null;
  publicLanguage(); updateHeaderLine();
  hideNormalShell();
  document.getElementById('gate-area').innerHTML = '';
  if(parts[0] === 't') passenger.show('ticket', (parts[1] || '').toUpperCase());
  else { if(trip4.boat !== (parts[1] || '')) Object.assign(trip4, { boat: parts[1] || '', from: '', to: '' }); passenger.show(''); }
  passenger.stale(); passenger.clear(); passenger.draw();
}
function langChoice(){ return `<div class="lang-switch public-lang"><button type="button" class="lang-switch-opt${state.lang !== 'dv' ? ' active' : ''}" ${arDo('lang', 'en')}>EN</button><button type="button" class="lang-switch-opt${state.lang === 'dv' ? ' active' : ''}" ${arDo('lang', 'dv')}>\u078b\u07a8\u0788\u07ac\u0780\u07a8</button></div>`; }
function searchScreen(data){
  const mine = myTickets().filter(x => x.day >= dayPlus(data.today, -2)), pick = (id, label, v) => `<label for="find-${id}">${t(label)}</label><select id="find-${id}"><option value="">${t('Choose')}</option>${data.stops.map(s => `<option ${s === v ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>`;
  return `${langChoice()}<h2>${t('Book a speedboat')}</h2><p>${t('Pick your seats and pay by bank transfer.')}</p>
    ${mine.length ? sfGroup(t('My tickets')) + sfList(mine.map(x => sfLine(x.title.split(', ')[0], `${dayName(x.day)}, ${spaced(x.code)}`, '', arDo('open', `t/${x.code}`)))) : ''}
    ${data.stops.length ? `<form id="public-find" class="sf-card" novalidate>${pick('from', 'From', trip4.from)}${pick('to', 'To', trip4.to)}<label for="find-day">${t('Day')}</label><input type="date" id="find-day" value="${esc(trip4.day || data.today)}" min="${data.today}">
      <div class="pin-error" id="find-error" role="alert"></div><button type="submit" class="btn btn-primary btn-lg">${t('Find trips')}</button></form>` : sfEmpty(t('No trips are on sale right now.'))}
    <form id="public-code" style="margin-top:18px;"><label for="code-text">${t('Have a ticket code?')}</label><div class="sf-two"><input type="text" id="code-text" autocapitalize="characters" autocomplete="off" maxlength="14"><button type="submit" class="btn btn-ghost">${t('Open')}</button></div></form>
    <button type="button" class="btn btn-ghost" ${arDo('open', '')} style="width:100%;border-color:transparent;margin-top:10px;">${t('Back to the first page')}</button>`;
}
const passengerWire = passenger.wire;
passenger.wire = root => {
  passengerWire(root);
  const v = id => document.getElementById(id).value.trim();
  root.querySelector('#public-find')?.addEventListener('submit', e => {
    e.preventDefault();
    Object.assign(trip4, { from: v('find-from'), to: v('find-to'), day: v('find-day') });
    const wrong = !trip4.from || !trip4.to || !trip4.day ? 'Choose where you go and the day.' : trip4.from === trip4.to ? 'Choose two different places.' : '';
    document.getElementById('find-error').textContent = wrong && t(wrong);
    if(!wrong) passenger.go('trips');
  });
  root.querySelector('#public-code')?.addEventListener('submit', e => { e.preventDefault(); const code = v('code-text').replace(/[^A-Za-z0-9]/g, '').toUpperCase(); if(code) location.hash = `t/${code}`; });
};
function foundTrips(data){
  const card = x => `<button type="button" class="fl-card fl-tap" ${x.left ? arDo('trip', `${x.id}|${x.from}|${x.to}`) : 'disabled'}><div class="fl-top"><b class="trip-time">${x.leaves}</b><div><b>${esc(x.boatName)}</b><small>${esc(fareWord(x.fare))}</small>${x.from ? `<small>${esc(tf('Comes from {place}, so it can be later.', { place: x.stops[0] }))}</small>` : ''}</div>${x.left ? fleetPill('delivered', countOf(x.left, '1 seat left', '{n} seats left')) : fleetPill('pending', t('Full'))}</div></button>`;
  return `${sfBack(arGo(''), t('Back'))}<h2>${esc(sfWay([trip4.from, trip4.to]))}</h2>${sfStepper(esc(dayName(trip4.day)), trip4.day > todayHere() ? arDo('day', dayPlus(trip4.day, -1)) : 'disabled', arDo('day', dayPlus(trip4.day, 1)))}
    ${data.trips.map(card).join('') || sfEmpty(t('No trips on this day.'))}`;
}
function publicSeats(data){
  const x = data.trip, taken = new Set(x.taken);
  trip4.seats = trip4.seats.filter(n => !taken.has(n));
  return `${sfBack(arGo('trips'), t('Back'))}<h2>${t('Pick your seats')}</h2><p>${esc(`${sfWay([x.stops[x.from], x.stops[x.to]])}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}`)}</p>
    <div class="fl-card">${pickMap(x.layout, taken, trip4.seats, 'pick')}${seatWords('Yours')}</div>
    <p class="fl-hint" style="margin:0 2px 12px;">${esc(tf('Up to {n} seats in one booking.', { n: x.most }))}</p>
    ${sfBtn(trip4.seats.length ? countOf(trip4.seats.length, 'Continue with 1 seat', 'Continue with {n} seats') : t('Tap the seats'), `${arDo('names')} ${trip4.seats.length ? '' : 'disabled'}`, 'btn-primary btn-lg')}`;
}
function publicTicket(data, code){
  const x = data.trip, back = sfBack(arDo('open', 'book'), t('Book a speedboat'));
  const contact = data.contact ? `<p class="fl-hint" style="margin:0 2px 12px;">${t('Questions? Call the boat:')} ${telLink(data.contact)}</p>` : '';
  if(data.parcel){
    const p = data.parcel, steps = Object.keys(PARCEL_NAMES), now = steps.indexOf(p.status);
    return `${langChoice()}${back}<h2>${t('Parcel')}: ${esc(p.what)}</h2><p>${esc(`${sfWay([x.stops[p.from], x.stops[p.to]])}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}`)}</p>
      <div class="fl-card"><ol class="trip-steps" style="margin-bottom:0;">${steps.map((s, i) => `<li class="${i <= now ? 'done' : ''}">${t(PARCEL_NAMES[s])}</li>`).join('')}</ol></div>${sfSums([[t('From'), p.sender], [t('To'), p.receiver]])}`;
  }
  const b = data.ticket, live = b.status !== 'cancelled', off = x.status === 'cancelled', sea = x.status === 'sea';
  if(live) keepTicket({ code: b.code, title: sfWay([x.stops[b.from], x.stops[b.to]]), day: x.day });
  const pill = !live ? fleetPill('bad', t('Cancelled')) : b.paid ? fleetPill('delivered', t('Paid')) : b.hasSlip ? fleetPill('pending', t('Slip sent')) : fleetPill('pending', t('Not paid'));
  const copyRow = (label, v) => `<button type="button" class="fl-line" ${arDo('copy', v)}><div><small>${t(label)}</small><b>${esc(v)}</b></div><span class="end">${t('Copy')}</span></button>`;
  // What to pay into which account. A currency without an account: call the boat.
  const accounts = [[b.total, data.bank.number, 'Account number', 'Amount, MVR'], [b.totalUsd, data.bank.usd, 'USD account number', 'Amount, USD']].filter(x => x[0]);
  const known = accounts.filter(x => x[1]), ask = accounts.filter(x => !x[1]).map(x => x[3] === 'Amount, USD' ? usdWord(x[0]) : fmtMoney(x[0])).join(' + ');
  return `${langChoice()}${back}
    <div class="fl-top" style="margin-bottom:12px;"><div><h2 style="margin:0;">${esc(sfWay([x.stops[b.from], x.stops[b.to]]))}</h2><small>${esc(`${dayName(x.day)}, ${x.leaves}, ${x.boatName}`)}</small></div>${pill}</div>
    ${sea || x.status === 'done' ? `<p class="fl-hint" style="margin:0 2px 12px;">${esc(x.status === 'done' ? t('This trip is finished.') : x.step % 2 ? tf('The boat has left {place}.', { place: x.stops[(x.step - 1) / 2] }) : tf('The boat is at {place}.', { place: x.stops[x.step / 2] }))}</p>` : ''}
    ${!live ? `<div class="fl-stop"><b>${t(off ? 'The boat cancelled this trip' : 'This booking is cancelled')}</b>${b.ended === 'late' ? t('It was not paid in time.') : b.refund + b.refundUsd ? esc(tf(b.refunded ? 'You got {n} back.' : 'You get {n} back. Call the boat.', { n: bothWord(b.refund, b.refundUsd) })) : ''}</div>` : ''}
    ${live && b.paid ? `<div class="fl-card ticket-qr">${qrPicture('SEAFARE:' + b.code)}<b>${spaced(b.code)}</b><small>${t('Show this when you board.')}</small></div>` : ''}
    ${live && !b.paid && !b.hasSlip ? `<div class="fl-stop"><b>${esc(b.keepUntil ? tf('Pay before: {time}', { time: fleetWhen(b.keepUntil) }) : t('Not paid yet'))}</b>${t('Send the money by bank transfer, then send a photo of the slip here.')}</div>` : ''}
    ${live && !b.paid && b.hasSlip ? `<div class="fl-card"><b class="week-name">${t('Thank you. The boat is checking your payment.')}</b><p class="sub" style="margin:4px 0 0;">${t('Your seats are kept. Open this page again later: your ticket shows here.')}</p></div>` : ''}
    ${live && !b.paid ? `${known.length ? sfList([...known.flatMap(([n, account, label, amount]) => [copyRow(label, account), copyRow(amount, String(n))]), data.bank.name ? copyRow('Account name', data.bank.name) : '', copyRow('Write this as the remark', b.code)].filter(Boolean)) : ''}${ask ? `<p class="sub">${esc(`${tf('To pay: {n}.', { n: ask })} ${t('Call the boat to ask where to pay.')}`)}</p>` : ''}${sfBtn(t(b.hasSlip ? 'Send another photo' : 'Send the payment slip'), arDo('slip', b.code), b.hasSlip ? '' : 'btn-primary btn-lg')}` : ''}
    ${sfGroup(t('Passengers'))}${sfList(b.people.map(p => sfLine(p.name, `${tf('Seat {n}', { n: p.seat })}, ${priceWord(p.fare, p.usd)}`, p.boarded ? fleetPill('in_transit', t('On board')) : '')))}
    ${contact}<div class="fl-stack">${live ? sfBtn(t('Send the ticket'), arDo('share', b.code)) : ''}${live && !b.paid && !b.hasSlip ? sfBtn(t('Cancel the booking'), arDo('cancel', b.code), 'btn-danger') : ''}</div>`;
}
