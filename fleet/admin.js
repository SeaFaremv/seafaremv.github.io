// The super admin's side (/admin/): how the app is doing and what waits for
// them, every company with its boats and people, trips, tickets, messages and
// settings. What the server gives is in admin-api.js and server.js.
//
// Signing in, the banner for something new and the password question are in the
// main script (renderAdmin, startAdminNotificationPolling, confirmAdminAction).

const ADMIN_TABS = [['', 'home', 'Home'], ['companies', 'fleet', 'Companies'], ['trips', 'route', 'Trips'], ['tickets', 'seat', 'Tickets'], ['more', 'more', 'More']];
// The tab a page belongs to.
const ADMIN_UNDER = { company: 'companies', boat: 'companies', usage: '', notes: '', people: 'more', blocked: 'more', log: 'more', settings: 'more', rules: 'more', requests: 'more', proRequests: 'more', payments: 'more' };
const ADMIN_NOTES = {
  new_signup: 'New company', resignup_after_deletion: 'Signed up again after being deleted', new_boat: 'New boat', boat_deleted: 'Boat deleted', sales_request: 'Wants to sell tickets', pending_request: 'Asks for a boat',
  speedboat_interest: 'Speedboat interest', pro_request: 'Asks for Pro', pro_paid_via_swipe: 'Paid with Swipe', pro_paid_via_redotpay: 'Paid with crypto',
};
const adminNoteTitle = n => ADMIN_NOTES[n.type] || 'Something new';
const adminLook = { filter: 'all', find: '', from: 'companies', boatFrom: 'company', range: '30', dates: [], lines: null, asked: '', secret: null };
const adminSend = (method, path, body) => withRetries(signal => api(path, { method, signal, body: body || {} }), { retries: 0, timeoutMs: 60000 });

const adPill = (kind, words) => fleetPill({ good: 'delivered', wait: 'pending', none: 'in_transit' }[kind], words);
const adCall = (words, number) => number ? `<div class="fl-line"><div><b>${telLink(number)}</b><small>${esc(words)}</small></div></div>` : '';
const adWhen = iso => iso ? fleetWhen(iso) : 'Never';
const adJob = p => p.manager ? 'Manager' : ({ captain: 'Captain', crew: 'Crew', office: 'Ticket office', engineer: 'Engineer' }[p.job] || (p.job ? p.job[0].toUpperCase() + p.job.slice(1) : 'Staff'));
const adKind = b => b.kind === 'speedboat' ? 'Speedboat' : 'Supply boat';
const adDaysLeft = since => Math.max(0, 15 - Math.floor((Date.now() - new Date(since)) / 864e5));
const adDeleted = since => { const n = adDaysLeft(since); return n ? `Deleted by itself in ${n === 1 ? '1 day' : `${n} days`}` : 'Deleted by itself very soon'; };
const adHasSpeed = o => (o.boats || []).some(b => b.kind === 'speedboat');
const adWaits = o => o.status === 'active' && ['waiting', 'no'].includes(o.sells) && adHasSpeed(o);
const adBack = (view, words, arg) => sfBack(arGo(view, arg), words);
const adSearch = (id, hint, value) => `<form class="ad-find" id="${id}" role="search"><input type="search" value="${esc(value)}" placeholder="${esc(hint)}" aria-label="${esc(hint)}" autocomplete="off" enterkeyhint="search"><button type="submit" class="btn btn-primary" aria-label="Search">${uiIcon('search')}</button></form>`;

/* ---------------- Trips and tickets ---------------- */
const AD_TRIP = { open: ['none', 'Not left yet'], sea: ['good', 'On the way'], done: ['none', 'Arrived'], cancelled: ['wait', 'Cancelled'] };
function adTrip(t, inCompany){
  const [kind, words] = AD_TRIP[t.status] || ['none', t.status], open = t.status === 'open';
  return `<div class="fl-card ad-trip"><div class="fl-top"><div><b>${esc(sfWay(t.stops))}</b><small>${esc([inCompany ? dayName(t.day) : '', t.leaves, t.boat, inCompany || t.company === t.boat ? '' : t.company].filter(Boolean).join(', '))}</small></div>${adPill(kind, words)}</div>
    ${t.kind === 'speedboat' ? `<p>${esc([`${t.sold} of ${t.seats} seats sold`, t.slips ? `${countOf(t.slips, '1 slip to check', '{n} slips to check')}` : '', !open && t.boarded ? `${t.boarded} on board` : ''].filter(Boolean).join(', '))}</p>` : ''}
    ${open && t.hidden ? `<p class="ad-warn">Customers can\u2019t see this trip. ${esc(t.hidden)}.</p>` : ''}
    ${inCompany ? '' : `<button type="button" class="btn-link" ${arDo('company', t.organizationId)}>Open the company</button>`}</div>`;
}
function adTicket(b){
  const over = b.status === 'cancelled', left = b.people.filter(p => !p.boarded).length;
  const [kind, words] = over ? ['wait', 'Cancelled'] : !left ? ['good', 'On board'] : b.paid ? ['good', 'Paid'] : b.hasSlip ? ['wait', 'Slip to check'] : ['none', 'Not paid'];
  const why = over ? { late: 'Not paid in time.', passenger: 'Cancelled by the passenger.', staff: 'Cancelled by the boat.', trip: 'The trip was cancelled.' }[b.ended] : b.slipRefused ? 'The boat did not accept the slip.' : '';
  const back = b.refund || b.refundUsd ? `${bothWord(b.refund, b.refundUsd)} to give back${b.refundedAt ? ', given' : ', not given yet'}.` : '';
  return `<details class="fl-card ad-ticket"><summary class="fl-top"><div><b>${esc(b.name)}</b><small>${esc(`${sfWay(b.way)}, ${dayName(b.day)}, ${b.leaves}`)}</small></div>${adPill(kind, words)}</summary>
    ${sfSums([['Ticket', spaced(b.code)], ['Price', bothWord(b.total, b.totalUsd)], ['Company', b.company], ['Boat', b.boat], ['Booked', adWhen(b.madeAt)], ...b.people.map(p => [`Seat ${p.seat}`, p.name + (p.boarded ? ', on board' : '')])])}
    ${why || back ? `<p class="ad-warn">${esc([why, back].filter(Boolean).join(' '))}</p>` : ''}
    <div class="fl-list">${adCall('Passenger', b.mobile)}${adCall(b.company, b.call)}</div>
    <button type="button" class="btn-link" ${arDo('company', b.organizationId)}>Open the company</button></details>`;
}

