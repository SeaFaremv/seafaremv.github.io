// Booking pages for passengers, without signing in: find a trip, pick seats,
// see the ticket and send the payment slip. Links: #book, #book/<boat> for one
// owner's boats only, #t/<code> for one ticket and #my for the tickets of a
// signed-in customer. Seats a boat booked for somebody are paid here too: the
// boat sends the #t link, and the customer signs in with their mobile number.

const openPath = more => `/api/public/speed${more}`;
const trip4 = { boat: '', from: '', to: '', day: '', seats: [], pick: null, agent: false }; // what this passenger is choosing
const TICKETS_KEY = 'seafare_my_tickets_v1';
const myTickets = () => { try{ return JSON.parse(localStorage.getItem(TICKETS_KEY)) || []; }catch(e){ return []; } };
function keepTicket(x){ if(x.way) keepWay(...x.way, x.day); delete x.way; try{ localStorage.setItem(TICKETS_KEY, JSON.stringify([x, ...myTickets().filter(y => y.code !== x.code)].slice(0, 20))); }catch(e){ /* a private window: the link still works */ } }

// A signed-in customer, kept on this phone.
const CUSTOMER_KEY = 'seafare_customer_v1';
const customerNow = () => { try{ return JSON.parse(localStorage.getItem(CUSTOMER_KEY)) || null; }catch(e){ return _tokens.customer ? {} : null; } };
function keepCustomer(c){
  if(c) _tokens.customer = c.token; else delete _tokens.customer;
  try{ c ? localStorage.setItem(CUSTOMER_KEY, JSON.stringify(c)) : localStorage.removeItem(CUSTOMER_KEY); }catch(e){ /* a private window: signed in until it closes */ }
}
const paying = { code: '', photo: '', busy: false, wrong: '' }; // the booking whose account details are open, and the slip picked for it
const noSlip = () => Object.assign(paying, { run: null, photo: '', busy: false, wrong: '' });
const CUSTOMER_GATE = {
  step: 'mobile', mobile: '', until: 0, timer: null, isNew: false, split: true, at: '/api/customer', more: () => ({}),
  hint: 'New here? We send a code to this number.', links: [], other: () => {},
  enter: async data => { keepCustomer({ token: data.token, name: data.name, mobile: data.mobile }); passenger.stale(); const code = passenger.arg; if(code){ paying.code = code; passenger.go('ticket', code); } else passenger.go('mine'); },
};
// Called when the server no longer knows this customer's session.
function customerSignedOut(){ const agent = trip4.agent || passenger.view.startsWith('agent'); keepCustomer(null); passenger.forget(); passenger.go('signin', agent ? 'agent' : undefined); }

/* ---------------- Checking a slip ----------------
   Before a slip can be sent, the amount and the account number are read from
   the picture on the phone. The boat still looks at the slip and at its bank. */
const slipWants = data => [[data.ticket.total, data.bank.number, fmtMoney], [data.ticket.totalUsd, data.bank.usd, usdWord]].filter(x => x[0] && x[1]).map(([amount, account, word]) => ({ amount, account: String(account), word: word(amount), usd: word === usdWord }));
// '' when the words on the slip fit one of the payments, or what is wrong: a
// sentence, or the amount and the account one by one: { name, ok, must, seen }.
function slipSays(words, wants){
  const text = words.split('\n').filter(l => !/^\W*from\b/i.test(l)).join('\n'), digits = text.replace(/(\d)[ -]+(?=\d)/g, '$1');
  const amounts = [...text.matchAll(/(?<![\d.,])(\d[\d,]*)[.,](\d{2})(?![\d.,]*\d)/g)].map(m => Number(`${m[1].replace(/,/g, '')}.${m[2]}`)).concat([...text.matchAll(/(?:MVR|USD|\$)\s*(\d[\d,]*)(?![\d.,])/gi)].map(m => Number(m[1].replace(/,/g, ''))));
  const seen = wants.map(w => ({ w, amount: amounts.some(n => Math.abs(n - w.amount) < 0.005) && (!w.usd || /USD|\$/i.test(text)), account: new RegExp(`(?<!\\d)${w.account.replace(/\D/g, '')}(?!\\d)`).test(digits) }));
  if(!wants.length || seen.some(x => x.amount && x.account)) return '';
  if(!amounts.length && !/\d{7}/.test(digits)) return t('We can\u2019t read this slip. Add a clear screenshot of the bank transfer.');
  const { w, amount, account } = seen.find(x => x.account) || seen.find(x => x.amount) || seen[0];
  // What the slip shows instead, when there is only one thing it can be.
  const only = list => { const all = [...new Set(list)]; return all.length === 1 ? all[0] : ''; };
  const paid = only(amounts), to = only([...digits.matchAll(/(?<![\dA-Za-z])\d{12,17}(?!\d)/g)].map(m => m[0]));
  return [{ name: 'Amount', ok: amount, must: w.word, seen: paid && (/USD|\$/i.test(text) ? usdWord : fmtMoney)(paid) }, { name: 'Account number', ok: account, must: w.account, seen: to }];
}
async function slipWrong(file, wants){
  if(!wants.length) return ''; // no account to compare with: the customer called the boat
  const wrong = slipSays(await ocrTransferSlipImage(file), wants);
  // Light words on a dark screen are read better the other way round.
  return wrong && slipSays(await ocrTransferSlipImage(await invertImageColorsToBlob(file)), wants) ? wrong : '';
}

