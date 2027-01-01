// Agents: guesthouses and ticket offices that sell seats to their guests.
// First the company's side (More > Agents, for the owner and managers), then
// the agent's own pages, which are part of the passenger pages in public.js.

const AGENT_QR = 'SEAFARE:AGENT:';
const agentsPath = more => `/api/agents/${CURRENT_BOAT_ID}${more || ''}`;
const agentOwes = a => bothWord(Math.max(0, a.owed), Math.max(0, a.owedUsd)), owesSome = a => a.owed > 0 || a.owedUsd > 0;
const agentGets = a => bothWord(Math.max(0, -a.owed), Math.max(0, -a.owedUsd)), getsSome = a => a.owed < 0 || a.owedUsd < 0; // the other way round
const AGENT_TYPES = [['guesthouse', 'Guesthouse'], ['agency', 'Agency or ticket office']];
const agentType = a => t((AGENT_TYPES.find(x => x[0] === a.type) || AGENT_TYPES[0])[1]);
const ticketsFor = o => `${countOf(o.tickets, '1 ticket', '{n} tickets')} ${countOf(o.guests, 'for 1 guest', 'for {n} guests')}`;
const countOpen = list => ({ tickets: list.length, guests: list.reduce((n, b) => n + b.seats, 0) });
const commWord = a => !a.commOn ? t('No commission')
  : a.locals === false ? (a.kind === 'pct' ? `${a.commUsd}%` : tf('{n} for each seat', { n: usdWord(a.commUsd) }))
  : a.kind === 'pct' ? (a.comm === a.commUsd ? `${a.comm}%` : tf('Local {a}, tourist {b}', { a: `${a.comm}%`, b: `${a.commUsd}%` })) : tf('{n} a seat', { n: tf('Local {a}, tourist {b}', { a: fmtMoney(a.comm), b: usdWord(a.commUsd) }) });
const limitWord = a => [a.limit ? fmtMoney(a.limit) : '', a.limitUsd ? usdWord(a.limitUsd) : ''].filter(Boolean).join(' + ');
const agentLink = () => siteLink('agent');
// The agent's share of these seats, the same as agent-rules.js on the server.
function agentShare(terms, seats){
  if(!terms.commOn) return { mvr: 0, usd: 0 };
  const of = usd => { const rate = usd ? terms.commUsd : terms.comm; return Math.round(seats.filter(s => s.usd === usd).reduce((n, s) => n + (terms.kind === 'pct' ? s.fare * rate / 100 : Math.min(rate, s.fare)), 0) * 100) / 100; };
  return { mvr: of(false), usd: of(true) };
}

