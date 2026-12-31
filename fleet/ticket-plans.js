// When plans change (ticket-changes.js on the server). For the boat: what
// happened to a trip nobody marked as left, giving money back, and the page
// with the ticket rules. For the customer: another trip, or the money back.

/* ---------------- The rules, in words ---------------- */
// Shown before paying, on the ticket and in the settings.
function ruleRows(r){
  const back = pct => r.refunds && pct ? pct === 100 ? t('all of the money back') : tf('{n}% of the money back', { n: pct }) : t('no money back'), change = r.changes ? t('another trip free, one time') : t('no other trip');
  const line = pct => `${change}, ${back(pct)}`, cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  return [[tf('More than {n} hours before', { n: r.early }), cap(line(r.pctEarly))], [tf('{a} to {b} hours before', { a: r.early, b: r.late }), cap(line(r.pctLate))],
    [tf(r.late === 1 ? 'Less than 1 hour, or you don\u2019t come' : 'Less than {n} hours, or you don\u2019t come', { n: r.late }), t('No other trip, no money back')]];
}
const ruleTable = r => `<div class="rule-list">${ruleRows(r).map(([a, b]) => `<div><b>${esc(a)}</b><span>${esc(b)}</span></div>`).join('')}</div><p class="fl-hint" style="margin:8px 0 0;">${t('If the boat cancels the trip or changes its time, you choose another trip for free or get all of your money back.')}</p>`;
const ruleBox = (r, open) => r ? `<details class="sf-details rule-box" ${open ? 'open' : ''}><summary>${t('If your plans change')}</summary>${ruleTable(r)}</details>` : '';

