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
  todo: [],        // what waits for somebody, on all boats together
  boatTodo: [],    // and on the open boat
  todoAll: false,  // the whole To do list is open
  entries: [],
  loadedAt: 0, loading: false, again: false, failed: '',
  sending: new Set(),
};
const PAPER_NAMES = { insurance: 'Insurance', registration: 'Registration', safety: 'Safety certificate', radio: 'Radio licence' };

function fleetIsLead(){ return state.role === 'owner' || state.role === 'manager'; }
// What the owner lets this person do. The server checks it too.
// What somebody may do goes along to a trip on another boat.
function may(what){ const b = state.role === 'staff' && (window.visiting?.() ? fleet.boat : fleetBoat()); return !b || !b.allow || !!b.allow[what]; }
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
  if(!boatId || !INTERNAL_ROLES.includes(role) || visiting()) return false;
  try{
    const data = await fleetGet(`/api/fleet/${boatId}`);
    if(boatId !== CURRENT_BOAT_ID || role !== state.role) return false;
    rememberBoat(data.boat); fleet.boat = data.boat; fleet.boatTodo = data.todo; fleet.entries = data.entries; fleet.failed = '';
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
    fleet.boats = data.boats; fleet.todo = data.todo; fleet.failed = '';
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
  if(visiting()){ await checkVisit(); return; }
  // The owner changed what this person may do: their tabs and lists change too.
  if(state.role === 'staff' && !fleet.loading && !fleet.form){
    const was = JSON.stringify((fleetBoat() || {}).allow);
    if(await loadFleetBoat() && JSON.stringify(fleet.boat.allow) !== was){ await refreshData(); if(!document.querySelector('[data-choice]')) render(); }
  }
  const area = window.areaOf && areaOf(state.tab);
  if(area){ if(!area.form && !area.loading && !document.querySelector('#panel input:focus, #panel select:focus')) await area.refresh(); return; }
  if(fleet.loading || fleet.form) return;
  if(state.tab === 'fleet' && fleet.view === 'trip'){ if(!booking.form && !booking.loading && !document.querySelector('[data-choice]')) await booking.refresh(); return; }
  if(state.tab === 'fleet' && fleet.view === 'crew'){ if(!document.querySelector('[data-choice]')) await crew.refresh(); return; }
  if(state.tab === 'fleet'){ if(!document.querySelector('[data-choice]')) await refreshFleet(); return; }
  if(state.tab !== 'dashboard') return;
  if(planOpen()){ if(!plan.form && plan.view !== 'form' && !plan.loading && !document.querySelector('[data-choice]')) await plan.refresh(); return; }
  if(!isSpeedboat() && !document.getElementById('deck-box')) await loadPlan();
  const trip = currentOpenTrip();
  if(isSpeedboat() || !trip || trip.departed) return;
  const before = fleetStop();
  if(await loadFleetBoat() && fleetStop() !== before && state.tab === 'dashboard' && !state.addCustomerOpen) renderDashboard();
}
function forgetFleet(){ fleet.opened.clear(); ['people', 'work', 'booking', 'money', 'agents'].forEach(x => window.areaOf && areaOf(x).forget()); closePlan(); plan.forget(); plan.home = ''; window.areaOf && (crew.forget(), boardingTime.forget(), ruleSettings.forget(), staffSwitches.forget()); Object.assign(fleet, { view: '', form: null, boats: null, boat: null, entries: [], loadedAt: 0, failed: '' }); }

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
    leave: [tf('Leave to approve: {n}', { n: a.count }), '', 'pending', 'Leave', 'leave'],
  }[a.code];
  return say && { title: t(say[0]), more: say[1], cls: say[2], tag: t(say[3]), view: say[4] };
}
// Everything that waits for the owner or the manager, in one list: a tap opens
// the page where it is done, and then its line is gone. `boats` are those shown,
// with their names when there can be more than one.
const TODO_SHOWN = 6;
function todoList(boats, waiting, named){
  const line = (attr, title, more, cls, tag) => `<button type="button" class="fl-line" ${attr}><div><b>${escapeHtml(title)}</b>${more ? `<small>${escapeHtml(more)}</small>` : ''}</div>${fleetPill(cls, t(tag))}</button>`;
  const WAITS = {
    late: ['Trip not marked: what happened?', 'Trips not marked: {n}', 'bad', 'Answer'], pay: ['Payment to check', 'Payments to check: {n}', 'pending', 'Check'],
    refund: ['Refund to give', 'Refunds to give: {n}', 'bad', 'To give'], cargo: ['Cargo to accept', 'Cargo to accept: {n}', 'pending', 'Accept'],
    hire: ['Private hire request', 'Private hire requests: {n}', 'pending', 'Answer'], agents: ['Agent payment to check', 'Agent payments to check: {n}', 'pending', 'Check'],
  };
  const waits = code => (waiting || []).filter(x => x.code === code && WAITS[code]).map(x => {
    const [one, many, cls, tag] = WAITS[code], id = x.boatId || (boats.find(b => b.kind === 'speedboat') || boats[0]).id, boat = boats.find(b => b.id === id);
    const to = code === 'cargo' ? id : code === 'hire' ? `${id}/hires` : code === 'agents' ? `${id}/agents` : x.n > 1 ? `${id}/trips` : code === 'late' ? `${id}/${x.tripId}` : `${id}/${x.tripId}/of-${x.id}`;
    return line(`data-fl-todo="${escapeHtml(to)}"`, x.n > 1 ? tf(many, { n: x.n }) : t(one), [x.n > 1 ? '' : x.name, named && boat && (x.n === 1 || code === 'cargo') ? boat.name : ''].filter(Boolean).join(', '), cls, tag);
  });
  // The next trip of a boat, today or tomorrow, without a captain who can come.
  const soon = dayPlus(todayHere(), 1), alone = staffOn('crew') ? boats.flatMap(b => {
    const x = (b.trips || []).find(y => !y.sea && y.day && y.day <= soon && y.crew && !y.crew.some(p => p.job === 'captain' && !(p.away || []).some(a => a.day === y.day)));
    return x ? [line(`data-fl-gotrip="${escapeHtml(`${b.id}|${b.kind}|${x.id}`)}"`, t('No captain assigned'), [x.day === todayHere() ? t('Today') : t('Tomorrow'), x.leaves, sfWay(x.stops), named ? b.name : ''].filter(Boolean).join(', '), 'bad', 'Assign')] : [];
  }) : [];
  const boat = boats.flatMap(b => b.attention.map(a => ({ b, a }))).sort((x, y) => x.a.rank - y.a.rank), people = x => ['leave', 'staff'].includes(x.a.code);
  const rows = list => list.map(({ b, a }) => [b, fleetAttention(a)]).filter(x => x[1]).map(([b, say]) => line(`data-fl-open="${escapeHtml(b.id)}" data-fl-to="${say.view}"`, say.title, [named && b.name, say.more].filter(Boolean).join(', '), say.cls, say.tag));
  const all = [...waits('late'), ...alone, ...waits('pay'), ...waits('refund'), ...waits('cargo'), ...waits('hire'), ...waits('agents'), ...rows(boat.filter(people)), ...rows(boat.filter(x => !people(x)))];
  if(!all.length) return '';
  const some = fleet.todoAll || all.length <= TODO_SHOWN + 1 ? all : all.slice(0, TODO_SHOWN);
  return `<div class="fl-group">${t('To do')}<span class="todo-n">${all.length}</span></div><div class="fl-list">${some.join('')}${some.length < all.length ? `<button type="button" class="fl-line todo-all" data-fl-todoall><div><b>${escapeHtml(tf('Show {n} more', { n: all.length - some.length }))}</b></div></button>` : ''}</div>`;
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
  if(!fleet.form && !['crew', 'trip'].includes(view)) refreshFleet();
}
function fleetHome(){ leaveBoatSettings(); fleet.record = false; fleet.view = ''; fleet.form = null; fleet.loadedAt = 0; document.getElementById('panel').innerHTML = ''; }
// Opens one boat from the list, loading its trip and cargo as well, so Trip
// and Cargo always belong to the boat that is open.
async function switchBoat(boatId){
  if(boatId !== CURRENT_BOAT_ID){
    CURRENT_BOAT_ID = boatId;
    saveSession('owner', null, boatId);
    Object.assign(state, { shipments: [], trips: [], addCustomerOpen: false });
    Object.assign(fleet, { boat: null, entries: [], loading: true });
    document.getElementById('panel').innerHTML = `<div class="empty" style="padding:48px 20px;">${t('Loading\u2026')}</div>`;
    try{ await refreshData(); } finally { fleet.loading = false; }
    if(CURRENT_BOAT_ID !== boatId || state.entryMode !== 'internal') return false;
    updateHeaderLine();
  }
  return true;
}
async function openFleetBoat(boatId, view, tripId){
  if(!(await switchBoat(boatId))) return;
  fleet.record = false; forgetGear();
  if(['booking', 'trip'].includes(view) && tripId) booking.show('trip', tripId);
  if(view === 'booking' || view === 'cargo'){ location.hash = view === 'cargo' ? 'dashboard' : view; return; }
  if(view === 'settings'){ settingsBoat = boatId; settingsFromFleet = true; state.settingsTab = 'boat'; location.hash = 'settings'; return; }
  if(view === 'leave'){ staff.show('leave'); staff.stale(); cameFromSettings = false; location.hash = 'people'; return; }
  if(view === 'staff'){ state.settingsTab = 'staff'; location.hash = 'settings'; return; }
  if(state.tab !== 'fleet'){ fleet.view = view || 'boat'; fleet.form = null; render(); return; }
  fleetGo(view || 'boat');
  renderTabs();
}
// Fuel, hours, faults and repairs are entered from More, for the boat chosen there.
async function openRecord(view){
  if(state.role === 'owner' && !(await ownBoats())) return;
  leaveBoatSettings(); forgetGear();
  Object.assign(fleet, { view, form: null, record: true, loadedAt: 0 });
  document.getElementById('panel').scrollTop = 0;
  location.hash = 'fleet';
}
function recordHead(b, title){
  const boats = fleet.record && state.role === 'owner' ? usableBoats() : [];
  return `${fleet.record ? `<button type="button" class="btn-link sf-back" data-fl-more-page>${uiIcon('back')}${t('More')}</button>` : backToBoat(b)}<h2>${t(title)}</h2>
    ${boats.length > 1 ? `<div class="filter-scroll-row duty-boats">${boats.map(x => `<button type="button" class="filter-chip ${x.id === b.id ? 'active' : ''}" aria-pressed="${x.id === b.id}" data-fl-switch="${escapeHtml(x.id)}">${escapeHtml(x.name)}</button>`).join('')}</div>` : `<p class="sub">${escapeHtml(b.name)}</p>`}`;
}
/* ---------------- Boats, under Settings ----------------
   Every boat of the owner, and all that is set for one boat in one place. The
   boat whose settings are open is the open boat everywhere, as in the list. */
