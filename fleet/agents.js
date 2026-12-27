// Agents: guesthouses and ticket offices that sell seats to their guests.
// First the company's side (More > Agents, for the owner and managers), then
// the agent's own pages, which are part of the passenger pages in public.js.

const AGENT_QR = 'SEAFARE:AGENT:';
const agentsPath = more => `/api/agents/${CURRENT_BOAT_ID}${more || ''}`;
const agentOwes = a => bothWord(Math.max(0, a.owed), Math.max(0, a.owedUsd)), owesSome = a => a.owed > 0 || a.owedUsd > 0;
const commWord = a => !a.comm && !a.commUsd ? t('No commission')
  : a.kind === 'pct' ? (a.comm === a.commUsd ? `${a.comm}%` : tf('Local {a}, tourist {b}', { a: `${a.comm}%`, b: `${a.commUsd}%` })) : tf('{n} a seat', { n: tf('Local {a}, tourist {b}', { a: fmtMoney(a.comm), b: usdWord(a.commUsd) }) });
const limitWord = a => [a.limit ? fmtMoney(a.limit) : '', a.limitUsd ? usdWord(a.limitUsd) : ''].filter(Boolean).join(' + ');
const agentLink = () => siteLink('agent');
// The agent's share of these seats, the same as agent-rules.js on the server.
function agentShare(terms, seats){
  const of = usd => { const rate = usd ? terms.commUsd : terms.comm; return Math.round(seats.filter(s => s.usd === usd).reduce((n, s) => n + (terms.kind === 'pct' ? s.fare * rate / 100 : Math.min(rate, s.fare)), 0) * 100) / 100; };
  return { mvr: of(false), usd: of(true) };
}

