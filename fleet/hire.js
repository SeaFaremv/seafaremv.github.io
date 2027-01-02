// Private hire: one customer takes the whole boat for one price. For the boat:
// the requests, a hire for somebody who calls, and the prices in the settings.
// For customers and agents: asking for a boat, and the page of that request.
// Once accepted it is a trip with a ticket like any other (booking.js, public.js).

const HIRE_WHO = [['local', 'Locals'], ['tourist', 'Tourists'], ['both', 'Locals and tourists']];
const hireWho = who => t(HIRE_WHO.find(x => x[0] === who)[1]), waitWord = n => countOf(n, '1 hour', '{n} hours');
const hireWhole = n => `${t('Whole boat')}, ${countOf(n, '1 guest', '{n} guests')}`;
const hireWhen = h => `${dayName(h.day)}, ${h.leaves}`;
// The way of a booking: there and back again is written in full.
const bookedStops = (x, b) => x.stops[b.from] === x.stops[b.to] ? x.stops.slice(b.from, b.to + 1) : [x.stops[b.from], x.stops[b.to]];
const bookedWay = (x, b) => sfWay(bookedStops(x, b)), bookedWords = (x, b) => bookedStops(x, b).join(' - ');
const listedWay = b => sfWay(b.hire && b.hire.back ? [b.from, b.to, b.from] : [b.from, b.to]);

/* ---------------- What is asked for ---------------- */
// The same questions for a customer and for the boat. `v` keeps the answers.
const hireAsk = { from: '', to: '', day: '', leaves: '09:00', guests: '', who: 'local', back: 'no', wait: '3' };
const hireNew = {}, hireRate = {}; // the boat's own form, and the price being changed
function hireFields(v, stops, who){
  const f = (id, label, type, more) => formField({ id: `h-${id}`, label, type, value: v[id], ...more });
  return `${placeFields(v, [[['from', 'From'], ['to', 'To']]], stops)}
    <div class="sf-two"><div>${f('day', 'Day', 'date')}</div><div>${f('leaves', 'Leaves at', 'time')}</div></div>
    <div class="sf-two"><div>${f('guests', 'How many guests?', 'num')}</div><div>${f('who', 'Who travels?', 'select', { options: (who || HIRE_WHO).map(([k, w]) => [k, t(w)]) })}</div></div>
    <p class="fl-hint" id="hire-both" hidden>${t('A group with tourists pays the tourist price.')}</p>
    <div class="sf-two"><div>${f('back', 'One way or return?', 'select', { options: [['no', t('One way')], ['yes', t('Return')]] })}</div><div id="hire-wait">${f('wait', 'Hours the boat waits', 'num')}</div></div>`;
}
function wireHireFields(root, v, after){
  const el = id => root.querySelector(`#sf-h-${id}`), ids = ['day', 'leaves', 'guests', 'who', 'back', 'wait'];
  const read = () => {
    for(const id of ids) v[id] = el(id).value.trim();
    root.querySelector('#hire-both').hidden = v.who !== 'both'; root.querySelector('#hire-wait').hidden = v.back !== 'yes';
    after?.();
  };
  ids.forEach(id => { el(id).addEventListener('input', read); el(id).addEventListener('change', read); });
  el('day').min = todayHere();
  wirePlaceFields(root, after);
  read();
}
const hireBody = v => ({ from: v.from, to: v.to, day: v.day, leaves: v.leaves, guests: Number(v.guests) || 0, who: v.who, back: v.back === 'yes', wait: v.back === 'yes' ? Number(v.wait) : 0 });
const hireWrong = v => !v.from || !v.to ? 'Choose from and to.' : samePlace(v.from, v.to) ? 'Choose two different places.' : !v.day || !v.leaves ? 'Choose the day and time.' : passed(v) ? 'This time has passed. Choose another day or time.'
  : !(Number(v.guests) > 0) ? 'Enter how many guests.' : v.back === 'yes' && !/^\d{1,2}$/.test(v.wait) ? 'Enter how many hours the boat waits.' : '';
const hireSums = h => [[t('From and to'), sfWay(h.stops)], [t('Leaves'), hireWhen(h)], [t('Guests'), `${h.guests}, ${hireWho(h.who)}`], h.back ? [t('The boat waits'), waitWord(h.wait)] : null];
// What is agreed when plans change.
const hireRuleRows = r => [r.deposit < 100 ? tf('Pay {n}% to confirm the hire, and the rest before boarding.', { n: r.deposit }) : t('Pay all of it to confirm the hire.'),
  tf(r.deposit < 100 ? 'Cancel more than {n} hours before: full refund. After that the boat keeps the deposit.' : 'Cancel more than {n} hours before: full refund. After that there is no refund.', { n: r.free }), t('If the boat cancels, you get a full refund or a new date.')];
const hireRuleBox = (r, open) => `<details class="sf-details rule-box" ${open ? 'open' : ''}><summary>${t('Payment and cancelling')}</summary>${hireRuleRows(r).map(x => `<p class="sub" style="margin:6px 0;">${esc(x)}</p>`).join('')}</details>`;