let settingsBoat = ''; // set while a page was opened from there, and leads back
let settingsFromFleet = false; // opened with the button on the boat's card
function inBoatSettings(){ return state.role === 'owner' && !!settingsBoat && settingsBoat === CURRENT_BOAT_ID; }
function fleetFromSettings(){ return state.tab === 'fleet' && !!(fleet.form?.fromMore || (fleet.record && ['fuel', 'faults'].includes(fleet.view)) || (inBoatSettings() && fleet.view === 'papers') || (fromSetup && fleet.view === 'crew')); }
function leaveBoatSettings(){ fromSetup = false; settingsBoat = ''; settingsFromFleet = false; }
function settingsBoatName(){ return ((state.orgBoats || []).find(b => b.id === CURRENT_BOAT_ID) || {}).name || t('Boat'); }
const usableBoats = () => { const all = state.orgBoats || []; return all.filter(b => b.status !== 'suspended' && (b.is_primary || isOrgPro() || all.length === 1)); };
// These are kept for each boat. Opened from the settings, the owner says which.
const BOAT_ONLY = { owner: '', trip: 'cargo', rates: 'cargo' };
function asksBoat(page){ return state.role === 'owner' && page in BOAT_ONLY; }
function whichBoat(page){ return (asksBoat(page) || ['account', 'number'].includes(page)) && (state.orgBoats || []).length > 1 ? `<p class="sub" style="margin-top:-10px;">${escapeHtml(settingsBoatName())}</p>` : ''; }
async function ownBoats(){
  if(state.orgBoats || await loadOrg()) return true;
  showToast(t('Could not load. Check your connection and try again.'), 3000);
  return false;
}
async function openBoatSetting(page){
  if(!(await ownBoats())) return;
  const boats = usableBoats().filter(b => !BOAT_ONLY[page] || b.kind === BOAT_ONLY[page]);
  if(!boats.length){ showToast(t('You have no cargo boat yet. Add one under Fleet.'), 3000); return; }
  const id = boats.length === 1 ? boats[0].id : await askChoice(t('Which boat?'), '', boats.map(b => ({ label: b.name, value: b.id })));
  if(id && await switchBoat(id)) navigateToSettingsSubtab(page);
}
function renderBoatSettings(panel){
  if(state.settingsTab === 'boat' && inBoatSettings()){ oneBoatSettings(panel); return; }
  state.settingsTab = 'boats'; leaveBoatSettings();
  const usable = new Set(usableBoats().map(b => b.id)), boats = state.orgBoats;
  const row = b => `<button type="button" class="fl-line" ${usable.has(b.id) ? 'data-set-boat' : 'data-fl-closed'}="${escapeHtml(b.id)}"><span class="ic">${uiIcon(b.kind === 'speedboat' ? 'speed' : 'fleet')}</span><div><b>${escapeHtml(b.name)}</b><small>${t(b.kind === 'speedboat' ? 'Speedboat' : 'Cargo boat')}</small></div>${usable.has(b.id) ? '' : fleetPill('bad', t(b.status === 'suspended' ? 'Suspended' : 'Needs Pro'))}${uiIcon('chev', 'chev')}</button>`;
  panel.innerHTML = `<button type="button" class="btn-link sf-back" id="settings-back-btn">${uiIcon('back')}${escapeHtml(settingsName())}</button><h2>${t('Boats')}</h2><p class="sub">${t('Tap a boat to change its settings.')}</p>
    ${boats ? `<div class="fl-list">${boats.map(row).join('')}</div><button type="button" class="btn btn-ghost" data-fl-add-boat style="width:100%;">${t('Add a boat')}</button>` : `<div class="empty">${t('Loading\u2026')}</div>`}`;
  document.getElementById('settings-back-btn').addEventListener('click', () => backToSettings());
  if(!boats) ownBoats().then(ok => { if(ok && state.tab === 'settings' && state.settingsTab === 'boats') renderSettings(); });
  wireFleet(panel);
  panel.querySelectorAll('[data-set-boat]').forEach(b => b.addEventListener('click', async () => {
    if(!(await switchBoat(b.dataset.setBoat))) return;
    settingsBoat = CURRENT_BOAT_ID;
    panel.scrollTop = 0;
    navigateToSettingsSubtab('boat');
    renderTabs();
  }));
}
function oneBoatSettings(panel){
  const speed = isSpeedboat(), b = fleetBoat(), line = (go, icon, title, more) => `<button type="button" class="fl-line" data-one="${go}"><span class="ic">${uiIcon(icon)}</span><div><b>${t(title)}</b><small>${t(more)}</small></div>${uiIcon('chev', 'chev')}</button>`;
  panel.innerHTML = `<button type="button" class="btn-link sf-back" id="settings-back-btn">${uiIcon('back')}${escapeHtml(gearReturn?.oneBoat ? gearLabel() : t(settingsFromFleet ? 'Fleet' : 'Boats'))}</button>
    <h2>${escapeHtml(settingsBoatName())}</h2><p class="sub">${escapeHtml([t(speed ? 'Speedboat' : 'Cargo boat'), b && b.details.registration].filter(Boolean).join(', '))}</p>
    <div class="fl-list">
      ${speed ? line('seats', 'seat', 'Boat seats', 'Rows, columns and removed seats') : ''}
      ${speed ? line('reserved', 'seat', 'Reserved seats', 'Seats nobody can book, on all or chosen trips') : ''}
      ${speed ? line('places', 'pin', 'Where the boat leaves from', 'The jetty or harbour at each island') : ''}
      ${line(speed ? 'times' : 'weeks', 'route', 'Trip settings', 'Add or remove daily and weekly trips')}
      ${speed ? line('parcelset', 'cargo', 'Parcels', 'Turn small parcels on or off') : ''}
      ${speed && hasPart('hire') ? line('hireset', 'speed', 'Private hire', 'What the whole boat costs, and the deposit') : ''}
      ${line('number', 'phone', 'Mobile number', state.settings.tripDefaults?.boatContacts || 'Same as the company')}
      ${line('details', speed ? 'speed' : 'fleet', 'Boat details', speed ? 'Registration, length and passengers' : 'Registration and length')}
      ${line('service', 'gear', 'Engines and service', 'Number of engines and when a service is due')}
      ${line('papers', 'check', 'Papers', 'Insurance, licences and the dates they end')}
      ${line('trip', 'pin', speed ? 'Tracking and links' : 'Tracking, links and routes', 'Tracking link and Viber group')}
      ${speed ? '' : line('rates', 'tag', 'Item prices', 'What each kind of cargo costs')}
      ${line('owner', 'card', 'Payment Details', 'The bank account customers pay to')}
      ${line('account', 'people', 'Boat account', 'Your sign-in link, delete this boat')}
    </div>`;
  document.getElementById('settings-back-btn').addEventListener('click', () => {
    if(gearReturn?.oneBoat){ gearBack(); return; }
    if(settingsFromFleet){ fleetHome(); location.hash = 'fleet'; return; }
    leaveBoatSettings(); panel.scrollTop = 0; navigateToSettingsSubtab('boats');
  });
  panel.querySelectorAll('[data-one]').forEach(x => x.addEventListener('click', async () => {
    const go = x.dataset.one;
    if(go === 'weeks'){ openPlan('weeks'); return; }
    if(['seats', 'reserved', 'places', 'times', 'parcelset', 'hireset'].includes(go)){ openBookingSetting(go, CURRENT_BOAT_ID); return; }
    if(!['details', 'service', 'papers'].includes(go)){ panel.scrollTop = 0; navigateToSettingsSubtab(go); return; }
    if(!(await loadFleetBoat()) && !fleetBoat()){ alert(t('Could not load. Check your connection and try again.')); return; }
    Object.assign(fleet, go === 'papers' ? { view: go, form: null } : { view: 'boat', form: { kind: go, fromMore: true } });
    location.hash = 'fleet';
  }));
}
async function openFleetTrip(boatId, kind, tripId){
  if(kind === 'speedboat'){
    booking.fromList = fleetShowsList();
    await openFleetBoat(boatId, 'trip', tripId);
    return;
  }
  const fromList = fleetShowsList();
  await openFleetBoat(boatId, 'boat');
  if(CURRENT_BOAT_ID === boatId) openPlan('trip', tripId, fromList);
}
function renderFleet(){
  const panel = document.getElementById('panel');
  // Redrawing would wipe what is being typed.
  if(fleet.form){ if(!document.getElementById('fl-form')) renderFleetForm(panel); return; }
  if(fleet.view === 'trip' && booking.view !== 'trip') fleet.view = ''; // left through another page
  if(fleet.view === 'trip'){ booking.draw(); return; }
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
function backToBoat(b){ return fleetFromSettings() ? `<button type="button" class="btn-link sf-back" data-fl-settings>${uiIcon('back')}${escapeHtml(fromSetup ? t('Setup') : b.name)}</button>` : backButton('boat', b.name); }

function listScreen(){
  const details = new Map(fleet.boats.map(b => [b.id, b])), all = state.orgBoats || fleet.boats;
  const usable = b => details.has(b.id) && (b.is_primary || isOrgPro() || all.length === 1);
  const mine = all.filter(usable).map(b => details.get(b.id)), todo = mine.length ? todoList(mine, fleet.todo, all.length > 1) : '';
  const card = b => {
    if(!usable(b)) return `<button type="button" class="fl-card fl-tap" data-fl-closed="${escapeHtml(b.id)}"><div class="fl-top"><span class="ic">${uiIcon('fleet')}</span><div><b>${escapeHtml(b.name)}</b></div>${fleetPill('bad', details.has(b.id) ? t('Needs Pro') : t('Suspended'))}</div></button>`;
    const d = details.get(b.id);
    const say = d.stopped || d.details.registration || '';
    const open = fleet.opened.has(b.id), more = `fl-more-${escapeHtml(b.id)}`;
    return `<div class="fl-card"><button type="button" class="fl-tap fl-head" data-fl-more="${escapeHtml(b.id)}" aria-expanded="${open}" aria-controls="${more}"><div class="fl-top"><span class="ic">${uiIcon(d.kind === 'speedboat' ? 'speed' : 'fleet')}</span><div><b>${escapeHtml(d.name)}</b>${say ? `<small>${escapeHtml(say)}</small>` : ''}</div>${fleetStatus(d)}${uiIcon('chev', 'chev')}</div></button>
      <div id="${more}"${open ? '' : ' hidden'}>${tripsAndCrew(d)}
      <div class="fl-two">${hasPart('fuel') ? `<div><span>${t('Last fuel')}</span><b>${d.lastFuel ? `${fleetNumber(d.lastFuel.litres)} L, ${fleetDate(d.lastFuel.at)}` : t('Not entered')}</b></div>` : ''}
        <div><span>${t('Next service')}</span><b>${fleetService(d.service)}</b></div></div>
      <button type="button" class="btn btn-primary fl-openboat" data-fl-open="${escapeHtml(b.id)}" data-fl-to="settings">${t('Boat settings')}</button></div></div>`;
  };
  const org = state.orgData || {};
  return `<h2>${escapeHtml(org.companyNamed ? org.companyName : t('Fleet'))}</h2><p class="sub">${fleetCount(all.map(b => (details.get(b.id) || b).kind))}</p>
    ${org.companyNamed === false ? `<button type="button" class="fl-card fl-tap" data-fl-company><div class="fl-top"><span class="ic">${uiIcon('staff')}</span><div><b>${t('Name your company')}</b><small>${t('All your boats are under one company.')}</small></div>${uiIcon('chev', 'chev')}</div></button>` : ''}
    ${todo}${todo ? `<div class="fl-group">${t('Boats')}</div>` : ''}
    ${all.map(card).join('')}
    <button type="button" class="btn btn-ghost" data-fl-add-boat style="width:100%;">${t('Add a boat')}</button>`;
}
// The arrow follows the island names, also when an owner typed them right to left.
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
  // Who sails: "Bakku (C), Salman", and who is missing.
  const sails = x => {
    const some = (x.crew || (x.otherCrew ? [] : b.crew)).filter(p => ['captain', 'crew', 'engineer'].includes(p.job));
    const away = p => { const a = p.away.find(y => !x.day || y.day === x.day); return a ? ` (${t(DAY_NAMES[a.status])})` : ''; };
    return some.map(p => p.name + (p.job === 'captain' ? ' (C)' : '') + away(p)).join(', ');
  };
  const trip = x => `<button type="button" class="fl-trip" data-fl-gotrip="${escapeHtml(`${b.id}|${b.kind}|${x.id}`)}"><div><b>${escapeHtml(sfWay(x.stops))}</b><small>${escapeHtml([x.day ? [fmtDMY(x.day), x.leaves].filter(Boolean).join(' ') : x.leaves,
      x.hire ? t('Private hire') : x.seats ? tf('{a} of {b} seats', { a: x.sold, b: x.seats }) : '', x.parcels ? countOf(x.parcels, '1 parcel', '{n} parcels') : '', x.otherCrew && !x.crew && staffOn('crew') ? t('other crew') : ''].filter(Boolean).join(', '))}</small>${staffOn('crew') ? `<small class="fl-sails">${escapeHtml(sails(x))}</small>` : ''}${x.crew ? gapLine(x.crew) : ''}</div>${x.sea ? fleetPill('in_transit', t('At sea')) : ''}${uiIcon('chev', 'chev')}</button>`;
  const person = p => `<div><span>${escapeHtml(t(JOB_NAMES[p.job]))}</span><b>${escapeHtml(p.name)}${p.lent ? `<small>${escapeHtml(tf('On {boat}, {days}', { boat: p.lent.boatName, days: p.lent.from === p.lent.to ? fmtDMY(p.lent.from) : `${fmtDMY(p.lent.from)} ${t('to')} ${fmtDMY(p.lent.to)}` }))}</small>` : ''}${p.away.map(a => `<small>${escapeHtml(`${t(DAY_NAMES[a.status])}, ${fmtDMY(a.day)}`)}</small>`).join('')}</b></div>`;
  return `<div class="fl-part"><h4>${t('Trips')}</h4>${b.trips.map(trip).join('') || `<p class="fl-hint">${t('No trip planned')}</p>`}</div>
    ${!staffOn() ? '' : `<div class="fl-part"><h4>${t('Staff')}</h4><div class="fl-stats">${b.crew.map(person).join('')}</div>${gapLine(b.crew)}
      <button type="button" class="btn btn-ghost" data-fl-crew="${escapeHtml(b.id)}">${t('Change staff')}</button></div>`}`;
}
function boatScreen(b){
  const papers = fleet.entries.filter(e => e.kind === 'paper');
  const paper = b.attention.find(a => a.code.startsWith('paper'));
  const row = (view, title, more) => `<button type="button" class="fl-line" data-fl-view="${view}"><div><b>${t(title)}</b><small>${escapeHtml(more)}</small></div>${uiIcon('chev', 'chev')}</button>`;
  const service = b.service;
  return `${state.role === 'owner' ? backButton('', t('Fleet')) : ''}
    <div class="fl-top" style="margin-bottom:14px;"><div><h2>${escapeHtml(b.name)}</h2><small>${escapeHtml([t(b.kind === 'speedboat' ? 'Speedboat' : 'Cargo boat'), b.details.registration].filter(Boolean).join(', '))}</small></div>${fleetStatus(b)}</div>
    <div class="cols"><div>${stopNote(b.stopped, 'Clear the fault or finish the repair to use it again.')}
    <div class="fl-pair"><button type="button" class="btn btn-primary" data-fl-trip>${t(b.kind === 'speedboat' ? 'See trips' : 'Open trip')}</button>${hasPart('fuel') ? `<button type="button" class="btn btn-ghost" data-fl-form="fuel">${t('Log fuel')}</button>` : ''}</div>
    ${todoList([{ ...b, attention: b.attention.filter(a => a.code !== 'stopped') }], fleet.boatTodo)}
    ${b.crew ? `<div class="fl-card fl-first" style="margin-top:12px;">${tripsAndCrew(b)}</div>` : ''}
    </div><div><div class="fl-card fl-stats" style="margin-top:12px;">
      ${hasPart('fuel') ? `<div><span>${t('Engine hours')}</span><b>${fleetHours(b.hours)}</b></div>` : ''}
      <div><span>${t('Next service')}</span><b>${service && service.at !== null && service.left > 0 ? `${tf('at {n} hours', { n: fleetNumber(service.at) })}, ` : ''}${fleetService(service)}</b></div>
      ${hasPart('fuel') ? `<div><span>${t('Fuel this month')}</span><b>${b.month.litres ? `${fleetNumber(b.month.litres)} L, ${fmtMoney(b.month.total)}` : t('Not entered')}</b></div>` : ''}
      <div><span>${t('Open faults')}</span><b>${b.openFaults || t('None')}</b></div>
    </div>
    <div class="fl-list">
      ${hasPart('fuel') ? row('fuel', 'Fuel and engine hours', b.lastFuel ? `${t('Last fuel')}: ${fleetNumber(b.lastFuel.litres)} L, ${fleetDate(b.lastFuel.at)}` : t('Not entered')) : ''}
      ${row('faults', 'Faults and repairs', b.openFaults || b.repairs ? tf('{a} faults, {b} repairs open', { a: b.openFaults, b: b.repairs }) : t('Nothing open'))}
      ${row('papers', 'Papers', paper ? fleetAttention(paper).title : papers.length ? t('All in date') : t('Not entered'))}
    </div>${waitingList()}</div></div>`;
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
  return `${recordHead(b, 'Fuel and engine hours')}
    <div class="fl-pair"><button type="button" class="btn btn-primary" data-fl-form="fuel">${t('Log fuel')}</button><button type="button" class="btn btn-ghost" data-fl-form="hours">${t('Enter engine hours')}</button></div>
    ${waitingList()}${list.length ? `<div class="fl-list">${list.map(entryLine).join('')}</div>` : `<div class="empty">${t('Nothing entered yet.')}</div>`}`;
}
function faultsScreen(b){
  const open = fleet.entries.filter(e => !e.closedAt), faults = open.filter(e => e.kind === 'fault'), repairs = open.filter(e => e.kind === 'repair');
  const done = fleet.entries.filter(e => e.closedAt).sort((x, y) => new Date(y.closedAt) - new Date(x.closedAt)).slice(0, 40);
  const repairMore = e => [e.data.workshop, e.data.cost !== null ? fmtMoney(e.data.cost) : ''].filter(Boolean).join(', ');
  const edit = e => `<button type="button" class="btn btn-ghost" data-fl-edit="${escapeHtml(e.id)}">${t('Edit')}</button>`;
  return `${recordHead(b, 'Faults and repairs')}<p class="sub">${t('Next service')}: ${fleetService(b.service)}</p>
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
    <p class="fl-hint" style="margin:12px 0;">${t('Only the owner and this boat\u2019s managers can see papers.')}</p>`;
}
function crewButtons(){
  return `<div class="fl-stack">${may('fuel') && hasPart('fuel') ? `<button type="button" class="btn btn-primary btn-lg" data-fl-form="fuel">${t('Log fuel')}</button>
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
  on('[data-fl-more-page]', () => { fleet.record = false; Object.assign(fleet, { view: '', form: null }); state.settingsTab = 'menu'; location.hash = 'settings'; });
  on('[data-fl-switch]', async b => { const view = fleet.view; if(await switchBoat(b.dataset.flSwitch)){ fleet.loadedAt = 0; if(state.tab === 'fleet' && fleet.view === view){ fleetGo(view); renderTabs(); } } });
  on('[data-fl-settings]', () => { Object.assign(fleet, { view: '', form: null }); backToSettings(); });
  on('[data-fl-more]', b => {
    const id = b.dataset.flMore, open = !fleet.opened.has(id);
    if(open) fleet.opened.add(id); else fleet.opened.delete(id);
    b.setAttribute('aria-expanded', open);
    document.getElementById(b.getAttribute('aria-controls')).hidden = !open;
  });
  on('[data-fl-open]', b => openFleetBoat(b.dataset.flOpen, b.dataset.flTo));
  on('[data-fl-gotrip]', b => { const [boatId, kind, tripId] = b.dataset.flGotrip.split('|'); openFleetTrip(boatId, kind, tripId); });
  on('[data-fl-todo]', b => { closePlan(); notices.goTo = b.dataset.flTodo; goToNotice(); });
  on('[data-fl-todoall]', () => { fleet.todoAll = true; renderFleet(); });
  on('[data-fl-crew]', b => { crew.fromList = fleetShowsList(); crew.show('', b.dataset.flCrew); crew.stale(); openFleetBoat(b.dataset.flCrew, 'crew'); });
  on('[data-fl-trip]', () => { location.hash = isSpeedboat() ? 'booking' : 'dashboard'; });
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
  on('[data-fl-company]', () => { state.settingsTab = 'me'; location.hash = 'settings'; });
  on('[data-fl-add-boat]', () => {
    if(!isOrgPro()){ openProFeatureRequiredPopup(t('Managing more than one boat is a Pro feature. Upgrade to Pro to add another boat.')); return; }
    if((state.orgBoats || []).length >= MAX_BOATS_PER_ORG){ showMaxBoatsPopup(); return; }
    if(state.tab === 'fleet'){ fleetGo('', { kind: 'boat' }); return; }
    Object.assign(fleet, { view: '', form: { kind: 'boat' } }); // from the settings
    location.hash = 'fleet';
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
    details: () => ['Boat details', (fromSetup && !det.registration ? `<p class="sub">${t('For Setup, the registration number is enough. You can add the rest later.')}</p>` : '') + field('registration', 'Registration number', det.registration, 'maxlength="40"') + num('length', 'Length, feet', det.length) + (b && b.kind === 'speedboat' ? num('passengers', 'Passengers the boat is registered for', det.passengers) : ''), 'Save'],
    service: () => ['Engines and service', num('engines', 'Number of engines', det.engines || 1)
      + `<h3 style="margin-top:8px;">${t('Regular service')}</h3>` + num('every', 'Service every how many engine hours', det.every) + num('serviceAt', 'Next service at, engine hours', det.serviceAt)
      + `<label for="fl-serviceOn">${t('Or by this date')}</label><input type="date" id="fl-serviceOn" value="${value(det.serviceOn)}">`, 'Save'],
    boat: () => ['Add a boat', `<label for="fl-kind">${t('Kind of boat')}</label><select id="fl-kind"><option value="speedboat" ${isSpeedboat() ? 'selected' : ''}>${t('Speedboat')}</option><option value="cargo" ${isSpeedboat() ? '' : 'selected'}>${t('Cargo boat')}</option></select>` + field('name', 'New boat name', '', 'maxlength="80"') + numberField('fl-boat', companyNumbers()) + `<p class="fl-hint">${t('Leave it empty to use the company number. We send a code to a new number.')}</p>`, 'Add a boat'],
  };
  const [title, inside, save] = forms[kind]();
  const removable = entry && entry.canEdit;
  panel.innerHTML = `<button type="button" class="btn-link sf-back" id="fl-back">${uiIcon('back')}${escapeHtml(fromSetup && fleet.form.fromMore ? t('Setup') : gearReturn && fleet.form.fromMore && !inBoatSettings() ? gearLabel() : inBoatSettings() && fleet.form.fromMore ? settingsBoatName() : t('Back'))}</button>
    <h2>${t(title)}</h2><p class="sub">${escapeHtml(kind === 'boat' ? (state.orgData?.companyNamed ? tf('It is added under {company}.', { company: state.orgData.companyName }) : t('It is added to your account at once.')) : [(b && b.name) || _boatNameCache[CURRENT_BOAT_ID], entry ? fleetWhen(entry.at) : ''].filter(Boolean).join(', '))}</p>
    <form id="fl-form" class="sf-card" novalidate>${inside}<div class="pin-error" id="fl-error" role="alert"></div>
      <button type="submit" class="btn btn-primary btn-lg" id="fl-save">${t(save)}</button></form>
    ${removable ? `<button type="button" class="btn btn-danger" id="fl-remove" style="width:100%;margin-top:12px;">${t('Delete')}</button>` : ''}`;
  const el = id => document.getElementById('fl-' + id);
  const text = id => el(id) ? el(id).value.trim() : '';
  const amount = id => text(id).replace(/[,\s]/g, '');
  const ticked = (id, before) => el(id) ? el(id).checked : !!before;
  const { fromMore } = fleet.form;
  const leave = () => {
    if(!fromMore){ fleetGo(fleet.view); return; }
    Object.assign(fleet, { view: '', form: null });
    backToSettings();
  };
  let photo; // undefined: not touched
  el('back').addEventListener('click', leave);
  if(kind === 'boat') wireNumberField('fl-boat');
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
      service: () => ({ ...det, engines: amount('engines'), every: amount('every'), serviceAt: amount('serviceAt'), serviceOn: text('serviceOn') }),
      details: () => ({ ...det, registration: text('registration'), length: amount('length'), ...(el('passengers') && { passengers: amount('passengers') }) }),
      boat: () => ({ requestedBoatName: text('name'), kind: text('kind'), own: numberIn('fl-boat') }),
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
    if(kind === 'boat') return !v.requestedBoatName ? 'Enter a name for your boat.' : v.own === null ? 'Check the mobile number.'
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
      if(kind === 'details' || kind === 'service'){
        await withRetries(signal => api(`/api/fleet/${CURRENT_BOAT_ID}/details`, { method: 'PUT', signal, body: v }), { retries: 1 });
        await loadFleetBoat(); // the next form asks for the hours of each engine
      }
      else if(kind === 'boat'){
        const { own, ...boat } = v, added = await withRetries(signal => api('/api/boat-requests', { method: 'POST', signal, body: boat }), { retries: 0, timeoutMs: 60000 });
        if(own && added.boatId && fleet.form === form){ // the boat is there; now its number, on the same page
          panel.innerHTML = `<h2>${escapeHtml(boat.requestedBoatName)}</h2><p class="sub">${t('The boat is added. Now confirm its number.')}</p><div class="sf-card" id="fl-form"></div>`;
          boatNumberSteps(document.getElementById('fl-form'), { boatId: added.boatId, start: own, skip: leave, onDone: leave });
          return;
        }
      }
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