/* ---------------- The company's side ---------------- */
const agents = createArea({
  tab: 'agents',
  source: (view, arg) => view === 'agent' ? agentsPath(`/${arg}`) : agentsPath(),
  screens: { '': agentList, agent: agentScreen },
  on: {
    more: () => { state.settingsTab = 'menu'; location.hash = 'settings'; },
    scan: () => openQrScanner({ title: 'Scan the agent\u2019s QR code', hint: 'The agent shows it on their page in seePlan.', wrong: 'That is not an agent\u2019s QR code.', onCode: text => {
      const m = new RegExp(`^${AGENT_QR}(\\d{7})$`).exec(String(text).trim());
      if(m) findAgent(m[1]).catch(e => { console.error('agent not found', e); alert(t(e.status && e.status < 500 ? e.message : 'Could not load. Check your connection and try again.')); });
      return !!m;
    } }),
    add: () => agents.openForm({ title: 'Add an agent', save: 'Next', fields: [{ id: 'mobile', label: 'The agent\u2019s mobile number', type: 'tel', hint: 'If they have not signed up yet, you can send them a link after this.' }],
      check: v => isValidMaldivesMobile(v.mobile.replace(/^\s*(\+|00)?960/, '')) ? '' : 'Check the mobile number.', submit: v => findAgent(v.mobile), done: () => {} }),
    terms: mobile => { const { agent } = agents.get(agentsPath(`/${mobile}`)); agents.openForm(agentTermsForm(agent, false)); },
    paid: mobile => agents.openForm(settleForm(mobile, agents.get(agentsPath(`/${mobile}`)).sums)),
    unpay: async (arg, b) => { const [mobile, id] = arg.split('|'); if(await agents.ask('Delete this payment?', t('The amount goes back on the agent\u2019s account.'), 'Delete')) agents.act('DELETE', agentsPath(`/${mobile}/payments/${id}`), {}, { button: b, say: 'Deleted' }); },
    status: async (arg, b) => {
      const [mobile, status] = arg.split('|'), say = { paused: ['Pause this agent?', 'They can\u2019t book new seats until you turn them on again. Bookings they have stay.', 'Pause'], gone: ['Remove this agent?', 'They can\u2019t book new seats. Bookings they have stay, and so does what they owe you.', 'Remove'] }[status];
      if(say && !(await agents.ask(say[0], t(say[1]), say[2]))) return;
      if(await agents.send('POST', agentsPath(`/${mobile}/status`), { status }, { button: b }) && status === 'gone') agents.go(''); else agents.draw();
    },
    whatsapp: mobile => window.open(`https://wa.me/${worldNumber(mobile)}?text=${encodeURIComponent(inviteWords())}`, '_blank'),
    viber: mobile => { navigator.clipboard?.writeText(inviteWords()).then(() => showToast(t('Message copied. Paste it in the chat if it is empty.')), () => {}); location.href = `viber://chat?number=${encodeURIComponent('+' + worldNumber(mobile))}&draft=${encodeURIComponent(inviteWords())}`; },
  },
});
const inviteWords = () => `${tf('{name} added you as an agent. Sign up with this mobile number to book seats for your guests:', { name: (state.orgData && state.orgData.companyName) || _boatNameCache[CURRENT_BOAT_ID] || 'seePlan' })} ${agentLink()}`;
// Looks who the number belongs to, then asks for the terms.
async function findAgent(mobile){
  const x = await withRetries(signal => api(agentsPath(`/who/${encodeURIComponent(mobile)}`), { signal }), { retries: 1 });
  if(x.added){ showToast(t('This agent is already added')); agents.go('agent', x.mobile); return; }
  agents.openForm(agentTermsForm({ mobile: x.mobile, signedUp: !!x.agent, business: x.agent ? x.agent.business : '', name: x.agent ? x.agent.name : '', pay: 'first', kind: 'pct', comm: '', commUsd: '', limit: '', limitUsd: '', seats: 10 }, true));
}
function agentTermsForm(a, isNew){
  const num = v => v || '';
  return {
    title: isNew ? 'Add an agent' : 'What is agreed', sub: a.signedUp ? [a.business, a.name, a.mobile].filter(Boolean).join(', ') : a.mobile, save: isNew ? 'Add this agent' : 'Save',
    fields: [
      a.signedUp ? null : { id: 'business', label: 'Guesthouse or agency', type: 'text', value: a.business },
      { id: 'kind', label: 'Commission', type: 'select', value: a.kind, options: [['pct', t('A percentage of the price')], ['seat', t('An amount for every seat')]] },
      { id: 'both', type: 'html', html: `<div class="sf-two"><div><label for="sf-comm" id="sf-comm-label"></label><input type="text" inputmode="decimal" id="sf-comm" value="${esc(num(a.comm))}" autocomplete="off" placeholder="0"></div><div><label for="sf-commUsd" id="sf-commUsd-label"></label><input type="text" inputmode="decimal" id="sf-commUsd" value="${esc(num(a.commUsd))}" autocomplete="off" placeholder="0"></div></div>` },
      { id: 'pay', label: 'How does this agent pay?', type: 'select', value: a.pay, options: [['first', t('Pays first, then gets the ticket')], ['later', t('Gets the ticket at once, pays later')]] },
      { id: 'owe', type: 'html', html: `<div id="sf-owe"><p class="fl-hint">${t('The most this agent may owe you. Above this they pay first again.')}</p><div class="sf-two"><div><label for="sf-limit">${t('Limit, MVR')}</label><input type="text" inputmode="decimal" id="sf-limit" value="${esc(num(a.limit))}" autocomplete="off" placeholder="0"></div><div><label for="sf-limitUsd">${t('Limit, USD')}</label><input type="text" inputmode="decimal" id="sf-limitUsd" value="${esc(num(a.limitUsd))}" autocomplete="off" placeholder="0"></div></div></div>` },
      { id: 'seats', label: 'Seats they can keep without paying', type: 'num', value: a.seats, hint: 'They go back on sale when they are not paid in time.' },
    ],
    wire: root => {
      const el = id => root.querySelector('#sf-' + id), show = () => {
        const pct = el('kind').value === 'pct';
        el('comm-label').textContent = t(pct ? 'Locals, %' : 'Locals, MVR'); el('commUsd-label').textContent = t(pct ? 'Tourists, %' : 'Tourists, USD');
        el('owe').hidden = el('pay').value !== 'later';
      };
      el('kind').addEventListener('change', show); el('pay').addEventListener('change', show); show();
    },
    submit: v => { const box = id => document.getElementById('sf-' + id).value.replace(/[,\s%]/g, ''); return sfSend('PUT', agentsPath(`/${a.mobile}`), { ...v, comm: box('comm'), commUsd: box('commUsd'), limit: box('limit'), limitUsd: box('limitUsd') }); },
    done: () => { showToast(t(isNew ? 'Agent added' : 'Saved')); agents.go('agent', a.mobile); },
  };
}
function settleForm(mobile, sums){
  const id = newEntryId();
  return {
    title: 'The agent paid', sub: tf('Owes you now: {n}', { n: agentOwes(sums) }),
    fields: [
      sums.owed > 0 || !sums.owedUsd ? { id: 'amount', label: 'Amount, MVR', type: 'num', value: sums.owed > 0 ? sums.owed : '' } : null,
      sums.owedUsd > 0 ? { id: 'amountUsd', label: 'Amount, USD', type: 'num', value: sums.owedUsd } : null,
      { id: 'method', label: 'Payment', type: 'select', value: 'transfer', options: [['transfer', t('Paid by bank transfer')], ['cash', t('Paid in cash')]] },
    ],
    check: v => Number(v.amount || 0) > 0 || Number(v.amountUsd || 0) > 0 ? '' : 'Enter the amount.',
    submit: v => sfSend('POST', agentsPath(`/${mobile}/payments`), { id, ...v }),
  };
}
function agentList(data){
  const pill = a => a.status === 'paused' ? fleetPill('bad', t('Paused')) : a.status === 'gone' ? fleetPill('bad', t('Removed')) : !a.signedUp ? fleetPill('pending', t('Not signed up')) : '';
  const line = a => sfLine(a.business || a.mobile, [a.mobile, a.seats ? countOf(a.seats, '1 seat sold', '{n} seats sold') : t('No seats sold yet'), owesSome(a) ? tf('owes {n}', { n: agentOwes(a) }) : ''].filter(Boolean).join(', '), pill(a), arGo('agent', a.mobile));
  const owed = [data.agents.reduce((n, a) => n + Math.max(0, a.owed), 0), data.agents.reduce((n, a) => n + Math.max(0, a.owedUsd), 0)];
  return `${sfBack(arDo('more'), t('More'))}<h2>${t('Agents')}</h2><p class="sub">${t('Guesthouses and ticket offices that book seats for their guests.')}</p>
    ${data.open ? '' : `<div class="fl-stop"><b>${t('Booking by agents is not open right now')}</b>${t('seePlan has switched it off. You can still add agents.')}</div>`}
    ${owed[0] || owed[1] ? sfSums([[t('Agents owe you'), bothWord(...owed)]]) : ''}
    ${sfList(data.agents.map(line)) || sfEmpty(t('No agents yet. Add one with their QR code or mobile number.'))}
    <div class="fl-stack">${sfBtn(t('Scan their QR code'), arDo('scan'), 'btn-primary btn-lg')}${sfBtn(t('Add with a mobile number'), arDo('add'))}</div>`;
}
const agentBookingPill = b => b.status === 'cancelled' ? fleetPill('bad', t('Cancelled')) : b.paid ? fleetPill('delivered', t(b.onAccount ? 'On account' : 'Paid')) : fleetPill('pending', t(b.hasSlip ? 'Slip sent' : 'Not paid'));
const agentBookingLine = (b, attr) => sfLine(b.name, `${sfWay([b.from, b.to])}, ${dayName(b.day)}, ${b.leaves}, ${countOf(b.seats, '1 seat', '{n} seats')}`, agentBookingPill(b), attr);
const paymentLine = (p, attr) => sfLine(bothWord(p.amount, p.amountUsd), [fleetWhen(p.at), t(p.method === 'cash' ? 'Cash' : 'Bank transfer'), p.by].filter(Boolean).join(', '), '', attr);
function agentScreen(data, mobile){
  const a = data.agent, s = data.sums, on = a.status === 'active';
  return `${sfBack(arGo(''), t('Agents'))}
    <div class="fl-top" style="margin-bottom:12px;"><div><h2>${esc(a.business || a.mobile)}</h2>${a.name ? `<small>${esc(a.name)}</small>` : ''}<small>${telLink(a.mobile)}</small></div>${on ? '' : fleetPill('bad', t(a.status === 'gone' ? 'Removed' : 'Paused'))}</div>
    ${a.signedUp ? '' : `<div class="fl-card send-card"><b class="week-name">${t('Not signed up yet')}</b><p class="sub" style="margin:2px 0 12px;">${t('Send the link. They sign up with this mobile number and can book at once.')}</p><div class="fl-pair" style="margin:0;"><button type="button" class="btn btn-app" ${arDo('whatsapp', mobile)}>${appIcon('whatsapp')}WhatsApp</button><button type="button" class="btn btn-app" ${arDo('viber', mobile)}>${appIcon('viber')}Viber</button></div></div>`}
    ${sfSums([[t('Seats sold'), s.seats], [t('Commission earned'), bothWord(s.earned, s.earnedUsd)], [t('Owes you'), agentOwes(s), 'sum big'], s.owed < 0 || s.owedUsd < 0 ? [t('Paid too much'), bothWord(Math.max(0, -s.owed), Math.max(0, -s.owedUsd))] : null])}
    ${owesSome(s) ? sfBtn(t('The agent paid'), `${arDo('paid', mobile)} style="width:100%;margin-bottom:12px;"`, 'btn-primary btn-lg') : ''}
    ${sfGroup(t('What is agreed'))}${sfSums([[t('Commission'), commWord(a)], [t('Payment'), t(a.pay === 'later' ? 'Pays later' : 'Pays first')], a.pay === 'later' ? [t('May owe up to'), limitWord(a)] : null, [t('Seats without paying'), a.seats]])}
    ${sfBtn(t('Change'), `${arDo('terms', mobile)} style="width:100%;margin-bottom:14px;"`)}
    ${data.bookings.length ? sfGroup(t('Bookings')) + sfList(data.bookings.slice(0, 30).map(b => agentBookingLine(b))) : ''}
    ${data.payments.length ? sfGroup(t('Payments')) + sfList(data.payments.map(p => paymentLine(p, arDo('unpay', `${mobile}|${p.id}`)))) : ''}
    <div class="fl-stack" style="margin-top:14px;">${on ? sfBtn(t('Pause this agent'), arDo('status', `${mobile}|paused`)) : sfBtn(t('Turn on again'), arDo('status', `${mobile}|active`), 'btn-primary')}${a.status === 'gone' ? '' : sfBtn(t('Remove this agent'), arDo('status', `${mobile}|gone`), 'btn-danger')}</div>`;
}

