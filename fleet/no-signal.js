/* Boarding and the trip status without a signal. What is tapped is kept on the
   phone, shows at once, and is sent in the same order when there is a signal
   again, with the time it was tapped. The trips of today are kept too, so the
   page and a scanned ticket work at sea, also when the app is opened there. */
const LATER_KEY = 'seafare_later_v1', KEPT_KEY = 'seafare_kept_v1';
const readJson = (key, none) => { try{ return JSON.parse(localStorage.getItem(key)) || none; }catch(e){ return none; } };
const writeJson = (key, v) => { try{ localStorage.setItem(key, JSON.stringify(v)); return true; }catch(e){ return false; } };
const noSignal = e => !e.kept && (!e.status || [502, 503, 504].includes(e.status) || e.status >= 520);

/* ---------------- Waiting to be sent ---------------- */
// { id, at, boatId, role, name, what: 'board' | 'next', tripId, path, body, ... }
const later = { busy: false, list: null };
const allLater = () => later.list || (later.list = readJson(LATER_KEY, []));
function keepLater(list){ later.list = list; return writeJson(LATER_KEY, list); }
const mineLater = x => x.role === state.role && x.name === (state.staffName || '') && (x.boatId === CURRENT_BOAT_ID || (x.role === 'owner' && (state.orgBoats || []).some(b => b.id === x.boatId)));
const laterList = () => typeof state !== 'undefined' && state.entryMode === 'internal' ? allLater().filter(mineLater) : [];
// Sends it now, or keeps it for later. Throws when the server says no.
async function seaSend(item, button){
  const keep = () => {
    if(!keepLater([...allLater(), { ...item, id: newEntryId(), at: new Date().toISOString(), boatId: CURRENT_BOAT_ID, role: state.role, name: state.staffName || '' }])) throw new Error('not kept');
    onBoard.trips = boardingLater(onBoard.trips, [item]);
    drawLater(); flushLater();
    return { ok: true, later: true };
  };
  if(laterList().length || navigator.onLine === false) return keep(); // never before what was tapped earlier
  if(button) button.disabled = true;
  try{ return await sfSend('POST', item.path, item.ask ? { ...item.body, asks: true } : item.body, 'sea'); }
  catch(e){ if(noSignal(e)) return keep(); throw e; }
  finally{ if(button) button.disabled = false; }
}
const LATER_TOAST = 'Saved on this phone. It is sent when there is a signal.';
// The same with what the person is told. True when it is done or kept.
async function seaAct(item, button, say){
  let r = null;
  try{ r = await seaSend(item, button); showToast(t(r.later ? LATER_TOAST : say || 'Saved'), r.later ? 3500 : undefined); }
  catch(e){
    if(!e.kept){
      console.error('could not send', item.path, e);
      alert(e.data && e.data.stopped ? `${t('This boat can\u2019t sail')}: ${e.data.stopped}\n${t('Clear the fault or finish the repair to use it again.')}` : t(e.status && e.status < 500 ? e.message : 'Could not save. Check your connection and try again.'));
    }
  }
  booking.stale(); booking.draw();
  return !!r;
}
const boardItem = (tripId, b, people, on = true) => ({
  what: 'board', tripId, bookingId: b.id, people: people && people.length ? people : null, on, n: b.people.filter(p => (!people || !people.length || people.includes(p.id)) && !p.boardedAt === on).length, who: b.name,
  path: speedPath(`/bookings/${b.id}/board`), body: { people: people && people.length ? people : undefined, on }, ask: true,
});
async function flushLater(){
  if(later.busy || navigator.onLine === false || !authToken() || !laterList().length) return;
  later.busy = true;
  const refused = [];
  let sent = 0;
  try{
    for(;;){
      const x = laterList()[0];
      if(!x) break;
      const drop = more => keepLater(allLater().filter(y => y.id !== x.id && !(more && y.what === 'next' && y.tripId === x.tripId)));
      try{
        await withRetries(signal => api(x.path, { method: 'POST', signal, body: { ...x.body, when: x.at } }), { retries: 0 });
        drop(); sent++;
      }catch(e){
        if(noSignal(e) || e.status >= 500 || [401, 408, 425, 429].includes(e.status)) break; // later
        console.error('refused later', x.path, e);
        drop(x.what === 'next'); // the steps after it can't be right either
        refused.push(`${x.what === 'next' ? x.say : x.who}: ${t(e.message)}`);
      }
      drawLater();
    }
  }finally{ later.busy = false; drawLater(); }
  if(!sent && !refused.length) return;
  window.seaChanged?.(); booking.stale();
  if(booking.isOpen() && !popupOpen()) booking.draw();
  if(refused.length) askChoice(t('Not everything could be saved'), refused.join('\n'), [], null, t('OK'));
  else showToast(t(sent === 1 ? 'Sent' : 'All sent'));
}
setInterval(flushLater, 10000);
window.addEventListener('online', () => { drawLater(); flushLater(); if(onPhone.used) openAgain(); });
window.addEventListener('offline', () => drawLater());
document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'visible') flushLater(); });