const passenger = createArea({
  isOpen: () => state.entryMode === 'passenger',
  root: () => {
    let box = document.getElementById('public-panel');
    if(!box){ document.getElementById('gate-area').innerHTML = '<div class="sf-welcome" id="public-panel"></div>'; box = document.getElementById('public-panel'); }
    return box;
  },
  source: (view, arg) => {
    const boat = trip4.boat ? `boat=${encodeURIComponent(trip4.boat)}` : '';
    const from = trip4.agent ? more => `/api/agent${more}` : openPath; // an agent sees the boats that added them
    if(agentSource(view, arg)) return agentSource(view, arg);
    if(planSource(view, arg)) return planSource(view, arg);
    if(hireSource(view, arg)) return hireSource(view, arg);
    if(view === 'trips') return from(`/trips?from=${encodeURIComponent(trip4.from)}&to=${encodeURIComponent(trip4.to)}&day=${trip4.day}${boat && `&${boat}`}`);
    if(view === 'seats'){ const [id, a, b] = arg.split('|'); return from(`/trips/${id}?from=${a}&to=${b}`); }
    if(view === 'ticket') return openPath(`/tickets/${arg}`);
    if(view === 'mine') return '/api/customer/tickets';
    if(view === 'signin') return [];
    return from(`/stops${boat && `?${boat}`}`);
  },
  screens: { '': searchScreen, trips: foundTrips, seats: publicSeats, ticket: publicTicket, mine: myTicketList, other: (...a) => otherTrips(...a), otherseats: (...a) => otherSeats(...a), signin: customerSignIn, hire: (...a) => hireAskScreen(...a), hireboats: (...a) => hireBoats(...a), agent: agentHome, agentbookings: agentBookings, agentcompany: agentCompany, agentpay: agentPay, agentpayment: agentPayment },
  on: {
    ...agentDoes,
    // Another trip, or the money back (ticket-plans.js, which is loaded later).
    ...Object.fromEntries(['plansign', 'plan', 'planday', 'plantrip', 'planpick', 'planwho', 'plansave', 'plandrop', 'backslip', 'moneyback'].map(k => [k, (...a) => planDo[k](...a)])),
    // A whole boat (hire.js, which is loaded later).
    ...Object.fromEntries(['hireboat', 'hireagain', 'hiretake', 'hiredrop', 'hirelose', 'hiredate'].map(k => [k, (...a) => hireDoes[k](...a)])),
    pick: n => { trip4.seats = trip4.seats.includes(n) ? trip4.seats.filter(x => x !== n) : [...trip4.seats, n]; if(trip4.seats.length > passenger.get(passenger.paths()[0]).trip.most) trip4.seats.shift(); passenger.draw(); },
    day: d => { trip4.day = d; passenger.go('trips'); },
    pickday: d => { if(d && d >= todayHere()){ trip4.day = d; passenger.go('trips'); } },
    again: () => bookAgain(),
    auto: () => { const x = passenger.get(passenger.paths()[0]).trip, taken = new Set(x.taken); trip4.seats = pickMore(x.layout, n => !taken.has(n), trip4.seats, x.most) || trip4.seats; passenger.draw(); },
    trip: arg => { trip4.seats = []; passenger.go('seats', arg); },
    names: () => {
      const x = passenger.get(passenger.paths()[0]).trip;
      trip4.from = x.stops[x.from]; trip4.to = x.stops[x.to];
      const pick = { from: x.from, to: x.to, seats: trip4.seats };
      passenger.openForm(passengersForm(x, pick, {
        me: customerNow(), // signed in: their number, so it shows under My tickets
        note: x.holdHours === 1 ? t('We keep the seats for 1 hour. Pay by bank transfer and send a photo of the slip.') : tf('We keep the seats for {n} hours. Pay by bank transfer and send a photo of the slip.', { n: x.holdHours }),
        submit: body => sfSend('POST', openPath(`/trips/${x.id}/bookings`), { ...body, codes: myTickets().map(y => y.code) }), taken: () => { trip4.seats = []; passenger.closeForm(); },
        ...(x.terms && { me: null, ...agentBooks(x) }),
        done: answer => { trip4.seats = []; if(!x.terms) keepTicket({ code: answer.code, title: `${sfWay([x.stops[x.from], x.stops[x.to]])}, ${x.day}`, day: x.day, way: [x.stops[x.from], x.stops[x.to]] });
          if(location.hash === `#t/${answer.code}`) dispatchEvent(new Event('hashchange')); // added to the ticket they came from
          else location.hash = `t/${answer.code}`; },
      }));
    },
    // The payment, step by step: sign in if needed, account details, slip.
    proceed: code => { paying.code = code; paying.plan = false; noSlip(); if(passenger.get(passenger.paths()[0]).signIn){ keepCustomer(null); passenger.go('signin', code); } else { passenger.clear(); passenger.draw(); } },
    pickslip: () => document.getElementById('slip-file').click(),
    slipfile: async (_, input) => {
      const file = input.files[0], b = passenger.get(passenger.paths()[0]);
      if(!file) return;
      const mine = Object.assign(paying, { photo: '', busy: true, wrong: '' }).run = {}; // a later photo wins
      passenger.draw();
      let photo = '', wrong = '';
      try{ photo = await compressImageToDataUrl(file, 1400, 0.6); wrong = await slipWrong(file, slipWants(dueNow(b))); }
      catch(e){ console.error('slip not checked', e); wrong = t(photo ? 'The slip could not be checked. Check your connection and try again.' : 'That photo can\u2019t be used. Try another one.'); }
      if(paying.run !== mine) return;
      Object.assign(paying, { photo: wrong ? '' : photo, busy: false, wrong }); // a slip that is not right is not kept
      passenger.draw();
    },
    sendslip: async (code, b) => { if(await passenger.send('POST', openPath(`/tickets/${code}/${passenger.get(passenger.paths()[0]).change ? 'change/' : ''}slip`), { photo: paying.photo }, { button: b, say: 'Sent', slow: true })){ noSlip(); passenger.clear(); } passenger.draw(); },
    noticeset: () => openNoticeSettings(),
    signout: async () => { if(await passenger.ask('Log out?', '', 'Log out')){ api('/api/logout', { method: 'POST' }).catch(e => console.error('sign-out failed', e)); keepCustomer(null); passenger.forget(); location.hash = trip4.agent ? 'org' : 'customer'; } },
    cancel: async (arg, b) => { const [code, paid] = arg.split('|'); if(await passenger.ask('Cancel this booking?', paid ? t('The guest sent you money for it. Give it back to them yourself.') : '', 'Yes, cancel the booking', 'No, keep the booking')) passenger.act('POST', openPath(`/tickets/${code}/cancel`), { guest: !!paid }, { button: b, say: 'Booking cancelled' }); },
    share: code => shareText(`${t('Your ticket')}: ${pageLink('t/' + code)}`),
    copy: v => copyText(v),
    open: hash => { location.hash = hash || 'customer'; },
  },
});
// Opens the passenger pages. `parts` is the link cut at its slashes.
function openPassengerPage(parts){
  state.entryMode = 'passenger'; state.role = null;
  applyStaticTranslations(); updateHeaderLine();
  hideNormalShell();
  document.getElementById('gate-area').innerHTML = '';
  noSlip();
  if(customerNow()?.token) _tokens.customer = customerNow().token;
  const agent = parts[0] === 'agent';
  if(agent !== trip4.agent) Object.assign(trip4, { agent, boat: '', from: '', to: '', fromIn: '', toIn: '', seats: [] });
  if(agent) passenger.show(_tokens.customer ? AGENT_VIEWS[parts[1] || ''] ?? 'agent' : 'signin', _tokens.customer ? parts[2] : 'agent');
  else if(parts[0] === 'my') passenger.show(_tokens.customer ? 'mine' : 'signin');
  else if(parts[0] === 't') passenger.show('ticket', (parts[1] || '').toUpperCase());
  else { if(trip4.boat !== (parts[1] || '')) Object.assign(trip4, { boat: parts[1] || '', from: '', to: '', fromIn: '', toIn: '' }); passenger.show(parts[2] === 'hire' ? 'hire' : ''); }
  passenger.stale(); passenger.clear(); passenger.draw();
}
function customerSignIn(){
  if(passenger.arg === 'agent') return `${sfBack(arDo('open', 'org'), t('Back'))}<h2>${t('Agents')}</h2><p>${t('Guesthouses and ticket offices book seats for their guests here.')}</p><div id="customer-gate"></div>`;
  return `${sfBack(passenger.arg ? arGo('ticket', passenger.arg) : arDo('open', ''), t('Back'))}<h2>${t(passenger.arg && !paying.plan ? 'Sign in to pay' : 'Sign in')}</h2><p>${t(passenger.arg && paying.plan ? 'Use the mobile number this ticket was booked with.' : 'Use your mobile number.')}</p><div id="customer-gate"></div>`;
}
function myTicketList(data){
  const pill = b => b.choose ? fleetPill('pending', t('Choose')) : b.status === 'cancelled' ? fleetPill('bad', t('Cancelled')) : b.paid ? fleetPill('delivered', t('Paid')) : b.hasSlip ? fleetPill('pending', t('Slip sent')) : b.hire && b.hire.got ? fleetPill('delivered', t('Deposit paid')) : fleetPill('pending', t('Not paid'));
  const line = b => sfLine(listedWay(b), `${dayName(b.day)}, ${b.leaves}, ${b.hire ? hireWhole(b.seats) : countOf(b.seats, '1 seat', '{n} seats')}, ${b.boatName}`, pill(b), arDo('open', `t/${b.code}`));
  const last = data.tickets.filter(b => !b.hire && b.from && b.to).sort((a, b) => a.day < b.day ? 1 : -1)[0];
  if(last) keepWay(last.from, last.to, last.day);
  const next = data.tickets.filter(b => b.choose || (b.day >= data.today && b.status !== 'cancelled')), old = data.tickets.filter(b => !next.includes(b)), me = customerNow() || {};
  return `${sfBack(arDo('open', ''), t('Back'))}<h2>${t('My tickets')}</h2><p>${esc([me.name, me.mobile].filter(Boolean).join(', '))}</p>
    ${hireWaiting(data)}${sfList(next.map(line)) || ((data.hires || []).length ? '' : sfEmpty(t('No trips booked with this number.')))}${old.length ? sfGroup(t('Earlier and cancelled')) + sfList(old.map(line)) : ''}
    <div class="fl-stack">${sfBtn(t('Book a speedboat'), arDo('open', 'book'))}<button type="button" class="btn-link" ${arDo('noticeset')}>${t('Notification settings')}</button><button type="button" class="btn-link" ${arDo('signout')}>${t('Log out')}</button></div>`;
}
const findForm = data => `<form id="public-find" class="sf-card" novalidate>${placeFields(trip4, [[['from', 'From'], ['to', 'To']]], data.stops)}<label for="find-day">${t('Date')}</label><input type="date" id="find-day" value="${esc(trip4.day || data.today)}" min="${data.today}">
      <div class="pin-error" id="find-error" role="alert"></div><button type="submit" class="btn btn-primary btn-lg">${t('Search trips')}</button></form>`;
