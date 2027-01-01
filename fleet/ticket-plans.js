// When plans change (ticket-changes.js on the server). For the boat: what
// happened to a trip nobody marked as left, giving money back, and the page
// with the ticket rules. For the customer: another trip, or the money back.

/* ---------------- The rules, in words ---------------- */
// Shown before paying, on the ticket and in the settings.
function ruleRows(r){
  const back = pct => r.refunds && pct ? pct === 100 ? t('full refund') : tf('{n}% refund', { n: pct }) : t('no refund'), change = r.changes ? t('another trip free, one time') : t('no other trip');
  const line = pct => `${change}, ${back(pct)}`, cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  return [[tf('More than {n} hours before', { n: r.early }), cap(line(r.pctEarly))], [tf('{a} to {b} hours before', { a: r.early, b: r.late }), cap(line(r.pctLate))],
    [tf(r.late === 1 ? 'Less than 1 hour, or you don\u2019t come' : 'Less than {n} hours, or you don\u2019t come', { n: r.late }), t('No other trip, no refund')],
    ...(r.refunds && (r.charge || r.chargeUsd) ? [[t('Refund charge, each person'), chargeWords(r)]] : [])];
}
const ruleTable = r => `<div class="rule-list">${ruleRows(r).map(([a, b]) => `<div><b>${esc(a)}</b><span>${esc(b)}</span></div>`).join('')}</div><p class="fl-hint" style="margin:8px 0 0;">${t('If the boat cancels the trip or changes its time, you choose another trip for free or get a full refund, without any charge.')}</p>`;
const ruleBox = (r, open) => r ? `<details class="sf-details rule-box" ${open ? 'open' : ''}><summary>${t('If your plans change')}</summary>${ruleTable(r)}</details>` : '';

