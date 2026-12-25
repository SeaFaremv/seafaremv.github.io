// Fleet screens: the owner's boat list, one boat's fuel, engine hours,
// faults, repairs and papers, and the short "Boat" screen staff use.
//
// Loaded before the main script in index.html and shares its helpers (t, tf,
// api, escapeHtml, uiIcon, askChoice...), its session and its bottom bar.
// What is due or looks wrong is worked out by the server (fleet-rules.js).

const fleet = {
  opened: new Set(), // boats whose card is open in the list
  view: '',        // '' is the first screen: list, boat or crew, by role
  form: null,      // { kind, entry, faultId, type } while a form is open
  boats: null,     // owner's list
  boat: null,      // the open boat, as the server described it
  entries: [],
  loadedAt: 0, loading: false, again: false, failed: '',
  sending: new Set(),
};
const PAPER_NAMES = { insurance: 'Insurance', registration: 'Registration', safety: 'Safety certificate', radio: 'Radio licence' };

function fleetIsLead(){ return state.role === 'owner' || state.role === 'manager'; }
// What the owner lets this person do. The server checks it too.
function may(what){ const b = state.role === 'staff' && fleetBoat(); return !b || !b.allow || !!b.allow[what]; }
function fleetBoat(){ return fleet.boat && fleet.boat.id === CURRENT_BOAT_ID ? fleet.boat : null; }
// What is keeping the open boat in, or '' when it can sail (as last heard).
function fleetStop(){ const b = fleetBoat(); return (b && b.stopped) || ''; }

/* ---------------- Which kind of boat is open ---------------- */
// Kept on the phone, so the right tabs show before the server answers.
const KINDS_KEY = 'seafare_kinds_v1';
const boatKinds = (() => { try{ return JSON.parse(localStorage.getItem(KINDS_KEY)) || {}; }catch(e){ return {}; } })();
function rememberBoat(b){
  if(!b || !b.kind) return;
  boatKinds[b.id] = b.kind;
  if(b.ownerType) boatKinds.owner = b.ownerType;
  try{ localStorage.setItem(KINDS_KEY, JSON.stringify(boatKinds)); }catch(e){}
}
function isSpeedboat(id){ return boatKinds[id || CURRENT_BOAT_ID] === 'speedboat'; }
function ownsBoth(){ return state.role === 'owner' && ((state.orgData && state.orgData.ownerType) || boatKinds.owner) === 'both'; }

/* ---------------- Loading ---------------- */
async function fleetGet(path){ return withRetries(signal => api(path, { signal }), { retries: 1 }); }
// Loads the open boat. True when it worked. An older server without Fleet
// answers 404; nothing is blocked then.
async function loadFleetBoat(){
  const boatId = CURRENT_BOAT_ID, role = state.role;
  if(!boatId || !INTERNAL_ROLES.includes(role)) return false;
  try{
    const data = await fleetGet(`/api/fleet/${boatId}`);
    if(boatId !== CURRENT_BOAT_ID || role !== state.role) return false;
    rememberBoat(data.boat); fleet.boat = data.boat; fleet.entries = data.entries; fleet.failed = '';
    return true;
  }catch(e){
    console.error('loadFleetBoat failed', e);
    if(boatId === CURRENT_BOAT_ID) fleet.failed = fleetFailure(e);
    return false;
  }
}
async function loadFleetList(){
  try{
    const [data] = await Promise.all([fleetGet('/api/fleet'), loadOrg()]);
    fleet.boats = data.boats; fleet.failed = '';
    data.boats.forEach(b => { _boatNameCache[b.id] = b.name; rememberBoat(b); });
    return true;
  }catch(e){ console.error('loadFleetList failed', e); fleet.failed = fleetFailure(e); return false; }
}
function fleetFailure(e){
  return e.status === 404 ? 'The app is being updated. Try again in a few minutes.' : 'Could not load. Check your connection and try again.';
}
async function refreshFleet(){
  if(fleet.loading){ fleet.again = true; return; } // something else is wanted now
  fleet.loading = true;
  try{
    do{ fleet.again = false; await sendWaitingEntries(); await (fleetShowsList() ? loadFleetList() : loadFleetBoat()); } while(fleet.again);
  } finally{ fleet.loading = false; fleet.loadedAt = Date.now(); }
  if(state.tab === 'fleet') renderFleet();
}
// Called now and then by the page's own polling. Redraws only what changed.
async function pollFleet(){
  // The owner changed what this person may do: their tabs and lists change too.
  if(state.role === 'staff' && !fleet.loading && !fleet.form){
    const was = JSON.stringify((fleetBoat() || {}).allow);
    if(await loadFleetBoat() && JSON.stringify(fleet.boat.allow) !== was){ await refreshData(); if(!document.querySelector('[data-choice]')) render(); }
  }
  const area = window.areaOf && areaOf(state.tab);
  if(area){ if(!area.form && !area.loading && !document.querySelector('#panel input:focus, #panel select:focus')) await area.refresh(); return; }
  if(fleet.loading || fleet.form) return;
  if(state.tab === 'fleet' && fleet.view === 'crew'){ if(!document.querySelector('[data-choice]')) await crew.refresh(); return; }
  if(state.tab === 'fleet'){ if(!document.querySelector('[data-choice]')) await refreshFleet(); return; }
  if(state.tab !== 'dashboard') return;
  const trip = currentOpenTrip();
  if(isSpeedboat() || !trip || trip.departed) return;
  const before = fleetStop();
  if(await loadFleetBoat() && fleetStop() !== before && state.tab === 'dashboard' && !state.addCustomerOpen) renderDashboard();
}
function forgetFleet(){ fleet.opened.clear(); ['people', 'work', 'booking', 'money'].forEach(x => window.areaOf && areaOf(x).forget()); window.areaOf && crew.forget(); Object.assign(fleet, { view: '', form: null, boats: null, boat: null, entries: [], loadedAt: 0, failed: '' }); }

/* ---------------- Entries waiting for signal ---------------- */
// Every fuel, hours and fault entry is kept on the phone until the server
// has it. Only the person who made it, on that boat, sends it later.
const WAITING_KEY = 'seafare_fleet_waiting_v1';
function readWaiting(){ try{ return JSON.parse(localStorage.getItem(WAITING_KEY)) || []; }catch(e){ return []; } }
function writeWaiting(list){ try{ localStorage.setItem(WAITING_KEY, JSON.stringify(list)); return true; }catch(e){ return false; } }
function keepWaiting(item){ return writeWaiting(readWaiting().filter(x => x.body.id !== item.body.id).concat(item)); }
function dropWaiting(id){ writeWaiting(readWaiting().filter(x => x.body.id !== id)); }
function myWaiting(){
  const name = state.staffName || '';
  return readWaiting().filter(x => x.boatId === CURRENT_BOAT_ID && x.role === state.role && x.name === name);
}
let _sendingWaiting = false;
async function sendWaitingEntries(){
  if(_sendingWaiting || !navigator.onLine || !INTERNAL_ROLES.includes(state.role)) return;
  _sendingWaiting = true;
  try{
    for(const item of myWaiting()){
      if(fleet.sending.has(item.body.id)) continue;
      if(item.boatId !== CURRENT_BOAT_ID || item.role !== state.role) return; // signed out or switched meanwhile
      try{
        // Nobody is there to answer a question about odd numbers, so they
        // are saved and marked for the owner to look at.
        await withRetries(signal => api(`/api/fleet/${item.boatId}/entries`, { method: 'POST', signal, body: { ...item.body, confirm: true } }), { retries: 0 });
        dropWaiting(item.body.id);
      }catch(e){
        if(e.status !== 400 && e.status !== 409) return; // no signal, or signed out: later
        console.error('a waiting entry was refused', e);
        dropWaiting(item.body.id);
        alert(`${t('An entry made earlier could not be saved.')} ${t(e.message)}`);
      }
    }
  } finally { _sendingWaiting = false; }
}
window.addEventListener('online', () => sendWaitingEntries().then(() => { if(state.tab === 'fleet') refreshFleet(); }));

