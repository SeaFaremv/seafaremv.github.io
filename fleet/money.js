// Money, for the owner: what came in and went out in a month, by boat and by trip.

const COST_NAMES = { harbour: 'Harbour', food: 'Food and water', supplies: 'Supplies', fees: 'Fees and permits', other: 'Other' };
const moneyPath = (m, more) => `/api/money/${CURRENT_BOAT_ID}/${m}${more || ''}`;
const money = createArea({
  tab: 'money',
  source: (view, arg) => moneyPath((arg || '').split('|')[0] || todayHere().slice(0, 7)),
  screens: { '': moneyHome, boat: boatMoney, trips: tripsMoney, costs: costsScreen },
  on: {
    month: m => { money.show('', m); money.clear(); money.draw(); },
    more: () => { state.settingsTab = 'menu'; location.hash = 'settings'; },
    cost: arg => { const [m, id, trip] = arg.split('|'), data = money.get(moneyPath(m)); money.openForm(costForm(data, data.costs.find(c => c.id === id), data.trips.find(x => x.id === trip))); },
  },
});
const signed = n => n ? `\u2212${fmtMoney(n)}` : fmtMoney(0);
// `kinds` says which lines to show even when they are zero.
function moneyRows(x, kinds){
  return [
    x.cargo || kinds.includes('cargo') ? [t('Cargo'), fmtMoney(x.cargo)] : null, x.tickets || kinds.includes('speedboat') ? [t('Tickets'), fmtMoney(x.tickets)] : null, x.agents ? [t('From agents'), fmtMoney(x.agents)] : null, x.parcels ? [t('Parcels'), fmtMoney(x.parcels)] : null, [t('Came in'), fmtMoney(x.income), 'sum'],
    [t('Fuel'), signed(x.fuel)], [t('Repairs'), signed(x.repairs)], ...(staffOn('pay') || x.pay ? [[t('Salaries'), signed(x.pay)]] : []), [t('Other costs'), signed(x.other)], [t('Went out'), signed(x.costs), 'sum'],
    [t(x.profit < 0 ? 'Loss' : 'Profit'), `${x.profit < 0 ? '\u2212' : ''}${fmtMoney(Math.abs(x.profit))}`, 'sum big'],
    x.usd ? [t('Tourist tickets, in USD'), usdWord(x.usd), 'sum big'] : null,
  ];
}
const moneyBoat = (data, id) => { const b = data.boats.find(x => x.id === id); return b ? b.name : t('All boats'); };
function moneyHome(data){
  const m = data.month, x = data.total, office = data.office.costs || data.office.agents || data.office.usd ? [data.office] : [], left = b => `${b.profit < 0 ? '\u2212' : ''}${fmtMoney(Math.abs(b.profit))}${b.usd ? ` + ${usdWord(b.usd)}` : ''}`;
  return `${sfBack(arDo('more'), t('More'))}<h2>${t('Money')}</h2>${sfStepper(monthName(m), arDo('month', monthPlus(m, -1)), arDo('month', monthPlus(m, 1)))}
    <div class="cols"><div>${sfSums(moneyRows(x, data.boats.map(b => b.kind)))}
    ${x.unpaid || x.unpaidUsd ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(tf('Not in here yet: {n} that customers and agents still owe you.', { n: bothWord(x.unpaid, x.unpaidUsd) }))}</p>` : ''}
    </div><div>${data.boats.length > 1 || office.length ? sfGroup(t('By boat')) + sfList([...data.boats.map(b => sfLine(b.name, t(b.kind === 'speedboat' ? 'Speedboat' : 'Cargo boat'), `<b class="money-end">${left(b)}</b>`, arGo('boat', `${m}|${b.id}`))), ...office.map(b => sfLine(t('All boats'), t('What belongs to no single boat'), `<b class="money-end">${left(b)}</b>`))]) : ''}
    ${sfBtn(t('Add a cost'), `${arDo('cost', `${m}|`)} style="width:100%;margin-bottom:14px;"`, 'btn-primary')}
    ${sfList([sfLine(t('Trips'), data.trips.length ? countOf(data.trips.length, '1 trip this month', '{n} trips this month') : t('No trips this month'), '', arGo('trips', m)), sfLine(t('Other costs'), data.costs.length ? fmtMoney(x.other) : t('Nothing entered yet.'), '', arGo('costs', m))])}
    <p class="fl-hint" style="margin:0 0;">${t('Money counts when it is paid. Fuel and repairs come from Fleet, salaries from Staff once they are marked as paid.')}${x.usd ? ` ${t('USD is shown by itself and is not in the MVR profit.')}` : ''}</p></div></div>`;
}
function boatMoney(data, arg){
  const x = data.boats.find(b => b.id === arg.split('|')[1]);
  return `${sfBack(arGo('', data.month), t('Money'))}<h2>${esc(x ? x.name : '')}</h2><p class="sub">${esc(monthName(data.month))}</p>${x ? sfSums(moneyRows(x, [x.kind])) : ''}`;
}
function tripsMoney(data, m){
  return `${sfBack(arGo('', m), t('Money'))}<h2>${t('Trips')}</h2><p class="sub">${esc(monthName(m))}. ${t('Tap a trip to add what it cost.')}</p>
    ${sfList(data.trips.map(x => sfLine(sfWay(x.stops), [fmtDMY(x.day), x.leaves, data.boats.length > 1 ? moneyBoat(data, x.boatId) : '', x.costs ? tf('costs {n}', { n: fmtMoney(x.costs) }) : ''].filter(Boolean).join(', '), `<b class="money-end">${x.left < 0 ? '\u2212' : ''}${fmtMoney(Math.abs(x.left))}${x.usd ? ` + ${usdWord(x.usd)}` : ''}</b>`, arDo('cost', `${m}||${x.id}`)))) || sfEmpty(t('No trips this month'))}`;
}
function costsScreen(data, m){
  return `${sfBack(arGo('', m), t('Money'))}<h2>${t('Other costs')}</h2><p class="sub">${esc(monthName(m))}</p>
    ${sfList(data.costs.map(c => sfLine(c.what || t(COST_NAMES[c.kind]), [fmtDMY(c.day), c.what ? t(COST_NAMES[c.kind]) : '', moneyBoat(data, c.boatId)].filter(Boolean).join(', '), `<b class="money-end">${fmtMoney(c.amount)}</b>`, arDo('cost', `${m}|${c.id}`)))) || sfEmpty(t('Nothing entered yet.'))}
    ${sfBtn(t('Add a cost'), `${arDo('cost', `${m}|`)} style="width:100%;"`, 'btn-primary')}`;
}
function costForm(data, c, trip){
  const id = c ? c.id : newEntryId(), tripId = c ? c.tripId : trip && trip.id, view = money.view, arg = money.arg;
  return {
    title: c ? 'Cost' : 'Add a cost', sub: trip ? `${sfWay(trip.stops)}, ${fmtDMY(trip.day)}` : '',
    fields: [
      { id: 'kind', label: 'What was it for?', type: 'select', value: c ? c.kind : 'harbour', options: options(COST_NAMES) }, { id: 'amount', label: 'Amount, MVR', type: 'num', value: c && c.amount }, { id: 'what', label: 'Note (optional)', type: 'text', max: 200, value: c && c.what },
      trip ? null : { id: 'costBoat', label: 'Boat', type: 'select', value: c ? c.boatId || '' : data.boats.length === 1 ? data.boats[0].id : '', options: [...data.boats.map(b => [b.id, b.name]), ['', t('All boats')]] },
      { id: 'day', label: 'Date', type: 'date', value: c ? c.day : trip ? trip.day : data.month === data.today.slice(0, 7) ? data.today : `${data.month}-01` },
    ],
    check: v => Number(v.amount) > 0 ? '' : 'Enter the amount.',
    // A trip's cost that is moved to another boat no longer belongs to that trip.
    submit: v => { const costBoat = trip ? trip.boatId : v.costBoat; return sfSend('PUT', `/api/money/${CURRENT_BOAT_ID}/costs/${id}`, { ...v, costBoat, tripId: c && c.boatId !== costBoat ? '' : tripId }); },
    done: () => { showToast(t('Saved')); money.go(view, arg === null ? undefined : arg); },
    ...(c && { remove: { label: 'Delete', ask: 'Delete this cost?', path: `/api/money/${CURRENT_BOAT_ID}/costs/${id}` } }),
  };
}
// The pages that have a tab of their own, by the tab's name.
function areaOf(tab){ return { people: staff, work, booking, money, agents }[tab]; }