/* ---------------- The customer ---------------- */
const plan2 = { seats: [], day: '', trip: '', who: null }; // the other trip being chosen, and who goes on it (ids; null: not looked at yet)
const planSource = (view, arg) => {
  if(view === 'other') return openPath(`/tickets/${arg}/trips?list=1${plan2.day ? `&day=${plan2.day}` : ''}`);
  if(view === 'otherseats'){ const [code, id] = arg.split('|'); return openPath(`/tickets/${code}/trips/${id}`); }
  return null;
};
// What to pay for now: the ticket, or the difference for another trip.
const dueNow = data => data.change ? { ...data, ticket: { ...data.ticket, total: data.change.extra, totalUsd: data.change.extraUsd } } : data;
const backWords = may => bothWord(may.refund, may.refundUsd);
function planButtons(data){
  const { may, ticket: b } = data, some = may.refund + may.refundUsd > 0;
  if(may.signIn) return sfBtn(t('Sign in to choose'), `${arDo('plansign', b.code)} style="width:100%;"`, may.fault ? 'btn-primary btn-lg' : 'btn-ghost');
  return `<div class="fl-stack">${may.change ? sfBtn(t('Go on another trip'), arDo('plan', b.code), may.fault ? 'btn-primary btn-lg' : 'btn-ghost') : ''}${some ? sfBtn(tf('Request a refund: {n}', { n: backWords(may) }), arDo('moneyback', b.code)) : ''}</div>`;
}
// Above the ticket: something the customer should know or decide first.
function planTop(data, many){
  const { may, change: c, ticket: b, trip: x } = data;
  if(!may) return data.late && b.status !== 'cancelled' ? lateNote() : '';
  if(c){
    const way = `${dayName(c.day)}, ${c.leaves}, ${c.boatName}`, seats = c.seats.join(', ');
    const known = [[c.extra, data.bank.number, 'Account number', 'Amount, MVR'], [c.extraUsd, data.bank.usd, 'USD account number', 'Amount, USD']].filter(y => y[0]);
    const copyRow = (label, v) => `<button type="button" class="fl-line" ${arDo('copy', v)}><div><small>${t(label)}</small><b>${esc(v)}</b></div><span class="end">${t('Copy')}</span></button>`;
    return `<div class="fl-card plan-card"><b class="week-name">${t(c.hasSlip ? 'You asked for another trip' : 'Pay the difference to change')}</b><p class="sub" style="margin:4px 0 0;">${esc(way)}<br>${esc(c.hasSlip ? tf('The boat is checking your payment of {n}. Until it approves it, the ticket below is yours.', { n: bothWord(c.extra, c.extraUsd) }) : t('Until it is paid, the ticket below stays yours.'))}</p></div>
      ${c.off ? `<div class="fl-stop"><b>${t('That trip does not go any more')}</b>${t('The boat gives the difference back. Your ticket stays as it is.')}</div>` : may.signIn ? planButtons(data) : c.hasSlip ? '' : toPay({ ...b, total: c.extra, totalUsd: c.extraUsd, hasSlip: c.hasSlip, slipRefused: c.refused, keepUntil: c.keepUntil, byBoat: false }, { data: { ...data, signIn: false, rules: null }, seats, many, known: known.filter(y => y[1]), ask: known.filter(y => !y[1]).map(y => y[3] === 'Amount, USD' ? usdWord(y[0]) : fmtMoney(y[0])).join(' + '), copyRow })}
      ${c.hasSlip || may.signIn ? '' : sfBtn(t('Keep my old trip'), `${arDo('plandrop', b.code)} style="width:100%;margin-bottom:14px;"`)}`;
  }
  if(may.unpaid && data.movedFrom) return `<div class="fl-card plan-card"><b class="week-name">${t('The boat changed the time')}</b><p class="sub" style="margin:4px 0 ${may.change ? 12 : 0}px;">${esc(tf('Before: {a}. Now: {b}.', { a: `${dayName(data.movedFrom.day)}, ${data.movedFrom.leaves}`, b: `${dayName(x.day)}, ${x.leaves}` }))} ${t(b.hasSlip ? 'Your booking goes along. Once the boat has approved your payment you can also choose another trip or a refund.' : may.change ? 'Your booking goes along. If it doesn\u2019t suit you, choose another trip at the same price, or cancel the booking below.' : 'Your booking goes along. If it doesn\u2019t suit you, cancel it below.')}</p>${may.change ? planButtons(data) : ''}</div>`;
  if(may.fault === 'moved' && b.status !== 'cancelled') return `<div class="fl-card plan-card"><b class="week-name">${t('The boat changed the time')}</b><p class="sub" style="margin:4px 0 12px;">${esc(tf('Before: {a}. Now: {b}.', { a: `${dayName(data.movedFrom.day)}, ${data.movedFrom.leaves}`, b: `${dayName(x.day)}, ${x.leaves}` }))} ${t('Your ticket goes along, so you don\u2019t have to do anything. If it doesn\u2019t suit you:')}</p>${planButtons(data)}</div>`;
  return data.late && b.status !== 'cancelled' ? lateNote() : '';
}
const lateNote = () => `<div class="fl-stop"><b>${t('We are asking the boat about this trip')}</b>${t('It was not marked as left. If the boat doesn\u2019t answer within 24 hours, the trip counts as cancelled and paid tickets get a refund.')}</div>`;
// Under a paid ticket: the rules, and what can still be done with it.
function planUnder(data){
  const { may, ticket: b, trip: x } = data;
  if(!may || !data.rules || x.status !== 'open' || may.fault || data.change) return '';
  const can = may.change || may.refund + may.refundUsd > 0;
  return `<details class="sf-details rule-box"><summary>${t('If your plans change')}</summary>${ruleTable(data.rules)}${can ? `<div style="margin-top:12px;">${planButtons(data)}</div>` : `<p class="fl-hint" style="margin:8px 0 0;">${t('This ticket can\u2019t be changed any more. If something happened, call the boat.')}</p>`}</details>`;
}
// A cancelled ticket with money in it: choose, wait for the money, or got it.
function planCancelled(data){
  const { may, back, ticket: b } = data, n = bothWord(b.refund, b.refundUsd);
  if(!back) return may && may.unpaid && may.change ? `<div class="fl-card plan-card"><b class="week-name">${t('Do you still want to go?')}</b><p class="sub" style="margin:4px 0 12px;">${esc(tf('Choose another trip at the same price: {n}. You pay after you have chosen.', { n: bothWord(b.total, b.totalUsd) }))}</p>${planButtons(data)}</div>` : '';
  if(b.refunded) return `<div class="fl-card plan-card"><b class="week-name">${esc(tf('You got {n} back', { n }))}</b>${back.slip && !may.signIn ? `<div id="slip-box" style="margin-top:10px;">${sfBtn(t('See the transfer slip'), `${arDo('backslip', b.code)} style="width:100%;"`)}</div>` : ''}</div>`;
  if(back.asked) return `<div class="fl-card plan-card"><b class="week-name">${esc(tf('{n} is on its way', { n }))}</b><p class="sub" style="margin:4px 0 0;">${t('The boat transfers it to your account and adds the slip. You see it here.')}</p>${back.to ? `${sfSums([[t('Account name'), back.to.name], back.to.number ? [t('Account number'), back.to.number] : null, back.to.usd ? [t('USD account number'), back.to.usd] : null])}${sfBtn(t('Correct the account'), `${arDo('moneyback', b.code)} style="width:100%;"`)}` : ''}</div>`;
  return `<div class="fl-card plan-card"><b class="week-name">${t(may.change ? 'What would you like?' : 'Your money goes back')}</b><p class="sub" style="margin:4px 0 12px;">${esc(may.change ? tf('Go on another trip for free, or get {n} back.', { n }) : tf('You get {n} back. Write the account to send it to.', { n }))}</p>
    ${may.signIn ? planButtons(data) : `<div class="fl-stack">${may.change ? sfBtn(t('Go on another trip'), arDo('plan', b.code), 'btn-primary btn-lg') : ''}${sfBtn(tf('Request a refund: {n}', { n }), arDo('moneyback', b.code), may.change ? 'btn-ghost' : 'btn-primary btn-lg')}</div>`}</div>`;
}
function otherTrips(data, code){
  const i = data.days.indexOf(data.day), to = d => d ? arDo('planday', d) : 'disabled';
  const more = x => x.extra || x.extraUsd ? tf('{n} more', { n: bothWord(x.extra, x.extraUsd) }) : t(data.unpaid ? 'Same price' : data.free ? 'Free' : 'No extra cost');
  const few = x => x.left > 0 && x.left < data.seats && data.split;
  const card = x => { const off = (x.left < data.seats && !few(x)) || (data.agent && x.extra + x.extraUsd > 0); return `<button type="button" class="fl-card fl-tap trip-shade" ${off ? 'disabled' : arDo('plantrip', `${code}|${x.id}`)}><div class="fl-top"><b class="trip-time">${x.leaves}</b><div><b>${esc(x.boatName)}</b><small>${esc(x.left >= data.seats && off ? t('Costs more. Call the boat.') : few(x) ? tf('Room for {n} of your {m}', { n: x.left, m: data.seats }) : more(x))}</small></div>${x.left ? fleetPill(x.left >= data.seats ? 'delivered' : 'pending', countOf(x.left, '1 seat left', '{n} seats left')) : fleetPill('bad', t('Full'))}</div></button>`; };
  return `${sfBack(arGo('ticket', code), t('My ticket'))}<h2>${t('Go on another trip')}</h2><p class="sub">${esc(`${sfWay([data.from, data.to])}, ${countOf(data.seats, '1 seat', '{n} seats')}`)}</p>
    ${data.split ? `<p class="fl-hint" style="margin:0 0 12px;">${t('Go all together, or some on one trip and the others on another. Everybody has a paid ticket.')}</p>` : ''}
    ${data.day ? `${sfStepper(esc(dayName(data.day)), to(data.days[i - 1]), to(data.days[i + 1]), { day: data.day, act: 'planday', min: data.days[0] })}${data.trips.map((x, n) => `${n && x.day !== data.trips[n - 1].day ? sfGroup(dayName(x.day)) : ''}${card(x)}`).join('')}${data.next ? sfBtn(t('Show later trips'), `${arDo('planday', data.next)} style="width:100%;"`) : ''}` : sfEmpty(t('No other trip goes this way in the next 30 days.'))}`;
}
function otherSeats(data, arg){
  const x = data.trip, taken = new Set(x.taken), code = arg.split('|')[0], some = data.people || [];
  // Who goes: everybody, or as many as there is room for.
  if(some.length && plan2.who === null) plan2.who = some.slice(0, planRoom(data)).map(p => p.id);
  const goes = planGoes(data), left = () => goes - plan2.seats.length, part = some.length && goes < data.seats, rest = data.seats - goes;
  plan2.seats = plan2.seats.filter(n => !taken.has(n)).slice(0, goes);
  const { extra, extraUsd } = planCost(data), cost = extra || extraUsd;
  const row = p => { const on = plan2.who.includes(p.id); return `<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${on}" ${arDo('planwho', p.id)}><div><b>${esc(p.name)}</b><small>${esc(tf('Seat {n} before', { n: p.seat }))}</small></div><i></i></button>`; };
  return `${sfBack(arGo('other', code), t('Back'))}<h2>${t('Pick your new seats')}</h2><p>${esc(`${sfWay([x.stops[x.from], x.stops[x.to]])}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}`)}</p>
    ${some.length ? `<details class="sf-details plan-who" ${part || plan2.open ? 'open' : ''}><summary>${esc(tf('Who goes on this trip? {n} of {m}', { n: goes, m: data.seats }))}</summary>${sfList(some.map(row))}<p class="fl-hint" style="margin:0 0 14px;">${t(data.waits ? 'The others can choose another trip after this, or a refund.' : 'The others keep their seats on the old trip.')}</p></details>` : ''}
    <div class="fl-card">${pickMap(x.layout, taken, plan2.seats, 'planpick')}${seatWords('Yours')}</div>
    <p class="fl-hint" style="margin:0 0 12px;">${esc(cost ? tf('This trip costs {n} more. You pay that first, and keep your old ticket until the boat has approved it.', { n: bothWord(extra, extraUsd) }) : t(data.unpaid ? 'The price stays the same. You pay after this.' : data.waits ? 'It costs nothing extra.' : 'It costs nothing extra. Your old seats go back on sale.'))}</p>
    ${sfBtn(!goes ? t('Choose who goes') : left() ? tf('Pick {n} more', { n: left() }) : cost ? t('Continue to payment') : part ? tf('{n} of {m} go on this trip', { n: goes, m: data.seats }) : t('Go on this trip'), `${arDo('plansave', arg)} ${left() || !goes ? 'disabled' : ''}`, 'btn-primary btn-lg')}`;
}
const planRoom = data => data.trip.left;
const planGoes = data => data.people ? (plan2.who || []).length : data.seats;
// What it costs more for those who go. The server looks again.
function planCost(data){
  if(!data.people || planGoes(data) === data.seats) return data;
  const of = usd => { const list = data.people.filter(p => p.usd === usd && plan2.who.includes(p.id)), sum = k => list.reduce((n, p) => n + p[k], 0); return data.free ? 0 : Math.max(0, Math.round((sum('fare') - sum('paid')) * 100) / 100); };
  return { extra: of(false), extraUsd: of(true) };
}
// The other tickets of a group that went on over several trips.
const planParts = data => !data.parts ? '' : sfGroup(t('Tickets of your group')) + sfList(data.parts.map(p => sfLine(`${dayName(p.day)}, ${p.leaves}`, `${countOf(p.seats, '1 seat', '{n} seats')}, ${p.boatName}`, p.status === 'cancelled' ? fleetPill('bad', t('Cancelled')) : '', arGo('ticket', p.code))));
const planNow = () => passenger.get(passenger.paths()[0]);
const planDo = {
  plansign: code => { paying.code = code; paying.plan = true; keepCustomer(null); passenger.go('signin', code); },
  plan: code => { Object.assign(plan2, { seats: [], day: '', trip: '', who: null, open: false }); passenger.stale(); passenger.go('other', code); },
  planday: d => { if(d){ const all = planNow()?.days || []; plan2.day = all.includes(d) ? d : all.find(x => x > d) || all[all.length - 1] || ''; passenger.draw(); } },
  plantrip: arg => { Object.assign(plan2, { seats: [], who: null, open: false }); passenger.go('otherseats', arg); },
  planwho: id => {
    const data = planNow(), on = plan2.who.includes(id);
    if(!on && plan2.who.length >= planRoom(data)){ showToast(tf('This trip has room for {n}.', { n: planRoom(data) })); return; }
    plan2.open = true; plan2.who = on ? plan2.who.filter(x => x !== id) : [...plan2.who, id]; passenger.draw();
  },
  planpick: n => { const most = planGoes(planNow()); if(!most) return; plan2.seats = plan2.seats.includes(n) ? plan2.seats.filter(x => x !== n) : [...plan2.seats, n].slice(-most); passenger.draw(); },
  plansave: async (arg, b) => {
    const [code, tripId] = arg.split('|'), data = planNow(), x = data.trip, goes = planGoes(data), rest = data.seats - goes, { extra, extraUsd } = planCost(data), cost = extra || extraUsd;
    if(!cost && !(await passenger.ask('Go on this trip?', `${sfWay([x.stops[x.from], x.stops[x.to]])}\n${dayName(x.day)}, ${x.leaves}, ${x.boatName}\n${tf('Seat {n}', { n: plan2.seats.join(', ') })}${rest ? `\n\n${tf(goes === 1 ? '1 of you goes on this trip.' : '{n} of you go on this trip.', { n: goes })} ${t(data.waits ? 'The others choose after this.' : 'The others stay on the old trip.')}` : ''}`, rest ? 'Yes, make their ticket' : data.unpaid ? 'Yes, change my booking' : 'Yes, change my ticket'))) return;
    const r = await passenger.send('POST', openPath(`/tickets/${code}/move`), { tripId, seats: plan2.seats, ...(rest && { people: data.people.filter(p => plan2.who.includes(p.id)).map(p => p.id) }) }, { button: b, say: cost ? 'Seats kept for you' : rest ? 'Their ticket is ready' : data.unpaid ? 'Your booking is changed' : 'Your ticket is changed' });
    plan2.seats = [];
    if(!r){ plan2.who = null; passenger.draw(); return; }
    noSlip(); passenger.stale();
    // Those who are left still have to choose.
    const next = rest && data.waits ? await askChoice(t(goes === 1 ? 'The ticket for 1 person is ready' : tf('The ticket for {n} people is ready', { n: goes })), tf(rest === 1 ? '1 of you still needs another trip or a refund.' : '{n} of you still need another trip or a refund.', { n: rest }), [{ label: t('Choose for the others'), value: 'rest', main: true }, { label: t('See the new ticket'), value: 'new' }], undefined, t('Later')) : 'new';
    if(next === 'rest') planDo.plan(code); else passenger.go('ticket', next && r.code || code);
  },
  plandrop: async (code, b) => { if(await passenger.ask('Keep your old trip?', t('The seats on the other trip go back on sale.'), 'Yes, keep my old trip', 'No')) { noSlip(); passenger.act('POST', openPath(`/tickets/${code}/change/drop`), {}, { button: b, say: 'You keep your old trip' }); } },
  backslip: (code, b) => showPhotoIn(document.getElementById('slip-box'), openPath(`/tickets/${code}/refundslip`), b),
  moneyback: async (code, b) => {
    const data = planNow(), { ticket: x, may, back } = data, gone = x.status === 'cancelled', mvr = gone ? x.refund : may.refund, usd = gone ? x.refundUsd : may.refundUsd, to = (back && back.to) || {}, n = bothWord(mvr, usd);
    if(data.agent){
      if(await passenger.ask('Cancel this ticket?', `${tf('{n} goes to your account with the boat.', { n })} ${t(data.hire ? 'The boat is free again.' : 'The seats go back on sale.')}`, 'Yes, cancel the ticket', 'No, keep the ticket')) passenger.act('POST', openPath(`/tickets/${code}/refund`), { pct: may.pct }, { button: b, say: 'Ticket cancelled' });
      return;
    }
    passenger.openForm({
      title: 'Request a refund', sub: gone ? tf('You get {n}.', { n }) : `${tf('You get {n}.', { n })}${may.pct < 100 ? ` ${data.hire ? t('The boat keeps the deposit.') : tf('That is {n}% of what you paid.', { n: may.pct })}` : ''}${!may.fault && !data.hire && data.rules && (mvr && data.rules.charge || usd && data.rules.chargeUsd) ? ` ${t('The refund charge is taken off already.')}` : ''} ${t(data.hire ? 'The hire is cancelled at once.' : 'Your ticket is cancelled at once and the seats go back on sale.')}`, save: gone ? 'Send my account' : data.hire ? 'Cancel the hire and send my account' : 'Cancel my ticket and send my account',
      fields: [{ id: 'name', label: 'Name on the account', type: 'text', value: to.name || customerNow()?.name || '' }, mvr ? { id: 'number', label: 'Account number', type: 'text', max: 40, value: to.number || '' } : null, usd ? { id: 'usd', label: 'USD account number', type: 'text', max: 40, value: to.usd || '' } : null,
        { id: 'told', type: 'html', html: `<p class="fl-hint">${t('Look at the number twice. The boat sends the money there.')}</p>` }],
      check: v => !v.name ? 'Enter the name on the account.' : (mvr && !/\d{5}/.test(v.number.replace(/\s/g, ''))) || (usd && !/\d{5}/.test(v.usd.replace(/\s/g, ''))) ? 'Check the account number.' : '',
      submit: v => sfSend('POST', openPath(`/tickets/${code}/refund`), { ...v, pct: may.pct }),
      done: () => { showToast(t('Sent to the boat')); passenger.closeForm(); passenger.refresh(); },
    });
  },
};