/* ---------------- The customer ---------------- */
const plan2 = { seats: [], day: '' }; // the other trip being chosen
const planSource = (view, arg) => {
  if(view === 'other') return openPath(`/tickets/${arg}/trips${plan2.day ? `?day=${plan2.day}` : ''}`);
  if(view === 'otherseats'){ const [code, id] = arg.split('|'); return openPath(`/tickets/${code}/trips/${id}`); }
  return null;
};
// What to pay for now: the ticket, or the difference for another trip.
const dueNow = data => data.change ? { ...data, ticket: { ...data.ticket, total: data.change.extra, totalUsd: data.change.extraUsd } } : data;
const backWords = may => bothWord(may.refund, may.refundUsd);
function planButtons(data){
  const { may, ticket: b } = data, some = may.refund + may.refundUsd > 0;
  if(may.signIn) return sfBtn(t('Sign in to choose'), `${arDo('plansign', b.code)} style="width:100%;"`, may.fault ? 'btn-primary btn-lg' : 'btn-ghost');
  return `<div class="fl-stack">${may.change ? sfBtn(t('Go on another trip'), arDo('plan', b.code), may.fault ? 'btn-primary btn-lg' : 'btn-ghost') : ''}${some ? sfBtn(tf('Money back: {n}', { n: backWords(may) }), arDo('moneyback', b.code)) : ''}</div>`;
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
  if(may.fault === 'moved' && b.status !== 'cancelled') return `<div class="fl-card plan-card"><b class="week-name">${t('The boat changed the time')}</b><p class="sub" style="margin:4px 0 12px;">${esc(tf('Before: {a}. Now: {b}.', { a: `${dayName(data.movedFrom.day)}, ${data.movedFrom.leaves}`, b: `${dayName(x.day)}, ${x.leaves}` }))} ${t('Your ticket goes along, so you don\u2019t have to do anything. If it doesn\u2019t suit you:')}</p>${planButtons(data)}</div>`;
  return data.late && b.status !== 'cancelled' ? lateNote() : '';
}
const lateNote = () => `<div class="fl-stop"><b>${t('We are asking the boat about this trip')}</b>${t('It was not marked as left. If the boat doesn\u2019t answer within 24 hours, the trip counts as cancelled and paid tickets get their money back.')}</div>`;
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
  if(!back) return '';
  if(b.refunded) return `<div class="fl-card plan-card"><b class="week-name">${esc(tf('You got {n} back', { n }))}</b>${back.slip && !may.signIn ? `<div id="slip-box" style="margin-top:10px;">${sfBtn(t('See the transfer slip'), `${arDo('backslip', b.code)} style="width:100%;"`)}</div>` : ''}</div>`;
  if(back.asked) return `<div class="fl-card plan-card"><b class="week-name">${esc(tf('{n} is on its way', { n }))}</b><p class="sub" style="margin:4px 0 0;">${t('The boat transfers it to your account and adds the slip. You see it here.')}</p>${back.to ? `${sfSums([[t('Account name'), back.to.name], back.to.number ? [t('Account number'), back.to.number] : null, back.to.usd ? [t('USD account number'), back.to.usd] : null])}${sfBtn(t('Correct the account'), `${arDo('moneyback', b.code)} style="width:100%;"`)}` : ''}</div>`;
  return `<div class="fl-card plan-card"><b class="week-name">${t(may.change ? 'What would you like?' : 'Your money goes back')}</b><p class="sub" style="margin:4px 0 12px;">${esc(may.change ? tf('Go on another trip for free, or get {n} back.', { n }) : tf('You get {n} back. Write the account to send it to.', { n }))}</p>
    ${may.signIn ? planButtons(data) : `<div class="fl-stack">${may.change ? sfBtn(t('Go on another trip'), arDo('plan', b.code), 'btn-primary btn-lg') : ''}${sfBtn(tf('Money back: {n}', { n }), arDo('moneyback', b.code), may.change ? 'btn-ghost' : 'btn-primary btn-lg')}</div>`}</div>`;
}
function otherTrips(data, code){
  const i = data.days.indexOf(data.day), to = d => d ? arDo('planday', d) : 'disabled';
  const more = x => x.extra || x.extraUsd ? tf('{n} more', { n: bothWord(x.extra, x.extraUsd) }) : t(data.free ? 'Free' : 'No extra cost');
  const card = x => { const off = x.left < data.seats || (data.agent && x.extra + x.extraUsd > 0); return `<button type="button" class="fl-card fl-tap trip-shade" ${off ? 'disabled' : arDo('plantrip', `${code}|${x.id}`)}><div class="fl-top"><b class="trip-time">${x.leaves}</b><div><b>${esc(x.boatName)}</b><small>${esc(x.left >= data.seats && off ? t('Costs more. Call the boat.') : more(x))}</small></div>${x.left >= data.seats ? fleetPill('delivered', countOf(x.left, '1 seat left', '{n} seats left')) : fleetPill('pending', t(x.left ? 'Not enough seats' : 'Full'))}</div></button>`; };
  return `${sfBack(arGo('ticket', code), t('My ticket'))}<h2>${t('Go on another trip')}</h2><p class="sub">${esc(`${sfWay([data.from, data.to])}, ${countOf(data.seats, '1 seat', '{n} seats')}`)}</p>
    ${data.day ? `${sfStepper(esc(dayName(data.day)), to(data.days[i - 1]), to(data.days[i + 1]), { day: data.day, act: 'planday', min: data.days[0] })}${data.trips.map(card).join('')}` : sfEmpty(t('No other trip goes this way in the next 30 days.'))}`;
}
function otherSeats(data, arg){
  const x = data.trip, taken = new Set(x.taken), code = arg.split('|')[0], left = () => data.seats - plan2.seats.length;
  plan2.seats = plan2.seats.filter(n => !taken.has(n));
  const cost = data.extra || data.extraUsd;
  return `${sfBack(arGo('other', code), t('Back'))}<h2>${t('Pick your new seats')}</h2><p>${esc(`${sfWay([x.stops[x.from], x.stops[x.to]])}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}`)}</p>
    <div class="fl-card">${pickMap(x.layout, taken, plan2.seats, 'planpick')}${seatWords('Yours')}</div>
    <p class="fl-hint" style="margin:0 0 12px;">${esc(cost ? tf('This trip costs {n} more. You pay that first, and keep your old ticket until the boat has approved it.', { n: bothWord(data.extra, data.extraUsd) }) : t('It costs nothing extra. Your old seats go back on sale.'))}</p>
    ${sfBtn(left() ? tf('Pick {n} more', { n: left() }) : t(cost ? 'Continue to payment' : 'Go on this trip'), `${arDo('plansave', arg)} ${left() ? 'disabled' : ''}`, 'btn-primary btn-lg')}`;
}
const planNow = () => passenger.get(passenger.paths()[0]);
const planDo = {
  plansign: code => { paying.code = code; paying.plan = true; keepCustomer(null); passenger.go('signin', code); },
  plan: code => { Object.assign(plan2, { seats: [], day: '' }); passenger.stale(); passenger.go('other', code); },
  planday: d => { if(d){ const all = planNow()?.days || []; plan2.day = all.includes(d) ? d : all.find(x => x > d) || all[all.length - 1] || ''; passenger.draw(); } },
  plantrip: arg => { plan2.seats = []; passenger.go('otherseats', arg); },
  planpick: n => { const most = planNow().seats; plan2.seats = plan2.seats.includes(n) ? plan2.seats.filter(x => x !== n) : [...plan2.seats, n].slice(-most); passenger.draw(); },
  plansave: async (arg, b) => {
    const [code, tripId] = arg.split('|'), data = planNow(), x = data.trip;
    if(!(data.extra || data.extraUsd) && !(await passenger.ask('Go on this trip?', `${sfWay([x.stops[x.from], x.stops[x.to]])}\n${dayName(x.day)}, ${x.leaves}, ${x.boatName}\n${tf('Seat {n}', { n: plan2.seats.join(', ') })}`, 'Yes, change my ticket'))) return;
    const r = await passenger.send('POST', openPath(`/tickets/${code}/move`), { tripId, seats: plan2.seats }, { button: b, say: data.extra || data.extraUsd ? 'Seats kept for you' : 'Your ticket is changed' });
    plan2.seats = [];
    if(r){ noSlip(); passenger.drop(openPath(`/tickets/${code}`)); passenger.go('ticket', code); } else passenger.draw();
  },
  plandrop: async (code, b) => { if(await passenger.ask('Keep your old trip?', t('The seats on the other trip go back on sale.'), 'Yes, keep my old trip', 'No')) { noSlip(); passenger.act('POST', openPath(`/tickets/${code}/change/drop`), {}, { button: b, say: 'You keep your old trip' }); } },
  backslip: (code, b) => showPhotoIn(document.getElementById('slip-box'), openPath(`/tickets/${code}/refundslip`), b),
  moneyback: async (code, b) => {
    const data = planNow(), { ticket: x, may, back } = data, gone = x.status === 'cancelled', mvr = gone ? x.refund : may.refund, usd = gone ? x.refundUsd : may.refundUsd, to = (back && back.to) || {}, n = bothWord(mvr, usd);
    if(data.agent){
      if(await passenger.ask('Cancel this ticket?', tf('{n} goes to your account with the boat. The seats go back on sale.', { n }), 'Yes, cancel the ticket', 'No, keep the ticket')) passenger.act('POST', openPath(`/tickets/${code}/refund`), { pct: may.pct }, { button: b, say: 'Ticket cancelled' });
      return;
    }
    passenger.openForm({
      title: 'Money back', sub: gone ? tf('You get {n}.', { n }) : `${tf('You get {n}.', { n })}${may.pct < 100 ? ` ${tf('That is {n}% of what you paid.', { n: may.pct })}` : ''} ${t('Your ticket is cancelled at once and the seats go back on sale.')}`, save: gone ? 'Send my account' : 'Cancel my ticket and send my account',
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
const whatHappened = (x, id) => `<div class="fl-card plan-card what-happened"><b class="week-name">${t('What happened to this trip?')}</b><p class="sub" style="margin:4px 0 12px;">${esc(tf('It was not marked as left from {place}.', { place: x.stops[0] }))} ${t('Without an answer it counts as cancelled after 24 hours, and paid tickets get their money back.')}</p>
  <div class="fl-stack">${sfBtn(t('The boat did leave'), arDo('sailed', id))}${sfBtn(t('It goes at a new time'), arDo('time', id))}${sfBtn(t('It was cancelled'), arDo('canceltrip', id))}</div></div>`;
const lateLines = data => (data.late || []).length ? sfGroup(t('What happened to these trips?')) + sfList(data.late.map(x => sfLine(sfWay(x.stops), [`${dayName(x.day)}, ${x.leaves}`, x.boatName, x.bookings ? countOf(x.bookings, '1 booking', '{n} bookings') : ''].filter(Boolean).join(', '), fleetPill('bad', t('Answer')), arGo('trip', x.id)))) : '';
// The customer wants another trip that costs more: is the difference there?
function changeCard(b){
  const c = b.change;
  return !c ? '' : `<div class="fl-card plan-card"><b class="week-name">${t('Wants to go on another trip')}</b><p class="sub" style="margin:4px 0 0;">${esc(`${sfWay([c.stops[c.from], c.stops[c.to]])}, ${dayName(c.day)}, ${c.leaves}, ${c.boatName}. ${tf('Seat {n}', { n: c.seats.join(', ') })}.`)}</p>
    ${sfSums([[t('Pays the difference'), bothWord(c.extra, c.extraUsd), 'sum']])}${c.off ? `<p class="fl-hint" style="margin:0 0 10px;">${t('That trip does not go any more. Give the difference back to the customer, then tap \u201cNot right\u201d.')}</p>` : c.hasSlip ? '' : `<p class="fl-hint" style="margin:0 0 10px;">${esc(tf('No slip yet. The seats are kept until {time}.', { time: fleetWhen(c.keepUntil) }))}</p>`}
    ${c.hasSlip ? `<div id="change-box">${sfBtn(t('See the payment slip'), `${arDo('changeslip', b.id)} style="width:100%;margin-bottom:10px;"`)}</div>` : ''}<div class="fl-pair" style="margin:0;">${c.off ? '' : sfBtn(t('Approve'), arDo('changeyes', b.id), 'btn-primary')}${sfBtn(t(c.hasSlip ? 'Not right' : 'Stop the change'), arDo('changeno', b.id))}</div></div>`;
}
// Money that has to go back: where to, or that the customer still chooses.
function refundCard(b, data){
  if(b.status !== 'cancelled' || b.agent || !(b.refund + b.refundUsd > 0)) return '';
  const copy = (label, v) => `<button type="button" class="fl-line" ${arDo('copy', v)}><div><small>${t(label)}</small><b>${esc(v)}</b></div><span class="end">${t('Copy')}</span></button>`, to = b.refundTo;
  if(b.refundedAt) return '';
  const unchecked = !b.paidAt && b.hasSlip ? `<div class="fl-stop"><b>${t('The payment was never checked')}</b>${t('The customer sent a slip, but nobody approved it. Look at it before you give money back.')}</div>` : '';
  if(to) return `${unchecked}${sfGroup(t('Send the money to'))}${sfList([copy('Account name', to.name), to.number ? copy('Account number', to.number) : '', to.usd ? copy('USD account number', to.usd) : '', b.refund ? copy('Amount, MVR', String(b.refund)) : '', b.refundUsd ? copy('Amount, USD', String(b.refundUsd)) : ''].filter(Boolean))}${b.abroad ? `<div class="fl-stop"><b>${t('Call the customer before you pay')}</b>${t('Their number is from abroad, so we couldn\u2019t check who wrote this account.')}</div>` : ''}`;
  drawTicketPicture(b, data);
  return `${unchecked}<div class="fl-card send-card"><b class="week-name">${t(b.ended === 'trip' ? 'The customer chooses' : 'No account yet')}</b><p class="sub" style="margin:2px 0 12px;">${t(b.ended === 'trip' ? 'Another trip for free, or the money back. They do it on their ticket. Send them the link:' : 'The customer writes the bank account on their ticket. Send them the link:')}</p>
    <div class="fl-pair" style="margin-bottom:10px;"><button type="button" class="btn btn-app" ${arDo('whatsapp')}>${appIcon('whatsapp')}WhatsApp</button><button type="button" class="btn btn-app" ${arDo('viber')}>${appIcon('viber')}Viber</button></div><div class="fl-pair" style="margin:0;">${sfBtn(t('Save as image'), arDo('picture'))}${sfBtn(t('Another way'), arDo('share'))}</div></div>`;
}
// The message with the link of a cancelled ticket.
const cancelledWords = (b, x) => [`${t(b.ended === 'trip' ? 'The boat cancelled your trip' : 'Your ticket is cancelled')}: ${x.stops[b.from]} - ${x.stops[b.to]}, ${dayName(x.day)}, ${x.boatName}`,
  `${b.ended === 'trip' ? tf('Choose another trip for free, or get {n} back:', { n: bothWord(b.refund, b.refundUsd) }) : tf('Write the account for your {n}:', { n: bothWord(b.refund, b.refundUsd) })} ${pageLink('t/' + b.code)}`].join('\n');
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
    booking.openForm({ title: 'Money given back', sub: `${b.name}, ${bothWord(b.refund, b.refundUsd)}`, save: 'I have given the money back', fields: [{ id: 'photo', label: 'Add the transfer slip', type: 'photo' }, { id: 'told', type: 'html', html: `<p class="fl-hint">${t('The customer sees the slip on their ticket. Without a slip, only that the money was given back.')}</p>` }],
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
  },
});
function ruleScreen(data){
  const r = data.ticketRules;
  if(!r) return sfEmpty(t('The app is being updated. Try again in a few minutes.'));
  const onOff = (act, on, title, more) => `<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${on}" ${arDo(act, on ? 'off' : 'on')}><div><b>${t(title)}</b><small>${t(more)}</small></div><i></i></button>`;
  const pick = (id, act, label, list, v, word) => `<div><label for="${id}">${esc(label)}</label><select id="${id}" ${arDo(act)}>${list.map(n => `<option value="${n}" ${n === v ? 'selected' : ''}>${esc(word(n))}</option>`).join('')}</select></div>`;
  const hours = n => n === 1 ? t('1 hour') : tf('{n} hours', { n }), pct = n => n ? `${n}%` : t('Nothing'), some = [0, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100];
  return `<p class="sub">${t('What customers can do with a paid ticket when their plans change. They see it before they pay and on their ticket.')}</p>
    ${sfList([onOff('rulechanges', r.changes, 'Change to another trip', 'Free, one time, on the same way'), onOff('rulerefunds', r.refunds, 'Money back', 'They cancel the ticket and write their bank account')])}
    ${r.changes || r.refunds ? `<div class="sf-card"><div class="sf-two">${pick('rule-early', 'ruleearly', t('Early is before'), [6, 12, 24, 48, 72].filter(n => n > r.late), r.early, hours)}${pick('rule-late', 'rulelate', t('Nothing from'), [1, 2, 3, 6, 12].filter(n => n < r.early), r.late, hours)}</div>
      ${r.refunds ? `<div class="sf-two">${pick('rule-pct-early', 'pctearly', t('Money back, early'), [...new Set([...some, r.pctEarly])].filter(n => n >= r.pctLate).sort((a, b) => a - b), r.pctEarly, pct)}${pick('rule-pct-late', 'pctlate', t('Money back, after that'), [...new Set([...some, r.pctLate])].filter(n => n <= r.pctEarly).sort((a, b) => a - b), r.pctLate, pct)}</div>` : ''}</div>` : ''}
    ${sfGroup(t('What customers see'))}<div class="fl-card">${ruleTable(r)}</div>
    <p class="fl-hint" style="margin:0 0 14px;">${t('New rules are for tickets booked from now on. Tickets already booked keep the rules the customer saw. You and your managers can always allow more: open the ticket to move it or give money back.')}</p>`;
}