/* ---------------- What is waiting shows at once ---------------- */
const tripInPath = path => (/\/trips\/([^/?]+)$/.exec(path) || [])[1];
const afterStep = (x, step) => ({ step, status: step >= (x.stops.length - 1) * 2 ? 'done' : 'sea' });
// The server's answer, with what was tapped since.
function withLater(path, data){
  const id = tripInPath(path), home = !id && /^\/api\/speed\/[^/]+(\?day=.*)?$/.test(path);
  if(!data || (!id && !home)) return data;
  // Boarding starts by the clock, also when the server can't say so.
  const opens = x => x.status === 'open' && !x.boardOpen && x.boards && x.day && Date.now() >= Date.parse(`${x.boards.day}T${x.boards.time}:00+05:00`);
  const list = laterList().filter(x => id ? x.tripId === id : true);
  if(!list.length && !(id ? opens(data.trip) : (data.trips || []).some(opens))) return data;
  const out = structuredClone(data);
  const change = (x, trip, bookings) => {
    if(x.what === 'next'){ if(['open', 'sea'].includes(trip.status) && trip.step === x.body.step) Object.assign(trip, afterStep(trip, trip.step + 1), { late: false }); return; }
    if(!bookings){ trip.boarded = Math.max(0, Math.min(trip.sold, trip.boarded + (x.on ? x.n : -x.n))); return; }
    bookings.find(b => b.id === x.bookingId)?.people.forEach(p => { if(!x.people || x.people.includes(p.id)) p.boardedAt = x.on ? p.boardedAt || x.at : null; });
  };
  for(const trip of id ? [out.trip] : out.trips) if(opens(trip)) Object.assign(trip, { boardOpen: true, boardEarly: false });
  for(const x of list){ const trip = id ? out.trip : out.trips.find(y => y.id === x.tripId); if(trip) change(x, trip, id ? out.bookings : null); }
  if(id) out.trip.boarded = out.bookings.filter(b => b.status !== 'cancelled').flatMap(b => b.people).filter(p => p.boardedAt).length;
  return out;
}
// The same for the boats that are boarding (boarding.js): one that left is off the list.
const boardingLater = (trips, list) => trips.filter(t => !list.some(x => x.what === 'next' && x.tripId === t.id))
  .map(t => ({ ...t, boarded: Math.max(0, Math.min(t.sold, t.boarded + list.reduce((n, x) => n + (x.what === 'board' && x.tripId === t.id ? x.on ? x.n : -x.n : 0), 0))) }));
// A ticket from the lists on this phone; the same answer as the server's.
function ticketHere(code){
  for(const [path, data] of booking.all()){
    const b = tripInPath(path) && data.bookings && data.bookings.find(x => x.code === code);
    if(!b) continue;
    const now = booking.get(path), trip = now.trip, mine = now.bookings.find(x => x.code === code);
    return { ok: true, can: now.can || EVERYTHING, trip, booking: { ...mine, tripId: trip.id }, state: mine.status === 'cancelled' ? 'cancelled' : mine.people.every(p => p.boardedAt) ? 'used' : mayBoard(mine, trip) ? 'valid' : 'unpaid' };
  }
  return null;
}
async function lookTicket(code){
  const here = (laterList().length || navigator.onLine === false) && ticketHere(code);
  if(here) return here;
  try{ return await sfSend('POST', speedPath('/scan'), { code }, 'sea'); }
  catch(e){ return noSignal(e) ? ticketHere(code) || { state: 'nosignal' } : Promise.reject(e); }
}

/* ---------------- The line at the top ---------------- */
function drawLater(){
  let bar = document.getElementById('later-bar');
  const n = laterList().length, can = (booking.get(homePath()) || {}).can, off = navigator.onLine === false && state.entryMode === 'internal' && state.tab === 'booking' && (can ? can.board || can.sail : false);
  if(!n && !off){ bar?.remove(); return; }
  const words = `${uiIcon('nosignal')}<div><b>${esc(n ? countOf(n, '1 change is on this phone', '{n} changes are on this phone') : t('No signal'))}</b><small>${esc(t(n ? 'Sent when there is a signal' : 'Boarding and trip status still work'))}</small></div>`;
  if(!bar){
    bar = document.createElement('button');
    bar.type = 'button'; bar.id = 'later-bar';
    bar.addEventListener('click', () => flushLater());
    headerLine(bar);
  }
  if(bar.dataset.words !== words){ bar.dataset.words = words; bar.innerHTML = words; }
}
setInterval(drawLater, 2000);
// Nothing is lost by logging out without knowing it.
async function mayLogOut(){
  const n = laterList().length;
  return !n || !!(await askChoice(t('Log out now?'), countOf(n, '1 change is not sent yet. It is sent when you sign in again on this phone.', '{n} changes are not sent yet. They are sent when you sign in again on this phone.'), [{ label: t('Log out'), value: true }], null, t('Stay signed in')));
}