function searchScreen(data){
  const closed = data.closed ? `<div class="fl-stop" id="book-closed"><b>${t('Ticket booking is not open right now')}</b>${t('You can still open and pay for tickets you already have.')}</div>` : '';
  if(trip4.agent) return `${sfBack(arDo('open', 'agent'), t('Back'))}<h2>${t('Book seats for a guest')}</h2>
    ${data.closed ? `<div class="fl-stop"><b>${t('Booking by agents is not open right now')}</b></div>` : data.stops.length ? findForm(data) : sfEmpty(t('The boats that added you have no trips on sale right now.'))}`;
  const mine = myTickets().filter(x => x.day >= dayPlus(data.today, -2));
  return `<h2>${t('Book a speedboat')}</h2>${closed || `<p>${t('Pick your seats and pay by bank transfer.')}</p>
    ${againButton(data.stops)}${findForm(data)}${hireButton(data)}`}
    <form id="public-code"><label for="code-text">${t('Have a ticket code?')}</label><div class="sf-two"><input type="text" id="code-text" autocapitalize="characters" autocomplete="off" maxlength="14"><button type="submit" class="btn btn-ghost">${t('Open')}</button></div></form>
    ${mine.length ? sfGroup(t('My tickets')) + sfList(mine.map(x => sfLine(x.title.split(', ')[0], `${dayName(x.day)}, ${spaced(x.code)}`, '', arDo('open', `t/${x.code}`)))) : ''}
    <button type="button" class="btn btn-ghost" ${arDo('open', '')} id="book-back">${t('Back to the first page')}</button>`;
}
const passengerWire = passenger.wire;
passenger.wire = root => {
  passengerWire(root);
  const gate = root.querySelector('#customer-gate');
  if(gate) renderPhoneGate(gate, passenger.arg === 'agent' ? AGENT_GATE : CUSTOMER_GATE);
  wireAgent(root); wireHire(root);
  const v = id => document.getElementById(id).value.trim();
  root.querySelector('#public-find')?.addEventListener('submit', e => {
    e.preventDefault();
    trip4.day = v('find-day');
    const wrong = !trip4.from || !trip4.to || !trip4.day ? 'Choose from, to and the date.' : samePlace(trip4.from, trip4.to) ? 'Choose two different places.' : '';
    document.getElementById('find-error').textContent = wrong && t(wrong);
    if(!wrong) passenger.go('trips');
  });
  root.querySelector('#find-day')?.addEventListener('change', e => { trip4.day = e.target.value; });
  if(!root.querySelector('#hire-ask')) wirePlaceFields(root);
  root.querySelector('#public-code')?.addEventListener('submit', e => { e.preventDefault(); const code = v('code-text').replace(/[^A-Za-z0-9]/g, '').toUpperCase(); if(code) location.hash = `t/${code}`; });
};
function foundTrips(data){
  const card = x => `<button type="button" class="fl-card fl-tap trip-shade" ${x.left ? arDo('trip', `${x.id}|${x.from}|${x.to}`) : 'disabled'}><div class="fl-top"><b class="trip-time">${x.leaves}</b><div><b>${esc(x.boatName)}</b><small>${esc(fareWord(x.fare, x.who))}</small>${x.from ? `<small>${esc(tf('Comes from {place}, so it can be later.', { place: x.stops[0] }))}</small>` : ''}</div>${x.left ? fleetPill('delivered', countOf(x.left, '1 seat left', '{n} seats left')) : fleetPill('pending', t('Full'))}</div></button>`;
  return `${sfBack(arGo(''), t('Back'))}<h2>${esc(sfWay([trip4.from, trip4.to]))}</h2>${sfStepper(esc(dayName(trip4.day)), trip4.day > todayHere() ? arDo('day', dayPlus(trip4.day, -1)) : 'disabled', arDo('day', dayPlus(trip4.day, 1)), { day: trip4.day, act: 'pickday', min: todayHere() })}
    ${data.trips.map(card).join('') || sfEmpty(t((data.next || []).length ? 'No trips on this day.' : 'No boat sells tickets for this trip right now.'))}
    ${(data.next || []).length ? sfGroup(t('Days with trips')) + sfList(data.next.map(d => sfLine(dayName(d), '', '', arDo('day', d)))) : ''}`;
}
function publicSeats(data){
  const x = data.trip, taken = new Set(x.taken);
  trip4.seats = trip4.seats.filter(n => !taken.has(n));
  return `${sfBack(arGo('trips'), t('Back'))}<h2>${t('Pick your seats')}</h2><p>${esc(`${sfWay([x.stops[x.from], x.stops[x.to]])}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}`)}</p><p class="sub">${[fareWord(x.fare, x.who), ...littleFares(x, x.fare)].map(esc).join('<br>')}</p>
    <div class="fl-card">${pickMap(x.layout, taken, trip4.seats, 'pick')}${seatWords('Yours')}</div>${pickForMe(trip4.seats.length, trip4.seats.length < Math.min(x.most, Object.values(seatNumbers(x.layout)).filter(n => !taken.has(n)).length))}
    <p class="fl-hint" style="margin:0 0 12px;">${esc(tf('Up to {n} seats in one booking.', { n: x.most }))}</p>
    ${sfBtn(trip4.seats.length ? countOf(trip4.seats.length, 'Continue with 1 seat', 'Continue with {n} seats') : t('Tap the seats'), `${arDo('names')} ${trip4.seats.length ? '' : 'disabled'}`, 'btn-primary btn-lg')}
    <div style="margin-top:14px;">${ruleBox(x.rules)}</div>`;
}
function publicTicket(data, code){
  const g = data.agent, mine = !!g && g.mine; // booked by an agent; `mine`: this is the agent
  const x = data.trip, back = mine ? sfBack(arDo('open', 'agent/bookings'), t('My bookings')) : sfBack(arDo('open', 'book'), t('Book a speedboat'));
  const contact = g && !mine ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(tf('Questions? Call {name}:', { name: g.name }))} ${telLink(g.mobile)}</p>` : data.contact ? `<p class="fl-hint" style="margin:0 0 12px;">${t('Questions? Call the boat:')} ${telLink(data.contact)}</p>` : '';
  if(data.parcel){
    const p = data.parcel, steps = Object.keys(PARCEL_NAMES), now = steps.indexOf(p.status);
    return `${back}<h2>${t('Parcel')}: ${esc(p.what)}</h2><p>${esc(`${sfWay([x.stops[p.from], x.stops[p.to]])}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}`)}</p>
      <div class="fl-card"><ol class="trip-steps" style="margin-bottom:0;">${steps.map((s, i) => `<li class="${i <= now ? 'done' : ''}">${t(PARCEL_NAMES[s])}</li>`).join('')}</ol></div>${sfSums([[t('From'), p.sender], [t('To'), p.receiver]])}`;
  }
  if(data.hire && !data.ticket) return hireRequestPage(data);
  const b = data.ticket, hired = data.hire, live = b.status !== 'cancelled', off = x.status === 'cancelled', sea = x.status === 'sea';
  if(live && !mine) keepTicket({ code: b.code, title: bookedWay(x, b), day: x.day, way: hired ? null : [x.stops[b.from], x.stops[b.to]] });
  const pill = !live ? fleetPill('bad', t('Cancelled')) : b.paid ? fleetPill('delivered', t('Paid')) : b.hasSlip ? fleetPill('pending', t('Slip sent')) : hired && hired.got ? fleetPill('delivered', t('Deposit paid')) : fleetPill('pending', t('Not paid'));
  const copyRow = (label, v) => `<button type="button" class="fl-line" ${arDo('copy', v)}><div><small>${t(label)}</small><b>${esc(v)}</b></div><span class="end">${t('Copy')}</span></button>`;
  // What to pay into which account. A currency without an account: call the boat.
  const accounts = [[b.total, data.bank.number, 'Account number', 'Amount, MVR'], [b.totalUsd, data.bank.usd, 'USD account number', 'Amount, USD']].filter(x => x[0]);
  const seats = b.people.map(p => p.seat).join(', '), many = hired ? hireWhole(b.people.length) : countOf(b.people.length, '1 seat', '{n} seats');
  const known = accounts.filter(x => x[1]), ask = accounts.filter(x => !x[1]).map(x => x[3] === 'Amount, USD' ? usdWord(x[0]) : fmtMoney(x[0])).join(' + ');
  const track = live && x.status !== 'done' && data.tracking ? `<a class="btn btn-ghost btn-track" href="${esc(data.tracking)}" target="_blank" rel="noopener noreferrer">${uiIcon('pin')}${t('Track the boat')}</a>` : '';
  const under = sea || x.status === 'done' ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(x.status === 'done' ? t('This trip is finished.') : x.step % 2 ? tf('The boat has left {place}.', { place: x.stops[(x.step - 1) / 2] }) : tf('The boat is at {place}.', { place: x.stops[x.step / 2] }))}</p>` : '';
  const people = sfList(b.people.map(p => sfLine(p.name, hired ? tf('Seat {n}', { n: p.seat }) : [tf('Seat {n}', { n: p.seat }), p.infant ? t('infant') : p.child ? t('child') : '', g && !mine && !g.collect ? '' : p.fare ? priceWord(p.fare, p.usd) : t('free')].filter(Boolean).join(', '), p.boarded ? fleetPill('in_transit', t('On board')) : '')));
  // The ticket fits one screen: a card, and what can be done with it.
  const card = live && b.paid && {
      way: bookedWay(x, b), when: `${dayName(x.day)}, ${x.leaves}`, side: pill,
      rows: [[t('Name'), b.name], [t('Boat'), x.boatName], [t('Leaves from'), leavesFrom(x.stops[b.from], data.place)], hired ? [t('Private hire'), countOf(b.people.length, '1 guest', '{n} guests')] : [t('Seats'), seatsWord(b.people)],
        x.boards && x.status === 'open' && b.from === 0 ? [t('Boarding starts'), `${x.boards.day === x.day ? '' : `${dayName(x.boards.day)}, `}${x.boards.time}`] : null, g ? [t('Booked by'), g.name] : [t('Paid'), bothWord(b.total, b.totalUsd)]],
      qr: qrPicture('SEAFARE:' + b.code), code: spaced(b.code), under: [t('Show this when you board.')],
    };
  if(card) return `${back}${under}${planTop(data, many)}${ticketCard(card)}
    ${mine ? `${track}${agentSend(data, card)}${agentSums(data)}` : `<div class="fl-pair" style="margin:0 0 12px;">${track}${sfBtn(t('Send the ticket'), arDo('share', b.code))}</div>`}
    <details class="sf-details"><summary>${t('Passengers')} (${b.people.length})</summary>${people}</details>${planParts(data)}${hired ? hireUnder(data) : planUnder(data)}${contact}`;
  return `${back}
    <div class="fl-top" style="margin-bottom:12px;"><div><h2 style="margin:0;">${esc(bookedWay(x, b))}</h2><small>${esc(`${dayName(x.day)}, ${x.leaves}, ${x.boatName}`)}</small></div>${pill}</div>
    ${under}${live ? planTop({ ...data, change: null, may: data.may && (data.may.unpaid || hired) ? data.may : null }) : ''}
    ${live && data.place ? sfSums([[t('Leaves from'), leavesFrom(x.stops[b.from], data.place)]]) : ''}${track}
    ${!live ? `<div class="fl-stop"><b>${t(off && !(hired && b.ended !== 'trip') ? 'The boat cancelled this trip' : hired ? 'This hire is cancelled' : 'This booking is cancelled')}</b>${off && x.reason && !(hired && b.ended !== 'trip') ? `${esc(tf('Reason: {why}', { why: x.reason }))}. ` : ''}${b.ended === 'late' ? `${t('It was not paid in time.')}${g && g.guestPaid ? ` ${mine ? t('Give the guest\u2019s money back.') : esc(tf('Ask {name} to give your money back.', { name: g.name }))}` : ''}` : g && !mine ? t('Ask the agent who booked it for you.')   : data.back ? '' : data.may && data.may.unpaid && b.ended === 'trip' ? t('You have nothing to pay.') : b.refund + b.refundUsd ? esc(tf(g ? g.onAccount ? '{n} is taken off your account.' : '{n} is on your account now.' : b.refunded ? 'You got {n} back.' : 'You get {n} back. Call the boat.', { n: bothWord(b.refund, b.refundUsd) })) : ''}</div>${planCancelled(data)}${planParts(data)}` : ''}
    ${live && !b.paid && g && mine && agentCollects(data) ? agentCollects(data) : live && !b.paid && g && !mine && g.collect ? g.guestPaid ? `<div class="fl-card"><b class="week-name">${esc(tf('{name} has your payment', { name: g.name }))}</b><p class="sub" style="margin:4px 0 0;">${esc(tf('Your ticket shows here as soon as {name} has paid the boat.', { name: g.name }))}</p></div>` : toPay(b, { data, seats, many, known, ask, copyRow }) : live && !b.paid && g && !mine ? `<div class="fl-card"><b class="week-name">${esc(tf('{name} has not paid for these seats yet', { name: g.name }))}</b><p class="sub" style="margin:4px 0 0;">${t('Your ticket shows here as soon as it is paid.')}</p></div>` : live && !b.paid ? (mine && g.guestPaid ? `<p class="slip-ok">${fleetPill('delivered', t('The guest has paid you'))}</p>${sfGroup(t('Now pay the boat'))}` : '') + toPay(b, { data, seats, many, known, ask, copyRow }) : ''}
    ${b.boards && !off && x.status !== 'done' && !b.people.every(p => p.boarded) ? `<div class="fl-card ticket-code board-code">${qrPicture('SEAFARE:' + b.code)}<b>${esc(spaced(b.code))}</b><small>${t('You can also board first and pay later. Show this when you board.')}</small></div>` : ''}
    ${mine && !hired ? agentSums(data) : ''}${hired ? hireUnder(data) : live && !b.paid && data.rules ? ruleBox(data.rules) : ''}
    ${hired || (live && !b.paid && data.signIn) ? '' : sfGroup(t('Passengers')) + people}
    ${contact}<div class="fl-stack">${live && !b.paid && !(hired && hired.got) && !b.hasSlip && !data.signIn && !b.people.some(p => p.boarded) && (!g || mine) ? sfBtn(t('Cancel the booking'), arDo('cancel', `${b.code}${g && (g.guestSlip || g.guestPaid) ? '|guest' : ''}`), 'btn-danger') : ''}</div>`;
}
// Why a slip was not taken. Nothing of it was uploaded.
function slipRefusal(wrong, why = 'It was not uploaded, because it does not match this booking.'){
  const title = `<b>${t('This slip was not accepted')}</b>`;
  if(typeof wrong === 'string') return `<div class="slip-no" role="alert">${title}<p>${esc(wrong)}</p></div>`;
  return `<div class="slip-no" role="alert">${title}<p>${t(why)}</p>${wrong.map(x => `<div class="slip-row${x.ok ? ' ok' : ''}"><i aria-hidden="true">${x.ok ? '\u2713' : '\u2715'}</i><div><b>${esc(t(x.name))}</b>${x.ok ? `<span>${t('Matches')}</span>` : `${x.seen ? `<span>${esc(tf('On your slip: {n}', { n: x.seen }))}</span>` : `<span>${t('Not found on your slip')}</span>`}<span>${esc(tf('It must be: {n}', { n: x.must }))}</span>`}</div></div>`).join('')}</div>`;
}
// Not paid yet: the total and a button; then the account and the slip; then waiting for the boat.
function toPay(b, { data, seats, many, known, ask, copyRow }){
  // Who gets the money and looks at the slip: the boat, or the agent of the guest.
  const to = data.agent && !data.agent.mine ? data.agent : null;
  const h = data.hire, total = `<div class="fl-card pay-total"><span>${h ? esc(h.got ? t('Left to pay') : h.deposit ? tf('Deposit to pay, {n}%', { n: h.pct }) : t('To pay')) : t('To pay')}</span><b>${esc(bothWord(b.total, b.totalUsd))}</b><span>${esc(h ? many : `${many}: ${seats}`)}</span></div>`;
  const wrong = b.slipRefused ? `<div class="fl-stop"><b>${to ? esc(tf('{name} did not accept the slip', { name: to.name })) : t('The boat did not accept the slip')}</b>${t('Check the payment and send a photo of the right slip.')}</div>` : '';
  const before = b.keepUntil ? `<div class="fl-stop"><b>${esc(tf('Pay before: {time}', { time: fleetWhen(b.keepUntil) }))}</b>${t('Send the money by bank transfer, then send a photo of the slip here.')}</div>` : '';
  if(b.hasSlip) return `<div class="fl-card"><b class="week-name">${to ? esc(tf('Thank you. {name} is checking your payment.', { name: to.name })) : t('Thank you. The boat is checking your payment.')}</b><p class="sub" style="margin:4px 0 0;">${to ? t('Your ticket shows here after that.') : t('Your ticket shows here as soon as the boat approves it.')}</p></div>${total}`;
  if(data.signIn || (b.byBoat && !to && paying.code !== b.code)) return `${wrong}${total}${sfBtn(t('Proceed to payment'), `${arDo('proceed', b.code)} style="width:100%;margin-bottom:12px;"`, 'btn-primary btn-lg')}`;
  return `${wrong || before}${total}
    ${known.length ? sfGroup(t('Pay to this account')) + sfList([data.bank.name ? copyRow('Account name', data.bank.name) : '', ...known.flatMap(([n, account, label, amount]) => [copyRow(label, account), copyRow(amount, String(n))]), copyRow('Remark (optional)', b.code)].filter(Boolean)) : ''}
    ${ask ? `<p class="sub">${esc(`${tf('To pay: {n}.', { n: ask })} ${to ? tf('Call {name} to ask where to pay.', { name: to.name }) : t('Call the boat to ask where to pay.')}`)}</p>` : ''}
    ${sfGroup(t('Payment slip'))}<div class="fl-card"><input type="file" accept="image/*" id="slip-file" ${arDo('slipfile')} style="display:none;">
      ${paying.busy ? `<p class="sub" role="status" style="margin:0;">${t('Checking the amount and account number\u2026')}</p>`
        : paying.photo ? `<img class="fl-photo" src="${paying.photo}" alt="${t('Payment slip')}">${known.length ? `<p class="slip-ok">${fleetPill('delivered', t('Amount and account match'))}</p>` : ''}<div class="fl-stack">${sfBtn(t('Send the slip'), arDo('sendslip', b.code), 'btn-primary btn-lg')}${sfBtn(t('Choose another photo'), arDo('pickslip'))}</div>`
        : paying.wrong ? `${slipRefusal(paying.wrong)}${sfBtn(t('Choose another photo'), `${arDo('pickslip')} style="width:100%;"`, 'btn-primary btn-lg')}`
        : `<p class="sub" style="margin:0 0 12px;">${t('After you have paid, add a photo or screenshot of the bank transfer. The amount and account number must match.')}</p>${sfBtn(t('Add the payment slip'), `${arDo('pickslip')} style="width:100%;"`, 'btn-primary btn-lg')}`}</div>`;
}
// While the boat checks the payment, the ticket comes by itself.
setInterval(async () => {
  if(!passenger.isOpen() || passenger.view !== 'ticket' || passenger.form || document.hidden) return;
  const now = passenger.get(passenger.paths()[0]);
  if(now && now.change && now.change.hasSlip){ await passenger.refresh(); return; }
  if(now && now.ticket && (now.ticket.hasSlip || (now.agent && now.agent.collect && now.agent.mine)) && !paying.busy && !paying.photo && !now.ticket.paid && now.ticket.status !== 'cancelled') { await passenger.refresh(); if(passenger.view === 'ticket' && passenger.get(passenger.paths()[0])?.ticket?.paid){ passenger.clear(); passenger.draw(); } }
}, 10000);