/* ---------------- Saving ---------------- */
function newEntryId(){ return [Date.now().toString(36), Math.random().toString(36).slice(2, 12), Math.random().toString(36).slice(2, 12)].join('-'); }
// Asks about numbers that look wrong. True to save them as they are.
async function askAboutNumbers(answer, data){
  const last = (answer.last || []).map(fleetNumber).join(' / ');
  const say = {
    price: tf('This is MVR {price} a litre, which is not the usual price.', { price: fleetNumber(Math.round(data.total / (data.litres || 1) * 100) / 100) }),
    lower: tf('The last engine hours were {last}. The new number is lower.', { last }),
    high: tf('The last engine hours were {last}. The new number is more than the time since then.', { last }),
  }[answer.check] || '';
  return !!(await askChoice(t('Check the numbers'), say, [{ label: t('They are right, save'), value: true, main: true }]));
}
// Resolves to 'saved', 'waiting' (kept on the phone) or '' (not saved).
async function saveEntry(kind, data, photo){
  const body = { id: newEntryId(), kind, data, at: new Date().toISOString() };
  if(photo !== undefined) body.photo = photo;
  const item = { boatId: CURRENT_BOAT_ID, role: state.role, name: state.staffName || '', body };
  const canWait = ['fuel', 'hours', 'fault'].includes(kind) && keepWaiting(item);
  fleet.sending.add(body.id);
  try{
    if(canWait && !navigator.onLine) return 'waiting';
    const send = confirm => withRetries(signal => api(`/api/fleet/${item.boatId}/entries`, { method: 'POST', signal, body: { ...body, confirm } }), { retries: 0, timeoutMs: photo ? 60000 : 20000 });
    let answer = await send(false);
    if(answer.check){
      if(!(await askAboutNumbers(answer, data))){ dropWaiting(body.id); return ''; }
      answer = await send(true);
    }
    dropWaiting(body.id);
    return 'saved';
  }catch(e){
    if(canWait && (!e.status || e.status >= 500 || e.status === 401)) return 'waiting';
    dropWaiting(body.id);
    throw e;
  } finally { fleet.sending.delete(body.id); }
}
async function changeEntry(entry, data, photo){
  const send = confirm => withRetries(signal => api(`/api/fleet/${CURRENT_BOAT_ID}/entries/${entry.id}`, { method: 'PUT', signal, body: { data, photo, version: entry.version, confirm } }), { retries: 0, timeoutMs: photo ? 60000 : 20000 });
  const answer = await send(false);
  if(!answer.check) return 'saved';
  if(!(await askAboutNumbers(answer, data))) return '';
  await send(true);
  return 'saved';
}
async function fleetDo(button, work){
  button.disabled = true;
  try{ await work(); }
  catch(e){
    console.error('fleet action failed', e);
    alert(t(e.status && e.status < 500 ? e.message : 'Something went wrong. Try again.'));
  }
  button.disabled = false;
  await refreshFleet();
}