/* ---------------- The pages ---------------- */
function adHome(d){
  const c = d.counts, h = d.health, tr = d.trips;
  const todo = [
    ...d.waiting.map(o => sfLine(o.name, 'Has a speedboat. Allow customers to buy its tickets?', '', arDo('company', o.id))),
    d.boatRequests ? sfLine(countOf(d.boatRequests, '1 boat to approve', '{n} boats to approve'), '', '', arGo('requests')) : '',
    ...d.leaving.map(x => sfLine(x.boat || x.name, `Suspended${x.boat ? `, ${x.name}` : ''}. ${adDeleted(x.since)}.`, '', arDo('company', x.id))),
  ].filter(Boolean);
  const wrong = [
    !h.messages && ['Codes by text message', 'Off: the MsgOwl key is missing in Render'], h.lastMessage && !h.lastMessage.ok && ['Codes by text message', `The last one failed, ${adWhen(h.lastMessage.at)}. MsgOwl said: ${h.lastMessage.why}`],
    !h.phones && ['Notifications on phones', 'Off'], !h.encrypted && ['Encryption', 'Off: APP_DATA_ENCRYPTION_KEY is missing in Render'],
  ].filter(Boolean);
  return `<h2>Home</h2>${adLines()}
    ${(d.off || []).length ? sfGroup('Switched off for everyone') + sfList(d.off.map(k => sfLine(adRuleOf(k)[1], 'Off. Tap to change', '', arGo('rules', adRulePage(k))))) : ''}
    ${sfGroup('Waiting for you')}${sfList(todo) || sfEmpty('Nothing is waiting for you.')}
    ${sfGroup('Today')}${sfList([sfLine(countOf(tr.all, '1 trip', '{n} trips'), tr.all ? `${tr.open} not left yet, ${tr.sea} on the way, ${tr.done} arrived` : 'No boat has a trip today', '', arGo('trips')),
      tr.hidden ? sfLine(countOf(tr.hidden, 'Customers can\u2019t see 1 trip', 'Customers can\u2019t see {n} trips'), 'Tap to see why', '', arGo('trips')) : ''].filter(Boolean))}
    ${sfGroup('Last 7 days')}${sfSums([['Seats booked', fleetNumber(d.week.seats)], ['Paid for tickets', bothWord(d.week.mvr, d.week.usd)], ['New companies', c.newCompanies]])}
    ${sfGroup('In the app')}${sfList([sfLine('How the app is used', 'Trips, tickets and packages of every boat', '', arGo('usage'))])}${sfSums([['Companies', c.suspended ? `${c.companies}, ${c.suspended} suspended` : c.companies], ['Speedboats', c.speedboats], ['Supply boats', c.cargo], ['Staff', c.staff], ['Customers who signed up', c.customers]])}
    ${sfGroup('The system')}${wrong.length ? `<div class="fl-card">${wrong.map(([a, b]) => `<p class="ad-warn"><b>${esc(a)}</b><br>${esc(b)}</p>`).join('')}</div>` : ''}
    ${sfSums([!wrong.length && ['Everything', 'Working'], ['Last code sent', h.lastMessage && h.lastMessage.ok ? adWhen(h.lastMessage.at) : h.lastMessage ? 'Failed' : 'None since the last restart'], ['Version', h.version]])}`;
}
const AD_FILTERS = [['all', 'All', () => true], ['wait', 'To allow', adWaits], ['speed', 'Speedboats', adHasSpeed], ['cargo', 'Supply boats', o => (o.boats || []).some(b => b.kind !== 'speedboat')], ['off', 'Suspended', o => o.status === 'suspended' || (o.boats || []).some(b => b.status === 'suspended')]];
function adCompanies(d){
  const pick = AD_FILTERS.find(f => f[0] === adminLook.filter) || AD_FILTERS[0], list = d.organizations.filter(pick[2]);
  return `<h2>Companies</h2><input type="search" id="ad-company-find" value="${esc(adminLook.find)}" placeholder="Company, owner, boat or number" aria-label="Find a company" autocomplete="off">
    <div class="filter-scroll-row ad-chips">${AD_FILTERS.map(([id, words, is]) => `<button type="button" class="filter-chip ${id === pick[0] ? 'active' : ''}" aria-pressed="${id === pick[0]}" ${arDo('filter', id)}>${words} ${d.organizations.filter(is).length}</button>`).join('')}</div>
    ${list.map(o => `<button type="button" class="fl-card fl-tap" data-find="${esc([o.boat_name, o.owner_name, o.mobile, o.contact_number, ...(o.boats || []).flatMap(b => [b.name, b.contact_number])].join(' ').toLowerCase())}" ${arDo('company', o.id)}>
      <div class="fl-top"><div><b>${esc(o.boat_name)}</b><small>${esc([o.owner_name, o.mobile].filter(Boolean).join(', '))}</small><small>${esc((o.boats || []).map(b => b.name).join(', ') === o.boat_name ? adKind(o.boats[0]) : (o.boats || []).map(b => b.name).join(', ') || 'No boats yet')}</small></div>
      ${o.status === 'suspended' ? adPill('wait', 'Suspended') : adWaits(o) ? adPill('wait', 'To allow') : uiIcon('chev', 'chev')}</div></button>`).join('')}
    <div id="ad-none" ${list.length ? 'hidden' : ''}>${sfEmpty('No company found.')}</div>`;
}
function adCompany(d, id){
  const o = d.organizations.find(x => x.id === id), back = adBack(adminLook.from, { '': 'Home', companies: 'Companies', trips: 'Trips', tickets: 'Tickets', notes: 'Notifications', people: 'People', boat: 'Boat' }[adminLook.from] || 'Back', adminLook.fromArg ?? undefined);
  if(!o) return `${back}${sfEmpty('This company is not in the app any more.')}`;
  const m = adminArea.get(`/api/admin/organizations/${encodeURIComponent(id)}/more`).more, off = o.status === 'suspended', speed = adHasSpeed(o), old = o.priorDeletion;
  const boat = b => `<button type="button" class="fl-card fl-tap" ${arDo('boat', b.id)}><div class="fl-top"><div><b>${esc(b.name)}</b><small>${adKind(b)}</small></div>${b.status === 'suspended' ? adPill('wait', 'Suspended') : uiIcon('chev', 'chev')}</div></button>`;
  const sells = { waiting: 'Waiting for you', no: 'Waiting for you', yes: 'Allowed', refused: 'Not allowed' }[o.sells];
  return `${back}<div class="fl-top ad-head"><h2>${esc(o.boat_name)}</h2>${off ? adPill('wait', 'Suspended') : adPill('good', 'Active')}</div>
    ${off ? `<div class="fl-card"><p class="ad-warn">${esc([o.suspension_note, `${adDeleted(o.suspended_at)}.`, m.due ? `Owes ${m.dueCurrency} ${fleetNumber(m.due)}.` : ''].filter(Boolean).join(' '))}</p></div>` : ''}
    ${old ? `<div class="fl-card"><p class="ad-warn">This number had a company before: ${esc(old.boat_name || '')}, deleted on ${esc(fmtDMY(String(old.deleted_at).slice(0, 10)))}${old.reason === 'auto_deleted_inactive_suspension' ? ' after 15 days suspended' : ''}.</p></div>` : ''}
    ${speed ? `${sfGroup('Tickets for customers')}<div class="fl-card"><div class="fl-top"><div><b>${sells}</b><small>${o.sells === 'yes' ? 'Customers can find its trips and buy tickets.' : 'Customers can\u2019t see its trips. The company can still sell by itself.'}</small></div></div>
      <div class="fl-pair">${o.sells === 'yes' ? '' : sfBtn('Allow', arDo('allow', id), 'btn-primary')}${o.sells === 'refused' ? '' : sfBtn(o.sells === 'yes' ? 'Stop the sales' : 'Don\u2019t allow', arDo('refuse', id))}</div></div>` : ''}
    ${sfGroup('Owner')}<div class="fl-list"><div class="fl-line"><div><b>${esc(o.owner_name)}</b><small>Last in the app: ${esc(adWhen(m.lastSeen))}</small></div></div>${adCall('Signs in with', o.mobile)}${o.contact_number && o.contact_number !== o.mobile ? adCall('Contact number', o.contact_number) : ''}
      ${o.gmail ? `<div class="fl-line"><div><b>${esc(o.gmail)}</b><small>Email</small></div></div>` : ''}${/^\d+$/.test(m.whatsapp) ? adCall('WhatsApp', m.whatsapp) : ''}${sfLine('Send a message', 'Shows in the owner\u2019s notifications', '', arDo('write', id))}</div>
    ${sfGroup(`Boats (${(o.boats || []).length})`)}${(o.boats || []).map(boat).join('') || sfEmpty('No boats yet.')}
    ${sfGroup('Set up')}${sfSums([['Joined', adWhen(o.created_at)], speed && ['Routes and prices', m.routes || 'None yet'], ['Bank account', m.bank ? 'Added' : 'Not added'], speed && ['Tickets, last 30 days', m.sold.tickets], speed && ['Paid, last 30 days', bothWord(m.sold.mvr, m.sold.usd)]])}
    ${PRO_ON ? sfGroup('Pro') + adPro(o) : ''}
    ${sfGroup(`Staff (${m.staff.length})`)}${sfList(m.staff.map(p => sfLine(p.name, [adJob(p), p.boat || 'No boat', p.mobile].filter(Boolean).join(', ')))) || sfEmpty('No staff yet.')}
    ${sfGroup('Trips, next 7 days')}${m.trips.map(x => adTrip(x, true)).join('') || sfEmpty('No trips planned.')}
    ${sfGroup('Authenticator secret')}<div class="fl-card"><p class="fl-hint">For an owner who lost the authenticator app and forgot the PIN. Give it only to the owner.</p>${adminLook.secret && adminLook.secret.id === id ? `<p class="ad-secret">${esc(adminLook.secret.words || 'Not set')}</p>` : ''}${sfBtn(adminLook.secret && adminLook.secret.id === id ? 'Hide' : 'Show', arDo('secret', id))}</div>
    <div class="fl-stack">${sfBtn(off ? 'Open the company again' : 'Suspend the company', arDo(off ? 'orgOn' : 'orgOff', id))}${sfBtn('Delete the company', arDo('orgGone', id), 'btn-danger')}</div>`;
}
/* ---------------- The graph on Home ----------------
   Four counts on one scale. Pressing or sliding on it shows one day; the same
   numbers are in the table under it. */