/* ---------------- The boat ---------------- */
// A trip nobody marked as left: the owner and the managers say what happened.
const whatHappened = (x, id) => `<div class="fl-card plan-card what-happened"><b class="week-name">${t('What happened to this trip?')}</b><p class="sub" style="margin:4px 0 12px;">${esc(tf('It was not marked as left from {place}.', { place: x.stops[0] }))} ${t('Without an answer it counts as cancelled after 24 hours, and paid tickets get a refund.')}</p>
  <div class="fl-stack">${sfBtn(t('The boat did leave'), arDo('sailed', id))}${sfBtn(t('It goes at a new time'), arDo('time', id))}${sfBtn(t('It was cancelled'), arDo('canceltrip', id))}</div></div>`;
const lateLines = data => (data.late || []).length ? sfGroup(t('What happened to these trips?')) + sfList(data.late.map(x => sfLine(sfWay(x.stops), [`${dayName(x.day)}, ${x.leaves}`, x.boatName, x.bookings ? countOf(x.bookings, '1 booking', '{n} bookings') : ''].filter(Boolean).join(', '), fleetPill('bad', t('Answer')), arGo('trip', x.id)))) : '';
// The customer wants another trip that costs more: is the difference there?
function changeCard(b){
  const c = b.change;
  return !c ? '' : `<div class="fl-card plan-card"><b class="week-name">${t('Wants to go on another trip')}</b><p class="sub" style="margin:4px 0 0;">${esc(`${sfWay([c.stops[c.from], c.stops[c.to]])}, ${dayName(c.day)}, ${c.leaves}, ${c.boatName}. ${tf('Seat {n}', { n: c.seats.join(', ') })}.`)}</p>
    ${sfSums([[t('Pays the difference'), bothWord(c.extra, c.extraUsd), 'sum']])}${c.off ? `<p class="fl-hint" style="margin:0 0 10px;">${t('That trip does not go any more. Give the difference back to the customer, then tap \u201cNot right\u201d.')}</p>` : c.hasSlip ? '' : `<p class="fl-hint" style="margin:0 0 10px;">${esc(tf('No slip yet. The seats are kept until {time}.', { time: fleetWhen(c.keepUntil) }))}</p>`}
    ${c.hasSlip ? `<div id="change-box">${sfBtn(t('See the payment slip'), `${arDo('changeslip', b.id)} style="width:100%;margin-bottom:10px;"`)}</div>` : ''}<div class="fl-pair" style="margin:0;">${c.off ? '' : sfBtn(t('Approve'), arDo('changeyes', b.id), 'btn-primary')}${sfBtn(t(c.hasSlip ? 'Not right' : 'Stop the change'), arDo('changeno', b.id))}</div></div>`;
}
// Money that was given back: on the Speedboat booking page under the trips of the
// day it was for, and everything on a page of its own.
const refundedList = list => sfList(list.map(b => sfLine(b.name, `${bothWord(b.refund, b.refundUsd)}, ${fleetWhen(b.at)}`, fleetPill('delivered', t('Refunded')), arGo('ticket', `${b.trip_id}|${b.id}`))));
function refundedLines(r){
  if(!r || !r.last.length) return '';
  const more = r.n > r.last.length;
  return sfGroup(t('Refunded')) + refundedList(r.last) + (more ? sfList([sfLine(t('All refunded tickets'), countOf(r.n, '1 ticket', '{n} tickets'), '', arGo('refunded'))]) : '');
}
function refundedScreen(data){
  const list = data.bookings, sum = k => list.reduce((n, b) => n + b[k], 0);
  return `${sfBack(arGo(''), t('Speedboat booking'))}<h2>${t('Refunded')}</h2>
    ${list.length ? sfSums([[t('Given back'), bothWord(sum('refund'), sum('refundUsd'))]]) + refundedList(list) : sfEmpty(t('No money was given back yet.'))}`;
}
// Money that has to go back: where to, or that the customer still chooses.
function refundCard(b, data){
  if(b.status === 'cancelled' && b.canChoose){
    drawTicketPicture(b, data);
    return sendLinkCard('Not paid, the customer can choose', 'Nothing has to go back. They can go on another trip at the same price, on their booking. Send them the link:');
  }
  if(b.status !== 'cancelled' || b.agent || !(b.refund + b.refundUsd > 0)) return '';
  const copy = (label, v) => `<button type="button" class="fl-line" ${arDo('copy', v)}><div><small>${t(label)}</small><b>${esc(v)}</b></div><span class="end">${t('Copy')}</span></button>`, to = b.refundTo;
  if(b.refundedAt) return '';
  const unchecked = !b.paidAt && b.hasSlip ? `<div class="fl-stop"><b>${t('The payment was never checked')}</b>${t('The customer sent a slip, but nobody approved it. Look at it before you give money back.')}</div>` : '';
  if(to) return `${unchecked}${sfGroup(t('Send the money to'))}${sfList([copy('Account name', to.name), to.number ? copy('Account number', to.number) : '', to.usd ? copy('USD account number', to.usd) : '', b.refund ? copy('Amount, MVR', String(b.refund)) : '', b.refundUsd ? copy('Amount, USD', String(b.refundUsd)) : ''].filter(Boolean))}${b.abroad ? `<div class="fl-stop"><b>${t('Call the customer before you pay')}</b>${t('Their number is from abroad, so we couldn\u2019t check who wrote this account.')}</div>` : ''}`;
  drawTicketPicture(b, data);
  return unchecked + (b.hire && b.ended === 'trip' ? sendLinkCard('The customer chooses', 'A new date, or a refund. They ask for it on their page. Send them the link:') : b.ended === 'trip' ? sendLinkCard('The customer chooses', 'Another trip for free, or a refund. They do it on their ticket. Send them the link:') : sendLinkCard('No account yet', 'The customer writes the bank account on their ticket. Send them the link:'));
}
const sendLinkCard = (title, words) => `<div class="fl-card send-card"><b class="week-name">${t(title)}</b><p class="sub" style="margin:2px 0 12px;">${t(words)}</p>
    <div class="fl-pair" style="margin-bottom:10px;"><button type="button" class="btn btn-app" ${arDo('whatsapp')}>${appIcon('whatsapp')}WhatsApp</button><button type="button" class="btn btn-app" ${arDo('viber')}>${appIcon('viber')}Viber</button></div><div class="fl-pair" style="margin:0;">${sfBtn(t('Save as image'), arDo('picture'))}${sfBtn(t('Another way'), arDo('share'))}</div></div>`;