/* ---------------- The boat: requests ---------------- */
const hiresPath = () => speedPath('/hires');
const hireNow = id => (booking.get(hiresPath()) || { hires: [] }).hires.find(h => h.id === id);
function hirePill(h){
  const x = h.trip;
  if(h.status === 'asked') return fleetPill('pending', t('Answer'));
  if(h.status === 'priced') return fleetPill('pending', t('Price sent'));
  if(!x) return fleetPill('bad', t({ refused: 'Refused', ended: 'No answer', dropped: 'Taken back' }[h.status] || 'Ended'));
  if(x.off || x.status === 'cancelled') return fleetPill('bad', t(x.ended === 'late' ? 'Not paid in time' : 'Cancelled'));
  if(x.status === 'done') return fleetPill('loaded', t('Finished'));
  return x.paid ? fleetPill('delivered', t('Paid')) : x.hasSlip ? fleetPill('pending', t('Slip sent')) : x.got ? fleetPill('delivered', t('Deposit paid')) : fleetPill('pending', t('Not paid'));
}
const hirePrice = h => h.price === null ? t('You set the price') : priceWord(h.price, h.usd);
function hiresScreen(data){
  const line = h => sfLine(h.agentName ? `${h.name} (${h.agentName})` : h.name, `${[sfWay(h.stops), hireWhen(h), h.boatName, countOf(h.guests, '1 guest', '{n} guests'), hirePrice(h)].join(', ')}`, hirePill(h), h.trip ? arGo('trip', h.id) : arGo('hire', h.id));
  const gone = h => !['asked', 'priced'].includes(h.status) && (!h.trip || h.trip.off || ['done', 'cancelled'].includes(h.trip.status));
  const part = (title, is) => data.hires.some(is) ? sfGroup(t(title)) + sfList(data.hires.filter(is).map(line)) : '', { on } = data.settings;
  return `${sfBack(arGo(''), t('Speedboat booking'))}<h2>${t('Private hire')}</h2><p class="sub">${t('One customer takes the whole boat for one price.')}</p>
    ${on ? '' : `<div class="fl-stop"><b>${t('Private hire is switched off')}</b>${t(data.lead ? 'Switch it on and set your prices first.' : 'The owner or a manager can switch it on.')}</div>`}
    ${part('Waiting for your answer', h => h.status === 'asked')}${part('Waiting for the customer', h => h.status === 'priced')}${part('Coming hires', h => h.status === 'open' && !gone(h))}
    ${on && !data.hires.some(h => !gone(h)) ? sfEmpty(t('No hires yet. Customers and agents ask here, or you add one.')) : ''}
    ${part('Earlier and cancelled', gone)}
    ${on ? `<div class="sf-foot page-foot">${sfBtn(t('Add a hire'), arDo('hireadd'), 'btn-primary btn-lg')}</div>` : ''}`;
}
function hireScreen(data, id){
  const h = data.hires.find(x => x.id === id), back = sfBack(arGo('hires'), t('Private hire'));
  if(!h) return `${back}${sfEmpty(t('This is no longer here.'))}`;
  const asked = h.status === 'asked', { clash } = h;
  return `${back}<div class="fl-top" style="margin-bottom:10px;"><div><h2>${esc(h.name)}</h2><small>${telLink(h.mobile)}</small><small>${esc([h.boatName, h.agentName].filter(Boolean).join(', '))}</small></div>${hirePill(h)}</div>
    ${asked || h.status === 'priced' ? `<p class="fl-hint" style="margin:0 0 10px;">${esc(tf(asked ? 'Answer before {time}. After that the request ends.' : 'The customer answers before {time}. The boat is kept until then.', { time: fleetWhen(h.answerBy) }))}</p>` : ''}
    ${sfSums([...hireSums(h), h.note ? [t('Note'), h.note] : null, [t('Price'), hirePrice(h), 'sum big']])}
    ${clash ? `<div class="fl-stop"><b>${t(clash.hired ? 'The boat is hired at that time already' : clash.late ? 'The boat can\u2019t be in time for a trip with bookings' : 'The boat has a trip with bookings at that time')}</b>${esc([clash.stops.length ? sfWay(clash.stops) : '', hireWhen(clash)].filter(Boolean).join(', '))}. ${t(clash.hired ? 'You can accept this only when that hire is gone.' : 'Change the departure of that trip, move the passengers or cancel it. Then accept this hire.')}</div>` : ''}
    ${h.reason && h.status === 'refused' ? `<p class="fl-hint">${esc(tf('Reason: {why}', { why: h.reason }))}</p>` : ''}
    ${clash ? '' : asked && h.price !== null ? `<p class="fl-hint" style="margin:0 0 12px;">${t('This is your price for this route. When you accept, the customer pays and the boat is kept for 24 hours.')}</p>` : asked ? `<p class="fl-hint" style="margin:0 0 12px;">${t('You have no price for this. Send one, and the customer accepts it or not.')}</p>` : ''}
    ${asked || h.status === 'priced' ? `<div class="sf-foot page-foot">${clash ? `<div class="fl-pair">${sfBtn(t('Refuse'), arDo('hireno', id))}${sfBtn(t(clash.hired ? 'Open that hire' : 'Open that trip'), arGo(clash.stops.length ? 'trip' : 'hire', clash.id), 'btn-primary')}</div>` : asked && h.price !== null ? `<div class="fl-pair">${sfBtn(t('Refuse'), arDo('hireno', id))}${sfBtn(t('Accept'), arDo('hireyes', id), 'btn-primary')}</div>${sfBtn(t('Send another price'), `${arDo('hireprice', id)} style="width:100%;"`)}`
      : `<div class="fl-pair">${sfBtn(t('Refuse'), arDo('hireno', id))}${sfBtn(t(asked ? 'Send the price' : 'Change the price'), arDo('hireprice', id), 'btn-primary')}</div>`}</div>` : ''}`;
}
// A price by the boat's list, as the server works it out (hire-rules.js).
function hireListed(rates, v){
  const at = rates.filter(r => r.boatId === v.boat), r = v.from && v.to && (at.find(x => sameStop(x.from, v.from) && sameStop(x.to, v.to)) || at.find(x => x.both && sameStop(x.from, v.to) && sameStop(x.to, v.from)));
  if(!r) return null;
  const usd = v.who !== 'local', back = v.back === 'yes', base = r[`${usd ? 'usd' : 'local'}${back ? 'Back' : ''}`], more = back ? Math.max(0, Number(v.wait) - r.wait) : 0, hour = r[usd ? 'hourUsd' : 'hour'];
  return !base || (more && !hour) ? null : Math.round((base + more * (hour || 0)) * 100) / 100;
}
function hireForm(data){
  const stops = data.rates.flatMap(r => [r.from, r.to]).filter((s, i, all) => all.findIndex(x => sameStop(x, s)) === i), boats = data.boats.filter(b => b.seats), id = newEntryId();
  Object.assign(hireNew, { ...hireAsk, from: '', to: '', day: todayHere(), guests: '', boat: boats[0] && boats[0].id });
  let typed = false; // their own price stays when something else changes
  return {
    title: 'Add a hire', sub: t('For somebody who calls. The boat is kept, and you send the payment link next.'), save: 'Add the hire', back: () => booking.closeForm(),
    fields: [
      boats.length > 1 ? { id: 'boat', label: 'Boat', type: 'select', value: hireNew.boat, options: boats.map(b => [b.id, `${b.name}, ${countOf(b.seats, '1 seat', '{n} seats')}`]) } : null,
      { id: 'ask', type: 'html', html: hireFields(hireNew, stops) },
      { id: 'name', label: 'Name of the customer', type: 'text' }, { id: 'mobile', label: 'Mobile number', type: 'tel' }, { id: 'note', label: 'Note (optional)', type: 'text', max: 200 },
      { id: 'money', type: 'html', foot: true, html: `<div class="sf-two hire-price"><div>${formField({ id: 'price', label: 'Full price', type: 'num', value: '' })}</div><div>${formField({ id: 'cur', label: 'Currency', type: 'select', value: 'mvr', options: [['mvr', 'MVR'], ['usd', 'USD']] })}</div></div>` },
    ],
    wire: root => {
      const price = root.querySelector('#sf-price'), cur = root.querySelector('#sf-cur'), boat = root.querySelector('#sf-boat');
      const list = () => { if(boat) hireNew.boat = boat.value; if(!typed){ price.value = hireListed(data.rates, hireNew) || ''; cur.value = hireNew.who === 'local' ? 'mvr' : 'usd'; } };
      price.addEventListener('input', () => { typed = price.value.trim() !== ''; });
      cur.addEventListener('change', () => { typed = true; });
      boat?.addEventListener('change', list);
      wireHireFields(root, hireNew, list);
    },
    check: v => hireWrong(hireNew) || (!v.name ? 'Enter the name.' : v.mobile.replace(/\D/g, '').length < 7 ? 'Check the mobile number.' : !(Number(document.getElementById('sf-price').value.replace(/[,\s]/g, '')) > 0) ? 'Enter the price.' : ''),
    submit: v => sfSend('POST', hiresPath(), { id, boatId: hireNew.boat, ...hireBody(hireNew), name: v.name, mobile: v.mobile, note: v.note, price: Number(document.getElementById('sf-price').value.replace(/[,\s]/g, '')), usd: document.getElementById('sf-cur').value === 'usd' }),
    done: answer => { showToast(t('The boat is hired')); booking.closeForm(); fleet.loadedAt = 0; booking.go('ticket', `${answer.id}|${answer.id}`); },
  };
}