const AD_LINES = [['people', 'Opened the app', '#2a78d6'], ['trips', 'Trips done', '#eb6834'], ['bookings', 'Bookings made', '#1baa7f'], ['packages', 'Packages delivered', '#8a5cd6']];
const AD_RANGES = [['7', '7 days'], ['30', '30 days'], ['12', '12 months'], ['all', 'All time']];
// The days that are shown: a quick choice, or the two dates themselves.
function adDates(){
  const now = todayHere(), r = adminLook.range;
  return r === '7' ? [dayPlus(now, -6), now] : r === '30' ? [dayPlus(now, -29), now] : r === '12' ? [`${adMonthPlus(now.slice(0, 7), -11)}-01`, now] : adminLook.dates;
}
const adLinesPath = () => adminLook.range === 'all' ? '/api/admin/usage-lines?all=1' : `/api/admin/usage-lines?from=${adDates()[0]}&to=${adDates()[1]}`;
const adAt = at => at.length === 7 ? adMonth(at) : dayName(at), adTick = at => at.length === 7 ? adMonth(at).slice(0, 3) : `${+at.slice(8)}/${+at.slice(5, 7)}`;
const AD_W = 340, AD_H = 170, AD_L = 30, AD_R = 10, AD_T = 10, AD_B = 24;
const adWhole = d => d.byMonth ? `${adMonth(d.from.slice(0, 7)).replace(/^(...)\S*/, '$1')} to ${adMonth(d.to.slice(0, 7)).replace(/^(...)\S*/, '$1')}` : d.from === d.to ? fmtDMY(d.from) : `${fmtDMY(d.from)} to ${fmtDMY(d.to)}`;
function adTop(rows){ // a round number of 4 steps above the highest point
  const most = Math.max(4, ...rows.flatMap(r => AD_LINES.map(([k]) => r[k]))), p = 10 ** Math.floor(Math.log10(most / 4));
  return 4 * [1, 2, 5, 10].map(n => n * p).find(n => n * 4 >= most);
}
const adX = (i, n) => AD_L + (AD_W - AD_L - AD_R) * (n > 1 ? i / (n - 1) : 1);
function adLines(){
  const now = adminArea.get(adLinesPath()), d = now || adminLook.lines; // the ones before, until the new ones are there
  const picked = adminLook.range === 'all' ? [d ? d.from : '', d ? d.to : ''] : adDates();
  const box = (i, words) => `<div><label for="ad-date-${i}">${words}</label><input type="date" id="ad-date-${i}" value="${esc(picked[i])}" max="${todayHere()}" ${arDo(i ? 'dateTo' : 'dateFrom')}></div>`;
  const head = `<div class="filter-scroll-row ad-chips">${AD_RANGES.map(([id, words]) => `<button type="button" class="filter-chip ${id === adminLook.range ? 'active' : ''}" aria-pressed="${id === adminLook.range}" ${arDo('range', id)}>${words}</button>`).join('')}</div>
    <div class="ad-dates">${box(0, 'From')}${box(1, 'To')}</div>`;
  // Asked for, answered, and still not there: it could not be loaded.
  const failed = !now && !adminArea.loading && adminLook.asked === adLinesPath();
  adminLook.asked = now ? '' : adLinesPath();
  if(!d || failed) return `${head}<div class="fl-card ad-graph">${sfEmpty(failed ? 'Could not load. Check your connection and try again.' : 'Loading\u2026')}</div>`;
  adminLook.lines = d;
  const rows = d.points, top = adTop(rows), y = v => AD_T + (AD_H - AD_T - AD_B) * (1 - v / top), last = rows.length - 1;
  const ticks = [...new Set([0, 1, 2, 3].map(i => Math.round(last * i / 3)))], sum = k => rows.reduce((n, r) => n + r[k], 0), months = d.byMonth, late = d.since && (months ? d.since.slice(0, 7) : d.since) > rows[0].at;
  return `${head}
    <div class="fl-card ad-graph${now ? '' : ' waiting'}"><div class="ad-graph-head"><b>Use of the app</b><small id="ad-when">${esc(adWhole(d))}</small></div>
    <svg id="ad-lines" viewBox="0 0 ${AD_W} ${AD_H}" tabindex="0" role="img" aria-label="Line graph of the use of the app. The numbers are in the table below.">
      ${[0, 1, 2, 3, 4].map(i => `<line x1="${AD_L}" x2="${AD_W - AD_R}" y1="${y(top * i / 4)}" y2="${y(top * i / 4)}" class="${i ? 'grid' : 'base'}"/><text x="${AD_L - 6}" y="${y(top * i / 4) + 3.5}" text-anchor="end">${fleetNumber(top * i / 4)}</text>`).join('')}
      ${ticks.map(i => `<text x="${adX(i, rows.length)}" y="${AD_H - 6}" text-anchor="${i === last ? 'end' : i ? 'middle' : 'start'}">${esc(adTick(rows[i].at))}</text>`).join('')}
      <line id="ad-cross" class="cross" y1="${AD_T}" y2="${AD_H - AD_B}" visibility="hidden"/>
      ${AD_LINES.map(([k, words, colour]) => `<polyline points="${rows.map((r, i) => `${adX(i, rows.length).toFixed(1)},${y(r[k]).toFixed(1)}`).join(' ')}" fill="none" stroke="${colour}"/><circle data-dot="${k}" cx="${adX(last, rows.length)}" cy="${y(rows[last][k])}" r="4" fill="${colour}"/>`).join('')}
    </svg>
    <div class="ad-key">${AD_LINES.map(([k, words, colour]) => `<div><i data-colour="${colour}"></i><span>${words}</span><b data-sum="${k}">${k === 'people' ? `up to ${fleetNumber(Math.max(...rows.map(r => r.people)))}` : fleetNumber(sum(k))}</b></div>`).join('')}</div>
    ${late ? `<p class="fl-hint ad-under">People${months ? '' : ' and packages'} are counted since ${esc(fmtDMY(d.since))}.</p>` : ''}${months && !['12', 'all'].includes(adminLook.range) ? '<p class="fl-hint ad-under">Whole months are shown for more than 62 days.</p>' : ''}
    <details><summary class="ad-more">Show the numbers ${uiIcon('chev', 'chev')}</summary><table class="ad-table"><thead><tr><th scope="col">${months ? 'Month' : 'Day'}</th><th scope="col">People</th><th scope="col">Trips</th><th scope="col">Bookings</th><th scope="col">Packages</th></tr></thead>
      <tbody>${[...rows].reverse().map(r => `<tr><th scope="row">${esc(months ? `${adTick(r.at)} ${r.at.slice(0, 4)}` : fmtDMY(r.at))}</th>${AD_LINES.map(([k]) => `<td>${fleetNumber(r[k])}</td>`).join('')}</tr>`).join('')}</tbody></table></details></div>`;
}
function adDate(i, v){
  const d = adminLook.range === 'all' && adminLook.lines ? [adminLook.lines.from, adminLook.lines.to] : [...adDates()];
  if(v) d[i] = v > todayHere() ? todayHere() : v;
  if(d[0] > d[1]) d[1 - i] = d[i]; // the other one goes along
  Object.assign(adminLook, v ? { range: 'dates', dates: d } : {});
  adminArea.draw();
}
function wireLines(root){
  const svg = root.querySelector('#ad-lines');
  if(!svg) return;
  root.querySelectorAll('[data-colour]').forEach(i => { i.style.background = i.dataset.colour; });
  const rows = adminLook.lines.points, top = adTop(rows), cross = root.querySelector('#ad-cross');
  let at = rows.length - 1;
  const show = i => {
    at = Math.max(0, Math.min(rows.length - 1, i));
    const x = adX(at, rows.length);
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    root.querySelector('#ad-when').textContent = adAt(rows[at].at);
    for(const [k] of AD_LINES){
      root.querySelector(`[data-sum="${k}"]`).textContent = fleetNumber(rows[at][k]);
      const dot = root.querySelector(`[data-dot="${k}"]`);
      dot.setAttribute('cx', x); dot.setAttribute('cy', AD_T + (AD_H - AD_T - AD_B) * (1 - rows[at][k] / top));
    }
  };
  const point = e => { const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * AD_W; show(Math.round((x - AD_L) / (AD_W - AD_L - AD_R) * (rows.length - 1))); };
  svg.addEventListener('pointerdown', point); svg.addEventListener('pointermove', point);
  svg.addEventListener('keydown', e => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if(by){ e.preventDefault(); show(at + by); } });
}