/* ---------------- Words and numbers ---------------- */
function fleetNumber(n){ return Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
function fleetDay(iso){ return new Date(new Date(iso).getTime() + 5 * 3600000).toISOString().slice(0, 10); } // Maldives day
function fleetDate(iso){ return fleetDay(iso) === fleetDay(new Date()) ? t('Today') : fmtDMY(fleetDay(iso)); }
function fleetWhen(iso){ return `${fleetDate(iso)} ${new Date(new Date(iso).getTime() + 5 * 3600000).toISOString().slice(11, 16)}`; }
function fleetDays(n){ return n === 0 ? t('Today') : n === 1 ? t('1 day') : tf('{n} days', { n }); }
function fleetHours(list){ return list && list.length ? list.map(fleetNumber).join(' / ') : t('Not entered'); }
function paperName(p){ return p.type === 'other' ? p.name : t(PAPER_NAMES[p.type]); }
function fleetService(s){
  if(!s) return t('Not set');
  if(s.left !== null) return s.left <= 0 ? t('Due now') : tf('in {n} hours', { n: fleetNumber(s.left) });
  if(s.days !== null) return s.days < 0 ? t('Due now') : fmtDMY(s.on);
  return tf('at {n} hours', { n: fleetNumber(s.at) });
}
function fleetPill(cls, words){ return `<span class="status-pill status-${cls}">${escapeHtml(words)}</span>`; }
function fleetStatus(b){
  if(b.status === 'sea') return fleetPill('in_transit', t('At sea'));
  if(b.status === 'delivering') return fleetPill('in_transit', t('Delivering'));
  if(b.stopped) return fleetPill('bad', t('Can\u2019t sail'));
  if(b.status === 'planned') return fleetPill('loaded', t('Trip today'));
  return b.status === 'loading' ? fleetPill('loaded', t('Loading')) : fleetPill('delivered', t('No trip'));
}
function fleetAttention(a){
  const paper = a.type ? paperName(a) : '';
  const say = {
    stopped: ['Can\u2019t sail', a.what, 'bad', 'Repair', 'faults'],
    paper_ended: [`${paper}: ${t('ended')}`, fmtDMY(a.ends), 'bad', 'Ended', 'papers'],
    paper_soon: [`${paper}: ${tf('ends in {days}', { days: fleetDays(a.days) })}`, fmtDMY(a.ends), 'pending', 'Soon', 'papers'],
    service_due: ['Service is due', '', 'bad', 'Service', 'faults'],
    service_hours: [tf('Service in {n} engine hours', { n: fleetNumber(a.hours) }), '', 'pending', 'Soon', 'faults'],
    service_days: [`${t('Service')}: ${fleetDays(a.days)}`, '', 'pending', 'Soon', 'faults'],
    fault: ['Fault', a.what, 'pending', 'Fault', 'faults'],
    staff: [tf('Staff waiting for approval: {n}', { n: a.count }), '', 'loaded', 'Staff', 'staff'],
  }[a.code];
  return say && { title: t(say[0]), more: say[1], cls: say[2], tag: t(say[3]), view: say[4] };
}
function attentionList(items){ // [{ boat, a }]
  const rows = items.map(({ boat, a, named }) => ({ boat, named, say: fleetAttention(a) })).filter(x => x.say);
  if(!rows.length) return '';
  return `<div class="fl-group">${t('Needs attention')}</div><div class="fl-list">${rows.map(({ boat, named, say }) => `
    <button type="button" class="fl-line" data-fl-open="${escapeHtml(boat.id)}" data-fl-to="${say.view}">
      <div><b>${escapeHtml(say.title)}</b>${named || say.more ? `<small>${escapeHtml([named && boat.name, say.more].filter(Boolean).join(' \u00b7 '))}</small>` : ''}</div>
      ${fleetPill(say.cls, say.tag)}</button>`).join('')}</div>`;
}
function stopNote(what, more){
  return what ? `<div class="fl-stop"><b>${t('This boat can\u2019t sail')}</b>${escapeHtml(what)}${more ? `<br>${t(more)}` : ''}</div>` : '';
}

/* ---------------- Screens ---------------- */
function fleetShowsList(){ return state.role === 'owner' && !fleet.view && !fleet.form; }
function fleetGo(view, form){
  Object.assign(fleet, { view, form: form || null });
  const panel = document.getElementById('panel');
  panel.innerHTML = ''; panel.scrollTop = 0;
  renderFleet();
  if(!fleet.form && view !== 'crew') refreshFleet();
}
function fleetHome(){ fleet.view = ''; fleet.form = null; fleet.loadedAt = 0; document.getElementById('panel').innerHTML = ''; }
// Opens one boat from the list, loading its trip and cargo as well, so Trip
// and Cargo always belong to the boat that is open.
async function openFleetBoat(boatId, view, tripId){
  if(boatId !== CURRENT_BOAT_ID){
    CURRENT_BOAT_ID = boatId;
    saveSession('owner', null, boatId);
    Object.assign(state, { shipments: [], trips: [], addCustomerOpen: false });
    Object.assign(fleet, { boat: null, entries: [], loading: true });
    document.getElementById('panel').innerHTML = `<div class="empty" style="padding:48px 20px;">${t('Loading\u2026')}</div>`;
    try{ await refreshData(); } finally { fleet.loading = false; }
    if(CURRENT_BOAT_ID !== boatId || state.entryMode !== 'internal') return;
    updateHeaderLine();
  }
  if(view === 'booking' && tripId) booking.show('trip', tripId);
  if(view === 'booking' || view === 'cargo'){ location.hash = view === 'cargo' ? 'shipments' : view; return; }
  if(view === 'staff'){ state.settingsTab = 'staff'; location.hash = 'settings'; return; }
  if(state.tab !== 'fleet'){ fleet.view = view || 'boat'; fleet.form = null; render(); return; }
  fleetGo(view || 'boat');
  renderTabs();
}
async function openFleetTrip(boatId, kind, tripId){
  if(kind === 'speedboat'){ openFleetBoat(boatId, 'booking', tripId); return; }
  await openFleetBoat(boatId, 'boat');
  if(CURRENT_BOAT_ID === boatId) location.hash = 'dashboard';
}
function renderFleet(){
  const panel = document.getElementById('panel');
  // Redrawing would wipe what is being typed.
  if(fleet.form){ if(!document.getElementById('fl-form')) renderFleetForm(panel); return; }
  if(fleet.view === 'crew'){ crew.arg = CURRENT_BOAT_ID; crew.draw(); return; }
  const list = fleetShowsList(), ready = list ? fleet.boats : fleetBoat();
  if(!ready){
    if(fleet.failed && !fleet.loading){
      panel.innerHTML = `<div class="empty" style="padding:48px 20px;">${t(fleet.failed)}<br><button type="button" class="btn btn-primary" id="fl-retry" style="margin-top:16px;">${t('Try again')}</button></div>${waitingList()}`;
      document.getElementById('fl-retry').addEventListener('click', () => { fleet.failed = ''; renderFleet(); });
      if(!list && !fleetIsLead()) panel.insertAdjacentHTML('beforeend', crewButtons());
      wireFleet(panel);
      return;
    }
    panel.innerHTML = `<div class="empty" style="padding:48px 20px;">${t('Loading\u2026')}</div>`;
  } else {
    const screens = { fuel: fuelScreen, faults: faultsScreen, papers: papersScreen };
    panel.innerHTML = list ? listScreen() : !fleetIsLead() ? crewScreen(ready) : (screens[fleet.view] || boatScreen)(ready);
    wireFleet(panel);
  }
  if(!ready || Date.now() - fleet.loadedAt > 5000) refreshFleet();
}
function backButton(to, words){ return `<button type="button" class="btn-link sf-back" data-fl-view="${to}">${uiIcon('back')}${escapeHtml(words)}</button>`; }
function backToBoat(b){ return backButton('boat', b.name); }

function listScreen(){
  const details = new Map(fleet.boats.map(b => [b.id, b])), all = state.orgBoats || fleet.boats;
  const usable = b => details.has(b.id) && (b.is_primary || isOrgPro() || all.length === 1);
  const attention = all.filter(usable).flatMap(b => details.get(b.id).attention.map(a => ({ boat: details.get(b.id), a, named: true }))).sort((x, y) => x.a.rank - y.a.rank);
  const card = b => {
    if(!usable(b)) return `<button type="button" class="fl-card fl-tap" data-fl-closed="${escapeHtml(b.id)}"><div class="fl-top"><span class="ic">${uiIcon('fleet')}</span><div><b>${escapeHtml(b.name)}</b></div>${fleetPill('bad', details.has(b.id) ? t('Needs Pro') : t('Suspended'))}</div></button>`;
    const d = details.get(b.id);
    const say = d.stopped || d.details.registration || '';
    const open = fleet.opened.has(b.id), more = `fl-more-${escapeHtml(b.id)}`;
    return `<div class="fl-card"><button type="button" class="fl-tap fl-head" data-fl-more="${escapeHtml(b.id)}" aria-expanded="${open}" aria-controls="${more}"><div class="fl-top"><span class="ic">${uiIcon(d.kind === 'speedboat' ? 'speed' : 'fleet')}</span><div><b>${escapeHtml(d.name)}</b>${say ? `<small>${escapeHtml(say)}</small>` : ''}</div>${fleetStatus(d)}${uiIcon('chev', 'chev')}</div></button>
      <div id="${more}"${open ? '' : ' hidden'}>${tripsAndCrew(d)}
      <div class="fl-two"><div><span>${t('Last fuel')}</span><b>${d.lastFuel ? `${fleetNumber(d.lastFuel.litres)} L, ${fleetDate(d.lastFuel.at)}` : t('Not entered')}</b></div>
        <div><span>${t('Next service')}</span><b>${fleetService(d.service)}</b></div></div>
      <button type="button" class="btn btn-primary fl-openboat" data-fl-open="${escapeHtml(b.id)}">${t('Open this boat')}</button></div></div>`;
  };
  return `<h2>${t('Fleet')}</h2><p class="sub">${fleetCount(all.map(b => (details.get(b.id) || b).kind))}</p>
    ${attentionList(attention)}${attention.length ? `<div class="fl-group">${t('Boats')}</div>` : ''}
    ${all.map(card).join('')}
    <button type="button" class="btn btn-ghost" data-fl-add-boat style="width:100%;">${t('Add a boat')}</button>`;
}
// Island names in Latin letters read left to right in Dhivehi too, so the arrow follows the names.
const sfWay = stops => { const dv = /[\u0780-\u07bf]/.test(stops[0] || ''); return `${dv ? '\u2067' : '\u2066'}${stops.join(dv ? ' \u2190 ' : ' \u2192 ')}\u2069`; };
// One thing or several: "1 seat", "4 seats".
const countOf = (n, one, many) => n === 1 ? t(one) : tf(many, { n });
function fleetCount(kinds){
  const n = kinds.filter(k => k === 'speedboat').length, c = kinds.length - n;
  return [n ? n === 1 ? t('1 speedboat') : tf('{n} speedboats', { n }) : '', c ? c === 1 ? t('1 cargo boat') : tf('{n} cargo boats', { n: c }) : ''].filter(Boolean).join(', ');
}
// The next trips of a boat and the people on it, on its card and its page.
// An older server doesn't send them.
function tripsAndCrew(b){
  if(!b.trips || !b.crew) return '';
  const trip = x => `<button type="button" class="fl-trip" data-fl-gotrip="${escapeHtml(`${b.id}|${b.kind}|${x.id}`)}"><div><b>${escapeHtml(sfWay(x.stops))}</b><small>${escapeHtml([x.day ? [fmtDMY(x.day), x.leaves].filter(Boolean).join(' ') : x.leaves,
      x.seats ? tf('{a} of {b} seats', { a: x.sold, b: x.seats }) : '', x.parcels ? countOf(x.parcels, '1 parcel', '{n} parcels') : ''].filter(Boolean).join(', '))}</small></div>${x.sea ? fleetPill('in_transit', t('At sea')) : ''}${uiIcon('chev', 'chev')}</button>`;
  const person = p => `<div><span>${escapeHtml(t(JOB_NAMES[p.job]))}</span><b>${escapeHtml(p.name)}${p.away.map(a => `<small>${escapeHtml(`${t(DAY_NAMES[a.status])}, ${fmtDMY(a.day)}`)}</small>`).join('')}</b></div>`;
  return `<div class="fl-part"><h4>${t('Trips')}</h4>${b.trips.map(trip).join('') || `<p class="fl-hint">${t('No trip planned')}</p>`}</div>
    <div class="fl-part"><h4>${t('Staff')}</h4><div class="fl-stats">${b.crew.map(person).join('') || `<p class="fl-hint">${t('Nobody is on this boat yet.')}</p>`}</div>
      <button type="button" class="btn btn-ghost" data-fl-crew="${escapeHtml(b.id)}">${t('Change staff')}</button></div>`;
}
function boatScreen(b){
  const papers = fleet.entries.filter(e => e.kind === 'paper');
  const paper = b.attention.find(a => a.code.startsWith('paper'));
  const row = (view, title, more) => `<button type="button" class="fl-line" data-fl-view="${view}"><div><b>${t(title)}</b><small>${escapeHtml(more)}</small></div>${uiIcon('chev', 'chev')}</button>`;
  const service = b.service;
  return `${state.role === 'owner' ? backButton('', t('Fleet')) : ''}
    <div class="fl-top" style="margin-bottom:14px;"><div><h2>${escapeHtml(b.name)}</h2><small>${escapeHtml([t(b.kind === 'speedboat' ? 'Speedboat' : 'Cargo boat'), b.details.registration].filter(Boolean).join(', '))}</small></div>${fleetStatus(b)}</div>
    ${stopNote(b.stopped, 'Clear the fault or finish the repair to use it again.')}
    <div class="fl-pair"><button type="button" class="btn btn-primary" data-fl-trip>${t(b.kind === 'speedboat' ? 'See trips' : 'Open trip')}</button><button type="button" class="btn btn-ghost" data-fl-form="fuel">${t('Log fuel')}</button></div>
    ${attentionList(b.attention.filter(a => a.code !== 'stopped').map(a => ({ boat: b, a })))}
    ${b.crew ? `<div class="fl-card fl-first" style="margin-top:12px;">${tripsAndCrew(b)}</div>` : ''}
    <div class="fl-card fl-stats" style="margin-top:12px;">
      <div><span>${t('Engine hours')}</span><b>${fleetHours(b.hours)}</b></div>
      <div><span>${t('Next service')}</span><b>${service && service.at !== null && service.left > 0 ? `${tf('at {n} hours', { n: fleetNumber(service.at) })}, ` : ''}${fleetService(service)}</b></div>
      <div><span>${t('Fuel this month')}</span><b>${b.month.litres ? `${fleetNumber(b.month.litres)} L, ${fmtMoney(b.month.total)}` : t('Not entered')}</b></div>
      <div><span>${t('Open faults')}</span><b>${b.openFaults || t('None')}</b></div>
    </div>
    <div class="fl-list">
      ${row('fuel', 'Fuel and engine hours', b.lastFuel ? `${t('Last fuel')}: ${fleetNumber(b.lastFuel.litres)} L, ${fleetDate(b.lastFuel.at)}` : t('Not entered'))}
      ${row('faults', 'Faults and repairs', b.openFaults || b.repairs ? tf('{a} faults, {b} repairs open', { a: b.openFaults, b: b.repairs }) : t('Nothing open'))}
      ${row('papers', 'Papers', paper ? fleetAttention(paper).title : papers.length ? t('All in date') : t('Not entered'))}
      ${state.role === 'owner' && b.kind === 'speedboat' ? `<button type="button" class="fl-line" data-fl-seats><div><b>${t('Edit seats')}</b><small>${b.seats ? countOf(b.seats, '1 seat', '{n} seats') : t('Not entered')}</small></div>${uiIcon('chev', 'chev')}</button>` : ''}
      ${state.role === 'owner' ? `<button type="button" class="fl-line" data-fl-form="details"><div><b>${t('Boat details')}</b><small>${t('Registration, length, engines, service')}</small></div>${uiIcon('chev', 'chev')}</button>` : ''}
    </div>${waitingList()}`;
}
function entryLine(e){
  const d = e.data;
  const title = e.kind === 'fuel' ? tf('{n} litres of fuel', { n: fleetNumber(d.litres) }) : e.kind === 'hours' ? `${t('Engine hours')} ${fleetHours(d.hours)}` : d.what;
  const more = [fleetWhen(e.at), fleetIsLead() ? e.by : '', e.kind === 'fuel' && d.hours ? `${t('Engine hours')} ${fleetHours(d.hours)}` : '', d.place, d.replaced ? t('New meter') : '', e.kind === 'fuel' ? fmtMoney(d.total) : ''].filter(Boolean).join(' \u00b7 ');
  const pill = e.waiting ? fleetPill('pending', t('Waiting for signal')) : e.kind === 'fault' ? (e.closedAt ? fleetPill('delivered', t('Cleared')) : fleetPill(d.stops ? 'bad' : 'pending', d.stops ? t('Can\u2019t sail') : t('Not fixed')))
    : d.check && fleetIsLead() ? fleetPill('pending', t('Check')) : '';
  const inside = `<div><b>${escapeHtml(title)}</b><small>${escapeHtml(more)}</small></div>${pill}`;
  return e.canEdit ? `<button type="button" class="fl-line" data-fl-edit="${escapeHtml(e.id)}">${inside}${uiIcon('chev', 'chev')}</button>` : `<div class="fl-line">${inside}</div>`;
}
function waitingList(){
  const list = myWaiting();
  return list.length ? `<div class="fl-group">${t('Saved on this phone')}</div><div class="fl-list">${list.map(x => entryLine({ ...x.body, waiting: true, by: x.name })).join('')}</div>` : '';
}
function fuelScreen(b){
  const list = fleet.entries.filter(e => e.kind === 'fuel' || e.kind === 'hours');
  return `${backToBoat(b)}<h2>${t('Fuel and engine hours')}</h2>
    <div class="fl-pair"><button type="button" class="btn btn-primary" data-fl-form="fuel">${t('Log fuel')}</button><button type="button" class="btn btn-ghost" data-fl-form="hours">${t('Enter engine hours')}</button></div>
    ${waitingList()}${list.length ? `<div class="fl-list">${list.map(entryLine).join('')}</div>` : `<div class="empty">${t('Nothing entered yet.')}</div>`}`;
}
function faultsScreen(b){
  const open = fleet.entries.filter(e => !e.closedAt), faults = open.filter(e => e.kind === 'fault'), repairs = open.filter(e => e.kind === 'repair');
  const done = fleet.entries.filter(e => e.closedAt).sort((x, y) => new Date(y.closedAt) - new Date(x.closedAt)).slice(0, 40);
  const repairMore = e => [e.data.workshop, e.data.cost !== null ? fmtMoney(e.data.cost) : ''].filter(Boolean).join(', ');
  const edit = e => `<button type="button" class="btn btn-ghost" data-fl-edit="${escapeHtml(e.id)}">${t('Edit')}</button>`;
  return `${backToBoat(b)}<h2>${t('Faults and repairs')}</h2><p class="sub">${t('Next service')}: ${fleetService(b.service)}</p>
    ${stopNote(b.stopped, 'Clear the fault or finish the repair to use it again.')}${waitingList()}
    <div class="fl-group">${t('Faults')}</div>
    ${faults.map(e => `<div class="fl-card"><div class="fl-top"><div><b>${escapeHtml(e.data.what)}</b><small>${escapeHtml(`${e.by}, ${fleetWhen(e.at)}`)}</small></div>${e.data.stops ? fleetPill('bad', t('Can\u2019t sail')) : fleetPill('pending', t('Not fixed'))}</div>
      <div class="fl-pair" style="margin-bottom:0;"><button type="button" class="btn btn-ghost" data-fl-close="${escapeHtml(e.id)}">${t('Fixed')}</button>${repairs.some(r => r.data.faultId === e.id) ? '' : `<button type="button" class="btn btn-ghost" data-fl-form="repair" data-fl-fault="${escapeHtml(e.id)}">${t('Add repair')}</button>`}${edit(e)}</div></div>`).join('') || `<div class="empty">${t('No open faults.')}</div>`}
    <button type="button" class="btn btn-ghost" data-fl-form="fault" style="width:100%;">${t('Report a fault')}</button>
    <div class="fl-group">${t('Repairs and services')}</div>
    ${repairs.map(e => `<div class="fl-card"><div class="fl-top"><div><b>${escapeHtml(e.data.what)}</b><small>${escapeHtml(repairMore(e) || fleetWhen(e.at))}</small></div>${fleetPill(e.data.stops ? 'bad' : 'pending', e.data.stops ? t('Out of use') : t('In progress'))}</div>
      <div class="fl-pair" style="margin-bottom:0;"><button type="button" class="btn btn-primary" data-fl-close="${escapeHtml(e.id)}">${t('Mark as finished')}</button>${edit(e)}</div></div>`).join('')}
    <button type="button" class="btn btn-ghost" data-fl-form="repair" style="width:100%;">${t('Add a repair or service')}</button>
    ${done.length ? `<div class="fl-group">${t('Finished')}</div><div class="fl-list">${done.map(e => `<button type="button" class="fl-line" data-fl-edit="${escapeHtml(e.id)}"><div><b>${escapeHtml(e.data.what)}</b><small>${escapeHtml([fleetDate(e.closedAt), e.kind === 'repair' ? repairMore(e) : ''].filter(Boolean).join(' \u00b7 '))}</small></div>${fleetPill('delivered', e.kind === 'repair' ? t('Done') : t('Cleared'))}</button>`).join('')}</div>` : ''}`;
}
function papersScreen(b){
  const papers = fleet.entries.filter(e => e.kind === 'paper'), today = fleetDay(new Date());
  const have = e => {
    const days = Math.round((Date.parse(e.data.ends) - Date.parse(today)) / 86400000);
    const pill = days < 0 ? fleetPill('bad', t('Ended')) : days <= 30 ? fleetPill('pending', fleetDays(days)) : fleetPill('delivered', t('In date'));
    return `<button type="button" class="fl-line" data-fl-edit="${escapeHtml(e.id)}"><div><b>${escapeHtml(paperName(e.data))}</b><small>${tf('Ends {date}', { date: fmtDMY(e.data.ends) })}</small></div>${pill}</button>`;
  };
  const rows = Object.keys(PAPER_NAMES).map(type => papers.filter(e => e.data.type === type).map(have).join('')
    || `<button type="button" class="fl-line" data-fl-form="paper" data-fl-type="${type}"><div><b>${t(PAPER_NAMES[type])}</b><small>${t('No date added')}</small></div>${fleetPill('loaded', t('Add'))}</button>`);
  return `${backToBoat(b)}<h2>${t('Papers')}</h2><p class="sub">${t('You are told 30 days before one ends.')}</p>
    <div class="fl-list">${rows.join('')}${papers.filter(e => e.data.type === 'other').map(have).join('')}</div>
    <button type="button" class="btn btn-ghost" data-fl-form="paper" data-fl-type="other" style="width:100%;">${t('Add another paper')}</button>
    <p class="fl-hint" style="margin:12px 2px;">${t('Only the owner and this boat\u2019s managers can see papers.')}</p>`;
}
function crewButtons(){
  return `<div class="fl-stack">${may('fuel') ? `<button type="button" class="btn btn-primary btn-lg" data-fl-form="fuel">${t('Log fuel')}</button>
    <button type="button" class="btn btn-ghost btn-lg" data-fl-form="hours">${t('Enter engine hours')}</button>` : ''}
    <button type="button" class="btn btn-ghost btn-lg" data-fl-form="fault">${t('Report a fault')}</button></div>`;
}
function crewScreen(b){
  return `<h2>${escapeHtml(b.name)}</h2><p class="sub">${t('What do you want to record?')}</p>
    ${stopNote(b.stopped, 'Loading can go on. The owner or a manager clears this.')}${crewButtons()}${waitingList()}
    ${fleet.entries.length ? `<div class="fl-group">${t('Your entries')}</div><div class="fl-list">${fleet.entries.map(entryLine).join('')}</div>` : ''}`;
}
function wireFleet(root){
  const on = (sel, fn) => root.querySelectorAll(sel).forEach(b => b.addEventListener('click', () => fn(b)));
  on('[data-fl-view]', b => fleetGo(b.dataset.flView));
  on('[data-fl-more]', b => {
    const id = b.dataset.flMore, open = !fleet.opened.has(id);
    if(open) fleet.opened.add(id); else fleet.opened.delete(id);
    b.setAttribute('aria-expanded', open);
    document.getElementById(b.getAttribute('aria-controls')).hidden = !open;
  });
  on('[data-fl-open]', b => openFleetBoat(b.dataset.flOpen, b.dataset.flTo));
  on('[data-fl-gotrip]', b => { const [boatId, kind, tripId] = b.dataset.flGotrip.split('|'); openFleetTrip(boatId, kind, tripId); });
  on('[data-fl-crew]', b => { crew.fromList = fleetShowsList(); crew.show('', b.dataset.flCrew); crew.stale(); openFleetBoat(b.dataset.flCrew, 'crew'); });
  on('[data-fl-trip]', () => { location.hash = isSpeedboat() ? 'booking' : 'dashboard'; });
  on('[data-fl-seats]', () => { booking.show('seats', CURRENT_BOAT_ID); location.hash = 'booking'; });
  on('[data-fl-form]', b => fleetGo(fleet.view, { kind: b.dataset.flForm, faultId: b.dataset.flFault, type: b.dataset.flType }));
  on('[data-fl-edit]', b => { const entry = fleet.entries.find(e => e.id === b.dataset.flEdit); if(entry) fleetGo(fleet.view, { kind: entry.kind, entry }); });
  on('[data-fl-close]', async b => {
    const entry = fleet.entries.find(e => e.id === b.dataset.flClose);
    if(!entry) return;
    const ask = entry.kind === 'repair' ? 'Is this work finished?' : 'Is this fault fixed?';
    if(!(await askChoice(t(ask), entry.data.what, [{ label: t('Yes'), value: true, main: true }]))) return;
    fleetDo(b, () => withRetries(signal => api(`/api/fleet/${CURRENT_BOAT_ID}/entries/${entry.id}/close`, { method: 'POST', signal, body: {} }), { retries: 1 }));
  });
  on('[data-fl-closed]', b => {
    const boat = (state.orgBoats || []).find(x => x.id === b.dataset.flClosed);
    if(boat && boat.status === 'suspended') showMessageBox(boat.name, boat.suspension_note || t('This boat has been suspended and can\'t be opened right now.'));
    else openProFeatureRequiredPopup(t('Managing more than one boat is a Pro feature. Upgrade to Pro to access this boat.'));
  });
  on('[data-fl-add-boat]', () => {
    if(!isOrgPro()){ openProFeatureRequiredPopup(t('Managing more than one boat is a Pro feature. Upgrade to Pro to add another boat.')); return; }
    if((state.orgBoats || []).length >= MAX_BOATS_PER_ORG){ showMaxBoatsPopup(); return; }
    fleetGo('', { kind: 'boat' });
  });
}

/* ---------------- Forms ---------------- */
function renderFleetForm(panel){
  const { kind, entry, faultId, type } = fleet.form, b = fleetBoat(), d = entry ? entry.data : {};
  const fault = faultId && fleet.entries.find(e => e.id === faultId);
  const value = v => escapeHtml(v === null || v === undefined ? '' : String(v));
  const field = (id, label, v, extra) => `<label for="fl-${id}">${t(label)}</label><input type="text" id="fl-${id}" value="${value(v)}" autocomplete="off" ${extra || ''}>`;
  const num = (id, label, v) => field(id, label, v, 'inputmode="decimal"');
  const tick = (id, label, more, on) => `<label class="fl-tick"><input type="checkbox" id="fl-${id}" ${on ? 'checked' : ''}><span>${t(label)}${more ? `<small>${t(more)}</small>` : ''}</span></label>`;
  const engines = Math.max(1, Math.min(4, (d.hours && d.hours.length) || (b && b.details.engines) || 1));
  const hours = optional => Array.from({ length: engines }, (_, i) => num(`hours-${i}`, '', d.hours && d.hours[i])
      .replace(/<label.*?<\/label>/, `<label for="fl-hours-${i}">${engines > 1 ? tf('Engine {n}, hours now', { n: i + 1 }) : t('Engine hours now')}${optional ? ` ${t('(optional)')}` : ''}</label>`)).join('')
    + (b && b.hours && !entry ? `<p class="fl-hint">${t('Last reading')}: ${fleetHours(b.hours)}</p>` : '');
  const paperType = entry ? d.type : type, det = (b && b.details) || {};
  const forms = {
    fuel: () => [entry ? 'Fuel' : 'Log fuel', num('litres', 'Litres', d.litres) + num('total', 'Total price, MVR', d.total) + `<p class="fl-hint" id="fl-each"></p>` + hours(true) + field('place', 'Where (optional)', d.place, 'maxlength="80"'), 'Save fuel'],
    hours: () => ['Engine hours', hours(false) + (entry ? '' : tick('replaced', 'The meter is new', 'Tick this only if the hour meter was changed.')), 'Save'],
    fault: () => [entry ? 'Fault' : 'Report a fault', field('what', 'What is wrong?', d.what, 'maxlength="200"') + (entry && entry.closedAt ? '' : tick('stops', 'The boat should not sail', 'The next trip can\u2019t leave until the owner or a manager clears this.', d.stops)), entry ? 'Save' : state.role === 'staff' ? 'Send to the owner' : 'Save'],
    repair: () => [entry ? 'Repair or service' : 'Add a repair or service', field('what', 'What work is being done?', entry ? d.what : fault ? fault.data.what : '', 'maxlength="200"') + field('workshop', 'Workshop (optional)', d.workshop, 'maxlength="80"') + num('cost', 'Cost, MVR (optional)', d.cost)
      + (entry && entry.closedAt ? '' : tick('service', 'This is the regular service', 'Finishing it starts the count to the next service.', d.service) + tick('stops', 'The boat is out of use', 'It can\u2019t leave on a trip until this work is finished.', entry ? d.stops : fault && fault.data.stops)), 'Save'],
    paper: () => [paperType === 'other' ? 'Paper' : PAPER_NAMES[paperType], (paperType === 'other' ? field('name', 'Name of the paper', d.name, 'maxlength="80"') : '') + `<label for="fl-ends">${t('Date it ends')}</label><input type="date" id="fl-ends" value="${value(d.ends)}">
      <div id="fl-photo-box"></div><input type="file" accept="image/*" id="fl-photo" style="display:none;"><div class="fl-stack" style="margin-top:0;">${entry && entry.hasPhoto ? `<button type="button" class="btn btn-ghost" id="fl-photo-see">${t('See the photo')}</button>` : ''}<button type="button" class="btn btn-ghost" id="fl-photo-add">${uiIcon('photo')}${t(entry && entry.hasPhoto ? 'Change photo' : 'Add photo')}</button></div>`, 'Save'],
    details: () => ['Boat details', field('registration', 'Registration number', det.registration, 'maxlength="40"') + num('length', 'Length, feet', det.length) + num('engines', 'Number of engines', det.engines || 1) + (b && b.kind === 'speedboat' ? num('passengers', 'Passengers the boat is registered for', det.passengers) : '')
      + `<h3 style="margin-top:8px;">${t('Regular service')}</h3>` + num('every', 'Service every how many engine hours', det.every) + num('serviceAt', 'Next service at, engine hours', det.serviceAt)
      + `<label for="fl-serviceOn">${t('Or by this date')}</label><input type="date" id="fl-serviceOn" value="${value(det.serviceOn)}">`, 'Save'],
    boat: () => ['Add a boat', `<label for="fl-kind">${t('Kind of boat')}</label><select id="fl-kind"><option value="speedboat" ${isSpeedboat() ? 'selected' : ''}>${t('Speedboat')}</option><option value="cargo" ${isSpeedboat() ? '' : 'selected'}>${t('Cargo boat')}</option></select>` + field('name', 'New boat name', '', 'maxlength="80"') + field('contact', 'Boat contact number(s) *', '', 'inputmode="tel"'), 'Add a boat'],
  };
  const [title, inside, save] = forms[kind]();
  const removable = entry && entry.canEdit;
  panel.innerHTML = `<button type="button" class="btn-link sf-back" id="fl-back">${uiIcon('back')}${t('Back')}</button>
    <h2>${t(title)}</h2><p class="sub">${escapeHtml(kind === 'boat' ? t('It is added to your account at once.') : [(b && b.name) || _boatNameCache[CURRENT_BOAT_ID], entry ? fleetWhen(entry.at) : ''].filter(Boolean).join(', '))}</p>
    <form id="fl-form" class="sf-card" novalidate>${inside}<div class="pin-error" id="fl-error" role="alert"></div>
      <button type="submit" class="btn btn-primary btn-lg" id="fl-save">${t(save)}</button></form>
    ${removable ? `<button type="button" class="btn btn-danger" id="fl-remove" style="width:100%;margin-top:12px;">${t('Delete')}</button>` : ''}`;
  const el = id => document.getElementById('fl-' + id);
  const text = id => el(id) ? el(id).value.trim() : '';
  const amount = id => text(id).replace(/[,\s]/g, '');
  const ticked = (id, before) => el(id) ? el(id).checked : !!before;
  const leave = () => fleetGo(fleet.view);
  let photo; // undefined: not touched
  el('back').addEventListener('click', leave);
  if(kind === 'fuel'){
    const each = () => { const l = Number(amount('litres')), p = Number(amount('total')); el('each').textContent = l > 0 && p > 0 ? tf('MVR {price} a litre', { price: fleetNumber(Math.round(p / l * 100) / 100) }) : ''; };
    ['litres', 'total'].forEach(id => el(id).addEventListener('input', each));
    each();
  }
  if(kind === 'paper'){
    const showPhoto = src => { el('photo-box').innerHTML = `<img class="fl-photo" alt="${t('Photo of the paper')}">`; el('photo-box').firstChild.src = src; };
    el('photo-add').addEventListener('click', () => el('photo').click());
    el('photo').addEventListener('change', async () => {
      const file = el('photo').files[0];
      if(!file) return;
      try{ photo = await compressImageToDataUrl(file, 1400, 0.6); showPhoto(photo); }
      catch(e){ console.error('photo failed', e); el('error').textContent = t('That photo can\u2019t be used. Try another one.'); }
    });
    el('photo-see')?.addEventListener('click', async e => {
      const button = e.currentTarget;
      button.disabled = true;
      try{ const r = await fleetGet(`/api/fleet/${CURRENT_BOAT_ID}/entries/${entry.id}/photo`); if(el('photo-box')) showPhoto(r.photo); button.remove(); }
      catch(err){ button.disabled = false; if(el('error')) el('error').textContent = t('Could not load. Check your connection and try again.'); }
    });
  }
  const read = () => {
    const hoursNow = Array.from({ length: engines }, (_, i) => amount(`hours-${i}`));
    return {
      fuel: () => ({ litres: amount('litres'), total: amount('total'), place: text('place'), ...(hoursNow.some(Boolean) && { hours: hoursNow }) }),
      hours: () => ({ hours: hoursNow, replaced: ticked('replaced') }),
      fault: () => ({ what: text('what'), stops: ticked('stops', d.stops) }),
      repair: () => ({ what: text('what'), workshop: text('workshop'), cost: amount('cost') || null, stops: ticked('stops', d.stops), service: ticked('service', d.service), faultId: entry ? d.faultId : faultId }),
      paper: () => ({ type: paperType, ends: text('ends'), name: text('name') }),
      details: () => ({ registration: text('registration'), length: amount('length'), engines: amount('engines'), every: amount('every'), serviceAt: amount('serviceAt'), serviceOn: text('serviceOn'), ...(el('passengers') && { passengers: amount('passengers') }) }),
      boat: () => ({ requestedBoatName: text('name'), contactNumber: text('contact'), kind: text('kind') }),
    }[kind]();
  };
  // The things worth saying at once, without asking the server -- which also
  // keeps an entry that can't be saved from waiting for signal.
  const problem = v => {
    const bad = n => !(Number(n) > 0), badHours = v.hours && v.hours.some(h => h === '' || !(Number(h) >= 0));
    if(kind === 'fuel') return bad(v.litres) ? 'Enter the litres.' : bad(v.total) ? 'Enter the total price.' : badHours ? 'Enter the hours for each engine.' : '';
    if(kind === 'hours') return badHours ? 'Enter the hours for each engine.' : '';
    if(kind === 'fault') return v.what ? '' : 'Say what is wrong.';
    if(kind === 'repair') return v.what ? '' : 'Say what work is being done.';
    if(kind === 'paper') return v.name === '' && paperType === 'other' ? 'Enter the name of the paper.' : v.ends ? '' : 'Enter the date it ends.';
    if(kind === 'boat') return !v.requestedBoatName ? 'Enter a name for your boat.' : !v.contactNumber ? 'Enter a contact number for this boat.'
      : (state.orgBoats || []).some(x => x.name.trim().toLowerCase() === v.requestedBoatName.toLowerCase()) ? 'You already have a boat with this name \u2014 use a different name.' : '';
    return '';
  };
  el('form').addEventListener('submit', async e => {
    e.preventDefault();
    const v = read(), wrong = problem(v), button = el('save'), form = fleet.form;
    el('error').textContent = wrong ? t(wrong) : '';
    if(wrong || button.disabled) return;
    button.disabled = true;
    try{
      let result = 'saved';
      if(kind === 'details') await withRetries(signal => api(`/api/fleet/${CURRENT_BOAT_ID}/details`, { method: 'PUT', signal, body: v }), { retries: 1 });
      else if(kind === 'boat') await withRetries(signal => api('/api/boat-requests', { method: 'POST', signal, body: v }), { retries: 0, timeoutMs: 60000 });
      else result = entry ? await changeEntry(entry, v, photo) : await saveEntry(kind, v, photo);
      if(fleet.form !== form) return; // left the form meanwhile
      if(!result){ button.disabled = false; return; }
      showToast(t(result === 'waiting' ? 'No signal. Kept on this phone, and sent when there is.' : 'Saved'), result === 'waiting' ? 4000 : 1600);
      leave();
    }catch(err){
      console.error('fleet save failed', err);
      if(fleet.form !== form) return;
      button.disabled = false;
      el('error').textContent = t(err.status && err.status < 500 ? err.message : 'Could not save. Check your connection and try again.');
    }
  });
  el('remove')?.addEventListener('click', async e => {
    if(!(await themedConfirm(t('Delete this entry? This cannot be undone.')))) return;
    fleet.form = null; panel.innerHTML = '';
    fleetDo(e.target, () => withRetries(signal => api(`/api/fleet/${CURRENT_BOAT_ID}/entries/${entry.id}`, { method: 'DELETE', signal }), { retries: 1 }));
  });
}

// Dhivehi, joined to the page's own list by index.html.
const FLEET_DV = {
  "Fleet": "ފްލީޓް",
  "Boats": "ދޯނިތައް",
  "Needs attention": "ސަމާލުކަން ބޭނުންވާ",
  "Can’t sail": "ފުރަން ނުވާނެ",
  "This boat can’t sail": "މި ދޯންޏަކަށް ނުފުރޭނެ",
  "Ended": "މުއްދަތު ހަމަވެފައި",
  "ended": "މުއްދަތު ހަމަވެއްޖެ",
  "ends in {days}": "{days} ތެރޭ މުއްދަތު ހަމަވޭ",
  "Soon": "ކައިރިވެފައި",
  "Service is due": "ސާވިސްކުރަންޖެހިއްޖެ",
  "Service": "ސާވިސް",
  "Service in {n} engine hours": "އިންޖީނު {n} ގަޑިއިރުން ސާވިސްކުރަންޖެހޭ",
  "Fault": "މައްސަލަ",
  "Repair": "މަރާމާތު",
  "Staff waiting for approval: {n}": "ހުއްދަ އަށް މަޑުކުރާ މުވައްޒަފުން: {n}",
  "Staff": "މުވައްޒަފުން",
  "1 day": "1 ދުވަސް",
  "{n} days": "{n} ދުވަސް",
  "Not entered": "ޖަހާފައެއް ނުވޭ",
  "Not set": "ކަނޑައަޅާފައެއް ނުވޭ",
  "Due now": "މިހާރު ކުރަންޖެހޭ",
  "in {n} hours": "{n} ގަޑިއިރުން",
  "at {n} hours": "{n} ގަޑިއިރުގައި",
  "No trip": "ދަތުރެއް ނެތް",
  "Suspended": "މެދުކަނޑާލާފައި",
  "Last fuel": "އެންމެ ފަހުގެ ތެޔޮ",
  "Next service": "ޖެހިގެން އޮތް ސާވިސް",
  "1 cargo boat": "މުދާ އުފުލާ 1 ދޯނި",
  "{n} cargo boats": "މުދާ އުފުލާ {n} ދޯނި",
  "Cargo boat": "މުދާ އުފުލާ ދޯނި",
  "Add a boat": "ދޯންޏެއް އިތުރުކުރޭ",
  "Clear the fault or finish the repair to use it again.": "އަލުން ބޭނުންކުރުމަށް މައްސަލަ ޙައްލުކުރައްވާ ނުވަތަ މަރާމާތު ނިންމަވާ.",
  "Open trip": "ދަތުރު ހުޅުވާ",
  "Log fuel": "ތެޔޮ ޖަހާ",
  "Engine hours": "އިންޖީނު ގަޑިއިރު",
  "Fuel this month": "މި މަހުގެ ތެޔޮ",
  "Open faults": "ޙައްލުނުވާ މައްސަލަތައް",
  "None": "ނެތް",
  "Fuel and engine hours": "ތެޔޮ އަދި އިންޖީނު ގަޑިއިރު",
  "Faults and repairs": "މައްސަލަތަކާއި މަރާމާތު",
  "{a} faults, {b} repairs open": "{a} މައްސަލަ، {b} މަރާމާތު ހުރި",
  "Nothing open": "މައްސަލައެއް ނެތް",
  "Papers": "ލިޔުންތައް",
  "All in date": "ހުރިހާ ލިޔުމެއްގެ މުއްދަތު އެބައޮތް",
  "Boat details": "ދޯނީގެ ތަފްސީލު",
  "Registration, length, engines, service": "ރަޖިސްޓްރޭޝަން، ދިގުމިން، އިންޖީނު، ސާވިސް",
  "{n} litres of fuel": "ތެޔޮ {n} ލީޓަރު",
  "New meter": "އާ މީޓަރު",
  "Waiting for signal": "ސިގްނަލަށް މަޑުކުރަނީ",
  "Cleared": "ޙައްލުކޮށްފައި",
  "Not fixed": "ޙައްލުނުވޭ",
  "Check": "ޗެކްކުރައްވާ",
  "Saved on this phone": "މި ފޯނުގައި ރައްކާކޮށްފައި",
  "Enter engine hours": "އިންޖީނު ގަޑިއިރު ޖަހާ",
  "Nothing entered yet.": "އަދި އެއްޗެއް ޖަހާފައެއް ނުވޭ.",
  "Faults": "މައްސަލަތައް",
  "Fixed": "ޙައްލުކޮށްފިން",
  "Add repair": "މަރާމާތު އިތުރުކުރޭ",
  "No open faults.": "ޙައްލުނުވާ މައްސަލައެއް ނެތް.",
  "Report a fault": "މައްސަލައެއް އަންގާ",
  "Repairs and services": "މަރާމާތާއި ސާވިސް",
  "Out of use": "ބޭނުން ނުކުރެވޭ",
  "In progress": "ކުރަމުންދަނީ",
  "Mark as finished": "ނިމުނުކަމަށް ޖަހާ",
  "Add a repair or service": "މަރާމާތެއް ނުވަތަ ސާވިސްއެއް އިތުރުކުރޭ",
  "In date": "މުއްދަތު އެބައޮތް",
  "Ends {date}": "މުއްދަތު ހަމަވަނީ {date}",
  "No date added": "ތާރީޚެއް ޖަހާފައެއް ނުވޭ",
  "You are told 30 days before one ends.": "މުއްދަތު ހަމަވުމުގެ 30 ދުވަސް ކުރިން އަންގާނެ.",
  "Add another paper": "އެހެން ލިޔުމެއް އިތުރުކުރޭ",
  "Only the owner and this boat’s managers can see papers.": "ލިޔުންތައް ފެންނާނީ ވެރިފަރާތަށާއި މި ދޯނީގެ މެނޭޖަރުންނަށް އެކަނި.",
  "What do you want to record?": "ކޮންކަމެއް ޖަހަން ބޭނުންފުޅުވަނީ؟",
  "Loading can go on. The owner or a manager clears this.": "މުދާ އެރުވުން ކުރިއަށް ގެންދެވިދާނެ. މިކަން ޙައްލުކުރާނީ ވެރިފަރާތް ނުވަތަ މެނޭޖަރު.",
  "Your entries": "ތިޔަބޭފުޅާ ޖެއްސެވި އެއްޗެހި",
  "Is this work finished?": "މި މަސައްކަތް ނިމުނީތަ؟",
  "Is this fault fixed?": "މި މައްސަލަ ޙައްލުވީތަ؟",
  "Yes": "އާނ",
  "Insurance": "އިންޝުއަރެންސް",
  "Registration": "ރަޖިސްޓްރޭޝަން",
  "Safety certificate": "ސޭފްޓީ ސެޓްފިކެޓް",
  "Radio licence": "ރޭޑިއޯ ލައިސަންސް",
  "Paper": "ލިޔުން",
  "Check the numbers": "އަދަދުތައް ޗެކްކުރައްވާ",
  "They are right, save": "އަދަދުތައް ރަނގަޅު، ސޭވްކުރޭ",
  "This is MVR {price} a litre, which is not the usual price.": "މިއީ ލީޓަރަކަށް {price} ރުފިޔާ. މިއީ އާދައިގެ އަގެއް ނޫން.",
  "The last engine hours were {last}. The new number is lower.": "އެންމެ ފަހުގެ އިންޖީނު ގަޑިއިރަކީ {last}. އާ އަދަދު މިއަށްވުރެ ދަށް.",
  "The last engine hours were {last}. The new number is more than the time since then.": "އެންމެ ފަހުގެ އިންޖީނު ގަޑިއިރަކީ {last}. އާ އަދަދު އޭގެ ފަހުން ހޭދަވި ވަގުތަށްވުރެ ގިނަ.",
  "An entry made earlier could not be saved.": "ކުރިން ޖެހި އެއްޗެއް ސޭވްނުކުރެވުނު.",
  "Fuel": "ތެޔޮ",
  "Litres": "ލީޓަރު",
  "Total price, MVR": "ޖުމްލަ އަގު، ރުފިޔާ",
  "Where (optional)": "ތަން (ބޭނުންނަމަ)",
  "Save fuel": "ތެޔޮ ސޭވްކުރޭ",
  "MVR {price} a litre": "ލީޓަރަކަށް {price} ރުފިޔާ",
  "Engine {n}, hours now": "އިންޖީނު {n}، މިހާރުގެ ގަޑިއިރު",
  "Engine hours now": "މިހާރުގެ އިންޖީނު ގަޑިއިރު",
  "(optional)": "(ބޭނުންނަމަ)",
  "Last reading": "އެންމެ ފަހުގެ އަދަދު",
  "The meter is new": "މީޓަރަކީ އާ މީޓަރެއް",
  "Tick this only if the hour meter was changed.": "މި ޖަހާނީ ގަޑިއިރު މީޓަރު ބަދަލުކޮށްފައިވާނަމަ އެކަނި.",
  "What is wrong?": "މައްސަލައަކީ ކޮބާ؟",
  "The boat should not sail": "ދޯނި ނުފުރަން ވާނެ",
  "The next trip can’t leave until the owner or a manager clears this.": "ވެރިފަރާތް ނުވަތަ މެނޭޖަރު ޙައްލުކުރަންދެން ޖެހިގެން އޮތް ދަތުރު ނުފުރޭނެ.",
  "Send to the owner": "ވެރިފަރާތަށް ފޮނުވާ",
  "Repair or service": "މަރާމާތު ނުވަތަ ސާވިސް",
  "What work is being done?": "ކުރަނީ ކޮން މަސައްކަތެއް؟",
  "Workshop (optional)": "ވޯކްޝޮޕް (ބޭނުންނަމަ)",
  "Cost, MVR (optional)": "އަގު، ރުފިޔާ (ބޭނުންނަމަ)",
  "This is the regular service": "މިއީ އާންމު ސާވިސް",
  "Finishing it starts the count to the next service.": "މި ނިންމުމުން ޖެހިގެން އޮތް ސާވިސްއަށް ގުނަން ފަށާނެ.",
  "The boat is out of use": "ދޯނި ބޭނުން ނުކުރެވޭ",
  "It can’t leave on a trip until this work is finished.": "މި މަސައްކަތް ނިމެންދެން ދަތުރެއް ނުފުރޭނެ.",
  "Name of the paper": "ލިޔުމުގެ ނަން",
  "Date it ends": "މުއްދަތު ހަމަވާ ތާރީޚް",
  "See the photo": "ފޮޓޯ ބައްލަވާ",
  "Photo of the paper": "ލިޔުމުގެ ފޮޓޯ",
  "Registration number": "ރަޖިސްޓްރޭޝަން ނަންބަރު",
  "Length, feet": "ދިގުމިން، ފޫޓު",
  "Number of engines": "އިންޖީނުގެ އަދަދު",
  "Regular service": "އާންމު ސާވިސް",
  "Service every how many engine hours": "ސާވިސްކުރަނީ ކިތައް އިންޖީނު ގަޑިއިރަކުން",
  "Next service at, engine hours": "ޖެހިގެން އޮތް ސާވިސް، އިންޖީނު ގަޑިއިރު",
  "Or by this date": "ނުވަތަ މި ތާރީޚުގެ ކުރިން",
  "It is added to your account at once.": "މި ދޯނި ވަގުތުން އެކައުންޓަށް އިތުރުވާނެ.",
  "Saved": "ސޭވްކުރެވިއްޖެ",
  "No signal. Kept on this phone, and sent when there is.": "ސިގްނަލެއް ނެތް. މި ފޯނުގައި ރައްކާކޮށްފައިވަނީ، ސިގްނަލް ލިބުމުން ފޮނޭނެ.",
  "Could not save. Check your connection and try again.": "ސޭވްނުކުރެވުނު. ކަނެކްޝަން ޗެކްކުރައްވާފައި އަލުން މަސައްކަތްކުރައްވާ.",
  "Delete this entry? This cannot be undone.": "މި އެންޓްރީ ޑިލީޓްކުރަންވީތަ؟ މިކަން އަނބުރާ ގެނެވޭކަށް ނެތް.",
  "Enter the litres.": "ލީޓަރުގެ އަދަދު ޖައްސަވާ.",
  "Enter the total price.": "ޖުމްލަ އަގު ޖައްސަވާ.",
  "Enter the hours for each engine.": "ކޮންމެ އިންޖީނެއްގެ ގަޑިއިރު ޖައްސަވާ.",
  "Say what is wrong.": "މައްސަލައަކީ ކޮބައިކަން ލިޔުއްވާ.",
  "Say what work is being done.": "ކުރާ މަސައްކަތް ލިޔުއްވާ.",
  "Check the cost.": "އަގު ޗެކްކުރައްވާ.",
  "Enter the name of the paper.": "ލިޔުމުގެ ނަން ޖައްސަވާ.",
  "Enter the date it ends.": "މުއްދަތު ހަމަވާ ތާރީޚް ޖައްސަވާ.",
  "Check the numbers.": "އަދަދުތައް ޗެކްކުރައްވާ.",
  "That photo can’t be used. Try another one.": "އެ ފޮޓޯއެއް ބޭނުމެއް ނުކުރެވޭނެ. އެހެން ފޮޓޯއެއް ނަންގަވާ.",
  "Someone else just changed this. Look at it again.": "އެހެން މީހަކު މިހާރު މި ބަދަލުކޮށްފި. އަލުން ބައްލަވާ.",
  "This entry is no longer here.": "މި އެންޓްރީ މިހާރު ނެތް.",
  "Only the owner or a manager can change this.": "މި ބަދަލުކުރެވޭނީ ވެރިފަރާތަށް ނުވަތަ މެނޭޖަރަށް އެކަނި.",
  "Enter a name for your boat.": "ދޯންޏަށް ނަމެއް ޖައްސަވާ.",
  "Enter a contact number for this boat.": "މި ދޯންޏަށް ގުޅޭނެ ނަންބަރެއް ޖައްސަވާ.",
  "See the fault": "މައްސަލަ ބައްލަވާ",
  "Loading can go on, but the trip can’t leave yet.": "މުދާ އެރުވުން ކުރިއަށް ގެންދެވިދާނެ، ނަމަވެސް ދަތުރެއް އަދި ނުފުރޭނެ.",
  "GPS will not mark the boat as gone until this is cleared.": "މިކަން ޙައްލުކުރަންދެން ޖީޕީއެސް އިން ދޯނި ފުރިކަމަކަށް ނުޖަހާނެ.",
  "Owner": "ވެރިފަރާތް",
  "Owner mobile": "ވެރިފަރާތުގެ މޯބައިލް",
  "Boat contact": "ދޯންޏަށް ގުޅޭނެ ނަންބަރު",
  "Pro until": "ޕްރޯގެ މުއްދަތު",
  "Bank": "ބޭންކު",
};