// The message with the link of a cancelled ticket.
const cancelledWords = (b, x) => [`${t(b.ended === 'trip' ? 'The boat cancelled your trip' : 'Your ticket is cancelled')}: ${bookedWords(x, b)}, ${dayName(x.day)}, ${x.boatName}`,
  `${b.canChoose ? t('You have nothing to pay. Choose another trip at the same price:') : b.ended === 'trip' ? tf(b.hire ? 'Ask for a new date, or get {n} back:' : 'Choose another trip for free, or get {n} back:', { n: bothWord(b.refund, b.refundUsd) }) : tf('Write the account for your {n}:', { n: bothWord(b.refund, b.refundUsd) })} ${pageLink('t/' + b.code)}`].join('\n');
const changeDo = {
  copy: v => copyText(v),
  sailed: async (id, b) => {
    const x = booking.get(tripPath(id)).trip;
    if(await booking.ask('Did the boat leave?', `${sfWay(x.stops)}\n${dayName(x.day)}, ${x.leaves}, ${x.boatName}\n\n${t('The trip is marked as finished. Tickets count as used, and no money goes back.')}`, 'Yes, it did leave')){ fleet.loadedAt = 0; booking.act('POST', `${tripPath(id)}/sailed`, {}, { button: b, say: 'Marked as finished' }); }
  },
  changeslip: (id, b) => showPhotoIn(document.getElementById('change-box'), speedPath(`/bookings/${id}/changeslip`), b),
  changeyes: async (id, b) => {
    const x = openTicket().b.change;
    if(!(await booking.ask(x.hasSlip ? 'Has the money arrived in the bank?' : 'Did you get the money?', bothWord(x.extra, x.extraUsd), 'Yes, change the ticket'))) return;
    const r = await booking.send('POST', speedPath(`/bookings/${id}/change`), { ok: true }, { button: b, say: 'Ticket changed' });
    if(r) booking.go('ticket', `${r.tripId}|${id}`); else booking.draw();
  },
  changeno: async (id, b) => { const x = openTicket().b.change; if(await booking.ask(x.hasSlip ? 'Is the payment not right?' : 'Stop the change?', t(x.hasSlip && !x.off ? 'The customer is told and can send another slip. They keep their old ticket.' : 'The customer keeps their old ticket.'), 'Yes', 'No')) booking.act('POST', speedPath(`/bookings/${id}/change`), { ok: false }, { button: b, say: 'The customer is told' }); },
  refunded: id => {
    const b = openTicket().b;
    booking.openForm({ title: 'Refund', sub: `${b.name}, ${bothWord(b.refund, b.refundUsd)}`, save: 'Refunded', fields: [{ id: 'photo', label: 'Add the transfer slip', type: 'photo' }, { id: 'told', type: 'html', html: `<p class="fl-hint">${t('The customer sees the slip on their ticket. Without a slip, only that you refunded it.')}</p>` }],
      submit: v => sfSend('POST', speedPath(`/bookings/${id}/refunded`), { photo: v.photo || undefined }, true), done: () => { showToast(t('Saved')); booking.closeForm(); booking.refresh(); } });
  },
};