/* ---------------- How the app is used ---------------- */
const adMonth = m => `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m.slice(5) - 1]} ${m.slice(0, 4)}`;
const adMonthPlus = (m, n) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5) - 1 + n, 1)).toISOString().slice(0, 7);
// What was done, as lines. A kind of boat only shows what it can do.
function adCounts(x, kind){
  const n = v => fleetNumber(v), speed = kind !== 'cargo';
  return sfSums([['Trips done', n(x.done)], x.sea && ['On the way now', n(x.sea)], x.cancelled && ['Trips cancelled', n(x.cancelled)], x.unmarked && ['Past trips never marked as left', n(x.unmarked)],
    speed && ['Bookings made', n(x.bookings)], speed && x.bookings && ['Seats booked', n(x.seats)], speed && x.bookings && ['Booked by customers in the app', n(x.byCustomers)], speed && x.lost && ['Bookings cancelled', n(x.lost)],
    speed && ['Paid for tickets', bothWord(x.mvr, x.usd)], x.entries && ['Fuel, repairs and papers written', n(x.entries)]])
    + `<div class="fl-card"><table class="ad-table"><thead><tr><th scope="col">Packages delivered</th><th scope="col">Packages</th><th scope="col">MVR</th></tr></thead><tbody>${[['Paid', x.pkgPaid, x.pkgPaidMvr], ['Not paid', x.pkgDue, x.pkgDueMvr], ['Total', x.pkgPaid + x.pkgDue, x.pkgPaidMvr + x.pkgDueMvr]]
      .map(([words, many, mvr]) => `<tr><th scope="row">${words}</th><td>${n(many)}</td><td>${n(mvr)}</td></tr>`).join('')}</tbody></table></div>`;
}
const adDid = x => [countOf(x.done, '1 trip done', '{n} trips done'), x.kind === 'speedboat' ? countOf(x.bookings, '1 booking', '{n} bookings') : '', x.pkgPaid + x.pkgDue || x.kind !== 'speedboat' ? countOf(x.pkgPaid + x.pkgDue, '1 package delivered', '{n} packages delivered') : ''].filter(Boolean).join(', ');
const adSince = day => `<p class="fl-hint ad-under">${day ? `Counted since ${esc(fmtDMY(day))}.` : 'Counted from now on.'}</p>`;
function adUsage(d){
  const all = d.month === 'all', worked = d.boats.filter(b => b.done || b.sea || b.bookings || b.packages), quiet = d.boats.filter(b => !worked.includes(b));
  const line = b => sfLine(b.name, `${b.company === b.name ? '' : `${b.company}. `}${worked.includes(b) ? adDid(b) : adKind(b)}`, '', arDo('boat', b.id));
  return `${adBack('', 'Home')}<h2>How the app is used</h2>
    <div class="filter-scroll-row ad-chips"><button type="button" class="filter-chip ${all ? '' : 'active'}" aria-pressed="${!all}" ${arDo('month', d.now)}>By month</button><button type="button" class="filter-chip ${all ? 'active' : ''}" aria-pressed="${all}" ${arDo('month', 'all')}>Since the start</button></div>
    ${all ? '' : sfStepper(esc(adMonth(d.month)), arGo('usage', adMonthPlus(d.month, -1)), d.month < d.now ? arGo('usage', adMonthPlus(d.month, 1)) : 'disabled')}
    ${sfGroup('All boats')}${adCounts(d.total, '')}
    ${sfGroup('Who opened the app')}${sfSums([['Owners', d.people.owners], ['Staff', d.people.staff], ['Customers', d.people.customers]])}${adSince(d.since)}
    ${sfGroup('Joined')}${sfSums([['Companies', d.joined.companies], ['Customers', d.joined.customers]])}
    ${worked.length ? sfGroup(`Boats that used it (${worked.length})`) + sfList(worked.map(line)) : ''}
    ${quiet.length ? sfGroup(`Boats with nothing ${all ? 'yet' : 'this month'} (${quiet.length})`) + sfList(quiet.map(line)) : ''}`;
}
function adBoatPage(d, id){
  const o = d.organizations.find(x => (x.boats || []).some(b => b.id === id)), from = adminLook.boatFrom, back = from === 'company' && !o ? adBack('companies', 'Companies') : adBack(from, from === 'usage' ? 'How the app is used' : 'Company', adminLook.boatArg ?? undefined);
  if(!o) return `${back}${sfEmpty('This boat is not in the app any more.')}`;
  const b = o.boats.find(x => x.id === id), u = adminArea.get(`/api/admin/boats/${encodeURIComponent(id)}/usage`), stopped = b.status === 'suspended', off = o.status === 'suspended', speed = b.kind === 'speedboat';
  return `${back}<div class="fl-top ad-head"><h2>${esc(b.name)}</h2>${stopped || off ? adPill('wait', 'Suspended') : adPill('good', 'Active')}</div>
    ${stopped && !off ? `<div class="fl-card"><p class="ad-warn">${esc([b.suspension_note, `${adDeleted(b.suspended_at)}.`].filter(Boolean).join(' '))}</p></div>` : ''}
    ${sfList([sfLine(o.boat_name, `${adKind(b)} of this company`, '', arDo('boatCompany', o.id))])}
    ${sfGroup('Since the start')}${adCounts(u.total, speed ? 'speedboat' : 'cargo')}
    ${sfGroup('Month by month')}${u.months.map(m => `<details class="fl-card"><summary class="fl-top"><div><b>${esc(adMonth(m.month))}</b><small>${esc(adDid({ ...m, kind: b.kind }))}</small></div>${uiIcon('chev', 'chev')}</summary>${adCounts(m, speed ? 'speedboat' : 'cargo')}</details>`).join('') || sfEmpty('Nothing done in the app yet.')}
    ${u.places.length ? sfGroup(speed ? 'Most booked ways' : 'Where its packages go') + sfSums(u.places.map(p => [p.place, countOf(p.count, speed ? '1 seat' : '1 package', speed ? '{n} seats' : '{n} packages')])) : ''}
    ${sfGroup('Who opened the app, last 30 days')}${sfList(u.people.map(p => sfLine(p.name, `${{ owner: 'Owner', manager: 'Manager' }[p.role] || 'Staff'}, ${countOf(p.days, '1 day', '{n} days')}, last on ${p.last === u.today ? 'today' : fmtDMY(p.last)}`))) || sfEmpty('Nobody yet.')}${adSince(u.since)}
    ${sfGroup('Latest trips')}${u.trips.map(x => adTrip(x, true)).join('') || sfEmpty('No trips in the last 30 days.')}
    ${sfGroup('Boat')}${sfSums([['Mobile number', u.boat.mobile || b.contact_number || 'Same as the owner'], speed && ['Seats', u.boat.seats ? 'Set up' : 'Not set up yet'], ['Added', adWhen(b.created_at)]])}
    ${off ? '' : `<div class="fl-pair">${sfBtn(stopped ? 'Open again' : 'Suspend', arDo(stopped ? 'boatOn' : 'boatOff', id))}${sfBtn('Delete', arDo('boatGone', id), 'btn-danger')}</div>`}`;
}
function adPro(o){
  const on = o.is_pro && (!o.pro_expires_at || new Date(o.pro_expires_at) > new Date());
  return `<div class="fl-card"><b>${on ? `Pro until ${esc(fmtDMY(String(o.pro_expires_at || '').slice(0, 10)))}` : 'Free'}</b><div class="fl-pair">${sfBtn(on ? 'Add 30 days' : 'Give Pro, 30 days', arDo('proOn', o.id), 'btn-primary')}${on ? sfBtn('Take Pro away', arDo('proOff', o.id)) : ''}</div></div>`;
}
function adTrips(d){
  return `<h2>Trips</h2>${sfStepper(esc(d.day === d.today ? `Today, ${dayName(d.day)}` : dayName(d.day)), arGo('trips', dayPlus(d.day, -1)), arGo('trips', dayPlus(d.day, 1)), { day: d.day, act: 'pickday' })}
    ${[['speedboat', 'Speedboats'], ['cargo', 'Supply boats']].map(([kind, words]) => { const l = d.trips.filter(x => x.kind === kind); return l.length ? sfGroup(`${words} (${l.length})`) + l.map(x => adTrip(x)).join('') : ''; }).join('') || sfEmpty('No boat has a trip on this day.')}`;
}
const adTickets = (d, q) => `<h2>Tickets</h2>${adSearch('ad-ticket-find', 'Ticket code, name or number', q || '')}${sfGroup(q ? `Found (${d.tickets.length})` : 'Newest')}${d.tickets.map(adTicket).join('') || sfEmpty(q ? 'No ticket found.' : 'No tickets yet.')}`;
function adPeople(d, q){
  return `${adBack('more', 'More')}<h2>People</h2>${adSearch('ad-people-find', 'Name or mobile number', q || '')}
    ${q ? [d.owners.length && sfGroup('Owners') + sfList(d.owners.map(p => sfLine(p.name, [p.company, p.mobile].join(', '), '', arDo('company', p.id)))),
      d.staff.length && sfGroup('Staff') + sfList(d.staff.map(p => sfLine(p.name, [adJob(p), p.boat || 'No boat', p.company, p.mobile].filter(Boolean).join(', '), '', arDo('company', p.organizationId))))].filter(Boolean).join('') : ''}
    ${d.customers.length ? sfGroup(q ? 'Customers' : 'Newest customers') + sfList(d.customers.map(c => sfLine(c.name, `${c.mobile}, ${countOf(c.tickets, '1 ticket', '{n} tickets')}`, '', arGo('tickets', c.mobile)))) : ''}
    ${!d.owners.length && !d.staff.length && !d.customers.length ? sfEmpty(q ? 'Nobody found.' : 'No customers yet. Search to find owners and staff.') : ''}`;
}
function adMore(){
  const rows = list => `<div class="sf-list">${list.filter(Boolean).map(([icon, words, attr]) => moreRow(icon, words, attr)).join('')}</div>`;
  return `<h2>More</h2>${rows([['people', 'People', arGo('people')], ['report', 'How the app is used', arGo('usage')], ['share', 'Send a message to users', arDo('write')], ['phone', 'Blocked numbers', arGo('blocked')],
    ['check', 'Boats to approve', arGo('requests')], PRO_ON && ['star', 'Asked for Pro', arGo('proRequests')], PRO_ON && ['money', 'Paid for Pro', arGo('payments')], ['text', 'What was done here', arGo('log')], ['gear', 'Settings', arGo('settings')]])}
    <div class="sf-list" style="margin-top:22px;">${moreRow('out', 'Log out', arDo('logout'), '', 'danger')}</div>`;
}
function adNotes(d){
  const on = state.adminPushSubscribed, n = d.notifications.filter(x => !x.read).length;
  return `${adBack('', 'Home')}<h2>Notifications</h2>
    <div class="fl-stack">${sfBtn(on ? 'Turn off on this phone' : 'Turn on for this phone', arDo('phone'), on ? '' : 'btn-primary')}${n ? sfBtn(`Mark ${n === 1 ? 'it' : `all ${n}`} as read`, arDo('readAll')) : ''}</div>
    ${d.notifications.length ? `<div class="fl-list">${d.notifications.map(x => `<button type="button" class="fl-line notice ${x.read ? '' : 'new'}" ${arDo('note', x.id)}><div><b>${esc(adminNoteTitle(x))}</b><small>${esc(x.message)}</small><small>${esc(adWhen(x.created_at))}</small></div>${uiIcon('chev', 'chev')}</button>`).join('')}</div>` : sfEmpty('No notifications yet.')}`;
}
const AD_WHY = { suspended: 'Suspended', deleted_by_admin: 'Deleted by you', auto_deleted_inactive_suspension: 'Deleted after 15 days suspended' };
const adBlocked = d => `${adBack('more', 'More')}<h2>Blocked numbers</h2><p class="sub">Numbers of suspended and deleted companies. Nobody can sign up a company with them.</p>
  ${d.groups.map(g => sfGroup(`${g.boatName}, ${g.ownerName}`) + (g.dueAmount ? `<p class="fl-hint">Owes ${esc(g.dueCurrency || 'MVR')} ${esc(g.dueAmount)}</p>` : '')
    + `<div class="fl-list">${g.numbers.map(n => `<div class="fl-line"><div><b>${esc(n.mobile)}</b><small>${esc(`${AD_WHY[n.reason] || n.reason}, ${adWhen(n.created_at)}`)}</small></div><button type="button" class="btn btn-ghost" ${arDo('unblock', n.id)}>Unblock</button></div>`).join('')}</div>`).join('') || sfEmpty('No blocked numbers.')}`;
