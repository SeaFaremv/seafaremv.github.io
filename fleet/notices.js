// Notifications: the bell with the list, a short banner while the app is open,
// and messages to the phone when it is closed (sw.js shows those). They are on
// for everybody; the phone itself still wants one tap on Allow, so the app
// asks for it after signing in.

const PUSH_OFF = 'seafare_push_off_v1', PUSH_ASKED = 'seafare_push_asked_v1', PUSH_TICKETS = 'seafare_push_tickets_v1';
const ASK_DAYS = 7, NOTICE_SECONDS = 45;
const kept = (key, otherwise) => { try{ return JSON.parse(localStorage.getItem(key)) ?? otherwise; }catch(e){ return otherwise; } };
const keep = (key, v) => { try{ localStorage.setItem(key, JSON.stringify(v)); }catch(e){ /* a private window: asked again next time */ } };
const notices = { token: null, list: [], unseen: 0, last: null, at: 0, busy: false, phone: '', set: '', goTo: null };

// A link from a notification: #go/<boat>/<trip>. Kept until the boat is open.
if(/^#go\//.test(location.hash)){
  notices.goTo = location.hash.slice(4);
  history.replaceState(history.state, '', location.pathname + location.search);
}

/* ---------------- Who is reading ---------------- */
const onCustomerSide = () => ['passenger', 'customerhome'].includes(state.entryMode);
function readerToken(){
  if(onCustomerSide()) return customerNow()?.token || null;
  return ['internal', 'org'].includes(state.entryMode) ? authToken() : null;
}
// Somebody who booked without signing in follows the ticket that is open.
const followedTicket = () => state.entryMode === 'passenger' && !readerToken() && passenger.view === 'ticket' && myTickets().some(x => x.code === passenger.arg) ? passenger.arg : '';
async function noticeCall(path, body, token){
  const res = await fetch(API_BASE + path, { method: body ? 'POST' : 'GET', headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if(!res.ok || !data) throw requestError(res, data);
  return data;
}

/* ---------------- This phone ---------------- */
const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const fromHomeScreen = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
// 'on', 'off', 'ask', 'blocked', 'home' (an iPhone that needs the Home Screen
// app first) or 'no'.
function phoneState(){
  if(!canPush()) return onIphone() && !fromHomeScreen() ? 'home' : 'no';
  if(Notification.permission === 'denied') return 'blocked';
  if(kept(PUSH_OFF, false)) return 'off';
  return Notification.permission === 'granted' ? 'on' : 'ask';
}
// This browser's address for messages, with the key this server uses now.
async function pushSubscription(){
  const { key } = await noticeCall('/api/push/key');
  if(!key) throw new Error('the server has no key');
  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready, want = urlBase64ToUint8Array(key);
  let sub = await reg.pushManager.getSubscription();
  const has = sub?.options?.applicationServerKey && new Uint8Array(sub.options.applicationServerKey);
  if(has && (has.length !== want.length || has.some((x, i) => x !== want[i]))){ await sub.unsubscribe(); sub = null; }
  return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
}
// Tells the server to send this person's messages to this phone.
async function connectPhone(){
  const token = readerToken(), code = followedTicket(), who = token || (code && `ticket ${code}`);
  if(!who || notices.phone === who || phoneState() !== 'on') return true;
  if(code && kept(PUSH_TICKETS, []).includes(code)) return true;
  notices.phone = who; // once each visit
  try{
    const subscription = (await pushSubscription()).toJSON();
    await noticeCall(token ? '/api/push/device' : `/api/public/speed/tickets/${code}/push`, { subscription }, token);
    if(code) keep(PUSH_TICKETS, [code, ...kept(PUSH_TICKETS, [])].slice(0, 20));
    return true;
  }catch(e){ console.error('phone notifications not connected', e); notices.set = 'failed'; return false; }
}
async function turnOnPhone(){
  if(await Notification.requestPermission() !== 'granted') return drawPhone();
  try{ localStorage.removeItem(PUSH_OFF); }catch(e){}
  notices.phone = ''; notices.set = '';
  showToast(t(await connectPhone() ? 'Notifications are on' : 'Could not turn on notifications. Check your connection and try again.'));
  drawPhone();
}
async function turnOffPhone(){
  keep(PUSH_OFF, true); notices.phone = '';
  drawPhone();
  try{
    const sub = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription();
    if(sub) await noticeCall('/api/push/off', { endpoint: sub.endpoint });
    keep(PUSH_TICKETS, []);
  }catch(e){
    console.error('could not turn notifications off', e);
    try{ localStorage.removeItem(PUSH_OFF); }catch(x){}
    showToast(t('Could not save. Check your connection and try again.'));
    drawPhone();
  }
}
const popupOpen = () => !!document.querySelector('body > [style*="--scrim"], .custom-select-overlay, #startup-loading');
// The one tap a phone wants. Asked again after a week.
async function askForPhone(){
  const now = phoneState();
  if(!['ask', 'home'].includes(now) || popupOpen() || Date.now() - kept(PUSH_ASKED, 0) < ASK_DAYS * 864e5 * (now === 'home' ? 4 : 1)) return;
  if(['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return; // not while typing
  keep(PUSH_ASKED, Date.now());
  if(now === 'home'){ if(await askChoice(t('Get notifications on this iPhone'), t('Add seePlan to your Home Screen first. Then it can send you notifications.'), [{ label: t('Show me how'), value: true, main: true }], null, t('Not now'))) openInstall(); return; }
  if(await askChoice(t('Turn on notifications'), t(phoneReason()), [{ label: t('Turn on'), value: true, main: true }], null, t('Not now'))) turnOnPhone();
}
const HOME_STEPS = 'Tap the Share button of the browser, then Add to Home Screen. Open seePlan from there and sign in.';
function phoneReason(){
  if(onCustomerSide()) return 'Know at once when your ticket is issued or your trip changes. Tap Allow when the phone asks.';
  return state.role === 'staff' ? 'Know at once when you are assigned to a boat or a trip. Tap Allow when the phone asks.' : 'Know at once when boarding is completed and a boat departs. Tap Allow when the phone asks.';
}

/* ---------------- The bell ---------------- */
function drawBell(){
  window.drawInstall?.();
  const bell = document.getElementById('header-bell');
  if(!bell) return;
  const admin = typeof adminArea !== 'undefined' && adminArea.isOpen(); // the Super Admin's own list
  const on = admin || !!readerToken() && !(state.entryMode === 'org' && !state.orgAuthed);
  bell.hidden = !on;
  if(!on) return;
  const all = admin ? adminUnread() : notices.unseen, n = all > 9 ? '9+' : all || '';
  bell.innerHTML = `${uiIcon('bell')}${n ? `<span class="badge">${n}</span>` : ''}`;
  bell.setAttribute('aria-label', n ? tf('Notifications, {n} new', { n }) : t('Notifications'));
}
async function loadNotices(){
  const token = readerToken();
  if(token !== notices.token) Object.assign(notices, { token, list: [], unseen: 0, last: null, phone: '' });
  if(!token || notices.busy) return drawBell();
  notices.busy = true; notices.at = Date.now();
  try{
    const data = await noticeCall('/api/notices', null, token);
    if(token !== readerToken()) return;
    const last = notices.last, top = data.list[0]?.id || 0;
    Object.assign(notices, { list: data.list, unseen: data.unseen, last: Math.max(top, last || 0) });
    // What came in while the app was open. The phone shows it by itself when it may.
    if(last !== null && phoneState() !== 'on') data.list.filter(x => x.id > last && x.isNew).slice(0, 3).reverse().forEach(noticeBanner);
    drawList();
  }catch(e){ if(e.status !== 401) console.error('notifications not loaded', e); }
  finally{ notices.busy = false; drawBell(); }
}
function noticeBanner(x){
  if(document.getElementById('notices-list')) return;
  const el = document.createElement('button');
  el.type = 'button'; el.className = 'notice-banner'; el.dataset.notice = x.id;
  el.innerHTML = `${uiIcon('bell')}<span><b>${esc(x.title)}</b><small>${esc(x.body)}</small></span>`;
  el.addEventListener('click', () => { el.remove(); openNotice(x.url); });
  let stack = document.getElementById('notice-banners');
  if(!stack){ stack = document.createElement('div'); stack.id = 'notice-banners'; stack.setAttribute('role', 'status'); document.body.appendChild(stack); }
  stack.append(el);
  setTimeout(() => el.remove(), 8000);
}

/* ---------------- The list ---------------- */
function closeNotices(){
  const o = document.getElementById('notices-overlay');
  if(o){ o.remove(); unlockBodyScroll(); }
}
function openNotices(){
  if(typeof adminArea !== 'undefined' && adminArea.isOpen()){ adminArea.stale(); adminArea.go('notes'); return; }
  noticesPopup('Notifications', '<div id="notices-list"></div>', true);
  drawList();
  loadNotices().then(seenNotices);
}
// Whether this phone gets them: only in the settings, not over the list.
function openNoticeSettings(){
  noticesPopup('Notification settings', '<div id="notices-phone"></div>');
  drawPhone();
}
// The list opens under the bell, with a small tip that points at it.
function underBell(){
  const overlay = document.querySelector('#notices-overlay.under-bell'), r = document.getElementById('header-bell').getBoundingClientRect();
  if(!overlay || !r.width) return;
  const right = innerWidth > 600 ? Math.max(12, innerWidth - r.right - 8) : 12;
  overlay.style.padding = `${r.bottom + 10}px ${right}px 16px 12px`;
  const tip = overlay.querySelector('.bell-tip');
  tip.style.left = `${r.left + r.width / 2 - 8}px`; tip.style.top = `${r.bottom + 3}px`;
}
window.addEventListener('resize', underBell);
function noticesPopup(title, inside, bell){
  closeNotices();
  const overlay = document.createElement('div');
  overlay.id = 'notices-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:flex-start;justify-content:center;padding:calc(env(safe-area-inset-top) + 56px) 16px 16px;';
  if(bell){ overlay.className = 'under-bell'; overlay.style.justifyContent = 'flex-end'; }
  overlay.innerHTML = `${bell ? '<i class="bell-tip"></i>' : ''}
    <div class="panel set-box" role="dialog" aria-modal="true" aria-labelledby="notices-title">
      <div class="set-head"><h3 id="notices-title">${t(title)}</h3><button type="button" class="set-close" aria-label="${t('Close')}">\u2715</button></div>
      ${inside}
    </div>`;
  lockBodyScroll();
  document.body.appendChild(overlay);
  underBell();
  overlay.addEventListener('click', e => {
    if(e.target === overlay || e.target.closest('.set-close')) return closeNotices();
    const line = e.target.closest('[data-notice]');
    if(line){ const x = notices.list.find(y => y.id === +line.dataset.notice); closeNotices(); openNotice(x.url); }
    if(e.target.closest('[data-phone]')) phoneState() === 'on' ? turnOffPhone() : turnOnPhone();
  });
}
function drawPhone(){
  const el = document.getElementById('notices-phone');
  if(!el) return;
  const now = phoneState(), says = { home: `To get notifications on this iPhone: tap${HOME_STEPS.slice(3)}`, blocked: 'Notifications are blocked on this phone. Allow them for seePlan in the settings of the phone or browser.', no: 'This browser can\u2019t show notifications. You still see them behind the bell.' }[now];
  el.innerHTML = says ? `<p class="sub notice-tip">${t(says)}</p>`
    : `<div class="sf-list"><button type="button" role="switch" class="fl-line sf-switch" data-phone aria-checked="${now === 'on'}"><div><b>${t(matchMedia('(min-width:1024px) and (pointer:fine)').matches ? 'On this computer' : 'On this phone')}</b><small>${t('Also when the app is closed')}</small></div><i></i></button></div>`;
}
function drawList(){
  const el = document.getElementById('notices-list');
  if(!el) return;
  const line = x => `<button type="button" class="fl-line notice${x.isNew ? ' new' : ''}" data-notice="${x.id}"><div><b>${esc(x.title)}</b>${x.body ? `<small>${esc(x.body)}</small>` : ''}<small>${fleetWhen(x.at)}</small></div>${uiIcon('chev', 'chev')}</button>`;
  el.innerHTML = notices.list.length ? `<div class="sf-list">${notices.list.map(line).join('')}</div>` : `<div class="empty">${t(notices.last === null ? 'Loading\u2026' : 'Nothing yet.')}</div>`;
}
async function seenNotices(){
  if(!notices.unseen || !document.getElementById('notices-list')) return;
  try{
    await noticeCall('/api/notices/seen', { id: notices.list[0].id }, notices.token);
    notices.unseen = 0; drawBell();
    notices.list = notices.list.map(x => ({ ...x, isNew: false })); // the open list keeps its marks
  }catch(e){ console.error('notifications not marked as read', e); }
}

/* ---------------- Opening what it is about ---------------- */
function openNotice(url){
  const to = new URL(url, location.origin);
  if(to.origin !== location.origin) return;
  if(to.pathname !== location.pathname){ location.href = to.href; return; }
  if(to.hash.startsWith('#go/')){ notices.goTo = to.hash.slice(4); goToNotice(); return; }
  if(to.hash && to.hash !== location.hash) location.hash = to.hash;
  else if(onCustomerSide()){ passenger.stale(); passenger.draw(); }
}
async function goToNotice(){
  if(!notices.goTo || state.entryMode !== 'internal' || !INTERNAL_ROLES.includes(state.role) || !CURRENT_BOAT_ID || document.getElementById('startup-loading')) return;
  const [boatId, what, then] = notices.goTo.split('/'), owner = state.role === 'owner';
  notices.goTo = null;
  const go = tab => { if(state.tab === tab) render(); else location.hash = tab; };
  if(visiting()) await leaveVisit();
  if(boatId === 'me') return go('work');
  if(what === 'leave') return openFleetBoat(boatId, 'leave');
  if(what === 'agents'){ agents.show(''); agents.stale(); return go('agents'); }
  if(what === 'trips'){ if(owner && !(await switchBoat(boatId))) return; booking.day = ''; allTrips = true; booking.show(''); booking.stale(); return go('booking'); }
  if(what === 'hires'){ if(owner && !(await switchBoat(boatId))) return; booking.show('hires'); booking.stale(); return go('booking'); }
  if(what === 'owed'){ booking.show('owed', ''); booking.stale(); return go('booking'); }
  if(owner && !(await switchBoat(boatId))) return;
  if(!what) return go('dashboard');
  // A cargo trip opens on its own boat, for whoever is on it.
  if(/^(plan-|trip-\d+$)/.test(what)){
    if(boatId !== CURRENT_BOAT_ID){ await loadPlan(true); return planData()?.mine.some(x => x.boatId === boatId) ? visitBoat(boatId) : go('dashboard'); }
    return owner || state.role === 'manager' ? openPlan('trip', what) : openPlan('');
  }
  // Somebody put on one trip of another speedboat opens it from their own.
  // About one booking: its own page, with the money to give back or the slip.
  if(/^of-/.test(then || '')) booking.show('ticket', `${what}|${then.slice(3)}`); else booking.show(then === 'scan' ? 'scan' : 'trip', what);
  booking.stale();
  go('booking');
  if(then === 'board') answerBoarding(what);
}

/* ---------------- Running ---------------- */
function noticeTick(){
  const token = readerToken();
  if(document.visibilityState !== 'visible') return;
  if(token !== notices.token || (token && Date.now() - notices.at > NOTICE_SECONDS * 1000)) loadNotices();
  goToNotice();
  if(state.entryMode === 'org' || !(token || followedTicket())) return;
  connectPhone(); askForPhone();
}
document.getElementById('header-bell').addEventListener('click', openNotices);
document.addEventListener('DOMContentLoaded', () => setInterval(noticeTick, 3000));
document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'visible'){ notices.at = 0; noticeTick(); } });
window.addEventListener('hashchange', () => { closeNotices(); drawBell(); });
navigator.serviceWorker?.addEventListener('message', e => {
  if(e.data?.seafare === 'notice'){ notices.at = 0; noticeTick(); }
  if(e.data?.seafare === 'open') openNotice(String(e.data.url || '/'));
});