/* ---------------- Settings, Fleet, Ticket rules ---------------- */
const rulesPath = () => `/api/speed/${CURRENT_BOAT_ID}`;
async function saveRule(change, button){
  const now = ruleSettings.get(ruleSettings.paths()[0]).ticketRules;
  await ruleSettings.act('PUT', `${rulesPath()}/rules`, { ...now, ...change }, { button });
  booking.stale();
}
const ruleSettings = createArea({
  tab: 'settings',
  root: () => document.getElementById('settings-body') || document.createElement('div'),
  isOpen: () => state.entryMode === 'internal' && state.tab === 'settings' && state.settingsTab === 'ticketrules',
  source: rulesPath,
  screens: { '': ruleScreen },
  on: {
    rulechanges: (v, b) => saveRule({ changes: v === 'on' }, b), rulerefunds: (v, b) => saveRule({ refunds: v === 'on' }, b),
    ruleearly: v => saveRule({ early: +v }), rulelate: v => saveRule({ late: +v }), pctearly: v => saveRule({ pctEarly: +v }), pctlate: v => saveRule({ pctLate: +v }),
    rulecharge: chargeForm, ruleuncancel: (v, b) => saveRule({ unpaidCancel: v === 'on' }, b), ruleunmoved: (v, b) => saveRule({ unpaidMoved: v === 'on' }, b),
  },
});
// What is kept for each person when the customer cancels.
const chargeWords = r => [r.charge ? tf('{n} for locals', { n: fmtMoney(r.charge) }) : '', r.chargeUsd ? tf('{n} for tourists', { n: usdWord(r.chargeUsd) }) : ''].filter(Boolean).join(', ');
function chargeForm(){
  const now = ruleSettings.get(rulesPath()).ticketRules, sum = v => Math.round(Number(v || 0) * 100) / 100, wrong = v => !(Number(v || 0) >= 0 && Number(v || 0) <= 10000);
  ruleSettings.openForm({
    title: 'Refund charge', sub: t('Taken off for each person when a customer cancels. If you cancel the trip, change its time or the boat does not go, they always get a full refund.'),
    fields: [{ id: 'charge', label: 'Each local, MVR', type: 'num', value: now.charge || '' }, { id: 'chargeUsd', label: 'Each tourist, USD', type: 'num', value: now.chargeUsd || '', hint: 'Leave it empty for no charge.' }],
    check: v => wrong(v.charge) || wrong(v.chargeUsd) ? 'Enter the refund charge as an amount, like 50.' : '',
    submit: v => sfSend('PUT', `${rulesPath()}/rules`, { ...now, charge: sum(v.charge), chargeUsd: sum(v.chargeUsd) }),
    done: () => { showToast(t('Saved')); booking.stale(); ruleSettings.closeForm(); ruleSettings.refresh(); },
  });
}
function ruleScreen(data){
  const r = data.ticketRules;
  if(!r) return sfEmpty(t('The app is being updated. Try again in a few minutes.'));
  const onOff = (act, on, title, more) => `<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${on}" ${arDo(act, on ? 'off' : 'on')}><div><b>${t(title)}</b><small>${t(more)}</small></div><i></i></button>`;
  const pick = (id, act, label, list, v, word) => `<div><label for="${id}">${esc(label)}</label><select id="${id}" ${arDo(act)}>${list.map(n => `<option value="${n}" ${n === v ? 'selected' : ''}>${esc(word(n))}</option>`).join('')}</select></div>`;
  const hours = n => n === 1 ? t('1 hour') : tf('{n} hours', { n }), pct = n => n ? `${n}%` : t('Nothing'), some = [0, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100];
  return `<p class="sub">${t('What customers can do with a paid ticket when their plans change. They see it before they pay and on their ticket.')}</p>
    ${r.unpaidCancel === undefined ? '' : sfGroup(t('Paid tickets'))}    ${sfList([onOff('rulechanges', r.changes, 'Change to another trip', 'Free, one time, on the same way'), onOff('rulerefunds', r.refunds, 'Refunds', 'They cancel the ticket and write their bank account')])}
    ${r.changes || r.refunds ? `<div class="sf-card"><div class="sf-two">${pick('rule-early', 'ruleearly', t('Early is before'), [6, 12, 24, 48, 72].filter(n => n > r.late), r.early, hours)}${pick('rule-late', 'rulelate', t('Nothing from'), [1, 2, 3, 6, 12].filter(n => n < r.early), r.late, hours)}</div>
      ${r.refunds ? `<div class="sf-two">${pick('rule-pct-early', 'pctearly', t('Refund, early'), [...new Set([...some, r.pctEarly])].filter(n => n >= r.pctLate).sort((a, b) => a - b), r.pctEarly, pct)}${pick('rule-pct-late', 'pctlate', t('Refund, after that'), [...new Set([...some, r.pctLate])].filter(n => n <= r.pctEarly).sort((a, b) => a - b), r.pctLate, pct)}</div>` : ''}</div>` : ''}
    ${r.refunds && r.charge !== undefined ? sfList([sfLine(t('Refund charge'), chargeWords(r) || t('No charge when a customer cancels'), '', arDo('rulecharge'))]) : ''}
    ${r.unpaidCancel === undefined ? '' : `${sfGroup(t('Bookings not paid yet'))}${sfList([
      onOff('ruleuncancel', r.unpaidCancel, 'You cancel the trip', r.unpaidCancel ? 'They can go on another trip at the same price' : 'The booking ends, and they have nothing to pay'),
      onOff('ruleunmoved', r.unpaidMoved, 'You change the day or time', r.unpaidMoved ? 'The booking goes along. They can also choose another trip at the same price, or cancel' : 'The booking goes along. They can only cancel it')])}
    <p class="fl-hint" style="margin:0 0 14px;">${t('Switch on to let them choose another trip, for 30 days, on the same way. These two work at once, also for bookings you have already.')}</p>`}
    ${sfGroup(t('What customers see'))}<div class="fl-card">${ruleTable(r)}</div>
    <p class="fl-hint" style="margin:0 0 14px;">${t('New rules are for tickets booked from now on. Tickets already booked keep the rules the customer saw. You and your managers can always allow more: open the ticket to move it or give money back.')}</p>`;
}