const adPicture = v => v ? `<img src="${esc(v)}" alt="Payment slip" class="fl-photo">` : '';
function adRequests(d){
  const list = [...d.requests].sort((a, b) => (b.status === 'pending') - (a.status === 'pending'));
  return `${adBack('more', 'More')}<h2>Boats to approve</h2>${PRO_ON ? '' : '<p class="sub">Owners add boats by themselves now, so new ones don\u2019t wait here.</p>'}
    ${list.map(r => `<div class="fl-card"><div class="fl-top"><div><b>${esc(r.requested_boat_name)}</b><small>${esc(`${r.org_boat_name}, ${r.owner_name}, ${adWhen(r.created_at)}`)}</small></div>${r.status === 'pending' ? adPill('wait', 'Waiting') : adPill(r.status === 'approved' ? 'good' : 'none', r.status === 'approved' ? 'Approved' : 'Refused')}</div>
      ${adPicture(r.payment_screenshot)}${r.admin_note ? `<p>${esc(r.admin_note)}</p>` : ''}${r.status === 'pending' ? `<div class="fl-pair">${sfBtn('Approve', arDo('approve', r.id), 'btn-primary')}${sfBtn('Refuse', arDo('reject', r.id))}</div>` : ''}</div>`).join('') || sfEmpty('Nothing to approve.')}`;
}
const adProRequests = d => `${adBack('more', 'More')}<h2>Asked for Pro</h2>${d.requests.map(r => `<div class="fl-card"><b>${esc(r.orgBoatName)}</b><p>${esc(`${r.ownerName}, ${r.boatName}, ${adWhen(r.requestedAt)}`)}</p>${adPicture(r.screenshot) || '<p>No slip was sent.</p>'}${sfBtn('Give Pro, 30 days', arDo('proOn', r.organizationId), 'btn-primary')}</div>`).join('') || sfEmpty('Nobody is waiting.')}`;
const adPayments = d => `${adBack('more', 'More')}<h2>Paid for Pro</h2>${sfList(d.payments.map(p => sfLine(p.org_boat_name, `${p.provider === 'redotpay' ? 'Crypto' : 'Swipe'}, ${adWhen(p.completed_at)}`, `<span class="end">${esc(`${p.currency} ${p.amount}`)}</span>`, arDo('company', p.organization_id)))) || sfEmpty('No payments yet.')}`;
const adLog = d => `${adBack('more', 'More')}<h2>What was done here</h2><p class="sub">Everything changed from this page is kept for a year.</p>
  ${sfList([`<div class="fl-line"><div><b>${countOf(d.devices, 'Signed in on 1 device', 'Signed in on {n} devices')}</b><small>Not all yours? Sign the others out and change the password.</small></div></div>`])}
  ${d.devices > 1 ? `<div class="fl-stack">${sfBtn('Sign out the other devices', arDo('others'))}</div>` : ''}
  ${sfList(d.log.map(x => sfLine(x.what, [x.about, adWhen(x.at)].filter(Boolean).join(', ')))) || sfEmpty('Nothing yet.')}`;