/* ---------------- The agent's own pages ---------------- */
const AGENT_GATE = {
  step: 'mobile', mobile: '', until: 0, timer: null, isNew: false, at: '/api/customer', more: () => ({}),
  hint: 'New here? We send a code to this number and you create your account.', links: [], other: () => {},
  enter: async data => { keepCustomer({ token: data.token, name: data.name, mobile: data.mobile }); passenger.stale(); passenger.go('agent'); },
};
const AGENT_VIEWS = { '': 'agent', bookings: 'agentbookings', company: 'agentcompany', book: '' };
const agentSource = (view, arg) => ({ agent: '/api/agent/me', agentbookings: '/api/agent/bookings', agentcompany: `/api/agent/companies/${arg}` })[view];
function agentHome(data){
  const a = data.agent, back = sfBack(arDo('open', 'org'), t('Back')), out = `<button type="button" class="btn-link" ${arDo('signout')}>${t('Log out')}</button>`;
  if(!a) return `${back}<h2>${t('Your business')}</h2><p>${t('Boat owners and your guests see this name.')}</p>
    <form id="agent-name" class="sf-card" novalidate><label for="agent-business">${t('Guesthouse or agency')}</label><input type="text" id="agent-business" maxlength="80" autocomplete="organization"><div class="pin-error" id="agent-error" role="alert"></div><button type="submit" class="btn btn-primary btn-lg">${t('Save')}</button></form><div class="fl-stack">${out}</div>`;
  const some = data.companies.some(c => c.status === 'active'), unpaid = data.companies.reduce((n, c) => n + c.unpaid, 0);
  const line = c => sfLine(c.company, [`${t('Commission')}: ${commWord(c)}`, owesSome(c) ? tf('you owe {n}', { n: agentOwes(c) }) : ''].filter(Boolean).join(', '), c.status === 'paused' ? fleetPill('bad', t('Paused')) : '', arGo('agentcompany', c.id));
  const code = `<div class="ticket-code agent-code">${qrPicture(AGENT_QR + data.mobile)}<b>${esc(data.mobile)}</b><small>${t('The owner or manager scans this, or adds your mobile number.')}</small></div>`;
  return `${back}<div class="fl-top" style="margin-bottom:12px;"><div><h2>${esc(a.business)}</h2><small>${esc([a.name, data.mobile].filter(Boolean).join(', '))}</small></div><button type="button" class="btn-link" ${arDo('agentname')}>${t('Change')}</button></div>
    ${data.open || !some ? '' : `<div class="fl-stop"><b>${t('Booking by agents is not open right now')}</b>${t('Your bookings and tickets still work.')}</div>`}
    ${some ? `<div class="fl-stack" style="margin-bottom:14px;">${data.open ? sfBtn(t('Book seats for a guest'), arDo('open', 'agent/book'), 'btn-primary btn-lg') : ''}${sfBtn(unpaid ? `${t('My bookings')} (${tf('{n} not paid', { n: unpaid })})` : t('My bookings'), arDo('open', 'agent/bookings'))}</div>`
      : data.companies.length ? '' : `<div class="fl-card"><b class="week-name">${t('No boat has added you yet')}</b><p class="sub" style="margin:4px 0 0;">${t('Show this QR code to the owner or manager of the boat. When they have added you, you can book seats here.')}</p></div>`}
    ${data.companies.length ? sfGroup(t('Boats you sell for')) + sfList(data.companies.map(line)) : ''}
    ${data.companies.length ? `<details class="sf-details"><summary>${t('My QR code')}</summary>${code}</details>` : `<div class="fl-card">${code}</div>`}<div class="fl-stack">${out}</div>`;
}
function agentBookings(data){
  const next = data.bookings.filter(b => b.day >= data.today && b.status !== 'cancelled'), old = data.bookings.filter(b => !next.includes(b)), line = b => agentBookingLine(b, arDo('open', `t/${b.code}`));
  return `${sfBack(arDo('open', 'agent'), t('Back'))}<h2>${t('My bookings')}</h2>${sfList(next.map(line)) || sfEmpty(t('No bookings yet.'))}${old.length ? sfGroup(t('Earlier and cancelled')) + sfList(old.map(line)) : ''}
    ${sfBtn(t('Book seats for a guest'), `${arDo('open', 'agent/book')} style="width:100%;margin-top:14px;"`)}`;
}
function agentCompany(data){
  const a = data.link, s = data.sums, copy = (label, v) => v ? `<button type="button" class="fl-line" ${arDo('copy', v)}><div><small>${t(label)}</small><b>${esc(v)}</b></div><span class="end">${t('Copy')}</span></button>` : '';
  const bank = [copy('Account name', data.bank.name), copy('Account number', data.bank.number), copy('USD account number', data.bank.usd)].filter(Boolean);
  return `${sfBack(arDo('open', 'agent'), t('Back'))}<div class="fl-top" style="margin-bottom:12px;"><div><h2>${esc(data.company)}</h2><small>${telLink(data.contact)}</small></div>${a.status === 'paused' ? fleetPill('bad', t('Paused')) : ''}</div>
    ${sfSums([[t('Seats sold'), s.seats], [t('Commission earned'), bothWord(s.earned, s.earnedUsd)], a.pay === 'later' || owesSome(s) ? [t('You owe'), agentOwes(s), 'sum big'] : null, a.pay === 'later' ? [t('You may owe up to'), limitWord(a)] : null])}
    ${sfSums([[t('Commission'), commWord(a)], [t('Payment'), t(a.pay === 'later' ? 'You pay later' : 'You pay for each booking')]])}
    ${owesSome(s) && bank.length ? sfGroup(t('Pay to this account')) + sfList(bank) : ''}
    ${data.payments.length ? sfGroup(t('Payments')) + sfList(data.payments.map(p => paymentLine(p))) : ''}
    ${data.bookings.length ? sfGroup(t('Bookings')) + sfList(data.bookings.slice(0, 30).map(b => agentBookingLine(b, arDo('open', `t/${b.code}`)))) : ''}`;
}
function wireAgent(root){
  root.querySelector('#agent-name')?.addEventListener('submit', async e => {
    e.preventDefault();
    const business = document.getElementById('agent-business').value.trim(), fail = x => { const el = document.getElementById('agent-error'); if(el) el.textContent = t(x); };
    if(!business) return fail('Enter the name of your guesthouse or agency.');
    if(await passenger.send('PUT', '/api/agent/me', { business }, { button: e.target.querySelector('button'), no: x => fail(x.status && x.status < 500 ? x.message : 'Could not save. Check your connection and try again.') })) await passenger.refresh();
    passenger.draw();
  });
}
// What an agent adds to the form for the passengers, and how it is sent.
function agentBooks(x){
  const terms = x.terms;
  return {
    guest: true,
    after: seats => {
      const share = agentShare(terms, seats), sum = usd => seats.filter(s => s.usd === usd).reduce((n, s) => n + s.fare, 0), due = bothWord(sum(false) - share.mvr, sum(true) - share.usd);
      return [share.mvr || share.usd ? tf('Your commission: {n}.', { n: bothWord(share.mvr, share.usd) }) : '', tf(terms.pay === 'later' ? 'On your account: {n}.' : 'You pay the boat: {n}.', { n: due })].filter(Boolean).join(' ');
    },
    note: terms.pay === 'later' ? tf('You get the ticket at once. You owe {a} now and may owe up to {b}.', { a: agentOwes(terms), b: limitWord(terms) }) : x.holdHours === 1 ? t('We keep the seats for 1 hour. Pay by bank transfer and send a photo of the slip.') : tf('We keep the seats for {n} hours. Pay by bank transfer and send a photo of the slip.', { n: x.holdHours }),
    submit: async body => {
      const send = more => sfSend('POST', `/api/agent/trips/${x.id}/bookings`, { ...body, ...more });
      try{ return await send(); }
      catch(e){
        if(!(e.data && e.data.over)) throw e;
        if(!(await askChoice(t('This goes over your limit'), t('You can pay for this booking now, or settle your account with the boat first.'), [{ label: t('Pay for this booking now'), value: true, main: true }], '', t('Cancel')))) throw Object.assign(e, { kept: true });
        return send({ payNow: true });
      }
    },
  };
}
// The money of one booking, for the agent only.
function agentSums(data){
  const g = data.agent, b = data.ticket;
  return sfSums([[t('Price for the guest'), bothWord(g.price, g.priceUsd)], [t('Your commission'), bothWord(g.commission, g.commissionUsd)], [t(g.onAccount ? 'On your account' : b.paid ? 'You paid the boat' : 'You pay the boat'), bothWord(b.total, b.totalUsd), 'sum']]);
}
const guestPicture = { name: '', html: '', qr: '', file: null, making: null };
function agentSend(data, card){
  const { ticket: b } = data, html = ticketCard({ ...card, qr: '<img data-qr alt="">', side: `<i>${t('Paid')}</i>`, under: [t('Show this when you board.'), data.tracking ? `${t('Track the boat:')} ${data.tracking}` : '', `${tf('Questions? Call {name}:', { name: data.agent.name })} ${data.agent.mobile}`] });
  if(html !== guestPicture.html || !(guestPicture.file || guestPicture.making)){ Object.assign(guestPicture, { html, name: `seePlan ${t('Ticket')} ${b.code}`, qr: 'SEAFARE:' + b.code }); makePicture(guestPicture); }
  return `<div class="fl-card send-card"><b class="week-name">${t('Send the ticket to your guest')}</b><p class="sub" style="margin:2px 0 12px;">${t('The guest does not see the price or your commission.')}</p>
    <div class="fl-pair" style="margin-bottom:10px;"><button type="button" class="btn btn-app" ${arDo('guestapp', 'whatsapp')}>${appIcon('whatsapp')}WhatsApp</button><button type="button" class="btn btn-app" ${arDo('guestapp', 'viber')}>${appIcon('viber')}Viber</button></div>
    <div class="fl-pair" style="margin:0;">${sfBtn(t('Save as image'), arDo('guestpicture'))}${sfBtn(t('Another way'), arDo('guestshare'))}</div></div>`;
}
function guestWords(){
  const data = passenger.get(passenger.paths()[0]), b = data.ticket, x = data.trip;
  return [`${t('Your ticket')}: ${countOf(b.people.length, '1 seat', '{n} seats')}, ${x.stops[b.from]} - ${x.stops[b.to]}, ${dayName(x.day)}`, `${t('Boat')}: ${x.boatName}`, `${t('Leaves from')}: ${leavesFrom(x.stops[b.from], data.place)}${b.from ? '' : `, ${x.leaves}`}`,
    `${t('Open your ticket:')} ${pageLink('t/' + b.code)}`, data.tracking ? `${t('Track the boat:')} ${data.tracking}` : '', data.agent.name].filter(Boolean).join('\n');
}
const agentDoes = {
  agentname: () => { const { agent } = passenger.get('/api/agent/me'); passenger.openForm({ title: 'Your business', fields: [{ id: 'business', label: 'Guesthouse or agency', type: 'text', value: agent.business }], check: v => v.business ? '' : 'Enter the name of your guesthouse or agency.', submit: v => sfSend('PUT', '/api/agent/me', v) }); },
  guestpicture: (_, b) => sendPicture(guestPicture, b, 'The picture could not be made. Check your connection and try again.'),
  guestshare: () => shareText(guestWords()),
  guestapp: app => {
    const to = passenger.get(passenger.paths()[0]).agent.guest, words = guestWords(), number = to && worldNumber(to);
    if(app === 'whatsapp'){ window.open(`https://wa.me/${number || ''}?text=${encodeURIComponent(words)}`, '_blank'); return; }
    navigator.clipboard?.writeText(words).then(() => showToast(t('Message copied. Paste it in the chat if it is empty.')), () => {});
    location.href = number ? `viber://chat?number=${encodeURIComponent('+' + number)}&draft=${encodeURIComponent(words)}` : `viber://forward?text=${encodeURIComponent(words)}`;
  },
};