/* ---------------- The company's side ---------------- */
const agents = createArea({
  tab: 'agents',
  source: (view, arg) => view ? agentsPath(`/${arg.split('|')[0]}`) : agentsPath(),
  screens: {
    '': agentList, agent: agentScreen,
    pay: (data, arg) => { const [mobile, cur] = arg.split('|'), usd = cur === 'usd'; return settlePage({
      key: `out|${arg}`, back: sfBack(arGo('agent', mobile), t('Back')), title: tf('Pay {name}', { name: data.agent.business || mobile }), amount: Math.max(0, -(usd ? data.sums.owedUsd : data.sums.owed)), usd, bank: data.bank,
      none: 'The agent has not added this bank account yet. Ask them to add it on their page.', path: agentsPath(`/${mobile}/payouts`), then: ['agent', mobile] }); },
    payment: (data, arg) => { const [mobile, id] = arg.split('|'); return paymentPage(data, id, { back: sfBack(arGo('agent', mobile), t('Back')), mobile, slip: agentsPath(`/${mobile}/payments/${id}/slip`) }); },
  },
  on: {
    ...settleDoes(() => agents),
    check: async (arg, b) => {
      const [mobile, id, ok] = arg.split('|');
      if(ok ? !(await agents.ask('Has the money arrived in the bank?', '', 'Approve')) : !(await agents.ask('The slip is not right?', t('The amount stays on the agent\u2019s account. They can send another slip.'), 'Ask for another slip'))) return;
      if(await agents.send('POST', agentsPath(`/${mobile}/payments/${id}/check`), { ok: !!ok }, { button: b, say: ok ? 'Approved' : 'The agent can send a new one' })) agents.go('agent', mobile); else agents.draw();
    },
    more: () => { if(fromSetup){ backToSettings(); return; } state.settingsTab = 'menu'; location.hash = 'settings'; },
    scan: () => scanAgentCode(),
    add: () => agents.openForm(addAgentForm()),
    terms: mobile => { const { agent, boats, islands } = agents.get(agentsPath(`/${mobile}`)); agents.openForm(agentTermsForm(agent, false, boats, islands)); },
    paid: mobile => agents.openForm(settleForm(mobile, agents.get(agentsPath(`/${mobile}`)).sums)),
    unpay: async (arg, b) => { const [mobile, id] = arg.split('|'); if(await agents.ask('Delete this payment?', t('The amount goes back on the account.'), 'Delete') && await agents.send('DELETE', agentsPath(`/${mobile}/payments/${id}`), {}, { button: b, say: 'Deleted' })) agents.go('agent', mobile); },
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
const scanAgentCode = () => openQrScanner({ title: 'Scan the agent\u2019s QR code', hint: 'The agent shows it on their page in seePlan.', wrong: 'That is not an agent\u2019s QR code.', onCode: text => {
      const m = new RegExp(`^${AGENT_QR}(\\d{7})$`).exec(String(text).trim());
      if(m) findAgent(m[1]).catch(e => { console.error('agent not found', e); alert(t(e.status && e.status < 500 ? e.message : 'Could not load. Check your connection and try again.')); });
      return !!m;
    } });
const addAgentForm = type => ({ title: type === 'guesthouse' ? 'Add a guesthouse' : 'Add an agent', save: 'Next', fields: [{ id: 'mobile', label: type === 'guesthouse' ? 'The guesthouse\u2019s mobile number' : 'The agent\u2019s mobile number', type: 'tel', hint: 'If they have not signed up yet, you can send them a link after this.' }],
  check: v => isValidMaldivesMobile(v.mobile.replace(/^\s*(\+|00)?960/, '')) ? '' : 'Check the mobile number.', submit: v => findAgent(v.mobile, type), done: () => {}, back: fromSetup ? backToSettings : null });
async function findAgent(mobile, type = 'guesthouse'){
  const x = await withRetries(signal => api(agentsPath(`/who/${encodeURIComponent(mobile)}`), { signal }), { retries: 1 });
  if(x.added){ showToast(t('This agent is already added')); agents.go('agent', x.mobile); return; }
  agents.openForm(agentTermsForm({ mobile: x.mobile, signedUp: !!x.agent, business: x.agent ? x.agent.business : '', name: x.agent ? x.agent.name : '', type: x.agent ? x.agent.type : type, boats: null, reach: 'all', islands: [], locals: true, commOn: (x.agent ? x.agent.type : type) === 'agency', pay: 'first', kind: 'pct', comm: '', commUsd: '', limit: '', limitUsd: '', seats: 10 }, true, x.boats, x.islands));
}
function agentTermsForm(a, isNew, boats, islands){
  const ticks = (id, list) => `<div id="sf-${id}">${list.map(([v, words, on]) => `<label class="fl-tick"><input type="checkbox" value="${esc(v)}" ${on ? 'checked' : ''}><span>${esc(words)}</span></label>`).join('')}</div>`;
  const ticked = id => [...document.querySelectorAll(`#sf-${id} input:checked`)].map(x => x.value);
  // An island they were given stays on the list when no trip goes there now.
  const places = [...islands, ...a.islands.filter(x => !islands.some(y => sameStop(x, y)))];
  const num = v => v || '', collects = a.collect === true, isOn = (id = 'commOn') => document.getElementById('sf-' + id).getAttribute('aria-checked') === 'true';
  return {
    title: isNew ? 'Add an agent' : 'What is agreed', sub: a.signedUp ? [a.business, a.name, a.mobile].filter(Boolean).join(', ') : a.mobile, save: isNew ? 'Add this agent' : 'Save',
    fields: [
      a.signedUp ? null : { id: 'type', label: 'Who is it?', type: 'select', value: a.type, options: AGENT_TYPES.map(([v, w]) => [v, t(w)]) },
      a.signedUp ? null : { id: 'business', label: 'Name of the guesthouse or agency', type: 'text', value: a.business },
      { id: 'where', label: 'Which boats can they sell?', type: 'select', value: a.boats ? 'some' : 'all', options: [['all', t('Full speedboat fleet')], ['some', t('Only certain speedboats')]] },
      { id: 'boats', type: 'html', html: ticks('boats', boats.map(b => [b.id, b.name, a.boats && a.boats.includes(b.id)])) },
      { id: 'reach', label: 'Which tickets can they sell?', type: 'select', value: a.reach, options: [['all', t('All tickets')], ['tickets', t('To or from certain islands')], ['trips', t('Trips that stop at an island')]] },
      { id: 'where-islands', type: 'html', html: `<div id="sf-places"><p class="fl-hint" id="sf-reach-hint"></p>${places.length ? ticks('islands', places.map(x => [x, x, a.islands.some(y => sameStop(x, y))])) : `<p class="fl-hint">${t('Your speedboats have no trips yet. Add the trips first.')}</p>`}</div>` },
      { id: 'who', type: 'html', html: `<div class="agent-comm"><button type="button" role="switch" class="fl-line sf-switch" id="sf-locals" aria-checked="${a.locals !== false}"><div><b>${t('Sell to locals')}</b><small>${t('Off: only tourist tickets, and they see no local prices.')}</small></div><i></i></button></div>` },
      { id: 'both', type: 'html', html: `<div class="agent-comm"><button type="button" role="switch" class="fl-line sf-switch" id="sf-commOn" aria-checked="${a.commOn}"><div><b>${t('Commission')}</b><small>${t('Off: they pay the full ticket price.')}</small></div><i></i></button></div>
        <div id="sf-comms"><label for="sf-kind">${t('How is it counted?')}</label><select id="sf-kind"><option value="pct">${t('A percentage of the price')}</option><option value="seat" ${a.kind === 'seat' ? 'selected' : ''}>${t('An amount for every seat')}</option></select><div class="sf-two"><div data-local><label for="sf-comm" id="sf-comm-label"></label><input type="text" inputmode="decimal" id="sf-comm" value="${esc(num(a.comm))}" autocomplete="off" placeholder="0"></div><div><label for="sf-commUsd" id="sf-commUsd-label"></label><input type="text" inputmode="decimal" id="sf-commUsd" value="${esc(num(a.commUsd))}" autocomplete="off" placeholder="0"></div></div></div>` },
      { id: 'pay', label: 'How does this agent pay?', type: 'select', value: a.pay, options: [['first', t('Pays first, then the ticket')], ['later', t('Ticket first, pays later')]] },
      { id: 'owe', type: 'html', html: `<div id="sf-owe"><p class="fl-hint">${t('The most this agent may owe you. Above this they pay first again.')}</p><div class="sf-two"><div data-local><label for="sf-limit">${t('Limit, MVR')}</label><input type="text" inputmode="decimal" id="sf-limit" value="${esc(num(a.limit))}" autocomplete="off" placeholder="0"></div><div><label for="sf-limitUsd">${t('Limit, USD')}</label><input type="text" inputmode="decimal" id="sf-limitUsd" value="${esc(num(a.limitUsd))}" autocomplete="off" placeholder="0"></div></div></div>` },
      { id: 'gets', type: 'html', html: `<div class="agent-comm"><button type="button" role="switch" class="fl-line sf-switch" id="sf-collect" aria-checked="${collects}"><div><b>${t('Customers pay to the agent\u2019s account')}</b><small>${t('Off: the app does not show their account to customers.')}</small></div><i></i></button><p class="fl-hint" id="sf-collect-hint">${t('The money goes to the agent first, and the agent pays you. Use it only for agents you trust.')}</p></div>` },
      { id: 'seats', label: 'Seats they can keep without paying', type: 'num', value: a.seats, hint: 'They go back on sale when they are not paid in time.' },
    ],
    wire: root => {
      const el = id => root.querySelector('#sf-' + id), show = () => {
        const pct = el('kind').value === 'pct';
        el('comm-label').textContent = t(pct ? 'Locals, %' : 'Locals, MVR'); el('commUsd-label').textContent = t(pct ? 'Tourists, %' : 'Tourists, USD');
        root.querySelectorAll('[data-local]').forEach(x => { x.hidden = !isOn('locals'); });
        el('comms').hidden = !isOn(); el('boats').hidden = el('where').value !== 'some';
        const reach = el('reach').value, one = ticked('islands'), name = one.length === 1 ? one[0] : ''; el('places').hidden = reach === 'all';
        el('reach-hint').textContent = reach === 'tickets' ? (name ? tf('From {place} to any island, and from any island to {place}.', { place: name }) : t('The guest gets on or off at one of these islands.')) : name ? tf('Any ticket on a trip that stops at {place}, also between other islands.', { place: name }) : t('Any ticket on a trip that stops at one of these islands, also between other islands.');
        el('owe').hidden = el('pay').value !== 'later'; el('collect-hint').hidden = !isOn('collect');
      };
      el('commOn').addEventListener('click', e => { e.currentTarget.setAttribute('aria-checked', !isOn()); show(); });
      el('locals').addEventListener('click', e => { e.currentTarget.setAttribute('aria-checked', !isOn('locals')); show(); });
      el('collect').addEventListener('click', e => { e.currentTarget.setAttribute('aria-checked', !isOn('collect')); show(); });
      if(el('type') && isNew) el('type').addEventListener('change', () => { el('commOn').setAttribute('aria-checked', el('type').value === 'agency'); show(); });
      el('where').addEventListener('change', show); el('reach').addEventListener('change', show); el('places').addEventListener('change', show); el('kind').addEventListener('change', show); el('pay').addEventListener('change', show); show();
    },
    submit: v => { const box = id => document.getElementById('sf-' + id).value.replace(/[,\s%]/g, ''); return sfSend('PUT', agentsPath(`/${a.mobile}`), { type: a.type, ...v, where: undefined, boats: v.where === 'some' ? ticked('boats') : null, islands: ticked('islands'), locals: isOn('locals'), collect: isOn('collect'), commOn: isOn(), kind: box('kind'), comm: box('comm'), commUsd: box('commUsd'), limit: box('limit'), limitUsd: box('limitUsd') }); },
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
  const pill = a => a.toCheck ? fleetPill('pending', t('Slip to check')) : a.status === 'paused' ? fleetPill('bad', t('Paused')) : a.status === 'gone' ? fleetPill('bad', t('Removed')) : !a.signedUp ? fleetPill('pending', t('Not signed up')) : '';
  const line = a => sfLine(a.business || a.mobile, [a.mobile, a.seats ? countOf(a.seats, '1 seat sold', '{n} seats sold') : t('No seats sold yet'), owesSome(a) ? tf('owes {n}', { n: `${agentOwes(a)} (${ticketsFor(a.open)})` }) : '', getsSome(a) ? tf('you owe {n}', { n: agentGets(a) }) : ''].filter(Boolean).join(', '), pill(a), arGo('agent', a.mobile));
  const all = f => data.agents.reduce((n, a) => n + Math.max(0, f(a)), 0), owed = [all(a => a.owed), all(a => a.owedUsd)], owe = [all(a => -a.owed), all(a => -a.owedUsd)];
  const open = { tickets: all(a => a.open.tickets), guests: all(a => a.open.guests) };
  return `${sfBack(arDo('more'), t(fromSetup ? 'Setup' : 'More'))}<h2>${t('Agents')}</h2><p class="sub">${t('Guesthouses and ticket offices that book seats on your speedboats for their guests.')}</p>
    ${data.open ? '' : `<div class="fl-stop"><b>${t('Booking by agents is not open right now')}</b>${t('seePlan has switched it off. You can still add agents.')}</div>`}
    ${owed[0] || owed[1] || owe[0] || owe[1] ? sfSums([owed[0] || owed[1] ? [t('Agents owe you'), bothWord(...owed), 'big'] : null, open.tickets ? [t('Not paid yet'), ticketsFor(open)] : null, owe[0] || owe[1] ? [t('You owe agents'), bothWord(...owe)] : null]) : ''}
    ${sfList(data.agents.map(line)) || sfEmpty(t('No agents yet. Add one with their QR code or mobile number.'))}
    <div class="fl-stack">${sfBtn(t('Scan their QR code'), arDo('scan'), 'btn-primary btn-lg')}${sfBtn(t('Add with a mobile number'), arDo('add'))}</div>`;
}
const agentBookingPill = b => b.status === 'cancelled' ? fleetPill('bad', t('Cancelled')) : b.paid ? fleetPill('delivered', t(b.onAccount ? 'On account' : 'Paid')) : fleetPill('pending', t(b.hasSlip ? 'Slip sent' : b.guestPaid ? 'Guest paid' : b.guestSlip ? 'Check the slip' : 'Not paid'));
const agentBookingLine = (b, attr) => sfLine(b.name, `${listedWay(b)}, ${dayName(b.day)}, ${b.leaves}, ${b.hire ? hireWhole(b.seats) : countOf(b.seats, '1 seat', '{n} seats')}`, agentBookingPill(b), attr);
// A payment as `out` sees it: did it leave this side? `p.amount` below zero: the company paid the agent.
const paidOut = p => p.amount < 0 || p.amountUsd < 0, paidSum = p => bothWord(Math.abs(p.amount), Math.abs(p.amountUsd));
const paymentPill = p => p.status === 'wait' ? fleetPill('pending', t('Being checked')) : p.status === 'no' ? fleetPill('bad', t('Not accepted')) : '';
const paymentLine = (p, who, attr) => sfLine(paidSum(p), [t(paidOut(p) === (who === 'company') ? 'You paid' : 'You got'), fleetWhen(p.at), t(p.method === 'cash' ? 'Cash' : 'Bank transfer')].join(', '), paymentPill(p), attr);
function paymentPage(data, id, { back, mobile, slip }){
  const p = data.payments.find(x => x.id === id), company = !!mobile;
  if(!p) return `${back}${sfEmpty(t('This is no longer here.'))}`;
  return `${back}<div class="fl-top" style="margin-bottom:12px;"><div><h2>${esc(paidSum(p))}</h2><small>${t(paidOut(p) === company ? 'You paid' : 'You got')}</small></div>${paymentPill(p)}</div>
    ${sfSums([[t('Date'), fleetWhen(p.at)], [t('Payment'), t(p.method === 'cash' ? 'Cash' : 'Bank transfer')], p.by ? [t('Entered by'), p.by] : null])}
    ${p.hasSlip ? `<div id="agent-slip">${sfBtn(t('See the payment slip'), `${arDo('setsee', slip)} style="width:100%;margin-bottom:12px;"`)}</div>` : ''}
    ${company ? `<div class="fl-stack">${p.status === 'wait' ? sfBtn(t('Approve the payment'), arDo('check', `${mobile}|${id}|yes`), 'btn-primary btn-lg') + sfBtn(t('The slip is not right'), arDo('check', `${mobile}|${id}`)) : sfBtn(t('Delete this payment'), arDo('unpay', `${mobile}|${id}`), 'btn-danger')}</div>` : ''}`;
}
// The tickets that are not paid for yet, with how many guests are on each.
const openTicketLines = (list, attr) => list.length ? sfGroup(tf('Not paid yet: {n}', { n: ticketsFor(countOpen(list)) })) + sfList(list.slice(0, 100).map(b => sfLine(b.name, `${listedWay(b)}, ${dayName(b.day)}, ${b.boatName}, ${countOf(b.seats, '1 guest', '{n} guests')}`, `<span class="end">${esc(bothWord(b.open, b.openUsd))}</span>`, attr && attr(b)))) : '';
const ticketsWord = a => a.reach === 'all' ? t('All tickets') : tf(a.reach === 'tickets' ? 'To or from {n}' : 'Trips that stop at {n}', { n: a.islands.join(', ') });
const guestsWord = a => t(a.locals === false ? 'Tourists only' : 'Tourists and locals');
const boatsWord = names => names.length ? names.join(', ') : t('Full speedboat fleet');

/* ---- Paying all that is owed by bank transfer, with a slip that must match ---- */
const settling = { key: '', id: '', photo: '', busy: false, wrong: '', run: null, page: null };
const settleClear = more => Object.assign(settling, { photo: '', busy: false, wrong: '', run: null }, more);
function settlePage(o){
  if(settling.key !== o.key) settleClear({ key: o.key, id: newEntryId() });
  settling.page = o;
  const account = o.usd ? o.bank.usd : o.bank.number, word = o.usd ? usdWord : fmtMoney;
  const row = (label, v) => v ? `<button type="button" class="fl-line" ${arDo('copy', v)}><div><small>${t(label)}</small><b>${esc(v)}</b></div><span class="end">${t('Copy')}</span></button>` : '';
  const pick = words => sfBtn(t(words), `${arDo('setpick')} style="width:100%;"`, 'btn-primary btn-lg');
  if(!o.amount) return `${o.back}<h2>${esc(o.title)}</h2>${sfEmpty(t('There is nothing to pay.'))}`;
  return `${o.back}<h2>${esc(o.title)}</h2>
    <div class="fl-card pay-total"><span>${t('To pay')}</span><b>${esc(word(o.amount))}</b>${o.sub ? `<span>${esc(o.sub)}</span>` : ''}</div>
    ${!account ? `<div class="fl-stop"><b>${t('No bank account')}</b>${t(o.none)}</div>` : `${sfGroup(t('Pay to this account'))}${sfList([row('Account name', o.bank.name), row(o.usd ? 'USD account number' : 'Account number', account), row(o.usd ? 'Amount, USD' : 'Amount, MVR', String(o.amount))].filter(Boolean))}
    ${sfGroup(t('Payment slip'))}<div class="fl-card"><input type="file" accept="image/*" id="settle-file" ${arDo('setfile')} style="display:none;">
      ${settling.busy ? `<p class="sub" role="status" style="margin:0;">${t('Checking the amount and account number\u2026')}</p>`
        : settling.photo ? `<img class="fl-photo" src="${settling.photo}" alt="${t('Payment slip')}"><p class="slip-ok">${fleetPill('delivered', t('Amount and account match'))}</p><div class="fl-stack">${sfBtn(t('Send the slip'), arDo('setsend'), 'btn-primary btn-lg')}${sfBtn(t('Choose another photo'), arDo('setpick'))}</div>`
        : settling.wrong ? `${slipRefusal(settling.wrong, 'It was not uploaded, because it does not match this payment.')}${pick('Choose another photo')}`
        : `<p class="sub" style="margin:0 0 12px;">${t('After you have paid, add a photo or screenshot of the bank transfer. The amount and account number must match.')}</p>${pick('Add the payment slip')}`}</div>`}`;
}
function settleDoes(area){ return {
  copy: v => copyText(v),
  setsee: (path, b) => showPhotoIn(document.getElementById('agent-slip'), path, b),
  setpick: () => document.getElementById('settle-file').click(),
  setfile: async (_, input) => {
    const file = input.files[0], { page } = settling;
    if(!file) return;
    settleClear(); settling.busy = true;
    const mine = settling.run = {}; // a later photo wins
    area().draw();
    let photo = '', wrong = '';
    try{ photo = await compressImageToDataUrl(file, 1400, 0.6); wrong = await slipWrong(file, [{ amount: page.amount, account: String(page.usd ? page.bank.usd : page.bank.number), word: (page.usd ? usdWord : fmtMoney)(page.amount), usd: page.usd }]); }
    catch(e){ console.error('slip not checked', e); wrong = t(photo ? 'The slip could not be checked. Check your connection and try again.' : 'That photo can\u2019t be used. Try another one.'); }
    if(settling.run !== mine) return;
    settleClear({ photo: wrong ? '' : photo, wrong });
    area().draw();
  },
  setsend: async (_, b) => {
    const { page, id, photo } = settling;
    if(!(await area().send('POST', page.path, { id, usd: page.usd, amount: page.amount, photo }, { button: b, say: 'Sent', slow: true }))) return area().draw();
    settleClear({ key: '' }); area().go(...page.then);
  },
}; }
function agentScreen(data, mobile){
  const a = data.agent, s = data.sums, on = a.status === 'active', waits = data.payments.filter(p => p.status === 'wait');
  const names = a.boats ? data.boats.filter(b => a.boats.includes(b.id)).map(b => b.name) : [];
  return `${sfBack(arGo(''), t('Agents'))}
    <div class="fl-top" style="margin-bottom:12px;"><div><h2>${esc(a.business || a.mobile)}</h2><small>${esc([agentType(a), a.name].filter(Boolean).join(', '))}</small><small>${telLink(a.mobile)}</small></div>${on ? '' : fleetPill('bad', t(a.status === 'gone' ? 'Removed' : 'Paused'))}</div>
    ${a.signedUp ? '' : `<div class="fl-card send-card"><b class="week-name">${t('Not signed up yet')}</b><p class="sub" style="margin:2px 0 12px;">${t('Send the link. They sign up with this mobile number and can book at once.')}</p><div class="fl-pair" style="margin:0;"><button type="button" class="btn btn-app" ${arDo('whatsapp', mobile)}>${appIcon('whatsapp')}WhatsApp</button><button type="button" class="btn btn-app" ${arDo('viber', mobile)}>${appIcon('viber')}Viber</button></div></div>`}
    ${waits.length ? sfGroup(t('Payments to check')) + sfList(waits.map(p => paymentLine(p, 'company', arGo('payment', `${mobile}|${p.id}`)))) : ''}
    ${sfSums([[t('Seats sold'), s.seats], a.commOn || s.earned || s.earnedUsd ? [t('Commission earned'), bothWord(s.earned, s.earnedUsd)] : null, owesSome(s) || !getsSome(s) ? [t('Owes you'), agentOwes(s), 'sum big'] : null, getsSome(s) ? [t('You owe'), agentGets(s), 'sum big'] : null])}
    ${s.owed < 0 ? sfBtn(tf('Pay {n} to the agent', { n: fmtMoney(-s.owed) }), `${arGo('pay', `${mobile}|mvr`)} style="width:100%;margin-bottom:12px;"`, 'btn-primary btn-lg') : ''}${s.owedUsd < 0 ? sfBtn(tf('Pay {n} to the agent', { n: usdWord(-s.owedUsd) }), `${arGo('pay', `${mobile}|usd`)} style="width:100%;margin-bottom:12px;"`, 'btn-primary btn-lg') : ''}
    ${owesSome(s) && !waits.length ? sfBtn(t('The agent paid'), `${arDo('paid', mobile)} style="width:100%;margin-bottom:12px;"`, 'btn-primary btn-lg') : ''}
    ${openTicketLines(data.open)}
    ${sfGroup(t('What is agreed'))}${sfSums([[t('Sells for'), a.boats && !names.length ? t('No boat') : boatsWord(names)], [t('Tickets'), ticketsWord(a)], [t('Guests'), guestsWord(a)], [t('Commission'), commWord(a)], [t('Payment'), t(a.pay === 'later' ? 'Pays later' : 'Pays first')], a.pay === 'later' ? [t('May owe up to'), limitWord(a)] : null, a.collect ? [t('Customers pay'), t('To the agent\u2019s account')] : null, [t('Seats without paying'), a.seats]])}
    ${sfBtn(t('Change'), `${arDo('terms', mobile)} style="width:100%;margin-bottom:14px;"`)}
    ${data.bookings.length ? sfGroup(t('Bookings')) + sfList(data.bookings.slice(0, 30).map(b => agentBookingLine(b))) : ''}
    ${data.payments.length ? sfGroup(t('Payments')) + sfList(data.payments.map(p => paymentLine(p, 'company', arGo('payment', `${mobile}|${p.id}`)))) : ''}
    <div class="fl-stack" style="margin-top:14px;">${on ? sfBtn(t('Pause this agent'), arDo('status', `${mobile}|paused`)) : sfBtn(t('Turn on again'), arDo('status', `${mobile}|active`), 'btn-primary')}${a.status === 'gone' ? '' : sfBtn(t('Remove this agent'), arDo('status', `${mobile}|gone`), 'btn-danger')}</div>`;
}

/* ---------------- The agent's own pages ---------------- */
const AGENT_GATE = {
  step: 'mobile', mobile: '', until: 0, timer: null, isNew: false, split: true, at: '/api/customer', more: () => ({}),
  hint: 'New here? We send a code to this number.', links: [], other: () => {},
  enter: async data => { keepCustomer({ token: data.token, name: data.name, mobile: data.mobile }); passenger.stale(); passenger.go('agent'); },
};
const AGENT_VIEWS = { '': 'agent', bookings: 'agentbookings', company: 'agentcompany', book: '', hire: 'hire' };
const agentSource = (view, arg) => ({ agent: '/api/agent/me', agentbookings: '/api/agent/bookings', agentcompany: `/api/agent/companies/${String(arg).split('|')[0]}`, agentpay: `/api/agent/companies/${String(arg).split('|')[0]}`, agentpayment: `/api/agent/companies/${String(arg).split('|')[0]}` })[view];
const businessFields = a => [
  { id: 'type', label: 'Who are you?', type: 'select', value: a.type || 'guesthouse', options: AGENT_TYPES.map(([v, w]) => [v, t(w)]) },
  { id: 'business', label: 'Name of the guesthouse or agency', type: 'text', value: a.business, hint: 'Boat owners and your guests see this name.' },
  { id: 'bankName', label: 'Name on the bank account', type: 'text', value: a.bank && a.bank.name },
  { id: 'number', label: 'Account number, MVR', type: 'text', max: 30, value: a.bank && a.bank.number },
  { id: 'usd', label: 'Account number, USD (optional)', type: 'text', max: 30, value: a.bank && a.bank.usd, hint: 'A company that owes you money pays it here. Guests see it only when a boat owner allows them to pay to your account.' },
];
const businessCheck = v => !v.business ? 'Enter the name of your guesthouse or agency.' : !v.bankName ? 'Enter the name on the bank account.' : !v.number && !v.usd ? 'Enter the account number.' : '';
const businessSend = v => ({ type: v.type, business: v.business, bank: { name: v.bankName, number: v.number, usd: v.usd } });
function agentHome(data){
  const a = data.agent, back = sfBack(arDo('open', 'org'), t('Back')), out = `<button type="button" class="btn-link" ${arDo('noticeset')}>${t('Notification settings')}</button><button type="button" class="btn-link" ${arDo('signout')}>${t('Log out')}</button>`;
  if(!a) return `${back}<h2>${t('Your business')}</h2>
    <form id="agent-name" class="sf-card" novalidate>${businessFields({}).map(formField).join('')}<div class="pin-error" id="agent-error" role="alert"></div><button type="submit" class="btn btn-primary btn-lg">${t('Save')}</button></form><div class="fl-stack">${out}</div>`;
  const some = data.companies.some(c => c.status === 'active'), unpaid = data.companies.reduce((n, c) => n + c.unpaid, 0);
  const line = c => sfLine(c.company, [c.commOn ? `${t('Commission')}: ${commWord(c)}` : '', owesSome(c) ? tf('you owe {n}', { n: agentOwes(c) }) : '', getsSome(c) ? tf('owes you {n}', { n: agentGets(c) }) : ''].filter(Boolean).join(', '), c.status !== 'active' ? fleetPill('bad', t(c.status === 'gone' ? 'Removed' : 'Paused')) : '', arGo('agentcompany', c.id));
  const code = `<div class="ticket-code agent-code">${qrPicture(AGENT_QR + data.mobile)}<b>${esc(data.mobile)}</b><small>${t('The owner or manager scans this, or adds your mobile number.')}</small></div>`;
  return `${back}<div class="fl-top" style="margin-bottom:12px;"><div><h2>${esc(a.business)}</h2><small>${esc([a.name, data.mobile].filter(Boolean).join(', '))}</small></div><button type="button" class="btn-link" ${arDo('agentname')}>${t('Change')}</button></div>
    ${data.open || !some ? '' : `<div class="fl-stop"><b>${t('Booking by agents is not open right now')}</b>${t('Your bookings and tickets still work.')}</div>`}
    ${some ? `<div class="fl-stack" style="margin-bottom:14px;">${data.open ? sfBtn(t('Book seats for a guest'), arDo('open', 'agent/book'), 'btn-primary btn-lg') : ''}${data.open && data.hire ? sfBtn(t('Hire a whole boat'), arDo('open', 'agent/hire')) : ''}${sfBtn(unpaid ? `${t('My bookings')} (${tf('{n} not paid', { n: unpaid })})` : t('My bookings'), arDo('open', 'agent/bookings'))}</div>`
      : data.companies.length ? '' : `<div class="fl-card"><b class="week-name">${t('No boat has added you yet')}</b><p class="sub" style="margin:4px 0 0;">${t('Show this QR code to the owner or manager of the boat. When they have added you, you can book seats here.')}</p></div>`}
    ${data.companies.length ? sfGroup(t('Boats you sell for')) + sfList(data.companies.map(line)) : ''}
    ${data.companies.length ? `<details class="sf-details"><summary>${t('My QR code')}</summary>${code}</details>` : `<div class="fl-card">${code}</div>`}<div class="fl-stack">${out}</div>`;
}
function agentBookings(data){
  const next = data.bookings.filter(b => b.day >= data.today && b.status !== 'cancelled'), old = data.bookings.filter(b => !next.includes(b)), line = b => agentBookingLine(b, arDo('open', `t/${b.code}`));
  return `${sfBack(arDo('open', 'agent'), t('Back'))}<h2>${t('My bookings')}</h2>${hireWaiting(data)}${sfList(next.map(line)) || sfEmpty(t('No bookings yet.'))}${old.length ? sfGroup(t('Earlier and cancelled')) + sfList(old.map(line)) : ''}
    ${sfBtn(t('Book seats for a guest'), `${arDo('open', 'agent/book')} style="width:100%;margin-top:14px;"`)}`;
}
function agentCompany(data){
  const a = data.link, s = data.sums, waits = data.payments.some(p => p.status === 'wait'), can = [['mvr', s.owed, fmtMoney], ['usd', s.owedUsd, usdWord]].filter(([cur, n]) => n > 0 && !data.payments.some(p => p.status === 'wait' && (cur === 'usd' ? p.amountUsd : p.amount)));
  return `${sfBack(arDo('open', 'agent'), t('Back'))}<div class="fl-top" style="margin-bottom:12px;"><div><h2>${esc(data.company)}</h2><small>${telLink(data.contact)}</small></div>${a.status !== 'active' ? fleetPill('bad', t(a.status === 'gone' ? 'Removed' : 'Paused')) : ''}</div>
    ${sfSums([[t('Seats sold'), s.seats], a.commOn || s.earned || s.earnedUsd ? [t('Commission earned'), bothWord(s.earned, s.earnedUsd)] : null, a.pay === 'later' || owesSome(s) ? [t('You owe'), agentOwes(s), 'sum big'] : null, getsSome(s) ? [t('They owe you'), agentGets(s), 'sum big'] : null, a.pay === 'later' ? [t('You may owe up to'), limitWord(a)] : null])}
    ${waits ? `<div class="fl-card"><b class="week-name">${t('Thank you. The boat is checking your payment.')}</b></div>` : ''}
    ${can.map(([cur, n, word]) => sfBtn(tf('Pay {n}', { n: word(n) }), `${arGo('agentpay', `${data.id}|${cur}`)} style="width:100%;margin-bottom:12px;"`, 'btn-primary btn-lg')).join('')}
    ${openTicketLines(data.open, b => arDo('open', `t/${b.code}`))}
    ${sfGroup(t('What is agreed'))}${sfSums([[t('You sell for'), a.boats && !data.boats.length ? t('No boat') : boatsWord(data.boats)], [t('Tickets'), ticketsWord(a)], [t('Guests'), guestsWord(a)], [t('Commission'), commWord(a)], [t('Payment'), t(a.pay === 'later' ? 'You pay later' : 'You pay for each booking')], a.collect ? [t('Customers pay'), t('To your account')] : null])}
    ${data.payments.length ? sfGroup(t('Payments')) + sfList(data.payments.map(p => paymentLine(p, 'agent', arGo('agentpayment', `${data.id}|${p.id}`)))) : ''}
    ${data.bookings.length ? sfGroup(t('Bookings')) + sfList(data.bookings.slice(0, 30).map(b => agentBookingLine(b, arDo('open', `t/${b.code}`)))) : ''}`;
}
const agentPay = (data, arg) => { const [org, cur] = arg.split('|'), usd = cur === 'usd'; return settlePage({
  key: `in|${arg}`, back: sfBack(arGo('agentcompany', org), t('Back')), title: tf('Pay {name}', { name: data.company }), sub: data.open.length ? ticketsFor(countOpen(data.open.filter(b => usd ? b.openUsd : b.open))) : '', amount: Math.max(0, usd ? data.sums.owedUsd : data.sums.owed), usd, bank: data.bank,
  none: 'Call the boat to ask where to pay.', path: `/api/agent/companies/${org}/payments`, then: ['agentcompany', org] }); };
const agentPayment = (data, arg) => { const [org, id] = arg.split('|'); return paymentPage(data, id, { back: sfBack(arGo('agentcompany', org), t('Back')), slip: `/api/agent/companies/${org}/payments/${id}/slip` }); };
function wireAgent(root){
  root.querySelector('#agent-name')?.addEventListener('submit', async e => {
    e.preventDefault();
    const v = Object.fromEntries(['type', 'business', 'bankName', 'number', 'usd'].map(k => [k, document.getElementById('sf-' + k).value.trim()])), fail = x => { const el = document.getElementById('agent-error'); if(el) el.textContent = t(x); };
    if(businessCheck(v)) return fail(businessCheck(v));
    if(!(await passenger.send('PUT', '/api/agent/me', businessSend(v), { button: e.target.querySelector('.btn-primary'), no: x => fail(x.status && x.status < 500 ? x.message : 'Could not save. Check your connection and try again.') }))) return; // what was written stays
    await passenger.refresh();
    passenger.draw();
  });
}
// What an agent adds to the form for the passengers, and how it is sent.
function agentBooks(x){
  const terms = x.terms, keeps = x.holdHours === 1 ? t('We keep the seats for 1 hour. Pay by bank transfer and send a photo of the slip.') : tf('We keep the seats for {n} hours. Pay by bank transfer and send a photo of the slip.', { n: x.holdHours });
  const byLink = method => method === 'link';
  const boatNote = terms.pay === 'later' ? tf('You get the ticket at once. You owe {a} now and may owe up to {b}.', { a: x.who === 'tourists' && !owesSome(terms) ? usdWord(0) : agentOwes(terms), b: limitWord(terms) }) : keeps;
  return {
    guest: true,
    method: terms.collect ? { label: 'How does the guest pay you?', value: 'link', options: [['link', t('To my account, with a payment link')], ['', t('In another way')]], hint: '' } : null,
    after: (seats, method) => {
      const share = agentShare(terms, seats), sum = usd => seats.filter(s => s.usd === usd).reduce((n, s) => n + s.fare, 0), due = bothWord(sum(false) - share.mvr, sum(true) - share.usd);
      return [share.mvr || share.usd ? tf('Your commission: {n}.', { n: bothWord(share.mvr, share.usd) }) : '', tf(terms.pay === 'later' ? 'On your account: {n}.' : 'You pay the boat: {n}.', { n: due })].filter(Boolean).join(' ');
    },
    note: method => byLink(method) ? tf(x.holdHours === 1 ? 'You send the link next. We keep the seats for 1 hour, until the guest sends the slip.' : 'You send the link next. We keep the seats for {n} hours, until the guest sends the slip.', { n: x.holdHours }) : boatNote,
    submit: async ({ method, ...body }) => {
      if(byLink(method)) body.collect = true;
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
  const share = g.commission || g.commissionUsd;
  return sfSums([share ? [t('Price for the guest'), bothWord(g.price, g.priceUsd)] : null, share ? [t('Your commission'), bothWord(g.commission, g.commissionUsd)] : null, [t(g.onAccount ? 'On your account' : b.paid ? 'You paid the boat' : 'You pay the boat'), bothWord(b.total, b.totalUsd), share ? 'sum' : '']]);
}
// A guest who pays to the agent's account: what the agent does with it, before
// the agent pays the boat. '' when this is done or not agreed for the booking.
function agentCollects(data){
  const g = data.agent, b = data.ticket, sum = bothWord(g.price, g.priceUsd);
  if(!g.collect || b.paid || b.status === 'cancelled') return '';
  if(g.guestPaid) return '';
  const got = `<div class="fl-stack" style="margin-bottom:14px;">${g.guestSlip ? sfBtn(t('Approve, the money is there'), arDo('guestgot', b.code), 'btn-primary btn-lg') + sfBtn(t('The slip is not right'), arDo('guestno', b.code)) : ''}</div>`;
  const total = `<div class="fl-card pay-total"><span>${t('The guest pays you')}</span><b>${esc(sum)}</b></div>`;
  if(g.guestSlip) return `${total}<div class="fl-stop"><b>${t('The guest sent a payment slip')}</b>${t('Look in your bank first. Approve it only when the money is there.')}</div><div id="agent-slip">${sfBtn(t('See the payment slip'), `${arDo('setsee', `/api/agent/bookings/${b.code}/slip`)} style="width:100%;margin-bottom:12px;"`)}</div>${got}`;
  return `${g.guestRefused ? `<p class="fl-hint" style="margin:0 0 12px;">${t('You did not accept the last slip. The guest can send another one.')}</p>` : ''}${b.keepUntil ? `<div class="fl-stop"><b>${esc(tf('The guest pays before: {time}', { time: fleetWhen(b.keepUntil) }))}</b>${t('Then the seats go back on sale.')}</div>` : ''}${total}
    <div class="fl-card send-card"><b class="week-name">${t('Send the payment link to your guest')}</b><p class="sub" style="margin:2px 0 12px;">${t('It shows the price and your bank account. The guest pays and sends the slip, and you approve it here.')}</p>
    <div class="fl-pair" style="margin-bottom:10px;"><button type="button" class="btn btn-app" ${arDo('guestapp', 'whatsapp')}>${appIcon('whatsapp')}WhatsApp</button><button type="button" class="btn btn-app" ${arDo('guestapp', 'viber')}>${appIcon('viber')}Viber</button></div>${sfBtn(t('Another way'), `${arDo('guestshare')} style="width:100%;"`)}</div>
    ${sfBtn(t('The guest paid me in another way'), `${arDo('guestgot', b.code)} style="width:100%;margin-bottom:14px;"`)}`;
}
const guestPicture = { name: '', html: '', qr: '', file: null, making: null };
function agentSend(data, card){
  const { ticket: b } = data, html = ticketCard({ ...card, qr: '<img data-qr alt="">', side: `<i>${t('Paid')}</i>`, under: [t('Show this when you board.'), data.tracking ? `${t('Track the boat:')} ${data.tracking}` : '', `${tf('Questions? Call {name}:', { name: data.agent.name })} ${data.agent.mobile}`] });
  if(html !== guestPicture.html || !(guestPicture.file || guestPicture.making)){ Object.assign(guestPicture, { html, name: `seePlan ${t('Ticket')} ${b.code}`, qr: 'SEAFARE:' + b.code }); makePicture(guestPicture); }
  return `<div class="fl-card send-card"><b class="week-name">${t('Send the ticket to your guest')}</b><p class="sub" style="margin:2px 0 12px;">${t(data.agent.collect ? 'The guest does not see your commission.' : data.agent.commission || data.agent.commissionUsd ? 'The guest does not see the price or your commission.' : 'The guest does not see the price.')}</p>
    <div class="fl-pair" style="margin-bottom:10px;"><button type="button" class="btn btn-app" ${arDo('guestapp', 'whatsapp')}>${appIcon('whatsapp')}WhatsApp</button><button type="button" class="btn btn-app" ${arDo('guestapp', 'viber')}>${appIcon('viber')}Viber</button></div>
    <div class="fl-pair" style="margin:0;">${sfBtn(t('Save as image'), arDo('guestpicture'))}${sfBtn(t('Another way'), arDo('guestshare'))}</div></div>`;
}
function guestWords(){
  const data = passenger.get(passenger.paths()[0]), b = data.ticket, x = data.trip;
  const pays = data.agent.collect && !data.agent.guestPaid && !b.paid;
  return [`${t(pays ? 'Your booking' : 'Your ticket')}: ${data.hire ? hireWhole(b.people.length) : countOf(b.people.length, '1 seat', '{n} seats')}, ${bookedWords(x, b)}, ${dayName(x.day)}`, `${t('Boat')}: ${x.boatName}`, `${t('Leaves from')}: ${leavesFrom(x.stops[b.from], data.place)}${b.from ? '' : `, ${x.leaves}`}`,
    pays ? `${tf('To pay: {n}.', { n: bothWord(data.agent.price, data.agent.priceUsd) })} ${t('Open this link to pay:')} ${pageLink('t/' + b.code)}` : `${t('Open your ticket:')} ${pageLink('t/' + b.code)}`, data.tracking ? `${t('Track the boat:')} ${data.tracking}` : '', data.agent.name].filter(Boolean).join('\n');
}
const agentDoes = {
  ...settleDoes(() => passenger),
  agentname: () => { const { agent } = passenger.get('/api/agent/me'); passenger.openForm({ title: 'Your business', fields: businessFields(agent), check: businessCheck, submit: v => sfSend('PUT', '/api/agent/me', businessSend(v)) }); },
  guestgot: async (code, b) => {
    const { agent: g } = passenger.get(passenger.paths()[0]);
    if(!(await passenger.ask('Do you have the guest\u2019s money?', bothWord(g.price, g.priceUsd), 'Yes, I have it'))) return;
    const r = await passenger.send('POST', `/api/agent/bookings/${code}/got`, {}, { button: b, say: '' });
    if(r){ passenger.clear(); showToast(t(r.issued ? 'Ticket issued' : 'Now pay the boat')); }
    passenger.draw();
  },
  guestno: async (code, b) => { if(await passenger.ask('The slip is not right?', t('This photo is removed. The guest sees that the slip was not accepted and can send a new one.'), 'Ask for another slip')) passenger.act('POST', `/api/agent/bookings/${code}/refuse`, {}, { button: b, say: 'The guest can send a new slip' }); },
  guestpicture: (_, b) => sendPicture(guestPicture, b, 'The picture could not be made. Check your connection and try again.'),
  guestshare: () => shareText(guestWords()),
  guestapp: app => {
    const to = passenger.get(passenger.paths()[0]).agent.guest, words = guestWords(), number = to && worldNumber(to);
    if(app === 'whatsapp'){ window.open(`https://wa.me/${number || ''}?text=${encodeURIComponent(words)}`, '_blank'); return; }
    navigator.clipboard?.writeText(words).then(() => showToast(t('Message copied. Paste it in the chat if it is empty.')), () => {});
    location.href = number ? `viber://chat?number=${encodeURIComponent('+' + number)}&draft=${encodeURIComponent(words)}` : `viber://forward?text=${encodeURIComponent(words)}`;
  },
};