const AD_TELL = [['notifyNewSignups', 'New companies'], ['notifyNewBoats', 'New boats'], ['notifyBoatRequests', 'Boats to approve'], ['notifyProRequests', 'Asked for Pro', true], ['notifyProPayments', 'Paid for Pro', true]];
// What can be switched for the whole app (app-switches.js on the server).
// A switch: [key, title, while it is on, while it is off]. A number: [key, title, choices, word].
const AD_RULES = {
  tickets: ['Ticketing settings', [
    ['Customers', [['customerTickets', 'Customers can book tickets', 'Customers can find trips and book seats, on every allowed boat.', 'Nobody can book as a customer. Boats can still sell tickets, and booked tickets still work.'],
      ['slips', 'Customers can send payment slips', 'They pay by bank transfer and add a photo of the slip.', 'No slips. Customers have to call the boat.'],
      ['cancels', 'Customers can cancel unpaid bookings', 'They can do it on their ticket page.', 'Only the boat can cancel.']]],
    ['Limits for customers', [['mostSeats', 'Most seats in one booking', [1, 2, 4, 6, 8, 10], n => countOf(n, '1 seat', '{n} seats')], ['closesMins', 'Booking closes before leaving', [0, 15, 30, 60, 120, 180], n => !n ? 'When it leaves' : n < 60 ? `${n} minutes` : countOf(n / 60, '1 hour', '{n} hours')]]],
    ['Boats', [['boatTickets', 'Boats can sell tickets', 'Owners, managers and allowed staff book seats for customers.', 'No boat can sell a ticket.'],
      ['autoSales', 'Allow new speedboat companies at once', 'Their trips are on sale to customers right away.', 'You allow each new company first.']]]]],
  cargo: ['Cargo settings', [
    ['Customers', [['customerCargo', 'Customers can send cargo', 'They fill in their cargo on the boat\u2019s page.', 'Only boats can add cargo.'],
      ['tracking', 'Customers can find their cargo', 'With a tracking code or a mobile number.', 'Customers have to call the boat.']]],
    ['Boats', [['cargoAccept', 'Boats accept customers\u2019 cargo first', 'It waits until somebody of the boat accepts it.', 'It goes on the list to load right away.'],
      ['startLoading', 'Boats can start loading', 'They tap Start loading and the trip takes cargo.', 'No new trip can start loading. Trips already loading go on.']]]]],
  accounts: ['New accounts', [
    ['', [['newCompanies', 'New companies can sign up', 'Anyone with boats can create an account.', 'Nobody can create a company. Those already here can sign in.'],
      ['newBoats', 'Companies can add boats', 'Also a new company\u2019s first boat.', 'No boats can be added.'],
      ['newCustomers', 'New customers can create an account', 'With a code sent to their mobile number.', 'Those already here can sign in.']]]]],
};
const adRuleOf = key => Object.values(AD_RULES).flatMap(r => r[1]).flatMap(g => g[1]).find(x => x[0] === key);
const adRulePage = key => Object.keys(AD_RULES).find(p => AD_RULES[p][1].some(g => g[1].some(x => x[0] === key)));
function adRules(d, page){
  const [title, groups] = AD_RULES[page] || AD_RULES.tickets, now = d.switches;
  const row = ([key, name, a, b]) => typeof a === 'string'
    ? `<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${now[key]}" ${arDo('rule', key)}><div><b>${name}</b><small>${now[key] ? a : b}</small></div><i></i></button>`
    : `<label class="fl-line ad-number"><div><b>${name}</b></div><select data-rule="${key}">${a.map(n => `<option value="${n}" ${n === now[key] ? 'selected' : ''}>${b(n)}</option>`).join('')}</select></label>`;
  return `${adBack('settings', 'Settings')}<h2>${title}</h2><p class="sub">These work for the whole app, for every company.</p>
    ${groups.map(([words, rows]) => `${words ? sfGroup(words) : ''}<div class="fl-list">${rows.map(row).join('')}</div>`).join('')}`;
}
const adRuleLine = (page, now, hint) => { const off = AD_RULES[page][1].flatMap(g => g[1]).filter(x => typeof x[2] === 'string' && x[0] !== 'autoSales' && !now[x[0]]); return sfLine(AD_RULES[page][0], off.length ? `Off: ${off.map(x => x[1].toLowerCase()).join(', ')}` : hint, '', arGo('rules', page)); };
const adSettings = d => `${adBack('more', 'More')}<h2>Settings</h2>
  ${sfGroup('The whole app')}${(now => sfList([adRuleLine('tickets', now, 'Booking, payment slips and limits'), adRuleLine('cargo', now, 'Sending, accepting and loading'), adRuleLine('accounts', now, 'Who can sign up')]))(adminArea.get('/api/admin/switches').switches)}
  ${sfGroup('Your account')}${sfList([sfLine('Username and password', d.settings.username, '', arDo('login')), sfLine('Your bank accounts', d.settings.bankAccountNumber || d.settings.mibAccountNumber ? 'For what companies pay you' : 'Not added', '', arDo('bank'))])}
  ${sfGroup('Tell me about')}<div class="fl-list">${AD_TELL.filter(x => PRO_ON || !x[2]).map(([key, words]) => `<label class="fl-line"><div><b>${words}</b></div><input type="checkbox" class="ad-check" data-tell="${key}" ${d.settings[key] ? 'checked' : ''}></label>`).join('')}</div>
  <p class="fl-hint ad-under">You are always told when a company wants to sell tickets.</p>`;