/* ---------------- The settings ---------------- */
function hireSettings(data, boatId){
  const { settings: s } = data, boats = boatId ? data.boats.filter(b => b.id === boatId) : data.boats;
  const pick = (id, label, act, list, v, hint) => `<label for="${id}">${t(label)}</label><select id="${id}" ${arDo(act)}>${list.map(([k, w]) => `<option value="${esc(k)}" ${k === v ? 'selected' : ''}>${esc(w)}</option>`).join('')}</select><p class="fl-hint">${t(hint)}</p>`;
  // `value` of an option: the setting and what it becomes.
  const choose = (k, label, list, hint) => pick(`hire-${k}`, label, 'hirerule', list.map(([v, w]) => [`${k}|${JSON.stringify(v)}`, t(w)]), `${k}|${JSON.stringify(s[k])}`, hint);
  const sums = r => [r.local || r.usd ? `${t('One way')}: ${[r.local && fmtMoney(r.local), r.usd && usdWord(r.usd)].filter(Boolean).join(', ')}` : '', r.localBack || r.usdBack ? `${t('Return')}: ${[r.localBack && fmtMoney(r.localBack), r.usdBack && usdWord(r.usdBack)].filter(Boolean).join(', ')}` : ''].filter(Boolean).join('. ');
  return `${fromMore ? setupBack() : sfBack(arGo('hires'), t('Private hire'))}<h2>${t(fromMore ? 'Private hire' : 'Private hire settings')}</h2><p class="sub">${t('One customer takes the whole boat for one price.')}</p>
    ${sfList([`<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${s.on}" ${arDo('hireon')}><div><b>${t('Take private hires')}</b><small>${t(s.on ? 'Customers and your agents can ask for your boats.' : 'Off: nobody can ask for a boat.')}</small></div><i></i></button>`])}
    ${!s.on ? '' : `${data.boats.some(b => b.seats) ? '' : `<div class="fl-stop"><b>${t('Set up the boat seats first')}</b>${t('Customers see a boat when it has enough seats.')}</div>`}
    ${boats.map(b => `${sfGroup(boats.length > 1 ? tf('Prices of {boat}', { boat: b.name }) : t('Your prices'))}${sfList(data.rates.filter(r => r.boatId === b.id).map(r => sfLine(sfWay(r.both ? [`${r.from} \u21c4 ${r.to}`] : [r.from, r.to]), sums(r), '', arDo('hirerate', `${b.id}|${r.id}`))))}
      ${sfBtn(t('Add a route'), `${arDo('hirerate', `${b.id}|`)} style="width:100%;margin-bottom:14px;"`)}`).join('')}
    <p class="fl-hint" style="margin:0 0 14px;">${t('Customers and agents see these prices and can\u2019t change them. For any other route they can still ask, and you send the price.')}</p>
    ${sfGroup(t('Payment and cancelling'))}<div class="sf-card">${pick('hire-deposit', 'Deposit to confirm', 'hiredeposit', [[25, '25%'], [30, '30%'], [50, '50%'], [75, '75%'], [100, t('100%, all of it')]], s.deposit, 'The rest is paid before boarding. Agents who pay later pay no deposit.')}
      ${pick('hire-free', 'Free cancelling for the customer', 'hirefree', [[24, t('Up to 24 hours before')], [48, t('Up to 48 hours before')], [72, t('Up to 72 hours before')], [168, t('Up to 7 days before')]], s.free, 'After that you keep the deposit. If you cancel, the customer gets everything back or a new date.')}</div>
    <p class="fl-hint" style="margin:0 0 14px;">${t('New rules are for requests from now on.')}</p>
    ${sfGroup(t('If the boat has a scheduled trip at that time'))}<div class="sf-card">
      ${choose('empty', 'Nobody has booked the trip', [['ask', 'Ask me: new time or cancel'], ['go', 'Cancel the trip without asking'], ['keep', 'Keep the trip, no hire then']], 'This is when you accept a hire. It also counts when the boat can\u2019t be back in time for the trip. With \u201cKeep the trip\u201d customers don\u2019t see the boat for that time.')}
      ${choose('back', 'The hire is not paid or the customer cancels', [[true, 'Put the trip back on sale'], [false, 'Leave it cancelled']], 'Only for trips that were cancelled for that hire.')}
      ${choose('booked', 'Somebody has booked the trip', [['hide', 'Don\u2019t show the boat'], ['ask', 'Customers can still ask']], 'Booked passengers are never cancelled by the app. Move them or cancel that trip first, then accept the hire.')}</div>
    ${sfGroup(t('If the boat is hired already'))}<div class="sf-card">
      ${choose('hired', 'Other customers, for that time', [['hide', 'Don\u2019t show the boat'], ['ask', 'They can still ask']], 'You can accept a second hire only when the first one is gone.')}
      ${choose('gap', 'Free time before and after a hire', [[0, 'None'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [180, '3 hours']], 'No other trip or hire in that time. Your daily and weekly plan leaves out its trips then too.')}</div>`}`;
}
function hireRateForm(data, boatId, id){
  const r = data.rates.find(x => x.id === id), b = data.boats.find(x => x.id === boatId), stops = boatStops(booking.get(speedPath()) || { routes: [] });
  Object.assign(hireRate, { from: r ? r.from : '', to: r ? r.to : '', fromIn: '', toIn: '' });
  const two = (...list) => ({ id: `row-${list[0].id}`, type: 'html', html: `<div class="sf-two">${list.map(f => `<div>${formField(f)}</div>`).join('')}</div>` }), num = (k, label, hint) => ({ id: `r-${k}`, label, type: 'num', value: r && r[k] !== null ? r[k] : '', hint });
  const val = k => document.getElementById(`sf-r-${k}`).value.replace(/[,\s]/g, '');
  return {
    title: r ? 'Change the prices' : 'Add a route', sub: `${b.name}. ${t('For the whole boat. Leave a price empty to send it yourself each time.')}`,
    fields: [
      { id: 'way', type: 'html', html: placeFields(hireRate, [[['from', 'From'], ['to', 'To']]], stops, stops.length ? 'Your islands' : undefined) },
      { id: 'both', label: 'The same price the other way?', type: 'select', value: r && !r.both ? 'no' : 'yes', options: [['yes', t('Yes, both ways')], ['no', t('No, only this way')]] },
      { id: 'one', type: 'html', html: `<b class="week-name">${t('One way')}</b>` }, two(num('local', 'Locals, MVR'), num('usd', 'Tourists, USD')),
      { id: 'ret', type: 'html', html: `<b class="week-name">${t('Return')}</b>` }, two(num('localBack', 'Locals, MVR'), num('usdBack', 'Tourists, USD')),
      { id: 'wait', label: 'Waiting hours in the return price', type: 'num', value: r ? r.wait : 3 },
      { id: 'more', type: 'html', html: `<b class="week-name">${t('Each extra hour of waiting')}</b>` }, two(num('hour', 'Locals, MVR'), num('hourUsd', 'Tourists, USD')),
      { id: 'mins', label: 'How long is one way, in minutes?', type: 'num', value: r ? r.mins : 60, hint: 'So we know when the boat is free again.' },
    ],
    wire: root => wirePlaceFields(root),
    check: () => !hireRate.from || !hireRate.to ? 'Choose from and to.' : samePlace(hireRate.from, hireRate.to) ? 'Choose two different places.' : '',
    submit: v => sfSend('PUT', speedPath(`/hire-rates/${id || newEntryId()}`), { boatId, from: hireRate.from, to: hireRate.to, both: v.both === 'yes', wait: v.wait, mins: v.mins, ...Object.fromEntries(['local', 'usd', 'localBack', 'usdBack', 'hour', 'hourUsd'].map(k => [k, val(k)])) }),
    remove: r ? { label: 'Delete this route', ask: 'Delete these prices?', more: 'Hires that are booked already stay as they are.', path: speedPath(`/hire-rates/${id}`) } : null,
  };
}
const hireSave = (more, b) => booking.act('PUT', speedPath('/hire-settings'), { ...booking.get(hiresPath()).settings, ...more }, { button: b });
const hireDo = {
  hireset: () => { fromMore = false; booking.go('hireset'); },
  hireon: (_, b) => hireSave({ on: b.getAttribute('aria-checked') !== 'true' }, b),
  hiredeposit: v => hireSave({ deposit: Number(v) }), hirefree: v => hireSave({ free: Number(v) }),
  hirerule: v => { const [k, x] = v.split('|'); hireSave({ [k]: JSON.parse(x) }); },
  hirerate: arg => { const [boat, id] = arg.split('|'); booking.openForm(hireRateForm(booking.get(hiresPath()), boat, id)); },
  hireadd: () => { const data = booking.get(hiresPath()); if(!data.boats.some(b => b.seats)){ alert(t('Set up the boat seats first.')); return; } booking.openForm(hireForm(data)); },
  hireyes: async (id, b) => {
    const h = hireNow(id);
    if(!(await booking.ask('Accept this hire?', `${h.name}, ${hirePrice(h)}\n${sfWay(h.stops)}\n${hireWhen(h)}, ${h.boatName}\n\n${t('The customer is told and pays within 24 hours.')}`, 'Yes, accept'))) return;
    const r = await booking.send('POST', speedPath(`/hires/${id}/answer`), { yes: true }, { button: b, say: 'Accepted' });
    fleet.loadedAt = 0;
    if(r) booking.go('trip', id); else booking.draw();
  },
  hireno: id => { const h = hireNow(id); booking.openForm({ title: 'Refuse this hire', sub: `${h.name}, ${hireWhen(h)}`, save: 'Refuse', fields: [{ id: 'reason', label: 'Reason (optional)', type: 'text', max: 60, hint: 'The customer sees this.' }],
    submit: v => sfSend('POST', speedPath(`/hires/${id}/answer`), { yes: false, reason: v.reason }), done: () => { showToast(t('The customer is told')); booking.closeForm(); } }); },
  hireprice: id => { const h = hireNow(id); booking.openForm({ title: 'Send the price', sub: `${sfWay(h.stops)}, ${hireWhen(h)}. ${hireWhole(h.guests)}, ${hireWho(h.who)}`, save: 'Send the price',
    fields: [{ id: 'price', label: 'Price for the whole boat', type: 'num', value: h.price === null ? '' : h.price }, { id: 'cur', label: 'Currency', type: 'select', value: h.usd ? 'usd' : 'mvr', options: [['mvr', 'MVR'], ['usd', 'USD']], hint: 'The customer accepts it or not, within 24 hours. The boat is kept until then.' }],
    check: v => Number(v.price) > 0 ? '' : 'Enter the price.',
    submit: v => sfSend('POST', speedPath(`/hires/${id}/answer`), { yes: true, price: Number(v.price), usd: v.cur === 'usd' }),
    done: answer => { showToast(t(answer.sent ? 'Price sent' : 'Accepted')); booking.closeForm(); if(!answer.sent) booking.go('trip', id); } }); },
  payall: async (id, b) => {
    const x = openTicket().b, { price, paid, usd } = x.hire, all = Math.round((hireDue(x) - paid) * 100) / 100;
    const method = await askChoice(t('Is all of it paid?'), `${priceWord(all, usd)}${all < price ? '' : `, ${t('the whole price')}`}`, [{ label: t('Yes, in cash'), value: 'cash' }, { label: t('Yes, in the bank'), value: 'transfer' }]);
    if(method) booking.act('POST', speedPath(`/bookings/${id}/pay`), { method, all: true }, { button: b, say: 'Marked as paid' });
  },
  depositslip: (id, b) => showPhotoIn(document.getElementById('deposit-box'), speedPath(`/bookings/${id}/slip?deposit=1`), b),
  hirewant: async (id, b) => {
    const { want } = booking.get(tripPath(id)), off = booking.get(tripPath(id)).trip.status === 'cancelled';
    if(!(await booking.ask('Use the new date?', hireWhen(want), 'Yes, use it'))) return;
    if(await booking.send(off ? 'POST' : 'PUT', `${tripPath(id)}/${off ? 'reschedule' : 'time'}`, { day: want.day, leaves: want.leaves }, { button: b, say: 'Saved' })) fleet.loadedAt = 0;
    booking.draw();
  },
};
// On the first page: the way to the requests.
// Who may answer hires has them behind this line; the others see them with the trips.
const hiresApart = data => !!data.hires && ((data.hires.on && hasPart('hire')) || data.hires.n || data.trips.some(x => x.hire));
const hireToday = data => { const n = data.trips.filter(x => x.hire && !['cancelled', 'done'].includes(x.status)).length; return n ? countOf(n, '1 hire on this day', '{n} hires on this day') : ''; };
const hireLine = data => hiresApart(data) ? `<div class="hire-line">${sfList([sfLine(t('Private hire'), [data.hires.n ? countOf(data.hires.n, '1 request waits for your answer', '{n} requests wait for your answer') : '', hireToday(data)].filter(Boolean).join('. ') || t('Requests and hires of the whole boat'), data.hires.n ? fleetPill('pending', t('Answer')) : '', arGo('hires'))])}</div>` : '';
// On the trip: a new date the customer asks for.
const hireWant = (data, id) => data.want && isTripLead() && ['open', 'cancelled'].includes(data.trip.status) ? `<div class="fl-card plan-card"><b class="week-name">${t('The customer asks for a new date')}</b><p class="sub" style="margin:4px 0 12px;">${esc(hireWhen(data.want))}</p>${sfBtn(t('Use this date'), `${arDo('hirewant', id)} style="width:100%;"`, 'btn-primary')}</div>` : '';
// What the boat gets for the whole hire: without the agent's share.
const hireDue = b => Math.round((b.total + b.totalUsd - (b.commission || 0) - (b.commissionUsd || 0)) * 100) / 100;
// On the ticket, for the boat.
function hireMoney(b){
  const h = b.hire, part = h.deposit > 0, due = hireDue(b), word = n => priceWord(n, h.usd);
  return sfSums([[t('Price'), word(h.price)], b.commission || b.commissionUsd ? [t('Commission of the agent'), bothWord(b.commission, b.commissionUsd)] : null, part ? [`${t('Deposit')}, ${h.pct}%`, `${word(h.deposit)}${h.got ? `, ${t('paid')}` : ''}`] : null,
    b.paidAt ? [t('Paid'), `${word(due)}, ${t(b.onAccount ? 'On the agent\u2019s account' : b.method === 'transfer' ? 'Bank transfer' : 'Cash')}, ${fleetWhen(b.paidAt)}`, 'sum'] : [t('Left to pay'), word(Math.round((due - h.paid) * 100) / 100), 'sum'],
    b.status === 'cancelled' && b.refund + b.refundUsd ? [t(b.onAccount ? 'Taken off the account' : b.agent ? 'You owe the agent' : b.refundedAt ? 'Refunded' : 'Money to give back'), bothWord(b.refund, b.refundUsd)] : null,
    [t('Guests'), `${h.guests}, ${hireWho(h.who)}`], h.back ? [t('The boat waits'), waitWord(h.wait)] : null, h.note ? [t('Note'), h.note] : null, [t('Ticket code'), spaced(b.code)], [t(b.agent ? 'Agent' : 'Added by'), b.isPublic ? t('Asked by the customer') : b.by]])
    + (h.hasDepositSlip ? `<div id="deposit-box">${sfBtn(t('See the slip of the deposit'), `${arDo('depositslip', b.id)} style="width:100%;margin-bottom:12px;"`)}</div>` : '');
}

/* ---------------- Customers and agents ---------------- */
const hireApi = more => `${trip4.agent ? '/api/agent/hire' : '/api/public/hire'}${more}`;
const hireSource = (view, arg) => {
  if(view === 'hire') return hireApi(trip4.boat ? `?boat=${encodeURIComponent(trip4.boat)}` : '');
  if(view === 'hireboats') return hireApi(`/boats?${new URLSearchParams({ ...hireBody(hireAsk), back: hireAsk.back === 'yes' ? '1' : '', ...(trip4.boat && { boat: trip4.boat }) })}`);
  return null;
};
// The button on the page where seats are booked.
const hireButton = data => data.hire ? `<button type="button" class="fl-card fl-tap hire-tap" ${arGo('hire')}><div class="fl-top"><span class="ic">${uiIcon('speed')}</span><div><b>${t('Hire a boat')}</b><small>${t('The whole boat for your group, at one price')}</small></div>${uiIcon('chev', 'chev')}</div></button>` : '';
function hireAskScreen(data){
  if(!hireAsk.day || hireAsk.day < data.today) hireAsk.day = dayPlus(data.today, 1);
  return `${sfBack(trip4.agent ? arDo('open', 'agent') : arGo(''), t('Back'))}<h2>${t('Hire a boat')}</h2><p>${t('The whole boat for your group, at one price. Nobody else is on it.')}</p>
    ${data.open ? `<form id="hire-ask" class="sf-card" novalidate>${hireFields(hireAsk, data.stops)}<div class="pin-error" id="hire-error" role="alert"></div><button type="submit" class="btn btn-primary btn-lg">${t('See the boats')}</button></form>` : sfEmpty(t('No boat can be hired here right now.'))}`;
}
const hireLineWords = v => `${sfWay(v.back === 'yes' ? [v.from, v.to, v.from] : [v.from, v.to])}, ${hireWhen(v)}, ${countOf(Number(v.guests), '1 guest', '{n} guests')}`;
function hireBoats(data){
  const card = b => `<button type="button" class="fl-card fl-tap trip-shade" ${arDo('hireboat', b.id)}><div class="fl-top"><div><b>${esc(b.name)}</b><small>${esc([b.company === b.name ? '' : b.company, countOf(b.seats, '1 seat', '{n} seats')].filter(Boolean).join(', '))}</small>${b.busy ? `<small>${t('Has another trip at that time. The boat decides.')}</small>` : ''}${b.commission ? `<small>${esc(tf('Your commission: {n}.', { n: priceWord(b.commission, b.usd) }))}</small>` : ''}</div><b class="hire-cost${b.price === null ? ' none' : ''}">${esc(b.price === null ? t('The boat will send the price') : priceWord(b.price, b.usd))}</b></div></button>`;
  return `${sfBack(arGo('hire'), t('Back'))}<h2>${t('Boats you can hire')}</h2><p>${esc(hireLineWords(hireAsk))}</p>
    ${data.boats.map(card).join('') || sfEmpty(t('No boat is free for this. Try another time or fewer guests.'))}
    ${data.boats.length ? `<p class="fl-hint">${t('The price is for the whole boat. The boat answers your request within 24 hours.')}</p>` : ''}`;
}
function hireRequestForm(b){
  const id = newEntryId(), agent = trip4.agent, me = agent ? {} : customerNow() || {}, v = { ...hireAsk };
  return {
    title: 'Ask for this boat', sub: `${b.name}. ${hireLineWords(v)}`, save: 'Send the request',
    fields: [
      { id: 'name', label: agent ? 'Name of the guest' : 'Full name', type: 'text', value: me.name }, { id: 'mobile', label: agent ? 'Guest\u2019s mobile number (optional)' : 'Mobile number', type: 'tel', value: me.mobile },
      { id: 'note', label: 'Note for the boat (optional)', type: 'text', max: 200 }, { id: 'rules', type: 'html', html: hireRuleBox(b.terms) },
      { id: 'sum', type: 'html', foot: true, html: `<div class="load-total"><span>${t('Price')}</span><b>${esc(b.price === null ? t('The boat will send it') : priceWord(b.price, b.usd))}</b></div><p class="fl-hint" style="margin-top:0;">${t('You pay nothing now. The boat answers first.')}</p>` },
    ],
    check: x => !x.name ? 'Enter the name.' : agent && !x.mobile ? '' : x.mobile.replace(/\D/g, '').length < 7 ? 'Check the mobile number.' : '',
    submit: x => sfSend('POST', hireApi(''), { id, boatId: b.id, ...hireBody(v), name: x.name, mobile: x.mobile, note: x.note }),
    done: answer => { if(!agent) keepTicket({ code: answer.code, title: `${sfWay([v.from, v.to])}, ${v.day}`, day: v.day }); showToast(t('Request sent')); location.hash = `t/${answer.code}`; },
  };
}
// Requests that are no trip yet, in the list of somebody's tickets.
const hireWaiting = data => (data.hires || []).length ? sfGroup(t('Boats you asked for')) + sfList(data.hires.map(h => sfLine(sfWay(h.stops), `${hireWhen(h)}, ${h.boatName}${h.agent ? `, ${h.name}` : ''}`, h.status === 'priced' ? fleetPill('pending', t('Your answer')) : h.status === 'asked' ? fleetPill('pending', t('Waiting')) : fleetPill('bad', t(h.status === 'refused' ? 'Refused' : 'Ended')), arDo('open', `t/${h.code}`)))) : '';
// The page of a request that is no trip (yet).
function hireRequestPage(data){
  const h = data.hire, mine = h.agent && h.agent.mine, back = mine ? sfBack(arDo('open', 'agent/bookings'), t('My bookings')) : sfBack(arDo('open', 'book'), t('Book a speedboat'));
  const pill = { asked: ['pending', 'Waiting'], priced: ['pending', 'Your answer'], refused: ['bad', 'Refused'], ended: ['bad', 'Ended'], dropped: ['bad', 'Taken back'] }[h.status] || ['pending', 'Waiting'];
  const say = (title, more) => `<div class="fl-card plan-card"><b class="week-name">${esc(title)}</b><p class="sub" style="margin:4px 0 0;">${esc(more)}</p></div>`;
  const words = { asked: () => say(t('The boat has your request'), tf('It answers before {time}. You see it here and get a notification.', { time: fleetWhen(h.answerBy) })),
    priced: () => h.signIn ? say(t('The boat sent a price'), h.agent ? t('Ask the agent who booked it for you.') : t('Sign in with your mobile number to see it.')) : `<div class="fl-card pay-total"><span>${t('Price for the whole boat')}</span><b>${esc(priceWord(h.price, h.usd))}</b><span>${esc(tf('Answer before {time}. The boat is kept for you until then.', { time: fleetWhen(h.answerBy) }))}</span></div>`,
    refused: () => say(t('The boat can\u2019t do this hire'), h.reason ? tf('Reason: {why}', { why: h.reason }) : t('Try another boat or time.')),
    ended: () => say(t('This request has ended'), t(h.reason === 'boat' ? 'The boat did not answer in 24 hours. Try another boat.' : 'The price was not accepted in time. You can ask again.')),
    dropped: () => say(t('You took this request back'), t('You can ask again at any time.')) }[h.status];
  const live = ['asked', 'priced'].includes(h.status), may = !h.signIn;
  return `${back}<div class="fl-top" style="margin-bottom:12px;"><div><h2 style="margin:0;">${t('Private hire')}</h2><small>${esc(h.boatName)}</small></div>${fleetPill(pill[0], t(pill[1]))}</div>
    ${words ? words() : ''}${sfSums([...hireSums(h), h.name ? [t('Name'), h.name] : null, h.note ? [t('Note'), h.note] : null, h.status === 'asked' && may ? [t('Price'), h.price === null ? t('The boat will send it') : priceWord(h.price, h.usd), 'sum big'] : null])}
    ${live ? hireRuleBox(h.terms) : ''}${data.contact && (!h.agent || mine) ? `<p class="fl-hint" style="margin:0 0 12px;">${t('Questions? Call the boat:')} ${telLink(data.contact)}</p>` : ''}
    <div class="fl-stack">${!live ? (h.agent && !mine ? '' : sfBtn(t('Hire a boat'), arDo('hireagain'), 'btn-primary btn-lg')) : !may ? (h.agent ? '' : sfBtn(t('Sign in'), arDo('plansign', h.code), 'btn-primary btn-lg')) : `${h.status === 'priced' ? sfBtn(t('Accept the price'), arDo('hiretake', h.code), 'btn-primary btn-lg') : ''}${sfBtn(t(h.status === 'priced' ? 'No, thank you' : 'Take the request back'), arDo('hiredrop', h.code))}`}</div>`;
}
// On the ticket of a hire: the money, what is agreed and what can still be done.
function hireUnder(data){
  const { hire: h, may, ticket: b, trip: x, agent: g } = data, live = b.status !== 'cancelled', word = n => priceWord(n, h.usd), sum = live && h.price && !(g && b.paid) ? sfSums([g ? null : [t('Price for the whole boat'), word(h.price)], h.deposit && (h.got || !b.paid) ? [`${t('Deposit')}, ${h.pct}%`, `${word(h.deposit)}${h.got ? `, ${t('paid')}` : ''}`] : null, h.got && !b.paid ? [t('Left to pay'), word(h.now), 'sum'] : null]) : '';
  if(g && !g.mine) return '';
  const money = h.got || b.paid, back = may && may.refund + may.refundUsd > 0, open = live ? x.status === 'open' && !b.people.some(p => p.boarded) : b.ended === 'trip' && data.back && !data.back.asked && !b.refunded;
  const asks = open && (money || !live) && (!may || !may.signIn) ? h.want ? `<p class="fl-hint" style="margin:0 0 10px;">${esc(tf('You asked for {time}. The boat answers.', { time: hireWhen(h.want) }))}</p>` : '' : '';
  const buttons = may && may.signIn ? (may.fault ? '' : sfBtn(t('Sign in to change or cancel'), `${arDo('plansign', b.code)} style="width:100%;"`)) : `<div class="fl-stack">${open && (money || !live) ? sfBtn(t('Ask for a new date'), arDo('hiredate', b.code)) : ''}${!live || !money || !may || may.fault || b.hasSlip ? '' : back ? sfBtn(tf(g ? 'Cancel this hire: {n} back' : 'Cancel this hire and get {n} back', { n: backWords(may) }), arDo('moneyback', b.code), 'btn-danger') : may.cancel ? sfBtn(t('Cancel this hire'), arDo('hirelose', b.code), 'btn-danger') : ''}</div>`;
  return `${sum}${live ? hireRuleBox({ deposit: h.pct, free: h.free }) : ''}${asks}${buttons}`;
}
function wireHire(root){
  const form = root.querySelector('#hire-ask');
  if(!form) return;
  wireHireFields(root, hireAsk);
  form.addEventListener('submit', e => {
    e.preventDefault();
    const wrong = hireWrong(hireAsk);
    document.getElementById('hire-error').textContent = wrong && t(wrong);
    if(!wrong){ passenger.stale(); passenger.go('hireboats'); }
  });
}
const hireDoes = {
  hireboat: id => passenger.openForm(hireRequestForm(passenger.get(passenger.paths()[0]).boats.find(b => b.id === id))),
  hireagain: () => { const agent = planNow().hire.agent; location.hash = agent ? 'agent/hire' : `book/${trip4.boat}/hire`; },
  hiretake: async (code, b) => { const h = planNow().hire; if(await passenger.ask('Accept this price?', `${priceWord(h.price, h.usd)}\n${sfWay(h.stops)}\n${hireWhen(h)}, ${h.boatName}\n\n${t('You pay next, within 24 hours.')}`, 'Yes, accept')) hireAnswered(await passenger.send('POST', openPath(`/tickets/${code}/hire`), { yes: true, price: h.price }, { button: b, say: 'Accepted' })); },
  hiredrop: async (code, b) => { if(await passenger.ask('Take this request back?', '', 'Yes, take it back', 'No')) hireAnswered(await passenger.send('POST', openPath(`/tickets/${code}/hire`), { yes: false }, { button: b, say: 'Saved' })); },
  hirelose: async (code, b) => { const h = planNow().hire; if(await passenger.ask('Cancel this hire?', tf('The boat keeps the deposit of {n}, because it is less than {h} hours before the trip.', { n: priceWord(h.deposit || h.paid, h.usd), h: h.free }), 'Yes, cancel the hire', 'No, keep the hire')) passenger.act('POST', openPath(`/tickets/${code}/cancel`), { lose: true }, { button: b, say: 'Booking cancelled' }); },
  hiredate: code => { const x = planNow().trip; passenger.openForm({ title: 'Ask for a new date', sub: t('The boat looks at it and answers. Until then nothing changes.'), save: 'Send', fields: [{ id: 'day', label: 'Day', type: 'date', value: x.day < todayHere() ? todayHere() : x.day }, { id: 'leaves', label: 'Leaves at', type: 'time', value: x.leaves }],
    check: v => !v.day || !v.leaves ? 'Choose the day and time.' : passed(v) ? 'This time has passed. Choose another day or time.' : '', submit: v => sfSend('POST', openPath(`/tickets/${code}/newdate`), v), done: () => { showToast(t('Sent to the boat')); passenger.closeForm(); } }); },
};
async function hireAnswered(){ passenger.stale(); await passenger.refresh(); passenger.clear(); passenger.draw(); }
// The answer of the boat comes by itself.
setInterval(() => {
  if(!passenger.isOpen() || passenger.view !== 'ticket' || passenger.form || document.hidden) return;
  const now = passenger.get(passenger.paths()[0]);
  if(now && now.hire && !now.ticket && ['asked', 'priced'].includes(now.hire.status)) passenger.refresh();
}, 15000);