/* ---------------- Opened without a signal ---------------- */
// The open boat and its next trips, for who is signed in. Gone when they log out.
const onPhone = { used: false, loading: false };
const keptWho = () => `${state.role}|${CURRENT_BOAT_ID}|${state.staffName || ''}`;
const readKept = () => { const x = readJson(KEPT_KEY, null); return x && x.who === keptWho() ? x : null; };
function forgetKept(){ onPhone.used = false; try{ localStorage.removeItem(KEPT_KEY); }catch(e){ /* no storage */ } }
// Called with every new answer of the booking pages.
function keepPage(path, data){
  if(state.entryMode !== 'internal' || !INTERNAL_ROLES.includes(state.role) || window.visiting?.() || !data.can || !(data.can.board || data.can.sail)) return;
  const id = tripInPath(path), today = todayHere();
  if(id ? !['open', 'sea'].includes(data.trip.status) || data.trip.day > dayPlus(today, 1) : path !== speedPath()) return;
  const was = readKept() || { who: keptWho(), pages: {} }, pages = { ...was.pages };
  delete pages[path];
  for(const [p, x] of Object.entries(pages)) if(x.day < dayPlus(today, -1)) delete pages[p];
  const old = Object.keys(pages).filter(tripInPath);
  if(old.length > 7) delete pages[old[0]];
  const slim = id ? { ...data, bookings: data.bookings.map(b => ({ ...b, people: b.people.map(({ idNo, ...p }) => p) })) } : data; // no ID numbers
  pages[path] = { day: today, data: slim };
  writeJson(KEPT_KEY, { ...was, pages });
}
function keepBoat(){
  const b = fleetBoat();
  if(!b || b.kind !== 'speedboat') return;
  const { staffParts, appParts } = state.settings;
  writeJson(KEPT_KEY, { ...(readKept() || { pages: {} }), who: keptWho(), boat: b, settings: { staffParts, appParts } });
  keepApp();
}
// The start of the app: waits for the server, but not for long when the trips
// are on the phone. `load` ends with whether the boat was loaded.
async function orKept(load){
  const x = INTERNAL_ROLES.includes(state.role) && readKept();
  if(!x || !x.boat) return load;
  const mine = keptWho(), fromPhone = () => {
    onPhone.used = true; fleet.boat = x.boat;
    for(const [path, p] of Object.entries(x.pages)) if(p.day >= dayPlus(todayHere(), -1)) booking.put(path, tripInPath(path) ? p.data : { ...p.data, today: todayHere() });
    return [[], DEFAULT_RATES.slice(), [], { ...DEFAULT_SETTINGS, ...x.settings }, false];
  };
  const first = await Promise.race([load, new Promise(r => setTimeout(r, navigator.onLine === false ? 300 : 7000, null))]);
  if(first) return first[4] ? first : fromPhone();
  load.then(v => { if(v[4] && mine === keptWho()) openAgain(); });
  return fromPhone();
}
// There is a signal after all: everything is loaded as usual.
async function openAgain(){
  if(onPhone.loading || !onPhone.used || state.entryMode !== 'internal') return;
  onPhone.loading = true;
  const who = keptWho();
  try{
    if(!(await loadFleetBoat()) || who !== keptWho()) return;
    onPhone.used = false;
    await refreshData();
    if(who === keptWho() && !popupOpen() && !booking.form && !document.querySelector('#panel form')) render();
  }finally{ onPhone.loading = false; }
}
setInterval(() => { if(onPhone.used && navigator.onLine !== false && document.visibilityState === 'visible') openAgain(); }, 30000);
// The page itself on the phone (sw.js), so that it opens at all.
let appKept = false;
async function keepApp(){
  if(appKept || !('serviceWorker' in navigator) || !APP_VERSION) return;
  appKept = true;
  try{
    await navigator.serviceWorker.register('/sw.js');
    const reg = await navigator.serviceWorker.ready;
    const files = [...document.querySelectorAll('script[src],link[rel=stylesheet]')].map(x => x.getAttribute('src') || x.getAttribute('href')).filter(x => x.startsWith('/') && x.includes('?v='));
    reg.active.postMessage({ seafare: 'keep', version: APP_VERSION, files: [...files, '/lib/jsqr.js'] });
  }catch(e){ console.error('the app is not kept on this phone', e); }
}