/* ---------------- Doing something ---------------- */
const adOrg = id => ((adminArea.get('/api/admin/organizations') || {}).organizations || []).find(o => o.id === id) || {};
const adBoat = id => ((adminArea.get('/api/admin/organizations') || {}).organizations || []).flatMap(o => o.boats || []).find(b => b.id === id) || {};
// The password first. Throws what the server said, which the box then shows.
const adSure = (title, work, { note, amount, more } = {}) => confirmAdminAction(title, async (why, due) => { await work(why, due); showToast('Done'); adminArea.stale(); adminArea.draw(); }, note, amount, more);
const adDo = (method, path, say, body) => adminArea.act(method, path, body, { say });
function adComing(id){
  const x = adminArea.get(`/api/admin/organizations/${encodeURIComponent(id)}/more`), n = x ? x.more.sold.coming : 0;
  return n ? `${countOf(n, '1 paid ticket is', '{n} paid tickets are')} for coming trips. Those passengers have to get their money back from the company.` : '';
}
const adminDo = {
  company(id){ if(adminArea.view !== 'company') Object.assign(adminLook, { from: adminArea.view, fromArg: adminArea.arg, secret: null }); adminArea.go('company', id); },
  boat(id){
    if(!(adminArea.view === 'company' && adminLook.from === 'boat')) Object.assign(adminLook, { boatFrom: adminArea.view, boatArg: adminArea.arg });
    adminArea.go('boat', id);
  },
  // Back to the company the boat was opened from, or to the company from anywhere else.
  boatCompany(id){ if(adminLook.boatFrom === 'company') adminArea.go('company', id); else adminDo.company(id); },
  range(r){ adminLook.range = r; adminArea.draw(); },
  pickday: d => { if(d) adminArea.go('trips', d); },
  dateFrom: v => adDate(0, v),
  dateTo: v => adDate(1, v),
  month: m => adminArea.go('usage', m),
  filter(id){ adminLook.filter = id; adminArea.draw(); },
  allow: id => adDo('POST', `/api/admin/organizations/${id}/sales`, 'Allowed. The owner is told.', { allow: true }),
  async refuse(id){ if(await adminArea.ask('Keep customers from buying its tickets?', 'Its trips are not shown to customers. Tickets already sold stay.', 'Yes, stop it', 'No')) adDo('POST', `/api/admin/organizations/${id}/sales`, 'Saved. The owner is told.', { allow: false }); },
  async secret(id){
    if(adminLook.secret && adminLook.secret.id === id) adminLook.secret = null;
    else try{ adminLook.secret = { id, words: (await withRetries(signal => api(`/api/admin/organizations/${id}/authenticator`, { signal }), { retries: 1 })).secret }; }catch(e){ console.error(e); alert('Could not load this. Try again.'); return; }
    adminArea.draw();
  },
  orgOff: id => adSure(`Suspend ${adOrg(id).boat_name}?`, (note, dueAmount) => adminSend('POST', `/api/admin/organizations/${id}/suspend`, { note, dueAmount }), { note: true, amount: true, more: `Nobody in the company can use the app and customers can\u2019t see its trips. After 15 days it is deleted by itself. ${adComing(id)}` }),
  orgOn: id => adSure(`Open ${adOrg(id).boat_name} again?`, () => adminSend('POST', `/api/admin/organizations/${id}/unsuspend`)),
  orgGone: id => adSure(`Delete ${adOrg(id).boat_name} for good?`, async () => { await adminSend('DELETE', `/api/admin/organizations/${id}`); adminArea.show('companies'); adminArea.clear(); }, { more: `All its boats, trips, tickets, cargo and staff are deleted. This can\u2019t be undone. ${adComing(id)}` }),
  boatOff: id => adSure(`Suspend ${adBoat(id).name}?`, note => adminSend('POST', `/api/admin/boats/${id}/suspend`, { note }), { note: true, more: 'Nobody can use this boat in the app. After 15 days it is deleted by itself.' }),
  boatOn: id => adSure(`Open ${adBoat(id).name} again?`, () => adminSend('POST', `/api/admin/boats/${id}/unsuspend`)),
  boatGone: id => adSure(`Delete ${adBoat(id).name} for good?`, async () => {
    const company = (adminArea.get('/api/admin/organizations').organizations.find(o => o.boats.some(b => b.id === id)) || {}).id;
    await adminSend('DELETE', `/api/admin/boats/${id}`);
    adminArea.show('company', company); adminArea.clear();
  }, { more: 'Its trips, tickets and cargo are deleted with it. This can\u2019t be undone.' }),
  proOn: id => adSure('Give Pro for 30 days?', () => adminApproveProForOrganization(id)),
  proOff: id => adSure('Take Pro away?', () => adminRevokeProForOrganization(id)),
  unblock: id => adSure('Unblock this number?', () => adminSend('POST', `/api/admin/blocked-numbers/${id}/unblock`)),
  async approve(id){
    const answer = await adDo('POST', `/api/admin/boat-requests/${id}/approve`, 'Approved');
    if(answer && answer.paymentScreenshot) downloadDataUrl(answer.paymentScreenshot, `payment-slip-${(answer.requestedBoatName || 'boat').replace(/[^a-z0-9]+/gi, '-')}.jpg`);
  },
  reject: id => adminArea.openForm({ title: 'Refuse this boat', save: 'Refuse', fields: [{ id: 'note', label: 'Why (optional)', type: 'text', value: '', max: 200 }], submit: v => adminSend('POST', `/api/admin/boat-requests/${id}/reject`, v) }),
  // To everybody, a kind of user, or one company's owner.
  write(id){
    const one = id && adOrg(id).boat_name, to = [['owners', 'All owners'], ['staff', 'All staff'], ['customers', 'All customers'], ['everyone', 'Everybody']];
    adminArea.openForm({
      title: 'Send a message', sub: one ? `To the owner of ${one}. It shows in their notifications in the app.` : 'It shows in their notifications in the app. No text messages are sent.', save: 'Send',
      fields: [!one && { id: 'to', label: 'To', type: 'select', options: to, value: 'owners' }, { id: 'title', label: 'Title', type: 'text', value: '', max: 80 }, { id: 'body', label: 'Message', type: 'lines', value: '' }],
      check: v => !v.title ? 'Write a title.' : v.body.trim().length > 300 ? 'The message is too long. Use up to 300 letters.' : '',
      async submit(v){
        const who = one ? `the owner of ${one}` : to.find(x => x[0] === v.to)[1].toLowerCase();
        if(!(await askChoice(`Send this to ${who}?`, `${v.title}\n${v.body}`, [{ label: 'Yes, send it', value: true, main: true }], '', 'No'))) throw Object.assign(new Error('Not sent.'), { status: 400 });
        return adminSend('POST', '/api/admin/message', { ...v, ...(one && { to: 'company', organizationId: id }) });
      },
      done(answer){ showToast(countOf(answer.sent, 'Sent to 1 person', 'Sent to {n} people')); adminArea.closeForm(); },
    });
  },
  login(){
    const s = adminArea.get('/api/admin/settings').settings, key = (id, label, hint) => ({ id, type: 'html', html: `<label for="ad-${id}">${label}</label><input type="password" id="ad-${id}" autocomplete="${id === 'now' ? 'current' : 'new'}-password">${hint ? `<p class="fl-hint">${hint}</p>` : ''}` });
    const of = id => document.getElementById('ad-' + id).value;
    adminArea.openForm({
      title: 'Username and password', sub: 'Your other devices are signed out when you change it.', fields: [{ id: 'name', label: 'Username', type: 'text', value: s.username }, key('now', 'Password you use now'), key('new', 'New password', 'At least 10 letters or numbers.'), key('again', 'New password again')],
      check: v => !v.name ? 'Write a username.' : !of('now') ? 'Write the password you use now.' : of('new').length < 10 ? 'The new password needs at least 10 letters or numbers.' : of('new') !== of('again') ? 'The two new passwords are not the same.' : '',
      submit: v => adminSend('POST', '/api/admin/settings/credentials', { newUsername: v.name, newPassword: of('new'), passkey: of('now') }),
    });
  },
  bank(){
    const s = adminArea.get('/api/admin/settings').settings;
    adminArea.openForm({
      title: 'Your bank accounts', sub: 'Shown to companies that have something to pay you.',
      fields: [['bankAccountName', 'BML account name'], ['bankAccountNumber', 'BML account number'], ['mibAccountName', 'MIB account name'], ['mibAccountNumber', 'MIB account number']].map(([id, label]) => ({ id, label, type: 'text', value: s[id] })),
      submit: v => adminSend('POST', '/api/admin/settings/bank', v),
    });
  },
  async rule(key, button){
    const [, name, on, off] = adRuleOf(key), next = !adminArea.get('/api/admin/switches').switches[key];
    if(await askChoice(`${next ? 'Switch on' : 'Switch off'}: ${name}?`, `${next ? on : off}\n\nThis is for the whole app and works right away.`, [{ label: next ? 'Yes, switch it on' : 'Yes, switch it off', value: true, main: true }], '', 'No')) adminArea.act('POST', '/api/admin/switches', { [key]: next }, { button, say: next ? 'Switched on' : 'Switched off' });
  },
  async phone(arg, button){
    button.disabled = true;
    const on = state.adminPushSubscribed, ok = on ? await unsubscribeAdminFromPush() : await subscribeAdminToPush();
    if(ok) state.adminPushSubscribed = !on;
    else if(!on && window.Notification?.permission === 'denied') alert('Notifications are turned off for seePlan in this phone\u2019s settings.');
    adminArea.draw();
  },
  readAll: () => adDo('POST', '/api/admin/notifications/read-all', ''),
  note: id => openAdminNote(((adminArea.get('/api/admin/notifications') || {}).notifications || []).find(n => n.id === id)),
  async others(){ if(await adminArea.ask('Sign out the other devices?', 'You stay signed in here.', 'Yes, sign them out', 'No')) adDo('POST', '/api/admin/sign-out-others', 'Signed out'); },
  logout(){
    signOut('admin'); clearAdminSession(); stopAdminNotificationPolling();
    Object.assign(state, { adminAuthed: false, adminUsername: '', adminPushSubscribed: null });
    adminArea.forget(); renderAdmin();
  },
};

/* ---------------- Putting it together ---------------- */
const adminArea = createArea({
  isOpen: () => state.entryMode === 'admin' && state.adminAuthed,
  source: (view, arg) => ({
    '': ['/api/admin/overview', adLinesPath()], companies: '/api/admin/organizations', company: ['/api/admin/organizations', `/api/admin/organizations/${encodeURIComponent(arg)}/more`], usage: `/api/admin/usage${arg ? `?month=${encodeURIComponent(arg)}` : ''}`, boat: ['/api/admin/organizations', `/api/admin/boats/${encodeURIComponent(arg)}/usage`], trips: `/api/admin/trips${arg ? `?day=${encodeURIComponent(arg)}` : ''}`,
    tickets: `/api/admin/tickets?q=${encodeURIComponent(arg || '')}`, people: `/api/admin/people?q=${encodeURIComponent(arg || '')}`, notes: '/api/admin/notifications', blocked: '/api/admin/blocked-numbers', requests: '/api/admin/boat-requests',
    proRequests: '/api/admin/pro-requests', payments: '/api/admin/pro-payments', log: '/api/admin/log', settings: ['/api/admin/settings', '/api/admin/switches'], rules: '/api/admin/switches',
  }[view]),
  soft: path => path.startsWith('/api/admin/usage-lines'),
  screens: { '': adHome, companies: adCompanies, company: adCompany, boat: adBoatPage, usage: adUsage, trips: adTrips, tickets: adTickets, people: adPeople, more: adMore, notes: adNotes, blocked: adBlocked, requests: adRequests, proRequests: adProRequests, payments: adPayments, log: adLog, settings: adSettings, rules: adRules },
  on: adminDo,
  reset: () => Object.assign(adminLook, { filter: 'all', find: '', from: 'companies', fromArg: null, boatFrom: 'company', boatArg: null, range: '30', dates: [], lines: null, asked: '', secret: null }),
});
const adminDraw = adminArea.draw;
adminArea.draw = () => { // the tabs, and what a page needs beside its buttons
  if(!adminArea.isOpen()) return;
  const root = adminArea.root(), open = [...root.querySelectorAll('details[open] summary')].map(x => x.textContent);
  drawAdminTabs();
  adminDraw();
  root.querySelectorAll('details summary').forEach(x => { if(open.includes(x.textContent)) x.parentElement.open = true; });
  for(const [id, view] of [['ad-ticket-find', 'tickets'], ['ad-people-find', 'people']]) document.getElementById(id)?.addEventListener('submit', e => { e.preventDefault(); adminArea.go(view, e.target.querySelector('input').value.trim() || undefined); });
  wireLines(root);
  const find = document.getElementById('ad-company-find');
  if(find){
    const look = () => {
      adminLook.find = find.value;
      const q = find.value.trim().toLowerCase(), cards = [...root.querySelectorAll('[data-find]')];
      cards.forEach(c => { c.hidden = !c.dataset.find.includes(q); });
      document.getElementById('ad-none').hidden = cards.some(c => !c.hidden);
    };
    find.addEventListener('input', look); look();
  }
  root.querySelectorAll('[data-rule]').forEach(x => x.addEventListener('change', () => adDo('POST', '/api/admin/switches', 'Saved', { [x.dataset.rule]: Number(x.value) })));
  root.querySelectorAll('[data-tell]').forEach(x => x.addEventListener('change', () => adDo('POST', '/api/admin/settings/notifications', 'Saved', Object.fromEntries(AD_TELL.map(([k]) => [k, root.querySelector(`[data-tell="${k}"]`)?.checked ?? adminArea.get('/api/admin/settings').settings[k]])))));
};
const adminUnread = () => (state.adminNotifications || []).filter(x => !x.read).length;
function drawAdminTabs(){
  drawBell();
  const el = document.getElementById('tabs'), view = adminArea.view, under = view === 'company' ? ADMIN_UNDER[adminLook.from] ?? adminLook.from : ADMIN_UNDER[view] ?? view;
  el.style.display = 'flex';
  el.innerHTML = ADMIN_TABS.map(([id, icon, words]) => `<button type="button" class="${id === under ? 'active' : ''}"${id === under ? ' aria-current="page"' : ''} data-admin-tab="${id}">${uiIcon(icon)}<span>${words}</span></button>`).join('');
  el.querySelectorAll('button').forEach(b => b.addEventListener('click', () => { adminArea.stale(); adminArea.go(b.dataset.adminTab); }));
}
// The signed-in page: the same tabs and page as the rest of the app.
function drawAdmin(){
  document.getElementById('gate-area').style.display = 'none';
  document.getElementById('gate-area').innerHTML = '';
  document.getElementById('panel').style.display = 'block';
  updateHeaderLine();
  if(state.adminPushSubscribed === null) checkAdminPushSubscribed().then(on => { state.adminPushSubscribed = on; if(adminArea.view === 'notes') adminArea.draw(); });
  adminArea.draw();
}
// The list was read again (every 25 seconds, see pollAdminNotificationsOnce).
let adminNewest = '';
function adminNews(){
  if(!adminArea.isOpen()) return;
  drawAdminTabs();
  const newest = ((state.adminNotifications || [])[0] || {}).id || '', changed = adminNewest && newest !== adminNewest;
  adminNewest = newest;
  if(changed && !adminArea.form && ['', 'notes', 'companies'].includes(adminArea.view)){ adminArea.stale(); adminArea.refresh(); }
}
// Opens what a notification is about.
function openAdminNote(n){
  if(!n) return;
  if(!n.read){ n.read = true; adminSend('POST', `/api/admin/notifications/${n.id}/read`).catch(e => console.error(e)); (state.adminNotifications || []).filter(x => x.id === n.id).forEach(x => { x.read = true; }); }
  adminArea.stale();
  if(n.type === 'pro_request' && PRO_ON) adminArea.go('proRequests');
  else if(n.reference_type === 'organization' && n.reference_id) adminDo.company(n.reference_id);
  else if(n.reference_type === 'boat_request') adminArea.go('requests');
  else adminArea.go('notes');
}
