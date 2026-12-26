// Startup loading indicator -- the server can take up to ~50s to wake up
// from an idle sleep on its first request. Without this, the app just
// looked blank/frozen (or worse, looked like it had loaded with zero
// data) for that whole stretch. It's removed the moment refreshData()
// actually finishes, success or not.
function hideStartupLoading(){
  document.getElementById('startup-loading')?.remove();
}

/* ---------------- Storage helpers ---------------- */
const DEFAULT_RATES = [
  {id:'small-box', name:'Small Box', price:50},
  {id:'big-bag', name:'Big Bag', price:120},
  {id:'cement-bag', name:'Cement Bag', price:80},
  {id:'steel-bar', name:'Steel Bar', price:20},
  {id:'item-a4-paper-rim', name:"A4 Paper Rim (box)", price:20},
  {id:'item-aggregate-50kg', name:"Aggregate - 50kg (bag)", price:75},
  {id:'item-air-compressor', name:"Air Compressor (pcs)", price:400},
  {id:'item-air-condition', name:"Air Condition (pcs)", price:200},
  {id:'item-air-condition-1800-btu', name:"Air Condition 1800 BTU (pcs)", price:180},
  {id:'item-air-condition-24-btu', name:"Air Condition 24 BTU (pcs)", price:200},
  {id:'item-alifaan-nivaafulhi', name:"Alifaan Nivaafulhi (BLT)", price:200},
  {id:'item-alifaan-nivaafulhi-small', name:"Alifaan Nivaafulhi (Small) (BLT)", price:20},
  {id:'item-alifaan-nivaafulhi-kuda', name:"Alifaan Nivaafulhi Kuda (BLT)", price:30},
  {id:'item-aluminium-cladding-dhorufayi', name:"Aluminium Cladding Dhorufayi (pcs)", price:100},
  {id:'item-aluminium-dor-frame', name:"Aluminium Dor Frame (pcs)", price:100},
  {id:'item-aluminium-dor-frame-big', name:"Aluminium Dor Frame Big (pcs)", price:250},
  {id:'item-aluminium-dor-glass-big', name:"Aluminium Dor Glass Big (pcs)", price:350},
  {id:'item-aluminium-dor-glass-small', name:"Aluminium Dor Glass Small (pcs)", price:250},
  {id:'item-aluminium-fateh', name:"Aluminium Fateh (pcs)", price:10},
  {id:'item-aluminium-fati', name:"Aluminium Fati (Nos)", price:20},
  {id:'item-aluminium-glass-dhorufayi-medium', name:"Aluminium Glass Dhorufayi (Medium) (pcs)", price:250},
  {id:'item-amplifier', name:"Amplifier", price:10},
  {id:'item-ander-lear-flooring', name:"Ander Lear Flooring (Roll)", price:30},
  {id:'item-angel', name:"Angel (pcs)", price:30},
  {id:'item-angle-25-x25', name:"Angle 25\"x25\" (pcs)", price:20},
  {id:'item-bag', name:"Bag (pcs)", price:10},
  {id:'item-banana', name:"Banana (Gandu)", price:10},
  {id:'item-bandhu-foshi', name:"Bandhu Foshi (box)", price:10},
  {id:'item-baspar-fathi', name:"Baspar Fathi (pcs)", price:10},
];
const DEFAULT_SETTINGS = {qrUrl:'', ownerEmail:'', ownerPhone:'', staffUsers:[], pendingStaff:[], managerUsers:[], tripDefaults:{boatContacts:'',trackingLink:'',viberLink:''}, bankAccountName:'', bankAccountNumber:'', routes:[], language:'en', darkTheme:false};
const INTERNAL_HASH = 'staff';
const OWNER_HASH = 'owner';
const MANAGER_HASH = 'manager';

/* ---------------- API layer (Neon-backed, via your own serverless endpoint) ----------------
   EDIT THIS to your deployed API's base URL, e.g. "https://cargo-api.yourname.workers.dev"
   See server.js for the addresses this page uses. */
const API_BASE = 'https://seafare.onrender.com';

// Phase 3: every shipments/rates/trips/settings read & write in this app
// (Dashboard, Trips, Invoices, Reports, Settings, Check-In, Track -- all of
// it) funnels through apiGet/apiSet below, so scoping just these two
// functions to a boat_id is enough to make the entire existing app
// boat-private without touching any of the dozens of screens that call them.
//
// Which boat is open. Links (#staff/<boatId>, #c/<boatId>...) and saved
// sessions set it; see handleHash and init.
let CURRENT_BOAT_ID = null;

function sleepMs(ms){ return new Promise(resolve => setTimeout(resolve, ms)); }

// Who this page is asking as right now, and the session it sends along.
// Customers and signed-out screens have none and use /api/public/ instead.
const _tokens = {}; // role -> session, for this visit (also saved, see saveSession)
function authRole(){
  if(state.entryMode === 'admin') return 'admin';
  if(state.entryMode === 'org') return 'owner';
  if(state.entryMode === 'passenger') return 'customer';
  if(state.entryMode === 'internal' && INTERNAL_ROLES.includes(state.role)) return state.role;
  return null;
}
function authToken(){ return _tokens[authRole()] || null; }
async function api(path, opts){
  const o = opts || {};
  const role = authRole(), token = authToken();
  const headers = {};
  if(o.body !== undefined) headers['Content-Type'] = 'application/json';
  if(token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${path}`, { method: o.method || 'GET', headers, signal: o.signal, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  if(token && (res.status === 401 || res.status === 403)){
    const info = await res.clone().json().catch(() => ({}));
    if(info.signedOut && _tokens[role] === token) onSignedOut(role);
    else if(info.suspended && role !== 'admin') onSuspended(info);
    else if(res.status === 403 && role === 'owner' && state.entryMode === 'internal' && !o.method) goToMyBoats(); // not one of their boats
  }
  return res;
}
function requestError(res, data){
  return Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status, data });
}
// The host puts the server to sleep when it's quiet, and waking it takes
// 30-50 seconds -- so every request gets a real timeout and more tries. An
// answer that says "no" (4xx) is final and is never retried.
async function withRetries(ask, opts){
  const timeoutMs = (opts && opts.timeoutMs) || 20000;
  const retries = (opts && opts.retries != null) ? opts.retries : 2;
  for(let attempt = 0; ; attempt++){
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try{
      const res = await ask(controller.signal);
      const data = await res.json().catch(() => null);
      if(res.ok && data) return data;
      throw requestError(res, data);
    }catch(e){
      if(attempt >= retries || (e.status >= 400 && e.status < 500)) throw e;
      await sleepMs(1500);
    }finally{ clearTimeout(timer); }
  }
}
// One of the open boat's records, with the version the server gave it.
// Throws when it can't be loaded: "couldn't load" and "nothing saved yet"
// must never look the same to code that is about to save.
async function loadDoc(key, opts){
  const data = await withRetries(signal => api(`/api/data/${CURRENT_BOAT_ID}/${key}`, { signal }), opts);
  return { value: data.value === undefined ? null : data.value, version: data.version === undefined ? null : data.version };
}
async function apiGet(key, fallback, opts){
  try{
    const { value } = await loadDoc(key, opts);
    return value === null ? fallback : value;
  }catch(e){
    console.error('apiGet failed for', key, e);
    return fallback;
  }
}
// Passing the version means "only if nobody saved since I loaded this"
// (the server answers 409 otherwise). saveId lets the server recognise a
// retry of a save that already worked.
async function apiSet(key, value, opts){
  const saveId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await withRetries(signal => api(`/api/data/${CURRENT_BOAT_ID}/${key}`, { method: 'PUT', signal, body: { value, version: opts && opts.version, saveId } }), opts);
}

async function loadShipments(){ return await apiGet('shipments', []); }
// Lighter-weight version for routine polling only -- strips each
// shipment's embedded photo at the database query level (see server.js),
// so a routine "did anything change" check doesn't repeatedly
// re-transfer every photo ever taken. NEVER use this for anything that
// saves data back -- it would wipe every photo on the next save.
// null means it couldn't be loaded.
async function loadShipmentsLite(){ return await apiGet('shipments?photos=exclude', null); }
async function loadRates(){ return await apiGet('rates', DEFAULT_RATES.slice()); }
async function loadTrips(){ return await apiGet('trips', []); }
async function loadSettings(){ return Object.assign({}, DEFAULT_SETTINGS, await apiGet('settings', {})); }

// Every change loads the record fresh, changes it and saves it back. If
// another phone saved in between, it starts again from the newer copy, so
// two people working at once never undo each other. `mutate` can therefore
// run more than once.
let _saves = 0; // changes saved here; a refresh asked for before one of them is out of date
async function saveFresh(key, prepare, mutate){
  for(let attempt = 0; ; attempt++){
    const { value, version } = await loadDoc(key);
    const fresh = prepare(value);
    await mutate(fresh);
    try{ await apiSet(key, fresh, { version }); _saves++; return fresh; }
    catch(e){
      if(e.status !== 409 || attempt >= 5) throw e;
      await sleepMs(100 + Math.random() * 400);
    }
  }
}
async function withFreshSettings(mutate){
  return state.settings = await saveFresh('settings', v => Object.assign({}, DEFAULT_SETTINGS, v), mutate);
}
async function withFreshRates(mutate){
  return state.rates = await saveFresh('rates', v => v || DEFAULT_RATES.map(r => Object.assign({}, r)), mutate);
}
async function withFreshShipments(mutate){
  return state.shipments = await saveFresh('shipments', v => v || [], mutate);
}
async function withFreshTrips(mutate){
  return state.trips = await saveFresh('trips', v => v || [], mutate);
}
// What a customer's page (or a sign-in screen) may know about the boat.
async function loadPublicBoat(){
  state.shipments = []; state.trips = []; state.settings = Object.assign({}, DEFAULT_SETTINGS);
  state.loadFailed = false; state.unknownBoat = false;
  const id = CURRENT_BOAT_ID;
  try{
    const boat = await withRetries(signal => fetch(`${API_BASE}/api/public/boats/${encodeURIComponent(id)}`, { signal }).then(async res => {
      if(res.status === 403){ const info = await res.clone().json().catch(() => ({})); if(info.suspended) state.suspended = info; }
      return res;
    }));
    _boatNameCache[id] = boat.name;
    if(boat.kind === 'speedboat' && state.entryMode === 'customer'){ window.rememberBoat?.({ id, kind: boat.kind }); setTimeout(() => location.replace('#book/' + id), 0); }
    state.trips = boat.trip ? [boat.trip] : [];
    Object.assign(state.settings, { tripDefaults: boat.contacts, language: boat.language, darkTheme: boat.darkTheme });
  }catch(e){
    console.error('loadPublicBoat failed', e);
    state.unknownBoat = e.status === 404 && e.message !== 'HTTP 404'; // our own answer, not a server without this address
    state.loadFailed = !state.unknownBoat && !state.suspended;
  }
}

/* ---------------- Google Sheets trip logging ---------------- */
// All three of these are fire-and-forget from the caller's perspective --
// a slow or failing Google API call must never block or break the actual
// dispatch app, which works fine with zero Google connection at all.
function tripSheetTitle(trip){
  return `${trip.origin} \u2192 ${(trip.destinations||[]).join(', ')} \u00b7 ${fmtDMY(trip.date)}`;
}
async function createGoogleSheetForTrip(trip){
  try{
    const res = await api('/api/google/sheets/create', { method:'POST', body: { boatId: CURRENT_BOAT_ID, title: tripSheetTitle(trip) } });
    const data = await res.json().catch(() => ({}));
    if(data.ok && data.sheetId){
      await withFreshTrips(list => {
        const t = list.find(x => x.id === trip.id);
        if(t && !t.googleSheetId){ t.googleSheetId = data.sheetId; t.googleSheetUrl = data.sheetUrl; }
      });
      if(state.tab === 'dashboard') renderDashboard();
    }
  }catch(e){ console.error('createGoogleSheetForTrip failed', e); }
}
function syncShipmentToSheet(shipment){
  if(!shipment || !shipment.tripId) return;
  const trip = (state.trips||[]).find(t => t.id === shipment.tripId);
  if(!trip || !trip.googleSheetId) return;
  api('/api/google/sheets/sync-row', { method:'POST', body: { boatId: CURRENT_BOAT_ID, sheetId: trip.googleSheetId, shipment } }).catch(e => console.error('syncShipmentToSheet failed', e));
}
async function finalizeGoogleSheetForTrip(trip){
  if(!trip || !trip.googleSheetId) return;
  try{
    await api('/api/google/sheets/finalize', { method:'POST', body: { boatId: CURRENT_BOAT_ID, sheetId: trip.googleSheetId, tripTitle: tripSheetTitle(trip) } });
  }catch(e){ console.error('finalizeGoogleSheetForTrip failed', e); }
}

/* ---------------- Utilities ---------------- */
function trackingCode(){
  const d = new Date();
  const ymd = d.getFullYear().toString().slice(2) + String(d.getMonth()+1).padStart(2,'0') + String(d.getDate()).padStart(2,'0');
  const rand = Math.random().toString(36).slice(2,6).toUpperCase();
  return `CF-${ymd}-${rand}`;
}
function fmtMoney(n){ return 'MVR\u00a0' + Number(n||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}); }
// Suspended accounts/boats are permanently deleted 15 days after
// suspended_at if never reactivated. Returns a clear warning string, or
// null if there's no suspendedAt to measure from (shouldn't normally
// happen for a suspended record, but the deletion policy simply doesn't
// apply if the timestamp is missing rather than guessing).
const SUSPENSION_DELETE_WARNING_DAYS = 15;
function suspensionDeleteWarning(suspendedAt){
  if(!suspendedAt) return null;
  const deleteAt = new Date(suspendedAt).getTime() + SUSPENSION_DELETE_WARNING_DAYS*24*60*60*1000;
  const daysLeft = Math.ceil((deleteAt - Date.now()) / (24*60*60*1000));
  if(daysLeft <= 0) return 'This account is past its 15-day suspension window and is scheduled for permanent deletion very soon.';
  return `All data will be permanently deleted in ${daysLeft} day${daysLeft===1?'':'s'} if this isn't reactivated.`;
}
function fmtDate(iso){ if(!iso) return '\u2014'; const d = new Date(iso); return d.toLocaleDateString(undefined,{month:'short',day:'numeric'}) + ' ' + d.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}); }
// html2canvas (invoice image sharing) and jsQR (QR scanning) are both
// sizeable libraries only needed for specific, occasional actions -- most
// page views, especially the public customer check-in/tracking pages,
// never touch either. Loading them lazily, only the first time they're
// actually needed, keeps them off every other page load entirely. Cached
// per URL so a second call while already loading (or already loaded)
// reuses the same promise/script instead of injecting a duplicate tag.
const _scriptLoadCache = {};
function loadScriptOnce(url){
  if(_scriptLoadCache[url]) return _scriptLoadCache[url];
  _scriptLoadCache[url] = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = url;
    el.onload = () => resolve();
    el.onerror = () => { delete _scriptLoadCache[url]; reject(new Error('Failed to load ' + url)); };
    document.head.appendChild(el);
  });
  return _scriptLoadCache[url];
}

// Maldives mobile numbers are 7 digits, starting with 7 or 9 (landlines
// start with other digits and aren't valid here -- this app is
// specifically about reaching people on their mobile for cargo pickup).
function isValidMaldivesMobile(v){
  return /^[79]\d{6}$/.test(String(v||'').replace(/\D/g,''));
}
// Wires live inline validation onto a mobile <input> -- shows/hides a red
// error message right under the field as the person types or leaves it,
// and returns a checker function forms can call at submit time to block
// submission with the same message rather than silently failing later.
// extraCheck (optional) runs only once the format itself is valid, for
// checks like "this number is already registered" that need a lookup.
function wireMobileValidation(inputId, extraCheck){
  const input = document.getElementById(inputId);
  if(!input) return () => true;
  let errorEl = document.getElementById(inputId + '-error');
  if(!errorEl){
    errorEl = document.createElement('div');
    errorEl.id = inputId + '-error';
    errorEl.style.cssText = 'color:var(--red);font-size:calc(12px * var(--en-scale));margin-top:-8px;margin-bottom:8px;display:none;';
    input.insertAdjacentElement('afterend', errorEl);
  }
  const check = () => {
    const v = input.value.trim();
    if(!v){ errorEl.style.display = 'none'; return true; }
    if(!isValidMaldivesMobile(v)){
      errorEl.textContent = t('Invalid mobile number');
      errorEl.style.display = '';
      return false;
    }
    if(extraCheck){
      const extraMsg = extraCheck(v);
      if(extraMsg){
        errorEl.textContent = extraMsg;
        errorEl.style.display = '';
        return false;
      }
    }
    errorEl.style.display = 'none';
    return true;
  };
  input.addEventListener('blur', check);
  input.addEventListener('input', () => { if(errorEl.style.display !== 'none') check(); });
  return check;
}

function escapeHtml(s){ return String(s==null?'':s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

// The app is in English only. Texts still pass through t(), so that another
// language can be added in one place.
function t(s){ return s; }
// Dark theme is a Pro-only, per-boat display preference -- same persistence
// as the other settings of the boat.
function applyTheme(){
  document.documentElement.setAttribute('data-theme', state.darkTheme ? 'dark' : 'light');
  renderHeaderThemeToggle();
}
function setDarkTheme(on){
  state.darkTheme = !!on;
  applyTheme();
  if(authRole() === 'owner') withFreshSettings(s => { s.darkTheme = state.darkTheme; }).catch(e => console.error('Could not save theme preference', e));
  else savePhonePref('dark', state.darkTheme);
}
// Bare line-icon moon/sun -- no fill, no circle/backdrop behind either one,
// just the stroke, per how the header toggle button itself is styled
// (see .header-theme-toggle). Icon shown is always the theme that's
// *currently active* (moon while dark, sun while light); tapping it flips
// to the other, see wireHeaderThemeToggle().
const HEADER_THEME_MOON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.2A8.5 8.5 0 019.8 3.5a8.5 8.5 0 1010.7 10.7z"/></svg>`;
const HEADER_THEME_SUN_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.6M12 18.9v2.6M4.2 4.2l1.85 1.85M17.95 17.95l1.85 1.85M2.5 12h2.6M18.9 12h2.6M4.2 19.8l1.85-1.85M17.95 6.05l1.85-1.85"/></svg>`;
// Sits in the header now (see header-theme-toggle-btn), not inside
// Settings -- shown/hidden together with the settings gear button so it
// only ever appears for roles that actually have a Settings tab, since
// dark theme is a per-boat Owner/Manager preference. See renderTabs().
function renderHeaderThemeToggle(){
  const btn = document.getElementById('header-theme-toggle-btn');
  if(!btn) return;
  const pro = isProAccount();
  btn.innerHTML = state.darkTheme ? HEADER_THEME_MOON_SVG : HEADER_THEME_SUN_SVG;
  btn.style.opacity = pro ? '1' : '0.4';
  btn.title = pro ? (state.darkTheme ? 'Dark Mode \u2014 tap for Light Mode' : 'Light Mode \u2014 tap for Dark Mode') : 'Dark Mode is a Pro feature';
}
let _headerThemeToggleWired = false;
function wireHeaderThemeToggle(){
  if(_headerThemeToggleWired) return;
  _headerThemeToggleWired = true;
  const btn = document.getElementById('header-theme-toggle-btn');
  btn.addEventListener('click', () => {
    if(!isProAccount()){
      openProFeatureRequiredPopup(t('Dark mode and light mode switching is a Pro feature. Upgrade to Pro to change your theme.'));
      return;
    }
    // Flip the icon face-down, swap it once it's edge-on (so the change
    // itself is hidden inside the flip rather than popping instantly),
    // then flip back up the rest of the way with the new icon showing.
    btn.classList.add('flip');
    setTimeout(() => {
      setDarkTheme(!state.darkTheme);
      btn.classList.remove('flip');
    }, 175);
  });
}
// ---------------- Glass theme + font size (device-level Preferences) ----
// Unlike darkTheme (Pro-only, per-boat, server-persisted -- see setDarkTheme
// above), the glass look and the font-size step are plain local device
// preferences: free for every role, including the customer portal and the
// pre-login gate screens, so they're just read from/written to
// localStorage rather than the boat's Settings record.
const FONT_SCALE_KEY = 'seafare_font_scale';
const FONT_SCALE_STEPS = [
  { key:'small',  label:'Small',       value:0.88 },
  { key:'medium', label:'Medium',      value:1 },
  { key:'large',  label:'Large',       value:1.15 },
  { key:'xlarge', label:'Extra Large', value:1.3 },
];
function loadFontScalePref(){
  try{
    const step = FONT_SCALE_STEPS.find(s => s.key === localStorage.getItem(FONT_SCALE_KEY));
    return step ? step.value : 1;
  }catch(e){ return 1; }
}
function applyFontScale(value){
  state.fontScale = value;
  document.documentElement.style.setProperty('--font-scale', value);
}
function setFontScale(key){
  const step = FONT_SCALE_STEPS.find(s => s.key === key) || FONT_SCALE_STEPS[1];
  applyFontScale(step.value);
  try{ localStorage.setItem(FONT_SCALE_KEY, step.key); }catch(e){}
}
function currentFontScaleKey(){
  const step = FONT_SCALE_STEPS.find(s => Math.abs(s.value - (state.fontScale || 1)) < 0.001);
  return step ? step.key : 'medium';
}
// Small pill-style chip shared by every Light/Dark/Classic/Glass/font-size
// control in the Preferences popup -- plain inline styles rather than the
// app's .btn/.btn-ghost classes, since those assume a light .panel-style
// card background specifically, whereas this needs to look right sitting
// on the lighter (but textured/blurred) .custom-select-menu card instead.
function prefChipHtml(attr, value, label, active){
  return `<button type="button" class="pref-chip${active ? ' on' : ''}" aria-pressed="${!!active}" ${attr}="${value}">${label}</button>`;
}

/* ---------------- Hamburger app menu ---------------- */
// Opened from the single header-settings-btn (now a hamburger icon, see the
// header markup and renderTabs()) on every role. Surfaces what used to be
// three separate header items -- the role-pill (boat/role name + Log out)
// and the Settings shortcut -- plus the new Preferences entry, in one
// themed popup anchored under the button, reusing the same frosted-glass
// dropdown look as the app's other themed popups (.custom-select-menu).
function closeAppMenu(){
  document.getElementById('app-menu-overlay')?.remove();
  clearAnchoredDropdown();
}
function positionAppMenu(menu, btn){
  const r = btn.getBoundingClientRect();
  const vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const width = Math.min(260, vw - 16);
  menu.style.width = width + 'px';
  menu.style.right = 'auto';
  menu.style.left = Math.max(8, Math.min(r.right - width, vw - width - 8)) + 'px';
  menu.style.top = (r.bottom + 8) + 'px';
  menu.style.maxHeight = Math.max(160, vh - (r.bottom + 8) - 10) + 'px';
}
// Jumps straight to a specific Settings section (used by the Customers/
// Reports menu items, now that they're not tiles on the Settings page
// itself anymore -- see renderSettings). Setting the hash is what
// actually triggers navigation/render normally, but that only fires a
// hashchange event when the hash's value actually changes -- if someone's
// already sitting on Settings (hash is already "#settings") and taps
// Reports from the menu, assigning the same hash again would silently do
// nothing, so that case re-renders directly instead.
function navigateToSettingsSubtab(subtab){
  state.settingsTab = subtab;
  if((location.hash || '').replace('#','') === 'settings'){
    render();
  } else {
    location.hash = 'settings';
  }
}
function openAppMenu(){
  closeAppMenu();
  closePreferencesPopup();
  const btn = document.getElementById('header-settings-btn');
  if(!btn) return;
  const overlay = document.createElement('div');
  overlay.className = 'custom-select-overlay';
  overlay.id = 'app-menu-overlay';
  const menu = document.createElement('div');
  menu.className = 'custom-select-menu';
  overlay.appendChild(menu);
  document.body.appendChild(overlay);
  positionAppMenu(menu, btn);
  setAnchoredDropdown(menu, btn, positionAppMenu);
  overlay.addEventListener('mousedown', (e) => { if(e.target === overlay) closeAppMenu(); });

  const isInternal = state.entryMode === 'internal';
  let nameHtml = '';
  if(isInternal && getRoles()[state.role]){
    const roleText = getRoles()[state.role].name + (state.staffName ? ' \u00b7 ' + state.staffName : '');
    const boatName = _boatNameCache[CURRENT_BOAT_ID] || '';
    nameHtml = `<div class="custom-select-title" style="text-transform:none;letter-spacing:0;font-family:'Figtree',sans-serif;font-size:calc(13.5px * var(--en-scale));color:var(--ink-soft);padding:14px 18px 10px;">${escapeHtml([boatName, roleText].filter(Boolean).join(' \u00b7 '))}</div>`;
  }
  const items = [];
  items.push(`<button type="button" class="custom-select-option" data-menu-action="preferences"><span>${t('Text size and dark mode')}</span></button>`);
  if(isInternal){
    items.push(`<button type="button" class="custom-select-option" data-menu-action="tickets"><span>${t('Buy a speedboat ticket')}</span></button>`);
    items.push(`<button type="button" class="custom-select-option" data-menu-action="logout" style="color:var(--red);"><span>${t('Log out')}</span></button>`);
  }
  menu.innerHTML = nameHtml + items.join('');
  menu.querySelector('[data-menu-action="preferences"]')?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    closeAppMenu();
    openPreferencesPopup();
  });
  menu.querySelector('[data-menu-action="tickets"]')?.addEventListener('mousedown', (e) => { e.preventDefault(); closeAppMenu(); openTicketShop(); });
  menu.querySelector('[data-menu-action="logout"]')?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    closeAppMenu();
    logoutInternal();
  });
}

/* ---------------- Preferences popup (theme + font size) ---------------- */
// A centered themed modal rather than an anchored dropdown, since it holds
// several rows of controls -- opened from the app menu above, reachable
// from every role. Dark/Light stays the existing Pro-gated, per-boat
// setting (see setDarkTheme); Glass and Font Size are free, local, and
// apply immediately app-wide, including on the gate/login screens.
function closePreferencesPopup(){
  if(document.getElementById('preferences-popup-overlay')){ unlockBodyScroll(); }
  document.getElementById('preferences-popup-overlay')?.remove();
}
function openPreferencesPopup(){
  closePreferencesPopup();
  closeAppMenu();
  const overlay = document.createElement('div');
  overlay.className = 'custom-select-overlay';
  overlay.id = 'preferences-popup-overlay';
  overlay.style.display = 'flex';
  overlay.style.alignItems = 'center';
  overlay.style.justifyContent = 'center';
  overlay.style.padding = '16px';
  const menu = document.createElement('div');
  menu.className = 'custom-select-menu';
  menu.style.position = 'relative';
  menu.style.width = 'min(360px, 100%)';
  menu.style.maxHeight = '85vh';
  overlay.appendChild(menu);
  document.body.appendChild(overlay);
  lockBodyScroll();
  overlay.addEventListener('mousedown', (e) => { if(e.target === overlay) closePreferencesPopup(); });

  function draw(){
    const pro = isProAccount();
    const fsKey = currentFontScaleKey();
    menu.innerHTML = `
      <div class="custom-select-title" style="padding:16px 18px 2px;font-size:calc(13px * var(--en-scale));">${t('Text size and dark mode')}</div>
      <div style="padding:10px 18px 6px;">
        <div class="custom-select-title" style="padding:0 0 8px;opacity:${pro?1:0.5};">${pro ? 'Theme' : 'Theme \u2014 Pro feature'}</div>
        <div style="display:flex;gap:8px;margin-bottom:18px;opacity:${pro?1:0.5};">
          ${prefChipHtml('data-pref-dark', '0', t('Light'), !state.darkTheme)}
          ${prefChipHtml('data-pref-dark', '1', t('Dark'), !!state.darkTheme)}
        </div>
        <div class="custom-select-title" style="padding:0 0 8px;">${t('Text size')}</div>
        <div style="display:flex;gap:6px;margin-bottom:4px;">
          ${FONT_SCALE_STEPS.map(s => prefChipHtml('data-pref-font', s.key, s.label, fsKey === s.key)).join('')}
        </div>
      </div>
      <button type="button" id="preferences-close-btn" style="margin:6px 18px 18px;width:calc(100% - 36px);background:var(--paper-dark);color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:12px;cursor:pointer;font-family:'Figtree',sans-serif;font-size:calc(12px * var(--en-scale));">${t('Close')}</button>
    `;
    menu.querySelectorAll('[data-pref-dark]').forEach(b => b.addEventListener('click', () => {
      if(!isProAccount()){
        closePreferencesPopup();
        openProFeatureRequiredPopup(t('Dark mode and light mode switching is a Pro feature. Upgrade to Pro to change your theme.'));
        return;
      }
      setDarkTheme(b.getAttribute('data-pref-dark') === '1');
      draw();
    }));
    menu.querySelectorAll('[data-pref-font]').forEach(b => b.addEventListener('click', () => {
      setFontScale(b.getAttribute('data-pref-font'));
      draw();
    }));
    document.getElementById('preferences-close-btn').addEventListener('click', closePreferencesPopup);
  }
  draw();
}

// Super Admin console's own hamburger menu -- same anchored-dropdown
// pattern as openAppMenu() above, just wired to the admin console's own
// Settings popup and logout logic instead of the main app's.
function closeAdminMenu(){
  document.getElementById('admin-menu-overlay')?.remove();
  clearAnchoredDropdown();
}
function openAdminMenu(btn){
  closeAdminMenu();
  const overlay = document.createElement('div');
  overlay.className = 'custom-select-overlay';
  overlay.id = 'admin-menu-overlay';
  const menu = document.createElement('div');
  menu.className = 'custom-select-menu';
  overlay.appendChild(menu);
  document.body.appendChild(overlay);
  positionAppMenu(menu, btn);
  setAnchoredDropdown(menu, btn, positionAppMenu);
  overlay.addEventListener('mousedown', (e) => { if(e.target === overlay) closeAdminMenu(); });
  menu.innerHTML = `
    <button type="button" class="custom-select-option" data-admin-menu-action="settings"><span>${t('Settings')}</span></button>
    <button type="button" class="custom-select-option" data-admin-menu-action="logout" style="color:var(--red);"><span>${t('Log out')}</span></button>
  `;
  menu.querySelector('[data-admin-menu-action="settings"]').addEventListener('mousedown', (e) => {
    e.preventDefault();
    closeAdminMenu();
    openAdminSettingsPopup();
  });
  menu.querySelector('[data-admin-menu-action="logout"]').addEventListener('mousedown', (e) => {
    e.preventDefault();
    closeAdminMenu();
    signOut('admin');
    state.adminAuthed = false; state.adminUsername=''; state.adminOrgs=null; state.adminRequests=null; state.adminOrgDetailId=null; state.adminBlockedNumbers=null; state.adminPushSubscribed=null;
    clearAdminSession();
    stopAdminNotificationPolling();
    renderAdmin();
  });
}

// Handful of top-level elements (page <title>, header logo/brand) sit in
// the static HTML shell outside any JS template literal, so they can't
// use ${t(...)} inline -- this keeps them in sync on load and on toggle.
function applyStaticTranslations(){
  document.title = t('seePlan');
  const brandMark = document.getElementById('brand-logo-btn');
  if(brandMark) brandMark.title = t('Refresh');
  const h1 = document.querySelector('header.app-head h1');
  if(h1){
    const name = t('seePlan');
    // Belt-and-suspenders against this ever wrapping onto two lines --
    // set directly as an inline style, which no external stylesheet rule
    // can override, on top of the equivalent CSS rule on .brand h1.
    h1.style.whiteSpace = 'nowrap';
    h1.style.flexShrink = '0';
    h1.textContent = name;
  }
}
// Sets the icon name shown when someone taps "Add to Home Screen" (and,
// on Android/Chrome, the icon image too) based on which kind of link
// they're actually on -- owner, staff, manager, Super Admin, or a
// customer's tracking link. Called as early as possible (right where the
// hash first gets parsed in init(), and again on every in-app hash
// change) so both are already correct by the time someone taps "Add to
// Home Screen", whenever that happens to be.
//   iOS Safari/Chrome: reads apple-mobile-web-app-title + apple-touch-icon
//   from the live DOM at add-time -- no manifest.json involved at all.
//   Android/Chrome: reads whichever manifest.json is currently linked
//   for the name, short_name, and icons.
function applyHomeScreenBranding(rawHash){
  rawHash = (rawHash != null) ? rawHash : pageHash();
  let suffix = '';
  let manifestFile = 'manifest.json';
  if(rawHash === 'admin' || rawHash.startsWith('admin/')){
    suffix = 'Super Admin'; manifestFile = 'manifest-admin.json';
  } else if(rawHash === OWNER_HASH || rawHash.startsWith(OWNER_HASH + '/')){
    suffix = 'Owner'; manifestFile = 'manifest-owner.json';
  } else if(rawHash === INTERNAL_HASH || rawHash.startsWith(INTERNAL_HASH + '/')){
    suffix = 'Staff'; manifestFile = 'manifest-staff.json';
  } else if(rawHash === MANAGER_HASH || rawHash.startsWith(MANAGER_HASH + '/')){
    suffix = 'Manager'; manifestFile = 'manifest-manager.json';
  } else if(sideOf(rawHash) === 'customer'){
    suffix = 'Customer'; manifestFile = 'manifest-customer.json';
  }
  const label = suffix ? `seePlan ${suffix}` : 'seePlan';
  const titleMeta = document.querySelector('meta[name="apple-mobile-web-app-title"]');
  if(titleMeta) titleMeta.setAttribute('content', label);
  const manifestLink = document.getElementById('webapp-manifest-link');
  if(manifestLink) manifestLink.setAttribute('href', '/' + manifestFile);
}
function isFirstDaySinceSignup(){
  const createdAt = state.settings && state.settings.boatCreatedAt;
  if(!createdAt) return false;
  const created = new Date(createdAt);
  const now = new Date();
  return created.getFullYear() === now.getFullYear() &&
         created.getMonth() === now.getMonth() &&
         created.getDate() === now.getDate();
}
// Shows/hides the small "PRO" badge on the header's app name -- called
// from render() (so it's current on every tab switch and on the settings
// refresh polling picks up mid-session) and only actually visible once
// someone's signed into a boat (isProAccount() itself is meaningless
// pre-login, since state.settings belongs to whichever boat is loaded).
function updateHeaderProBadge(){
  const badge = document.getElementById('pro-badge');
  const cornerBadge = document.getElementById('pro-badge-corner');
  if(!badge || !cornerBadge) return;
  const show = PRO_ON && INTERNAL_ROLES.includes(state.role) && isProAccount();
  badge.style.display = show ? '' : 'none';
  cornerBadge.style.display = show ? '' : 'none';
}


// Every full-screen popup (invoice, off-island delivery, load-items form)
// used to leave window.scrollY wherever the on-screen keyboard happened to
// push it while an input inside was focused. Since these are position:fixed
// overlays, the page underneath was still free to scroll/shift during that
// -- so once the popup closed, the app was left sitting a bit higher up
// than where it started. Locking the body in place while any of these are
// open (and explicitly restoring the original scroll position on close)
// fixes it for all of them at once. Counter-based so nested open/close
// calls (e.g. a popup re-opening itself) can't leave it stuck locked.
let _scrollLockCount = 0;
let _scrollLockY = 0;
// When iOS/Safari autofills a saved username+password pair (tapping the
// QuickType suggestion bar, or Face/Touch ID confirming a passkey), the
// field stays focused with the keyboard still up -- same as if the person
// had typed it themselves. Autofill injects the whole value in one shot,
// though, while normal typing changes the value by roughly one character
// per keystroke; using that difference lets us tell the two apart and
// dismiss the keyboard automatically only for the autofill case.
function autoBlurOnAutofill(input){
  if(!input) return;
  let prevLength = input.value.length;
  input.addEventListener('input', () => {
    const newLength = input.value.length;
    const delta = newLength - prevLength;
    prevLength = newLength;
    if(delta > 1){
      setTimeout(() => { if(document.activeElement === input) input.blur(); }, 60);
    }
  });
}

// On the phone-width fixed app-shell (see the ≤900px media query: .shell
// itself is position:fixed;inset:0 and html/body already get
// overflow:hidden), the page behind a dropdown/modal can't scroll in the
// first place -- there's nothing here for the iOS "lock body scroll by
// pinning it to position:fixed" trick to actually prevent. Applying that
// trick anyway was the cause of the bottom tab bar visibly jumping
// upward every time a dropdown (like the header hamburger menu) opened:
// toggling `body{position:fixed}` on top of an already-fixed, already
// non-scrolling shell forces a reflow that can make mobile Safari
// briefly re-show/hide its own URL bar, which changes the visual
// viewport height the fixed bottom nav sits against -- reads as the tab
// bar "coming up" over whatever just opened. Below 900px this now just
// tracks the lock count for balance and skips touching body's position
// entirely; the desktop/tablet layout (where .shell scrolls normally and
// this lock is actually needed to stop the page behind a modal from
// scrolling) is untouched.
function isMobileAppShell(){
  return window.matchMedia('(max-width:900px)').matches;
}
function lockBodyScroll(){
  if(_scrollLockCount === 0 && !isMobileAppShell()){
    _scrollLockY = window.scrollY || window.pageYOffset || 0;
    document.body.style.position = 'fixed';
    document.body.style.top = `-${_scrollLockY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
  }
  _scrollLockCount++;
}
function unlockBodyScroll(){
  if(_scrollLockCount <= 0) return;
  _scrollLockCount--;
  if(_scrollLockCount === 0 && document.body.style.position === 'fixed'){
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.width = '';
    window.scrollTo(0, _scrollLockY);
  }
}

// The most recent thing that happened to a shipment -- created, loaded,
// departed, delivered, or paid -- whichever is latest. Used to sort the
// Dashboard so anything just touched jumps back to the top, not just
// brand-new check-ins.
function lastActivityTime(s){
  const times = [s.createdAt, s.loadedAt, s.inTransitAt, s.deliveredAt, s.paidAt]
    .filter(Boolean).map(t => new Date(t).getTime()).filter(n => !isNaN(n));
  return times.length ? Math.max(...times) : 0;
}

// Used to auto-fill the receiver fields from whoever this sender last sent
// cargo to -- looked up by mobile number (the reliable unique identifier),
// most recent shipment first.
// Staff look through the boat's cargo; a customer only through what was
// sent from this phone.
const MY_RECEIVERS_KEY = 'cfl_my_receivers_v1';
function myReceivers(){ try{ return JSON.parse(localStorage.getItem(MY_RECEIVERS_KEY)) || []; }catch(e){ return []; } }
function rememberReceiver(s){
  const list = [{ mobile: s.mobile, island: s.island, receiverName: s.receiverName, receiverMobile: s.receiverMobile, createdAt: new Date().toISOString() }]
    .concat(myReceivers().filter(r => !(r.mobile === s.mobile && r.island === s.island && r.receiverMobile === s.receiverMobile)));
  try{ localStorage.setItem(MY_RECEIVERS_KEY, JSON.stringify(list.slice(0, 40))); }catch(e){}
}
function pastCargo(){ return state.entryMode === 'customer' ? myReceivers() : (state.shipments || []); }
function findLatestShipmentBySenderMobile(mobile, island){
  if(!mobile) return null;
  let matches = pastCargo().filter(s => s.mobile === mobile && s.receiverName);
  if(island) matches = matches.filter(s => s.island === island);
  if(!matches.length) return null;
  return matches.sort((a,b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
}
// Re-runs the receiver auto-fill for whichever destination island is
// currently selected (dropdown or free-text "Other"), so switching the
// destination picks the sender's most recent receiver for THAT island
// specifically. Only overwrites fields that are empty or were themselves
// auto-filled -- never something the person actually typed in by hand.
function runReceiverAutofillForIsland(senderMobileId, islandSelectId, islandOtherId, rnameId, rmobileId){
  const rname = document.getElementById(rnameId);
  const rmobile = document.getElementById(rmobileId);
  if(!rname || !rmobile) return;
  if((rname.value.trim() || rmobile.value.trim()) && rname.dataset.autofilled !== '1') return;
  const senderMobile = (document.getElementById(senderMobileId)?.value || '').trim();
  const islandSelect = document.getElementById(islandSelectId);
  const islandOther = document.getElementById(islandOtherId);
  let island = '';
  if(islandSelect && islandSelect.value && islandSelect.value !== '__other') island = islandSelect.value;
  else if(islandOther) island = islandOther.value.trim();
  if(!senderMobile || !island) return;
  const last = findLatestShipmentBySenderMobile(senderMobile, island);
  if(last){
    rname.value = last.receiverName || ''; rmobile.value = last.receiverMobile || ''; rname.dataset.autofilled = '1';
  } else {
    rname.value = ''; rmobile.value = ''; rname.dataset.autofilled = '0';
  }
}
// Every distinct receiver this sender has sent to before, most recent first
// -- used for the "type a name, pick from past receivers" suggestions.
function getSenderReceiverHistory(mobile){
  if(!mobile) return [];
  const seen = new Map();
  pastCargo().filter(s => s.mobile === mobile && s.receiverName)
    .sort((a,b) => new Date(b.createdAt) - new Date(a.createdAt))
    .forEach(s => {
      const key = (s.receiverMobile || '') + '|' + s.receiverName;
      if(!seen.has(key)) seen.set(key, { name: s.receiverName, mobile: s.receiverMobile || '' });
    });
  return Array.from(seen.values());
}
// Wires up two things on a receiver-name field: (1) tapping an auto-filled
// value clears both receiver fields so it's obvious you can type a fresh
// one, and (2) as you type, past receivers for this same sender that match
// show up as tappable suggestions.
function wireReceiverAutofill(senderMobileInputId, rnameId, rmobileId, suggestionsId){
  const rname = document.getElementById(rnameId);
  const rmobile = document.getElementById(rmobileId);
  const suggestionsEl = document.getElementById(suggestionsId);
  if(!rname || !rmobile || !suggestionsEl) return;

  rname.addEventListener('focus', () => {
    if(rname.value.trim() || rmobile.value.trim()){
      rname.value = ''; rmobile.value = ''; rname.dataset.autofilled = '0';
    }
  }, { once: false });
  rname.addEventListener('input', () => {
    rname.dataset.autofilled = '0';
    const senderMobile = (document.getElementById(senderMobileInputId).value||'').trim();
    const q = rname.value.trim().toLowerCase();
    if(!q || !senderMobile){ suggestionsEl.innerHTML = ''; return; }
    const history = getSenderReceiverHistory(senderMobile).filter(h => h.name.toLowerCase().includes(q));
    if(!history.length){ suggestionsEl.innerHTML = ''; return; }
    suggestionsEl.innerHTML = `
      <div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;">
        ${history.map((h,i) => `<button type="button" class="item-result-row" data-pick-idx="${i}" style="width:100%;text-align:left;padding:8px 12px;">${escapeHtml(h.name)} \u2014 ${escapeHtml(h.mobile)}</button>`).join('')}
      </div>
    `;
    suggestionsEl.querySelectorAll('[data-pick-idx]').forEach(b => b.addEventListener('click', () => {
      const h = history[parseInt(b.dataset.pickIdx,10)];
      rname.value = h.name; rmobile.value = h.mobile; rname.dataset.autofilled = '0';
      suggestionsEl.innerHTML = '';
    }));
  });
  rname.addEventListener('blur', () => {
    setTimeout(() => { suggestionsEl.innerHTML = ''; }, 150); // let a suggestion click register first
  });
}

// Long links (Viber invites, tracking URLs, etc) render as ~1.5 lines with
// a "..." tail; tapping toggles the full text. Full text is kept in this
// map (not a data-attribute) to avoid any HTML-escaping edge cases.
const _truncateLinkText = {};
function renderTruncatableLink(id, text, maxLen){
  maxLen = maxLen || 60;
  if(!text) return '\u2014';
  if(text.length <= maxLen) return escapeHtml(text);
  _truncateLinkText[id] = text;
  return `<span class="truncate-link" id="${id}" data-expanded="0">${escapeHtml(text.slice(0, maxLen))}<span class="truncate-dots">\u2026</span></span>`;
}
function wireTruncatableLinks(ids){
  ids.forEach(id => {
    const el = document.getElementById(id);
    if(!el || !_truncateLinkText[id]) return;
    el.addEventListener('click', () => {
      const full = _truncateLinkText[id];
      if(el.dataset.expanded === '1'){
        el.dataset.expanded = '0';
        el.innerHTML = `${escapeHtml(full.slice(0, 60))}<span class="truncate-dots">\u2026</span>`;
      } else {
        el.dataset.expanded = '1';
        el.textContent = full;
      }
    });
  });
}

// Slugifies the LAST word of a name -- e.g. "Ahmed Bassam" -> "bassam" --
// since usernames are now built from the person's last name rather than
// their first name (too many staff/managers across boats share common
// Maldivian first names, which caused collisions/confusion; a last name
// paired with the person's own mobile number is far more likely to be
// unique on its own, and the mobile number tiebreaker below still covers
// the rest).
function slugify(s){
  const parts = String(s||'').toLowerCase().trim().split(/\s+/).filter(Boolean);
  return (parts.length ? parts[parts.length - 1] : '').replace(/[^a-z0-9]/g, '') || 'user';
}
let _boatNameCache = {};
async function getCurrentBoatName(){
  if(_boatNameCache[CURRENT_BOAT_ID]) return _boatNameCache[CURRENT_BOAT_ID];
  try{
    const res = await fetch(`${API_BASE}/api/boats/${CURRENT_BOAT_ID}/name`);
    if(res.ok){
      const data = await res.json();
      _boatNameCache[CURRENT_BOAT_ID] = data.name || 'boat';
      return _boatNameCache[CURRENT_BOAT_ID];
    }
  }catch(e){ console.error('getCurrentBoatName failed', e); }
  return 'boat';
}
// Username = <last name>-<mobile number>, e.g. "bassam-7712345" -- not
// first name, and not tied to the boat name (a boat can have many staff
// with otherwise-identical first names, but each has their own mobile
// number). Falls back to a numbered suffix in the rare case the same
// last name + mobile combination already exists (e.g. a family member
// added twice, or a placeholder/missing mobile shared across entries).
function generateStaffUsername(fullName, mobile, existingUsernames){
  const lastName = slugify(fullName);
  const digits = String(mobile||'').replace(/\D/g,'') || 'nomobile';
  const base = `${lastName}-${digits}`;
  if(!existingUsernames || !existingUsernames.includes(base)) return base;
  let n = 2;
  while(existingUsernames.includes(`${base}${n}`)) n++;
  return `${base}${n}`;
}
function telLink(num){ return num ? `<a class="party-phone" href="tel:${escapeHtml(String(num).replace(/[^\d+]/g,''))}">${escapeHtml(num)}</a>` : ''; }

function startOfWeek(){ const d = new Date(); const day = d.getDay(); const diff = d.getDate() - day + (day===0?-6:1); const s = new Date(d.setDate(diff)); s.setHours(0,0,0,0); return s; }
function startOfToday(){ const d = new Date(); d.setHours(0,0,0,0); return d; }
function baseUrl(){ return location.origin + '/'; }

// Keeps Owner/Staff/Manager signed in across a page refresh. Without this,
// reloading while on any tab (which changes the URL hash away from
// #owner/#staff/#manager to e.g. #dashboard) has no way to know a session
// was active, and falls back to the public customer view. localStorage
// survives reloads; sessionStorage would also work but wouldn't survive
// closing the tab, which is worse UX for something like a staff member's
// phone left logged in.
//
// Each internal role gets its own storage key -- Owner, Staff, and Manager
// sessions never share one slot, so logging in as one role can never
// overwrite or silently resume as another. This matters on a boat where
// the owner sometimes uses the same device as staff: previously, opening
// the staff link (#staff/<boatId>) while an owner session for that same
// boat was saved would resume as Owner instead of showing the staff PIN
// gate -- the URL you actually opened was being ignored in favor of
// whatever role happened to be saved. Each hash now only ever checks its
// own role's session.
const SESSION_KEYS = { owner: 'cfl_session_owner_v1', staff: 'cfl_session_staff_v1', manager: 'cfl_session_manager_v1' };
// Used only to disambiguate a refresh on a hash that doesn't itself name a
// role (e.g. #dashboard, #settings) -- direct role links/hashes never
// consult this, they always check their own role's session only.
const LAST_ACTIVE_ROLE_KEY = 'cfl_last_active_role_v1';
// boatId null means signed in as an owner with no boat open (My boats).
function saveSession(role, staffName, boatId, token){
  if(token) _tokens[role] = token;
  try{
    localStorage.setItem(SESSION_KEYS[role], JSON.stringify({ role, staffName, boatId, token: _tokens[role] }));
    localStorage.setItem(LAST_ACTIVE_ROLE_KEY, role);
  }catch(e){ /* localStorage unavailable (private mode etc) -- session just won't persist */ }
}
// forRole is required -- there is no "just give me whatever's saved"
// lookup anymore, since that's exactly the cross-role bleed this was
// changed to prevent. Pass the specific role the current hash implies.
function loadSession(forRole){
  const saved = readSavedSession(forRole);
  return saved && saved.token ? saved : null;
}
function readSavedSession(role){
  try{ return JSON.parse(localStorage.getItem(SESSION_KEYS[role])) || null; }catch(e){ return null; }
}
// Picks a saved sign-in back up. A manager or staff session belongs to one
// boat; an owner's works for any of their boats.
function resumeSession(role, boatId){
  const saved = loadSession(role);
  if(!saved || (role !== 'owner' && boatId && saved.boatId !== boatId)) return false;
  _tokens[role] = saved.token;
  state.gateRole = role;
  CURRENT_BOAT_ID = boatId || saved.boatId || null;
  if(role === 'owner'){ state.orgAuthed = true; }
  if(CURRENT_BOAT_ID) resumeSessionState(role, saved.staffName || null);
  else { state.entryMode = 'org'; state.role = null; }
  return true;
}
function gateHash(role, boatId){ return role === 'owner' ? 'org' : `${role === 'manager' ? MANAGER_HASH : INTERNAL_HASH}/${boatId}`; }
// The server says this session is over (signed out elsewhere, new PIN,
// removed, or 60 quiet days). Starting the page again also clears
// everything that was loaded with it.
const NOTICE_KEY = 'cfl_notice_v1';
function onSignedOut(role){
  if(role === 'customer'){ customerSignedOut(); return; }
  delete _tokens[role];
  if(role === 'admin'){
    state.adminAuthed = false; clearAdminSession(); stopAdminNotificationPolling();
    state.adminError = 'Session expired. Log in again.';
    renderAdmin();
    return;
  }
  clearSession(role);
  try{ sessionStorage.setItem(NOTICE_KEY, '1'); }catch(e){}
  history.replaceState(null, '', '#' + gateHash(role, CURRENT_BOAT_ID));
  location.reload();
}
function onSuspended(info){
  if(state.suspended) return;
  state.suspended = info;
  if(state.entryMode === 'org') renderOrgArea(); else render();
}
// Signs this phone out, on the server as well.
function signOut(role){
  const token = _tokens[role];
  if(role === 'staff') try{ localStorage.removeItem(STAFF_MOBILE); }catch(e){}
  if(token) fetch(`${API_BASE}/api/logout`, { method:'POST', keepalive:true, headers:{ Authorization:`Bearer ${token}` } }).catch(e => console.error('sign-out failed', e));
  delete _tokens[role];
  if(role === 'admin'){ clearAdminSession(); return; }
  clearSession(role);
  window.forgetFleet?.();
  Object.assign(state, { shipments: [], trips: [], rates: [], settings: Object.assign({}, DEFAULT_SETTINGS), orgAuthed: false, orgData: null, orgBoats: null });
  _loadedFor = null;
}
function signInError(data){
  if(data.ok) return t('The app is being updated. Try again in a few minutes.'); // right PIN, but the server is older than this page
  if(data.waitSeconds) return tf('Too many wrong tries. Try again in {n} min.', { n: Math.ceil(data.waitSeconds / 60) });
  return t(data.error || 'Incorrect PIN. Try again.');
}
const PHONE_PREF_KEY = 'cfl_phone_prefs_v1';
function phonePrefs(){ try{ return JSON.parse(localStorage.getItem(PHONE_PREF_KEY)) || {}; }catch(e){ return {}; } }
function savePhonePref(name, value){ try{ localStorage.setItem(PHONE_PREF_KEY, JSON.stringify(Object.assign(phonePrefs(), { [name]: value }))); }catch(e){} }
function loadLastActiveRole(){
  try{ return localStorage.getItem(LAST_ACTIVE_ROLE_KEY); }catch(e){ return null; }
}
// With no argument, clears every internal role's session (used at logout
// when we want a full, unambiguous sign-out) -- but callers switching
// boats on one specific role's link (see handleHash) pass that role so
// only that one session is invalidated, leaving any other role's saved
// session for a different boat untouched.
function clearSession(forRole){
  const keys = forRole ? [SESSION_KEYS[forRole]] : Object.values(SESSION_KEYS);
  keys.forEach(k => { if(k){ try{ localStorage.removeItem(k); }catch(e){} } });
  try{ localStorage.removeItem(LAST_ACTIVE_ROLE_KEY); }catch(e){}
}

const ADMIN_SESSION_KEY = 'cfl_admin_session_v1';
function saveAdminSession(token){
  _tokens.admin = token;
  try{ localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify({ token })); }
  catch(e){ /* localStorage unavailable -- session just won't persist */ }
}
function loadAdminSession(){
  try{
    const saved = JSON.parse(localStorage.getItem(ADMIN_SESSION_KEY));
    if(saved && saved.token) return saved;
    localStorage.removeItem(ADMIN_SESSION_KEY); // older versions kept a password here
  }catch(e){}
  return null;
}
function clearAdminSession(){
  try{ localStorage.removeItem(ADMIN_SESSION_KEY); }catch(e){}
}

/* ---------------- Status flow ---------------- */
const STATUS_STEPS = ['pending','loaded','in_transit','delivered'];
const STATUS_LABELS = { pending:'Submitted', loaded:'Loaded', in_transit:'In Transit', delivered:'Delivered' };
function invoiceId(){
  const d = new Date();
  const ymd = d.getFullYear() + String(d.getMonth()+1).padStart(2,'0') + String(d.getDate()).padStart(2,'0');
  const rand = Math.random().toString(36).slice(2,6).toUpperCase();
  return `INV-${ymd}-${rand}`;
}

function buildInvoiceImageNode(s){
  // Always in English, regardless of the app's current language -- this
  // is what actually gets shared with the customer, and should stay
  // consistent no matter what language the owner/staff has the app set to.
  const boatName = _boatNameCache[CURRENT_BOAT_ID] || 'seePlan';
  const node = document.createElement('div');
  node.id = 'invoice-share-image-node';
  node.style.cssText = 'position:fixed;left:-9999px;top:0;width:380px;background:#ffffff;font-family:Figtree,sans-serif;color:#16283A;padding:24px;';
  node.innerHTML = `
    <div style="text-align:center;margin-bottom:18px;">
      <div style="font-family:'Figtree',sans-serif;font-size:calc(18px * var(--en-scale));font-weight:500;color:#08645F;">${escapeHtml(boatName)}</div>
      <div style="font-size:calc(12px * var(--en-scale));color:#8A8A8A;">Invoice</div>
    </div>
    <div style="border-top:2px solid #2FD1C5;padding-top:14px;font-size:calc(13px * var(--en-scale));line-height:1.7;">
      <div style="font-family:'Figtree',sans-serif;font-weight:500;font-size:calc(15px * var(--en-scale));color:#08645F;">${escapeHtml(s.invoiceId || s.id)}</div>
      <div>Tracking: ${escapeHtml(s.id)}</div>
      <div style="margin-top:8px;"><strong>Sender:</strong> ${escapeHtml(s.name)} \u00b7 ${escapeHtml(s.mobile)}</div>
      ${s.receiverName ? `<div><strong>Receiver:</strong> ${escapeHtml(s.receiverName)} \u00b7 ${escapeHtml(s.receiverMobile||'')}</div>` : ''}
      <div><strong>To:</strong> ${escapeHtml(s.island)}</div>
    </div>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:calc(13px * var(--en-scale));">
      <thead>
        <tr style="border-bottom:1.5px solid #CFE3F5;">
          <th style="text-align:left;padding:6px 0;">Item</th>
          <th style="text-align:right;">Qty</th>
          <th style="text-align:right;">Rate</th>
          <th style="text-align:right;">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${(s.items||[]).map(i => `
          <tr style="border-bottom:1px solid #E1EEFB;">
            <td style="padding:6px 0;">${escapeHtml(i.name)}</td>
            <td style="text-align:right;">${escapeHtml(i.qty)}</td>
            <td style="text-align:right;">${fmtMoney(i.price)}</td>
            <td style="text-align:right;">${fmtMoney(i.qty*i.price)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    <div style="display:flex;justify-content:space-between;align-items:center;border-top:2px solid #2FD1C5;padding-top:10px;">
      <span style="font-family:'Figtree',sans-serif;font-size:calc(15px * var(--en-scale));">Total Due</span>
      <span style="font-family:'Figtree',sans-serif;font-weight:500;font-size:calc(18px * var(--en-scale));">${fmtMoney(s.total)}</span>
    </div>
    <div style="margin-top:10px;font-size:calc(12px * var(--en-scale));font-weight:500;color:${s.paid ? '#15803D' : '#C62828'};">${s.paid ? 'PAID' : 'UNPAID'}</div>
    ${(!s.paid && (state.settings.bankAccountName || state.settings.bankAccountNumber)) ? `
      <div style="margin-top:16px;border-top:1px dashed #CFE3F5;padding-top:12px;font-size:calc(12px * var(--en-scale));">
        <div style="color:#8A8A8A;font-size:calc(11.5px * var(--en-scale));margin-bottom:4px;">Pay by bank transfer to</div>
        ${state.settings.bankAccountName ? `<div style="font-weight:500;">${escapeHtml(state.settings.bankAccountName)}</div>` : ''}
        ${state.settings.bankAccountNumber ? `<div style="font-family:'Figtree',sans-serif;">${escapeHtml(state.settings.bankAccountNumber)}</div>` : ''}
      </div>
    ` : ''}
    <div style="margin-top:20px;text-align:center;font-size:calc(11.5px * var(--en-scale));color:#B8C4CE;">seePlan by viyafaari.app</div>
  `;
  document.body.appendChild(node);
  return node;
}

// Invoice popup -- opens right over whatever screen you're on (no
// navigation), with a fast pop-in animation. Tapping outside closes it and
// leaves you exactly where you were.
function openInvoicePopup(shipmentId){
  const s = state.shipments.find(x => x.id === shipmentId);
  if(!s) return;
  closeInvoicePopup();
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'invoice-popup-overlay';
  overlay.dataset.shipmentId = shipmentId;
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" id="invoice-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:440px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      ${renderInvoicePopupContent(s)}
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeInvoicePopup(); });
  document.body.appendChild(overlay);
  wireInvoicePopupButtons(shipmentId);
  // Swipe the invoice card down (from the top of its scroll) to close it,
  // same as tapping outside or its own close mark.
  enableDragToDismiss(document.getElementById('invoice-popup-panel'), overlay, closeInvoicePopup);
}

// Wires up every button inside the invoice popup's current content --
// pulled out of openInvoicePopup so it can be re-run after refreshing the
// popup's content in place (e.g. right after collecting payment, so it
// flips from Unpaid to Paid without having to close and reopen it).
function wireInvoicePopupButtons(shipmentId){
  const s = state.shipments.find(x => x.id === shipmentId);
  if(!s) return;
  document.getElementById('invoice-popup-close-btn').addEventListener('click', closeInvoicePopup);
  document.querySelectorAll('#invoice-popup-overlay [data-copy-number]').forEach(el => el.addEventListener('click', async (e) => {
    e.stopPropagation();
    const number = el.dataset.copyNumber;
    if(!number) return;
    const original = el.textContent;
    try{
      await navigator.clipboard.writeText(number);
      el.textContent = t('Copied!');
    }catch(err){
      el.textContent = t('Could not copy');
    }
    setTimeout(() => { el.textContent = original; }, 1200);
  }));

  const markDeliveredBtn = document.getElementById('invoice-popup-mark-delivered-btn');
  if(markDeliveredBtn) markDeliveredBtn.addEventListener('click', async () => {
    markDeliveredBtn.disabled = true; markDeliveredBtn.textContent = t('Marking\u2026');
    await withFreshShipments(list => {
      const t = list.find(x => x.id === shipmentId);
      if(t){ t.status = 'delivered'; t.deliveredAt = new Date().toISOString(); }
    });
    syncShipmentToSheet(state.shipments.find(x => x.id === shipmentId));
    navigateToTabAfterPopup('shipments');
  });

  const keepUndeliveredBtn = document.getElementById('invoice-popup-keep-undelivered-btn');
  if(keepUndeliveredBtn) keepUndeliveredBtn.addEventListener('click', () => {
    document.getElementById('invoice-popup-undelivered-banner')?.remove();
  });

  const markUndeliveredBtn = document.getElementById('invoice-popup-mark-undelivered-btn');
  if(markUndeliveredBtn) markUndeliveredBtn.addEventListener('click', async () => {
    if(!await themedConfirm(t('Mark this shipment as not yet delivered? Use this if it was marked delivered by mistake.'))) return;
    markUndeliveredBtn.disabled = true; markUndeliveredBtn.textContent = t('Undoing\u2026');
    await withFreshShipments(list => {
      const t = list.find(x => x.id === shipmentId);
      // Back to 'loaded' (not 'in_transit') -- delivery is always the last
      // step regardless of which state came right before it, and 'loaded'
      // is the safe, always-valid predecessor. Clearing deliveredAt also
      // cancels the 3-hour photo cleanup timer for this shipment, since
      // it's no longer actually delivered.
      if(t){ t.status = 'loaded'; t.deliveredAt = null; t.deliveredIsland = null; t.actualReceiverName = null; }
    });
    syncShipmentToSheet(state.shipments.find(x => x.id === shipmentId));
    refreshInvoicePopupInPlace(shipmentId);
    refreshAfterCashPopup();
  });

  const markUnpaidBtn = document.getElementById('invoice-popup-mark-unpaid-btn');
  if(markUnpaidBtn) markUnpaidBtn.addEventListener('click', async () => {
    if(!await themedConfirm(t('Mark this invoice as unpaid? Use this if a payment was collected by mistake or needs correcting.'))) return;
    markUnpaidBtn.disabled = true; markUnpaidBtn.textContent = t('Undoing\u2026');
    await withFreshShipments(list => {
      const t = list.find(x => x.id === shipmentId);
      if(t){ t.paid = false; t.paymentMethod = null; t.paidAt = null; }
    });
    syncShipmentToSheet(state.shipments.find(x => x.id === shipmentId));
    refreshInvoicePopupInPlace(shipmentId);
    refreshAfterCashPopup();
  });

  const cashBtn = document.getElementById('invoice-popup-cash-btn');
  if(cashBtn) cashBtn.addEventListener('click', () => openCashPopup(shipmentId));

  const transferBtn = document.getElementById('invoice-popup-transfer-btn');
  if(transferBtn) transferBtn.addEventListener('click', async () => {
    transferBtn.disabled = true; transferBtn.textContent = t('Confirming\u2026');
    await withFreshShipments(list => {
      const t = list.find(x => x.id === shipmentId);
      if(t){ t.paid = true; t.paymentMethod = 'transfer'; t.paidAt = new Date().toISOString(); }
    });
    state.expandedShipmentIds.delete(shipmentId);
    syncShipmentToSheet(state.shipments.find(x => x.id === shipmentId));
    refreshAfterCashPopup();
    maybePromptMarkDeliveredAfterPayment(shipmentId);
  });

  // Start building the shareable image the moment the popup opens, in the
  // background -- iOS requires navigator.share() to be called synchronously
  // inside the actual tap, with nothing awaited first. By the time "Share
  // Invoice" is tapped, the file is (usually) already sitting ready to go.
  let shareFile = null;
  let shareFilePromise = prepareInvoiceShareFile(s).then(f => { shareFile = f; return f; });

  document.getElementById('invoice-popup-share-btn').addEventListener('click', async () => {
    if(shareFile){ shareFileNow(shareFile, s); return; }
    // Still generating (rare -- only if tapped within the first instant) --
    // wait for it, then share immediately once ready. This retry itself
    // still counts as inside the same tap's activation window on most
    // browsers as long as it's not an excessive delay.
    const btn = document.getElementById('invoice-popup-share-btn');
    btn.disabled = true; btn.textContent = t('Preparing\u2026');
    const f = await shareFilePromise;
    btn.disabled = false; btn.textContent = t('Share Invoice');
    if(f) shareFileNow(f, s);
    else alert(t('Could not generate the invoice image. Check your connection and try again.'));
  });
}

// Re-renders the invoice popup's content in place (e.g. after collecting
// payment) without closing/reopening it, so the person sees it flip to
// Paid immediately. No-ops if the popup isn't open for this shipment.
function refreshInvoicePopupInPlace(shipmentId){
  const overlay = document.getElementById('invoice-popup-overlay');
  if(!overlay || overlay.dataset.shipmentId !== shipmentId) return;
  const s = state.shipments.find(x => x.id === shipmentId);
  if(!s) return;
  document.getElementById('invoice-popup-panel').innerHTML = renderInvoicePopupContent(s);
  wireInvoicePopupButtons(shipmentId);
}
function closeInvoicePopup(){
  if(document.getElementById('invoice-popup-overlay')) unlockBodyScroll();
  document.getElementById('invoice-popup-overlay')?.remove();
}
// Closes the invoice popup (and any list popup that might be open behind
// it) and navigates to the given tab -- used after an action that's
// "done" from the person's point of view (payment collected, delivery
// confirmed) so they land back on the relevant list instead of staring at
// a now-stale popup. Setting location.hash to its current value doesn't
// fire a hashchange event, so that case is handled with a direct
// re-render instead of relying on the hash to do it.
function navigateToTabAfterPopup(tabId){
  closeInvoicePopup();
  closeInvoiceListPopup();
  if(location.hash.replace('#','').split('/')[0] === tabId){
    state.tab = tabId;
    render();
  } else {
    location.hash = tabId;
  }
}

function renderInvoicePopupContent(s){
  const bankBits = [];
  if(state.settings.bankAccountName) bankBits.push(state.settings.bankAccountName);
  if(state.settings.bankAccountNumber) bankBits.push(state.settings.bankAccountNumber);
  return `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;">
      <div>
        <h3 style="margin-bottom:2px;">${escapeHtml(s.invoiceId || s.id)}</h3>
        <div class="tag-meta">Tracking: ${escapeHtml(s.id)}</div>
      </div>
      <button type="button" class="btn btn-ghost" id="invoice-popup-close-btn" style="padding:8px 14px;">\u2715</button>
    </div>
    <div class="tag-meta" style="margin-bottom:4px;"><strong>Sender:</strong> ${escapeHtml(s.name)} \u00b7 <span class="copy-number" data-copy-number="${escapeHtml(s.mobile)}" style="text-decoration:underline;cursor:pointer;">${escapeHtml(s.mobile)}</span></div>
    ${s.receiverName ? `<div class="tag-meta" style="margin-bottom:4px;"><strong>Receiver:</strong> ${escapeHtml(s.receiverName)} \u00b7 <span class="copy-number" data-copy-number="${escapeHtml(s.receiverMobile||'')}" style="text-decoration:underline;cursor:pointer;">${escapeHtml(s.receiverMobile||'')}</span></div>` : ''}
    <div class="tag-meta" style="margin-bottom:14px;"><strong>To:</strong> ${escapeHtml(s.island)}</div>
    ${s.status !== 'delivered' ? `
      <div id="invoice-popup-undelivered-banner" style="background:#FCE0E0;border:1.5px solid #C62828;border-radius:8px;padding:12px;margin-bottom:14px;">
        <div style="font-weight:500;color:#B23A2F;margin-bottom:8px;">This package hasn't been delivered yet</div>
        ${shipmentTripHasArrived(s) ? `
          <div class="tag-actions">
            <button class="btn btn-primary" id="invoice-popup-mark-delivered-btn" style="flex:1;">${t("Mark as Delivered")}</button>
            <button class="btn btn-ghost" id="invoice-popup-keep-undelivered-btn" style="flex:1;">${t("Keep Undelivered")}</button>
          </div>
        ` : `
          <div class="tag-meta" style="margin:0;">${t("Waiting for the boat to arrive at a destination island before this can be marked delivered.")}</div>
        `}
      </div>
    ` : (state.role === 'owner' ? `
      <button class="btn btn-ghost" id="invoice-popup-mark-undelivered-btn" style="width:100%;margin-bottom:14px;font-size:calc(12px * var(--en-scale));">${t("Wrong tap? Mark as Undelivered")}</button>
    ` : '')}
    ${(s.items||[]).length ? `
      <div style="border-top:1.5px dashed var(--line);padding-top:10px;">
        ${(s.items||[]).map(i => `
          <div style="display:flex;justify-content:space-between;font-size:calc(14px * var(--en-scale));padding:4px 0;">
            <span>${escapeHtml(i.qty)}\u00d7 ${escapeHtml(i.name)}</span>
            <span>${fmtMoney(i.qty*i.price)}</span>
          </div>
        `).join('')}
      </div>
    ` : ''}
    ${photoLinkHtml(s)}
    <div class="total-line" style="margin-top:10px;"><span>Total</span><span class="amt">${fmtMoney(s.total)}</span></div>
    <div style="margin-top:6px;font-weight:500;color:${s.paid ? '#15803D' : '#C62828'};">${escapeHtml(s.paid ? 'Paid \u2014 ' + (s.paymentMethod||'') : 'Unpaid')}</div>
    ${(s.paid && state.role === 'owner') ? `
      <button class="btn btn-ghost" id="invoice-popup-mark-unpaid-btn" style="width:100%;margin-top:8px;font-size:calc(12px * var(--en-scale));">${t("Wrong tap? Mark as Unpaid")}</button>
    ` : ''}
    ${(!s.paid && bankBits.length) ? `
      <div class="note" style="margin-top:12px;">Pay by bank transfer to<br><strong>${bankBits.map(escapeHtml).join('<br>')}</strong></div>
    ` : ''}
    ${(!s.paid && s.invoiceId && !s.voided && mayDo('pay')) ? `
      <div class="tag-actions" style="margin-top:16px;">
        <button class="btn btn-primary" id="invoice-popup-cash-btn">${t("Collect — Cash")}</button>
        <button class="btn btn-primary" id="invoice-popup-transfer-btn">${t("Collect \u2014 Transfer")}</button>
      </div>
    ` : ''}
    <button class="btn btn-ghost" id="invoice-popup-share-btn" style="width:100%;margin-top:16px;">${t("Share Invoice")}</button>
  `;
}

// Renders the invoice to an image and resolves to a File, or null on
// failure. Pure background work -- no gesture-gated APIs called here.
async function prepareInvoiceShareFile(s){
  if(!_boatNameCache[CURRENT_BOAT_ID]) await getCurrentBoatName();
  return imageFileOf(() => buildInvoiceImageNode(s), `invoice-${(s.invoiceId||s.id).replace(/[^a-z0-9-]/gi,'')}.png`);
}
// A picture of what `build` puts on the page (it is taken off again), or null.
async function imageFileOf(build, filename){
  try{ await loadScriptOnce('/lib/html2canvas.js'); }
  catch(e){ console.error('html2canvas failed to load', e); return null; }
  if(typeof html2canvas === 'undefined') return null;
  const node = build();
  let canvas;
  try{ canvas = await html2canvas(node, { scale: 2, backgroundColor: '#ffffff' }); }
  catch(e){ console.error('image generation failed', e); return null; }
  finally{ node.remove(); }
  return new Promise(resolve => canvas.toBlob(blob => resolve(blob && new File([blob], filename, { type: 'image/png' })), 'image/png'));
}

// Called synchronously (or as close to it as possible) from inside a real
// tap -- this is the only place navigator.share() is actually invoked.
function shareFileNow(file, s){
  if(navigator.canShare && navigator.canShare({ files: [file] })){
    const bankBits = [];
    if(state.settings.bankAccountName) bankBits.push(`Acc. Name: ${state.settings.bankAccountName}`);
    if(state.settings.bankAccountNumber) bankBits.push(`Acc. No : ${state.settings.bankAccountNumber}`);
    const caption = (!s.paid && bankBits.length) ? `- BML Account -\n${bankBits.join('\n')}` : '';
    navigator.share(caption ? { files: [file], text: caption } : { files: [file] }).catch(e => {
      // Some browsers reject a files+text share together -- fall back to
      // file-only rather than silently dropping the whole share.
      if(caption && e && e.name !== 'AbortError'){
        navigator.share({ files: [file] }).catch(() => { /* user cancelled */ });
      }
    });
  } else {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
    alert('Your browser can\'t open the share sheet directly, so the invoice image downloaded instead \u2014 attach it manually in WhatsApp or Viber.');
  }
}

async function shareInvoiceImage(s){
  const file = await prepareInvoiceShareFile(s);
  if(!file){ alert(t('Could not generate the invoice image. Try again.')); return; }
  shareFileNow(file, s);
}

function fmtDMY(dateStr){
  if(!dateStr) return '--/--/2026';
  const [y,m,d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}
function activeTrip(list){
  return (list||[]).find(t => t.active) || null;
}
// The island the boat has actually arrived at, per the active trip's
// "Boat arrived at" selection in the Trips tab. Used to keep the Dashboard
// pinned to that island by default.
function activeTripArrivedIsland(){
  const t = activeTrip(state.trips);
  return (t && !t.finished && t.arrivedIsland) || null;
}
// The single gate every "mark delivered" path checks: a shipment can't be
// handed over until its own trip has arrived at ANY of its destinations
// (not necessarily the exact island this shipment is bound for -- that
// mismatch case is what the off-island delivery popup handles). Before
// that, trip.arrivedIsland is empty and nothing should be deliverable yet,
// no matter which button or popup someone taps. Once the trip itself is
// finished, though, there's nothing left to wait on -- any shipment still
// sitting undelivered on a finished trip should be markable delivered at
// any time, even if arrivedIsland was never set (or the arrival got
// recorded, then the trip finished without every shipment being handled).
function shipmentTripHasArrived(s){
  if(!s || !s.tripId) return true; // no trip on record (legacy data) -- don't block on something we can't check
  const trip = (state.trips||[]).find(x => x.id === s.tripId);
  if(!trip) return true; // trip data missing -- don't block on something we can't check
  return trip.finished || !!trip.arrivedIsland;
}
function buildAnnouncement(t){
  const dests = (t.destinations||[]).join(', ');
  const boatName = (_boatNameCache[CURRENT_BOAT_ID] || '').toUpperCase();
  return `Dear All,

Our Next trip is from 
${t.origin} To ${dests}

Date: ${fmtDMY(t.date)}
Loading Time: ${t.loadingTime||'--:--'}
Departure Time: ${t.departureTime||'--:--'}
Departure Location: ${t.location||''}

Tracking link : ${t.trackingLink||''}
Boat Contact Details: ${t.boatContacts||''}

Viber invitation link: ${t.viberLink||''}${t.whatsappLink ? `\nWhatsApp: ${/^\d+$/.test(t.whatsappLink) ? `https://wa.me/${worldNumber(t.whatsappLink)}` : t.whatsappLink}` : ''}

Thankyou \ud83d\ude0a${boatName ? `\n~${boatName}~` : ''}`;
}

let state = {
  darkTheme: false,
  entryMode: 'customer', // 'customer' | 'internal' | 'admin'
  adminAuthed: false,
  adminUsername: '',
  adminError: '',
  adminTab: 'organizations',
  adminSearchQuery: '',
  adminOrgs: null,
  adminRequests: null,
  adminProRequests: null,
  adminProPayments: null,
  adminBlockedNumbers: null,
  adminBusyId: null,
  adminRevealedTotp: null,
  adminOrgDetailId: null,
  adminHighlightRequestId: null,
  adminPushSubscribed: null,
  adminBoatProInfo: {},
  orgScreen: 'login', // 'signup' | 'login' | 'dashboard'
  orgAuthed: false,
  orgData: null,
  orgBoats: null,
  orgError: '',
  orgBusy: false,
  orgSignupTotpSecret: null,
  signupExtras: null,
  orgForgotMobile: '',
  orgResetToken: null,
  boatRequestOpen: false,
  boatRequestBusy: false,
  boatRequestScreenshot: null,
  gateRole: null, // 'owner' | 'staff' | null (which link they entered through)
  gateMode: 'signin', // for staff gate: 'signin' | 'request'
  role: null,
  notice: '',
  suspended: null,
  loadFailed: false,
  unknownBoat: false,
  signupOwns: null,
  tab: null,
  staffName: null,
  settingsTab: 'menu',
  cargoFilter: 'all', // see CARGO_FILTERS
  cargoIsland: '',
  cargoQuery: '',
  cargoLimit: 40,
  shipments: [],
  rates: [],
  trips: [],
  settings: Object.assign({}, DEFAULT_SETTINGS),
  loadingDraft: {},
  cashDraft: {},
  reportTripView: null,
  reportIslandView: null,
  reportSectionsOpen: { undelivered: true, delivered: false, invoicesUnpaid: false, invoicesPaid: false },
  addCustomerOpen: false,
  expandedShipmentIds: new Set(),
  customerDirectoryIsland: '',
  shareDraft: {},
  settingsEdit: { ownerPin:false, ownerEmail:false, ownerPhone:false, bank:false, tripTracking:false, tripViber:false, tripWhatsapp:false },
  pinRevealed: false,
  trackQuery: '',
};

/* ---------------- App state ---------------- */
// Same staleness fix as getRoleTabs() -- rebuilt
// fresh wherever it's used instead of frozen at script-load language.
function getRoles(){
  return {
    owner:  { name:'Owner',      desc:'Full oversight, rates & revenue', pinField:'ownerPin', icon:'crown' },
    manager:{ name:t('Manager'),    desc:'Runs the boat day-to-day',        pinField:null,        icon:'crown' },
    staff:  { name:t('Boat Staff'), desc:'Log loading & unloading',         pinField:'staffPin', icon:'clipboard' },
    sender: { name:'Sender',     desc:'Sending cargo',                   pinField:null,        icon:'box' },
    receiver:{name:'Receiver',   desc:'Receiving cargo',                 pinField:null,        icon:'pin' },
  };
}
// Rebuilt fresh on every renderTabs() call.
function getRoleTabs(){
  // The tabs follow the kind of boat that is open. An owner of both kinds has
  // the day's booking and their cargo side by side; their other pages are in More.
  const tab = (id, label, icon) => ({ id, label: t(label), icon }), hide = (...ids) => ids.map(id => ({ id, hidden: true }));
  const speed = window.isSpeedboat?.(), both = window.ownsBoth?.();
  const fleetTab = first => tab('fleet', first, speed ? 'speed' : 'fleet'), more = tab('settings', 'More', 'more'), book = tab('booking', 'Speedboat booking', 'seat'), cargo = [tab('dashboard', 'Trip', 'trip'), tab('shipments', 'Cargo', 'cargo')];
  const lead = first => both ? [fleetTab(first), book, { ...cargo[1], label: t('Supply boat') }, more, ...hide('dashboard', 'people', 'work', 'money', 'invoices', 'track')]
    : speed ? [fleetTab(first), book, tab('people', 'Staff', 'people'), more, ...hide('work', 'money')]
    : [fleetTab(first), ...cargo, more, ...hide('people', 'work', 'money', 'invoices', 'track')];
  const customer = [{id:'start',hidden:true},{id:'checkin',label:t('Send cargo'),icon:'cargo'},{id:'track',label:t('Find my cargo'),icon:'search'}];
  return {
    owner: lead('Fleet'), manager: lead('Boat'),
    staff: window.visiting?.() ? [...(mayDo('cargo') ? cargo : [cargo[0]]), ...hide('fleet', 'work')] : [...(speed ? [book] : mayDo('cargo') ? cargo : [cargo[0]]), fleetTab('Boat'), tab('work', 'My work', 'staff')],
    sender: customer, receiver: customer,
  };
}
const DEFAULT_TAB = { owner:'dashboard', manager:'dashboard', staff:'dashboard', sender:'start', receiver:'track' };
function defaultTab(role){ return INTERNAL_ROLES.includes(role) && window.isSpeedboat?.() ? 'booking' : DEFAULT_TAB[role]; }
const INTERNAL_ROLES = ['owner','manager','staff'];

// Glass theme + font size are device-level (not per-boat), so they're
// applied immediately here rather than waiting on refreshData()/login --
// this is what makes them visible on the gate/login screens too.
applyFontScale(loadFontScalePref());



let _loadedFor = null;
async function refreshData(){
  state.suspended = null;
  _loadedFor = `${authToken() ? authRole() : 'public'}:${CURRENT_BOAT_ID}`;
  if(!authToken()){
    await loadPublicBoat();
    applyStaticTranslations();
    state.darkTheme = !!state.settings.darkTheme;
    applyTheme();
    return;
  }
  // Loaded together: on a slow connection the wait is then the slowest
  // single request instead of all four added up.
  const [shipments, rates, trips, settings] = await Promise.all([
    loadShipments(), loadRates(), loadTrips(), loadSettings(), window.loadFleetBoat?.()
  ]);
  state.shipments = shipments;
  state.rates = rates;
  state.trips = trips;
  state.settings = settings;
  const mine = authRole() === 'owner' ? {} : phonePrefs();
  applyStaticTranslations();
  // Dark theme only actually applies if the boat is still Pro right now --
  // a lapsed Pro boat that had it on falls back to light rather than
  // staying dark for free, same spirit as the GPS Pro gate.
  state.darkTheme = !!(mine.dark !== undefined ? mine.dark : settings.darkTheme) && isProAccount();
  applyTheme();
}
// Draws the open boat, loading it first if what's loaded belongs to another
// boat or was loaded as somebody else.
async function openBoat(){
  if(_loadedFor !== `${authToken() ? authRole() : 'public'}:${CURRENT_BOAT_ID}`) await refreshData();
  if(state.entryMode === 'internal' || state.entryMode === 'customer') render(); // else: sent to My boats meanwhile
}

/* ---------------- Icons ---------------- */
const ICONS = {
  crown: '<path d="M3 8l4 4 5-7 5 7 4-4-2 10H5L3 8z"/><path d="M5 21h14"/>',
  clipboard: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3a1 1 0 011-1h4a1 1 0 011 1v1"/><path d="M9 11h6M9 15h6"/>',
  box: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  pin: '<path d="M12 21s7-6.2 7-11a7 7 0 10-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
};

/* ---------------- Internal gate (Owner / Boat Staff) ---------------- */
function renderGate(){
  document.getElementById('mode-toggle').style.display='none';
  document.getElementById('tabs').style.display='none';
  document.getElementById('panel').style.display='none';
  document.getElementById('role-pill').style.display='none';
  document.getElementById('header-theme-toggle-btn').style.display='none';
  document.getElementById('header-search-btn').style.display='none';
  document.getElementById('header-settings-btn').style.display='none';
  document.getElementById('gate-area').style.display='block';
  document.body.classList.remove('plan-choice-screen');

  // Staff link: sign in or ask for access.
  if(state.gateRole === 'staff'){
    renderStaffGate();
    return;
  }

  // Manager-specific link: PIN sign-in only -- managers are invited
  // directly by the owner, not self-requesting like staff can.
  if(state.gateRole === 'manager'){
    renderManagerGate();
    return;
  }
  location.hash = 'org';
}

// The PIN was right: load the boat as this person, then show it.
async function enterBoat(role, data){
  state.notice = '';
  saveSession(role, data.name || null, CURRENT_BOAT_ID, data.token);
  resumeSessionState(role, data.name || null);
  await openBoat();
  history.replaceState(null, '', '#' + state.tab);
}
function resumeSessionState(role, name){
  state.entryMode = 'internal'; state.gateRole = role; state.role = role; state.staffName = name; state.tab = defaultTab(role);
}
function renderStaffGate(){
  const area = document.getElementById('gate-area');
  const mode = state.gateMode || 'signin';

  if(mode === 'submitted'){
    area.innerHTML = `
      <div class="gate-wrap">
        <div class="gate-card">
          <div class="gate-title">
            <h1>${t("Request Sent")}</h1>
          </div>
          <div class="pin-box" style="text-align:center;">
            <div class="note" style="margin:0 0 16px;">${t("Request sent. Wait for an owner or manager to approve you and share your PIN.")}</div>
            <button class="btn btn-ghost" id="back-to-signin-btn" style="width:100%;">${t("Back to Sign In")}</button>
          </div>
        </div>
      </div>
    `;
    document.getElementById('back-to-signin-btn').addEventListener('click', () => {
      state.gateMode = 'signin'; renderStaffGate();
    });
    return;
  }

  area.innerHTML = `
    <div class="gate-wrap">
      <div class="gate-card">
        <div class="gate-title">
          <h1>${t("Boat Staff")}</h1>
          <p>${t(mode === 'signin' ? "Sign in with your mobile number" : mode === 'pin' ? "Enter the PIN the boat owner gave you" : "Ask the boat owner to let you in")}</p>
        </div>
        <div id="staff-gate-body"></div>
        <div class="fl-stack" style="margin:16px auto 0;max-width:340px;">
          ${[['signin', 'Sign in with your mobile number'], ['pin', 'I got a PIN from the boat owner'], ['request', 'Request Access']]
            .filter(([m]) => m !== mode && (m === 'signin' || CURRENT_BOAT_ID)).map(([m, words]) => `<button type="button" class="btn btn-ghost" data-gm="${m}">${t(words)}</button>`).join('')}
        </div>
      </div>
    </div>
  `;
  area.querySelectorAll('[data-gm]').forEach(b => b.addEventListener('click', () => {
    state.gateMode = b.dataset.gm; renderStaffGate();
  }));

  const body = document.getElementById('staff-gate-body');
  if(mode === 'signin'){
    renderPhoneGate(body);
  } else if(mode === 'pin'){
    body.innerHTML = `
      <div class="pin-box">
        <div class="rname">${t("Enter your PIN")}</div>
        <input type="password" inputmode="numeric" id="staffgate-pin" maxlength="6" placeholder="&bull;&bull;&bull;&bull;">
        <div class="pin-error" id="staffgate-error">${escapeHtml(t(state.notice))}</div>
        <button class="btn btn-primary" id="staffgate-submit" style="width:100%;">${t("Enter")}</button>
      </div>
    `;
    const input = document.getElementById('staffgate-pin');
    input.focus();
    const tryPin = async () => {
      const entered = input.value;
      const submitBtn = document.getElementById('staffgate-submit');
      submitBtn.disabled = true;
      try{
        const res = await fetch(`${API_BASE}/api/staff-login/${CURRENT_BOAT_ID}`, {
          method: 'POST',
          headers: {'Content-Type':'application/json'},
          body: JSON.stringify({ pin: entered })
        });
        const data = await res.json().catch(() => ({}));
        if(res.ok && data.token){
          await enterBoat('staff', data);
          return;
        }
        document.getElementById('staffgate-error').textContent = signInError(data);
      }catch(e){
        console.error('Staff sign-in failed', e);
        document.getElementById('staffgate-error').textContent = t('Something went wrong. Try again.');
      }finally{
        submitBtn.disabled = false;
      }
    };
    document.getElementById('staffgate-submit').addEventListener('click', tryPin);
    input.addEventListener('keydown', e => { if(e.key==='Enter') tryPin(); });
  } else {
    body.innerHTML = `
      <div class="gate-form-box">
        <label>${t("Your name")}</label>
        <input type="text" id="req-name" placeholder="${t("e.g. Ahmed")}">
        <label>${t("Email address")}</label>
        <input type="text" id="req-email" placeholder="${t("e.g. ahmed@example.com")}">
        <label>${t("Mobile number")}</label>
        <input type="tel" id="req-mobile" placeholder="${t("e.g. 771 2345")}">
        <button class="btn btn-primary" id="req-submit" style="width:100%;">${t("Request Access")}</button>
        <div class="note" style="margin-top:12px;">${t("An owner or manager will need to approve your request and share a sign-in PIN with you before you can get in.")}</div>
      </div>
    `;
    const checkReqMobile = wireMobileValidation('req-mobile');
    document.getElementById('req-submit').addEventListener('click', async () => {
      const name = document.getElementById('req-name').value.trim();
      const email = document.getElementById('req-email').value.trim();
      const mobile = document.getElementById('req-mobile').value.trim();
      if(!name || !email){ alert(t('Enter your name and email address.')); return; }
      if(!checkReqMobile()) return;
      const btn = document.getElementById('req-submit');
      btn.disabled = true;
      try{
        const res = await api(`/api/public/boats/${CURRENT_BOAT_ID}/staff-requests`, { method:'POST', body:{ name, email, mobile } });
        if(!res.ok) throw requestError(res, await res.json().catch(() => null));
      }catch(e){
        console.error('staff request failed', e);
        btn.disabled = false;
        alert(e.status ? t(e.message) : t('Something went wrong. Try again.'));
        return;
      }
      state.gateMode = 'submitted';
      renderStaffGate();
    });
  }
}

function renderManagerGate(){
  const area = document.getElementById('gate-area');
  area.innerHTML = `
    <div class="gate-wrap">
      <div class="gate-card">
        <div class="gate-title">
          <h1>${t("Manager")}</h1>
          <p>${t("Enter the PIN your owner shared with you")}</p>
        </div>
        <div class="pin-box">
          <div class="rname">${t("Enter your PIN")}</div>
          <input type="password" inputmode="numeric" id="managergate-pin" maxlength="6" placeholder="&bull;&bull;&bull;&bull;">
          <div class="pin-error" id="managergate-error">${escapeHtml(t(state.notice))}</div>
          <button class="btn btn-primary" id="managergate-submit" style="width:100%;">${t("Enter")}</button>
        </div>
      </div>
    </div>
  `;
  const input = document.getElementById('managergate-pin');
  input.focus();
  const tryPin = async () => {
    const entered = input.value;
    const submitBtn = document.getElementById('managergate-submit');
    submitBtn.disabled = true;
    try{
      const res = await fetch(`${API_BASE}/api/manager-login/${CURRENT_BOAT_ID}`, {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ pin: entered })
      });
      const data = await res.json().catch(() => ({}));
      if(res.ok && data.token){
        await enterBoat('manager', data);
        return;
      }
      document.getElementById('managergate-error').textContent = signInError(data);
    }catch(e){
      console.error('Manager sign-in failed', e);
      document.getElementById('managergate-error').textContent = t('Something went wrong. Try again.');
    }finally{
      submitBtn.disabled = false;
    }
  };
  document.getElementById('managergate-submit').addEventListener('click', tryPin);
  input.addEventListener('keydown', e => { if(e.key==='Enter') tryPin(); });
}

function resetDisplay(){
  applyStaticTranslations();
  state.darkTheme = false;
  applyTheme();
}
function logoutInternal(){
  const role = state.gateRole;
  stopGpsTracking();
  signOut(role);
  Object.assign(state, { role: null, tab: null, staffName: null, gateMode: 'signin', notice: '', suspended: null });
  resetDisplay();
  history.replaceState(null, '', '#' + gateHash(role, CURRENT_BOAT_ID));
  if(role === 'owner'){ state.entryMode = 'org'; state.orgScreen = 'login'; renderOrgArea(); return; }
  openBoat();
}
// Leaves the open boat but stays signed in.
function goToMyBoats(){
  window.forgetFleet?.();
  Object.assign(state, { role: null, tab: null, staffName: null, entryMode: 'org', orgAuthed: true, orgData: null, orgBoats: null, suspended: null });
  saveSession('owner', null, null);
  history.replaceState(null, '', '#org');
  renderOrgArea(); // loads the boats again first
}
// Where a signed-in owner lands: the trip of their only boat, or the boat
// list when they have more. False when no boat can be opened (none yet, or
// all suspended); the older boat list says why.
function openOwnerHome(){
  const boats = (state.orgBoats || []).filter(b => b.status !== 'suspended' && (b.is_primary || isOrgPro() || state.orgBoats.length === 1));
  if(!boats.length) return false;
  const boat = boats.find(b => b.id === CURRENT_BOAT_ID) || boats.find(b => b.is_primary) || boats[0];
  CURRENT_BOAT_ID = boat.id;
  resumeSessionState('owner', null);
  if((state.orgBoats || []).length > 1) state.tab = 'fleet';
  saveSession('owner', null, boat.id);
  history.replaceState(null, '', '#' + state.tab);
  document.getElementById('gate-area').innerHTML = `<div class="empty" style="padding:48px 20px;">${t('Loading\u2026')}</div>`;
  openBoat();
  return true;
}

/* ---------------- Mode toggle (Sender / Receiver) ---------------- */

/* ---------------- Nav ---------------- */
function renderTabs(){
  const el = document.getElementById('tabs');
  const all = getRoleTabs()[state.role] || [];
  el.style.display = state.tab === 'start' ? 'none' : 'flex';
  const waitingStaff = (state.settings.pendingStaff || []).length;
  // Invoices is reached from More, so More stays lit while it's open.
  const current = (state.tab === 'people' && window.staffFromSettings?.()) || (state.tab === 'fleet' && window.fleetFromSettings?.()) || (state.tab === 'booking' && window.setupFromSettings?.()) ? 'settings' : all.some(x => x.id === state.tab && !x.hidden) ? state.tab : state.tab === 'dashboard' ? 'shipments' : 'settings';
  el.innerHTML = all.filter(x => !x.hidden).map(x => `<button type="button" class="${x.id === current ? 'active' : ''}"${x.id === current ? ' aria-current="page"' : ''} data-tab="${escapeHtml(x.id)}">${uiIcon(x.icon)}<span>${x.label}</span>${x.id === 'settings' && waitingStaff ? `<span class="badge">${waitingStaff}</span>` : ''}</button>`).join('');
  el.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.tab;
    state.addCustomerOpen = false;
    if(id === 'settings') state.settingsTab = 'menu';
    window.leaveBoatSettings?.(); window.closePlan?.();
    if(id === 'fleet') window.fleetHome?.();
    window.areaOf?.(id)?.show('');
    if(id === 'shipments' && window.isSpeedboat?.()){ openACargoBoat(); return; }
    if(id === state.tab){ render(); document.getElementById('panel').scrollTop = 0; return; }
    location.hash = state.entryMode === 'customer' ? customerHash(id) : id;
  }));
  // Owners and managers have More; everyone else keeps a small menu for
  // text size, language and logging out.
  const menuBtn = document.getElementById('header-settings-btn');
  menuBtn.style.display = all.some(x => x.id === 'settings') ? 'none' : 'flex';
  menuBtn.onclick = () => openAppMenu();
  document.getElementById('header-search-btn').style.display = 'none';
  renderHeaderThemeToggle();
  updateHeaderLine();
}
// An owner of both kinds taps Cargo while a speedboat is open.
function openACargoBoat(){
  const open = () => {
    const boats = (state.orgBoats || []).filter(b => b.kind === 'cargo' && b.status !== 'suspended' && (b.is_primary || isOrgPro()));
    if(!boats.length){ showToast(t('You have no cargo boat yet. Add one under Fleet.'), 3000); return; }
    openFleetBoat(boats[0].id, 'cargo');
  };
  if(state.orgBoats) open(); else loadOrg().then(ok => ok ? open() : showToast(t('Could not load. Check your connection and try again.'), 3000));
}
// Under the app name: whose boat this is and who is signed in.
let headerLoading = false;
function updateHeaderLine(){
  window.drawBell?.();
  const el = document.getElementById('clock');
  if(!el) return;
  const signedIn = state.entryMode === 'internal' && INTERNAL_ROLES.includes(state.role);
  if(!signedIn && !(state.entryMode === 'customer' && state.role)){ el.textContent = 'by viyafaari.app'; return; }
  // The owner is signed in for the whole company. With several boats, a page
  // about one of them names it.
  if(signedIn && state.role === 'owner'){
    if(!state.orgBoats && !headerLoading){ headerLoading = true; loadOrg().finally(() => { headerLoading = false; if(state.orgBoats) updateHeaderLine(); }); }
    const org = state.orgData || {}, one = (state.orgBoats || []).length > 1 && !['fleet', 'booking', 'people', 'settings'].includes(state.tab) && _boatNameCache[CURRENT_BOAT_ID];
    if(org.companyNamed){ el.textContent = `${org.companyName} \u00b7 ${one || getRoles().owner.name}`; return; }
  }
  const boat = _boatNameCache[CURRENT_BOAT_ID];
  if(!boat) getCurrentBoatName().then(() => { if(_boatNameCache[CURRENT_BOAT_ID]) updateHeaderLine(); });
  el.textContent = [boat, signedIn ? getRoles()[state.role].name : '', signedIn ? state.staffName : ''].filter(Boolean).join(' \u00b7 ');
}

/* ---------------- Dashboard (owner + staff) ---------------- */




// Cash payment popup -- same pop-in style as the invoice, off-island
// delivery, and finish-trip popups, opens over whatever screen you're on
// (Dashboard, Invoices, or Reports) instead of expanding inline within
// the card, and closes on tap-outside or the X.
function refreshAfterCashPopup(){
  if(state.tab === 'dashboard') renderDashboard();
  else if(state.tab === 'invoices') renderInvoices();
  else if(state.tab === 'shipments') renderShipmentsTab();
  else if(state.tab === 'settings' && state.settingsTab === 'reports') renderReportIslandDetail();
  const invoiceOverlay = document.getElementById('invoice-popup-overlay');
  if(invoiceOverlay) refreshInvoicePopupInPlace(invoiceOverlay.dataset.shipmentId);
  const listOverlay = document.getElementById('invoice-list-popup-overlay');
  if(listOverlay) refreshInvoiceListPopupInPlace();
}
function openCashPopup(shipmentId){
  const s = state.shipments.find(x => x.id === shipmentId);
  if(!s) return;
  closeCashPopup();
  lockBodyScroll();
  state.cashDraft[shipmentId] = { received: '' };
  const overlay = document.createElement('div');
  overlay.id = 'cash-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" id="cash-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:400px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;">
        <h3 style="margin-bottom:2px;">${t("Collect Cash")}</h3>
        <button type="button" class="btn btn-ghost" id="cash-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <div id="cash-popup-body"></div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeCashPopup(); });
  document.body.appendChild(overlay);
  renderCashPopupBody(shipmentId);
  document.getElementById('cash-popup-close-btn').addEventListener('click', closeCashPopup);
}
function closeCashPopup(){
  const overlay = document.getElementById('cash-popup-overlay');
  if(overlay){
    const id = overlay.dataset.shipmentId;
    if(id) delete state.cashDraft[id];
    unlockBodyScroll();
  }
  overlay?.remove();
}
function renderCashPopupBody(shipmentId){
  const s = state.shipments.find(x => x.id === shipmentId);
  const cash = state.cashDraft[shipmentId];
  if(!s || !cash) return;
  const received = parseFloat(cash.received) || 0;
  const balance = received - (s.total || 0);
  const balanceLabel = balance > 0 ? 'Change to give back' : (balance < 0 ? 'Still owing' : 'Exact amount');
  const balanceColor = balance > 0 ? 'var(--green)' : (balance < 0 ? 'var(--red)' : 'var(--navy-deep)');
  document.getElementById('cash-popup-overlay').dataset.shipmentId = shipmentId;
  const body = document.getElementById('cash-popup-body');
  body.innerHTML = `
    <label style="margin-bottom:6px;">Amount received (MVR)</label>
    <input type="text" inputmode="decimal" id="cash-popup-input" value="${escapeHtml(cash.received)}" placeholder="0.00" style="margin-bottom:8px;">
    <div class="tag-meta">Total due: ${fmtMoney(s.total)}</div>
    <div class="balance" id="cash-popup-balance" style="color:${balanceColor};">${balanceLabel}: ${fmtMoney(Math.abs(balance))}</div>
    <div class="tag-actions" style="margin-top:14px;">
      <button class="btn btn-primary" id="cash-popup-confirm-btn">${t("Confirm Cash Payment")}</button>
      <button class="btn btn-ghost" id="cash-popup-cancel-btn">${t("Cancel")}</button>
    </div>
  `;
  const input = document.getElementById('cash-popup-input');
  input.addEventListener('input', () => {
    cash.received = input.value;
    const r = parseFloat(input.value) || 0;
    const bal = r - (s.total || 0);
    const label = bal > 0 ? 'Change to give back' : (bal < 0 ? 'Still owing' : 'Exact amount');
    const color = bal > 0 ? 'var(--green)' : (bal < 0 ? 'var(--red)' : 'var(--navy-deep)');
    const balEl = document.getElementById('cash-popup-balance');
    balEl.textContent = `${label}: ${fmtMoney(Math.abs(bal))}`;
    balEl.style.color = color;
  });
  document.getElementById('cash-popup-cancel-btn').addEventListener('click', closeCashPopup);
  document.getElementById('cash-popup-confirm-btn').addEventListener('click', async () => {
    const receivedAmt = parseFloat(cash.received) || 0;
    await withFreshShipments(list => {
      const t = list.find(x => x.id === shipmentId);
      if(t){
        t.paid = true; t.paymentMethod = 'cash'; t.paidAt = new Date().toISOString();
        t.cashReceived = receivedAmt; t.cashChange = receivedAmt - (t.total||0);
      }
    });
    delete state.cashDraft[shipmentId];
    state.expandedShipmentIds.delete(shipmentId);
    syncShipmentToSheet(state.shipments.find(x => x.id === shipmentId));
    closeCashPopup();
    refreshAfterCashPopup();
    maybePromptMarkDeliveredAfterPayment(shipmentId);
  });
}

// Off-island delivery popup -- opens automatically from "Mark Delivered"
// when the boat's arrived island (set in Trips) doesn't match the
// shipment's registered island, instead of a separate button the person
// has to remember to tap. Same pop-in style as the invoice popup, closes
// on tap-outside or the X.
function openDeliverOtherPopup(shipmentId){
  const s = state.shipments.find(x => x.id === shipmentId);
  if(!s) return;
  closeDeliverOtherPopup();
  lockBodyScroll();
  const trip = (state.trips||[]).find(t => t.id === s.tripId);
  const arrived = activeTripArrivedIsland();
  const routeIslands = ((trip && trip.destinations) || []).filter(isl => isl !== s.island);
  const overlay = document.createElement('div');
  overlay.id = 'deliver-other-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" id="deliver-other-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:440px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      ${renderDeliverOtherPopupContent(s, routeIslands, arrived)}
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeDeliverOtherPopup(); });
  document.body.appendChild(overlay);
  wireDeliverOtherPopup(s, routeIslands);
}
function closeDeliverOtherPopup(){
  if(document.getElementById('deliver-other-popup-overlay')) unlockBodyScroll();
  document.getElementById('deliver-other-popup-overlay')?.remove();
}

// Finish-trip confirmation popup -- same pop-in style as the invoice and
// off-island delivery popups, opens right over whatever screen you're on
// and closes on tap-outside or the X, instead of expanding inline within
// the trip card.
// Invoice list popup -- opens from tapping the Unpaid or Paid stat card on
// the Invoices screen, same pop-in style as the other popups. Tapping an
// invoice row in the list opens that invoice's own popup (with the real
// Collect Cash / Collect Transfer / Share actions) on top of this one.
// Reference list of the Maldives' 20 administrative atolls plus Male',
// each with its commonly-known inhabited islands. Used only to make
// picking an origin/destination faster -- if an island is missing here,
// "Type manually" is always right there as a fallback, so this list being
// incomplete never blocks anyone from adding a real route.
const MALDIVES_ATOLLS = {
  "Male'": ["Male'", "Hulhumale'", "Villimale'"],
  'Haa Alifu': ['Dhidhdhoo','Baarah','Filladhoo','Hoarafushi','Ihavandhoo','Kelaa','Maarandhoo','Molhadhoo','Muraidhoo','Thakandhoo','Thuraakunu','Uligamu','Utheemu','Vashafaru'],
  'Haa Dhaalu': ['Kulhudhuffushi','Faridhoo','Finey','Hanimaadhoo','Hirimaradhoo','Kumundhoo','Kurinbi','Maavaidhoo','Makunudhoo','Naivaadhoo','Nellaidhoo','Neykurendhoo','Nolhivaramu','Nolhivaranfaru','Vaikaradhoo'],
  'Shaviyani': ['Funadhoo','Bileffahi','Feevah','Feydhoo','Foakaidhoo','Goidhoo','Kaditheemu','Kanditheemu','Lhaimagu','Maakandoodhoo','Maroshi','Milandhoo','Narudhoo','Noomaraa','Firunbaidhoo'],
  'Noonu': ['Manadhoo','Fodhdhoo','Henbadhoo','Holhudhoo','Kendhikulhudhoo','Kudafari','Landhoo','Lhohi','Maafaru','Magoodhoo','Maalhendhoo','Miladhoo','Velidhoo'],
  'Raa': ['Ungoofaaru','Alifushi','Angolhitheemu','Dhuvaafaru','Fainu','Hulhudhuffaaru','Inguraidhoo','Innamaadhoo','Kinolhas','Maakurathu','Maduvvari','Meedhoo','Rasgetheemu','Rasmaadhoo','Vaadhoo'],
  'Baa': ['Eydhafushi','Dharavandhoo','Dhonfanu','Fehendhoo','Fulhadhoo','Goidhoo','Hithaadhoo','Kamadhoo','Kendhoo','Kihaadhoo','Kudarikilu','Maalhos','Thulhaadhoo'],
  'Lhaviyani': ['Naifaru','Hinnavaru','Kurendhoo','Olhuvelifushi'],
  'Kaafu': ["Male'", 'Thulusdhoo','Dhiffushi','Gaafaru','Guraidhoo','Gulhi','Himmafushi','Huraa','Kaashidhoo','Maafushi'],
  'Alifu Alifu': ['Rasdhoo','Bodufolhudhoo','Feridhoo','Himandhoo','Maalhos','Mathiveri','Thoddoo','Ukulhas'],
  'Alifu Dhaalu': ['Mahibadhoo','Dhangethi','Dhidhdhoo','Dhigurah','Fenfushi','Hangnaameedhoo','Kunburudhoo','Maamigili','Mandhoo','Omadhoo','Rangali'],
  'Vaavu': ['Felidhoo','Fulidhoo','Keyodhoo','Rakeedhoo','Thinadhoo'],
  'Meemu': ['Muli','Boli','Dhiggaru','Kolhufushi','Maduvvari','Mulah','Naalaafushi','Raimandhoo','Veyvah'],
  'Faafu': ['Nilandhoo','Bileddhoo','Dharanboodhoo','Feeali','Magoodhoo'],
  'Dhaalu': ['Kudahuvadhoo','Bandidhoo','Gemendhoo','Hulhudheli','Maaenboodhoo','Meedhoo','Rinbudhoo','Vaanee'],
  'Thaa': ['Veymandoo','Buruni','Dhiyamigili','Gaadhiffushi','Guraidhoo','Hirilandhoo','Kadoodhoo','Kibidhoo','Madifushi','Omadhoo','Thimarafushi','Vandhoo','Vilufushi'],
  'Laamu': ['Fonadhoo','Dhabidhoo','Gaadhoo','Gan','Hithadhoo','Isdhoo','Kalaidhoo','Kunahandhoo','Maabaidhoo','Maamendhoo','Maandhoo','Maavah','Mundoo'],
  'Gaafu Alifu': ['Viligili','Dhaandhoo','Dhevvadhoo','Dhiyadhoo','Gemanafushi','Kanduhulhudhoo','Kolamaafushi','Kondey','Maamendhoo','Nilandhoo'],
  'Gaafu Dhaalu': ['Thinadhoo','Faresmaathodaa','Fiyoaree','Gadhdhoo','Hoandeddhoo','Madaveli','Nadellaa','Rathafandhoo','Vaadhoo'],
  'Gnaviyani': ['Fuvahmulah'],
  'Seenu': ['Hithadhoo','Feydhoo','Hulhudhoo','Maradhoo','Maradhoo-Feydhoo','Meedhoo'],
};



let _invoiceListRegenerate = null;
function openInvoiceListPopup(title, invoiceList, regenerateFn){
  closeInvoiceListPopup();
  lockBodyScroll();
  _invoiceListRegenerate = regenerateFn || null;
  const overlay = document.createElement('div');
  overlay.id = 'invoice-list-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `<div class="panel" id="invoice-list-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:440px;margin:0;animation:invoice-pop-in 0.18s ease-out;"></div>`;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeInvoiceListPopup(); });
  document.body.appendChild(overlay);
  renderInvoiceListPopupContent(title, invoiceList);
}

// Builds/re-builds the popup's inner content and (re)wires its buttons --
// shared by the initial open and any later in-place refresh, so both stay
// perfectly consistent with each other.
function renderInvoiceListPopupContent(title, invoiceList){
  const panelEl = document.getElementById('invoice-list-popup-panel');
  if(!panelEl) return;
  const total = invoiceList.reduce((sum,s) => sum + (s.total||0), 0);
  const summaryLabel = title === 'Paid Invoices' ? 'total collected' : (title === 'Unpaid Invoices' ? 'total owing' : 'total value');
  const noun = title.toLowerCase().includes('shipment') ? 'shipment' : 'invoice';

  // Group by trip, one heading per trip -- never merge two different
  // trips under the same heading even when they ran the identical route,
  // since "Trip ended <date>" on a merged heading previously had to list
  // multiple dates and made it look like one combined trip rather than
  // two separate ones. Shipments with no trip reference at all (nothing
  // to group them by) still bucket together by destination island, same
  // as before.
  const groups = {};
  const groupOrder = [];
  invoiceList.forEach(s => {
    const trip = state.trips.find(t => t.id === s.tripId);
    const key = trip ? trip.id : `notrip:${s.island}`;
    const label = trip ? `${trip.origin} \u2192 ${s.island}` : `To ${s.island}`;
    if(!groups[key]){ groups[key] = { rows: [], tripIds: new Set(), label }; groupOrder.push(key); }
    groups[key].rows.push(s);
    if(trip) groups[key].tripIds.add(trip.id);
  });
  // Each group now maps to at most one trip, so this just reads that
  // trip's own end date -- kept as a set-based lookup (rather than a
  // single tripId field) so the no-trip fallback groups above, and any
  // future case with more than one feeding trip, still work unchanged.
  const tripEndedLabel = (tripIds) => {
    const dates = [...tripIds]
      .map(id => state.trips.find(t => t.id === id))
      .filter(trip => trip && trip.finished && trip.finishedAt)
      .map(trip => fmtDate(trip.finishedAt));
    return [...new Set(dates)].join(', ');
  };
  // Most recent trip first -- rather than the order trips happened to
  // first appear while looping through shipments (effectively oldest
  // first, since shipments are appended in creation order). A group with
  // no finished trip at all (still in progress) sorts to the top, since
  // "not finished yet" is the newest possible state.
  const groupLatestFinish = (tripIds) => {
    const finishedTimes = [...tripIds]
      .map(id => state.trips.find(t => t.id === id))
      .filter(trip => trip && trip.finished && trip.finishedAt)
      .map(trip => new Date(trip.finishedAt).getTime());
    return finishedTimes.length ? Math.max(...finishedTimes) : Infinity;
  };
  groupOrder.sort((a, b) => groupLatestFinish(groups[b].tripIds) - groupLatestFinish(groups[a].tripIds));

  const rowHtml = (s) => `
    <button type="button" class="item-result-row" data-invoice-list-row="${escapeHtml(s.id)}" style="align-items:flex-start;flex-direction:column;height:auto;">
      <div style="display:flex;justify-content:space-between;width:100%;align-items:flex-start;">
        <span style="font-weight:500;">${escapeHtml(s.invoiceId)}</span>
        <span class="rprice">${fmtMoney(s.total)}</span>
      </div>
      <span class="tag-meta" style="margin-top:2px;">${escapeHtml(s.name)} \u2192 ${escapeHtml(s.receiverName||'\u2014')}</span>
      ${(s.status !== 'delivered' && s.photo) ? `
        <span class="photo-open-link" data-photo-src="${escapeHtml(s.photo)}" data-photo-name="${escapeHtml(photoFilename(s))}" style="display:inline-flex;align-items:center;gap:5px;margin-top:6px;font-size:calc(12px * var(--en-scale));color:var(--navy);">
          <img src="${escapeHtml(s.photo)}" alt="" style="width:26px;height:26px;object-fit:cover;border-radius:5px;border:1px solid var(--line);">
          ${t("View photo")}
        </span>
      ` : ''}
    </button>
  `;

  panelEl.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:4px;">
      <h3 style="margin-bottom:2px;">${escapeHtml(title)}</h3>
      <button type="button" class="btn btn-ghost" id="invoice-list-popup-close-btn" style="padding:8px 14px;">\u2715</button>
    </div>
    <p class="sub" style="margin-bottom:14px;">${invoiceList.length} ${noun}${invoiceList.length===1?'':'s'} \u00b7 ${fmtMoney(total)} ${summaryLabel}</p>
    <div class="invoice-groups-scroll" style="display:flex;flex-direction:column;gap:10px;max-height:500px;overflow-y:auto;">
      ${groupOrder.map(key => {
        const group = groups[key];
        const rows = group.rows;
        const groupTotal = rows.reduce((sum,s) => sum + (s.total||0), 0);
        const endedLabel = tripEndedLabel(group.tripIds);
        return `
          <details class="items-details" style="border-top:none;padding-top:0;">
            <summary style="display:flex;justify-content:space-between;align-items:flex-start;font-size:calc(13px * var(--en-scale));padding:8px 0;">
              <span>
                <span style="display:block;">${escapeHtml(group.label)} <span class="tag-meta" style="font-weight:400;">(${rows.length})</span></span>
                ${endedLabel ? `<span class="tag-meta" style="display:block;font-weight:400;margin-top:2px;">${t('Trip ended')} ${endedLabel}</span>` : ''}
              </span>
              <span class="rprice">${fmtMoney(groupTotal)}</span>
            </summary>
            <div style="display:flex;flex-direction:column;gap:8px;margin-top:6px;">
              ${rows.map(rowHtml).join('')}
            </div>
          </details>
        `;
      }).join('')}
      ${invoiceList.length === 0 ? `<div class="empty" style="padding:16px 0;">${t("Nothing here right now.")}</div>` : ''}
    </div>
  `;
  document.getElementById('invoice-list-popup-close-btn').addEventListener('click', closeInvoiceListPopup);
  panelEl.querySelectorAll('[data-invoice-list-row]').forEach(b => b.addEventListener('click', () => {
    openInvoicePopup(b.dataset.invoiceListRow);
  }));
  // Accordion behavior: opening one route group collapses whichever other
  // one was already open, so only one is ever expanded at a time. The
  // native <details> "toggle" event fires for both opening and closing --
  // only react when this particular one just opened.
  const routeDetailsEls = panelEl.querySelectorAll('.items-details');
  routeDetailsEls.forEach(el => el.addEventListener('toggle', () => {
    if(!el.open) return;
    routeDetailsEls.forEach(other => { if(other !== el) other.open = false; });
  }));
}

// Re-runs whichever regenerator function was supplied when this popup was
// opened (e.g. "give me the current list of undelivered shipments") and
// re-renders with the fresh result -- so marking something delivered or
// paid from a detail popup stacked on top doesn't leave this list showing
// stale data underneath.
function refreshInvoiceListPopupInPlace(){
  if(!_invoiceListRegenerate) return;
  if(!document.getElementById('invoice-list-popup-overlay')) return;
  const { title, list } = _invoiceListRegenerate();
  renderInvoiceListPopupContent(title, list);
}

function closeInvoiceListPopup(){
  if(document.getElementById('invoice-list-popup-overlay')) unlockBodyScroll();
  document.getElementById('invoice-list-popup-overlay')?.remove();
  _invoiceListRegenerate = null;
}

function openFinishTripPopup(tripId){
  // Renamed from a local `t` -- that name shadowed the global t() translation
  // function for this entire function body, so every ${t("...")} call below
  // was silently trying to call the trip object as a function instead
  // (TypeError, thrown and swallowed before the popup ever rendered). This
  // bug predates any of this conversation's changes.
  const trip = (state.trips||[]).find(x => x.id === tripId);
  if(!trip) return;
  closeFinishTripPopup();
  lockBodyScroll();
  const tripShipments = state.shipments.filter(s => s.tripId === tripId);
  const undelivered = tripShipments.filter(s => s.status !== 'delivered' && s.status !== 'pending');
  const notLoaded = tripShipments.filter(s => s.status === 'pending').length;
  const overlay = document.createElement('div');
  overlay.id = 'finish-trip-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" id="finish-trip-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:440px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;">
        <h3 style="margin-bottom:2px;">${t("Finish Trip")}</h3>
        <button type="button" class="btn btn-ghost" id="finish-trip-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <label style="margin-bottom:8px;">${undelivered.length === 0 ? t('Everything on this trip was delivered.') : tf('{n} not delivered yet:', {n:undelivered.length})}</label>
      ${notLoaded ? `<div class="note" style="margin-bottom:12px;background:var(--warn-bg);color:var(--warn-ink);">${tf('Never loaded, will be removed from the list: {a}.', {a:notLoaded})}</div>` : ''}
      ${undelivered.length ? `
        <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px;">
          ${undelivered.map(s => `
            <div class="item-result-row" style="cursor:default;align-items:flex-start;">
              <span>
                <div>${escapeHtml(s.name)} \u2192 ${escapeHtml(s.receiverName || '\u2014')}</div>
                <div class="tag-meta" style="margin-top:2px;">${escapeHtml(s.island)}</div>
              </span>
              <span class="status-pill" style="font-size:calc(11px * var(--en-scale));padding:3px 8px;background:${s.paid?'#DFF7EC':'#FCE0E0'};color:${s.paid?'#15803D':'#C62828'};">Not Delivered \u2014 ${escapeHtml(s.paid ? 'Paid' : 'Unpaid')}</span>
            </div>
          `).join('')}
        </div>
      ` : ''}
      <div class="tag-actions">
        <button class="btn btn-primary" id="finish-trip-confirm-btn">${t("Finish Trip")}</button>
        <button class="btn btn-ghost" id="finish-trip-cancel-btn">${t("Cancel")}</button>
      </div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeFinishTripPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('finish-trip-popup-close-btn').addEventListener('click', closeFinishTripPopup);
  document.getElementById('finish-trip-cancel-btn').addEventListener('click', closeFinishTripPopup);
  document.getElementById('finish-trip-confirm-btn').addEventListener('click', () => {
    // Optimistic: mark it finished locally right away so the trip moves
    // off the active list instantly instead of waiting on the full
    // finishTrip() round-trip (which also cleans up shipments and syncs
    // to Google Sheets, so it's heavier than a simple field update).
    const localTrip = (state.trips || []).find(x => x.id === tripId);
    if(localTrip) localTrip.finished = true;
    closeFinishTripPopup();
    renderDashboard();
    finishTrip(tripId).then(() => {
      // Jump straight to the Dashboard once the trip is done -- any
      // shipment that's still undelivered or unpaid keeps showing there
      // (per the carry-over behavior) until the next trip starts, so
      // landing there directly surfaces exactly what still needs
      // attention instead of leaving the person on the now-empty Trips
      // screen.
      location.hash = 'dashboard';
    });
  });
}
function closeFinishTripPopup(){
  if(document.getElementById('finish-trip-popup-overlay')) unlockBodyScroll();
  document.getElementById('finish-trip-popup-overlay')?.remove();
}
// View & Copy Announcement popup -- shows the auto-generated announcement
// in an editable textarea (themed like the other popups) so it can be
// tweaked before copying, e.g. a last-minute note or a corrected number.
// Edits are optional: they're saved onto the trip as `announcementText`
// and reused next time this popup opens, but the popup always offers a
// "Reset to Auto-Generated" escape hatch back to buildAnnouncement(t).
function openAnnouncementPopup(tripId){
  const t = (state.trips||[]).find(x => x.id === tripId);
  if(!t) return;
  closeAnnouncementPopup();
  lockBodyScroll();
  const currentText = (typeof t.announcementText === 'string' && t.announcementText.length) ? t.announcementText : buildAnnouncement(t);
  const overlay = document.createElement('div');
  overlay.id = 'announcement-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" id="announcement-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:440px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;">
        <h3 style="margin-bottom:2px;">Announcement</h3>
        <button type="button" class="btn btn-ghost" id="announcement-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <p class="sub" style="margin-bottom:10px;">Edit if needed, then copy. Changes are saved to this trip.</p>
      <textarea id="announcement-popup-textarea" rows="12" style="font-family:'Figtree',sans-serif;font-size:calc(12.5px * var(--en-scale));">${escapeHtml(currentText)}</textarea>
      <div class="tag-actions" style="margin-top:12px;">
        <button class="btn btn-primary" id="announcement-copy-btn">Copy</button>
        <button class="btn btn-amber" id="announcement-save-btn">Save</button>
        <button class="btn btn-ghost" id="announcement-reset-btn">Reset to Auto-Generated</button>
      </div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeAnnouncementPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('announcement-popup-close-btn').addEventListener('click', closeAnnouncementPopup);

  const textarea = document.getElementById('announcement-popup-textarea');

  const persist = (text) => {
    const localTrip = (state.trips || []).find(x => x.id === tripId);
    if(localTrip) localTrip.announcementText = text;
    return withFreshTrips(l => {
      const ft = l.find(x => x.id === tripId);
      if(ft) ft.announcementText = text;
    });
  };

  document.getElementById('announcement-copy-btn').addEventListener('click', () => {
    const text = textarea.value;
    const copyBtn = document.getElementById('announcement-copy-btn');
    const finish = () => {
      const original = copyBtn.textContent;
      copyBtn.textContent = t('Copied!');
      setTimeout(() => { if(document.getElementById('announcement-copy-btn')) copyBtn.textContent = original; }, 1200);
    };
    // Fallback for webviews/browsers where the async Clipboard API is
    // blocked or unavailable (common in in-app browsers): select the
    // textarea contents and use the older execCommand('copy'), which
    // works off the same user gesture without needing clipboard-write
    // permission.
    const legacyCopy = () => {
      try{
        textarea.focus();
        textarea.select();
        textarea.setSelectionRange(0, textarea.value.length);
        const ok = document.execCommand('copy');
        if(ok){ finish(); return true; }
      }catch(e){}
      return false;
    };
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(finish).catch(() => {
        if(!legacyCopy()) alert(t('Could not copy \u2014 select the text and copy manually.'));
      });
    } else {
      if(!legacyCopy()){
        textarea.focus();
        textarea.select();
        alert(t('Select the text in the box and copy manually.'));
      }
    }
  });

  document.getElementById('announcement-save-btn').addEventListener('click', async () => {
    const saveBtn = document.getElementById('announcement-save-btn');
    saveBtn.textContent = t('Saving\u2026');
    await persist(textarea.value);
    if(document.getElementById('announcement-save-btn')){ saveBtn.textContent = 'Saved!'; setTimeout(() => { if(document.getElementById('announcement-save-btn')) saveBtn.textContent = 'Save'; }, 1200); }
    renderDashboard();
  });

  document.getElementById('announcement-reset-btn').addEventListener('click', async () => {
    const fresh = buildAnnouncement(t);
    textarea.value = fresh;
    await persist('');
    renderDashboard();
  });
}
function closeAnnouncementPopup(){
  if(document.getElementById('announcement-popup-overlay')) unlockBodyScroll();
  document.getElementById('announcement-popup-overlay')?.remove();
}
function renderDeliverOtherPopupContent(s, routeIslands, arrived){
  const arrivedIsKnownStop = arrived && routeIslands.includes(arrived);
  const arrivedIsManual = arrived && !routeIslands.includes(arrived);
  return `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;">
      <div>
        <h3 style="margin-bottom:2px;">${t("Wrong Island Detected")}</h3>
        <div class="tag-meta">${escapeHtml(s.id)} \u00b7 registered for ${escapeHtml(s.island)}</div>
      </div>
      <button type="button" class="btn btn-ghost" id="deliver-other-popup-close-btn" style="padding:8px 14px;">\u2715</button>
    </div>
    <div class="note" style="border-color:var(--amber);color:var(--ink-soft);margin-bottom:14px;">The boat has arrived at <strong>${escapeHtml(arrived || 'a different island')}</strong>, but this shipment was registered for <strong>${escapeHtml(s.island)}</strong>. Fill in the details below to deliver it here anyway.</div>
    <label>${t("Delivered at island")}</label>
    ${routeIslands.length ? `
      <select id="deliver-other-island-select">
        <option value="" disabled ${arrived ? '' : 'selected'}>Select island</option>
        ${routeIslands.map(isl => `<option value="${escapeHtml(isl)}" ${isl===arrived ? 'selected' : ''}>${escapeHtml(isl)}</option>`).join('')}
        <option value="__other" ${arrivedIsManual ? 'selected' : ''}>Other (type manually)</option>
      </select>
      <input type="text" id="deliver-other-island-manual" placeholder="${t("Island name")}" value="${arrivedIsManual ? escapeHtml(arrived) : ''}" style="display:${arrivedIsManual ? '' : 'none'};">
    ` : `
      <input type="text" id="deliver-other-island-manual" placeholder="e.g. Himandhoo" value="${escapeHtml(arrived||'')}">
    `}
    <label>${t("Reason (required)")}</label>
    <textarea id="deliver-other-note" rows="2" placeholder="Why is this being delivered somewhere other than ${escapeHtml(s.island)}?"></textarea>
    <label>${t("Receiver's name at this island (required)")}</label>
    <input type="text" id="deliver-other-rname">
    <label>${t("Receiver's mobile number (required)")}</label>
    <input type="tel" id="deliver-other-rmobile">
    <button class="btn btn-primary" id="deliver-other-confirm-btn" style="width:100%;margin-top:16px;">${t("Confirm Delivery")}</button>
  `;
}
function wireDeliverOtherPopup(s, routeIslands){
  document.getElementById('deliver-other-popup-close-btn').addEventListener('click', closeDeliverOtherPopup);
  const sel = document.getElementById('deliver-other-island-select');
  if(sel){
    sel.addEventListener('change', () => {
      const manual = document.getElementById('deliver-other-island-manual');
      if(manual) manual.style.display = sel.value === '__other' ? '' : 'none';
    });
  }
  const checkDeliverOtherMobile = wireMobileValidation('deliver-other-rmobile');
  document.getElementById('deliver-other-confirm-btn').addEventListener('click', async () => {
    const selEl = document.getElementById('deliver-other-island-select');
    const manualEl = document.getElementById('deliver-other-island-manual');
    const island = (selEl && selEl.value && selEl.value !== '__other') ? selEl.value : (manualEl ? manualEl.value.trim() : '');
    const note = document.getElementById('deliver-other-note').value.trim();
    const receiverName = document.getElementById('deliver-other-rname').value.trim();
    const receiverMobile = document.getElementById('deliver-other-rmobile').value.trim();
    if(!island || !note || !receiverName || !receiverMobile){
      alert(t('Island, reason, receiver name, and receiver mobile are all required for an off-island delivery.'));
      return;
    }
    if(!checkDeliverOtherMobile()) return;
    const btn = document.getElementById('deliver-other-confirm-btn');
    btn.disabled = true; btn.textContent = t('Saving\u2026');
    try{
      await markDeliveredOffIsland(s.id, { island, note, receiverName, receiverMobile });
    }catch(e){
      console.error('markDeliveredOffIsland failed', e);
      alert(t('Could not save this delivery. Check your connection and try again.'));
      btn.disabled = false; btn.textContent = t('Confirm Delivery');
      return;
    }
    closeDeliverOtherPopup();
  });
}


// Ranks catalog items by how often they've actually been loaded across all
// shipments (by total quantity), not alphabetically -- the item picker
// should surface what's commonly shipped first, since that's what saves
// the most taps day to day. Items never used yet fall back to
// alphabetical order among themselves, after everything that has history.
function sortedRatesByUsage(){
  const counts = {};
  (state.shipments || []).forEach(s => {
    (s.items || []).forEach(i => {
      counts[i.name] = (counts[i.name] || 0) + (i.qty || 1);
    });
  });
  return state.rates.slice().sort((a, b) => {
    const ca = counts[a.name] || 0;
    const cb = counts[b.name] || 0;
    if(cb !== ca) return cb - ca;
    return a.name.localeCompare(b.name);
  });
}



// Opens over the Log Items Loaded modal when "Add ... as a new item" is
// tapped after a search with no matches -- collects just the rate/price
// (the name is already known, from what was typed) then creates the
// catalog entry, adds it to this shipment's items, and closes back out
// to the loading form. lockBodyScroll/unlockBodyScroll nest safely on
// top of the loading modal's own lock (see _scrollLockCount), so this
// doesn't need any special-casing for being a popup-over-a-popup.
function openAddNewItemPopup(sid){
  const d = state.loadingDraft[sid];
  if(!d) return;
  const name = (d.itemSearch || '').trim();
  if(!name) return;
  closeAddNewItemPopup();
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'add-new-item-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2200;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" id="add-new-item-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:420px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:4px;">
        <h3 style="margin-bottom:2px;">${t("Set Rate for New Item")}</h3>
        <button type="button" class="btn btn-ghost" id="add-new-item-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <p class="sub" style="margin-bottom:14px;">${escapeHtml(name)}</p>
      <label>${t("Rate")}</label>
      <input type="text" inputmode="decimal" id="add-new-item-price" placeholder="0" style="margin-bottom:6px;">
      <div class="pin-error" id="add-new-item-error"></div>
      <div class="tag-actions" style="margin-top:8px;">
        <button class="btn btn-primary" id="add-new-item-confirm-btn">${t("Add Item")}</button>
        <button class="btn btn-ghost" id="add-new-item-cancel-btn">${t("Cancel")}</button>
      </div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeAddNewItemPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('add-new-item-close-btn').addEventListener('click', closeAddNewItemPopup);
  document.getElementById('add-new-item-cancel-btn').addEventListener('click', closeAddNewItemPopup);
  const priceInput = document.getElementById('add-new-item-price');
  priceInput.focus();
  const confirm = async () => {
    const errorEl = document.getElementById('add-new-item-error');
    const price = parseFloat(priceInput.value);
    if(isNaN(price) || price < 0){
      errorEl.textContent = t('Enter a valid rate.');
      return;
    }
    errorEl.textContent = '';
    const btn = document.getElementById('add-new-item-confirm-btn');
    btn.disabled = true;
    // Reuse an existing rate with this exact name if one somehow already
    // exists (e.g. added from another device moments ago), same
    // case-insensitive check the New Item row below already does --
    // otherwise this is a genuinely new catalog entry, tagged the same
    // way a bulk upload tags its items so it shows up under "New Items"
    // in Settings > Item Rates for the owner to notice.
    let rate = state.rates.find(r => r.name.trim().toLowerCase() === name.toLowerCase());
    if(!rate){
      rate = { id: 'rate-'+Date.now()+'-'+Math.random().toString(36).slice(2,8), name, price, uploadedAt: Date.now() };
      await withFreshRates(fresh => {
        const same = fresh.find(r => r.name.trim().toLowerCase() === name.toLowerCase());
        if(same) rate = same; else fresh.unshift(rate);
      });
    }
    const existing = d.items.find(i => i.id === rate.id);
    if(existing){ existing.qty += 1; }
    else { d.items.unshift({ id: rate.id, name: rate.name, price: rate.price, qty: 1 }); }
    d.itemSearch = '';
    closeAddNewItemPopup();
    renderDashboard();
  };
  document.getElementById('add-new-item-confirm-btn').addEventListener('click', confirm);
  priceInput.addEventListener('keydown', (e) => { if(e.key === 'Enter') confirm(); });
}
function closeAddNewItemPopup(){
  if(document.getElementById('add-new-item-popup-overlay')) unlockBodyScroll();
  document.getElementById('add-new-item-popup-overlay')?.remove();
}


// Tracks in-flight "Confirm Loaded" saves by shipment id, so the
// photo-attach handler can wait for the matching save to finish before
// starting its own -- see the race-condition note in takeCargoPhoto.
const pendingLoadConfirms = {};


// Scrolling the page while the on-screen keyboard is open closes it --
// matches how most native/mobile apps behave, and avoids the keyboard
// staying up (covering half the screen) while browsing elsewhere on the
// page. Deliberately touch-drag-based rather than a generic 'scroll'
// listener -- the browser fires scroll events for all sorts of reasons
// that aren't the person scrolling (e.g. auto-scrolling to keep the
// cursor visible while typing), and a plain scroll listener was closing
// the keyboard on every single keystroke because of that. Only a real
// finger-drag of a meaningful distance on the content area counts.
let _scrollDismissTouchY = null;
let _scrollDismissTarget = null;
document.addEventListener('touchstart', (e) => {
  const target = e.target.closest && e.target.closest('#panel, #gate-area');
  if(target){ _scrollDismissTouchY = e.touches[0].clientY; _scrollDismissTarget = target; }
}, { passive: true });
document.addEventListener('touchmove', (e) => {
  if(_scrollDismissTouchY === null) return;
  const dy = Math.abs(e.touches[0].clientY - _scrollDismissTouchY);
  if(dy > 15){
    const active = document.activeElement;
    if(active && ['INPUT','TEXTAREA','SELECT'].includes(active.tagName)) active.blur();
    _scrollDismissTouchY = null; // only trigger once per gesture, not on every move
  }
}, { passive: true });
document.addEventListener('touchend', () => { _scrollDismissTouchY = null; _scrollDismissTarget = null; });

// Collapses the header down to just a small logo, and the bottom nav
// away entirely, while scrolling down through a long list -- giving the
// content more room -- then restores both on scrolling back up or
// reaching near the top. Uses a real 'scroll' listener (rather than the
// touch-drag approach above) since this needs the actual scroll
// position/direction, not just "did a drag happen" -- but guards against
// the same spurious-scroll-while-typing issue noted above by skipping
// the toggle while a text field is focused, so it can't fight with
// someone mid-form-entry.
// Header collapse distance -- how many px of scroll it takes to go from
// fully expanded (--tp: 0) to fully collapsed (--tp: 1). Tied directly to
// scrollTop every scroll event fires, on Home only; every other tab keeps
// --tp pinned at 0 so its header never moves.
// --tp is now hard-pinned at 0 everywhere, including Home: the header no
// longer shrinks/fades on scroll at all, so this listener just keeps the
// "badge-tucked" un-toggled instead of running the collapse math it used
// to. Left in place (rather than removed outright) since badge-tucked and
// --tp are still read elsewhere (see the CSS above) -- this just never
// drives them past their resting state now.
const HOME_HEADER_COLLAPSE_DISTANCE = 90;
document.addEventListener('scroll', (e) => {
  const target = e.target;
  if(!target || (target.id !== 'panel' && target.id !== 'gate-area')) return;
  const shell = document.querySelector('.shell');
  if(!shell) return;
  shell.style.setProperty('--tp', '0');
  shell.classList.remove('badge-tucked');
}, true);

// Resizes and re-compresses a captured photo before it ever touches the
// database -- raw camera photos are several MB each, and this data is stored
// inside one shared JSON blob for every shipment, so uncompressed photos
// would make the whole app slow to load for everyone, not just this record.
function compressImageToDataUrl(file, maxDim, quality){
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      img.onerror = reject;
      img.onload = () => {
        let { width, height } = img;
        if(width > height && width > maxDim){ height = Math.round(height * (maxDim/width)); width = maxDim; }
        else if(height > maxDim){ width = Math.round(width * (maxDim/height)); height = maxDim; }
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// ---------------- Transfer slip verification ----------------
// Every place in the app where an owner/org attaches a bank-transfer
// screenshot as proof of payment (Upgrade to Pro's BML/MIB tabs, and the
// Request Additional Boat screenshot) runs the uploaded image through this
// same check before it's ever sent to the server. It OCRs the slip image
// client-side (Tesseract.js, lazy-loaded only the first time it's actually
// needed) and confirms three things against what's configured on this
// device/org: the amount is exactly the required MVR 500, the "To" account
// number on the slip matches the relevant BML/MIB account set by the Super
// Admin, and the slip's own transaction date/time is within 15 minutes of
// the moment the person pressed to start that particular transfer (BML/MIB
// tab tap, or opening the Request Additional Boat form) -- not just "recent"
// in general, since a stale but real slip from days ago shouldn't pass either.
// Recognizes the three real slip layouts in use: the BML app's own
// confirmation screen, an MIB-to-MIB "Transfer Successful" screenshot, and
// an MIB "Favara" cross-bank transfer screenshot (whose own "Bank" field
// says which bank the money actually landed in). Dark-mode screenshots of
// any of these are read the same way -- only the colours differ, not the
// text OCR reads.
let _tesseractLoadPromise = null;
function loadTesseractLib(){
  if(window.Tesseract) return Promise.resolve(window.Tesseract);
  if(_tesseractLoadPromise) return _tesseractLoadPromise;
  _tesseractLoadPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/lib/tesseract.js';
    s.onload = () => resolve(window.Tesseract);
    s.onerror = () => reject(new Error('Failed to load OCR library'));
    document.head.appendChild(s);
  });
  return _tesseractLoadPromise;
}
async function ocrTransferSlipImage(file){
  const Tesseract = await loadTesseractLib();
  const { data } = await Tesseract.recognize(file, 'eng', { workerPath: '/lib/tesseract-worker.js', workerBlobURL: false });
  return (data && data.text) || '';
}
// Turns raw OCR text into {format, slipBank, amount, toAccount, dateObj},
// or null if it doesn't look like any of the three recognized slip layouts.
function parseTransferSlipText(rawText){
  const text = String(rawText || '').replace(/\r/g, '');
  const upper = text.toUpperCase();
  // The MIB app stamps every slip it produces with its own "MALDIVES
  // ISLAMIC BANK" footer/logo -- regardless of which bank the money
  // actually lands in (a same-bank "MIB Transfer", a cross-bank "Favara"
  // transfer, or a cross-bank "Quick Transfer" all carry that same
  // footer). So the footer only tells us the slip came from the MIB app,
  // never the destination bank -- that's only ever trustworthy from the
  // slip's own "Bank" row, read below, regardless of what the
  // Transaction Type label says.
  const isMibApp = upper.includes('MALDIVES ISLAMIC BANK');
  const isBmlApp = !isMibApp && (upper.includes('BANK OF MALDIVES') || (upper.includes('REFERENCE') && upper.includes('TRANSACTION DATE')));
  let format = null;
  if(isMibApp) format = 'mib_app';
  else if(isBmlApp) format = 'bml_app';
  if(!format) return null;

  let slipBank = null;
  if(format === 'bml_app'){
    slipBank = 'bml';
  } else if(format === 'mib_app'){
    const bankMatch = text.match(/Bank\s*[:\-]?\s*([A-Za-z .]+)/i);
    if(bankMatch){
      const b = bankMatch[1].toUpperCase();
      if(b.includes('ISLAMIC')) slipBank = 'mib';
      else if(b.includes('BML') || b.includes('MALDIVES')) slipBank = 'bml';
    }
  }

  let amount = null;
  const amtMatch = text.match(/MVR\s*[:\-]?\s*([\d,]+\.\d{2})/i) || text.match(/([\d,]+\.\d{2})\s*MVR/i);
  if(amtMatch) amount = parseFloat(amtMatch[1].replace(/,/g, ''));

  let toAccount = null;
  const toIdx = text.search(/\bTo\b/i);
  if(toIdx !== -1){
    const windowText = text.slice(toIdx, toIdx + 150);
    const digitMatch = windowText.match(/\d[\d\s]{6,20}\d/);
    if(digitMatch) toAccount = digitMatch[0].replace(/\s+/g, '');
  }

  let dateObj = null;
  let m = text.match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/);
  if(m){
    dateObj = new Date(parseInt(m[3],10), parseInt(m[2],10)-1, parseInt(m[1],10), parseInt(m[4],10), parseInt(m[5],10));
  } else {
    m = text.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
    if(m) dateObj = new Date(parseInt(m[1],10), parseInt(m[2],10)-1, parseInt(m[3],10), parseInt(m[4],10), parseInt(m[5],10), parseInt(m[6],10));
  }

  return { format, slipBank, amount, toAccount, dateObj };
}
// Draws the image onto a canvas and inverts every pixel's RGB -- turns a
// light-text-on-dark-background screenshot into dark-text-on-light, which
// OCR reads far more reliably. Only used as a fallback (see readTransferSlip
// below) since it costs an extra OCR pass.
function invertImageColorsToBlob(file){
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      img.onerror = reject;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width; canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = imgData.data;
        for(let i = 0; i < d.length; i += 4){
          d[i] = 255 - d[i];
          d[i+1] = 255 - d[i+1];
          d[i+2] = 255 - d[i+2];
        }
        ctx.putImageData(imgData, 0, 0);
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('toBlob failed')), 'image/png');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
async function readTransferSlip(file){
  let text;
  try{ text = await ocrTransferSlipImage(file); }
  catch(e){ console.error('Transfer slip OCR failed', e); return null; }
  let parsed = parseTransferSlipText(text);
  if(!parsed){
    // Dark-mode screenshots (light text on a dark panel -- e.g. the MIB
    // app's dark theme) often read poorly for OCR, which is trained on
    // dark text on a light background. Before giving up, retry once with
    // the image's colors inverted.
    try{
      const inverted = await invertImageColorsToBlob(file);
      const text2 = await ocrTransferSlipImage(inverted);
      parsed = parseTransferSlipText(text2);
    }catch(e){
      console.error('Inverted-image OCR retry failed', e);
    }
  }
  return parsed;
}
// Pure comparison against an already-known expected bank -- used once we
// know which account (BML or MIB) the slip is supposed to be proving payment
// into.
function validateParsedTransferSlip(parsed, opts){
  if(!parsed || !parsed.slipBank){
    return { valid:false, reason: t('This doesn\u2019t look like a supported transfer slip.') };
  }
  if(parsed.slipBank !== opts.expectedBank){
    return { valid:false, reason: t('This slip isn\u2019t a transfer into the correct account.') };
  }
  if(parsed.amount == null || Math.abs(parsed.amount - opts.expectedAmount) > 0.001){
    return { valid:false, reason: t('The amount on the slip doesn\u2019t match the required amount.') };
  }
  const expectedDigits = String(opts.expectedAccountNumber || '').replace(/\D/g, '');
  const slipDigits = String(parsed.toAccount || '').replace(/\D/g, '');
  if(!expectedDigits || !slipDigits || slipDigits !== expectedDigits){
    return { valid:false, reason: t('The destination account number on the slip doesn\u2019t match.') };
  }
  if(!parsed.dateObj){
    return { valid:false, reason: t('Couldn\u2019t read the date/time on the slip.') };
  }
  const diffMinutes = Math.abs(parsed.dateObj.getTime() - opts.referenceTime) / 60000;
  if(diffMinutes > (opts.windowMinutes || 15)){
    return { valid:false, reason: t('The date/time on the slip is outside the allowed 15-minute window.') };
  }
  return { valid:true };
}
// Used where the expected bank is already fixed (the person picked the BML
// or MIB tab before uploading).
async function checkTransferSlip(file, opts){
  const parsed = await readTransferSlip(file);
  if(!parsed) return { valid:false, reason: t('Couldn\u2019t read the transfer slip image. Try a clearer photo/screenshot.') };
  return validateParsedTransferSlip(parsed, opts);
}
// Used where no bank was picked up front (the Request Additional Boat form)
// -- accepts either BML or MIB, whichever the slip itself turns out to be.
async function checkTransferSlipAnyBank(file, opts){
  const parsed = await readTransferSlip(file);
  if(!parsed) return { valid:false, reason: t('Couldn\u2019t read the transfer slip image. Try a clearer photo/screenshot.') };
  const expectedAccountNumber = parsed.slipBank === 'mib' ? opts.mibAccountNumber : opts.bmlAccountNumber;
  return validateParsedTransferSlip(parsed, { expectedBank: parsed.slipBank, expectedAccountNumber, expectedAmount: opts.expectedAmount, referenceTime: opts.referenceTime, windowMinutes: opts.windowMinutes });
}
// Themed error popup for a rejected slip -- auto-dismisses after 6 seconds
// on its own, same as tapping the X or outside the panel does manually.
// Whichever way it closes, onDismiss() runs once to reset that upload area
// back to a fresh, empty state (no stale file left attached) rather than
// leaving the person to re-open the form themselves.
function showTransferSlipErrorPopup(reason, onDismiss){
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'slip-error-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2400;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-width:380px;width:100%;margin:0;position:relative;animation:invoice-pop-in 0.18s ease-out;">
      <button type="button" class="btn btn-ghost" id="slip-error-close-btn" style="position:absolute;top:10px;right:10px;padding:6px 11px;">\u2715</button>
      <h3 style="margin-bottom:6px;color:var(--red);">${t('Not a Valid Transfer Slip')}</h3>
      <p class="sub" style="margin-bottom:4px;">${escapeHtml(reason)}</p>
      <p class="sub" style="margin-bottom:0;">${t('Please upload a valid transfer slip.')}</p>
    </div>
  `;
  document.body.appendChild(overlay);
  let closed = false;
  const close = () => {
    if(closed) return;
    closed = true;
    clearTimeout(timer);
    overlay.remove();
    unlockBodyScroll();
    if(onDismiss) onDismiss();
  };
  const timer = setTimeout(close, 6000);
  document.getElementById('slip-error-close-btn').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if(e.target === overlay) close(); });
}

async function completeLoadConfirm(id){
  const draft = state.loadingDraft[id];
  if(!draft) return;
  const items = draft.items.filter(i => i.qty > 0).map(i => ({name:i.name, qty:i.qty, price:i.price}));
  if(items.length === 0) return;
  const total = items.reduce((sum,i) => sum + i.qty*i.price, 0);
  await withFreshShipments(list => {
    const s = list.find(x => x.id === id);
    if(!s) return;
    s.status = 'loaded'; s.items = items; s.total = total; s.loadedAt = new Date().toISOString();
    s.invoiceId = s.invoiceId || invoiceId();
    s.paid = s.paid || false;
  });
  delete state.loadingDraft[id];
  state.expandedShipmentIds.delete(id);
  syncShipmentToSheet(state.shipments.find(x => x.id === id));
  renderDashboard();
}

async function attachPhoto(id, photo){
  await withFreshShipments(list => {
    const s = list.find(x => x.id === id);
    if(s){ s.photo = photo; s.imageArchived = false; }
  });
  state.expandedShipmentIds.delete(id);
  renderDashboard();
}

// Called from the Trips tab: moves every 'loaded' shipment tied to this trip
// into 'in_transit' together, since the boat either has departed or hasn't --
// individual shipments don't depart separately.
async function markTripInTransit(tripId){
  let moved = 0;
  const now = new Date().toISOString();
  const setDeparted = gone => withFreshTrips(list => {
    const t = list.find(x => x.id === tripId);
    if(t) t.departed = gone;
  });
  // The trip goes first: the server refuses it for a boat that can't sail,
  // and then no cargo has been changed.
  await setDeparted(true);
  try{
    await withFreshShipments(list => {
      moved = 0;
      list.forEach(s => {
        if(s.tripId === tripId && s.status === 'loaded'){ s.status = 'in_transit'; s.inTransitAt = now; moved++; }
      });
    });
  }catch(e){
    await setDeparted(false).catch(err => console.error('could not take the departure back', err));
    throw e;
  }
  return moved;
}

/* ---------------- GPS auto-tracking (departure + arrival detection) ----------------
   Uses whichever phone the owner/staff taps "Start Location Tracking" on --
   normally the one physically kept on the boat -- to watch its GPS position
   against island coordinates saved in Trip Settings. When that phone moves
   more than GPS_DEPART_METERS from the trip's origin island, the trip is
   auto-marked in transit (same effect as tapping "Mark In Transit"). Once
   departed, each destination island with saved coordinates is checked in
   turn; coming within GPS_ARRIVE_METERS of one auto-sets it as the arrived
   island, the same as picking it from the "Boat arrived at" dropdown.

   Only the device that started tracking runs any of this (tracked via a
   localStorage flag, not shared app data) -- otherwise every phone with the
   app open would try to report its own location as the boat's. The trip
   status changes this produces ARE shared normally (via withFreshTrips),
   same as a manual tap, so every device sees them once they happen.

   A single raw GPS reading past the threshold isn't trusted on its own --
   phones drift by tens of meters even standing still, especially near a
   jetty. GPS_CONFIRM_READINGS consecutive readings, each at least
   GPS_CONFIRM_GAP_MS apart, must agree before anything is auto-changed. */
const GPS_DEPART_METERS = 500;
const GPS_ARRIVE_METERS = 350;
const GPS_CONFIRM_READINGS = 3;
const GPS_CONFIRM_GAP_MS = 20000;
const GPS_TRACKING_STORAGE_KEY = 'seafare_gps_tracking_trip_id';

let gpsWatchId = null;
let gpsTrackingTripId = null;
let gpsDepartConfirm = [];      // timestamps of consecutive over-threshold readings since departure
let gpsArriveConfirm = {};      // { islandName: [timestamps] } since arrival

function haversineMeters(lat1, lon1, lat2, lon2){
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// Accepts a plain "lat, lng" pair or a pasted Google Maps URL/link (which
// carries the coordinates as @lat,lng,... or !3dlat!4dlng in the URL) and
// pulls the first coordinate pair out of it. Returns null if none found --
// this is deliberately just regex extraction, no network geocoding call,
// so it works offline and needs no API key.
function parseLatLngFromText(str){
  if(!str) return null;
  const s = String(str).trim();
  let m = s.match(/(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  if(!m) m = s.match(/!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  if(!m) return null;
  const lat = parseFloat(m[1]), lng = parseFloat(m[2]);
  if(isNaN(lat) || isNaN(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

// Every island name the boat is known to touch, from its saved routes --
// shared between the New Trip origin/destination pickers and the Island
// Locations editor in Trip Settings so both list the same islands.
function getAllKnownIslands(){
  const boatRoutes = state.settings.routes || [];
  return [...new Set([
    ...boatRoutes.map(r => r.origin),
    ...boatRoutes.flatMap(r => r.destinations || [])
  ])];
}

function isGpsTrackingThisDevice(tripId){
  return gpsTrackingTripId === tripId;
}

function startGpsTracking(tripId){
  if(!navigator.geolocation){ alert(t('This device/browser can\'t get GPS location.')); return; }
  const trip = (state.trips||[]).find(x => x.id === tripId);
  if(!trip){
    showMessageBox(t('No Trip Found'), t("This trip couldn't be found, so GPS tracking can't start. Add or select a trip first."));
    return;
  }
  const coords = state.settings.islandCoords || {};
  const hasOrigin = !!coords[trip.origin];
  const hasAnyDest = (trip.destinations||[]).some(isl => coords[isl]);
  if(!hasOrigin && !hasAnyDest){
    showMessageBox(t('Location Needed'), t('Set island locations for this route in Trip Settings first, so GPS tracking knows what to check distance against.'));
    return;
  }
  stopGpsTracking();
  gpsTrackingTripId = tripId;
  gpsDepartConfirm = [];
  gpsArriveConfirm = {};
  try{ localStorage.setItem(GPS_TRACKING_STORAGE_KEY, tripId); }catch(e){}
  gpsWatchId = navigator.geolocation.watchPosition(
    pos => handleGpsUpdate(tripId, pos),
    err => { console.error('GPS watch error', err); },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 25000 }
  );
  renderDashboard();
}

function stopGpsTracking(){
  if(gpsWatchId != null){ navigator.geolocation.clearWatch(gpsWatchId); }
  gpsWatchId = null;
  gpsTrackingTripId = null;
  gpsDepartConfirm = [];
  gpsArriveConfirm = {};
  try{ localStorage.removeItem(GPS_TRACKING_STORAGE_KEY); }catch(e){}
}

// Resumes tracking after a page reload if this same device was mid-trip
// tracking before -- the watchPosition itself never survives a reload,
// only the "which trip was I tracking" flag does. Won't resume across app
// backgrounding on iOS since the tab can be fully suspended; the person
// needs to reopen the app for that.
function resumeGpsTrackingIfAny(){
  let savedTripId = null;
  try{ savedTripId = localStorage.getItem(GPS_TRACKING_STORAGE_KEY); }catch(e){}
  if(!savedTripId) return;
  const trip = (state.trips||[]).find(x => x.id === savedTripId);
  if(!trip || trip.finished || !isProAccount()){
    try{ localStorage.removeItem(GPS_TRACKING_STORAGE_KEY); }catch(e){}
    return;
  }
  startGpsTracking(savedTripId);
}

async function handleGpsUpdate(tripId, pos){
  const trip = (state.trips||[]).find(x => x.id === tripId);
  if(!trip || trip.finished){ stopGpsTracking(); return; }
  const coords = state.settings.islandCoords || {};
  const now = Date.now();
  const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };

  if(!trip.departed){
    const origin = coords[trip.origin];
    if(!origin) return;
    const dist = haversineMeters(here.lat, here.lng, origin.lat, origin.lng);
    if(dist > GPS_DEPART_METERS){
      gpsDepartConfirm = gpsDepartConfirm.filter(ts => now - ts < GPS_CONFIRM_GAP_MS * GPS_CONFIRM_READINGS * 2);
      const last = gpsDepartConfirm[gpsDepartConfirm.length - 1];
      if(!last || now - last >= GPS_CONFIRM_GAP_MS) gpsDepartConfirm.push(now);
      if(gpsDepartConfirm.length >= GPS_CONFIRM_READINGS){
        gpsDepartConfirm = [];
        let moved = 0;
        const tripShipments = state.shipments.filter(s => s.tripId === tripId);
        try{
          moved = await markTripInTransit(tripId);
        }catch(e){
          console.error('Auto markTripInTransit failed', e);
          // Held back by a fault or repair: the Trip screen says so, and the
          // next readings try again.
          if(e.status === 423 && await window.loadFleetBoat?.() && state.tab === 'dashboard' && !state.addCustomerOpen) renderDashboard();
          return;
        }
        trip.departed = true;
        downloadTripManifest(trip, tripShipments);
        alert(`${t('GPS detected departure \u2014 trip marked in transit automatically.')} ${moved} ${t('shipment(s) updated.')}`);
        renderDashboard();
      }
    } else {
      gpsDepartConfirm = [];
    }
  } else {
    for(const isl of (trip.destinations||[])){
      if(trip.arrivedIsland === isl) continue;
      const dest = coords[isl];
      if(!dest) continue;
      const dist = haversineMeters(here.lat, here.lng, dest.lat, dest.lng);
      if(dist <= GPS_ARRIVE_METERS){
        const list = gpsArriveConfirm[isl] || [];
        const last = list[list.length - 1];
        if(!last || now - last >= GPS_CONFIRM_GAP_MS) list.push(now);
        gpsArriveConfirm[isl] = list;
        if(list.length >= GPS_CONFIRM_READINGS){
          gpsArriveConfirm[isl] = [];
          trip.arrivedIsland = isl;
          trip.arrivedAt = new Date().toISOString();
          renderDashboard();
          try{
            await withFreshTrips(l => {
              const fresh = l.find(x => x.id === tripId);
              if(fresh){ fresh.arrivedIsland = isl; fresh.arrivedAt = trip.arrivedAt; }
            });
          }catch(e){ console.error('Auto arrival save failed', e); }
          alert(`${t('GPS detected arrival at')} ${isl}.`);
          renderDashboard();
        }
      } else {
        gpsArriveConfirm[isl] = [];
      }
    }
  }
}

/* ---------------- Pro subscription gate + upgrade popup ----------------
   Free accounts get one boat, and GPS auto-tracking is off. Everything about Pro
   status lives on this boat's own settings (the same generic per-boat
   settings storage islandCoords/routes/etc. already use) -- there's no
   separate billing backend here, so:
     isPro            -- boolean, set by the Super Admin once a transfer's confirmed
     proStartedAt     -- ISO date the current 30-day period began
     proExpiresAt     -- ISO date that period ends (proStartedAt + 30 days)
     proRequestPending -- true from the moment the owner taps "I've Paid" until
                          Super Admin approves it (which clears it)
     proRequestedAt   -- ISO date of the most recent request, informational
   isProAccount() is expiry-aware on purpose -- once proExpiresAt passes
   with no renewal, Pro features lock again automatically without needing
   an admin to manually revoke anything. */
// Off for now: everybody has the whole app and Pro isn't mentioned. To sell it
// again turn this on, and PRO_ON in plans.js on the server with it.
const PRO_ON = false;
function isProAccount(){
  if(!PRO_ON) return true;
  const s = state.settings || {};
  if(!s.isPro) return false;
  if(s.proExpiresAt && new Date(s.proExpiresAt).getTime() <= Date.now()) return false;
  return true;
}
// Same check, but from the Org Dashboard screen's own org-level data
// (state.orgData, set at org login/signup) rather than a specific boat's
// settings -- used before a specific boat's dispatch app (and therefore
// state.settings) has been opened, e.g. the "Request Additional Boat" flow.
function isOrgPro(){
  if(!PRO_ON) return true;
  const o = state.orgData || {};
  if(!o.isPro) return false;
  if(o.proExpiresAt && new Date(o.proExpiresAt).getTime() <= Date.now()) return false;
  return true;
}
function proDaysLeft(){
  const s = state.settings || {};
  if(!s.proExpiresAt) return null;
  return (new Date(s.proExpiresAt).getTime() - Date.now()) / 86400000;
}

// Marks (on this device, for this boat) that a Pro payment is in flight
// and the person hasn't actually seen the "Pro is now active" confirmation
// for it yet -- set the moment they submit a bank-transfer request or open
// a Swipe payment link, cleared once showProActivatedAnimation() has
// actually played for them. This is what makes Pro activation reliably
// *seen*, not just applied, even when the confirming event (Super Admin
// approving the transfer, or Swipe confirming the payment) happens while
// they're not looking at this tab at all -- mid-payment in the Swipe app,
// or with the browser/app closed entirely overnight waiting on the Super
// Admin. See checkProActivationAck(), run once per app open from
// renderDashboard() the same way checkProExpiryWarning() is: if this flag
// is still set next time they open the app AND isProAccount() is now
// true, that's exactly the "it went through while I was away" case, and
// the confirmation they missed gets shown right then instead of silently
// never appearing.
function proAckPendingKey(){
  return `sf_pro_ack_pending:${CURRENT_BOAT_ID || 'x'}`;
}
function markProAckPending(){
  try{ localStorage.setItem(proAckPendingKey(), '1'); }catch(e){}
}
function clearProAckPending(){
  try{ localStorage.removeItem(proAckPendingKey()); }catch(e){}
}
// Separate from the pending-request flag above -- this just remembers
// whether THIS device last saw this boat as Pro or not, so a Pro grant
// with no request behind it at all (Super Admin just switches it on as a
// courtesy, nobody ever submitted a transfer or opened a Swipe link)
// still gets caught. Without this, checkProActivationAck() below would
// only ever fire for request-based grants, since markProAckPending() is
// only ever called from submitProRequest()/renderSwipeAccountBody().
function proLastStateKey(){
  return `sf_pro_last_state:${CURRENT_BOAT_ID || 'x'}`;
}
let _proActivationAckCheckedThisLoad = false;
// Run once per app open, from renderDashboard() the same way
// checkProExpiryWarning() is. Two independent reasons this device might
// owe the person a "Pro is now active" moment it hasn't shown yet:
//   1. It knows it's mid-request (proAckPendingKey) -- covers Super Admin
//      approving a submitted transfer, or a Swipe payment completing,
//      while this tab wasn't open to catch it live.
//   2. This boat just flipped from not-Pro to Pro since the last time
//      this device checked (proLastStateKey), with NO request pending at
//      all -- covers a Super Admin granting Pro unprompted, which #1
//      alone would never catch.
// Either way, the animation is due. A brand-new device's very first
// check on an org that's already Pro just records that silently instead
// of firing -- nothing "just changed" from that device's point of view,
// so popping the animation there would be a false alarm, not a catch-up.
async function checkProActivationAck(){
  if(!PRO_ON || _proActivationAckCheckedThisLoad) return;
  _proActivationAckCheckedThisLoad = true;
  const nowPro = isProAccount();
  let pending = false;
  try{ pending = localStorage.getItem(proAckPendingKey()) === '1'; }catch(e){}
  let lastKnown = null;
  try{ lastKnown = localStorage.getItem(proLastStateKey()); }catch(e){}
  const justWentPro = nowPro && lastKnown !== null && lastKnown !== 'pro';
  try{ localStorage.setItem(proLastStateKey(), nowPro ? 'pro' : 'free'); }catch(e){}
  if(!nowPro || !(pending || justWentPro)) return;
  clearProAckPending();
  await showProActivatedAnimation();
}

// Fetched fresh from the server every time the Upgrade to Pro popup opens
// (see openUpgradeToProPopup) rather than hardcoded, so a Super Admin
// editing these in Admin Settings takes effect for every owner immediately
// -- no separate deploy needed to change a bank account number.
let _proBankAccounts = null;
// Set once per popup open (see openUpgradeToProPopup) and consumed by
// renderUpgradeToProAccountBody() the moment the person actually taps the
// BML or MIB tab -- see the comments there and on the popup markup for why
// this isn't rendered immediately on open anymore.
let _proAlreadyRequested = false;
// Timestamp of the moment the person actually tapped the BML or MIB tab
// (see wireUpgradeToProAccountTabs) -- the transfer slip's own date/time
// must land within 15 minutes of this, not just "recently".
let _proTransferSelectedAt = null;
// Same idea for the Request Additional Boat form's screenshot -- set the
// moment that form is opened (see the request-boat-toggle-btn handler).
let _boatRequestOpenedAt = null;
async function fetchProBankAccounts(){
  try{
    const res = await fetch(`${API_BASE}/api/pro-bank-accounts`);
    const data = await res.json();
    if(data.ok && data.accounts) return data.accounts;
  }catch(e){
    console.error('fetchProBankAccounts failed', e);
  }
  return { bml:{name:'',number:''}, mib:{name:'',number:''} };
}
// Display-only -- must match SWIPE_PRO_AMOUNT on the server (defaults to
// 500 there too if unset). Only affects the wording shown before the link
// is created; the actual amount charged always comes from the server.
const SWIPE_PRO_DISPLAY_AMOUNT = 500;
// Same idea for the RedotPay "Pay by Crypto" tab -- must match
// REDOTPAY_PRO_AMOUNT / REDOTPAY_PRO_CURRENCY on the server (defaults to
// 35 USD there too if unset).
const REDOTPAY_PRO_DISPLAY_AMOUNT = 35;
const REDOTPAY_PRO_DISPLAY_CURRENCY = 'USD';

// Records that this boat has paid and is waiting on Super Admin to flip
// it to Pro -- the actual "notify the admin" step, since there's no push
// notification backend wired up here (see the Super Admin side of this
// same feature, which polls each boat's own settings for this flag
// instead of a dedicated notifications feed).
// Records the payment locally (so this device's own popup + the Super
// Admin per-boat Pro block both show "pending" right away, even if the
// call below fails or hasn't been deployed yet) AND, separately, asks the
// backend to create a real notification the Super Admin's existing
// Notifications tab already shows with a badge -- same pattern as the
// "Request Additional Boat" flow's POST /api/boat-requests. See
// BACKEND-CHANGES-NEEDED.md for the exact endpoint this expects
// (POST /api/pro-requests) -- until that endpoint exists server-side,
// this call harmlessly fails and the local flag above is all that
// tracks the request (as it did before this endpoint was specified).
// Records the payment locally (so this device's own popup + the Super
// Admin per-boat Pro block both show "pending" right away, even if the
// call below fails or hasn't been deployed yet) AND, separately, asks the
// backend to create a real notification the Super Admin's existing
// Notifications tab already shows with a badge -- same pattern as the
// "Request Additional Boat" flow's POST /api/boat-requests. See
// BACKEND-CHANGES-NEEDED.md for the exact endpoint this expects
// (POST /api/pro-requests) -- until that endpoint exists server-side,
// this call harmlessly fails and the local flag above is all that
// tracks the request (as it did before this endpoint was specified).
// The transfer slip itself doesn't depend on that endpoint at all --
// it's stored on this boat's own settings (proRequestScreenshot), the
// same safe generic per-boat storage everything else here uses, so
// Super Admin can already see it (and, on approval, it gets deleted --
// see adminApproveProForOrganization) with zero backend changes needed.
async function submitProRequest(screenshotDataUrl){
  await withFreshSettings(fresh => {
    fresh.proRequestPending = true;
    fresh.proRequestedAt = new Date().toISOString();
    fresh.proRequestScreenshot = screenshotDataUrl || null;
  });
  markProAckPending();
  try{
    await api('/api/pro-requests', { method: 'POST', body: { boatId: CURRENT_BOAT_ID } });
  }catch(e){
    console.error('pro-request notification call failed (backend endpoint may not exist yet)', e);
  }
}

// Small "here's what this feature is" nudge shown when a free-plan
// account taps something Pro-gated (dark mode, more than 2 staff, GPS
// tracking, etc.), instead of dropping straight into the payment popup.
// One shared popup, one shared shape -- the only thing that changes per
// call site is the sentence naming that specific feature. "Upgrade to
// Pro" here just closes this and opens the real payment popup above.
function openProFeatureRequiredPopup(featureText){
  const canUpgrade = authRole() === 'owner';
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'pro-feature-required-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2200;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-width:380px;width:100%;margin:0;animation:invoice-pop-in 0.18s ease-out;position:relative;text-align:center;">
      <button type="button" class="btn btn-ghost" id="pro-feature-required-close-btn" style="position:absolute;top:14px;right:14px;padding:6px 11px;">\u2715</button>
      <div class="plan-tier-icon pro" style="margin:0 auto 14px;">
        <svg viewBox="0 0 24 24" fill="none" stroke="var(--amber)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS.crown}</svg>
      </div>
      <h3 style="margin-bottom:8px;">${t('Pro Feature')}</h3>
      <p class="sub" style="margin-bottom:18px;">${escapeHtml(featureText)}</p>
      ${canUpgrade ? `<button class="btn btn-primary" id="pro-feature-required-upgrade-btn" style="width:100%;">${t('Upgrade to Pro')}</button>`
        : `<div class="note">${t('Only the boat owner can upgrade. Ask them to do it from their phone.')}</div>`}
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => { overlay.remove(); unlockBodyScroll(); };
  overlay.addEventListener('click', (e) => { if(e.target === overlay) close(); });
  document.getElementById('pro-feature-required-close-btn').addEventListener('click', close);
  document.getElementById('pro-feature-required-upgrade-btn')?.addEventListener('click', () => {
    close();
    openUpgradeToProPopup();
  });
}

// Same themed overlay+panel every other popup in this app uses (invoice,
// cash payment, announcement, etc.) so this doesn't look like a bolted-on
// paywall -- and the BML/MIB switcher reuses .sub-tabs, the same
// segmented-tab look used for the Reports date range and Settings
// sub-tabs, rather than inventing a new tab style just for this. Doubles
// as the renewal popup (see openProExpiryWarningPopup) -- same accounts,
// same "I've Paid" button, just opened at a different moment.
//
// Captures exactly where this was opened from (_proUpgradeReturnContext)
// so that once payment clears, handleProPaymentConfirmed() can land the
// person back on that same screen -- whether that's the Org Dashboard's
// "add a boat" flow, the GPS-tracking prompt on Home, the routes/trip
// settings page, the language toggle inside Settings, or anywhere else
// Upgrade to Pro can be triggered from. The popup itself is just an
// overlay on top of the page -- it never touches the underlying screen's
// state -- so whatever was there before opening it is still there
// afterwards; this just remembers which tab to redraw once Pro is live.
function openUpgradeToProPopup(){
  closeUpgradeToProPopup();
  _proUpgradeReturnContext = { entryMode: state.entryMode, tab: state.tab, settingsTab: state.settingsTab };
  lockBodyScroll();
  const alreadyRequested = !!(state.settings && state.settings.proRequestPending);
  const overlay = document.createElement('div');
  overlay.id = 'upgrade-pro-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2200;display:flex;align-items:center;justify-content:center;padding:20px;';
  // Single card, not the separate plan-summary card from the Choose-a-Plan
  // screen (see planCard()) -- just this one payment card, reusing its
  // ".pro" amber-outline treatment and adding the small crown badge on top,
  // per the actual ask: restyle this card, don't stack a second one above it.
  overlay.innerHTML = `
    <div id="upgrade-pro-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:420px;margin:0;animation:invoice-pop-in 0.18s ease-out;position:relative;">
      <div class="plan-card pro">
        <button type="button" class="btn btn-ghost" id="upgrade-pro-popup-close-btn" style="position:absolute;top:14px;right:14px;padding:6px 11px;">\u2715</button>
        <div class="plan-tier-icon pro" style="margin-bottom:14px;">
          <svg viewBox="0 0 24 24" fill="none" stroke="var(--amber)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS.crown}</svg>
        </div>
        <p class="sub" style="margin-bottom:16px;font-size:11px;font-weight:500;">${t('To Upgrade to pro version pay MVR 500 by transfer or Swipe, or pay by crypto.')}</p>
        <div class="sub-tabs" id="upgrade-pro-account-tabs">
          <button data-pro-account-tab="bml"><img src="data:image/png;base64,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" alt="" style="height:1em;width:1em;object-fit:contain;vertical-align:-0.15em;margin-right:5px;border-radius:2px;">${t('BML Account')}</button>
          <button data-pro-account-tab="mib"><img src="data:image/png;base64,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" alt="" style="height:1em;width:1em;object-fit:contain;vertical-align:-0.15em;margin-right:5px;border-radius:2px;">${t('MIB Account')}</button>
          <button data-pro-account-tab="swipe"><img src="data:image/png;base64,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" alt="" style="height:1.3em;width:auto;object-fit:contain;vertical-align:-0.35em;margin-right:5px;border-radius:2px;">${t('Pay by Swipe')}</button>
          <button data-pro-account-tab="redotpay"><img src="data:image/png;base64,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" alt="" style="height:1em;width:1em;object-fit:contain;vertical-align:-0.15em;margin-right:5px;border-radius:2px;">${t('Pay by Crypto')}</button>
        </div>
        <div id="upgrade-pro-account-body"><div class="empty" style="padding:16px 0;">${t('Choose a payment method above.')}</div></div>
        <div id="upgrade-pro-request-area" style="margin-top:14px;"></div>
      </div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeUpgradeToProPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('upgrade-pro-popup-close-btn').addEventListener('click', closeUpgradeToProPopup);
  wireUpgradeToProAccountTabs();
  _proAlreadyRequested = alreadyRequested;
  // Bank accounts are still fetched right away in the background so
  // they're ready the instant BML/MIB is actually tapped -- see the
  // .then() below, and renderUpgradeToProAccountBody() which is now the
  // only place any tab's content (including the account-info +
  // screenshot form) gets rendered, triggered by the tab click itself
  // rather than unconditionally here on open.
  fetchProBankAccounts().then(accounts => {
    _proBankAccounts = accounts;
    // The popup may have been closed (or a different tab picked) while
    // this was in flight -- only render if it's still open and still on
    // a bml/mib-type tab that's actually been selected.
    if(!document.getElementById('upgrade-pro-account-body')) return;
    const activeTab = document.querySelector('#upgrade-pro-account-tabs .active');
    if(activeTab && activeTab.dataset.proAccountTab !== 'swipe' && activeTab.dataset.proAccountTab !== 'redotpay'){
      renderUpgradeToProAccountBody(activeTab.dataset.proAccountTab);
    }
  });
}

function closeUpgradeToProPopup(){
  stopSwipePaymentPolling();
  stopRedotPayPaymentPolling();
  stopBankTransferPolling();
  const overlay = document.getElementById('upgrade-pro-popup-overlay');
  if(overlay) unlockBodyScroll();
  overlay?.remove();
}

function wireUpgradeToProAccountTabs(){
  document.querySelectorAll('#upgrade-pro-account-tabs [data-pro-account-tab]').forEach(b => b.addEventListener('click', () => {
    stopSwipePaymentPolling();
    stopRedotPayPaymentPolling();
    document.querySelectorAll('#upgrade-pro-account-tabs [data-pro-account-tab]').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    if(b.dataset.proAccountTab === 'bml' || b.dataset.proAccountTab === 'mib'){
      _proTransferSelectedAt = Date.now();
    }
    renderUpgradeToProAccountBody(b.dataset.proAccountTab);
  }));
}

// The Swipe/RedotPay tabs render into the very same #upgrade-pro-account-body
// slot as BML/MIB below, instead of opening a second stacked popup on top of
// this one -- that used to double up the dark overlay (two translucent
// backdrops layered on each other) so the organization app behind looked
// noticeably darker/grayer than every other popup in the app. One panel,
// one overlay, same as everywhere else.
function renderUpgradeToProAccountBody(which){
  if(which === 'swipe'){
    stopRedotPayPaymentPolling(); stopBankTransferPolling();
    const reqArea = document.getElementById('upgrade-pro-request-area');
    if(reqArea) reqArea.innerHTML = '';
    renderSwipeAccountBody();
    return;
  }
  if(which === 'redotpay'){
    stopSwipePaymentPolling(); stopBankTransferPolling();
    const reqArea = document.getElementById('upgrade-pro-request-area');
    if(reqArea) reqArea.innerHTML = '';
    renderRedotPayAccountBody();
    return;
  }
  stopSwipePaymentPolling();
  stopRedotPayPaymentPolling();
  const body = document.getElementById('upgrade-pro-account-body');
  if(!body) return;
  if(!_proBankAccounts){
    body.innerHTML = `<div class="empty" style="padding:16px 0;">${t('Loading\u2026')}</div>`;
    return;
  }
  const a = _proBankAccounts[which] || _proBankAccounts.bml || { name:'', number:'' };
  body.innerHTML = `
    <div class="item-result-row" style="flex-direction:column;align-items:flex-start;gap:6px;">
      <div class="tag-meta">${t('Account Name')}: <strong>${escapeHtml(a.name)}</strong></div>
      <div class="tag-meta">${t('Account Number')}: <strong class="copy-number" data-copy-number="${escapeHtml(a.number)}" style="text-decoration:underline;cursor:pointer;">${escapeHtml(a.number)}</strong></div>
    </div>
    <div class="note" style="margin-top:12px;">${t('Tap the account number to copy it. After transferring, tap "I\u2019ve Paid" below so the Super Admin can confirm it.')}</div>
  `;
  body.querySelectorAll('[data-copy-number]').forEach(el => el.addEventListener('click', async (e) => {
    e.stopPropagation();
    const number = el.dataset.copyNumber;
    if(!number) return;
    const original = el.textContent;
    try{
      await navigator.clipboard.writeText(number);
      el.textContent = t('Copied!');
    }catch(err){
      el.textContent = t('Could not copy');
    }
    setTimeout(() => { el.textContent = original; }, 1200);
  }));
  // BML/MIB are the only tabs that ever need the screenshot-upload /
  // "I've Paid" form -- it wasn't rendered on popup open anymore (see
  // openUpgradeToProPopup), so this is where it actually appears now,
  // the moment one of these two tabs is picked.
  renderUpgradeToProRequestArea(_proAlreadyRequested, which);
}

// "Pay by Swipe" tab -- creates a real payment link via the server (which
// talks to Swipe with a server-side API key; the browser never sees it),
// then shows it with an Open + status line, right inside the same
// Upgrade-to-Pro panel the BML/MIB tabs use (see renderUpgradeToProAccountBody
// above) rather than a second popup stacked on top of it.
//
// Rather than polling on a timer while this tab just sits there (which
// could flip the status -- and pop the "Pro activated" animation --
// while the person isn't even looking at the screen, e.g. still over in
// the Swipe app or the pay.swipe.mv tab), the check instead fires the
// moment the person actually comes back to this tab: on 'visibilitychange'
// (tab regains focus) and plain window 'focus' (covers switching back
// into the same window/app on mobile). That's naturally when they'd
// expect to see whether it went through. The "Check Now" button is still
// there as a manual fallback. Since Pro lives on the organization, a
// confirmed payment here shows up for every boat, owner, manager, and
// staff under it -- not just this device or boat.
let _swipeProPaymentRef = null;
let _swipeProReturnHandler = null;
// Set by openUpgradeToProPopup() the moment the popup opens -- see there
// for why this (rather than re-reading live state) is what
// handleProPaymentConfirmed() below uses to decide where to return to.
let _proUpgradeReturnContext = null;
function stopSwipePaymentPolling(){
  if(_swipeProReturnHandler){
    document.removeEventListener('visibilitychange', _swipeProReturnHandler);
    window.removeEventListener('focus', _swipeProReturnHandler);
    _swipeProReturnHandler = null;
  }
  _swipeProPaymentRef = null;
}
// Same "check when they actually come back to the tab" approach as the
// Swipe polling above, but for a submitted bank-transfer request instead
// of a Swipe link -- there's no separate payment status endpoint for
// this path, so it just re-fetches this boat's own settings and checks
// isProAccount(); the Super Admin approving the transfer is what flips
// that server-side. Started the moment the "waiting for the Super Admin"
// note is shown (see renderUpgradeToProRequestArea) and stopped on popup
// close or once it's confirmed.
let _bankTransferReturnHandler = null;
function stopBankTransferPolling(){
  if(_bankTransferReturnHandler){
    document.removeEventListener('visibilitychange', _bankTransferReturnHandler);
    window.removeEventListener('focus', _bankTransferReturnHandler);
    _bankTransferReturnHandler = null;
  }
}
async function checkBankTransferProStatus(){
  try{
    state.settings = await loadSettings();
  }catch(e){ console.error('checkBankTransferProStatus failed', e); return; }
  if(isProAccount()){
    stopBankTransferPolling();
    await handleProPaymentConfirmed();
  }
}
function startBankTransferPolling(){
  if(_bankTransferReturnHandler) return;
  _bankTransferReturnHandler = () => {
    if(document.visibilityState === 'visible') checkBankTransferProStatus();
  };
  document.addEventListener('visibilitychange', _bankTransferReturnHandler);
  window.addEventListener('focus', _bankTransferReturnHandler);
}
async function renderSwipeAccountBody(){
  const body = document.getElementById('upgrade-pro-account-body');
  if(!body) return;
  body.innerHTML = `<div class="note">${t('Generating a payment link\u2026')}</div>`;
  try{
    const res = await api('/api/pro/payment-link', { method: 'POST', body: { boatId: CURRENT_BOAT_ID } });
    const data = await res.json().catch(() => ({}));
    if(!res.ok || !data.ok || !data.paymentUrl){
      body.innerHTML = `<div class="note" style="border-color:var(--red);color:var(--ink-soft);">${t('Could not create a payment link right now. Use the bank transfer option instead, or try again in a moment.')}</div>`;
      return;
    }
    _swipeProPaymentRef = data.swipePaymentId;
    markProAckPending();
    body.innerHTML = `
      <div class="note">${t('Tap below to pay MVR ')}${SWIPE_PRO_DISPLAY_AMOUNT} ${t('via the Swipe app. Pro activates automatically once payment is confirmed \u2014 no need to notify the Super Admin for this option.')}</div>
      <a href="${escapeHtml(data.paymentUrl)}" target="_blank" rel="noopener" class="btn btn-primary" style="width:100%;margin-top:10px;display:block;text-align:center;text-decoration:none;">${t('Open Payment Link')}</a>
      <button type="button" class="btn btn-ghost" id="swipe-payment-check-btn" style="width:100%;margin-top:8px;">${t('Check Now')}</button>
      <div id="swipe-payment-status" class="tag-meta" style="margin-top:8px;">${t('Status')}: ${escapeHtml(data.status || 'PENDING')}</div>
    `;
    document.getElementById('swipe-payment-check-btn').addEventListener('click', () => checkSwipeProPaymentStatus(false));
    // Check automatically the moment the person comes back to this tab --
    // not on a timer running the whole time they're away. Cleared by
    // stopSwipePaymentPolling() on popup close or once the payment clears.
    _swipeProReturnHandler = () => {
      if(document.visibilityState === 'visible') checkSwipeProPaymentStatus(true);
    };
    document.addEventListener('visibilitychange', _swipeProReturnHandler);
    window.addEventListener('focus', _swipeProReturnHandler);
  }catch(e){
    console.error('renderSwipeAccountBody failed', e);
    body.innerHTML = `<div class="note" style="border-color:var(--red);color:var(--ink-soft);">${t('Could not create a payment link right now. Use the bank transfer option instead, or try again in a moment.')}</div>`;
  }
}
async function checkSwipeProPaymentStatus(isAutoPoll){
  if(!_swipeProPaymentRef) return;
  const btn = document.getElementById('swipe-payment-check-btn');
  const statusEl = document.getElementById('swipe-payment-status');
  if(!isAutoPoll && btn){ btn.disabled = true; btn.textContent = t('Checking\u2026'); }
  try{
    const res = await fetch(`${API_BASE}/api/pro/payment-link/${encodeURIComponent(_swipeProPaymentRef)}/status`);
    const data = await res.json().catch(() => ({}));
    if(data.ok && data.status === 'COMPLETED'){
      stopSwipePaymentPolling();
      await handleProPaymentConfirmed();
      return;
    }
    if(statusEl) statusEl.textContent = data.ok ? `${t('Status')}: ${data.status}` : t('Could not check payment status.');
  }catch(e){
    console.error('checkSwipeProPaymentStatus failed', e);
    if(statusEl) statusEl.textContent = t('Could not check payment status.');
  }finally{
    if(!isAutoPoll && btn){ btn.disabled = false; btn.textContent = t('Check Now'); }
  }
}

// "Pay by Crypto" tab -- same shape as the Swipe tab above (creates a real
// payment link server-side, shows it with an Open + status line, and
// checks status when the person comes back to this tab rather than on a
// timer), just talking to the RedotPay endpoints instead of Swipe's.
// Small same-size "which wallets can I pay from" strip shown above the
// RedotPay tab's content (loading / success / error states all get it --
// see the three body.innerHTML assignments below). Real logo art isn't
// bundled for these, so each wallet renders as a flat initials badge in
// its usual brand color rather than a copied logo -- still instantly
// recognizable, same footprint, and needs no network request. RedotPay's
// own tab icon (already embedded above) is reused as the first badge.
const REDOTPAY_LOGO_DATA_URI = "data:image/png;base64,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";
const REDOTPAY_WALLET_LOGOS = [
  { name: 'RedotPay', img: REDOTPAY_LOGO_DATA_URI, bg: '#fff' },
  { name: 'Bitget Wallet', initials: 'B', bg: '#0b1520', color: '#4de3d1' },
  { name: 'Phantom', initials: 'P', bg: '#ab9ff2', color: '#1a1a1a' },
  { name: 'Tronlink', initials: 'T', bg: '#e6001a', color: '#fff' },
  { name: 'MetaMask', initials: 'M', bg: '#f6851b', color: '#1a1a1a' },
  { name: 'Base', initials: 'B', bg: '#0052ff', color: '#fff' },
  { name: 'TokenPocket', initials: 'TP', bg: '#2980fe', color: '#fff' },
  { name: 'ImToken', initials: 'I', bg: '#11c4d1', color: '#fff' },
  { name: 'Rainbow', initials: 'R', bg: '#001e59', color: '#fff' },
  { name: 'Binance Wallet', initials: 'B', bg: '#0b0e11', color: '#f0b90b' },
  { name: 'Trust Wallet', initials: 'T', bg: '#3375bb', color: '#fff' },
  { name: 'OKX Wallet', initials: 'OKX', bg: '#111', color: '#fff' },
];
function renderRedotPayWalletIcons(){
  return `<div class="redotpay-wallets">${REDOTPAY_WALLET_LOGOS.map(w => `
    <div class="redotpay-wallet" tabindex="0" aria-label="${escapeHtml(w.name)}">
      ${w.img
        ? `<img src="${w.img}" alt="" style="background:${w.bg};">`
        : `<div style="width:30px;height:30px;border-radius:7px;background:${w.bg};color:${w.color};display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:500;">${escapeHtml(w.initials)}</div>`}
      <span class="redotpay-wallet-name">${escapeHtml(w.name)}</span>
    </div>`).join('')}</div>`;
}
// Hover shows/hides the name via pure CSS (:hover). Touch needs JS: a tap
// shows the name for 5s, and holding the icon down keeps it visible for as
// long as the finger stays -- the 5s countdown only starts once released.
function wireRedotPayWalletTooltips(container){
  container.querySelectorAll('.redotpay-wallet').forEach(el => {
    let hideTimer = null;
    const show = () => {
      if(hideTimer){ clearTimeout(hideTimer); hideTimer = null; }
      el.classList.add('show-name');
    };
    const scheduleHide = () => {
      if(hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => el.classList.remove('show-name'), 5000);
    };
    el.addEventListener('touchstart', show, { passive: true });
    el.addEventListener('touchend', scheduleHide);
    el.addEventListener('touchcancel', scheduleHide);
  });
}
let _redotpayProPaymentRef = null;
let _redotpayProReturnHandler = null;
function stopRedotPayPaymentPolling(){
  if(_redotpayProReturnHandler){
    document.removeEventListener('visibilitychange', _redotpayProReturnHandler);
    window.removeEventListener('focus', _redotpayProReturnHandler);
    _redotpayProReturnHandler = null;
  }
  _redotpayProPaymentRef = null;
}
async function renderRedotPayAccountBody(){
  const body = document.getElementById('upgrade-pro-account-body');
  if(!body) return;
  body.innerHTML = `${renderRedotPayWalletIcons()}<div class="note">${t('Generating a payment link\u2026')}</div>`;
  wireRedotPayWalletTooltips(body);
  try{
    const res = await api('/api/pro/redotpay-payment-link', { method: 'POST', body: { boatId: CURRENT_BOAT_ID } });
    const data = await res.json().catch(() => ({}));
    if(!res.ok || !data.ok || !data.paymentUrl){
      body.innerHTML = `${renderRedotPayWalletIcons()}<div class="note" style="border-color:var(--red);color:var(--ink-soft);">${t('Could not create a payment link right now. Use the bank transfer option instead, or try again in a moment.')}</div>`;
      wireRedotPayWalletTooltips(body);
      return;
    }
    _redotpayProPaymentRef = data.orderSn;
    markProAckPending();
    body.innerHTML = `
      ${renderRedotPayWalletIcons()}
      <div class="note">${t('Tap below to pay')} ${REDOTPAY_PRO_DISPLAY_AMOUNT} ${REDOTPAY_PRO_DISPLAY_CURRENCY} ${t('by crypto. Pro activates automatically once payment is confirmed \u2014 no need to notify the Super Admin for this option.')}</div>
      <a href="${escapeHtml(data.paymentUrl)}" target="_blank" rel="noopener" class="btn btn-primary" style="width:100%;margin-top:10px;display:block;text-align:center;text-decoration:none;">${t('Open Payment Link')}</a>
      <button type="button" class="btn btn-ghost" id="redotpay-payment-check-btn" style="width:100%;margin-top:8px;">${t('Check Now')}</button>
      <div id="redotpay-payment-status" class="tag-meta" style="margin-top:8px;">${t('Status')}: ${escapeHtml(data.status || 'PENDING')}</div>
    `;
    wireRedotPayWalletTooltips(body);
    document.getElementById('redotpay-payment-check-btn').addEventListener('click', () => checkRedotPayProPaymentStatus(false));
    // Check automatically the moment the person comes back to this tab --
    // not on a timer running the whole time they're away. Cleared by
    // stopRedotPayPaymentPolling() on popup close, tab switch, or once the
    // payment clears.
    _redotpayProReturnHandler = () => {
      if(document.visibilityState === 'visible') checkRedotPayProPaymentStatus(true);
    };
    document.addEventListener('visibilitychange', _redotpayProReturnHandler);
    window.addEventListener('focus', _redotpayProReturnHandler);
  }catch(e){
    console.error('renderRedotPayAccountBody failed', e);
    body.innerHTML = `${renderRedotPayWalletIcons()}<div class="note" style="border-color:var(--red);color:var(--ink-soft);">${t('Could not create a payment link right now. Use the bank transfer option instead, or try again in a moment.')}</div>`;
    wireRedotPayWalletTooltips(body);
  }
}
async function checkRedotPayProPaymentStatus(isAutoPoll){
  if(!_redotpayProPaymentRef) return;
  const btn = document.getElementById('redotpay-payment-check-btn');
  const statusEl = document.getElementById('redotpay-payment-status');
  if(!isAutoPoll && btn){ btn.disabled = true; btn.textContent = t('Checking\u2026'); }
  try{
    const res = await fetch(`${API_BASE}/api/pro/redotpay-payment-link/${encodeURIComponent(_redotpayProPaymentRef)}/status`);
    const data = await res.json().catch(() => ({}));
    if(data.ok && data.status === 'COMPLETED'){
      stopRedotPayPaymentPolling();
      await handleProPaymentConfirmed();
      return;
    }
    if(statusEl) statusEl.textContent = data.ok ? `${t('Status')}: ${data.status}` : t('Could not check payment status.');
  }catch(e){
    console.error('checkRedotPayProPaymentStatus failed', e);
    if(statusEl) statusEl.textContent = t('Could not check payment status.');
  }finally{
    if(!isAutoPoll && btn){ btn.disabled = false; btn.textContent = t('Check Now'); }
  }
}

// Shared "Pro just activated" moment, fired the instant a Swipe payment or
// a Super-Admin-approved bank transfer is confirmed (whether caught by an
// auto-poll, a manual "Check Now", or the bank-transfer visibility/focus
// check -- see checkBankTransferProStatus()). Closes the payment panel,
// shows a brief animated confirmation, then refreshes whichever screen the
// person was on -- captured in
// _proUpgradeReturnContext when the popup was first opened -- so Pro-only
// options appear immediately and they can pick up right where they left
// off, no manual reload or renavigating needed. On the Org Dashboard
// specifically that means landing back on the (now Pro) "add another
// boat" flow, since that's the only thing Upgrade to Pro is ever
// triggered from there; everywhere else (Home's GPS prompt, routes/trip
// settings, the language toggle inside Settings, or any other page) just
// redraws that same tab now that isProAccount()/isOrgPro() reflect the
// new payment.
async function handleProPaymentConfirmed(){
  clearProAckPending();
  try{ localStorage.setItem(proLastStateKey(), 'pro'); }catch(e){}
  const returnContext = _proUpgradeReturnContext || { entryMode: state.entryMode, tab: state.tab, settingsTab: state.settingsTab };
  _proUpgradeReturnContext = null;
  closeUpgradeToProPopup();
  await showProActivatedAnimation();
  if(returnContext.entryMode === 'org' && state.orgData){
    await loadOrg();
    state.boatRequestOpen = true;
    state.orgError = '';
    renderOrgDashboard();
  } else {
    try{ state.settings = await loadSettings(); }catch(e){ console.error('settings refresh after Pro payment failed', e); }
    // Restore the exact tab/sub-tab the payment was started from (in case
    // anything else changed state.tab in the background while the popup
    // was open, e.g. a poll-driven redirect) before redrawing it.
    if(returnContext.tab) state.tab = returnContext.tab;
    if(returnContext.settingsTab) state.settingsTab = returnContext.settingsTab;
    render();
  }
}

// Animated teal check + a small "seePlan Pro" mark, held for ~2s so the
// confirmation actually registers before moving on. Same single
// rgba(0,0,0,0.5) overlay treatment as every other popup in the app.
// Small non-blocking confirmation that shows itself and disappears again
// on its own -- no overlay/backdrop (unlike every modal popup elsewhere
// in the app), since this is just a passing "got it" rather than
// something the person needs to dismiss or act on. Used for the
// bank-transfer submission confirmation (see renderUpgradeToProRequestArea)
// so submitting doesn't leave a permanent "waiting..." note sitting in a
// popup the person then has to close themselves -- it tells them once,
// briefly, and gets out of the way.
function showToast(message, durationMs){
  document.querySelectorAll('.app-toast').forEach(el => el.remove());
  const el = document.createElement('div');
  el.className = 'app-toast';
  el.textContent = message;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, durationMs || 5000);
}
function showProActivatedAnimation(){
  return new Promise((resolve) => {
    lockBodyScroll();
    const overlay = document.createElement('div');
    overlay.id = 'pro-activated-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2400;display:flex;align-items:center;justify-content:center;padding:20px;';
    overlay.innerHTML = `
      <div class="panel" style="max-width:320px;width:100%;text-align:center;animation:invoice-pop-in 0.18s ease-out;">
        <svg viewBox="0 0 64 64" width="72" height="72" style="margin:0 auto 14px;display:block;">
          <circle cx="32" cy="32" r="29" fill="none" stroke="var(--teal)" stroke-width="4" stroke-linecap="round"
            stroke-dasharray="182" stroke-dashoffset="182" style="animation:pro-check-circle 0.5s ease-out forwards;"/>
          <polyline points="19 33 28 42 46 22" fill="none" stroke="var(--teal)" stroke-width="4.5"
            stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="40" stroke-dashoffset="40"
            style="animation:pro-check-mark 0.35s ease-out 0.4s forwards;"/>
        </svg>
        <h3 style="margin-bottom:4px;">${t('Payment Successful')}</h3>
        <div style="font-family:'Figtree',sans-serif;color:var(--teal);font-weight:500;font-size:calc(15px * var(--en-scale));">seePlan Pro</div>
        <p class="sub" style="margin:8px 0 0;">${t('Pro is now active for your organization.')}</p>
      </div>
    `;
    document.body.appendChild(overlay);
    setTimeout(() => { unlockBodyScroll(); overlay.remove(); resolve(); }, 2000);
  });
}

// Shown right after a bank-transfer (BML/MIB) Pro request is submitted --
// unlike Swipe/RedotPay (which auto-grant Pro the instant the payment
// clears, no review needed -- see handleProPaymentConfirmed()), a bank
// transfer needs the Super Admin to actually look at the screenshot
// before Pro turns on. This popup makes that explicit instead of a
// passing toast, and its Continue button is what carries the person
// into the app afterwards: during signup (state.showPlanChoice still
// true) that means going straight into the boats page instead of
// leaving them stuck back on the Choose-a-Plan screen for an extra
// click; from the normal in-app Upgrade-to-Pro popup (Settings, the
// boat-limit prompt, the routes prompt, etc.) there's no separate screen
// to leave, so Continue just closes it. Either way, everything already
// saved -- the signup details in state.orgData, or anything else already
// edited/added elsewhere in the app -- is untouched; this popup only
// ever closes on top of whatever screen was already there, it never
// resets or re-submits anything.
function showProPendingReviewPopup(){
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'pro-pending-review-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2300;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-width:400px;width:100%;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <h3 style="margin-bottom:6px;">${t('Payment Noted')}</h3>
      <p class="sub" style="margin-bottom:16px;">${t('Pro will be granted once the Super Admin reviews your payment. Until then, you\u2019ll continue on the Free plan.')}</p>
      <button class="btn btn-primary" id="pro-pending-review-continue-btn" style="width:100%;">${t('Continue')}</button>
    </div>
  `;
  document.body.appendChild(overlay);
  document.getElementById('pro-pending-review-continue-btn').addEventListener('click', () => {
    overlay.remove();
    unlockBodyScroll();
    if(state.showPlanChoice){
      // Same transition the Free card's own button makes (see
      // renderChoosePlanScreen) -- straight into the boats page rather
      // than leaving them on Choose-a-Plan for another click. Nothing in
      // state.orgData (boat name, routes, everything filled in during
      // signup) is touched here -- it was already set in submitSignup()
      // and stays exactly as entered.
      state.showPlanChoice = false;
      renderOrgArea();
    }
  });
}

function renderUpgradeToProRequestArea(alreadyRequested, which){
  const area = document.getElementById('upgrade-pro-request-area');
  if(!area) return;
  if(alreadyRequested){
    area.innerHTML = `<div class="note" style="color:var(--teal);font-weight:500;">${t('Payment noted \u2014 waiting for the Super Admin to confirm it.')}</div>`;
    startBankTransferPolling();
    return;
  }
  stopBankTransferPolling();
  // A screenshot of the transfer is required, not optional -- that's
  // what Super Admin actually confirms the payment against (see the
  // per-boat Pro block in the admin dashboard). Submit stays disabled
  // until a file is attached.
  area.innerHTML = `
    <label style="margin-bottom:6px;">${t('Attach a screenshot of the transfer')}</label>
    <input type="file" accept="image/*" id="upgrade-pro-screenshot-input" style="margin-bottom:10px;">
    <button class="btn btn-primary" id="upgrade-pro-request-btn" style="width:100%;" disabled>${t('I\u2019ve Paid \u2014 Notify Admin')}</button>
  `;
  const fileInput = document.getElementById('upgrade-pro-screenshot-input');
  const submitBtn = document.getElementById('upgrade-pro-request-btn');
  fileInput.addEventListener('change', () => {
    submitBtn.disabled = !fileInput.files || !fileInput.files[0];
  });
  submitBtn.addEventListener('click', async () => {
    const file = fileInput.files && fileInput.files[0];
    if(!file){ themedAlert(t('Attach a screenshot of the transfer first.')); return; }
    submitBtn.disabled = true; submitBtn.textContent = t('Checking slip\u2026');
    const expectedAccount = (_proBankAccounts && _proBankAccounts[which]) ? _proBankAccounts[which].number : '';
    const check = await checkTransferSlip(file, {
      expectedBank: which,
      expectedAccountNumber: expectedAccount,
      // TEMP TEST VALUE -- change back to SWIPE_PRO_DISPLAY_AMOUNT (500) when done testing.
      expectedAmount: 1,
      referenceTime: _proTransferSelectedAt || Date.now(),
      windowMinutes: 15
    });
    if(!check.valid){
      showTransferSlipErrorPopup(check.reason, () => {
        renderUpgradeToProRequestArea(false, which);
      });
      return;
    }
    submitBtn.textContent = t('Notifying\u2026');
    try{
      const screenshot = await compressImageToDataUrl(file, 800, 0.55);
      await submitProRequest(screenshot);
      // Used to just toast "waiting for the Super Admin" and, only during
      // signup, re-render the Choose-a-Plan screen (Pro card now reading
      // "Continue with Free Version") -- leaving the person to notice that
      // and click it themselves. showProPendingReviewPopup() replaces
      // both: it states the same thing as an actual popup (easy to miss a
      // toast), and its own Continue button is what takes signup straight
      // into the boats page -- no extra click stuck on Choose-a-Plan. From
      // the normal in-app Upgrade-to-Pro popup (Settings, etc.) Continue
      // just closes it, same end result as before.
      closeUpgradeToProPopup();
      showProPendingReviewPopup();
    }catch(e){
      console.error('submitProRequest failed', e);
      submitBtn.disabled = false; submitBtn.textContent = t('I\u2019ve Paid \u2014 Notify Admin');
      themedAlert(t('Could not send that. Check your connection and try again.'));
    }
  });
}

// Checked once per app open (see init()). Shows on every open from the
// day 1 day (or less) remains in the current period, through however
// long it stays unrenewed -- Pro access itself already lapses on its own
// via isProAccount()'s expiry check, this is just the reminder.
let _proExpiryWarningShownThisLoad = false;
function checkProExpiryWarning(){
  if(!PRO_ON || _proExpiryWarningShownThisLoad) return;
  const s = state.settings || {};
  if(!s.isPro || !s.proExpiresAt) return;
  const daysLeft = proDaysLeft();
  if(daysLeft == null || daysLeft > 1) return;
  _proExpiryWarningShownThisLoad = true;
  openProExpiryWarningPopup(daysLeft);
}

function openProExpiryWarningPopup(daysLeft){
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'pro-expiry-warning-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2300;display:flex;align-items:center;justify-content:center;padding:20px;';
  const timeLeftLabel = daysLeft <= 0
    ? t('Your Pro subscription has expired.')
    : (daysLeft < 1
      ? `${t('Less than a day left on your Pro subscription.')}`
      : `${Math.ceil(daysLeft)} ${t('day(s) left on your Pro subscription.')}`);
  overlay.innerHTML = `
    <div class="panel" style="max-width:400px;width:100%;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <h3 style="margin-bottom:6px;">${t('Pro Subscription Ending Soon')}</h3>
      <p class="sub" style="margin-bottom:16px;">${timeLeftLabel}</p>
      <div style="display:flex;gap:8px;">
        <button class="btn btn-ghost" id="pro-expiry-dismiss-btn" style="flex:1;">${t('Dismiss')}</button>
        <button class="btn btn-primary" id="pro-expiry-renew-btn" style="flex:1;">${t('Renew Subscription')}</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => { overlay.remove(); unlockBodyScroll(); };
  document.getElementById('pro-expiry-dismiss-btn').addEventListener('click', close);
  document.getElementById('pro-expiry-renew-btn').addEventListener('click', () => {
    close();
    openUpgradeToProPopup();
  });
}

/* ---------------- Super Admin side of Pro: grant/renew ----------------
   Pro lives on the organizations table and is granted/revoked through
   the dedicated admin endpoints below, not by reading/writing a boat's
   own settings JSON. */
// Grants/revokes Pro for the whole organization -- shared by every boat,
// owner, manager, and staff under it (see the GET /api/data/:boatId/settings
// merge on the server). These call the dedicated admin endpoints rather
// than mutating a boat's own settings JSON, since Pro now lives on the
// organizations table.
// Server-side, POST /api/admin/organizations/:orgId/pro/grant must, for
// every boat under this organization with a pending request: set
// isPro=true (org-wide) and, on that specific requesting boat's own
// settings record, clear proRequestPending, proRequestedAt, AND
// proRequestScreenshot (the actual transfer-slip image bytes/base64) --
// not just flip the pending flag. The screenshot is only ever needed for
// the review that just happened; once granted there's no reason to keep
// a payment slip image sitting in the database indefinitely. Frontend
// already reflects this by nulling out its own cached copies
// (state.adminOrgs/state.adminProRequests) right after this call
// resolves -- see wireAdminOrgProButtons() and the Grant button handlers
// in the Pro Requests tab / openAdminProRequestPopup() -- but the actual
// deletion has to happen here, server-side, since that's where the row
// lives.
async function adminApproveProForOrganization(orgId){
  const data = await adminFetch(`/api/admin/organizations/${orgId}/pro/grant`, { method: 'POST' });
  if(!data.ok) throw new Error(data.error || `Failed to grant Pro for organization ${orgId}`);
  return data.organization;
}
async function adminRevokeProForOrganization(orgId){
  const data = await adminFetch(`/api/admin/organizations/${orgId}/pro/revoke`, { method: 'POST' });
  if(!data.ok) throw new Error(data.error || `Failed to revoke Pro for organization ${orgId}`);
  return data.organization;
}

function isTripFinished(tripId){
  if(!tripId) return false;
  const t = (state.trips||[]).find(x => x.id === tripId);
  return !!(t && t.finished);
}

// Proof-of-delivery photos are only useful for a short window after
// delivery -- long enough to catch and correct a wrong "delivered" tap,
// not indefinitely. Clears the photo (keeping everything else about the
// shipment intact) once 6 days have passed since deliveredAt. If the
// owner undoes the delivery within that window (Mark as Undelivered),
// deliveredAt gets cleared too, which cancels this entirely -- the photo
// only ever gets cleared for something that's genuinely still marked
// delivered 6+ days later. The photo itself stays encrypted at rest (see
// server.js) for the full 6 days regardless of whether it's currently
// being shown anywhere -- see photoLinkHtml, which hides it from view
// the moment a shipment is marked delivered, well before this deletes it.
const DELIVERY_PHOTO_RETENTION_MS = 6 * 24 * 60 * 60 * 1000;
async function cleanupExpiredDeliveryPhotos(){
  const now = Date.now();
  const expiredIds = new Set(
    state.shipments
      .filter(s => s.status === 'delivered' && s.photo && s.deliveredAt && (now - new Date(s.deliveredAt).getTime()) > DELIVERY_PHOTO_RETENTION_MS)
      .map(s => s.id)
  );
  if(expiredIds.size === 0) return;
  await withFreshShipments(list => {
    list.forEach(s => {
      if(expiredIds.has(s.id) && s.status === 'delivered' && s.photo){
        delete s.photo; s.imageArchived = true;
      }
    });
  });
}

// Once a shipment is BOTH delivered and paid, there's nothing left to do
// with it -- no follow-up needed, no payment to chase. Keeping the full
// record (photo already long gone by the 3-hour rule, but names, mobile
// numbers, item lists) forever adds up for a boat running for years. 12
// hours after both delivered and paid are true gives the owner/manager a
// real window to catch a mistake with the undo buttons in the invoice
// popup (which clear paid/delivered and so remove it from this list
// entirely) before the record is folded into that month's compact
// summary and removed for good.
//
// Runs as three separate steps rather than one big shipments+settings
// save, specifically to avoid double-counting revenue if this gets
// interrupted partway (e.g. a save fails, or two devices run cleanup at
// close to the same time): a shipment is marked foldedIntoReport in the
// live list FIRST (so a retry never re-counts it), only THEN added to the
// monthly aggregate, and only removed from the live list as a final step
// once its revenue is safely recorded elsewhere. Worst case on a failure
// partway through is a shipment sitting around marked-but-not-yet-removed
// a little longer -- never lost, never double-counted.
const COMPLETED_SHIPMENT_RETENTION_MS = 12 * 60 * 60 * 1000;
function monthKeyFor(dateStr){
  const d = dateStr ? new Date(dateStr) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
}
async function cleanupCompletedShipments(){
  const now = Date.now();
  const isDueForCleanup = (s) => {
    if(s.status !== 'delivered' || !s.paid || s.foldedIntoReport) return false;
    const deliveredMs = s.deliveredAt ? new Date(s.deliveredAt).getTime() : 0;
    const paidMs = s.paidAt ? new Date(s.paidAt).getTime() : 0;
    const completedAt = Math.max(deliveredMs, paidMs);
    return completedAt > 0 && (now - completedAt) > COMPLETED_SHIPMENT_RETENTION_MS;
  };

  // Step 1: mark candidates, computing their monthly contribution from
  // this same fresh copy so nothing changes underneath us between here
  // and step 2.
  let contributions = null;
  await withFreshShipments(list => {
    const due = list.filter(isDueForCleanup);
    contributions = due.length ? {} : null;
    due.forEach(s => {
      const key = monthKeyFor(s.loadedAt || s.createdAt);
      if(!contributions[key]) contributions[key] = { revenue: 0, shipmentCount: 0, byIsland: {}, byTrip: {} };
      const bucket = contributions[key];
      bucket.revenue += (s.total || 0);
      bucket.shipmentCount += 1;
      if(s.tripId) bucket.byTrip[s.tripId] = (bucket.byTrip[s.tripId] || 0) + (s.total || 0);
      bucket.byIsland[s.island] = bucket.byIsland[s.island] || { count: 0, revenue: 0 };
      bucket.byIsland[s.island].count += 1;
      bucket.byIsland[s.island].revenue += (s.total || 0);
      s.foldedIntoReport = true;
    });
  });
  if(!contributions) return;

  // Step 2: fold into the compact per-month aggregate.
  await withFreshSettings(fresh => {
    const reports = fresh.monthlyReports || (fresh.monthlyReports = {});
    Object.keys(contributions).forEach(key => {
      const c = contributions[key];
      const existing = reports[key] || { revenue: 0, shipmentCount: 0, byIsland: {} };
      existing.revenue += c.revenue;
      existing.shipmentCount += c.shipmentCount;
      existing.byTrip = existing.byTrip || {};
      Object.keys(c.byTrip).forEach(id => { existing.byTrip[id] = (existing.byTrip[id] || 0) + c.byTrip[id]; });
      Object.keys(c.byIsland).forEach(isl => {
        const e = existing.byIsland[isl] || { count: 0, revenue: 0 };
        e.count += c.byIsland[isl].count;
        e.revenue += c.byIsland[isl].revenue;
        existing.byIsland[isl] = e;
      });
      reports[key] = existing;
    });
  });

  // Step 3: safe to remove now -- their revenue is recorded.
  await withFreshShipments(list => {
    const remaining = list.filter(s => !s.foldedIntoReport);
    list.length = 0;
    list.push(...remaining);
  });
}

async function finishTrip(tripId){
  let trip;
  await withFreshTrips(list => {
    const t = list.find(x => x.id === tripId);
    if(t){ t.finished = true; t.finishedAt = new Date().toISOString(); trip = t; }
    // The next planned trip takes cargo now. The server does the same.
    const open = list.filter(x => !x.finished);
    if(isTripLead() && open.some(x => x.plan || x.waits) && !open.some(x => x.active)) soonestTrip(open).active = true;
  });
  // Shipments that stayed 'pending' (checked in, but never actually
  // loaded onto the boat) are dropped entirely at this point -- they
  // never became real cargo on this trip, so there's nothing to report as
  // undelivered and no reason to keep the placeholder around.
  //
  // Delivered shipments' photos are NOT cleared here anymore -- that's now
  // handled by a 3-hour-after-delivery timer (see
  // cleanupExpiredDeliveryPhotos) regardless of whether the trip has
  // finished, which gives the owner a real window to catch and undo a
  // wrong "delivered" tap even after the trip itself has ended.
  await withFreshShipments(list => {
    const remaining = list.filter(s => !(s.tripId === tripId && s.status === 'pending'));
    list.length = 0;
    list.push(...remaining);
  });
  if(trip) finalizeGoogleSheetForTrip(trip);
}

async function markDelivered(id){
  const existing = state.shipments.find(x => x.id === id);
  if(!shipmentTripHasArrived(existing)){
    alert(t("Can't mark this delivered yet \u2014 the boat hasn't arrived at any destination island for this trip."));
    return;
  }
  await withFreshShipments(list => {
    const s = list.find(x => x.id === id);
    if(!s) return;
    s.status = 'delivered'; s.deliveredAt = new Date().toISOString();
    // Photo is kept for now -- it's only cleaned up once the trip itself is
    // marked finished (see finishTrip), not the moment an individual
    // shipment is delivered mid-trip.
  });
  syncShipmentToSheet(state.shipments.find(x => x.id === id));
  renderDashboard();
  maybePromptMarkPaidAfterDelivery(id);
}

// Shown right after a payment is confirmed (cash or transfer) if the
// package hasn't been marked delivered yet AND actually can be right now
// (the boat's arrived somewhere on this trip -- see shipmentTripHasArrived).
// A lot of the time the person collecting payment is handing the package
// over in the same breath, so this saves a second trip back into the
// invoice just to tap "Mark Delivered" separately. Same themed
// overlay+panel as every other popup in the app.
function openMarkDeliveredPromptPopup(shipmentId){
  const s = state.shipments.find(x => x.id === shipmentId);
  if(!s) return;
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'mark-delivered-prompt-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2150;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-width:380px;width:100%;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <h3 style="margin-bottom:6px;">${t('Mark as Delivered?')}</h3>
      <p class="sub" style="margin-bottom:16px;">${t('Payment was just collected \u2014 has this package also been delivered?')}</p>
      <div class="tag-actions">
        <button class="btn btn-ghost" id="mark-delivered-prompt-no">${t('No')}</button>
        <button class="btn btn-primary" id="mark-delivered-prompt-yes">${t('Yes, Mark Delivered')}</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => { overlay.remove(); unlockBodyScroll(); };
  document.getElementById('mark-delivered-prompt-no').addEventListener('click', close);
  document.getElementById('mark-delivered-prompt-yes').addEventListener('click', async () => {
    close();
    await markDelivered(shipmentId);
  });
}
// Called after a successful payment, from both the cash and transfer
// flows -- offers the "mark delivered too?" popup above only when it's
// actually still relevant (not already delivered, and delivery is
// actually possible right now).
function maybePromptMarkDeliveredAfterPayment(shipmentId){
  const s = state.shipments.find(x => x.id === shipmentId);
  if(s && s.status !== 'delivered' && shipmentTripHasArrived(s)){
    openMarkDeliveredPromptPopup(shipmentId);
  }
}

// The mirror image of the popup above -- shown right after a shipment is
// marked delivered (either the normal or off-island flow) if it hasn't
// been paid yet. "Not Yet" just dismisses; either payment option marks it
// paid the normal way. Once both delivered and paid are true, the
// shipment drops off Home on its own (see the `active` filter in
// renderDashboard) -- no separate removal step needed here.
function maybePromptMarkPaidAfterDelivery(shipmentId){
  if(!mayDo('pay')) return;
  const s = state.shipments.find(x => x.id === shipmentId);
  if(s && s.status === 'delivered' && !s.paid){
    openMarkPaidPromptPopup(shipmentId);
  }
}
function openMarkPaidPromptPopup(shipmentId){
  const s = state.shipments.find(x => x.id === shipmentId);
  if(!s) return;
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'mark-paid-prompt-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2150;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-width:380px;width:100%;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <h3 style="margin-bottom:6px;">${t('Payment Collected Too?')}</h3>
      <p class="sub" style="margin-bottom:16px;">${t('This package was just marked delivered \u2014 was payment collected as well?')}</p>
      <div class="tag-actions" style="flex-direction:column;">
        <button class="btn btn-primary" id="mark-paid-prompt-cash" style="width:100%;">${t("Collect \u2014 Cash")}</button>
        <button class="btn btn-primary" id="mark-paid-prompt-transfer" style="width:100%;">${t("Collect \u2014 Transfer")}</button>
        <button class="btn btn-ghost" id="mark-paid-prompt-no" style="width:100%;">${t('Not Yet')}</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => { overlay.remove(); unlockBodyScroll(); };
  document.getElementById('mark-paid-prompt-no').addEventListener('click', close);
  document.getElementById('mark-paid-prompt-cash').addEventListener('click', () => {
    close();
    openCashPopup(shipmentId);
  });
  document.getElementById('mark-paid-prompt-transfer').addEventListener('click', async () => {
    const btn = document.getElementById('mark-paid-prompt-transfer');
    btn.disabled = true; btn.textContent = t('Confirming\u2026');
    await withFreshShipments(list => {
      const fresh = list.find(x => x.id === shipmentId);
      if(fresh){ fresh.paid = true; fresh.paymentMethod = 'transfer'; fresh.paidAt = new Date().toISOString(); }
    });
    syncShipmentToSheet(state.shipments.find(x => x.id === shipmentId));
    close();
    refreshAfterCashPopup();
  });
}

// Off-island delivery -- keeps s.island as the originally registered
// destination (for accounting/records), but records where it actually got
// handed over, why, and to whom. The originally registered receiver's
// details are left untouched; the manually-entered name/mobile go in
// separate fields so both are preserved.
async function markDeliveredOffIsland(id, { island, note, receiverName, receiverMobile }){
  const existing = state.shipments.find(x => x.id === id);
  if(!shipmentTripHasArrived(existing)){
    alert(t("Can't mark this delivered yet \u2014 the boat hasn't arrived at any destination island for this trip."));
    return;
  }
  await withFreshShipments(list => {
    const s = list.find(x => x.id === id);
    if(!s) return;
    s.status = 'delivered'; s.deliveredAt = new Date().toISOString();
    s.deliveredIsland = island;
    s.deliveryNote = note;
    s.actualReceiverName = receiverName;
    s.actualReceiverMobile = receiverMobile;
  });
  syncShipmentToSheet(state.shipments.find(x => x.id === id));
  renderDashboard();
  maybePromptMarkPaidAfterDelivery(id);
}

/* ---------------- Check-In (sender) ---------------- */

function closeTrackingCodePopup(){
  if(document.getElementById('tracking-code-popup-overlay')) unlockBodyScroll();
  document.getElementById('tracking-code-popup-overlay')?.remove();
}

/* ---------------- Track (sender + receiver + staff + owner) ---------------- */
function renderTrack(){
  const panel = document.getElementById('panel');
  panel.innerHTML = `
    <h2>${t("Find my cargo")}</h2>
    <p class="sub">${t("Search by tracking code, sender mobile, or receiver mobile.")}</p>
    <div class="search-row">
      <input type="text" id="track-input" placeholder="${t("CF-260721-A3K9 or mobile number")}" value="${escapeHtml(state.trackQuery)}">
      <button class="btn btn-primary" id="track-btn">${t("Search")}</button>
    </div>
    <div id="track-results"></div>
  `;
  const isCustomer = !INTERNAL_ROLES.includes(state.role);
  // Customers' phones hold no cargo list: the server looks it up, and
  // answers only to a whole code or a whole mobile number.
  const findForCustomer = async (q, box) => {
    if(!q){ box.innerHTML = ''; return null; }
    if(!box.querySelector('.tag')) box.innerHTML = `<div class="empty">${t('Searching\u2026')}</div>`;
    try{
      const data = await withRetries(signal => api(`/api/public/boats/${CURRENT_BOAT_ID}/track?q=${encodeURIComponent(q)}`, { signal }));
      return state.trackQuery === q ? data.shipments : null;
    }catch(e){
      console.error('track failed', e);
      box.innerHTML = `<div class="empty">${t('Something went wrong. Try again.')}</div>`;
      return null;
    }
  };
  const renderResults = async () => {
    const q = document.getElementById('track-input').value.trim().toLowerCase();
    state.trackQuery = q;
    const results = isCustomer ? await findForCustomer(q, document.getElementById('track-results')) : state.shipments.filter(s =>
      s.id.toLowerCase() === q ||
      (s.mobile||'').toLowerCase().includes(q) ||
      (s.receiverMobile||'').toLowerCase().includes(q)
    );
    const box = document.getElementById('track-results');
    if(!results || !box) return;
    if(!q){ box.innerHTML = ''; return; }
    if(results.length === 0){ box.innerHTML = `<div class="empty">${t('No shipment found for')} "${escapeHtml(q)}".${isCustomer ? `<br>${t('Type the whole tracking code or the whole mobile number.')}` : ''}</div>`; return; }
    if(isCustomer){
      box.innerHTML = results.map(renderTrackResult).join('');
      wireShareEvents(box, results);
      box.querySelectorAll('[data-view-items]').forEach(b => b.addEventListener('click', () => {
        const s = results.find(x => x.id === b.dataset.viewItems);
        if(s) openTrackItemsPopup(s);
      }));
    } else {
      // Owner/manager/staff get a collapsed summary row instead of the
      // full timeline+invoice inline -- tapping it opens the same detail
      // (including the same Share as Image button the Invoices section
      // uses) in a popup instead.
      box.innerHTML = results.map(renderTrackResultCollapsed).join('');
      box.querySelectorAll('[data-track-open]').forEach(b => b.addEventListener('click', () => openTrackDetailPopup(b.dataset.trackOpen)));
    }
  };
  document.getElementById('track-btn').addEventListener('click', renderResults);
  document.getElementById('track-input').addEventListener('keydown', (e) => { if(e.key==='Enter') renderResults(); });

  function wireShareEvents(box, results){
    box.querySelectorAll('[data-share-image]').forEach(b => b.addEventListener('click', () => {
      const s = results.find(x => x.id === b.dataset.shareImage);
      if(s) shareInvoiceImage(s);
    }));
  }

  if(state.trackQuery) renderResults();
}


// Shared everywhere a shipment status is shown to a customer or to
// owner/manager/staff (timeline, status pill, collapsed track rows) --
// pulled out so all of them translate from exactly one place.
function statusStepLabels(){
  return { pending:t('Checked In'), loaded:t('Loaded'), in_transit:t('In Transit'), delivered:t('Delivered') };
}
// Shared by the customer-facing full card below and the owner/manager/
// staff detail popup -- pulled out so both stay in sync automatically
// rather than maintaining two copies of the same markup.
function trackTimelineHtml(s){
  const steps = STATUS_STEPS;
  const idx = steps.indexOf(s.status);
  const dates = { pending: s.createdAt, loaded: s.loadedAt, in_transit: s.inTransitAt, delivered: s.deliveredAt };
  const labels = statusStepLabels();
  const tripEnded = (s.tripEnded || isTripFinished(s.tripId)) && s.status !== 'delivered';
  return steps.map((step,i) => {
    let label = labels[step];
    let redLabel = false;
    if(tripEnded && step === s.status){ label = t('Trip Ended'); redLabel = true; }
    if(tripEnded && step === 'delivered'){ label = t('Not Delivered'); redLabel = true; }
    const endedClass = (tripEnded && i <= idx) ? ' trip-ended' : '';
    return `
    <div class="tl-step ${i<=idx?'done':''}${endedClass}">
      <div class="tl-dot"></div>
      <div class="tl-label"${redLabel ? ' style="color:var(--red);"' : ''}>${escapeHtml(label)}</div>
      <div class="tl-date">${dates[step] ? fmtDate(dates[step]) : ''}</div>
    </div>
  `;
  }).join('');
}
function trackInvoiceHtml(s){
  if(!(s.items && s.items.length)) return '';
  return `
    <div class="invoice">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div class="display" style="font-size:calc(15px * var(--en-scale));color:var(--navy-deep);">${t('Invoice')} \u2014 ${escapeHtml(s.id)}</div>
        <button class="btn btn-ghost" data-share-image="${escapeHtml(s.id)}" style="padding:6px 12px;font-size:calc(12px * var(--en-scale));">${t("Share as Image")}</button>
      </div>
      <div class="tag-meta" style="margin-top:6px;">${t('Sender:')} ${escapeHtml(s.name)} \u00b7 ${telLink(s.mobile)} \u2192 ${escapeHtml(s.island)}</div>
      ${s.receiverName ? `<div class="tag-meta">${t('Receiver:')} ${escapeHtml(s.receiverName)} \u00b7 ${telLink(s.receiverMobile)}</div>` : ''}
      ${s.invoiceId ? `<div class="tag-meta">${t('Invoice')} ${escapeHtml(s.invoiceId)} \u00b7 <strong style="color:${s.paid?'#15803D':'#C62828'}">${s.paid?t('Paid'):t('Unpaid')}</strong></div>` : ''}
      <table>
        <thead><tr><th>${t('Item')}</th><th class="num">Qty</th><th class="num">${t("Rate")}</th><th class="num">${t('Amount')}</th></tr></thead>
        <tbody>
          ${s.items.map(i => `<tr><td>${escapeHtml(i.name)}</td><td class="num">${escapeHtml(i.qty)}</td><td class="num">${fmtMoney(i.price)}</td><td class="num">${fmtMoney(i.qty*i.price)}</td></tr>`).join('')}
        </tbody>
      </table>
      <div class="total-line"><span>${t('Total Due')}</span><span class="amt">${fmtMoney(s.total)}</span></div>
    </div>
  `;
}
function trackStatusPillHtml(s){
  const labels = statusStepLabels();
  const tripEnded = isTripFinished(s.tripId) && s.status !== 'delivered';
  return tripEnded
    ? `<span class="status-pill" style="background:var(--red);color:#fff;">${t('Trip Ended')}</span>`
    : `<span class="status-pill status-${escapeHtml(s.status)}">${labels[s.status]}</span>`;
}

// Collapsed summary row -- what owner/manager/staff see in the results
// list instead of the full timeline+invoice inline (that's genuinely a
// lot of content per result once several show up at once). Tapping it
// opens the same content, including the same Share as Image button the
// Invoices section uses, in a popup.
function renderTrackResultCollapsed(s){
  return `
    <div class="tag">
      <button type="button" data-track-open="${escapeHtml(s.id)}" style="width:100%;text-align:left;cursor:pointer;background:none;border:none;padding:0;font:inherit;color:inherit;">
        <div class="tag-top">
          <div class="tag-code">${escapeHtml(s.id)}</div>
          ${trackStatusPillHtml(s)}
        </div>
        <div class="tag-meta">${escapeHtml(s.name)} \u2192 ${escapeHtml(s.island)} ${s.receiverName ? '(for '+escapeHtml(s.receiverName)+')' : ''}</div>
      </button>
    </div>
  `;
}
function openTrackDetailPopup(shipmentId){
  const s = state.shipments.find(x => x.id === shipmentId);
  if(!s) return;
  closeTrackDetailPopup();
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'track-detail-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" id="track-detail-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:440px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px;">
        <div>
          <h3 style="margin-bottom:2px;">${escapeHtml(s.id)}</h3>
          <div class="tag-meta">${escapeHtml(s.name)} \u2192 ${escapeHtml(s.island)} ${s.receiverName ? '(for '+escapeHtml(s.receiverName)+')' : ''}</div>
        </div>
        <button type="button" class="btn btn-ghost" id="track-detail-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <div style="margin-bottom:8px;">${trackStatusPillHtml(s)}</div>
      <div class="timeline">${trackTimelineHtml(s)}</div>
      ${trackInvoiceHtml(s)}
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeTrackDetailPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('track-detail-popup-close-btn').addEventListener('click', closeTrackDetailPopup);
  overlay.querySelectorAll('[data-share-image]').forEach(b => b.addEventListener('click', () => shareInvoiceImage(s)));
  // Swipe this invoice/tracking card down (from the top of its scroll) to
  // close it, same as tapping outside or its own close mark -- this is the
  // popup customers see on their tracking link, so it needs the same three
  // ways to close as the owner/staff invoice popup.
  enableDragToDismiss(document.getElementById('track-detail-popup-panel'), overlay, closeTrackDetailPopup);
}
function closeTrackDetailPopup(){
  if(document.getElementById('track-detail-popup-overlay')) unlockBodyScroll();
  document.getElementById('track-detail-popup-overlay')?.remove();
}

function renderTrackResult(s){
  const labels = statusStepLabels();
  const isCustomer = !INTERNAL_ROLES.includes(state.role);

  const itemsOnly = (isCustomer && s.items && s.items.length) ? `
    <button type="button" class="btn btn-ghost" data-view-items="${escapeHtml(s.id)}" style="width:100%;margin-top:10px;">${t('View Items')} (${s.items.length})</button>
  ` : '';

  return `
    <div class="tag">
      <div class="tag-top">
        <div class="tag-code">${escapeHtml(s.id)}</div>
        <span class="status-pill status-${escapeHtml(s.status)}">${labels[s.status]}</span>
      </div>
      <div class="tag-meta">${escapeHtml(s.name)} \u2192 ${escapeHtml(s.island)} ${s.receiverName ? '(for '+escapeHtml(s.receiverName)+')' : ''}</div>
      <div class="timeline">${trackTimelineHtml(s)}</div>
      ${!isCustomer ? trackInvoiceHtml(s) : ''}
      ${itemsOnly}
    </div>
  `;
}

// Item list only -- no pricing -- shown to senders/receivers tracking a
// shipment. Deliberately separate from the owner/staff invoice popup,
// which shows full pricing and payment details that customers shouldn't
// see here.
function openTrackItemsPopup(s){
  closeTrackItemsPopup();
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'track-items-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-height:80vh;overflow-y:auto;width:100%;max-width:400px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:4px;">
        <h3 style="margin-bottom:2px;">${t('Items')} \u2014 ${escapeHtml(s.id)}</h3>
        <button type="button" class="btn btn-ghost" id="track-items-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <p class="sub" style="margin-bottom:14px;">${t('To')} ${escapeHtml(s.island)}${s.receiverName ? ' \u00b7 ' + t('for') + ' ' + escapeHtml(s.receiverName) : ''}</p>
      <table>
        <thead><tr><th>${t('Item')}</th><th class="num">Qty</th></tr></thead>
        <tbody>
          ${(s.items||[]).map(i => `<tr><td>${escapeHtml(i.name)}</td><td class="num">${escapeHtml(i.qty)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeTrackItemsPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('track-items-popup-close-btn').addEventListener('click', closeTrackItemsPopup);
}
function closeTrackItemsPopup(){
  if(document.getElementById('track-items-popup-overlay')) unlockBodyScroll();
  document.getElementById('track-items-popup-overlay')?.remove();
}

/* ---------------- Trips (owner only) ---------------- */

/* ---------------- Invoices (owner only) ---------------- */

async function renderInvoices(){
  const panel = document.getElementById('panel');

  // Backfill: older shipments may have items/total but never got an invoiceId
  // assigned (e.g. created before this feature existed) -- fix that once, here,
  // so nothing invoiced silently stays invisible on this page.
  let needsSave = false;
  state.shipments.forEach(s => {
    if(s.items && s.items.length && !s.invoiceId){ needsSave = true; }
  });
  if(needsSave){
    await withFreshShipments(list => {
      list.forEach(s => {
        if(s.items && s.items.length && !s.invoiceId){
          s.invoiceId = invoiceId();
          if(s.paid === undefined) s.paid = false;
        }
      });
    });
  }

  // The three summary stats cover every invoice ever generated, so the
  // numbers always add up (${t('Total')} = Paid + Unpaid) regardless of
  // whether the trip that carried them has since finished -- money owed
  // doesn't stop counting just because its trip moved to Reports. The
  // detailed list below stays focused on the current/active trip only,
  // matching "Invoices from finished trips move to Reports".
  const allInvoices = state.shipments.filter(s => s.invoiceId && !s.voided);
  const total = allInvoices.reduce((sum,s) => sum + (s.total||0), 0);
  const unpaid = allInvoices.filter(s => !s.paid);
  const paid = allInvoices.filter(s => s.paid);
  const sorted = state.shipments.filter(s => s.invoiceId && !isTripFinished(s.tripId)).sort((a,b) => new Date(b.loadedAt) - new Date(a.loadedAt));

  const unpaidTotal = unpaid.reduce((sum,s) => sum + (s.total||0), 0);
  const paidTotal = paid.reduce((sum,s) => sum + (s.total||0), 0);

  panel.innerHTML = `
    <button type="button" class="btn-link sf-back" id="inv-back-btn">${uiIcon('back')}${t('More')}</button>
    <h2>${t("Invoices")}</h2>
    <div class="stat-grid">
      <div class="stat-card"><div class="slabel">${t('Total')}</div><div class="sval">${fmtMoney(total)}</div></div>
      <button type="button" class="stat-card" id="unpaid-stat-card" style="text-align:left;cursor:${unpaid.length ? 'pointer' : 'default'};font:inherit;border:1.5px solid var(--line);">
        <div class="slabel">${t('Unpaid')}${unpaid.length ? ` (${unpaid.length})` : ''}</div>
        <div class="sval" style="color:var(--red);">${unpaid.length ? fmtMoney(unpaidTotal) : '0'}</div>
      </button>
      <button type="button" class="stat-card" id="paid-stat-card" style="text-align:left;cursor:${paid.length ? 'pointer' : 'default'};font:inherit;border:1.5px solid var(--line);">
        <div class="slabel">${t('Paid')}${paid.length ? ` (${paid.length})` : ''}</div>
        <div class="sval" style="color:var(--green);">${paid.length ? fmtMoney(paidTotal) : '0'}</div>
      </button>
    </div>
    <div id="invoice-list"></div>
  `;

  document.getElementById('inv-back-btn').addEventListener('click', () => { state.settingsTab = 'menu'; location.hash = 'settings'; });
  if(unpaid.length){
    document.getElementById('unpaid-stat-card').addEventListener('click', () => openInvoiceListPopup(
      'Unpaid Invoices', unpaid,
      () => ({ title: 'Unpaid Invoices', list: state.shipments.filter(s => s.invoiceId && !s.voided && !s.paid) })
    ));
  }
  if(paid.length){
    document.getElementById('paid-stat-card').addEventListener('click', () => openInvoiceListPopup(
      'Paid Invoices', paid,
      () => ({ title: 'Paid Invoices', list: state.shipments.filter(s => s.invoiceId && !s.voided && s.paid) })
    ));
  }

  const list = panel.querySelector('#invoice-list');
  if(sorted.length === 0){ list.innerHTML = `<div class="empty">${t("No invoices yet.")}</div>`; return; }

  list.innerHTML = sorted.map(s => {
    return `
    <div class="tag" style="${s.voided ? 'opacity:0.5;' : ''}">
      <div class="tag-top">
        <div>
          <div class="tag-code">${escapeHtml(s.invoiceId)}</div>
          <div class="tag-meta">${escapeHtml(s.name)} \u00b7 to ${escapeHtml(s.island)}</div>
        </div>
        <span class="status-pill ${s.voided ? 'status-pending' : (s.paid ? 'status-delivered' : 'status-in_transit')}">${s.voided ? 'Voided' : (s.paid ? t('Paid') : t('Unpaid'))}</span>
      </div>
      <div class="tag-meta">${fmtDate(s.loadedAt)}</div>
      <div class="total-line"><span>Total</span><span class="amt">${fmtMoney(s.total)}</span></div>
      <div class="tag-actions">
        ${!s.voided && !s.paid ? `<button class="btn btn-primary" data-collect="${escapeHtml(s.id)}" style="flex:1 1 100%;">${t('Collect payment')}</button>` : ''}
        <button class="btn btn-ghost" data-inv-print="${escapeHtml(s.id)}">${t("Share")}</button>
        ${!s.voided && s.paid ? `<button class="btn btn-ghost" data-inv-unpay="${escapeHtml(s.id)}">${t("Mark Unpaid")}</button>` : ''}
        ${!s.voided ? `<button class="btn btn-danger" data-inv-void="${escapeHtml(s.id)}">${t("Void")}</button>` : ''}
      </div>
    </div>
  `;
  }).join('');

  list.querySelectorAll('[data-inv-print]').forEach(b => b.addEventListener('click', () => { openInvoicePopup(b.dataset.invPrint); }));
  list.querySelectorAll('[data-collect]').forEach(b => b.addEventListener('click', () => openCollectPopup(b.dataset.collect)));
  list.querySelectorAll('[data-inv-unpay]').forEach(b => b.addEventListener('click', async () => {
    await withFreshShipments(list => {
      const s = list.find(x => x.id === b.dataset.invUnpay);
      if(s){ s.paid = false; s.paymentMethod = null; s.paidAt = null; }
    });
    syncShipmentToSheet(state.shipments.find(x => x.id === b.dataset.invUnpay));
    renderInvoices();
  }));
  list.querySelectorAll('[data-inv-void]').forEach(b => b.addEventListener('click', async () => {
    if(!await themedConfirm(t('Void this invoice? It will be excluded from totals.'))) return;
    await withFreshShipments(list => {
      const s = list.find(x => x.id === b.dataset.invVoid);
      if(s) s.voided = true;
    });
    renderInvoices();
  }));
}

/* ---------------- Reports (owner only) ---------------- */
function renderReports(){
  if(state.reportTripView && state.reportIslandView) return renderReportIslandDetail();
  if(state.reportTripView) return renderReportTripIslands();

  const panel = document.getElementById('panel');
  const invoiced = state.shipments.filter(s => s.items && s.items.length && !s.voided && s.paid);
  const totalRevenue = invoiced.reduce((sum,s) => sum + (s.total||0), 0);
  const todayStart = startOfToday(), weekStart = startOfWeek();
  const revToday = invoiced.filter(s => new Date(s.paidAt) >= todayStart).reduce((sum,s)=>sum+(s.total||0),0);
  const revWeek = invoiced.filter(s => new Date(s.paidAt) >= weekStart).reduce((sum,s)=>sum+(s.total||0),0);

  const byIsland = {};
  invoiced.forEach(s => {
    byIsland[s.island] = byIsland[s.island] || {count:0, revenue:0};
    byIsland[s.island].count++;
    byIsland[s.island].revenue += (s.total||0);
  });
  const islandRows = Object.keys(byIsland).sort((a,b) => byIsland[b].revenue - byIsland[a].revenue);

  const finishedTrips = (state.trips||[]).filter(t => t.finished).sort((a,b) => new Date(b.finishedAt) - new Date(a.finishedAt));

  panel.innerHTML = `
    <button type="button" class="btn btn-ghost" id="reports-back-to-settings-btn" style="margin-bottom:12px;">${t("\u2190 Back to Reports")}</button>
    <h2>${t("Revenue Reports")}</h2>
    <p class="sub">${t("Owner-only view. Revenue reflects collected (paid) payments only.")}</p>
    <div class="stat-grid">
      <div class="stat-card"><div class="slabel">Total Revenue</div><div class="sval">${fmtMoney(totalRevenue)}</div></div>
      <div class="stat-card"><div class="slabel">${t("This Week")}</div><div class="sval">${fmtMoney(revWeek)}</div></div>
      <div class="stat-card"><div class="slabel">${t("Today")}</div><div class="sval">${fmtMoney(revToday)}</div></div>
      <div class="stat-card"><div class="slabel">Shipments Logged</div><div class="sval">${state.shipments.length}</div></div>
    </div>
    <div class="settings-block">
      <h3>${t("By Destination Island")}</h3>
      ${islandRows.length === 0 ? '<div class="empty">${t("No invoiced shipments yet.")}</div>' : `
        <div class="invoice" style="padding:14px 18px;">
          <table>
            <thead><tr><th>Island</th><th class="num">${t("Shipments")}</th><th class="num">Revenue</th></tr></thead>
            <tbody>
              ${islandRows.map(isl => `<tr><td>${escapeHtml(isl)}</td><td class="num">${byIsland[isl].count}</td><td class="num">${fmtMoney(byIsland[isl].revenue)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
    <div class="settings-block">
      <h3>${t("Trip Reports")}</h3>
      <p class="sub" style="margin-bottom:12px;">${t("Finished trips. Select one to see delivered/undelivered by destination island.")}</p>
      <div id="trip-report-list"></div>
    </div>
  `;

  document.getElementById('reports-back-to-settings-btn').addEventListener('click', () => {
    state.reportTripView = null; state.reportIslandView = null;
    renderSettings();
  });

  const listEl = panel.querySelector('#trip-report-list');
  if(finishedTrips.length === 0){
    listEl.innerHTML = `<div class="empty">${t("No finished trips yet.")}</div>`;
    return;
  }
  listEl.innerHTML = finishedTrips.map(t => {
    const tripShipments = state.shipments.filter(s => s.tripId === t.id);
    const delivered = tripShipments.filter(s => s.status === 'delivered').length;
    const undelivered = tripShipments.length - delivered;
    const unpaid = tripShipments.filter(s => !s.paid).length;
    return `
      <div style="display:flex;gap:8px;align-items:stretch;margin-bottom:8px;">
        <button type="button" class="item-result-row" data-open-trip="${escapeHtml(t.id)}" style="flex:1;margin-bottom:0;">
          <span>${escapeHtml(t.origin)} \u2192 ${escapeHtml((t.destinations||[]).join(', '))} \u00b7 ${fmtDMY(t.date)}</span>
          <span class="rprice">${delivered} delivered \u00b7 ${undelivered} undelivered \u00b7 ${unpaid} unpaid</span>
        </button>
      </div>
    `;
  }).join('');
  listEl.querySelectorAll('[data-open-trip]').forEach(b => b.addEventListener('click', () => {
    state.reportTripView = b.dataset.openTrip;
    state.reportIslandView = null;
    renderReports();
  }));
}

function renderReportTripIslands(){
  const panel = document.getElementById('panel');
  const t = (state.trips||[]).find(x => x.id === state.reportTripView);
  if(!t){ state.reportTripView = null; renderReports(); return; }
  const tripShipments = state.shipments.filter(s => s.tripId === t.id);

  panel.innerHTML = `
    <button class="btn btn-ghost" id="back-to-reports-btn" style="margin-bottom:14px;">${t("\u2190 Back to Reports")}</button>
    <h2>${escapeHtml(t.origin)} \u2192 ${escapeHtml((t.destinations||[]).join(', '))}</h2>
    <p class="sub">${fmtDMY(t.date)} \u00b7 Finished ${t.finishedAt ? fmtDate(t.finishedAt) : ''}</p>
    <div id="island-list"></div>
  `;
  document.getElementById('back-to-reports-btn').addEventListener('click', () => { state.reportTripView = null; renderReports(); });

  const islands = (t.destinations && t.destinations.length) ? t.destinations : [...new Set(tripShipments.map(s => s.island))];
  const listEl = document.getElementById('island-list');
  if(islands.length === 0){ listEl.innerHTML = `<div class="empty">${t("No destination islands on this trip.")}</div>`; return; }

  listEl.innerHTML = islands.map(isl => {
    const forIsland = tripShipments.filter(s => s.island === isl);
    const delivered = forIsland.filter(s => s.status === 'delivered').length;
    const undelivered = forIsland.length - delivered;
    const unpaid = forIsland.filter(s => !s.paid).length;
    return `
      <button type="button" class="item-result-row" data-open-island="${escapeHtml(isl)}" style="margin-bottom:8px;">
        <span>${escapeHtml(isl)}</span>
        <span class="rprice">${delivered} delivered \u00b7 ${undelivered} undelivered \u00b7 ${unpaid} unpaid</span>
      </button>
    `;
  }).join('');
  listEl.querySelectorAll('[data-open-island]').forEach(b => b.addEventListener('click', () => {
    state.reportIslandView = b.dataset.openIsland;
    renderReports();
  }));
}

function renderReportIslandDetail(){
  const panel = document.getElementById('panel');
  const t = (state.trips||[]).find(x => x.id === state.reportTripView);
  if(!t){ state.reportTripView = null; state.reportIslandView = null; renderReports(); return; }
  const island = state.reportIslandView;
  const shipments = state.shipments.filter(s => s.tripId === t.id && s.island === island);
  const delivered = shipments.filter(s => s.status === 'delivered');
  const undelivered = shipments.filter(s => s.status !== 'delivered');

  const daysSinceFinished = t.finishedAt ? (Date.now() - new Date(t.finishedAt).getTime()) / 86400000 : 0;
  const archiveEligible = daysSinceFinished >= 3;
  const toArchive = undelivered.filter(s => s.photo && !s.imageArchived);

  const renderUndeliveredRow = (s) => `
    <div class="tag">
      <div class="tag-top">
        <div class="tag-code">${escapeHtml(s.id)}</div>
        <span class="status-pill" style="background:var(--red);color:#fff;">Undelivered</span>
      </div>
      ${s.receiverName ? `<div class="party-block"><span class="party-role">Receiver</span><span class="party-name">${escapeHtml(s.receiverName)}</span><br>${telLink(s.receiverMobile)}</div>` : ''}
      <div class="party-block"><span class="party-role">Sender</span><span class="party-name">${escapeHtml(s.name)}</span><br>${telLink(s.mobile)}</div>
      ${s.items && s.items.length ? `<div class="tag-items">Items: ${s.items.map(i=>`${i.qty}\u00d7 ${escapeHtml(i.name)}`).join(', ')}</div>` : ''}
      ${photoLinkHtml(s)}
      ${s.imageArchived ? `<div class="note" style="margin-top:8px;">${t("Image downloaded to owner's phone.")}</div>` : ''}
    </div>
  `;

  const renderDeliveredRow = (s) => `
    <div class="tag">
      <div class="tag-top">
        <div class="tag-code">${escapeHtml(s.id)}</div>
        <span class="status-pill status-${escapeHtml(s.status)}">${STATUS_LABELS[s.status]}</span>
      </div>
      ${s.receiverName ? `<div class="party-block"><span class="party-role">Receiver</span><span class="party-name">${escapeHtml(s.receiverName)}</span></div>` : ''}
      <div class="party-block"><span class="party-role">Sender</span><span class="party-name">${escapeHtml(s.name)}</span></div>
      ${s.items && s.items.length ? `<div class="tag-items">Items: ${s.items.map(i=>`${i.qty}\u00d7 ${escapeHtml(i.name)}`).join(', ')}</div>` : ''}
    </div>
  `;

  const invoiced = shipments.filter(s => s.invoiceId);
  const paidInvoices = invoiced.filter(s => s.paid);
  const unpaidInvoices = invoiced.filter(s => !s.paid);
  const isOwner = state.role === 'owner' || state.role === 'manager';

  const renderInvoiceRow = (s) => {
    return `
    <div class="tag">
      ${isOwner ? `<button class="corner-delete" data-report-inv-delete="${escapeHtml(s.id)}" title="${t("Delete")}">\u00d7</button>` : ''}
      <div class="tag-top">
        <div>
          <div class="tag-code">${escapeHtml(s.invoiceId)}</div>
          <div class="tag-meta">${escapeHtml(s.name)} \u00b7 to ${escapeHtml(s.island)}</div>
        </div>
        <span class="status-pill ${s.paid ? 'status-delivered' : 'status-in_transit'}">${escapeHtml(s.paid ? 'Paid \u2014 ' + (s.paymentMethod||'') : 'Unpaid')}</span>
      </div>
      <div class="tag-meta">${fmtDate(s.loadedAt)}</div>
      <div class="total-line"><span>Total</span><span class="amt">${fmtMoney(s.total)}</span></div>
      ${isOwner ? `
        <div class="tag-actions">
          <button class="btn btn-ghost" data-report-inv-share="${escapeHtml(s.id)}">${t("Share")}</button>
          ${!s.paid ? `
            <button class="btn btn-primary" data-cash-open="${escapeHtml(s.id)}">${t("Collect — Cash")}</button>
            <button class="btn btn-primary" data-report-inv-pay="${escapeHtml(s.id)}" data-method="transfer">${t("Collect \u2014 Transfer")}</button>
          ` : ''}
          ${s.paid ? `<button class="btn btn-ghost" data-report-inv-unpay="${escapeHtml(s.id)}">${t("Mark Unpaid")}</button>` : ''}
        </div>
      ` : ''}
    </div>
  `;
  };

  const open = state.reportSectionsOpen;
  const section = (key, label, count, bodyHtml) => `
    <div class="settings-block" style="padding:0;overflow:hidden;">
      <button type="button" class="report-section-toggle" data-section-toggle="${key}" style="width:100%;display:flex;align-items:center;justify-content:space-between;background:none;border:none;padding:16px;cursor:pointer;text-align:left;">
        <h3 style="margin:0;">${label} (${count})</h3>
        <span style="font-size:calc(14px * var(--en-scale));color:var(--ink-soft);transform:rotate(${open[key] ? '180deg' : '0deg'});transition:transform .15s;">\u25be</span>
      </button>
      ${open[key] ? `<div style="padding:0 16px 16px;">${bodyHtml}</div>` : ''}
    </div>
  `;

  panel.innerHTML = `
    <button class="btn btn-ghost" id="back-to-islands-btn" style="margin-bottom:14px;">${t("\u2190 Back to Islands")}</button>
    <h2>${escapeHtml(island)}</h2>
    <p class="sub">${escapeHtml(t.origin)} \u2192 ${escapeHtml((t.destinations||[]).join(', '))} \u00b7 ${fmtDMY(t.date)}</p>
    ${section('undelivered', 'Undelivered', undelivered.length, `
      ${(archiveEligible && toArchive.length) ? `
        <button class="btn btn-amber" id="archive-photos-btn" style="margin-bottom:14px;">Download &amp; Archive ${toArchive.length} Photo${toArchive.length===1?'':'s'} to This Phone</button>
      ` : ''}
      ${undelivered.length === 0 ? '<div class="empty">${t("Nothing undelivered for this island.")}</div>' : undelivered.map(renderUndeliveredRow).join('')}
    `)}
    ${section('delivered', 'Delivered', delivered.length, `
      ${delivered.length === 0 ? '<div class="empty">${t("Nothing delivered yet for this island.")}</div>' : delivered.map(renderDeliveredRow).join('')}
    `)}
    ${section('invoicesUnpaid', 'Invoices \u2014 Unpaid', unpaidInvoices.length, `
      ${!isOwner ? `<p class="sub" style="margin-bottom:12px;">${t("Owner-only.")}</p>` : ''}
      ${unpaidInvoices.length === 0 ? '<div class="empty">${t("No unpaid invoices for this island.")}</div>' : unpaidInvoices.map(renderInvoiceRow).join('')}
    `)}
    ${section('invoicesPaid', 'Invoices \u2014 Paid', paidInvoices.length, `
      ${!isOwner ? `<p class="sub" style="margin-bottom:12px;">${t("Owner-only.")}</p>` : ''}
      ${paidInvoices.length === 0 ? '<div class="empty">${t("No paid invoices for this island.")}</div>' : paidInvoices.map(renderInvoiceRow).join('')}
    `)}
  `;
  document.getElementById('back-to-islands-btn').addEventListener('click', () => { state.reportIslandView = null; renderReports(); });
  document.querySelectorAll('[data-section-toggle]').forEach(b => b.addEventListener('click', () => {
    const key = b.dataset.sectionToggle;
    state.reportSectionsOpen[key] = !state.reportSectionsOpen[key];
    renderReportIslandDetail();
  }));

  document.getElementById('archive-photos-btn')?.addEventListener('click', async () => {
    for(const s of toArchive){ downloadPhoto(s); }
    const idsToArchive = new Set(toArchive.map(s => s.id));
    await withFreshShipments(list => {
      list.forEach(s => { if(idsToArchive.has(s.id)){ s.photo = null; s.imageArchived = true; } });
    });
    renderReportIslandDetail();
  });

  if(isOwner){
    panel.querySelectorAll('[data-report-inv-share]').forEach(b => b.addEventListener('click', () => { openInvoicePopup(b.dataset.reportInvShare); }));
    panel.querySelectorAll('[data-report-inv-pay]').forEach(b => b.addEventListener('click', async () => {
      await withFreshShipments(list => {
        const s = list.find(x => x.id === b.dataset.reportInvPay);
        if(s){ s.paid = true; s.paymentMethod = b.dataset.method; s.paidAt = new Date().toISOString(); }
      });
      syncShipmentToSheet(state.shipments.find(x => x.id === b.dataset.reportInvPay));
      renderReportIslandDetail();
    }));
    panel.querySelectorAll('[data-report-inv-unpay]').forEach(b => b.addEventListener('click', async () => {
      await withFreshShipments(list => {
        const s = list.find(x => x.id === b.dataset.reportInvUnpay);
        if(s){ s.paid = false; s.paymentMethod = null; s.paidAt = null; }
      });
      syncShipmentToSheet(state.shipments.find(x => x.id === b.dataset.reportInvUnpay));
      renderReportIslandDetail();
    }));
    panel.querySelectorAll('[data-cash-open]').forEach(b => b.addEventListener('click', () => {
      openCashPopup(b.dataset.cashOpen);
    }));
    panel.querySelectorAll('[data-report-inv-delete]').forEach(b => b.addEventListener('click', async () => {
      if(!await themedConfirm(t('Delete this invoice permanently? This cannot be undone.'))) return;
      await withFreshShipments(list => {
        const idx = list.findIndex(x => x.id === b.dataset.reportInvDelete);
        if(idx > -1) list.splice(idx, 1);
      });
      renderReportIslandDetail();
    }));
  }
}

// Filenames use both parties' name + mobile, sanitized for the filesystem.
function safeFilenamePart(str){
  return (str||'').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g,'') || 'unknown';
}
function photoFilename(s){
  const senderPart = `${safeFilenamePart(s.name)}-${safeFilenamePart(s.mobile)}`;
  const receiverPart = `${safeFilenamePart(s.receiverName)}-${safeFilenamePart(s.receiverMobile)}`;
  return `${senderPart}_${receiverPart}.jpg`;
}
// Shows the photo as a tappable filename link. Tapping it pops the photo
// up in a full-screen lightbox (see openPhotoLightbox/the global click
// handler below) instead of expanding it in place in the card -- nobody
// has to scroll past a photo they didn't ask to see, and once they do ask,
// they get an unobstructed full view rather than a cramped inline thumbnail.
function photoLinkHtml(s){
  // Once marked delivered, the photo is deliberately hidden from view --
  // its only remaining purpose is to let an accidental "delivered" tap be
  // corrected (see cleanupExpiredDeliveryPhotos above), not to stay
  // browsable after the fact. It's still sitting in the database
  // (encrypted) for up to 6 days in case that correction happens; if the
  // shipment gets marked back to undelivered, s.status is no longer
  // 'delivered' and this check passes again, showing the same photo.
  if(!s.photo || s.status === 'delivered') return '';
  const filename = photoFilename(s);
  return `
    <div class="items-details" style="margin-top:8px;">
      <a href="#" class="photo-open-link" data-photo-src="${escapeHtml(s.photo)}" data-photo-name="${escapeHtml(filename)}" style="display:block;font-size:calc(12px * var(--en-scale));color:var(--green);text-decoration:underline;">\ud83d\udcf7 ${escapeHtml(filename)}</a>
    </div>
  `;
}
// Adds a "slide it away to close" drag gesture to a popup card, alongside
// whatever other ways it already closes (tap the backdrop outside it,
// press its own close mark). One shared implementation wired into every
// popup that needs it (the photo lightbox below, the invoice popups
// further up/down the file) instead of a copy per popup, so it behaves
// identically -- and gets fixed in one place -- no matter which role's
// end opened it (owner, manager, staff, admin, or a customer's tracking
// link all end up calling the same opener functions).
// - freeDrag:true (used for the photo) lets the card be dragged away in
//   ANY direction, since there's nothing scrollable inside it to fight
//   over -- the whole card is just an image.
// - freeDrag:false/omitted (used for the invoice-style popups, which
//   scroll vertically when their content is tall) only starts the
//   dismiss-drag on a downward drag that begins with the panel already
//   scrolled to the very top. That's the same rule real bottom-sheet/
//   modal UIs use so a swipe meant to scroll the invoice never gets
//   hijacked into closing it instead -- scrolling down through a tall
//   invoice works exactly as before, and only a swipe down from the top
//   slides the card away.
// Touch-driven (this is a phone app), with mouse-drag support too so it
// still works from a desktop browser/admin screen.
function enableDragToDismiss(cardEl, overlayEl, closeFn, opts){
  if(!cardEl || !overlayEl) return;
  const freeDrag = !!(opts && opts.freeDrag);
  const threshold = 90;
  let active = false, startX = 0, startY = 0, dx = 0, dy = 0;

  const begin = (x, y, target) => {
    if(!freeDrag){
      // Bail out (let the normal vertical scroll happen) unless this drag
      // starts on/above the card while it's already scrolled to the top.
      if(cardEl.scrollTop > 0) return false;
    }
    active = true; startX = x; startY = y; dx = 0; dy = 0;
    cardEl.style.transition = 'none';
    return true;
  };
  const move = (x, y) => {
    if(!active) return;
    dx = x - startX; dy = y - startY;
    if(!freeDrag){
      if(dy < 0){ dx = 0; dy = 0; } // ignore an upward drag entirely -- that's a scroll, not a dismiss
      dx = 0; // vertical-only slide for the card popups, so it doesn't drift sideways
    }
    cardEl.style.transform = `translate(${dx}px, ${dy}px)`;
    const dist = Math.hypot(dx, dy);
    overlayEl.style.opacity = String(Math.max(0, 1 - dist / 350));
  };
  const finish = () => {
    if(!active) return;
    active = false;
    const dist = Math.hypot(dx, dy);
    cardEl.style.transition = 'transform 0.2s ease-out';
    overlayEl.style.transition = 'opacity 0.2s ease-out';
    if(dist > threshold){
      const angle = Math.atan2(dy, dx || 1);
      cardEl.style.transform = `translate(${Math.cos(angle)*900}px, ${Math.sin(angle)*900}px)`;
      overlayEl.style.opacity = '0';
      setTimeout(closeFn, 190);
    } else {
      cardEl.style.transform = 'translate(0,0)';
      overlayEl.style.opacity = '1';
    }
  };

  cardEl.addEventListener('touchstart', (e) => {
    if(e.touches.length !== 1) return;
    const t = e.touches[0];
    begin(t.clientX, t.clientY, e.target);
  }, { passive: true });
  cardEl.addEventListener('touchmove', (e) => {
    if(!active) return;
    const t = e.touches[0];
    move(t.clientX, t.clientY);
  }, { passive: true });
  cardEl.addEventListener('touchend', finish);
  cardEl.addEventListener('touchcancel', finish);

  cardEl.addEventListener('mousedown', (e) => {
    if(e.button !== 0) return;
    if(!begin(e.clientX, e.clientY, e.target)) return;
    const onMove = (ev) => move(ev.clientX, ev.clientY);
    const onUp = () => {
      finish();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}
function openPhotoLightbox(src, filename){
  const wrap = document.createElement('div');
  wrap.className = 'photo-lightbox-wrap';
  wrap.innerHTML = `
    <div class="photo-lightbox-card">
      <button type="button" class="photo-lightbox-close" aria-label="${t('Close')}">&times;</button>
      <img src="${escapeHtml(src)}" alt="${escapeHtml(filename || 'Photo')}">
    </div>
  `;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  // Only a tap that lands on the backdrop itself (outside the card) closes
  // the popup -- e.target === wrap is true for the space around the card,
  // since the card is a separate child element a tap on it wouldn't match.
  wrap.addEventListener('click', (e) => { if(e.target === wrap) close(); });
  wrap.querySelector('.photo-lightbox-close').addEventListener('click', close);
  // Drag the photo away in any direction to close it, same as tapping
  // outside or the close mark.
  enableDragToDismiss(wrap.querySelector('.photo-lightbox-card'), wrap, close, { freeDrag: true });
}
// Delegated globally (not re-attached per render) since photoLinkHtml's
// output gets inserted via innerHTML in many different card templates --
// this one listener catches every .photo-open-link regardless of which
// screen rendered it.
document.addEventListener('click', (e) => {
  const link = e.target.closest && e.target.closest('.photo-open-link');
  if(!link) return;
  e.preventDefault();
  e.stopPropagation();
  openPhotoLightbox(link.dataset.photoSrc, link.dataset.photoName);
});
function downloadPhoto(s){
  if(!s.photo) return;
  const a = document.createElement('a');
  a.href = s.photo;
  a.download = photoFilename(s);
  document.body.appendChild(a);
  a.click();
  a.remove();
}
function downloadDataUrl(dataUrl, filename){
  if(!dataUrl) return;
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // iOS Safari often ignores the download attribute for data URLs and just
  // navigates instead -- opening it in a new tab too means there's always a
  // way to save it (long-press -> Save Image) even if the click above does
  // nothing visible.
  window.open(dataUrl, '_blank');
}

// Trip manifest export -- a self-contained HTML report of every cargo item
// on the trip, including each shipment's loading photo (a CSV can't embed
// images meaningfully, so HTML is used instead -- it opens in any browser
// or photo viewer and saves straight to the device). No external service
// involved, whoever marks the trip in transit (owner or manager) gets this
// on their own phone.
function buildTripManifestHTML(trip, shipments){
  const rows = shipments.map(s => {
    const items = (s.items||[]).map(i => `${i.qty}x ${escapeHtml(i.name)}`).join(', ');
    return `
      <tr>
        <td>${escapeHtml(s.id)}</td>
        <td>${escapeHtml(s.name)}<br><span class="muted">${escapeHtml(s.mobile||'')}</span></td>
        <td>${escapeHtml(s.receiverName||'\u2014')}<br><span class="muted">${escapeHtml(s.receiverMobile||'')}</span></td>
        <td>${escapeHtml(s.island||'')}</td>
        <td>${items}</td>
        <td>${fmtMoney(s.total||0)}</td>
        <td>${escapeHtml(s.paid ? 'Paid' : 'Unpaid')}</td>
        <td>${s.photo ? `<img src="${escapeHtml(s.photo)}" alt="Loading photo for ${escapeHtml(s.id)}">` : '<span class="muted">No photo</span>'}</td>
      </tr>
    `;
  }).join('');
  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>Trip Manifest</title>
<style>
  body{font-family:-apple-system,Helvetica,Arial,sans-serif;margin:16px;color:#1a2e22;--en-scale:0.9;}
  h1{font-size:calc(18px * var(--en-scale));margin-bottom:2px;}
  p.sub{color:#6b7a70;margin-top:0;margin-bottom:16px;}
  table{width:100%;border-collapse:collapse;font-size:calc(13px * var(--en-scale));}
  th,td{border:1px solid #ddd;padding:8px;text-align:left;vertical-align:top;}
  th{background:#0f3d2e;color:#fff;}
  .muted{color:#888;font-size:calc(12px * var(--en-scale));}
  img{max-width:140px;max-height:140px;border-radius:6px;display:block;}
</style></head>
<body>
  <h1>${escapeHtml(trip.origin)} \u2192 ${escapeHtml((trip.destinations||[]).join(', '))}</h1>
  <p class="sub">${escapeHtml(fmtDMY(trip.date))} \u00b7 ${shipments.length} shipment(s)</p>
  <table>
    <thead><tr><th>Tracking Code</th><th>Sender</th><th>Receiver</th><th>Island</th><th>Items</th><th>Total</th><th>Payment</th><th>Photo</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</body></html>`;
}
function downloadTripManifest(trip, shipments){
  if(!shipments.length) return;
  const html = buildTripManifestHTML(trip, shipments);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const rawName = `${trip.origin}-to-${(trip.destinations||[]).join('-')}-${trip.date}-manifest.html`;
  const filename = rawName.replace(/[^a-zA-Z0-9.\-]+/g, '_');
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/* ---------------- Settings (owner only) ---------------- */
// Managers get full run of the boat except account details (Owner Settings
// -- payment info, links), the item list (Rates & Setup), and the customer
// directory, which stays owner-only.
const MANAGER_SETTINGS_SUBTABS = ['staff', 'trip', 'reports'];

function renderReportsSettingsSection(){
  const body = document.getElementById('settings-body');
  const today = new Date();
  const monthAgo = new Date(today.getTime() - 30*24*60*60*1000);
  const toInputDate = (d) => d.toISOString().slice(0,10);
  body.innerHTML = `
    <div class="settings-block">
      <h3>${t("Generate Report")}</h3>
      <p class="sub">${t("Pick a time frame and generate a summary -- revenue, shipment counts, and a per-island breakdown for that period.")}</p>
      <label>From</label>
      <input type="date" id="report-gen-from" value="${toInputDate(monthAgo)}">
      <label>To</label>
      <input type="date" id="report-gen-to" value="${toInputDate(today)}">
      <div style="display:flex;gap:8px;margin:10px 0 16px;flex-wrap:wrap;">
        <button type="button" class="btn btn-ghost" data-report-preset="today" style="flex:1;">${t("Today")}</button>
        <button type="button" class="btn btn-ghost" data-report-preset="week" style="flex:1;">${t("This Week")}</button>
        <button type="button" class="btn btn-ghost" data-report-preset="month" style="flex:1;">${t("This Month")}</button>
      </div>
      <button class="btn btn-primary" id="report-generate-btn" style="width:100%;">${t("Generate Report")}</button>
    </div>
    <div class="settings-block">
      <h3>${t("Detailed Reports")}</h3>
      <p class="sub">${t("Revenue by island, trip-by-trip drill-down, and the delivery photo archive.")}</p>
      <button class="btn btn-ghost" id="report-view-detailed-btn" style="width:100%;">${t("View Detailed Reports →")}</button>
    </div>
  `;
  body.querySelectorAll('[data-report-preset]').forEach(b => b.addEventListener('click', () => {
    const now = new Date();
    const fromEl = document.getElementById('report-gen-from');
    const toEl = document.getElementById('report-gen-to');
    if(b.dataset.reportPreset === 'today'){
      fromEl.value = toInputDate(now);
      toEl.value = toInputDate(now);
    } else if(b.dataset.reportPreset === 'week'){
      fromEl.value = toInputDate(startOfWeek());
      toEl.value = toInputDate(now);
    } else if(b.dataset.reportPreset === 'month'){
      // Full calendar month, not just "1st through today" -- the last day
      // of the month is day 0 of the *next* month.
      fromEl.value = toInputDate(new Date(now.getFullYear(), now.getMonth(), 1));
      toEl.value = toInputDate(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    }
  }));
  document.getElementById('report-generate-btn').addEventListener('click', () => {
    const fromVal = document.getElementById('report-gen-from').value;
    const toVal = document.getElementById('report-gen-to').value;
    if(!fromVal || !toVal){ alert(t('Pick both a start and end date.')); return; }
    const from = new Date(fromVal + 'T00:00:00');
    const to = new Date(toVal + 'T23:59:59');
    if(from > to){ alert(t('The start date is after the end date.')); return; }
    openGeneratedReportPopup(from, to);
  });
  document.getElementById('report-view-detailed-btn').addEventListener('click', () => {
    state.reportTripView = null; state.reportIslandView = null;
    renderReports();
    document.getElementById('panel').scrollTop = 0;
  });
}

// Builds a summary (revenue, counts, per-island breakdown, paid/unpaid
// split) for shipments logged within the chosen date range and shows it
// in a popup, with a Download button that exports the same summary as a
// plain-text file.
function openGeneratedReportPopup(from, to){
  const inRange = state.shipments.filter(s => s.loadedAt && !s.voided && new Date(s.loadedAt) >= from && new Date(s.loadedAt) <= to);
  const invoiced = inRange.filter(s => s.items && s.items.length);
  let totalRevenue = invoiced.reduce((sum,s) => sum + (s.total||0), 0);
  const paid = invoiced.filter(s => s.paid);
  const unpaid = invoiced.filter(s => !s.paid);
  let paidRevenue = paid.reduce((sum,s) => sum + (s.total||0), 0);
  const unpaidRevenue = unpaid.reduce((sum,s) => sum + (s.total||0), 0);
  const byIsland = {};
  invoiced.forEach(s => {
    byIsland[s.island] = byIsland[s.island] || {count:0, revenue:0};
    byIsland[s.island].count++;
    byIsland[s.island].revenue += (s.total||0);
  });
  let invoicedCount = invoiced.length;
  let paidCount = paid.length;

  // Delivered+paid shipments older than 12 hours get folded into a
  // per-month total and removed (see cleanupCompletedShipments) -- merge
  // those archived totals back in here for any month fully covered by
  // this date range, so a report covering past months doesn't silently
  // undercount once the individual records are gone. A month only
  // partially covered by the range is skipped, since the archived total
  // can't be split by day -- so a partial-month report may run slightly
  // low on already-archived data specifically.
  const monthlyReports = state.settings.monthlyReports || {};
  let includedArchivedMonth = false;
  Object.keys(monthlyReports).forEach(key => {
    const [y,m] = key.split('-').map(Number);
    const monthStart = new Date(y, m-1, 1, 0,0,0);
    const monthEnd = new Date(y, m, 0, 23,59,59);
    if(monthStart >= from && monthEnd <= to){
      const agg = monthlyReports[key];
      totalRevenue += agg.revenue || 0;
      paidRevenue += agg.revenue || 0; // archived shipments were paid by definition
      invoicedCount += agg.shipmentCount || 0;
      paidCount += agg.shipmentCount || 0;
      includedArchivedMonth = true;
      Object.keys(agg.byIsland||{}).forEach(isl => {
        byIsland[isl] = byIsland[isl] || {count:0, revenue:0};
        byIsland[isl].count += agg.byIsland[isl].count;
        byIsland[isl].revenue += agg.byIsland[isl].revenue;
      });
    }
  });
  const islandRows = Object.keys(byIsland).sort((a,b) => byIsland[b].revenue - byIsland[a].revenue);
  const rangeLabel = `${fmtDMY(from.toISOString())} \u2013 ${fmtDMY(to.toISOString())}`;

  closeGeneratedReportPopup();
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'generated-report-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" id="generated-report-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:440px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:4px;">
        <h3 style="margin-bottom:2px;">${t("Report")}</h3>
        <button type="button" class="btn btn-ghost" id="generated-report-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <p class="sub" style="margin-bottom:14px;">${escapeHtml(rangeLabel)}</p>
      <div class="stat-grid">
        <div class="stat-card"><div class="slabel">Total Revenue</div><div class="sval">${fmtMoney(totalRevenue)}</div></div>
        <div class="stat-card"><div class="slabel">${t("Shipments")}</div><div class="sval">${invoicedCount}</div></div>
        <div class="stat-card"><div class="slabel">Paid</div><div class="sval" style="color:var(--green);">${fmtMoney(paidRevenue)}</div></div>
        <div class="stat-card"><div class="slabel">Unpaid</div><div class="sval" style="color:var(--red);">${fmtMoney(unpaidRevenue)}</div></div>
      </div>
      ${includedArchivedMonth ? `<p class="note" style="margin-top:10px;">Includes archived totals for fully-covered past months \u2014 individual delivered &amp; paid records older than 12 hours are summarized here rather than kept in full.</p>` : ''}
      <h3 style="margin-top:18px;margin-bottom:8px;">${t("By Island")}</h3>
      ${islandRows.length ? islandRows.map(isl => `
        <div class="rate-row">
          <div class="name">${escapeHtml(isl)}</div>
          <div class="price">${byIsland[isl].count} shipment${byIsland[isl].count===1?'':'s'}</div>
          <div class="amt">${fmtMoney(byIsland[isl].revenue)}</div>
        </div>
      `).join('') : `<div class="empty" style="padding:16px 0;">${t("No shipments in this period.")}</div>`}
      <button class="btn btn-primary" id="generated-report-download-btn" style="width:100%;margin-top:18px;">${t("Download Report")}</button>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeGeneratedReportPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('generated-report-popup-close-btn').addEventListener('click', closeGeneratedReportPopup);
  document.getElementById('generated-report-download-btn').addEventListener('click', async () => {
    const boatName = _boatNameCache[CURRENT_BOAT_ID] || await getCurrentBoatName();
    const lines = [
      `${boatName} -- Report`,
      rangeLabel,
      '',
      `Total Revenue: ${fmtMoney(totalRevenue)}`,
      `Shipments: ${invoicedCount}`,
      `Paid: ${fmtMoney(paidRevenue)} (${paidCount})`,
      `Unpaid: ${fmtMoney(unpaidRevenue)} (${unpaid.length})`,
      '',
      'By Island:',
      ...islandRows.map(isl => `  ${isl}: ${byIsland[isl].count} shipment(s), ${fmtMoney(byIsland[isl].revenue)}`),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `report-${fromVal_(from)}-to-${fromVal_(to)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
}
function fromVal_(d){ return d.toISOString().slice(0,10); }
function closeGeneratedReportPopup(){
  if(document.getElementById('generated-report-popup-overlay')) unlockBodyScroll();
  document.getElementById('generated-report-popup-overlay')?.remove();
}


function staffShareMessage(name, pin, staffUrl, username, boatName){
  return `Hi ${name}, here's your ${boatName} staff sign-in.${username ? `\nUsername: ${username}` : ''}\nPIN: ${pin}\nSign in here: ${staffUrl}`;
}

async function openStaffSharePanel(name, pin, staffUrl, username){
  const boatName = await getCurrentBoatName();
  const msg = staffShareMessage(name, pin, staffUrl, username, boatName);
  const encoded = encodeURIComponent(msg);
  const wrap = document.createElement('div');
  wrap.style.position = 'fixed';
  wrap.style.inset = '0';
  wrap.style.background = 'rgba(6,30,50,0.45)';
  wrap.style.display = 'flex';
  wrap.style.alignItems = 'center';
  wrap.style.justifyContent = 'center';
  wrap.style.padding = '20px';
  wrap.style.zIndex = '9999';
  wrap.innerHTML = `
    <div class="themed-modal-panel">
      <h3>Share PIN with ${escapeHtml(name)}</h3>
      <p class="sub" style="margin-bottom:14px;">${t("Choose how to send the sign-in PIN and staff link.")}</p>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <button class="btn btn-app" id="share-whatsapp-btn">${appIcon('whatsapp')}${t("Share via WhatsApp")}</button>
        <button class="btn btn-app" id="share-viber-btn">${appIcon('viber')}${t("Share via Viber")}</button>
        <button class="btn btn-ghost" id="share-close-btn" style="border-color:var(--line);color:var(--ink);">${t("Cancel")}</button>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);
  document.getElementById('share-whatsapp-btn').addEventListener('click', () => {
    window.open(`https://wa.me/?text=${encoded}`, '_blank');
    wrap.remove();
  });
  document.getElementById('share-viber-btn').addEventListener('click', () => {
    window.open(`viber://forward?text=${encoded}`, '_blank');
    wrap.remove();
  });
  document.getElementById('share-close-btn').addEventListener('click', () => wrap.remove());
  wrap.addEventListener('click', (e) => { if(e.target === wrap) wrap.remove(); });
}

function renderStaffManagement(){
  const body = document.getElementById('settings-body');
  const staffUrl = siteLink(INTERNAL_HASH + '/' + CURRENT_BOAT_ID);
  const managerUrl = siteLink(MANAGER_HASH + '/' + CURRENT_BOAT_ID);
  const isManager = state.role === 'manager';
  // PINs are hashed server-side and never sent back to the client, so a
  // freshly generated/reset PIN only exists here, in memory, for as long
  // as this Staff Management screen stays open -- leaving and coming back
  // loses it, same as reloading the page. That's intentional: it's the
  // trade-off for PINs never being stored or transmitted in a readable
  // form after the moment they're created.
  const justSetPins = {}; // id -> plaintext pin, this screen-open only

  body.innerHTML = `
    <p class="sub" style="margin-bottom:12px;">${t("Tap a person to open their settings.")}</p>
    <div class="settings-block"${(state.settings.pendingStaff || []).length ? '' : ' hidden'}>
      <h3>${t("Pending Access Requests")}</h3>
      <div id="pending-list"></div>
    </div>
    ${isManager ? '' : `<div class="sf-list" style="margin-bottom:14px;"><button type="button" class="fl-line" id="all-staff-btn"><div><b>${t('All staff')}</b><small>${t('Days of leave, extra hours')}</small></div>${uiIcon('chev', 'chev')}</button></div>`}
    <div id="staff-list"></div>
    ${(PRO_ON && state.settings.planLimitsEnabled && (state.settings.staffUsers||[]).length >= (state.settings.isPro ? 10 : 2)) ? `
      <div class="note" style="margin-bottom:10px;">${state.settings.isPro ? t('You\u2019ve reached the 10-staff limit for this boat on the Pro plan.') : t('You\u2019ve reached the 2-staff limit on the Free plan. Upgrade to Pro for up to 10 per boat.')}</div>
      ${!state.settings.isPro ? `<button class="btn btn-amber" id="staff-section-upgrade-btn" style="width:100%;margin-bottom:10px;">${t('Upgrade to Pro')}</button>` : ''}
    ` : ''}
    <div class="fl-stack" style="margin:0 0 18px;">
      <button type="button" class="btn btn-primary" id="staff-add-btn">${t('Add a person')}</button>
      ${isManager ? '' : `<button type="button" class="btn btn-ghost" id="open-manager-invite-btn">${t('Add Manager')}</button>`}
    </div>
    <details class="sf-details"><summary>${t('Sign-in links')}</summary>
      <div class="url-box"><div><div class="tag-label">${t('Staff, to sign in or ask for access')}</div><div class="u">${escapeHtml(staffUrl)}</div></div></div>
      <div class="url-box"><div><div class="tag-label">${t('Staff, to add to the Home Screen')}</div><div class="u">${escapeHtml(baseUrl() + 'staff/')}</div></div></div>
      ${isManager ? '' : `<div class="url-box"><div><div class="tag-label">${t('Managers, to sign in')}</div><div class="u">${escapeHtml(managerUrl)}</div></div></div>`}
    </details>
  `;

  const renderPendingList = () => {
    const list = state.settings.pendingStaff || [];
    const el = document.getElementById('pending-list');
    if(!list.length){ el.innerHTML = `<div class="staff-empty">No pending requests.</div>`; return; }
    el.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${list.map((r,idx) => `
          <div class="staff-row">
            <div class="staff-row-info">
              <span class="sname">${escapeHtml(r.name)}</span>
              <span class="tag-meta">${escapeHtml(r.email)}${r.mobile ? ' \u00b7 '+telLink(r.mobile) : ''}</span>
            </div>
            <div class="staff-row-actions">
              <button class="btn btn-primary" data-approve="${idx}">${t("Approve")}</button>
              <button class="btn btn-danger" data-decline="${idx}">${t("Decline")}</button>
            </div>
          </div>
        `).join('')}
      </div>
    `;
    el.querySelectorAll('[data-decline]').forEach(b => b.addEventListener('click', async () => {
      const idx = parseInt(b.dataset.decline,10);
      b.disabled = true;
      await withFreshSettings(fresh => {
        const list = fresh.pendingStaff || [];
        const target = (state.settings.pendingStaff||[])[idx];
        if(target){ const pos = list.findIndex(r => r.id === target.id); if(pos>-1) list.splice(pos,1); }
      });
      renderPendingList();
    }));
    el.querySelectorAll('[data-approve]').forEach(b => b.addEventListener('click', async () => {
      const idx = parseInt(b.dataset.approve,10);
      b.disabled = true;
      let newPin = '';
      let approvedName = '';
      let newUsername = '';
      try{
        await withFreshSettings(async fresh => {
          const pending = fresh.pendingStaff || [];
          const target = (state.settings.pendingStaff||[])[idx];
          if(!target) return;
          const pos = pending.findIndex(r => r.id === target.id);
          if(pos > -1) pending.splice(pos,1);
          const users = fresh.staffUsers || (fresh.staffUsers = []);
          // Existing users[].pin values are hashed at this point, so they no
          // longer help avoid collisions -- only PINs generated earlier in
          // this same screen-open (justSetPins) can be usefully checked here.
          const usedPins = new Set(Object.values(justSetPins));
          do { newPin = String(Math.floor(1000 + Math.random()*9000)); } while(usedPins.has(newPin));
          newUsername = await generateStaffUsername(target.name, target.mobile, users.map(u => u.username).filter(Boolean));
          const newId = 'staff-'+Date.now();
          users.push({id:newId, name:target.name, email:target.email, mobile:target.mobile, pin:newPin, username:newUsername, status:'approved'});
          justSetPins[newId] = newPin;
          approvedName = target.name;
        });
      }catch(e){
        console.error('approve staff failed', e);
        alert(e.message || t('Could not approve this staff member. Try again.'));
        b.disabled = false;
        return;
      }
      renderPendingList();
      renderStaffList();
      if(newPin) openStaffSharePanel(approvedName, newPin, staffUrl, newUsername);
    }));
  };
  renderPendingList();

  // The people themselves, each with their own settings page (fleet/staff.js).
  const renderStaffList = () => { window.staffListIn?.(document.getElementById('staff-list')); };
  renderStaffList();
  document.getElementById('all-staff-btn')?.addEventListener('click', openAllStaff);
  document.getElementById('staff-add-btn').addEventListener('click', () => openStaffPerson(''));

  document.getElementById('staff-section-upgrade-btn')?.addEventListener('click', () => openProFeatureRequiredPopup(t('Adding more than 2 staff is a Pro feature. Upgrade to Pro to add up to 10 staff per boat.')));
  if(!isManager){
    function closeManagerInviteModal(){ document.getElementById('add-manager-popup-overlay')?.remove(); unlockBodyScroll(); }

    document.getElementById('open-manager-invite-btn')?.addEventListener('click', () => {
      if(PRO_ON && state.settings.planLimitsEnabled && !state.settings.isPro){
        openProFeatureRequiredPopup(t('Adding a manager is a Pro feature. Upgrade to Pro to give someone manager access.'));
        return;
      }
      closeManagerInviteModal();
      lockBodyScroll();
      const overlay = document.createElement('div');
      overlay.id = 'add-manager-popup-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2200;display:flex;align-items:center;justify-content:center;padding:20px;';
      overlay.innerHTML = `
        <div class="panel" style="max-width:400px;width:100%;margin:0;animation:invoice-pop-in 0.18s ease-out;">
          <h3 style="margin-bottom:12px;">${t("Add Manager")}</h3>
          <label>${t("Manager's name")}</label>
          <input type="text" id="manager-invite-name" placeholder="${t("e.g. Ahmed")}">
          <label>${t("Mobile number")}</label>
          <input type="tel" id="manager-invite-mobile" placeholder="${t("e.g. 771 2345")}">
          <div style="display:flex;gap:8px;">
            <button class="btn btn-ghost" id="manager-invite-cancel-btn" style="flex:1;">${t("Cancel")}</button>
            <button class="btn btn-primary" id="manager-invite-create-btn" style="flex:1;">${t("Add Manager")}</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
      overlay.addEventListener('click', (e) => { if(e.target === overlay) closeManagerInviteModal(); });
      document.getElementById('manager-invite-cancel-btn').addEventListener('click', closeManagerInviteModal);
      const checkManagerMobile = wireMobileValidation('manager-invite-mobile');
      document.getElementById('manager-invite-create-btn').addEventListener('click', async () => {
        const name = document.getElementById('manager-invite-name').value.trim();
        const mobile = document.getElementById('manager-invite-mobile').value.trim();
        if(!name){ alert('Enter the manager\u2019s name.'); return; }
        if(!checkManagerMobile()) return;
        const createBtn = document.getElementById('manager-invite-create-btn');
        createBtn.disabled = true;
        let newPin = '', newUsername = '', newId = '';
        try{
          await withFreshSettings(async fresh => {
            const managers = fresh.managerUsers || (fresh.managerUsers = []);
            const usedPins = new Set(Object.values(justSetPins));
            do { newPin = String(Math.floor(1000 + Math.random()*9000)); } while(usedPins.has(newPin));
            const allUsernames = managers.map(u => u.username).concat((fresh.staffUsers||[]).map(u => u.username)).filter(Boolean);
            newUsername = await generateStaffUsername(name, mobile, allUsernames);
            newId = 'manager-'+Date.now();
            managers.push({id:newId, name, mobile, pin:newPin, username:newUsername});
          });
        }catch(e){
          console.error('add manager failed', e);
          alert(e.message || t('Could not add this manager. Try again.'));
          createBtn.disabled = false;
          return;
        }
        justSetPins[newId] = newPin;
        closeManagerInviteModal();
        renderStaffList();
        openStaffSharePanel(name, newPin, managerUrl, newUsername);
      });
    });
  }
}

function renderOwnerSettings(){
  const body = document.getElementById('settings-body');
  const edit = state.settingsEdit;

  const bankSet = !!(state.settings.bankAccountName || state.settings.bankAccountNumber);
  const bankField = (edit.bank || !bankSet) ? `
      <label>${t("Account name")}</label>
      <input type="text" id="bank-name-input" placeholder="e.g. Ahmed Ibrahim" value="${escapeHtml(state.settings.bankAccountName)}">
      <label>${t("Account number")}</label>
      <input type="text" id="bank-number-input" placeholder="${t("e.g. 7730000123456")}" value="${escapeHtml(state.settings.bankAccountNumber)}">
      ${window.isSpeedboat?.() ? `<label for="bank-usd-input">${t("USD account number, for tourists (optional)")}</label>
      <input type="text" id="bank-usd-input" value="${escapeHtml(state.settings.bankAccountNumberUsd || '')}">` : ''}
      <div style="display:flex;gap:8px;">
        <button class="btn btn-primary" id="save-bank-details-btn" style="flex:1;">${t("Save Payment Details")}</button>
        ${bankSet ? `<button class="btn btn-ghost" id="cancel-bank-btn">${t("Cancel")}</button>` : ''}
      </div>
    ` : `
      <label>${t("Account name")}</label>
      <div class="view-field"><span class="vf-value" style="font-family:'Figtree',sans-serif;">${escapeHtml(state.settings.bankAccountName) || '\u2014'}</span></div>
      <label>${t("Account number")}</label>
      <div class="view-field">
        <span class="vf-value">${escapeHtml(state.settings.bankAccountNumber) || '\u2014'}</span>
        <button class="vf-edit" id="edit-bank-btn">${t("Edit")}</button>
      </div>
      ${window.isSpeedboat?.() ? `<label>${t("USD account number")}</label><div class="view-field"><span class="vf-value">${escapeHtml(state.settings.bankAccountNumberUsd || '') || '\u2014'}</span></div>` : ''}
    `;

  // Payment details and the account page (links, deleting the boat) are
  // two separate rows in More, so nobody meets Delete while editing a bank.
  if(state.settingsTab === 'account'){
  body.innerHTML = `
    <div class="settings-block">
      <h3>${t("Owner Links")}</h3>
      <div class="url-box"><div><div class="tag-label">Owner sign-in link</div><div class="u">${escapeHtml(siteLink('org'))}</div></div></div>
      <div class="url-box"><div><div class="tag-label">Owner \u2014 for Add to Home Screen</div><div class="u">${escapeHtml(baseUrl() + 'owner/')}</div></div></div>
      <div class="note">${t("Keep this link private to yourself.")}</div>
    </div>

    <div class="settings-block">
      <h3 style="color:var(--red);">${t("Permanent Deletion")}</h3>
      <p class="sub" style="margin-bottom:12px;">${t("Permanently deletes this boat \u2014 its trips, shipments, invoices, fleet records, and staff/manager access. This cannot be undone.")}</p>
      <button class="btn btn-danger" id="delete-boat-btn" style="width:100%;">${t("Delete This Boat")}</button>
    </div>
  `;
  } else {
  body.innerHTML = `
    <div class="settings-block">
      <h3>${t("Payment Details")}</h3>
      <p class="sub" style="margin-bottom:12px;">${t("Shown on shared invoice images so customers know where to send bank transfers. Pre-filled from your account signup, but editable separately for this boat. Leave blank to hide this from invoices.")}</p>
      ${bankField}
    </div>
  `;
  }

  const byId = (id) => document.getElementById(id);

  byId('edit-bank-btn')?.addEventListener('click', () => { state.settingsEdit.bank = true; renderOwnerSettings(); });
  byId('cancel-bank-btn')?.addEventListener('click', () => { state.settingsEdit.bank = false; renderOwnerSettings(); });
  byId('save-bank-details-btn')?.addEventListener('click', async () => {
    const name = byId('bank-name-input').value.trim();
    const number = byId('bank-number-input').value.trim(), usd = byId('bank-usd-input')?.value.trim();
    await withFreshSettings(fresh => { fresh.bankAccountName = name; fresh.bankAccountNumber = number; if(usd !== undefined) fresh.bankAccountNumberUsd = usd; });
    state.settingsEdit.bank = false;
    renderOwnerSettings();
  });
  byId('delete-boat-btn')?.addEventListener('click', () => { openDeleteBoatPopup(); });

}
// Owner-facing "delete this boat" confirmation: a red panel, an explicit
// warning, and the account password typed again -- the server checks it.
function openDeleteBoatPopup(){
  const overlay = document.createElement('div');
  overlay.id = 'delete-boat-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2400;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-width:380px;width:100%;margin:0;border:1.5px solid var(--red);">
      <h3 style="margin-bottom:6px;color:var(--red);">${t("Delete This Boat?")}</h3>
      <p class="sub" style="margin-bottom:12px;">${t("This permanently deletes this boat and everything on it \u2014 trips, shipments, invoices, fleet records, and staff/manager access. This cannot be undone.")}</p>
      <label>${t("Enter your account password to confirm")}</label>
      <input type="password" id="delete-boat-pin">
      <div class="pin-error" id="delete-boat-error"></div>
      <div style="display:flex;gap:8px;margin-top:8px;">
        <button class="btn btn-ghost" id="delete-boat-cancel" style="flex:1;">${t("Cancel")}</button>
        <button class="btn btn-danger" id="delete-boat-confirm" style="flex:1;">${t("Delete Boat")}</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const input = document.getElementById('delete-boat-pin');
  input.focus();
  const close = () => overlay.remove();
  document.getElementById('delete-boat-cancel').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if(e.target === overlay) close(); });
  const go = async () => {
    const errorEl = document.getElementById('delete-boat-error');
    const btn = document.getElementById('delete-boat-confirm');
    const entered = input.value;
    if(!entered){ errorEl.textContent = t('Enter your account password.'); return; }
    errorEl.textContent = '';
    btn.disabled = true; btn.textContent = t('Deleting\u2026');
    try{
      const res = await api(`/api/boats/${CURRENT_BOAT_ID}`, { method: 'DELETE', body: { passkey: entered } });
      const data = await res.json().catch(() => ({}));
      if(!res.ok || !data.ok){
        errorEl.textContent = data.waitSeconds ? signInError(data) : t(data.error || 'Could not delete this boat. Try again.');
        btn.disabled = false; btn.textContent = t('Delete Boat');
        return;
      }
      close();
      state.orgBoats = (state.orgBoats || []).filter(b => b.id !== CURRENT_BOAT_ID);
      goToMyBoats();
    }catch(e){
      console.error('delete boat failed', e);
      errorEl.textContent = t('Something went wrong. Try again.');
      btn.disabled = false; btn.textContent = t('Delete Boat');
    }
  };
  document.getElementById('delete-boat-confirm').addEventListener('click', go);
  input.addEventListener('keydown', e => { if(e.key === 'Enter') go(); });
}

// name, key in the boat's settings, its edit switch, label, example
const CHAT_LINKS = [
  ['whatsapp', 'whatsappLink', 'tripWhatsapp', 'WhatsApp number or group link', 'e.g. 7777777 or https://chat.whatsapp.com/...'],
  ['viber', 'viberLink', 'tripViber', 'Viber number or group link', 'e.g. 7777777 or https://invite.viber.com/...'],
];
function renderTripSettings(){
  const body = document.getElementById('settings-body');
  const edit = state.settingsEdit;

  const tripD = state.settings.tripDefaults || {};
  const trackingSet = !!tripD.trackingLink;

  body.classList.toggle('only-contacts', !!window.isSpeedboat?.());
  // The number is changed with a code (fleet/number.js), by the owner only.
  const contactsField = `
      <label>${t("Mobile number of this boat")}</label>
      <div class="view-field" style="margin-bottom:14px;">
        <span class="vf-value">${escapeHtml(tripD.boatContacts) || '\u2014'}</span>
        ${state.role === 'owner' ? `<button class="vf-edit" id="edit-trip-contacts-btn">${t("Change")}</button>` : ''}
      </div>
    `;

  const trackingField = (edit.tripTracking || !trackingSet) ? `
      <label>${t("Tracking link")}</label>
      <input type="text" id="trip-tracking-input" placeholder="${t("e.g. https://m.followme.mv/public/...")}" value="${escapeHtml(tripD.trackingLink||'')}">
      <div style="display:flex;gap:8px;margin-bottom:14px;">
        <button class="btn btn-primary" id="save-trip-tracking-btn" style="flex:1;">Save Tracking Link</button>
        ${trackingSet ? `<button class="btn btn-ghost" id="cancel-trip-tracking-btn">${t("Cancel")}</button>` : ''}
      </div>
    ` : `
      <label>${t("Tracking link")}</label>
      <div class="view-field" style="margin-bottom:14px;">
        <span class="vf-value" style="word-break:break-all;">${escapeHtml(tripD.trackingLink) || '\u2014'}</span>
        <button class="vf-edit" id="edit-trip-tracking-btn">${t("Edit")}</button>
      </div>
    `;

  const chatField = ([name, key, open, label, example]) => {
    const now = tripD[key] || '';
    return `<label>${appIcon(name)}${t(label)}</label>${edit[open] || !now ? `
      <input type="text" id="trip-${name}-input" placeholder="${t(example)}" value="${escapeHtml(now)}">
      <div style="display:flex;gap:8px;margin-bottom:14px;">
        <button class="btn btn-primary" id="save-trip-${name}-btn" style="flex:1;">${t('Save')}</button>
        ${now ? `<button class="btn btn-ghost" id="cancel-trip-${name}-btn">${t("Cancel")}</button>` : ''}
      </div>` : `
      <div class="view-field" style="margin-bottom:14px;">
        <span class="vf-value" style="word-break:break-all;">${escapeHtml(now)}</span>
        <button class="vf-edit" id="edit-trip-${name}-btn">${t("Edit")}</button>
      </div>`}`;
  };
  const tripField = contactsField + trackingField + CHAT_LINKS.map(chatField).join('');

  const routes = state.settings.routes || [];
  const allIslandsForCoords = getAllKnownIslands();
  const islandCoords = state.settings.islandCoords || {};

  body.innerHTML = `
    <div class="settings-block">
      <h3>${t("Trip Defaults")}</h3>
      <p class="sub" style="margin-bottom:12px;">${t("Fixed details used on every trip announcement, since these rarely change. Set once here instead of retyping them each time you plan a trip.")}</p>
      ${tripField}
    </div>

    <div class="settings-block">
      <h3>${t("Boat Routes")}</h3>
      <p class="sub" style="margin-bottom:12px;">${t("The routes this boat mainly ferries. Once set, picking an origin on the New Trip form fills in destinations and the loading location automatically.")}</p>
      <div id="routes-list">
        ${routes.length === 0 ? `<div class="empty">${t("No routes set up yet.")}</div>` : routes.map((r, idx) => `
          <div class="item-result-row" style="display:inline-flex;width:fit-content;max-width:100%;margin-bottom:6px;flex-wrap:wrap;">
            <span>${escapeHtml(r.origin)} \u2192 ${escapeHtml((r.destinations||[]).join(', '))}</span>
            <button class="btn btn-danger" data-del-route="${idx}" style="padding:6px 10px;font-size:calc(12px * var(--en-scale));">${t("Remove")}</button>
          </div>
        `).join('')}
      </div>
      ${(!isProAccount() && routes.length >= 1) ? `
        <div class="note" style="margin-top:12px;">${t('Free plan is limited to 1 route with 1 destination island. Upgrade to Pro to add more routes and destinations.')}</div>
        <button class="btn btn-amber" id="routes-upgrade-btn" style="width:100%;margin-top:10px;">${t('Upgrade to Pro')}</button>
      ` : `
        <div style="margin-top:12px;">
          <label>${t("Origin")}</label>
          <input type="text" id="route-origin-input" placeholder="${t("e.g. Male'")}">
          ${isProAccount() ? `
            <label>${t("Destinations (one per line)")}</label>
            <textarea id="route-dests-input" rows="2" placeholder="e.g. Maalhos&#10;Himandhoo&#10;Feridhoo"></textarea>
          ` : `
            <label>${t("Destination")}</label>
            <input type="text" id="route-dests-input" placeholder="${t("e.g. Maalhos")}">
            <div class="note" style="margin:4px 0 0;">${t('Free plan: 1 origin, 1 destination. Upgrade to Pro for multiple routes and destinations.')}</div>
          `}
          <label>${t("Loading location / jetty (optional)")}</label>
          <input type="text" id="route-location-input" placeholder="${t("e.g. Male' T-Jetty Area")}">
          <button class="btn btn-primary" id="add-route-btn" style="width:100%;">${t("+ Add Route")}</button>
        </div>
      `}
    </div>

    <div class="settings-block">
      <h3>${t('Island Locations (GPS Auto-Tracking)')}</h3>
      <p class="sub" style="margin-bottom:12px;">${t('Tap Open Google Maps, find the island and drop a pin on it, copy the coordinates there (tap the pin, then Copy), then paste them into the box below and tap Save. Once an island has a saved location, "Start GPS Tracking" on the Home screen can auto-mark a trip in transit when the boat moves 500m from its origin, and auto-detect which island it has arrived at.')}</p>
      <div id="island-coords-list">
        ${allIslandsForCoords.length === 0 ? `<div class="empty">${t('Add a boat route above first \u2014 islands to set locations for will show up here.')}</div>` : allIslandsForCoords.map(isl => {
          const c = islandCoords[isl];
          return `
            <div class="item-result-row" style="display:inline-flex;width:fit-content;max-width:100%;margin-bottom:6px;flex-wrap:wrap;align-items:flex-start;gap:8px;">
              <div style="min-width:160px;">
                <div style="font-weight:500;">${escapeHtml(isl)}</div>
                <div class="tag-meta" data-island-coord-display="${escapeHtml(isl)}">${c ? `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}` : t('No location set')}</div>
              </div>
              ${c ? `
                <button class="btn btn-danger" data-clear-island-coord="${escapeHtml(isl)}" style="padding:8px 12px;font-size:calc(12px * var(--en-scale));">${t('Clear')}</button>
              ` : `
                <a class="btn btn-ghost" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(isl)}" target="_blank" rel="noopener" style="padding:8px 12px;font-size:calc(12px * var(--en-scale));text-decoration:none;">${t('\ud83d\udccd Open Google Maps')}</a>
                <div style="display:flex;gap:8px;width:100%;">
                  <input type="text" data-island-coord-input="${escapeHtml(isl)}" placeholder="${t('Paste Google Maps link or lat, lng')}" style="flex:1;min-width:0;margin-bottom:0;">
                  <button class="btn btn-primary" data-save-island-coord="${escapeHtml(isl)}" style="padding:8px 12px;font-size:calc(12px * var(--en-scale));flex-shrink:0;">${t('Save')}</button>
                </div>
              `}
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <div class="settings-block">
      <h3>${t("Trip Manifest File")}</h3>
      <p class="sub">${t("When a trip is marked in transit, a file listing every loaded shipment (sender, receiver, items, totals, and loading photos) is downloaded automatically to the phone of whoever marked it — owner or manager. Opens right in the browser. No setup needed.")}</p>
    </div>
  `;

  const byId = (id) => document.getElementById(id);

  byId('edit-trip-contacts-btn')?.addEventListener('click', () => { document.getElementById('panel').scrollTop = 0; navigateToSettingsSubtab('number'); });
  byId('edit-trip-tracking-btn')?.addEventListener('click', () => { state.settingsEdit.tripTracking = true; renderTripSettings(); });
  byId('cancel-trip-tracking-btn')?.addEventListener('click', () => { state.settingsEdit.tripTracking = false; renderTripSettings(); });
  byId('save-trip-tracking-btn')?.addEventListener('click', async () => {
    const trackingLink = byId('trip-tracking-input').value.trim();
    await withFreshSettings(fresh => { fresh.tripDefaults = Object.assign({}, fresh.tripDefaults, { trackingLink }); });
    state.settingsEdit.tripTracking = false;
    renderTripSettings();
  });

  for(const [name, key, open] of CHAT_LINKS){
    byId(`edit-trip-${name}-btn`)?.addEventListener('click', () => { state.settingsEdit[open] = true; renderTripSettings(); });
    byId(`cancel-trip-${name}-btn`)?.addEventListener('click', () => { state.settingsEdit[open] = false; renderTripSettings(); });
    byId(`save-trip-${name}-btn`)?.addEventListener('click', async () => {
      const link = byId(`trip-${name}-input`).value.trim();
      await withFreshSettings(fresh => { fresh.tripDefaults = Object.assign({}, fresh.tripDefaults, { [key]: link }); });
      state.settingsEdit[open] = false;
      renderTripSettings();
    });
  }

  byId('add-route-btn')?.addEventListener('click', async () => {
    const origin = byId('route-origin-input').value.trim();
    const destsInput = byId('route-dests-input');
    // Free plan renders a single-line input for this field instead of the
    // Pro textarea, so there's nothing to split on newlines there -- just
    // take the one value. Either way, non-Pro accounts are hard-capped at
    // one destination and one route total here too, not just hidden in
    // the UI, in case this ever gets called from somewhere that skipped
    // the render-time gating above.
    let destinations = destsInput.tagName === 'TEXTAREA'
      ? destsInput.value.split('\n').map(s=>s.trim()).filter(Boolean)
      : [destsInput.value.trim()].filter(Boolean);
    if(!isProAccount()){
      if((state.settings.routes||[]).length >= 1){ openProFeatureRequiredPopup(t('Adding more than one route or destination is a Pro feature. Upgrade to Pro to add more.')); return; }
      destinations = destinations.slice(0, 1);
    }
    const location = byId('route-location-input').value.trim();
    if(!origin || destinations.length === 0){ alert(t('Enter an origin and at least one destination.')); return; }
    await withFreshSettings(fresh => {
      fresh.routes = fresh.routes || [];
      fresh.routes.push({ origin, destinations, location });
    });
    renderTripSettings();
  });
  byId('routes-upgrade-btn')?.addEventListener('click', () => openProFeatureRequiredPopup(t('Adding more than one route or destination is a Pro feature. Upgrade to Pro to add more.')));
  document.querySelectorAll('[data-del-route]').forEach(b => b.addEventListener('click', async () => {
    const idx = parseInt(b.dataset.delRoute, 10);
    if(!await themedConfirm(t('Remove this route?'))) return;
    await withFreshSettings(fresh => {
      if(fresh.routes) fresh.routes.splice(idx, 1);
    });
    renderTripSettings();
  }));

  document.querySelectorAll('[data-save-island-coord]').forEach(b => b.addEventListener('click', async () => {
    const island = b.dataset.saveIslandCoord;
    const input = document.querySelector(`[data-island-coord-input="${CSS.escape(island)}"]`);
    const parsed = parseLatLngFromText(input ? input.value : '');
    if(!parsed){ alert(t('Could not find coordinates in that \u2014 paste a Google Maps link or a "lat, lng" pair.')); return; }
    await withFreshSettings(fresh => {
      fresh.islandCoords = fresh.islandCoords || {};
      fresh.islandCoords[island] = parsed;
    });
    renderTripSettings();
  }));
  document.querySelectorAll('[data-clear-island-coord]').forEach(b => b.addEventListener('click', async () => {
    const island = b.dataset.clearIslandCoord;
    await withFreshSettings(fresh => {
      if(fresh.islandCoords) delete fresh.islandCoords[island];
    });
    renderTripSettings();
  }));
}

async function loadGoogleSheetsStatus(){
  const el = document.getElementById('google-sheets-status');
  if(!el) return;
  try{
    const res = await api(`/api/google/status?boatId=${encodeURIComponent(CURRENT_BOAT_ID)}`);
    const data = await res.json().catch(() => ({}));
    if(!document.getElementById('google-sheets-status')) return; // navigated away
    if(!data.configured){
      el.innerHTML = `<div class="empty">${t("This feature isn't set up on the server yet. Ask your developer to add Google API credentials.")}</div>`;
      return;
    }
    if(data.connected){
      el.innerHTML = `
        <div class="view-field"><span class="vf-value" style="font-family:'Figtree',sans-serif;">${escapeHtml(data.email)}</span></div>
        <button class="btn btn-ghost" id="google-disconnect-btn" style="width:100%;margin-top:8px;">${t("Disconnect Google Account")}</button>
      `;
      document.getElementById('google-disconnect-btn').addEventListener('click', async () => {
        if(!await themedConfirm(t('Disconnect this Google account? New trips will stop getting sheets until you reconnect.'))) return;
        api('/api/google/disconnect', { method:'POST', body: { boatId: CURRENT_BOAT_ID } }).then(() => loadGoogleSheetsStatus());
      });
    } else {
      el.innerHTML = `<button class="btn btn-primary" id="google-connect-btn" style="width:100%;">${t("Connect Google Account")}</button>`;
      document.getElementById('google-connect-btn').addEventListener('click', async () => {
        const r = await api(`/api/google/auth-url?boatId=${encodeURIComponent(CURRENT_BOAT_ID)}`);
        const d = await r.json().catch(() => ({}));
        if(d.url) location.href = d.url;
        else alert(t('Could not start Google connection. Try again.'));
      });
    }
  }catch(e){
    console.error('loadGoogleSheetsStatus failed', e);
    if(el) el.innerHTML = `<div class="empty">${t("Could not check Google connection status.")}</div>`;
  }
}

// Customers aren't a separate saved list -- they're derived live from every
// shipment ever logged for this boat, deduplicated by mobile number (the
// true unique identifier, since two different senders can share a name).
// This keeps the directory always in sync with real activity with no extra
// data entry or storage needed.
function renderCustomerDirectory(){
  const body = document.getElementById('settings-body');
  const routes = state.settings.routes || [];
  const routeIslands = new Set();
  routes.forEach(r => (r.destinations||[]).forEach(d => routeIslands.add(d)));
  (state.shipments||[]).forEach(s => { if(s.island) routeIslands.add(s.island); });
  const islands = Array.from(routeIslands).sort();
  const selectedIsland = state.customerDirectoryIsland || '';

  const byMobile = new Map();
  (state.shipments||[]).forEach(s => {
    if(selectedIsland && s.island !== selectedIsland) return;
    if(s.mobile && s.name){
      const key = s.mobile;
      if(!byMobile.has(key)) byMobile.set(key, { name: s.name, mobile: s.mobile, islands: new Set() });
      if(s.island) byMobile.get(key).islands.add(s.island);
    }
  });
  const customers = Array.from(byMobile.values()).sort((a,b) => a.name.localeCompare(b.name));

  body.innerHTML = `
    <div class="settings-block">
      <h3>${t("Customer Check-In Link")}</h3>
      <div class="url-box"><div><div class="tag-label">Put this on your QR code / share with customers</div><div class="u">${escapeHtml(siteLink('c/' + CURRENT_BOAT_ID))}</div></div></div>
      <div class="note">${t("This is what your senders and receivers use to check in cargo and track shipments for THIS boat specifically.")}</div>
      <div style="text-align:center;background:var(--surface);border:1.5px solid var(--line);border-radius:10px;padding:16px;margin-top:12px;">
        <img id="boat-link-qr" alt="QR code for this boat's customer check-in link" width="220" height="220" style="max-width:100%;">
        <div class="note" style="margin-top:10px;">${t("Print this or display it on the boat -- customers scan it with their phone camera to check in cargo. Press and hold the image to save it to your phone.")}</div>
      </div>
    </div>

    <div class="settings-block">
      <h3>${t("Customers")}</h3>
      <p class="sub" style="margin-bottom:12px;">${t("Everyone who has sent cargo on this boat, one entry per mobile number (in case two senders share a name).")}</p>
      <label>${t("Filter by island")}</label>
      <select id="customer-island-filter" style="width:auto;min-width:160px;max-width:100%;">
        <option value="">All islands</option>
        ${islands.map(isl => `<option value="${escapeHtml(isl)}" ${selectedIsland===isl?'selected':''}>${escapeHtml(isl)}</option>`).join('')}
      </select>
      <div style="margin-top:14px;">
        ${customers.length === 0 ? '<div class="empty">${t("No customers yet.")}</div>' : customers.map(c => `
          <div class="item-result-row" style="display:inline-flex;width:fit-content;max-width:100%;margin-bottom:6px;">
            <span>${escapeHtml(c.name)} \u2014 ${escapeHtml(c.mobile)}</span>
            <span class="rprice">${escapeHtml(Array.from(c.islands).join(', '))}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
  // Drawn on the phone, so the link is not sent to anyone.
  loadScriptOnce('/lib/qrcode.js').then(() => {
    const img = document.getElementById('boat-link-qr'), code = qrcode(0, 'M');
    code.addData(siteLink('c/' + CURRENT_BOAT_ID)); code.make();
    if(img) img.src = code.createDataURL(8, 16);
  }).catch(e => console.error('QR code failed to load', e));

  document.getElementById('customer-island-filter').addEventListener('change', (e) => {
    state.customerDirectoryIsland = e.target.value;
    renderCustomerDirectory();
  });
}

function closeRatesDownloadFormatPopup(){
  const overlay = document.getElementById('rates-download-format-overlay');
  if(overlay) unlockBodyScroll();
  overlay?.remove();
}
function openRatesDownloadFormatPopup(){
  closeRatesDownloadFormatPopup();
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'rates-download-format-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:360px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;">
        <h3 style="margin-bottom:2px;">${t("Download Item List")}</h3>
        <button type="button" class="btn btn-ghost" id="rates-download-format-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <p class="sub" style="margin-top:-6px;">${t("Choose a file format.")}</p>
      <button class="btn btn-primary" id="rates-download-json-btn" style="width:100%;margin-bottom:10px;">${t("Download as JSON")}</button>
      <button class="btn btn-primary" id="rates-download-xlsx-btn" style="width:100%;">${t("Download as Excel")}</button>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeRatesDownloadFormatPopup(); });
  document.getElementById('rates-download-format-close-btn').addEventListener('click', closeRatesDownloadFormatPopup);
  document.getElementById('rates-download-json-btn').addEventListener('click', async () => {
    const boatName = _boatNameCache[CURRENT_BOAT_ID] || await getCurrentBoatName();
    const payload = JSON.stringify({ seafareRatesExport: true, boatName, exportedAt: new Date().toISOString(), rates: state.rates }, null, 2);
    const dataUrl = 'data:application/json;charset=utf-8,' + encodeURIComponent(payload);
    const filename = `seeplan-rates-${(boatName||'boat').replace(/[^a-z0-9]+/gi,'-').toLowerCase()}.json`;
    downloadDataUrl(dataUrl, filename);
    closeRatesDownloadFormatPopup();
  });
  document.getElementById('rates-download-xlsx-btn').addEventListener('click', async () => {
    const btn = document.getElementById('rates-download-xlsx-btn');
    const boatName = _boatNameCache[CURRENT_BOAT_ID] || await getCurrentBoatName();
    btn.disabled = true; const originalLabel = btn.textContent; btn.textContent = t('Preparing\u2026');
    try{
      await loadScriptOnce('/lib/xlsx.js');
      const ws = XLSX.utils.json_to_sheet(state.rates.map(r => ({ Name: r.name, Price: r.price })));
      ws['!cols'] = [{ wch: 36 }, { wch: 12 }];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Rates');
      const filename = `seeplan-rates-${(boatName||'boat').replace(/[^a-z0-9]+/gi,'-').toLowerCase()}.xlsx`;
      XLSX.writeFile(wb, filename);
      closeRatesDownloadFormatPopup();
    }catch(e){
      console.error('rates xlsx export failed', e);
      alert(t("Could not create the Excel file. Check your connection and try again."));
      btn.disabled = false; btn.textContent = originalLabel;
    }
  });
}

function renderRatesSetup(){
  const body = document.getElementById('settings-body');
  body.innerHTML = `
    <div class="settings-block">
      <div style="margin-bottom:14px;">
        <div style="display:flex;gap:8px;margin-bottom:6px;">
          <button class="btn btn-ghost" id="download-rates-btn" style="flex:0 0 auto;padding:6px 12px;font-size:calc(12px * var(--en-scale));">${t("Download")}</button>
          <button class="btn btn-ghost" id="upload-rates-btn" style="flex:0 0 auto;padding:6px 12px;font-size:calc(12px * var(--en-scale));">${t("Upload List")}</button>
        </div>
        <input type="file" id="upload-rates-input" accept="application/json,.json,.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style="display:none;">
      </div>
      <h3>${t("Item Rates")}</h3>
      <p class="sub" style="margin-top:-6px;">${t("This list belongs to this boat only \u2014 other boats in your organization keep their own separate list and prices, even after you download/upload between them.")}</p>
      <div style="display:flex;gap:8px;align-items:flex-end;margin-bottom:16px;">
        <div style="flex:1;"><label>${t("New item name")}</label><input type="text" id="new-rate-name" style="margin-bottom:0;"></div>
        <div style="width:100px;"><label>${t("Price")}</label><input type="text" id="new-rate-price" style="margin-bottom:0;"></div>
        <button class="btn btn-ghost" id="add-rate-btn" style="height:44px;">${t("Add")}</button>
      </div>
      <div class="note" id="rates-transfer-note" style="display:none;"></div>
      <div id="rates-list"></div>
    </div>

    <div class="settings-block">
      <h3>${t("QR Link Override")}</h3>
      <label>${t("Public URL customers should scan (once published/hosted)")}</label>
      <input type="text" id="qr-url-input" placeholder="${t("https://yourdomain.com/cargo-log")}" value="${escapeHtml(state.settings.qrUrl)}">
      <button class="btn btn-primary" id="save-qr-btn">${t("Save Link")}</button>
      <div class="note">${t("Leave blank to just use this page's own address for the customer link shown above.")}</div>
    </div>
  `;

  // Items uploaded together carry an `uploadedAt` timestamp (set below,
  // persisted as part of the rate object itself -- not just local UI
  // state) so the "New Items Uploaded" grouping survives reloads and
  // naturally dissolves on its own: an item only counts as "new" while
  // Date.now() - uploadedAt is under a week. Nothing has to actively move
  // it back into the main list -- once a week has passed, the next render
  // just no longer sees it as new. Manually-added single items (via the
  // Add button below) never get this field, so they've always gone
  // straight into the regular list, same as before.
  const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const isRecentlyUploaded = (r) => r.uploadedAt && (Date.now() - r.uploadedAt) < ONE_WEEK_MS;
  let newSectionCollapsed = false; // UI-only, resets each time this screen opens

  const renderRatesList = () => {
    const container = document.getElementById('rates-list');
    if(!state.rates.length){
      container.innerHTML = `<div class="empty" style="padding:16px 0;">${t("No items yet — add one above.")}</div>`;
      return;
    }
    const newItems = state.rates.filter(isRecentlyUploaded);
    const olderItems = state.rates.filter(r => !isRecentlyUploaded(r));
    const rowHtml = (r) => `
      <div class="rate-edit-row">
        <input type="text" data-rate-name="${escapeHtml(r.id)}" value="${escapeHtml(r.name)}" style="flex:1;">
        <input type="text" class="price-input" data-rate-price="${escapeHtml(r.id)}" value="${escapeHtml(r.price)}">
        <button class="btn btn-danger" data-rate-del="${escapeHtml(r.id)}" title="${t("Remove")}">\u00d7</button>
      </div>
    `;
    container.innerHTML = `
      <div class="rates-list-card">
        ${newItems.length ? `
          <div class="rates-section-label${newSectionCollapsed ? ' is-collapsed' : ''}" id="new-items-toggle">
            <span>${t('New Items Uploaded')} (${newItems.length})</span>
            <span class="rsl-chevron">\u25be</span>
          </div>
          ${newSectionCollapsed ? '' : newItems.map(rowHtml).join('')}
        ` : ''}
        ${olderItems.map(rowHtml).join('')}
      </div>
    `;
    if(newItems.length){
      document.getElementById('new-items-toggle').addEventListener('click', () => {
        newSectionCollapsed = !newSectionCollapsed;
        renderRatesList();
      });
    }
    document.querySelectorAll('[data-rate-name]').forEach(inp => inp.addEventListener('change', async () => {
      await withFreshRates(fresh => { const r = fresh.find(x => x.id === inp.dataset.rateName); if(r) r.name = inp.value; });
    }));
    document.querySelectorAll('[data-rate-price]').forEach(inp => inp.addEventListener('change', async () => {
      await withFreshRates(fresh => { const r = fresh.find(x => x.id === inp.dataset.ratePrice); if(r) r.price = parseFloat(inp.value) || 0; });
    }));
    document.querySelectorAll('[data-rate-del]').forEach(b => b.addEventListener('click', async () => {
      const item = state.rates.find(r => r.id === b.dataset.rateDel);
      if(!item) return;
      if(!await themedConfirm(`Remove "${item.name}" from the item list? This can't be undone.`)) return;
      await withFreshRates(fresh => { const i = fresh.findIndex(r => r.id === item.id); if(i > -1) fresh.splice(i, 1); });
      renderRatesList();
    }));
  };
  renderRatesList();

  document.getElementById('download-rates-btn').addEventListener('click', () => {
    openRatesDownloadFormatPopup();
  });

  document.getElementById('upload-rates-btn').addEventListener('click', () => {
    document.getElementById('upload-rates-input').click();
  });
  document.getElementById('upload-rates-input').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = ''; // allow re-selecting the same file later
    if(!file) return;
    const noteEl = document.getElementById('rates-transfer-note');
    const isExcel = /\.xlsx?$/i.test(file.name) || file.type.includes('spreadsheet') || file.type.includes('ms-excel');
    try{
      let incoming = null;
      if(isExcel){
        await loadScriptOnce('/lib/xlsx.js');
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        const firstSheet = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(firstSheet, { defval: '' });
        // Accepts either "Name"/"Price" headers (as exported above) or
        // lowercase "name"/"price" -- so a sheet someone builds by hand
        // works the same as one round-tripped through Download (Excel).
        incoming = rows.map(row => ({
          name: row.Name ?? row.name ?? row.NAME ?? '',
          price: row.Price ?? row.price ?? row.PRICE ?? 0,
        }));
      } else {
        const text = await file.text();
        const parsed = JSON.parse(text);
        incoming = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.rates) ? parsed.rates : null);
      }
      if(!incoming) throw new Error('not a rates list');
      // Existing items are kept as-is -- uploaded items are added as new
      // entries on top, never replacing or overwriting what's already
      // here, so ids are always regenerated even if the file has its own.
      const cleaned = incoming
        .filter(r => r && typeof r.name === 'string' && r.name.trim())
        .map((r, i) => ({ id: `rate-${Date.now()}-${i}`, name: String(r.name).trim(), price: Number(r.price) || 0, uploadedAt: Date.now() }));
      if(!cleaned.length) throw new Error('empty list');
      await withFreshRates(fresh => { fresh.unshift(...cleaned); });
      renderRatesList();
      noteEl.style.display = 'block';
      noteEl.textContent = t("Added {n} new item(s) to this boat's list \u2014 your existing items were kept. Edit freely, it won't affect any other boat.").replace('{n}', cleaned.length);
    }catch(err){
      console.error('rates upload failed', err);
      noteEl.style.display = 'block';
      noteEl.textContent = t("Could not read that file -- make sure it's a rates list (JSON or Excel) with Name and Price columns.");
    }
  });

  document.getElementById('add-rate-btn').addEventListener('click', async () => {
    const name = document.getElementById('new-rate-name').value.trim();
    const price = parseFloat(document.getElementById('new-rate-price').value) || 0;
    if(!name) return;
    const rate = { id:'rate-'+Date.now(), name, price };
    await withFreshRates(fresh => { fresh.push(rate); });
    document.getElementById('new-rate-name').value=''; document.getElementById('new-rate-price').value='';
    renderRatesList();
  });

  document.getElementById('save-qr-btn').addEventListener('click', async () => {
    const qrUrl = document.getElementById('qr-url-input').value.trim();
    await withFreshSettings(fresh => { fresh.qrUrl = qrUrl; });
    renderSettings();
  });
}

/* ---------------- Main render dispatch ---------------- */
let lastRenderedTab = null;
// Trip and Cargo show the same cards and share the same pop-ups.
const CARGO_TABS = ['dashboard', 'shipments'];
let lastDrawnTab = null;
function render(){
  updateHeaderProBadge();
  if(state.suspended){ renderBoatSuspendedPage({ name: _boatNameCache[CURRENT_BOAT_ID] || '', suspension_note: state.suspended.note }); return; }
  if(state.unknownBoat && state.entryMode !== 'org'){ renderInvalidLinkScreen('This boat is no longer here. Ask the boat owner for a new link.'); return; }
  if(state.entryMode === 'internal' && !INTERNAL_ROLES.includes(state.role)){
    renderGate();
    return;
  }
  document.getElementById('gate-area').innerHTML = '';
  document.getElementById('gate-area').style.display = 'none';
  document.getElementById('tabs').style.display = 'flex';
  document.getElementById('panel').style.display = 'block';

  document.getElementById('mode-toggle').style.display = 'none';

  const allowed = getRoleTabs()[state.role].map(t => t.id);
  if(!allowed.includes(state.tab)) state.tab = defaultTab(state.role);
  // Trip and Cargo belong to a cargo boat.
  if(window.isSpeedboat?.() && ['dashboard', 'shipments', 'invoices', 'track'].includes(state.tab)) state.tab = 'booking';
  renderTabs();
  if(!(state.tab === 'settings' && state.settingsTab === 'reports')){ state.reportTripView = null; state.reportIslandView = null; }

  // Every time the Dashboard is freshly opened (not on every re-render
  // while already there, e.g. from polling) it lands on whichever island
  // the boat has actually arrived at, per the Trips tab's "Boat arrived
  // at" selection -- staff don't have to re-tap the island chip each time
  // they switch back in.
  if(state.tab !== lastRenderedTab){
    document.querySelector('.shell')?.style.setProperty('--tp', '0');
    document.querySelector('.shell')?.classList.remove('badge-tucked');
    const scrollable = document.getElementById('panel') || document.getElementById('gate-area');
    if(scrollable) scrollable.scrollTop = 0;
  }
  lastRenderedTab = state.tab;

  // Cash popup can be opened from Dashboard, Invoices, or Reports -- only
  // clean it up when navigating to some other tab entirely, not on every
  // render (which includes background polling refreshes while it's open).
  if(!['dashboard','shipments','invoices','reports'].includes(state.tab)){
    if(document.getElementById('cash-popup-overlay')) unlockBodyScroll();
    document.getElementById('cash-popup-overlay')?.remove();
  }

  if(!CARGO_TABS.includes(state.tab)){
    // Same three overlays as above -- if the person switches tabs while
    // one is open (rather than closing it first), it was being yanked out
    // of the DOM directly here without ever going through its close
    // function, which is exactly what left the scroll lock stuck on and
    // caused the same page-jump bug through a second path.
    if(document.getElementById('load-modal-overlay') || document.getElementById('invoice-popup-overlay') || document.getElementById('deliver-other-popup-overlay')) unlockBodyScroll();
    document.getElementById('load-modal-overlay')?.remove();
    document.getElementById('invoice-popup-overlay')?.remove();
    document.getElementById('deliver-other-popup-overlay')?.remove();
  }
  if(!CARGO_TABS.includes(state.tab)){
    if(document.getElementById('finish-trip-popup-overlay')) unlockBodyScroll();
    document.getElementById('finish-trip-popup-overlay')?.remove();
  }
  if(!CARGO_TABS.includes(state.tab) && state.tab !== 'invoices'){
    if(document.getElementById('invoice-list-popup-overlay')) unlockBodyScroll();
    document.getElementById('invoice-list-popup-overlay')?.remove();
  }

  if(state.tab !== lastDrawnTab){ document.getElementById('panel').innerHTML = ''; lastDrawnTab = state.tab; }
  if(state.tab === 'dashboard' || state.tab === 'shipments') renderDashboard();
  else if(state.tab === 'start') renderCustomerStart();
  else if(state.tab === 'checkin') renderCheckin();
  else if(state.tab === 'track') renderTrack();
  else if(state.tab === 'invoices') renderInvoices();
  else if(state.tab === 'settings') renderSettings();
  else if(window.areaOf?.(state.tab)) areaOf(state.tab).draw();
  else if(['fleet', 'booking', 'people', 'work', 'money'].includes(state.tab)){
    if(state.tab === 'fleet' && window.renderFleet) renderFleet();
    else { // the Fleet file didn't arrive: Trip and Cargo still work
      document.getElementById('panel').innerHTML = `<div class="empty" style="padding:48px 20px;">${t('Could not load. Check your connection and try again.')}<br><button type="button" class="btn btn-primary" id="fleet-reload-btn" style="margin-top:16px;">${t('Try again')}</button></div>`;
      document.getElementById('fleet-reload-btn').addEventListener('click', () => location.reload());
    }
  }
}

/* ---------------- Redesign: shared bits ---------------- */
const UI_ICONS = {
  fleet:'<path d="M12 3v12"/><path d="M12 4.500l6 8h-6"/><path d="M3.500 16h17l-2.500 4.500h-12z"/>',
  trip:'<path d="M3 17l1.5-6h15L21 17"/><path d="M5 17v2a1 1 0 001 1h12a1 1 0 001-1v-2"/><path d="M12 3v8"/><path d="M8 6l4-3 4 3"/>',
  cargo:'<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  more:'<path d="M4 7h16M4 12h16M4 17h16"/>',
  seat:'<path d="M4 7a2 2 0 012-2h12a2 2 0 012 2v3a2 2 0 000 4v3a2 2 0 01-2 2H6a2 2 0 01-2-2v-3a2 2 0 000-4z"/><path d="M14 5v2.500M14 10.800v2.400M14 16.500V19"/>',
  speed:'<path d="M2 14h20l-3 5H6z"/><path d="M7 14l3-5h5l3 5"/><path d="M2 9h4M3 6h5"/>',
  search:'<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>',
  chev:'<path d="M9 6l6 6-6 6"/>', back:'<path d="M15 6l-6 6 6 6"/>',
  money:'<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/>',
  report:'<path d="M5 20V10M12 20V4M19 20v-7"/>',
  people:'<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.5 2.6-6 6-6s6 2.5 6 6"/><path d="M16 5.2a3.2 3.2 0 010 5.6M18 14.6c1.9.9 3 2.9 3 5.4"/>',
  staff:'<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="10" r="2.5"/><path d="M8.5 17c.5-1.8 1.8-2.8 3.5-2.8s3 1 3.5 2.8"/>',
  tag:'<path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="7.5" cy="8.5" r="1.3"/>',
  route:'<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H15a3 3 0 000-6H9a3 3 0 010-6h6.5"/>',
  card:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/>',
  gear:'<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
  text:'<path d="M4 19l5-13 5 13M6 14.5h6M15.5 19l2.8-7 2.7 7M16.5 16.8h3.6"/>',
  globe:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  star:'<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z"/>',
  out:'<path d="M14 4h4a2 2 0 012 2v12a2 2 0 01-2 2h-4M10 16l-4-4 4-4M6 12h10"/>',
  phone:'<path d="M5 4h4l1.500 4.500L8 10.500a12 12 0 005.500 5.500l2-2.500L20 15v4a1.500 1.500 0 01-1.600 1.500C10.800 20 4 13.200 3.500 5.600A1.500 1.500 0 015 4z"/>',
  share:'<path d="M12 15V4M8 7.500L12 3.500l4 4M5 13v5a2 2 0 002 2h10a2 2 0 002-2v-5"/>',
  pin:'<path d="M12 21s7-6.200 7-11a7 7 0 10-14 0c0 4.800 7 11 7 11z"/><circle cx="12" cy="10" r="2.500"/>',
  qr:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v1M14 20h1M20 20h1"/>',
  photo:'<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8.500 7l1.500-3h4l1.500 3"/><circle cx="12" cy="13.500" r="3.500"/>',
  check:'<path d="M5 12.500l4.500 4.500L19 7.500"/>',
  bell:'<path d="M6 16.500V11a6 6 0 0112 0v5.500l1.500 2h-15z"/><path d="M10 21a2.200 2.200 0 004 0"/>',
};
function uiIcon(name, cls){
  return `<svg ${cls ? `class="${cls}"` : ''} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${UI_ICONS[name]}</svg>`;
}
// The sign of WhatsApp or Viber, beside its name.
function appIcon(name){ return `<img class="app-icon" src="/fleet/${name}.png" alt="" width="22" height="22">`; }
// Fills {placeholders} in a translated sentence.
function tf(s, vars){
  return Object.keys(vars).reduce((out,k) => out.split('{'+k+'}').join(vars[k]), t(s));
}
function sumTotal(list){ return list.reduce((n,s) => n + (s.total||0), 0); }
function currentOpenTrip(){
  const open = (state.trips||[]).filter(x => !x.finished);
  return open.find(x => x.active) || soonestTrip(open);
}
function soonestTrip(list){ const at = x => `${x.date || ''} ${x.departureTime || '99'}`; return [...list].sort((a,b) => at(a).localeCompare(at(b)))[0] || null; }
const mayDo = what => window.may ? may(what) : true;
function isTripLead(){ return state.role === 'owner' || state.role === 'manager'; }
function isUnpaid(s){ return !!(s.invoiceId && !s.voided && !s.paid); }
function isOnBoard(s){ return s.status === 'loaded' || s.status === 'in_transit'; }
// A small themed dialog with a heading and any number of choices.
// Resolves to the picked choice's value, or null when dismissed.
// `stop`: what is asked cannot be undone. The yes is red, the no says so, and a
// quick second tap on what opened it answers nothing.
function askChoice(title, message, choices, stop, close){
  return new Promise(resolve => {
    lockBodyScroll();
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2150;display:flex;align-items:center;justify-content:center;padding:20px;';
    overlay.innerHTML = `
      <div class="panel" role="dialog" aria-modal="true" style="max-width:400px;width:100%;max-height:88vh;overflow-y:auto;margin:0;">
        <h3 style="font-size:calc(18px * var(--en-scale));">${escapeHtml(title)}</h3>
        ${message ? `<p class="sub" style="white-space:pre-line;">${escapeHtml(message)}</p>` : ''}
        <div class="trip-main">
          ${choices.map((c,i) => `<button type="button" class="btn ${!c.main ? 'btn-ghost' : stop ? 'btn-stop' : 'btn-primary'}" data-choice="${i}">${escapeHtml(c.label)}</button>`).join('')}
          <button type="button" class="btn btn-ghost" data-choice="x">${stop || close || t('Cancel')}</button>
        </div>
      </div>`;
    const opened = Date.now();
    const done = v => { overlay.remove(); unlockBodyScroll(); resolve(v); };
    overlay.addEventListener('click', e => {
      if(stop && Date.now() - opened < 500) return;
      if(e.target === overlay){ done(null); return; }
      const b = e.target.closest('[data-choice]');
      if(b) done(b.dataset.choice === 'x' ? null : choices[+b.dataset.choice].value);
    });
    document.body.appendChild(overlay);
  });
}

/* ---------------- Trip (home for owner, manager and staff) ---------------- */
function renderTripCard(trip){
  const mine = state.shipments.filter(s => s.tripId === trip.id);
  const pending = mine.filter(s => s.status === 'pending').length;
  const aboard = mine.filter(isOnBoard).length;
  const stage = !trip.departed ? 0 : (!trip.arrivedIsland ? 1 : 2);
  const steps = ['Loading','At sea','Delivering','Finished'];
  const when = [fmtDMY(trip.date)];
  if(trip.loadingTime) when.push(`${t('Loading')} ${trip.loadingTime}`);
  if(trip.departureTime) when.push(`${t('Departure')} ${trip.departureTime}`);
  const lead = isTripLead(), sails = lead || (mayDo('sail') && mayDo('cargo')); // who moves the trip on
  const leftHere = trip.arrivedIsland ? mine.filter(s => isOnBoard(s) && s.island === trip.arrivedIsland).length : 0;
  const stopped = stage === 0 && window.fleetStop ? fleetStop() : '';
  let say = '', main = [], extra = [];
  if(!trip.active && lead){
    main.push(`<button class="btn btn-primary btn-lg" data-trip-active="${escapeHtml(trip.id)}">${t('Use this trip now')}</button>`);
  } else if(stage === 0){
    say = tf('{a} to load, {b} loaded.', {a:pending, b:aboard});
    if(stopped) main.push(`<button class="btn btn-primary btn-lg" data-trip-fault>${t('See the fault')}</button>`);
    if(sails && stopped) main.push(`<button class="btn btn-ghost btn-lg" disabled>${uiIcon('trip')}${t('Boat is leaving')}</button>`);
    else if(sails){
      main.push(`<button class="btn ${pending ? 'btn-ghost' : 'btn-primary'} btn-lg" data-trip-depart="${escapeHtml(trip.id)}">${uiIcon('trip')}${t('Boat is leaving')}</button>`);
    }
  } else if(stage === 1){
    say = tf('The boat is at sea. On board: {b}.', {b:aboard});
    if(sails) main.push(`<button class="btn btn-primary btn-lg" data-trip-arrive="${escapeHtml(trip.id)}">${uiIcon('pin')}${t('Boat has arrived')}</button>`);
  } else {
    say = tf('At {island}. {a} to deliver here, {b} left on the boat.', {island:trip.arrivedIsland, a:leftHere, b:aboard - leftHere});
    if(sails){
      const allDone = aboard === 0;
      main.push(`<button class="btn ${allDone ? 'btn-primary' : 'btn-ghost'} btn-lg" data-trip-finish="${escapeHtml(trip.id)}">${uiIcon('check')}${t('Finish Trip')}</button>`);
      if(!allDone && (trip.destinations||[]).length > 1) main.unshift(`<button class="btn ${leftHere ? 'btn-ghost' : 'btn-primary'} btn-lg" data-trip-arrive="${escapeHtml(trip.id)}">${uiIcon('pin')}${t('Arrived at next island')}</button>`);
    }
  }
  if(lead){
    extra.push(`<button class="btn-link" data-trip-announce="${escapeHtml(trip.id)}">${uiIcon('share')}${t('Share trip details')}</button>`);
    extra.push(isGpsTrackingThisDevice(trip.id)
      ? `<button class="btn-link" data-gps-stop="${escapeHtml(trip.id)}">${uiIcon('pin')}${t('Stop GPS Tracking')}</button>`
      : `<button class="btn-link" data-gps-start="${escapeHtml(trip.id)}">${uiIcon('pin')}${t('Start GPS Tracking')}</button>`);
  }
  if(sails && stage === 1) extra.push(`<button class="btn-link" data-trip-finish="${escapeHtml(trip.id)}">${uiIcon('check')}${t('Finish Trip')}</button>`);
  if(!mayDo('cargo')) say = '';
  return `
    <section class="trip-card">
      <h2 class="route">${escapeHtml(trip.origin)} \u2192 ${escapeHtml((trip.destinations||[]).join(', '))}</h2>
      <p class="when">${escapeHtml(when.join(' \u00b7 '))}${trip.location ? `<br>${escapeHtml(trip.location)}` : ''}</p>
      ${window.tripCrewBox ? tripCrewBox(trip) : ''}
      <ol class="trip-steps">${steps.map((s,i) => `<li class="${i < stage ? 'done' : (i === stage ? 'now' : '')}"${i === stage ? ' aria-current="step"' : ''}>${t(s)}</li>`).join('')}</ol>
      ${stopped ? stopNote(stopped, isGpsTrackingThisDevice(trip.id) ? 'GPS will not mark the boat as gone until this is cleared.' : 'Loading can go on, but the trip can\u2019t leave yet.') : ''}
      ${say ? `<p class="trip-say">${escapeHtml(say)}</p>` : ''}
      ${main.length ? `<div class="trip-main">${main.join('')}</div>` : ''}
      ${isGpsTrackingThisDevice(trip.id) ? `<div class="note" style="margin-top:12px;">${t('\ud83d\udccd GPS tracking is on \u2014 keep this phone on the boat, charged, and this page open.')}</div>` : ''}
      ${extra.length ? `<div class="trip-extra">${extra.join('')}</div>` : ''}
    </section>`;
}
function wireTripCard(root){
  const on = (sel, fn) => root.querySelectorAll(sel).forEach(b => b.addEventListener('click', () => fn(b)));
  on('[data-trip-active]', b => {
    const id = b.dataset.tripActive;
    state.trips.forEach(x => { x.active = (x.id === id); });
    renderDashboard();
    withFreshTrips(l => { l.forEach(x => { x.active = (x.id === id); }); }).then(() => renderDashboard());
  });
  on('[data-trip-depart]', async b => { b.disabled = true; await departTrip(b.dataset.tripDepart); b.disabled = false; });
  on('[data-trip-fault]', () => { if(isTripLead()) openFleetBoat(CURRENT_BOAT_ID, 'faults').then(() => { location.hash = 'fleet'; }); else location.hash = 'fleet'; });
  on('[data-trip-arrive]', b => chooseArrivedIsland(b.dataset.tripArrive));
  on('[data-trip-finish]', b => openFinishTripPopup(b.dataset.tripFinish));
  on('[data-trip-announce]', b => openAnnouncementPopup(b.dataset.tripAnnounce));
  on('[data-gps-start]', b => {
    if(!isProAccount()){ openProFeatureRequiredPopup(t('Live GPS tracking is a Pro feature. Upgrade to Pro to automatically track this trip.')); return; }
    startGpsTracking(b.dataset.gpsStart);
  });
  on('[data-gps-stop]', () => { stopGpsTracking(); renderDashboard(); });
}
async function departTrip(tripId){
  const trip = (state.trips||[]).find(x => x.id === tripId);
  if(!trip) return;
  const held = () => { renderDashboard(); alert(`${t('This boat can\u2019t sail')}: ${fleetStop()}`); };
  await window.loadFleetBoat?.();
  if(window.fleetStop?.()){ held(); return; }
  const mine = state.shipments.filter(s => s.tripId === tripId);
  const pending = mine.filter(s => s.status === 'pending').length;
  const loaded = mine.filter(s => s.status === 'loaded').length;
  const msg = tf('Loaded: {b}. After this, no more cargo can be added to the trip. The cargo list will be saved to this phone.', {b:loaded})
    + (pending ? '\n\n' + tf('Not loaded yet: {a}.', {a:pending}) : '');
  const ok = await askChoice(t('Is the boat leaving now?'), msg, [{label:t('Yes, the boat is leaving'), value:true, main:true}]);
  if(!ok) return;
  try{ await markTripInTransit(tripId); }
  catch(e){
    console.error('markTripInTransit failed', e);
    if(e.status === 423 && await window.loadFleetBoat?.() && fleetStop()){ held(); return; }
    alert(t('Could not mark this trip in transit. Check your connection and try again.'));
    return;
  }
  downloadTripManifest(trip, mine);
  renderDashboard();
}
async function chooseArrivedIsland(tripId){
  const trip = (state.trips||[]).find(x => x.id === tripId);
  if(!trip) return;
  const aboard = state.shipments.filter(s => s.tripId === tripId && isOnBoard(s));
  const choices = (trip.destinations||[]).filter(d => d !== trip.arrivedIsland)
    .map(d => ({ label: `${d} (${aboard.filter(s => s.island === d).length})`, value: d, main: true }));
  if(trip.arrivedIsland) choices.push({ label: t('Not arrived yet'), value: '__none' });
  const pick = await askChoice(t('Where is the boat now?'), t('The number is how much cargo is waiting for that island.'), choices);
  if(!pick) return;
  const island = pick === '__none' ? null : pick;
  const at = island ? new Date().toISOString() : null;
  try{
    await withFreshTrips(l => { const x = l.find(y => y.id === tripId); if(x){ x.arrivedIsland = island; x.arrivedAt = at; } });
  }catch(e){
    console.error('arrival save failed', e);
    alert(t('Something went wrong. Try again.'));
  }
  renderDashboard();
}

const _sheetAsked = new Set(); // trips from a weekly plan get their Google Sheet when they are up
function renderDashboard(){
  const panel = document.getElementById('panel');
  checkProExpiryWarning();
  checkProActivationAck();
  if(state.addCustomerOpen){ renderAddCargo(panel); return; }
  if(window.planOpen?.()){ if(plan.view === 'form') planForm(panel, ''); else plan.draw(); return; }
  const trip = currentOpenTrip(), coming = window.comingBox ? comingBox(trip) : '';
  const stillOpen = state.shipments.filter(s => isTripFinished(s.tripId) && (isOnBoard(s) || isUnpaid(s)));
  const leftoverNote = stillOpen.length ? `
    <button type="button" class="sf-choice" data-leftover>
      <span class="ic">${uiIcon('cargo')}</span>
      <span><b>${tf('{n} from earlier trips', {n:stillOpen.length})}</b><small>${t('Not delivered or not paid yet. Tap to see them.')}</small></span>
    </button>` : '';
  if(!trip){
    if(isTripLead()){ renderTrips(coming + leftoverNote); }
    else { panel.innerHTML = `<h2>${t('Trip')}</h2><div class="empty">${t('No trip has been planned yet.')}</div>${coming}${leftoverNote}`; }
    wireLeftover(panel); window.wirePlan?.(panel);
    return;
  }
  const byRecent = (a,b) => lastActivityTime(b) - lastActivityTime(a);
  const pending = state.shipments.filter(s => s.status === 'pending' && !isTripFinished(s.tripId)).sort(byRecent);
  const mine = state.shipments.filter(s => s.tripId === trip.id);
  let body = '';
  if(!mayDo('cargo')){ /* their boat's trip, without the cargo */ }
  else if(!trip.departed){
    body = `
      <div class="list-head"><h3>${t('To load')} (${pending.length})</h3></div>
      <button class="btn btn-ghost" data-add-cargo style="width:100%;margin-bottom:12px;">+ ${t('Add cargo')}</button>
      ${pending.length ? pending.map(cargoCard).join('') : `<div class="empty">${mine.length ? t('Everything is loaded.') : t('No cargo yet. Customers can send it from your link, or you can add it here.')}</div>`}`;
  } else if(trip.arrivedIsland){
    const here = mine.filter(s => (isOnBoard(s) && s.island === trip.arrivedIsland)
      || (s.status === 'delivered' && isUnpaid(s) && (s.deliveredIsland || s.island) === trip.arrivedIsland))
      .sort((a,b) => (isOnBoard(b) - isOnBoard(a)) || byRecent(a,b));
    body = `
      <div class="list-head"><h3>${escapeHtml(tf('For {island}', {island:trip.arrivedIsland}))} (${here.length})</h3></div>
      ${here.length ? here.map(cargoCard).join('') : `<div class="empty">${t('Everything for this island is delivered and paid.')}</div>`}`;
  } else {
    const aboard = mine.filter(isOnBoard);
    const per = (trip.destinations||[]).concat([...new Set(aboard.map(s => s.island))].filter(i => !(trip.destinations||[]).includes(i)))
      .map(i => [i, aboard.filter(s => s.island === i)]).filter(x => x[1].length);
    body = per.length ? `
      <div class="list-head"><h3>${t('On board')}</h3></div>
      <div class="sf-list">${per.map(([isl,l]) => `<button type="button" class="sf-row" data-go-island="${escapeHtml(isl)}"><span class="grow">${escapeHtml(isl)}</span><span class="end">${l.length}</span>${uiIcon('chev','chev')}</button>`).join('')}</div>` : '';
  }
  panel.innerHTML = renderTripCard(trip) + coming + body + (leftoverNote ? `<div style="margin-top:18px;">${leftoverNote}</div>` : '');
  wireTripCard(panel);
  window.wirePlan?.(panel);
  if(trip.plan && trip.active && !trip.googleSheetId && isTripLead() && !_sheetAsked.has(trip.id)){ _sheetAsked.add(trip.id); createGoogleSheetForTrip(trip); }
  wireCargoCards(panel);
  wireLeftover(panel);
  panel.querySelector('[data-add-cargo]')?.addEventListener('click', openAddCargo);
  panel.querySelectorAll('[data-go-island]').forEach(b => b.addEventListener('click', () => {
    state.cargoFilter = 'deliver'; state.cargoIsland = b.dataset.goIsland; location.hash = 'shipments';
  }));
}
function wireLeftover(root){
  root.querySelector('[data-leftover]')?.addEventListener('click', () => {
    state.cargoIsland = ''; state.cargoQuery = '';
    state.cargoFilter = state.shipments.some(s => isTripFinished(s.tripId) && isOnBoard(s)) ? 'deliver' : 'unpaid';
    location.hash = 'shipments';
  });
}

/* ---------------- Cargo cards ---------------- */
function cargoStatusPill(s){
  if(isTripFinished(s.tripId) && isOnBoard(s)) return `<span class="status-pill status-bad">${t('Not Delivered')}</span>`;
  const trip = (state.trips||[]).find(x => x.id === s.tripId);
  if(isOnBoard(s) && trip && trip.departed && trip.arrivedIsland === s.island) return `<span class="status-pill status-pending">${t('To deliver')}</span>`;
  const label = { pending:'To load', loaded:'Loaded', in_transit:'At sea', delivered:'Delivered' }[s.status] || s.status;
  return `<span class="status-pill status-${escapeHtml(s.status)}">${t(label)}</span>`;
}
function canDeliverNow(s){
  const trip = (state.trips||[]).find(x => x.id === s.tripId);
  return (s.status === 'in_transit' || (s.status === 'loaded' && !!(trip && trip.departed))) && shipmentTripHasArrived(s);
}
// True when the boat is at this cargo's own island (or the trip is over).
function deliverHere(s){
  const trip = (state.trips||[]).find(x => x.id === s.tripId);
  return !trip || !!trip.finished || trip.arrivedIsland === s.island;
}
// The one thing to do next with this cargo, if anything.
function cargoNextButton(s){
  if(s.status === 'pending'){
    const d = state.loadingDraft[s.id];
    return `<button class="btn btn-primary" data-load="${escapeHtml(s.id)}">${d && d.items.length ? t('Continue loading') : t('Load')}</button>`;
  }
  if(canDeliverNow(s) && deliverHere(s)) return `<button class="btn btn-primary" data-deliver="${escapeHtml(s.id)}">${t('Deliver')}</button>`;
  if(isUnpaid(s) && s.status === 'delivered' && mayDo('pay')) return `<button class="btn btn-primary" data-collect="${escapeHtml(s.id)}">${escapeHtml(tf('Collect {amount}', {amount:fmtMoney(s.total)}))}</button>`;
  return '';
}
function cargoPerson(role, name, mobile){
  if(!name) return '';
  return `<div class="cargo-person"><div><small>${t(role)}</small><b>${escapeHtml(name)}</b></div>${mobile ? `<a href="tel:${escapeHtml(String(mobile).replace(/[^\d+]/g,''))}">${uiIcon('phone')}${escapeHtml(mobile)}</a>` : ''}</div>`;
}
function cargoCard(s){
  const open = state.expandedShipmentIds.has(s.id);
  const count = (s.items||[]).reduce((n,i) => n + i.qty, 0);
  const offIsland = s.deliveredIsland && s.deliveredIsland !== s.island;
  const canDelete = !(s.items && s.items.length) || isTripLead();
  return `
    <article class="cargo" data-cargo="${escapeHtml(s.id)}">
      <button type="button" class="cargo-head" data-toggle-cargo="${escapeHtml(s.id)}" aria-expanded="${open}">
        <div class="cargo-top"><span class="cargo-name">${escapeHtml(s.receiverName || s.name)}</span>${cargoStatusPill(s)}</div>
        <div class="cargo-line">${escapeHtml(s.island)}${s.receiverName ? ` \u00b7 ${t('from')} ${escapeHtml(s.name)}` : ''}</div>
        ${offIsland ? `<div class="cargo-line" style="color:var(--amber);font-weight:500;">${t('Delivered at')} ${escapeHtml(s.deliveredIsland)}</div>` : ''}
        ${s.invoiceId ? `<div class="cargo-money">${fmtMoney(s.total)}<span class="status-pill ${s.voided ? 'status-pending' : (s.paid ? 'status-delivered' : 'status-bad')}">${s.voided ? t('Cancelled') : (s.paid ? t('Paid') : t('Unpaid'))}</span></div>`
          : (s.note ? `<div class="cargo-line"><bdi>${escapeHtml(s.note)}</bdi></div>` : '')}
      </button>
      ${cargoNextButton(s)}
      ${open ? `
        <div class="cargo-more">
          ${cargoPerson('Receiver', s.receiverName, s.receiverMobile)}
          ${cargoPerson('Sender', s.name, s.mobile)}
          ${s.actualReceiverName ? cargoPerson('Received by', s.actualReceiverName, s.actualReceiverMobile) : ''}
          ${s.deliveryNote ? `<div class="cargo-line">${t('Reason')}: ${escapeHtml(s.deliveryNote)}</div>` : ''}
          <div class="cargo-line" style="margin-bottom:8px;">${t('Tracking code')}: <b style="color:var(--ink);">${escapeHtml(s.id)}</b></div>
          ${s.note && s.invoiceId ? `<div class="cargo-line" style="margin-bottom:8px;">${t('Note')}: <bdi>${escapeHtml(s.note)}</bdi></div>` : ''}
          ${count ? `<div class="cargo-items">${s.items.map(i => `<div><span>${escapeHtml(i.qty)} \u00d7 ${escapeHtml(i.name)}</span><span>${fmtMoney(i.qty*i.price)}</span></div>`).join('')}</div>` : ''}
          ${photoLinkHtml(s)}
          <div class="tag-actions" style="margin-top:12px;">
            ${isUnpaid(s) && s.status !== 'delivered' && mayDo('pay') ? `<button class="btn btn-ghost" data-collect="${escapeHtml(s.id)}">${t('Collect payment')}</button>` : ''}
            ${canDeliverNow(s) && !deliverHere(s) ? `<button class="btn btn-ghost" data-deliver="${escapeHtml(s.id)}">${t('Deliver at this island instead')}</button>` : ''}
            ${s.invoiceId ? `<button class="btn btn-ghost" data-invoice="${escapeHtml(s.id)}">${t('Invoice')}</button>` : ''}
            ${isOnBoard(s) ? `<button class="btn btn-ghost" data-photo="${escapeHtml(s.id)}">${s.photo ? t('Change photo') : t('Add photo')}</button>` : ''}
            ${canDelete ? `<button class="btn btn-danger" data-delete-shipment="${escapeHtml(s.id)}">${t('Delete')}</button>` : ''}
          </div>
        </div>` : ''}
    </article>`;
}
function wireCargoCards(root){
  const on = (sel, fn) => root.querySelectorAll(sel).forEach(b => b.addEventListener('click', () => fn(b)));
  on('[data-toggle-cargo]', b => {
    const id = b.dataset.toggleCargo;
    if(!state.expandedShipmentIds.delete(id)) state.expandedShipmentIds.add(id);
    renderDashboard();
  });
  on('[data-load]', b => openLoadForm(b.dataset.load));
  on('[data-photo]', b => takeCargoPhoto(b.dataset.photo));
  on('[data-collect]', b => openCollectPopup(b.dataset.collect));
  on('[data-invoice]', b => openInvoicePopup(b.dataset.invoice));
  on('[data-deliver]', b => {
    const id = b.dataset.deliver;
    const s = state.shipments.find(x => x.id === id);
    if(!s) return;
    const trip = (state.trips||[]).find(x => x.id === s.tripId);
    const arrived = trip && !trip.finished ? trip.arrivedIsland : null;
    // Handing cargo over at an island it wasn't registered for needs the
    // reason and who took it, so that route goes through its own form.
    if(arrived && s.island !== arrived) openDeliverOtherPopup(id);
    else markDelivered(id);
  });
  on('[data-delete-shipment]', async b => {
    const id = b.dataset.deleteShipment;
    const target = state.shipments.find(x => x.id === id);
    if(target && target.items && target.items.length && !isTripLead()){
      alert(t('Only the Owner or a Manager can delete a shipment once items have been logged.'));
      return;
    }
    if(!(await themedConfirm(t('Delete this customer entry? This cannot be undone.')))) return;
    try{
      await withFreshShipments(list => { const i = list.findIndex(x => x.id === id); if(i > -1) list.splice(i, 1); });
    }catch(e){
      console.error('delete shipment failed', e);
      alert(t('Could not delete this entry. Check your connection and try again.'));
      return;
    }
    renderDashboard();
  });
}
// One file input, kept on <body> so re-drawing a list while the camera is
// open can never lose the photo.
function takeCargoPhoto(id){
  document.getElementById('cargo-photo-input')?.remove();
  const input = document.createElement('input');
  input.type = 'file'; input.accept = 'image/*'; input.id = 'cargo-photo-input'; input.style.display = 'none';
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    if(!file) return;
    let photo = null;
    try{ photo = await compressImageToDataUrl(file, 700, 0.45); }
    catch(e){ console.error('Photo compression failed', e); }
    if(pendingLoadConfirms[id]){ await pendingLoadConfirms[id]; delete pendingLoadConfirms[id]; }
    if(photo) await attachPhoto(id, photo);
    input.remove();
  });
  document.body.appendChild(input);
  input.click();
}
async function openCollectPopup(id){
  const s = state.shipments.find(x => x.id === id);
  if(!s) return;
  const how = await askChoice(tf('Collect {amount}', {amount:fmtMoney(s.total)}), s.receiverName || s.name,
    [{label:t('Cash'), value:'cash', main:true}, {label:t('Bank transfer'), value:'transfer', main:true}]);
  if(how === 'cash'){ openCashPopup(id); return; }
  if(how !== 'transfer') return;
  await withFreshShipments(list => {
    const x = list.find(y => y.id === id);
    if(x){ x.paid = true; x.paymentMethod = 'transfer'; x.paidAt = new Date().toISOString(); }
  });
  state.expandedShipmentIds.delete(id);
  syncShipmentToSheet(state.shipments.find(x => x.id === id));
  refreshAfterCashPopup();
  maybePromptMarkDeliveredAfterPayment(id);
}

/* ---------------- Cargo: one searchable list ---------------- */
const CARGO_FILTERS = [
  { id:'all', label:'All', test:() => true },
  { id:'load', label:'To load', test:s => s.status === 'pending' },
  { id:'deliver', label:'To deliver', test:isOnBoard },
  { id:'unpaid', label:'Unpaid', test:isUnpaid },
  { id:'done', label:'Done', test:s => s.status === 'delivered' && !isUnpaid(s) },
];
function renderShipmentsTab(){
  const panel = document.getElementById('panel');
  if(state.addCustomerOpen){ renderAddCargo(panel); return; }
  const islands = [...new Set(state.shipments.map(s => s.island).filter(Boolean))].sort();
  if(state.cargoIsland && !islands.includes(state.cargoIsland)) state.cargoIsland = '';
  const nearFreeCap = PRO_ON && state.settings.planLimitsEnabled && !state.settings.isPro && state.shipments.length >= 500;
  panel.innerHTML = `
    <div class="page-head"><h2>${t('Cargo')}</h2>${addCargoTrips().length ? `<button type="button" class="btn btn-ghost" data-add-cargo>+ ${t('Add cargo')}</button>` : ''}</div>
    ${nearFreeCap ? `<div class="note" style="margin-bottom:14px;">${t("You've reached the 500-shipment limit on the Free plan. You can keep logging shipments, but upgrading to Pro removes this limit entirely.")}
      <button class="btn btn-primary" id="shipments-cap-upgrade-btn" style="width:100%;margin-top:10px;">${t('Upgrade to Pro')}</button></div>` : ''}
    <div class="cargo-search">${uiIcon('search')}<input type="search" id="cargo-search" aria-label="${t('Search')}" placeholder="${t('Name, mobile or tracking code')}" value="${escapeHtml(state.cargoQuery)}" autocomplete="off"></div>
    <div class="filter-scroll-row">${CARGO_FILTERS.map(f => `<button type="button" class="filter-chip ${state.cargoFilter === f.id ? 'active' : ''}" aria-pressed="${state.cargoFilter === f.id}" data-cf="${escapeHtml(f.id)}">${t(f.label)} (${state.shipments.filter(f.test).length})</button>`).join('')}</div>
    ${islands.length > 1 ? `<select id="cargo-island" aria-label="${t('Filter by island')}"><option value="">${t('All islands')}</option>${islands.map(i => `<option value="${escapeHtml(i)}" ${i === state.cargoIsland ? 'selected' : ''}>${escapeHtml(i)}</option>`).join('')}</select>` : ''}
    <div id="cargo-list"></div>`;
  const drawList = () => {
    const q = state.cargoQuery.trim().toLowerCase();
    const digits = q.replace(/\D/g,'');
    const f = CARGO_FILTERS.find(x => x.id === state.cargoFilter) || CARGO_FILTERS[0];
    const list = state.shipments.filter(s => f.test(s)
      && (!state.cargoIsland || s.island === state.cargoIsland || s.deliveredIsland === state.cargoIsland)
      && (!q || [s.id, s.invoiceId, s.name, s.receiverName].some(v => String(v||'').toLowerCase().includes(q))
        || (digits.length > 2 && [s.mobile, s.receiverMobile].some(v => String(v||'').replace(/\D/g,'').includes(digits)))))
      .sort((a,b) => lastActivityTime(b) - lastActivityTime(a));
    const box = document.getElementById('cargo-list');
    const shown = list.slice(0, state.cargoLimit);
    box.innerHTML = (state.cargoFilter === 'unpaid' && list.length ? `<div class="load-total" style="padding-top:0;"><span>${t('Total unpaid')}</span><span>${fmtMoney(sumTotal(list))}</span></div>` : '')
      + (shown.length ? shown.map(cargoCard).join('') : `<div class="empty">${q ? t('Nothing matches your search.') : t('Nothing here right now.')}</div>`)
      + (list.length > shown.length ? `<button class="btn btn-ghost" data-more-cargo style="width:100%;">${t('Show more')} (${list.length - shown.length})</button>` : '');
    wireCargoCards(box);
    box.querySelector('[data-more-cargo]')?.addEventListener('click', () => { state.cargoLimit += 40; drawList(); });
  };
  drawList();
  document.getElementById('cargo-search').addEventListener('input', e => { state.cargoQuery = e.target.value; state.cargoLimit = 40; drawList(); });
  document.getElementById('cargo-island')?.addEventListener('change', e => { state.cargoIsland = e.target.value; state.cargoLimit = 40; drawList(); });
  panel.querySelectorAll('[data-cf]').forEach(b => b.addEventListener('click', () => { state.cargoFilter = b.dataset.cf; state.cargoLimit = 40; renderDashboard(); }));
  panel.querySelector('[data-add-cargo]')?.addEventListener('click', openAddCargo);
  document.getElementById('shipments-cap-upgrade-btn')?.addEventListener('click', () => openProFeatureRequiredPopup(t('Logging more than 500 shipments is a Pro feature. Upgrade to Pro to remove this limit.')));
}

/* ---------------- Add cargo (staff side) ---------------- */
// Only trips that haven't left yet can take new cargo.
function addCargoTrips(){ return (state.trips||[]).filter(x => !x.finished && !x.departed); }
function openAddCargo(){ state.addCustomerOpen = true; renderDashboard(); document.getElementById('panel').scrollTop = 0; }
function closeAddCargo(){
  state.addCustomerOpen = false;
  document.activeElement?.blur();
  renderDashboard();
  document.getElementById('panel').scrollTop = 0;
}
function renderAddCargo(panel){
  const trips = addCargoTrips();
  if(!trips.length){ state.addCustomerOpen = false; renderDashboard(); return; }
  // Redrawing would wipe what's being typed (a photo or sync finishing in
  // the background calls renderDashboard) -- leave an open form alone.
  if(document.getElementById('ac-submit-btn')) return;
  panel.innerHTML = `
    <button type="button" class="btn-link sf-back" id="ac-back-btn">${uiIcon('back')}${t('Back')}</button>
    <h2>${t('Add cargo')}</h2>
    <p class="sub">${t('Type the sender mobile first. If they sent before, the receiver fills in by itself.')}</p>
    <div class="sf-card">
      ${trips.length > 1 ? `<label for="ac-trip-select">${t('Trip')}</label><select id="ac-trip-select">${trips.map(x => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.origin)} \u2192 ${escapeHtml((x.destinations||[]).join(', '))} (${fmtDMY(x.date)})</option>`).join('')}</select>` : ''}
      <label for="ac-mobile">${t('Sender mobile number')}</label><input type="tel" id="ac-mobile">
      <label for="ac-name">${t('Sender name')}</label><input type="text" id="ac-name">
      <label for="ac-island-select">${t('Destination island')}</label><select id="ac-island-select"></select>
      <input type="text" id="ac-island-other" placeholder="${t('Type destination')}" style="display:none;">
      <label for="ac-rname">${t("Receiver's name")}</label><input type="text" id="ac-rname"><div id="ac-rname-suggestions"></div>
      <label for="ac-rmobile">${t("Receiver's mobile number")}</label><input type="tel" id="ac-rmobile">
      <label for="ac-note">${t('Cargo note (optional)')}</label><textarea id="ac-note" rows="2" placeholder="${t('e.g. 3 sacks of rice, fragile')}"></textarea>
      <button class="btn btn-primary btn-lg" id="ac-submit-btn">${t('Add cargo')}</button>
    </div>`;
  const byId = id => document.getElementById(id);
  const tripSel = byId('ac-trip-select'), isl = byId('ac-island-select'), other = byId('ac-island-other');
  const pickedTrip = () => tripSel ? trips.find(x => x.id === tripSel.value) : trips[0];
  const autofill = () => runReceiverAutofillForIsland('ac-mobile','ac-island-select','ac-island-other','ac-rname','ac-rmobile');
  const fillIslands = () => {
    const dests = (pickedTrip().destinations || []);
    const one = dests.length === 1;
    isl.innerHTML = `<option value="" disabled ${one ? '' : 'selected'}>${t('Select destination')}</option>${dests.map(d => `<option value="${escapeHtml(d)}" ${one ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}<option value="__other">${t('Other')}</option>`;
    other.style.display = 'none'; other.value = '';
  };
  fillIslands();
  tripSel?.addEventListener('change', fillIslands);
  isl.addEventListener('change', () => { other.style.display = isl.value === '__other' ? 'block' : 'none'; if(isl.value !== '__other') other.value = ''; autofill(); });
  other.addEventListener('blur', autofill);
  byId('ac-mobile').addEventListener('blur', autofill);
  wireReceiverAutofill('ac-mobile','ac-rname','ac-rmobile','ac-rname-suggestions');
  const okSender = wireMobileValidation('ac-mobile'), okReceiver = wireMobileValidation('ac-rmobile');
  byId('ac-back-btn').addEventListener('click', closeAddCargo);
  byId('ac-submit-btn').addEventListener('click', async () => {
    const val = id => byId(id).value.trim();
    const island = isl.value === '__other' ? other.value.trim() : isl.value;
    if(!val('ac-name') || !val('ac-mobile') || !island || !val('ac-rname') || !val('ac-rmobile')){ alert(t('Fill in sender, receiver, and destination island.')); return; }
    if(!okSender() || !okReceiver()) return;
    const btn = byId('ac-submit-btn');
    btn.disabled = true; btn.textContent = t('Saving\u2026');
    const shipment = { id:trackingCode(), name:val('ac-name'), mobile:val('ac-mobile'), island, receiverName:val('ac-rname'), receiverMobile:val('ac-rmobile'), note:val('ac-note'), status:'pending', items:[], total:0, tripId:pickedTrip().id, createdAt:new Date().toISOString() };
    try{
      await withFreshShipments(list => { list.push(shipment); });
      syncShipmentToSheet(shipment);
      closeAddCargo();
    }catch(err){
      console.error('Add cargo failed', err);
      btn.disabled = false; btn.textContent = t('Add cargo');
      alert(t('Something went wrong adding this customer. Please try again.'));
    }
  });
}

/* ---------------- Loading sheet ---------------- */
function openLoadForm(id){
  if(!state.loadingDraft[id]) state.loadingDraft[id] = { items:[], itemSearch:'', open:true };
  state.loadingDraft[id].open = true;
  syncLoadSheet();
}
function closeLoadForm(id, discard){
  if(discard) delete state.loadingDraft[id];
  else if(state.loadingDraft[id]) state.loadingDraft[id].open = false;
  renderDashboard();
}
// Creates, keeps or removes the sheet so it always matches the draft.
function syncLoadSheet(){
  const id = Object.keys(state.loadingDraft).find(k => state.loadingDraft[k].open);
  const s = id ? state.shipments.find(x => x.id === id) : null;
  let host = document.getElementById('load-modal-overlay');
  if(!s){ if(host){ host.remove(); unlockBodyScroll(); } return; }
  if(host && host.dataset.sid === id){ drawLoadItems(id); return; }
  if(!host){ host = document.createElement('div'); lockBodyScroll(); }
  host.id = 'load-modal-overlay';
  host.dataset.sid = id;
  host.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2000;display:flex;align-items:flex-end;justify-content:center;';
  host.innerHTML = `
    <div class="panel load-sheet" role="dialog" aria-modal="true" aria-label="${t('Load')}">
      <div class="cargo-top" style="margin-bottom:10px;">
        <div><div class="cargo-name">${escapeHtml(s.receiverName || s.name)}</div><div class="cargo-line">${escapeHtml(s.island)} \u00b7 ${t('from')} ${escapeHtml(s.name)}${s.note ? `<br><bdi>${escapeHtml(s.note)}</bdi>` : ''}</div></div>
        <button type="button" class="btn btn-ghost" id="load-close" aria-label="${t('Close')}" style="width:48px;padding:0;">\u2715</button>
      </div>
      <div class="cargo-search">${uiIcon('search')}<input type="search" id="load-search" aria-label="${t('Search items')}" placeholder="${t('Search items')}" autocomplete="off" value="${escapeHtml(state.loadingDraft[id].itemSearch || '')}"></div>
      <div class="load-list" id="load-list"></div>
      <div class="load-total"><span>${t('Total')}</span><span id="load-sum"></span></div>
      <div class="trip-main">
        <button type="button" class="btn btn-primary btn-lg" id="load-photo">${uiIcon('photo')}${t('Loaded, take photo')}</button>
        <button type="button" class="btn-link" id="load-nophoto" style="justify-content:center;">${t('Loaded, no photo')}</button>
      </div>
    </div>`;
  document.body.appendChild(host);
  host.onclick = e => { if(e.target === host) closeLoadForm(id); };
  host.querySelector('#load-close').addEventListener('click', () => closeLoadForm(id));
  host.querySelector('#load-search').addEventListener('input', e => { state.loadingDraft[id].itemSearch = e.target.value; drawLoadItems(id); });
  const confirmLoad = withPhoto => {
    if(!state.loadingDraft[id].items.some(i => i.qty > 0)){ alert(t('Add at least one item before confirming.')); return; }
    const buttons = host.querySelectorAll('#load-photo, #load-nophoto');
    buttons.forEach(b => { b.disabled = true; });
    if(withPhoto) takeCargoPhoto(id);
    pendingLoadConfirms[id] = completeLoadConfirm(id);
    pendingLoadConfirms[id].catch(() => { delete pendingLoadConfirms[id]; buttons.forEach(b => { b.disabled = false; }); });
    if(!withPhoto) pendingLoadConfirms[id].then(() => { delete pendingLoadConfirms[id]; });
  };
  host.querySelector('#load-photo').addEventListener('click', () => confirmLoad(true));
  host.querySelector('#load-nophoto').addEventListener('click', () => confirmLoad(false));
  drawLoadItems(id);
}
function drawLoadItems(id){
  const d = state.loadingDraft[id];
  const list = document.getElementById('load-list');
  if(!d || !list) return;
  const raw = (d.itemSearch || '').trim(), q = raw.toLowerCase();
  const search = document.getElementById('load-search');
  if(search && search !== document.activeElement) search.value = d.itemSearch || '';
  const inDraft = new Set(d.items.map(i => i.id));
  const rates = sortedRatesByUsage().filter(r => !q || r.name.toLowerCase().includes(q));
  const picked = q ? d.items.filter(i => i.name.toLowerCase().includes(q)) : d.items;
  const rest = rates.filter(r => !inDraft.has(r.id));
  list.innerHTML = picked.map(i => `
      <div class="load-item on"><div class="grow">${escapeHtml(i.name)}<small>${fmtMoney(i.price)}</small></div>
        <div class="stepper"><button type="button" data-qty="-1" data-item="${escapeHtml(i.id)}" aria-label="${t('Less')}">\u2212</button><span class="qty">${escapeHtml(i.qty)}</span><button type="button" data-qty="1" data-item="${escapeHtml(i.id)}" aria-label="${t('More')}">+</button></div></div>`).join('')
    + rest.map(r => `
      <div class="load-item"><div class="grow">${escapeHtml(r.name)}<small>${fmtMoney(r.price)}</small></div><button type="button" class="load-add" data-pick="${escapeHtml(r.id)}">${t('Add')}</button></div>`).join('')
    + (q && !state.rates.some(r => r.name.trim().toLowerCase() === q) ? `
      <div class="load-item"><div class="grow">${escapeHtml(raw)}<small>${t('Not in your price list')}</small></div><button type="button" class="load-add" data-new-item>${t('New Item')}</button></div>` : '');
  document.getElementById('load-sum').textContent = fmtMoney(d.items.reduce((n,i) => n + i.qty*i.price, 0));
  list.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
    const r = state.rates.find(x => x.id === b.dataset.pick);
    if(!r) return;
    d.items.unshift({ id:r.id, name:r.name, price:r.price, qty:1 });
    d.itemSearch = ''; if(search) search.value = '';
    list.scrollTop = 0;
    drawLoadItems(id);
  }));
  list.querySelectorAll('[data-qty]').forEach(b => b.addEventListener('click', () => {
    const i = d.items.findIndex(x => x.id === b.dataset.item);
    if(i < 0) return;
    d.items[i].qty += +b.dataset.qty;
    if(d.items[i].qty <= 0) d.items.splice(i, 1);
    drawLoadItems(id);
  }));
  list.querySelector('[data-new-item]')?.addEventListener('click', () => openAddNewItemPopup(id));
}

/* ---------------- More (owner and manager) ---------------- */
// Owners, managers and staff buy tickets like any customer. They stay signed
// in to their boat: "Boat owner or staff?" there brings them back.
function openTicketShop(){ location.href = siteLink('customer'); }
function moreRow(icon, label, attr, end, cls){
  return `<button type="button" class="sf-row ${cls||''}" ${attr}>${uiIcon(icon)}<span class="grow">${t(label)}</span>${end ? `<span class="end">${end}</span>` : ''}${cls ? '' : uiIcon('chev','chev')}</button>`;
}
function renderMore(){
  const panel = document.getElementById('panel');
  const owner = state.role === 'owner';
  const unpaid = state.shipments.filter(isUnpaid);
  const speed = window.isSpeedboat?.();
  const both = window.ownsBoth?.(), trips = speed || both;
  const group = (title, rows) => rows.some(Boolean) ? `${title ? `<div class="sf-group">${t(title)}</div>` : ''}<div class="sf-list">${rows.join('')}</div>` : '';
  // The pages of every day; all settings are in one popup.
  panel.innerHTML = `
    <h2>${t('More')}</h2>
    ${group('', [
      owner && moreRow('report','Money in and out','data-go="money"'),
      !speed && moreRow('money','Invoices','data-go="invoices"', unpaid.length ? `${fmtMoney(sumTotal(unpaid))} ${t('Unpaid')}` : ''),
      !speed && moreRow('report','Reports','data-sub="reports"'),
      (!speed || both) && moreRow('people','Staff','data-go="people"'),
      owner && !speed && moreRow('qr','Customers and boat QR code','data-sub="customers"'),
      moreRow('seat','Buy a speedboat ticket','data-act="tickets"'),
    ].map(x => x || ''))}
    <div class="sf-list" style="margin-top:14px;">${moreRow('gear','Settings','id="settings-open" aria-haspopup="dialog"', waitingBadge())}</div>
    <div class="sf-list" style="margin-top:22px;">${moreRow('out','Log out','data-act="logout"','','danger')}</div>
    <p class="made-by">seePlan<br>by <a href="https://viyafaari.app" target="_blank" rel="noopener">viyafaari.app</a></p>`;
  panel.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => { location.hash = b.dataset.go; }));
  wireMoreRows(panel);
  document.getElementById('settings-open').addEventListener('click', () => { settingsPart = ''; openSettingsPopup(); });
  if(settingsAgain){ settingsAgain = false; openSettingsPopup(); }
}
function waitingBadge(){ const n = (state.settings.pendingStaff || []).length; return n ? `<span class="badge" style="padding:3px 9px;">${n}</span>` : ''; }
function wireMoreRows(root, before){
  const wire = (key, go) => root.querySelectorAll(`[data-${key}]`).forEach(b => b.addEventListener('click', () => { if(before) before(b); go(b.dataset[key]); }));
  const acts = { notices:openNotices, tickets:openTicketShop, prefs:openPreferencesPopup, weeks:() => openPlan('weeks'), pro:openUpgradeToProPopup, logout:logoutInternal };
  wire('sub', x => { document.getElementById('panel').scrollTop = 0; if(before && window.asksBoat?.(x)) openBoatSetting(x); else navigateToSettingsSubtab(x); });
  wire('set', x => openBookingSetting(x));
  wire('act', x => acts[x]());
}

/* ---------------- Settings, by what they are about ---------------- */
let settingsPart = '', settingsAgain = false; // the part that is open, and whether More opens the popup by itself
function settingsParts(){
  const owner = state.role === 'owner', speed = window.isSpeedboat?.(), both = window.ownsBoth?.(), trips = speed || both;
  return [
    ['company', 'Company', 'staff', [owner && moreRow('staff','Company and owner','data-sub="me"')]],
    ['fleet', 'Fleet', speed ? 'speed' : 'fleet', [
      owner && moreRow(speed ? 'speed' : 'fleet','Boats','data-sub="boats"'),
      owner && trips && moreRow('seat','Boarding time','data-sub="boarding"'),
      !owner && speed && moreRow('route','Tracking and links','data-sub="trip"'),
    ]],
    ['booking', 'Speedboat booking', 'seat', trips ? [
      owner && moreRow('seat','Seats','data-set="setup"'),
      owner && moreRow('tag','Routes and prices','data-set="routes"'),
      moreRow('route','Times','data-set="times"'),
      owner && moreRow('qr','Booking by passengers','data-set="sales"'),
    ] : []],
    ['cargo', 'Supply boat', 'cargo', speed && !both ? [] : [
      moreRow('route','Tracking, links and routes','data-sub="trip"'),
      !both && moreRow('route','Weekly trips','data-act="weeks"'),
      owner && moreRow('tag','Item prices','data-sub="rates"'),
    ]],
    ['staff', 'Staff', 'people', [moreRow('staff','Staff settings','data-sub="staff"', waitingBadge())]],
    ['payment', 'Payment', 'card', [owner && moreRow('money','Payment Details','data-sub="owner"')]],
    ['app', 'App', 'phone', [
      moreRow('bell','Notifications','data-act="notices"'),
      moreRow('text','Text size and dark mode','data-act="prefs"'),
      owner && !isProAccount() && moreRow('star','Upgrade to Pro','data-act="pro"'),
    ]],
  ].map(([id, name, icon, rows]) => ({ id, name, icon, rows: rows.filter(Boolean) })).filter(p => p.rows.length);
}
function openSettingsPopup(){
  closeSettingsPopup();
  const overlay = document.createElement('div');
  overlay.id = 'settings-overlay';
  // Held at the top, so it grows downwards and nothing moves under the finger.
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:flex-start;justify-content:center;padding:calc(env(safe-area-inset-top) + 56px) 16px 16px;';
  overlay.innerHTML = `
    <div class="panel set-box" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div class="set-head"><h3 id="settings-title">${t('Settings')}</h3><button type="button" class="set-close" aria-label="${t('Close')}">\u2715</button></div>
      <div class="sf-list">${settingsParts().map(p => `<button type="button" class="sf-row set-part" data-part="${escapeHtml(p.id)}" aria-expanded="false" aria-controls="set-${escapeHtml(p.id)}">${uiIcon(p.icon)}<span class="grow">${t(p.name)}</span>${p.id === 'staff' ? `<span class="end">${waitingBadge()}</span>` : ''}${uiIcon('chev','chev')}</button><div class="set-rows" id="set-${escapeHtml(p.id)}" hidden>${p.rows.join('')}</div>`).join('')}</div>
    </div>`;
  const show = id => {
    settingsPart = id;
    overlay.querySelectorAll('[data-part]').forEach(b => {
      const on = b.dataset.part === id;
      b.setAttribute('aria-expanded', on);
      document.getElementById(b.getAttribute('aria-controls')).hidden = !on;
    });
  };
  lockBodyScroll();
  document.body.appendChild(overlay);
  show(settingsPart);
  overlay.querySelectorAll('[data-part]').forEach(b => b.addEventListener('click', () => show(settingsPart === b.dataset.part ? '' : b.dataset.part)));
  overlay.addEventListener('click', e => { if(e.target === overlay || e.target.closest('.set-close')) closeSettingsPopup(); });
  wireMoreRows(overlay, () => { closeSettingsPopup(); window.leaveBoatSettings?.(); });
}
function closeSettingsPopup(){
  const overlay = document.getElementById('settings-overlay');
  if(overlay){ overlay.remove(); unlockBodyScroll(); }
}
window.addEventListener('hashchange', () => { if(location.hash !== '#settings') closeSettingsPopup(); });
// Back from one setting: the popup is open again where it was.
function backToSettings(){
  if(window.inBoatSettings?.()){ navigateToSettingsSubtab('boat'); document.getElementById('panel').scrollTop = 0; return; }
  settingsAgain = true; navigateToSettingsSubtab('menu'); document.getElementById('panel').scrollTop = 0;
}
function renderSettings(){
  const panel = document.getElementById('panel');
  const isManager = state.role === 'manager';
  const allowed = isManager ? MANAGER_SETTINGS_SUBTABS : ['owner','account','staff','trip','rates','customers','reports','me','boarding','boats','boat','number'];
  if(!allowed.includes(state.settingsTab)){ state.settingsTab = 'menu'; renderMore(); return; }
  if(['boats', 'boat'].includes(state.settingsTab)){ renderBoatSettings(panel); return; }
  const titles = { owner:'Payment Details', account:'Boat account', staff:'Staff settings', trip: window.isSpeedboat?.() ? 'Tracking and links' : 'Tracking, links and routes', rates:'Item prices', customers:'Customers and boat QR code', reports:'Reports', me:'Company and owner', boarding:'Boarding time', number:'Mobile number' };
  const page = ['reports', 'customers'].includes(state.settingsTab); // these are on More itself
  panel.innerHTML = `
    <button type="button" class="btn-link sf-back" id="settings-back-btn">${uiIcon('back')}${escapeHtml(window.inBoatSettings?.() ? window.settingsBoatName() : t(page ? 'More' : 'Settings'))}</button>
    <h2 style="margin-bottom:14px;">${t(titles[state.settingsTab])}</h2>${window.whichBoat?.(state.settingsTab) || ''}
    <div id="settings-body"></div>`;
  document.getElementById('settings-back-btn').addEventListener('click', () => { if(!page){ backToSettings(); return; } state.settingsTab = 'menu'; renderSettings(); panel.scrollTop = 0; });
  ({ owner:renderOwnerSettings, account:renderOwnerSettings, staff:renderStaffManagement, trip:renderTripSettings, rates:renderRatesSetup, customers:renderCustomerDirectory, reports:renderReportsSettingsSection, me:renderAccountDetails, boarding:() => boardingTime.draw(), number:() => renderBoatNumber() })[state.settingsTab]();
}
/* ---------------- Customers: start, send, find ---------------- */
function customerHash(tab){ return `c/${CURRENT_BOAT_ID}/${tab}`; }
function renderCustomerStart(){
  const panel = document.getElementById('panel');
  if(state.loadFailed){
    panel.innerHTML = `<div class="empty" style="padding:48px 20px;">${t('Could not load. Check your connection and try again.')}<br><button type="button" class="btn btn-primary" id="public-retry-btn" style="margin-top:16px;">${t('Try again')}</button></div>`;
    document.getElementById('public-retry-btn').addEventListener('click', async e => { e.currentTarget.disabled = true; await refreshData(); render(); });
    return;
  }
  const trip = activeTrip(state.trips);
  const open = trip && !trip.departed;
  panel.innerHTML = `
    <div class="sf-welcome" style="padding-top:12px;">
      <h2>${t('What would you like to do?')}</h2>
      <p>${open ? `${t('Next trip:')} <b>${escapeHtml(trip.origin)} \u2192 ${escapeHtml((trip.destinations||[]).join(', '))}</b>, ${fmtDMY(trip.date)}` : t('No trip is taking cargo right now.')}</p>
      <button type="button" class="sf-choice main" data-c="checkin"><span class="ic">${uiIcon('cargo')}</span><span><b>${t('Send cargo')}</b><small>${t('Get a tracking code to share')}</small></span></button>
      <button type="button" class="sf-choice" data-c="track"><span class="ic">${uiIcon('search')}</span><span><b>${t('Find my cargo')}</b><small>${t('Use a tracking code or mobile number')}</small></span></button>
    </div>`;
  panel.querySelectorAll('[data-c]').forEach(b => b.addEventListener('click', () => { location.hash = customerHash(b.dataset.c); }));
}
function renderCheckin(){
  const panel = document.getElementById('panel');
  const trip = activeTrip(state.trips);
  if(!trip || trip.departed){
    panel.innerHTML = `<h2>${t('Send cargo')}</h2><div class="empty" style="padding:48px 20px;">${!trip
      ? t('Currently there are no trips scheduled. Please check back once the next trip is announced.')
      : t('This trip has already departed and is no longer accepting check-ins. Please check back once the next trip is announced.')}</div>`;
    return;
  }
  const dests = trip.destinations || [];
  panel.innerHTML = `
    <h2>${t('Send cargo')}</h2>
    <p class="sub">${escapeHtml(trip.origin)} \u2192 ${escapeHtml(dests.join(', '))}, ${fmtDMY(trip.date)}</p>
    <div class="step-bar"><i></i><i></i><i></i></div>
    <div class="step-count" id="ci-count" aria-live="polite"></div>
    <form id="checkin-form" class="sf-card" novalidate>
      <div data-step="0">
        <h3>${t('About you')}</h3>
        <label for="f-mobile">${t('Your mobile number')}</label><input type="tel" id="f-mobile" autocomplete="tel">
        <label for="f-name">${t('Your name')}</label><input type="text" id="f-name" autocomplete="name">
      </div>
      <div data-step="1">
        <h3>${t('Who will receive it?')}</h3>
        <label for="f-island-select">${t('Destination island')}</label>
        <select id="f-island-select"><option value="" disabled ${dests.length === 1 ? '' : 'selected'}>${t('Select destination')}</option>${dests.map(d => `<option value="${escapeHtml(d)}" ${dests.length === 1 ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}<option value="__other">${t('Other')}</option></select>
        <input type="text" id="f-island-other" placeholder="${t('Type destination')}" style="display:none;">
        <label for="f-rname">${t("Receiver's name")}</label><input type="text" id="f-rname"><div id="f-rname-suggestions"></div>
        <label for="f-rmobile">${t("Receiver's mobile number")}</label><input type="tel" id="f-rmobile">
      </div>
      <div data-step="2">
        <h3>${t('Check and send')}</h3>
        <label for="f-note">${t('What are you sending? (optional)')}</label>
        <textarea id="f-note" rows="2" placeholder="${t('e.g. 3 sacks of rice, fragile')}"></textarea>
        <div id="ci-summary" style="margin-bottom:16px;"></div>
      </div>
      <div class="pin-error" id="ci-error" role="alert"></div>
      <div class="step-nav"><button type="button" class="btn btn-ghost" id="ci-back">${t('Back')}</button><button type="submit" class="btn btn-primary" id="ci-next"></button></div>
    </form>`;
  const byId = id => document.getElementById(id);
  const isl = byId('f-island-select'), other = byId('f-island-other');
  const autofill = () => runReceiverAutofillForIsland('f-mobile','f-island-select','f-island-other','f-rname','f-rmobile');
  isl.addEventListener('change', () => { other.style.display = isl.value === '__other' ? 'block' : 'none'; if(isl.value !== '__other') other.value = ''; autofill(); });
  other.addEventListener('blur', autofill);
  byId('f-mobile').addEventListener('blur', autofill);
  wireReceiverAutofill('f-mobile','f-rname','f-rmobile','f-rname-suggestions');
  const okSender = wireMobileValidation('f-mobile'), okReceiver = wireMobileValidation('f-rmobile');
  const val = id => byId(id).value.trim();
  const island = () => isl.value === '__other' ? other.value.trim() : isl.value;
  let step = 0;
  const show = () => {
    panel.querySelectorAll('[data-step]').forEach(d => { d.style.display = +d.dataset.step === step ? '' : 'none'; });
    panel.querySelectorAll('.step-bar i').forEach((i,n) => i.classList.toggle('on', n <= step));
    byId('ci-count').textContent = tf('Step {n} of 3', {n:step+1});
    byId('ci-back').style.display = step ? '' : 'none';
    byId('ci-next').textContent = step < 2 ? t('Next') : t('Send cargo');
    byId('ci-error').textContent = '';
    if(step === 2) byId('ci-summary').innerHTML = [['From', `${val('f-name')}, ${val('f-mobile')}`],['To', `${val('f-rname')}, ${val('f-rmobile')}`],['Island', island()]]
      .map(([k,v]) => `<div class="sum-row"><span>${t(k)}</span><b>${escapeHtml(v)}</b></div>`).join('');
    panel.scrollTop = 0;
  };
  byId('ci-back').addEventListener('click', () => { step--; show(); });
  byId('checkin-form').addEventListener('submit', async e => {
    e.preventDefault();
    byId('ci-error').textContent = '';
    const missing = step === 0 ? (!val('f-name') || !val('f-mobile')) : (step === 1 ? (!island() || !val('f-rname') || !val('f-rmobile')) : false);
    if(missing){ byId('ci-error').textContent = t('Please fill in every box.'); return; }
    if((step === 0 && !okSender()) || (step === 1 && !okReceiver())) return;
    if(step < 2){ step++; show(); return; }
    const btn = byId('ci-next');
    btn.disabled = true; btn.textContent = t('Sending\u2026');
    const cargo = { tripId:trip.id, name:val('f-name'), mobile:val('f-mobile'), island:island(), receiverName:val('f-rname'), receiverMobile:val('f-rmobile'), note:val('f-note') };
    try{
      const res = await api(`/api/public/boats/${CURRENT_BOAT_ID}/shipments`, { method:'POST', body:cargo });
      const data = await res.json().catch(() => ({}));
      if(data.tripClosed){ await refreshData(); renderCheckin(); return; }
      if(!res.ok || !data.id) throw requestError(res, data);
      rememberReceiver(cargo);
      openTrackingCodePopup(data.id, cargo.receiverName);
      renderCheckin();
    }catch(err){
      console.error('check-in failed', err);
      btn.disabled = false; btn.textContent = t('Send cargo');
      byId('ci-error').textContent = t(err.status ? err.message : 'Something went wrong. Try again.');
    }
  });
  show();
}
function openTrackingCodePopup(code, receiverName){
  closeTrackingCodePopup();
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'tracking-code-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2100;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" role="dialog" aria-modal="true" style="width:100%;max-width:400px;text-align:center;margin:0;">
      <h3 style="font-size:calc(18px * var(--en-scale));">${t('Your cargo is registered')}</h3>
      <p class="sub" style="margin-bottom:6px;">${t('Save this tracking code')}</p>
      <div dir="ltr" style="font-size:calc(23px * var(--en-scale));font-weight:500;color:var(--brand);user-select:text;-webkit-user-select:text;margin-bottom:14px;">${escapeHtml(code)}</div>
      <div class="trip-main">
        <button type="button" class="btn btn-primary btn-lg" id="tracking-code-share-btn">${uiIcon('share')}${escapeHtml(tf('Share with {name}', {name:receiverName}))}</button>
        <button type="button" class="btn btn-ghost" id="tracking-code-copy-btn">${t('Copy code')}</button>
        <button type="button" class="btn-link" id="tracking-code-popup-close-btn" style="justify-content:center;">${t('Close')}</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  document.getElementById('tracking-code-popup-close-btn').addEventListener('click', closeTrackingCodePopup);
  const copy = async (btn, text) => {
    try{ await navigator.clipboard.writeText(text); btn.textContent = t('Copied!'); }
    catch(e){ btn.textContent = t('Could not copy'); }
  };
  document.getElementById('tracking-code-copy-btn').addEventListener('click', e => copy(e.currentTarget, code));
  document.getElementById('tracking-code-share-btn').addEventListener('click', async e => {
    const btn = e.currentTarget;
    const text = `${t('Tracking code')}: ${code}\n${siteLink(customerHash('track'))}`;
    if(navigator.share){ try{ await navigator.share({ text }); }catch(err){ if(err.name !== 'AbortError') copy(btn, text); } }
    else copy(btn, text);
  });
}

/* ---------------- Welcome page ---------------- */
// The first page of the customers' side.
function renderCustomerHome(){
  Object.assign(state, { entryMode: 'customerhome', role: null });
  hideNormalShell();
  const area = document.getElementById('gate-area');
  area.innerHTML = `
    <div class="sf-welcome">
      <h2>${t('What would you like to do?')}</h2>
      <button type="button" class="sf-choice main" id="landing-book-btn"><span class="ic">${uiIcon('speed')}</span><span><b>${t('Book a speedboat')}</b><small>${t('Pick your seats, or open your ticket')}</small></span></button>
      <button type="button" class="sf-choice" id="landing-scan-btn"><span class="ic">${uiIcon('qr')}</span><span><b>${t('Send or find cargo')}</b><small>${t('Scan the QR code on the boat')}</small></span></button>
      <button type="button" class="sf-choice" id="landing-tickets-btn"><span class="ic">${uiIcon('staff')}</span><span><b>${t('My tickets')}</b><small>${t('Sign in with your mobile number')}</small></span></button>
      <button type="button" class="btn-link" id="customer-fleet-btn" style="margin-top:14px;">${t('Boat owner or staff? Sign in here')}</button>
    </div>`;
  document.getElementById('landing-scan-btn').addEventListener('click', () => openQrScanner());
  document.getElementById('landing-book-btn').addEventListener('click', () => { location.hash = 'book'; });
  document.getElementById('landing-tickets-btn').addEventListener('click', () => { location.hash = 'my'; });
  // Loads afresh, so somebody still signed in comes back to their boat.
  document.getElementById('customer-fleet-btn').addEventListener('click', () => { location.href = '/fleet/'; });
}

// The first screen of the app is the sign-in page.
function renderLandingPage(){
  state.entryMode = 'org';
  if(!state.orgAuthed) state.orgScreen = 'login';
  renderOrgArea();
}

// Planning a trip is in fleet/cargo-plan.js.
function renderTrips(leftoverNote){
  const panel = document.getElementById('panel');
  if(!_boatNameCache[CURRENT_BOAT_ID]) getCurrentBoatName();
  if(window.planForm) planForm(panel, leftoverNote);
  else panel.innerHTML = `<h2>${t('Trip')}</h2><div class="empty">${t('Could not load. Check your connection and try again.')}</div>${leftoverNote || ''}`;
}

// Every action (load, deliver, collect...) ends by calling renderDashboard().
// This redraws whichever of Trip or Cargo is open, in place.
const _drawTrip = renderDashboard;
renderDashboard = function(){
  const panel = document.getElementById('panel');
  const top = panel.scrollTop, winY = window.scrollY;
  if(state.tab === 'shipments') renderShipmentsTab();
  else if(state.tab === 'dashboard') _drawTrip();
  // An owner of both kinds has one Cargo tab for these two pages.
  if(window.ownsBoth?.() && !state.addCustomerOpen && !window.planOpen?.() && !panel.querySelector('.cargo-switch')){
    panel.insertAdjacentHTML('afterbegin', `<h2>${t('Supply boat')}</h2><div class="mode-toggle cargo-switch"><button type="button" class="${state.tab === 'dashboard' ? 'active' : ''}" data-to="dashboard">${t('Trip')}</button><button type="button" class="${state.tab === 'shipments' ? 'active' : ''}" data-to="shipments">${t('Cargo')}</button></div>`);
    panel.querySelectorAll('.cargo-switch button').forEach(b => b.addEventListener('click', () => { location.hash = b.dataset.to; }));
  }
  syncLoadSheet();
  panel.scrollTop = top;
  window.scrollTo(0, winY);
};

/* ---------------- Super Admin dashboard ---------------- */

// With `o`, looks for something else than the boat's own code: o.onCode says
// whether what was read is it.
async function openQrScanner(o){
  loadScriptOnce('/lib/jsqr.js').catch(e => console.error('jsQR failed to load', e));
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:#000;z-index:2000;display:flex;flex-direction:column;';
  overlay.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:calc(14px + env(safe-area-inset-top)) 16px 14px;">
      <span style="color:#fff;font-family:'Figtree',sans-serif;">${t(o ? o.title : "Scan Boat QR Code")}</span>
      <button id="qr-scan-close" style="background:rgba(255,255,255,0.12);border:none;color:#fff;font-size:calc(20px * var(--en-scale));line-height:1;cursor:pointer;padding:8px 14px;border-radius:8px;flex-shrink:0;">\u00d7</button>
    </div>
    <div style="flex:1;position:relative;display:flex;align-items:center;justify-content:center;overflow:hidden;">
      <video id="qr-scan-video" autoplay playsinline muted style="max-width:100%;max-height:100%;"></video>
      <div style="position:absolute;width:70%;aspect-ratio:1;border:2px solid var(--teal-light);border-radius:12px;pointer-events:none;"></div>
    </div>
    <div id="qr-scan-status" style="color:rgba(255,255,255,0.75);text-align:center;padding:14px;font-size:calc(13.5px * var(--en-scale));">${t(o ? o.hint : "Point your camera at the boat's QR code.")}</div>
  `;
  document.body.appendChild(overlay);

  const video = overlay.querySelector('#qr-scan-video');
  const statusEl = overlay.querySelector('#qr-scan-status');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  let stream = null;
  let stopped = false;

  const cleanup = () => {
    stopped = true;
    if(stream) stream.getTracks().forEach(t => t.stop());
    overlay.remove();
  };
  overlay.querySelector('#qr-scan-close').addEventListener('click', cleanup);

  const tick = () => {
    if(stopped) return;
    if(video.readyState === video.HAVE_ENOUGH_DATA){
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = typeof jsQR === 'function' ? jsQR(imageData.data, imageData.width, imageData.height) : null;
      if(code && code.data){
        if(o){
          if(o.onCode(code.data)){ cleanup(); return; }
          statusEl.textContent = t('That is not a seePlan ticket.');
          requestAnimationFrame(tick);
          return;
        }
        statusEl.textContent = t('Got it \u2014 opening...');
        try{
          const url = new URL(code.data, location.href);
          // Codes printed before the site had its own domain count too.
          if([location.origin, 'https://seeplan.viyafaari.app', 'https://seafaremv.github.io'].includes(url.origin)){
            cleanup();
            location.hash = url.hash.replace('#','') || 'customer';
            return;
          }
        }catch(e){ /* not a valid URL, fall through */ }
        statusEl.textContent = t("That doesn't look like a seePlan QR code. Try again.");
      }
    }
    requestAnimationFrame(tick);
  };

  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
    .then(s => {
      stream = s;
      video.srcObject = s;
      requestAnimationFrame(tick);
    })
    .catch(() => {
      statusEl.textContent = t("Couldn't access the camera. Check your browser's camera permission for this site.");
    });
}

function hideNormalShell(){
  setTimeout(updateHeaderLine, 0);
  document.getElementById('mode-toggle').style.display = 'none';
  document.getElementById('tabs').style.display = 'none';
  document.getElementById('panel').style.display = 'none';
  document.getElementById('role-pill').style.display = 'none';
  document.getElementById('header-theme-toggle-btn').style.display = 'none';
  document.getElementById('header-search-btn').style.display = 'none';
  document.getElementById('header-settings-btn').style.display = 'none';
  document.getElementById('gate-area').style.display = 'block';
  document.getElementById('gate-area').classList.remove('admin-shell');
  document.body.classList.remove('admin-mode');
  // Defaults off here -- only renderOrgArea() (the one screen this
  // applies to) turns it back on, right after this call, based on
  // whether the Choose-a-Plan screen is actually what's showing. Clearing
  // it unconditionally on every other path into hideNormalShell() (owner
  // gate, staff gate, invalid-link screen, etc.) stops it from getting
  // stuck on from a previous visit to the plan screen.
  document.body.classList.remove('plan-choice-screen');
}

function renderInvalidLinkScreen(message){
  hideNormalShell();
  const area = document.getElementById('gate-area');
  area.innerHTML = `
    <div class="gate-wrap">
      <div class="pin-box">
        <div class="rname">Link Not Recognized</div>
        <p class="note" style="text-align:left;">${escapeHtml(message)}</p>
      </div>
    </div>
  `;
}

function renderAdmin(){
  hideNormalShell();
  document.getElementById('gate-area').classList.add('admin-shell');
  document.body.classList.add('admin-mode');
  if(state.darkTheme){
    state.darkTheme = false;
    applyTheme();
  }
  if(!state.adminAuthed){ renderAdminLogin(); return; }
  renderAdminDashboard();
}
function renderAdminLogin(){
  const area = document.getElementById('gate-area');
  area.innerHTML = `
    <div class="gate-wrap">
      <div class="pin-box">
        <div class="rname">Super Admin</div>
        <label style="text-align:left;display:block;margin-bottom:4px;">Username</label>
        <input type="text" id="admin-username-input" style="text-align:left;letter-spacing:normal;font-family:inherit;font-size:calc(16px * var(--en-scale));" value="${escapeHtml(state.adminUsername)}">
        <label style="text-align:left;display:block;margin:10px 0 4px;">Passkey</label>
        <input type="password" id="admin-passkey-input" style="text-align:left;letter-spacing:normal;font-family:inherit;font-size:calc(16px * var(--en-scale));">
        <div class="pin-error">${escapeHtml(state.adminError || '')}</div>
        <button class="btn btn-primary" id="admin-login-btn" style="width:100%;margin:10px 0;">${t("Log In")}</button>
        <button class="btn btn-ghost" id="admin-back-btn" style="width:100%;">${t("Back")}</button>
      </div>
    </div>
  `;
  document.getElementById('admin-username-input').focus();
  autoBlurOnAutofill(document.getElementById('admin-username-input'));
  autoBlurOnAutofill(document.getElementById('admin-passkey-input'));
  const submit = async () => {
    const username = document.getElementById('admin-username-input').value.trim();
    const passkey = document.getElementById('admin-passkey-input').value;
    state.adminError = '';
    try{
      const res = await fetch(`${API_BASE}/api/admin/login`, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ username, passkey })
      });
      const data = await res.json().catch(() => ({}));
      if(res.ok && data.token){
        state.adminAuthed = true; state.adminUsername = username;
        saveAdminSession(data.token);
        renderAdmin();
        startAdminNotificationPolling();
      } else {
        state.adminError = (data && data.error) || 'Login failed.';
        renderAdminLogin();
      }
    }catch(e){
      console.error('admin login failed', e);
      state.adminError = 'Something went wrong. Try again.';
      renderAdminLogin();
    }
  };
  document.getElementById('admin-login-btn').addEventListener('click', submit);
  document.getElementById('admin-passkey-input').addEventListener('keydown', (e) => { if(e.key === 'Enter') submit(); });
  document.getElementById('admin-back-btn').addEventListener('click', () => { location.href = '/fleet/';
  });
}

async function adminFetch(path, opts){
  const o = opts || {};
  const method = o.method || 'GET';
  const res = await api(path, { method, body: method === 'GET' ? undefined : (o.body || {}) });
  if(res.status === 401) throw new Error('unauthorized'); // api() has already shown the login
  return await res.json().catch(() => ({}));
}

async function loadAdminOrgs(){
  try{
    const data = await adminFetch('/api/admin/organizations');
    state.adminOrgs = data.organizations || [];
  }catch(e){ state.adminOrgs = state.adminOrgs || []; }
}
async function loadAdminRequests(){
  try{
    const data = await adminFetch('/api/admin/boat-requests');
    state.adminRequests = data.requests || [];
  }catch(e){ state.adminRequests = state.adminRequests || []; }
}
async function loadAdminProRequests(){
  try{
    const data = await adminFetch('/api/admin/pro-requests');
    state.adminProRequests = data.requests || [];
  }catch(e){ state.adminProRequests = state.adminProRequests || []; }
}
async function loadAdminProPayments(){
  try{
    const data = await adminFetch('/api/admin/pro-payments');
    state.adminProPayments = data.payments || [];
  }catch(e){ state.adminProPayments = state.adminProPayments || []; }
}
async function loadAdminBlockedNumbers(){
  try{
    const data = await adminFetch('/api/admin/blocked-numbers');
    state.adminBlockedNumbers = data.groups || [];
  }catch(e){ state.adminBlockedNumbers = state.adminBlockedNumbers || []; }
}
async function loadAdminNotifications(){
  try{
    const data = await adminFetch('/api/admin/notifications');
    state.adminNotifications = data.notifications || [];
  }catch(e){ state.adminNotifications = state.adminNotifications || []; }
}

/* ---------------- Admin notification polling + banner ----------------
   There's no push-notification backend here -- no service worker, no
   Web Push subscriptions, nothing that could wake a fully closed browser
   or app. What this DOES cover: any device where the Super Admin is
   currently logged in with this tab open (foreground or backgrounded,
   not closed) gets checked every ~25s, and a genuinely new unread
   notification triggers both an in-page banner (always works) and a
   real OS-level Notification via the browser's Notification API (works
   on desktop and Android Chrome; iOS Safari only honors this inside an
   installed home-screen PWA, not a normal browser tab -- there's no way
   around that from here, it's a platform restriction). A real "wakes a
   closed app" push would need a service worker + Web Push backend this
   project doesn't have yet. */
let adminNotifPollTimer = null;
let adminKnownNotifIds = new Set();
let adminNotifPollPrimed = false;
let _adminBaseTitle = null;

function startAdminNotificationPolling(){
  if(adminNotifPollTimer) return;
  adminNotifPollPrimed = false;
  adminKnownNotifIds = new Set();
  if(typeof Notification !== 'undefined' && Notification.permission === 'default'){
    Notification.requestPermission().catch(() => {});
  }
  pollAdminNotificationsOnce();
  adminNotifPollTimer = setInterval(pollAdminNotificationsOnce, 25000);
}
function stopAdminNotificationPolling(){
  if(adminNotifPollTimer){ clearInterval(adminNotifPollTimer); adminNotifPollTimer = null; }
  updateAdminTabTitleBadge(0);
}
async function pollAdminNotificationsOnce(){
  if(!state.adminAuthed){ stopAdminNotificationPolling(); return; }
  let notifs;
  try{
    const data = await adminFetch('/api/admin/notifications');
    notifs = data.notifications || [];
  }catch(e){ console.error('admin notification poll failed', e); return; }
  state.adminNotifications = notifs;
  const unread = notifs.filter(n => !n.read);
  if(!adminNotifPollPrimed){
    // First check after logging in -- just learn what's already there
    // silently, so existing unread notifications don't all bannered at
    // once the moment admin signs in.
    notifs.forEach(n => adminKnownNotifIds.add(n.id));
    adminNotifPollPrimed = true;
  } else {
    const newOnes = unread.filter(n => !adminKnownNotifIds.has(n.id));
    notifs.forEach(n => adminKnownNotifIds.add(n.id));
    newOnes.forEach(n => showAdminNotificationBanner(n));
  }
  updateAdminTabTitleBadge(unread.length);
  if(document.getElementById('admin-body') && state.adminTab === 'notifications' && !state.adminOrgDetailId){
    renderAdminDashboard();
  }
}
// Jumps straight to whatever a notification is about, instead of just
// marking it read. 'organization' notifications (new signups, re-signups,
// new boats, Pro requests, Swipe payments) open that org's existing detail
// popup -- suspend/delete/Pro controls, all in one place. 'boat_request'
// notifications switch to the Boat Requests tab and highlight the specific
// pending request so it's obvious which one to act on, without having to
// scan the whole list. Older notifications from before this existed have no
// reference_type/reference_id -- those just fall back to staying on the
// Notifications tab, same as today.
function navigateToNotification(n){
  // A pro_request notification is specifically "an owner attached a
  // transfer slip, come review it" -- landing on the generic org popup
  // (see openAdminOrgPopup/renderAdminOrgProBlock, which only shows the
  // Pro status pill and Grant/Revoke buttons, never the screenshot) would
  // mean re-finding the request in the Pro Requests tab just to actually
  // see the slip. Opening it straight into openAdminProRequestPopup()
  // instead shows exactly what needs reviewing -- who requested it, from
  // which boat, and the attached screenshot -- with Grant right there.
  if(n.type === 'pro_request' && n.reference_id){
    state.adminTab = 'proRequests';
    renderAdminDashboard();
    (async () => {
      if(state.adminProRequests === null) await loadAdminProRequests();
      if(!document.getElementById('admin-body')) return; // tab changed again before this resolved
      openAdminProRequestPopup(n.reference_id);
    })();
    return;
  }
  if(n.reference_type === 'organization' && n.reference_id){
    state.adminTab = 'organizations';
    state.adminOrgDetailId = n.reference_id;
    renderAdminDashboard();
    (async () => {
      if(state.adminOrgs === null) await loadAdminOrgs();
      if(!document.getElementById('admin-body')) return; // tab changed again before this resolved
      openAdminOrgPopup(n.reference_id);
    })();
    return;
  }
  if(n.reference_type === 'boat_request' && n.reference_id){
    state.adminTab = 'requests';
    state.adminHighlightRequestId = n.reference_id;
    state.adminRequests = null; // reload so a since-reviewed request shows its current status
    renderAdminDashboard();
    return;
  }
  state.adminTab = 'notifications';
  renderAdminDashboard();
}
function updateAdminTabTitleBadge(unreadCount){
  if(_adminBaseTitle == null) _adminBaseTitle = document.title.replace(/^\(\d+\)\s*/, '');
  document.title = unreadCount > 0 ? `(${unreadCount}) ${_adminBaseTitle}` : _adminBaseTitle;
}
function createAdminBannerStack(){
  let stack = document.getElementById('admin-banner-stack');
  if(stack) return stack;
  stack = document.createElement('div');
  stack.id = 'admin-banner-stack';
  stack.style.cssText = 'position:fixed;top:calc(12px + env(safe-area-inset-top));left:0;right:0;display:flex;flex-direction:column;align-items:center;gap:8px;z-index:3000;pointer-events:none;padding:0 16px;';
  document.body.appendChild(stack);
  return stack;
}
function showAdminNotificationBanner(n){
  const typeLabels = { new_signup: 'New Signup', new_boat: 'New Boat', pending_request: 'Pending Request', resignup_after_deletion: '\u26a0 Re-signup After Deletion', pro_request: 'Pro Upgrade Requested', speedboat_interest: 'Speedboat Interest', sales_request: 'Ticket Sales To Allow', pro_paid_via_swipe: '\u2705 Paid via Swipe', pro_paid_via_redotpay: '\u2705 Paid via Crypto (RedotPay)' };
  const title = typeLabels[n.type] || n.type || 'New notification';
  if(typeof Notification !== 'undefined' && Notification.permission === 'granted'){
    try{
      const native = new Notification('seePlan Super Admin \u2014 ' + title, { body: n.message || '', tag: 'seafare-admin-' + n.id });
      native.onclick = () => {
        window.focus();
        navigateToNotification(n);
        native.close();
      };
    }catch(e){ /* some browsers reject construction outside a user gesture in certain contexts */ }
  }
  const stack = createAdminBannerStack();
  const el = document.createElement('div');
  el.className = 'admin-notif-banner';
  el.innerHTML = `
    <div style="flex:1;min-width:0;">
      <div style="font-weight:500;font-size:calc(13px * var(--en-scale));">${escapeHtml(title)}</div>
      ${n.message ? `<div style="font-size:calc(12px * var(--en-scale));opacity:0.9;margin-top:2px;">${escapeHtml(n.message)}</div>` : ''}
    </div>
    <button type="button" aria-label="Dismiss" data-admin-banner-dismiss style="background:none;border:none;color:inherit;font-size:calc(16px * var(--en-scale));cursor:pointer;padding:2px 4px;flex-shrink:0;">\u2715</button>
  `;
  el.addEventListener('click', (e) => {
    if(e.target.closest('[data-admin-banner-dismiss]')){ el.remove(); return; }
    navigateToNotification(n);
    el.remove();
  });
  stack.appendChild(el);
  setTimeout(() => {
    if(!el.isConnected) return;
    el.classList.add('admin-notif-banner-out');
    setTimeout(() => el.remove(), 300);
  }, 8000);
}

/* ---------------- Web Push (real notifications on a closed/backgrounded
   device) ----------------
   This is the piece that can reach a device even when this tab isn't
   open at all, unlike the polling above. The server makes and keeps the
   keys (notify-api.js). */
function urlBase64ToUint8Array(base64String){
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for(let i = 0; i < rawData.length; i++) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

async function subscribeAdminToPush(){
  if(!('serviceWorker' in navigator) || !('PushManager' in window)){
    alert(t('Push notifications aren\u2019t supported in this browser.'));
    return false;
  }
  try{
    if(await Notification.requestPermission() !== 'granted') return false;
    const sub = await pushSubscription(); // fleet/notices.js
    await adminFetch('/api/admin/push-subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
    return true;
  }catch(e){
    console.error('subscribeAdminToPush failed', e);
    return false;
  }
}

// Whether THIS device already has an active push subscription -- checked
// (not assumed) on every visit to the Notifications tab, so the button
// reflects reality rather than reverting to "Enable" after a reload even
// though push is still on, or staying "Enabled" after the browser/OS
// revoked permission behind the app's back.
async function checkAdminPushSubscribed(){
  try{
    if(!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    if(!reg) return false;
    const sub = await reg.pushManager.getSubscription();
    return !!sub;
  }catch(e){ return false; }
}

// Counterpart to subscribeAdminToPush -- unsubscribes this device's
// browser-level subscription AND tells the server to drop the stored row,
// so it actually stops receiving pushes rather than just looking "off" in
// this tab while the server keeps sending to it.
async function unsubscribeAdminFromPush(){
  try{
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    const sub = reg && await reg.pushManager.getSubscription();
    if(sub){
      const endpoint = sub.endpoint;
      await sub.unsubscribe();
      await adminFetch('/api/admin/push-unsubscribe', { method: 'POST', body: { endpoint } });
    }
    return true;
  }catch(e){
    console.error('unsubscribeAdminFromPush failed', e);
    return false;
  }
}


// Every suspend/unsuspend/delete action in the admin dashboard routes
// through here first -- re-typing the password is a deliberate extra
// confirmation step on top of the fact that every admin API call already
// requires it server-side (see requireAdmin in server.js).
const DEFAULT_SUSPEND_NOTE = 'Suspended due to unpaid payments.';

function renderBoatSuspendedPage(boat){
  hideNormalShell();
  const area = document.getElementById('gate-area');
  const warning = suspensionDeleteWarning(boat.suspended_at);
  area.innerHTML = `
    <div style="max-width:520px;margin:0 auto;padding:20px 16px 60px;">
      <div class="panel">
        <button class="btn btn-ghost" id="boat-suspended-back-btn" style="margin-bottom:14px;">${t("\u2190 Back")}</button>
        <h2 style="margin-bottom:6px;">${escapeHtml(boat.name)}</h2>
        <p class="sub" style="margin-bottom:16px;">${t("This boat has been suspended and can't be opened right now.")}</p>
        <div class="note" style="border-color:var(--red);color:var(--red);">
          ${escapeHtml(boat.suspension_note || 'This boat has been suspended by the platform admin. Contact support for more information.')}
        </div>
        ${warning ? `<div class="note" style="border-color:var(--red);color:var(--red);margin-top:10px;font-weight:500;">${escapeHtml(warning)}</div>` : ''}
      </div>
    </div>
  `;
  const back = document.getElementById('boat-suspended-back-btn');
  if(authRole() === 'owner') back.addEventListener('click', goToMyBoats);
  else back.remove();
}

function showMessageBox(title, message){
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2600;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-width:360px;width:100%;">
      <h3 style="margin-bottom:8px;color:var(--red);">${escapeHtml(title)}</h3>
      <p style="margin:0 0 16px;line-height:1.5;white-space:pre-line;">${escapeHtml(message)}</p>
      <button class="btn btn-primary" id="message-box-close" style="width:100%;">${t("Close")}</button>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('#message-box-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if(e.target === overlay) close(); });
}
// Drop-in replacement for window.alert() -- same themed .panel backdrop
// as every other themed popup, so it follows dark/light mode instead of
// the browser's own unstylable native dialog chrome (a real
// alert()/confirm() can never pick up the app's theme, no matter what
// CSS says, since the OS draws it, not the page). No title bar -- most
// call sites are one-line notices, so this skips straight to the
// message rather than manufacturing a title for messages that never had
// one.
function themedAlert(message){
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2600;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" style="max-width:360px;width:100%;">
      <p style="margin:0 0 16px;line-height:1.5;white-space:pre-line;">${escapeHtml(message)}</p>
      <button class="btn btn-primary" id="themed-alert-close" style="width:100%;">${t("OK")}</button>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('#themed-alert-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if(e.target === overlay) close(); });
}
// Drop-in replacement for window.confirm() -- same idea as themedAlert(),
// but since a themed popup can't block the script the way the native
// dialog does, every call site becomes `if(!(await themedConfirm(...)))
// return;` inside an async function instead of the old synchronous
// `if(!await themedConfirm(...)) return;`.
window.alert = themedAlert;
function themedConfirm(message){
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2600;display:flex;align-items:center;justify-content:center;padding:20px;';
    overlay.innerHTML = `
      <div class="panel" style="max-width:360px;width:100%;">
        <p style="margin:0 0 16px;line-height:1.5;white-space:pre-line;">${escapeHtml(message)}</p>
        <div style="display:flex;gap:8px;">
          <button class="btn btn-ghost" id="themed-confirm-cancel" style="flex:1;">${t("Cancel")}</button>
          <button class="btn btn-primary" id="themed-confirm-ok" style="flex:1;">${t("OK")}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const finish = (result) => { overlay.remove(); resolve(result); };
    overlay.querySelector('#themed-confirm-cancel').addEventListener('click', () => finish(false));
    overlay.querySelector('#themed-confirm-ok').addEventListener('click', () => finish(true));
    overlay.addEventListener('click', (e) => { if(e.target === overlay) finish(false); });
  });
}

function confirmAdminAction(label, onConfirm, withNote, withAmount){
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2400;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel admin-popup-panel" style="max-width:360px;width:100%;">
      <h3 style="margin-bottom:6px;">Confirm: ${escapeHtml(label)}</h3>
      ${withNote ? `
        <label>${t("Reason (shown to the organization)")}</label>
        <textarea id="admin-confirm-note" rows="2" placeholder="${t("e.g. Overdue payment for additional boat")}">${escapeHtml(DEFAULT_SUSPEND_NOTE)}</textarea>
      ` : ''}
      ${withAmount ? `
        <label>${t("Outstanding balance owed, if any (optional)")}</label>
        <input type="number" id="admin-confirm-amount" placeholder="${t("e.g. 500")}" min="0" step="0.01">
        <p class="sub" style="margin-top:-8px;">${t("Shown to the owner along with a Pay to Continue option if they try to sign up again with any of their numbers.")}</p>
      ` : ''}
      <p class="sub" style="margin-bottom:12px;">${t("Re-enter your Super Admin password to continue.")}</p>
      <input type="password" id="admin-confirm-password" placeholder="${t("Password")}">
      <div class="pin-error" id="admin-confirm-error"></div>
      <div style="display:flex;gap:8px;margin-top:8px;">
        <button class="btn btn-ghost" id="admin-confirm-cancel" style="flex:1;">${t("Cancel")}</button>
        <button class="btn btn-danger" id="admin-confirm-go" style="flex:1;">${t("Confirm")}</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  if(withNote){
    const noteEl = document.getElementById('admin-confirm-note');
    noteEl.addEventListener('focus', () => {
      if(noteEl.value === DEFAULT_SUSPEND_NOTE) noteEl.value = '';
    }, { once: true });
  }
  const input = document.getElementById('admin-confirm-password');
  input.focus();
  const close = () => overlay.remove();
  document.getElementById('admin-confirm-cancel').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if(e.target === overlay) close(); });
  const go = async () => {
    const errorEl = document.getElementById('admin-confirm-error');
    const btn = document.getElementById('admin-confirm-go');
    btn.disabled = true; btn.textContent = 'Working\u2026';
    const check = await adminFetch('/api/admin/check-password', { method:'POST', body:{ passkey: input.value } }).catch(() => ({}));
    if(!check.ok){
      errorEl.textContent = check.error || 'Something went wrong. Try again.';
      btn.disabled = false; btn.textContent = t('Confirm');
      return;
    }
    const note = withNote ? document.getElementById('admin-confirm-note').value.trim() : undefined;
    const amount = withAmount ? document.getElementById('admin-confirm-amount').value.trim() : undefined;
    try{
      await onConfirm(note, amount);
      close();
    }catch(e){
      errorEl.textContent = 'Something went wrong. Try again.';
      btn.disabled = false; btn.textContent = t('Confirm');
    }
  };
  document.getElementById('admin-confirm-go').addEventListener('click', go);
  input.addEventListener('keydown', e => { if(e.key === 'Enter') go(); });
}

// Pro status block shown once per organization (not repeated per boat --
// Pro is org-wide now) inside the org detail popup below.
function renderAdminOrgProBlock(orgId){
  const org = (state.adminOrgs || []).find(o => o.id === orgId);
  if(!org) return `<div class="tag-meta" style="color:var(--red);">Could not check Pro status.</div>`;
  const active = org.is_pro && (!org.pro_expires_at || new Date(org.pro_expires_at).getTime() > Date.now());
  const lapsed = org.is_pro && !active;
  const statusPill = active
    ? `<span class="status-pill status-delivered">Pro until ${escapeHtml(fmtDMY((org.pro_expires_at||'').slice(0,10)))}</span>`
    : `<span class="status-pill status-pending">Free</span>`;
  return `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      ${statusPill}
      ${lapsed ? `<span class="tag-meta" style="color:var(--red);">(expired)</span>` : ''}
    </div>
    <div style="display:flex;gap:6px;width:100%;margin-top:6px;">
      <button class="btn btn-primary" style="padding:7px 10px;font-size:calc(12px * var(--en-scale));" data-admin-approve-pro="${escapeHtml(orgId)}">${active ? 'Renew Pro (+30 days)' : 'Grant Pro (30 days)'}</button>
      ${active ? `<button class="btn btn-ghost" style="padding:7px 10px;font-size:calc(12px * var(--en-scale));" data-admin-revoke-pro="${escapeHtml(orgId)}">Revoke Pro</button>` : ''}
    </div>
  `;
}
function wireAdminOrgProButtons(){
  document.querySelectorAll('[data-admin-approve-pro]').forEach(btn => {
    if(btn._proWired) return; btn._proWired = true;
    btn.addEventListener('click', () => {
      const orgId = btn.dataset.adminApprovePro;
      confirmAdminAction('Grant/renew Pro for this organization (30 days) \u2014 shared by every boat, owner, manager, and staff under it, and this also clears any pending transfer-slip request', async () => {
        await adminApproveProForOrganization(orgId);
        state.adminOrgs = null; state.adminProRequests = null;
        await loadAdminOrgs();
        openAdminOrgPopup(orgId);
      });
    });
  });
  document.querySelectorAll('[data-admin-revoke-pro]').forEach(btn => {
    if(btn._proWired) return; btn._proWired = true;
    btn.addEventListener('click', () => {
      const orgId = btn.dataset.adminRevokePro;
      confirmAdminAction('Revoke Pro for this organization \u2014 every boat under it loses Pro access', async () => {
        await adminRevokeProForOrganization(orgId);
        state.adminOrgs = null;
        await loadAdminOrgs();
        openAdminOrgPopup(orgId);
      });
    });
  });
}

// Organization detail popup -- same themed overlay+panel pattern as every
// other popup in the app (invoice, delivery confirmation, etc.), reached
// by tapping an organization in the Owners & Boats list. Replaces the old
// in-place "detail view" that swapped the list out underneath itself.
function openAdminOrgPopup(orgId){
  closeAdminOrgPopup();
  lockBodyScroll();
  const o = (state.adminOrgs || []).find(x => x.id === orgId);
  if(!o) return;
  const overlay = document.createElement('div');
  overlay.id = 'admin-org-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2300;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel admin-popup-panel" id="admin-org-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:460px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px;">
        <div>
          <h3 style="margin-bottom:4px;">${escapeHtml(o.owner_name)}</h3>
          <p class="sub" style="margin-bottom:2px;">${o.mobile ? telLink(o.mobile) : ''}</p>
        </div>
        <button type="button" class="btn btn-ghost" id="admin-org-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <span class="status-pill ${o.status==='suspended'?'status-in_transit':'status-delivered'}">${escapeHtml(o.status)}</span>
      ${o.status==='suspended' && o.suspension_note ? `<div class="note" style="border-color:var(--red);color:var(--red);margin-top:10px;">Reason: ${escapeHtml(o.suspension_note)}</div>` : ''}
      ${o.status==='suspended' && suspensionDeleteWarning(o.suspended_at) ? `<div class="note" style="border-color:var(--red);color:var(--red);margin-top:10px;font-weight:500;">${escapeHtml(suspensionDeleteWarning(o.suspended_at))}</div>` : ''}
      ${o.priorDeletion ? `<div class="note" style="border-color:var(--amber);color:#8a5a00;margin-top:10px;"><strong>Previously deleted:</strong> "${escapeHtml(o.priorDeletion.boat_name||'')}" was removed on ${escapeHtml(String(o.priorDeletion.deleted_at).slice(0,10))} (${o.priorDeletion.reason === 'auto_deleted_inactive_suspension' ? 'auto-deleted after 15 days suspended' : 'deleted by admin'}). This owner has since signed up again with the same mobile number.</div>` : ''}
      <div class="tag-meta" style="margin-top:10px;">${o.contact_number ? telLink(o.contact_number) : ''} ${o.gmail ? '\u00b7 '+escapeHtml(o.gmail) : ''}</div>

      ${o.sells && o.sells !== 'no' ? `<div style="margin-top:12px;">
        <div class="tag-label" style="margin-bottom:6px;font-size:calc(11.5px * var(--en-scale));color:var(--ink-soft);font-weight:500;">Speedboat tickets for the public</div>
        <div class="view-field"><span class="vf-value">${{ waiting:'Waiting for you', yes:'Allowed', refused:'Not allowed' }[o.sells]}</span>
          ${o.sells !== 'yes' ? '<button class="vf-show" data-admin-sales="yes">Allow</button>' : ''}${o.sells !== 'refused' ? '<button class="vf-show" data-admin-sales="no">Don\u2019t allow</button>' : ''}</div>
      </div>` : ''}
      ${PRO_ON ? `<div style="margin-top:12px;">
        <div class="tag-label" style="margin-bottom:6px;font-size:calc(11.5px * var(--en-scale));color:var(--ink-soft);font-weight:500;">Pro Subscription</div>
        <div id="admin-org-popup-pro">${renderAdminOrgProBlock(o.id)}</div>
      </div>` : ''}

      <div style="margin-top:12px;">
        <div class="tag-label" style="margin-bottom:6px;font-size:calc(11.5px * var(--en-scale));color:var(--ink-soft);font-weight:500;">Authenticator Secret</div>
        <div class="view-field">
          <span class="vf-value" style="font-family:'Figtree',sans-serif;word-break:break-all;">${state.adminRevealedTotp === o.id ? escapeHtml(state.adminTotpSecret || 'Not set') : '\u2022'.repeat(20)}</span>
          <button class="vf-show" data-admin-toggle-totp="${escapeHtml(o.id)}">${state.adminRevealedTotp === o.id ? 'Hide' : 'Show'}</button>
        </div>
      </div>

      <div style="margin-top:12px;">
        <div class="tag-label" style="margin-bottom:6px;font-size:calc(11.5px * var(--en-scale));color:var(--ink-soft);font-weight:500;">Boats (${(o.boats||[]).length})</div>
        ${(o.boats||[]).map(b => `
          <div class="item-result-row" style="margin-bottom:6px;flex-wrap:wrap;">
            <span>${escapeHtml(b.name)}${b.is_primary ? ' (primary)' : ''}</span>
            <span class="rprice">${escapeHtml(b.status)}</span>
            ${b.contact_number ? `<div class="tag-meta" style="width:100%;">${telLink(b.contact_number)}</div>` : ''}
            ${b.status==='suspended' && b.suspension_note ? `<div class="note" style="border-color:var(--red);color:var(--red);width:100%;margin:6px 0 0;">Reason: ${escapeHtml(b.suspension_note)}</div>` : ''}
            <div style="display:flex;gap:6px;width:100%;margin-top:6px;">
              <button class="btn btn-ghost" style="padding:7px 10px;font-size:calc(12px * var(--en-scale));" data-boat-toggle-suspend="${escapeHtml(b.id)}" data-suspended="${b.status==='suspended'}">${b.status==='suspended' ? 'Unsuspend' : 'Suspend'}</button>
              <button class="btn btn-danger" style="padding:7px 10px;font-size:calc(12px * var(--en-scale));" data-boat-delete="${escapeHtml(b.id)}">${t("Delete")}</button>
            </div>
          </div>
        `).join('') || '<div class="empty">No boats yet.</div>'}
      </div>

      <div style="display:flex;gap:8px;margin-top:14px;">
        <button class="btn btn-ghost" data-org-toggle-suspend="${escapeHtml(o.id)}" data-suspended="${o.status==='suspended'}">${o.status==='suspended' ? 'Unsuspend Organization' : 'Suspend Organization'}</button>
        <button class="btn btn-danger" data-org-delete="${escapeHtml(o.id)}">${t("Delete Organization")}</button>
      </div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeAdminOrgPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('admin-org-popup-close-btn').addEventListener('click', closeAdminOrgPopup);
  wireAdminOrgProButtons();

  overlay.querySelectorAll('[data-admin-sales]').forEach(btn => btn.addEventListener('click', async () => {
    btn.disabled = true;
    try{
      await adminFetch(`/api/admin/organizations/${o.id}/sales`, { method:'POST', body: { allow: btn.dataset.adminSales === 'yes' } });
      state.adminOrgs = null;
      await loadAdminOrgs();
      openAdminOrgPopup(o.id);
    }catch(e){ console.error('sales change failed', e); btn.disabled = false; alert('Something went wrong. Try again.'); }
  }));
  document.getElementById('admin-org-popup-panel').querySelectorAll('[data-admin-toggle-totp]').forEach(btn => btn.addEventListener('click', async () => {
    const id = btn.dataset.adminToggleTotp, hide = state.adminRevealedTotp === id;
    btn.disabled = true;
    try{ state.adminTotpSecret = hide ? null : (await adminFetch(`/api/admin/organizations/${encodeURIComponent(id)}/authenticator`)).secret; }
    catch(e){ btn.disabled = false; alert(t('Could not load this. Try again.')); return; }
    state.adminRevealedTotp = hide ? null : id;
    openAdminOrgPopup(orgId);
  }));
  document.getElementById('admin-org-popup-panel').querySelectorAll('[data-org-toggle-suspend]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.orgToggleSuspend;
    const isSuspended = btn.dataset.suspended === 'true';
    confirmAdminAction(isSuspended ? 'Unsuspend organization' : 'Suspend organization', async (note, amount) => {
      await adminFetch(`/api/admin/organizations/${id}/${isSuspended ? 'unsuspend' : 'suspend'}`, { method:'POST', body: isSuspended ? { note } : { note, dueAmount: amount } });
      state.adminOrgs = null; state.adminBlockedNumbers = null;
      await loadAdminOrgs();
      openAdminOrgPopup(id);
    }, !isSuspended, !isSuspended);
  }));
  document.getElementById('admin-org-popup-panel').querySelectorAll('[data-org-delete]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.orgDelete;
    confirmAdminAction('Permanently delete organization (cannot be undone)', async () => {
      await adminFetch(`/api/admin/organizations/${id}`, { method:'DELETE' });
      state.adminOrgs = null; state.adminBlockedNumbers = null;
      closeAdminOrgPopup();
      renderAdminDashboard();
    });
  }));
  document.getElementById('admin-org-popup-panel').querySelectorAll('[data-boat-toggle-suspend]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.boatToggleSuspend;
    const isSuspended = btn.dataset.suspended === 'true';
    confirmAdminAction(isSuspended ? 'Unsuspend boat' : 'Suspend boat', async (note) => {
      await adminFetch(`/api/admin/boats/${id}/${isSuspended ? 'unsuspend' : 'suspend'}`, { method:'POST', body:{ note } });
      state.adminOrgs = null; state.adminBlockedNumbers = null;
      await loadAdminOrgs();
      openAdminOrgPopup(orgId);
    }, !isSuspended);
  }));
  document.getElementById('admin-org-popup-panel').querySelectorAll('[data-boat-delete]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.boatDelete;
    confirmAdminAction('Permanently delete boat (cannot be undone)', async () => {
      await adminFetch(`/api/admin/boats/${id}`, { method:'DELETE' });
      state.adminOrgs = null; state.adminBlockedNumbers = null;
      await loadAdminOrgs();
      openAdminOrgPopup(orgId);
    });
  }));
}
function closeAdminOrgPopup(){
  const overlay = document.getElementById('admin-org-popup-overlay');
  if(overlay) unlockBodyScroll();
  overlay?.remove();
}

// Focused single-request popup -- reached from tapping a pro_request
// notification (see navigateToNotification) so opening the notification
// lands directly on the thing that actually needs reviewing (who
// requested it, from which boat, and the attached transfer-slip
// screenshot) instead of the generic org detail popup, which never shows
// the screenshot at all. Same data (state.adminProRequests) and same
// Grant action as the Pro Requests tab list -- this is just that one
// request's row shown on its own, so it reads as "here's the thing you
// tapped" rather than a list to search through.
function openAdminProRequestPopup(orgId){
  closeAdminProRequestPopup();
  const r = (state.adminProRequests || []).find(x => x.organizationId === orgId);
  if(!r){
    // Already granted/cleared (e.g. approved from another tab/device
    // since the notification fired) -- nothing left to review, so just
    // fall back to the org popup so the tap still lands somewhere useful.
    (async () => {
      if(state.adminOrgs === null) await loadAdminOrgs();
      openAdminOrgPopup(orgId);
    })();
    return;
  }
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'admin-pro-request-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2300;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="plan-card pro" id="admin-pro-request-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:420px;margin:0;animation:invoice-pop-in 0.18s ease-out;position:relative;">
      <button type="button" class="btn btn-ghost" id="admin-pro-request-popup-close-btn" style="position:absolute;top:14px;right:14px;padding:6px 11px;">\u2715</button>
      <div class="plan-tier-icon pro" style="margin-bottom:14px;">
        <svg viewBox="0 0 24 24" fill="none" stroke="var(--amber)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS.crown}</svg>
      </div>
      <h3 style="margin-bottom:4px;">${escapeHtml(r.ownerName)} \u2014 ${escapeHtml(r.orgBoatName)}</h3>
      <p class="sub" style="margin-bottom:10px;">Requested from boat: ${escapeHtml(r.boatName)}${r.requestedAt ? ` \u00b7 ${fmtDate(r.requestedAt)}` : ''}</p>
      ${r.screenshot ? `<img src="${escapeHtml(r.screenshot)}" style="max-width:100%;border-radius:8px;border:1px solid var(--line);margin-bottom:14px;">` : `<p class="sub" style="margin-bottom:14px;">No transfer slip attached.</p>`}
      <button class="btn btn-primary" style="width:100%;" id="admin-pro-request-popup-grant-btn" ${state.adminBusyId===r.organizationId?'disabled':''}>Grant Pro (30 days)</button>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeAdminProRequestPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('admin-pro-request-popup-close-btn').addEventListener('click', closeAdminProRequestPopup);
  document.getElementById('admin-pro-request-popup-grant-btn').addEventListener('click', () => {
    confirmAdminAction('Grant Pro for this organization (30 days) \u2014 shared by every boat, owner, manager, and staff under it, and this clears the request', async () => {
      state.adminBusyId = orgId;
      try{ await adminApproveProForOrganization(orgId); }
      finally{ state.adminBusyId = null; }
      state.adminOrgs = null; state.adminProRequests = null;
      closeAdminProRequestPopup();
      renderAdminDashboard();
    });
  });
}
function closeAdminProRequestPopup(){
  const overlay = document.getElementById('admin-pro-request-popup-overlay');
  if(overlay) unlockBodyScroll();
  overlay?.remove();
}

// Blocked Users tab -- popup listing every individually-blocked number for
// one signup name (organization's boat_name + owner_name), including
// which boat each one came from. Unsuspending an org/boat, or paying off
// a due balance, removes its numbers from this list entirely -- so every
// row shown here is currently, actively blocked. Deleted-account entries
// (no org left to unsuspend) can only come off via the manual Unblock
// button below.
const BLOCKED_REASON_LABELS = {
  suspended: 'Suspended',
  deleted_by_admin: 'Deleted by admin',
  auto_deleted_inactive_suspension: 'Auto-deleted (15 days suspended)',
};
function openBlockedGroupPopup(boatName, ownerName){
  closeBlockedGroupPopup();
  lockBodyScroll();
  const g = (state.adminBlockedNumbers || []).find(x => x.boatName === boatName && x.ownerName === ownerName);
  if(!g) return;
  const overlay = document.createElement('div');
  overlay.id = 'admin-blocked-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2300;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel admin-popup-panel" id="admin-blocked-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:460px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px;">
        <div>
          <h3 style="margin-bottom:4px;">${escapeHtml(g.boatName)}</h3>
          <p class="sub" style="margin-bottom:2px;">${escapeHtml(g.ownerName)}</p>
        </div>
        <button type="button" class="btn btn-ghost" id="admin-blocked-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <span class="status-pill ${g.orgStatus==='suspended'?'status-in_transit':(g.orgStatus==='deleted'?'status-pending':'status-delivered')}">${escapeHtml(g.orgStatus || 'deleted')}</span>
      ${g.orgStatus==='suspended' ? `<div class="note" style="margin-top:10px;">${t('Outstanding balance')}: <strong>${escapeHtml(g.dueCurrency||'MVR')} ${escapeHtml(String(g.dueAmount||0))}</strong> ${t('-- the owner sees this and a Pay to Continue option if they try to sign up with any of these numbers. Unsuspending the account (from Owners & Boats) clears its numbers from this list automatically.')}</div>` : ''}
      ${g.orgStatus==='deleted' ? `<div class="note" style="margin-top:10px;">${t('This account no longer exists -- these numbers stay blocked from future signups until you unblock them below.')}</div>` : ''}
      <div style="margin-top:12px;">
        <div class="tag-label" style="margin-bottom:6px;font-size:calc(11.5px * var(--en-scale));color:var(--ink-soft);font-weight:500;">${t('Numbers')} (${(g.numbers||[]).length})</div>
        ${(g.numbers||[]).map(n => `
          <div class="item-result-row" style="flex-wrap:wrap;margin-bottom:6px;">
            <span>${escapeHtml(n.mobile)}</span>
            <span class="rprice">${t('Blocked')}</span>
            <div class="tag-meta" style="width:100%;">${escapeHtml(n.source_label)} \u00b7 ${escapeHtml(BLOCKED_REASON_LABELS[n.reason] || n.reason)} \u00b7 ${fmtDate(n.created_at)}</div>
            <button type="button" class="btn btn-ghost" style="width:100%;margin-top:6px;padding:6px 10px;font-size:calc(12px * var(--en-scale));" data-unblock-id="${escapeHtml(n.id)}">${t('Unblock this number')}</button>
          </div>
        `).join('') || `<div class="empty">${t('No numbers on record.')}</div>`}
      </div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeBlockedGroupPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('admin-blocked-popup-close-btn').addEventListener('click', closeBlockedGroupPopup);
  document.getElementById('admin-blocked-popup-panel').querySelectorAll('[data-unblock-id]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.unblockId;
    confirmAdminAction('Unblock this number', async () => {
      await adminFetch(`/api/admin/blocked-numbers/${id}/unblock`, { method:'POST' });
      state.adminBlockedNumbers = null;
      await loadAdminBlockedNumbers();
      if((state.adminBlockedNumbers || []).some(x => x.boatName === boatName && x.ownerName === ownerName)){
        openBlockedGroupPopup(boatName, ownerName);
      } else {
        closeBlockedGroupPopup();
        renderAdminDashboard();
      }
    });
  }));
}
function closeBlockedGroupPopup(){
  const overlay = document.getElementById('admin-blocked-popup-overlay');
  if(overlay) unlockBodyScroll();
  overlay?.remove();
}

// Super Admin Settings popup -- login credentials, the bank account shown
// to owners in the Pro upgrade payment popup, and which notification types
// should reach the admin (now actually enforced server-side by
// notifyAdmin, not just stored).
const ADMIN_NOTIFY_TOGGLES = [
  { key: 'notifyNewSignups', label: 'New signups (and re-signups after deletion)' },
  { key: 'notifyBoatRequests', label: 'Additional-boat requests' },
  { key: 'notifyNewBoats', label: 'New boats created' },
  { key: 'notifyProRequests', label: 'Pro upgrade requests (bank transfer)' },
  { key: 'notifyProPayments', label: 'Pro paid via Crypto/Swipe' },
];
function openAdminSettingsPopup(){
  closeAdminSettingsPopup();
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'admin-settings-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2300;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel admin-popup-panel" id="admin-settings-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:460px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px;">
        <h3 style="margin-bottom:2px;">Super Admin Settings</h3>
        <button type="button" class="btn btn-ghost" id="admin-settings-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <div id="admin-settings-popup-body"><div class="note">Loading\u2026</div></div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeAdminSettingsPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('admin-settings-popup-close-btn').addEventListener('click', closeAdminSettingsPopup);
  renderAdminSettingsPopupBody();
}
function closeAdminSettingsPopup(){
  const overlay = document.getElementById('admin-settings-popup-overlay');
  if(overlay) unlockBodyScroll();
  overlay?.remove();
}
async function renderAdminSettingsPopupBody(){
  const body = document.getElementById('admin-settings-popup-body');
  if(!body) return;
  let settings;
  try{
    const data = await adminFetch('/api/admin/settings');
    if(!data.ok) throw new Error(data.error || 'Could not load settings.');
    settings = data.settings;
  }catch(e){
    console.error('load admin settings failed', e);
    body.innerHTML = `<div class="note" style="border-color:var(--red);color:var(--ink-soft);">Could not load settings. Try again.</div>`;
    return;
  }
  if(!document.getElementById('admin-settings-popup-body')) return; // popup closed while loading

  body.innerHTML = `
    <div class="tag-label" style="margin-bottom:6px;font-size:calc(11.5px * var(--en-scale));color:var(--ink-soft);font-weight:500;">Login Credentials</div>
    <label style="margin-top:2px;">Username</label>
    <input type="text" id="as-username" value="${escapeHtml(settings.username || '')}">
    <label style="margin-top:6px;">New Password</label>
    <input type="password" id="as-password" placeholder="At least 6 characters">
    <p class="tag-meta" style="margin-top:4px;">Leave blank if you only want to change the username \u2014 but changing either one still requires typing a new password here (this is what the server checks against).</p>
    <button class="btn btn-primary" id="as-credentials-save-btn" style="width:100%;margin-top:8px;">Save Credentials</button>
    <div id="as-credentials-status" class="tag-meta" style="margin-top:6px;"></div>

    <div class="tag-label" style="margin:16px 0 6px;font-size:calc(11.5px * var(--en-scale));color:var(--ink-soft);font-weight:500;">Bank Accounts${PRO_ON ? ' (shown to owners in the Pro payment popup)' : ''}</div>
    <label>BML Account Name</label>
    <input type="text" id="as-bank-name" value="${escapeHtml(settings.bankAccountName || '')}">
    <label style="margin-top:6px;">BML Account Number</label>
    <input type="text" id="as-bank-number" value="${escapeHtml(settings.bankAccountNumber || '')}">
    <label style="margin-top:10px;">MIB Account Name</label>
    <input type="text" id="as-mib-name" value="${escapeHtml(settings.mibAccountName || '')}">
    <label style="margin-top:6px;">MIB Account Number</label>
    <input type="text" id="as-mib-number" value="${escapeHtml(settings.mibAccountNumber || '')}">
    <button class="btn btn-primary" id="as-bank-save-btn" style="width:100%;margin-top:8px;">Save Bank Accounts</button>
    <div id="as-bank-status" class="tag-meta" style="margin-top:6px;"></div>

    <div class="tag-label" style="margin:16px 0 6px;font-size:calc(11.5px * var(--en-scale));color:var(--ink-soft);font-weight:500;">Notify Me About</div>
    ${ADMIN_NOTIFY_TOGGLES.map(t => `
      <label ${!PRO_ON && /Pro/.test(t.key) ? 'hidden ' : ''}style="display:${!PRO_ON && /Pro/.test(t.key) ? 'none' : 'flex'};align-items:center;gap:8px;font-weight:400;margin-bottom:8px;">
        <input type="checkbox" id="as-notify-${t.key}" ${settings[t.key] ? 'checked' : ''} style="width:auto;">
        ${escapeHtml(t.label)}
      </label>
    `).join('')}
    <button class="btn btn-primary" id="as-notify-save-btn" style="width:100%;margin-top:4px;">Save Notification Preferences</button>
    <div id="as-notify-status" class="tag-meta" style="margin-top:6px;"></div>
  `;

  document.getElementById('as-credentials-save-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('as-credentials-status');
    const newUsername = document.getElementById('as-username').value.trim();
    const newPassword = document.getElementById('as-password').value;
    if(!newUsername){ statusEl.textContent = 'Username is required.'; return; }
    if(!newPassword || newPassword.length < 6){ statusEl.textContent = 'Type a new password (at least 6 characters) to save changes.'; return; }
    statusEl.textContent = 'Saving\u2026';
    try{
      const data = await adminFetch('/api/admin/settings/credentials', { method:'POST', body:{ newUsername, newPassword } });
      if(!data.ok) throw new Error(data.error || 'Could not save.');
      state.adminUsername = newUsername;
      statusEl.textContent = 'Saved.';
      document.getElementById('as-password').value = '';
    }catch(e){
      console.error(e);
      statusEl.textContent = 'Could not save. Try again.';
    }
  });

  document.getElementById('as-bank-save-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('as-bank-status');
    const bankAccountName = document.getElementById('as-bank-name').value.trim();
    const bankAccountNumber = document.getElementById('as-bank-number').value.trim();
    const mibAccountName = document.getElementById('as-mib-name').value.trim();
    const mibAccountNumber = document.getElementById('as-mib-number').value.trim();
    statusEl.textContent = 'Saving\u2026';
    try{
      const data = await adminFetch('/api/admin/settings/bank', { method:'POST', body:{ bankAccountName, bankAccountNumber, mibAccountName, mibAccountNumber } });
      if(!data.ok) throw new Error(data.error || 'Could not save.');
      statusEl.textContent = 'Saved.';
    }catch(e){
      console.error(e);
      statusEl.textContent = 'Could not save. Try again.';
    }
  });

  document.getElementById('as-notify-save-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('as-notify-status');
    const body = {};
    ADMIN_NOTIFY_TOGGLES.forEach(t => { body[t.key] = document.getElementById(`as-notify-${t.key}`).checked; });
    statusEl.textContent = 'Saving\u2026';
    try{
      const data = await adminFetch('/api/admin/settings/notifications', { method:'POST', body });
      if(!data.ok) throw new Error(data.error || 'Could not save.');
      statusEl.textContent = 'Saved.';
    }catch(e){
      console.error(e);
      statusEl.textContent = 'Could not save. Try again.';
    }
  });
}

function renderAdminDashboard(){
  const area = document.getElementById('gate-area');
  if(state.adminNotifications === null || state.adminNotifications === undefined){
    state.adminNotifications = [];
    loadAdminNotifications().then(() => { if(document.getElementById('admin-body')) renderAdminDashboard(); });
  }
  area.innerHTML = `
    <div style="max-width:720px;margin:0 auto;padding:20px 16px 60px;">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
          <h2 style="margin:0;">Super Admin</h2>
          <div style="display:flex;gap:8px;">
            <button type="button" id="admin-menu-btn" title="Menu" style="background:none;border:none;width:38px;height:38px;border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;-webkit-appearance:none;appearance:none;-webkit-tap-highlight-color:transparent;outline:none;padding:0;">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="var(--navy-deep)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>
            </button>
          </div>
        </div>
        <div class="sub-tabs">
          <button class="${state.adminTab==='organizations'?'active':''}" data-admintab="organizations">${t("Owners & Boats")}</button>
          <button class="${state.adminTab==='requests'?'active':''}" data-admintab="requests">${t("Boat Requests")}</button>
          <button class="${state.adminTab==='blocked'?'active':''}" data-admintab="blocked">${t("Blocked Users")}</button>
          ${PRO_ON ? `<button class="${state.adminTab==='proRequests'?'active':''}" data-admintab="proRequests">Pro Requests${(state.adminProRequests||[]).length ? ` (${(state.adminProRequests||[]).length})` : ''}</button>
          <button class="${state.adminTab==='proPayments'?'active':''}" data-admintab="proPayments">Paid via Crypto/Swipe${(state.adminProPayments||[]).length ? ` (${(state.adminProPayments||[]).length})` : ''}</button>` : ''}
          <button class="${state.adminTab==='notifications'?'active':''}" data-admintab="notifications">Notifications${(state.adminNotifications||[]).filter(n=>!n.read).length ? ` (${(state.adminNotifications||[]).filter(n=>!n.read).length})` : ''}</button>
        </div>
        ${state.adminTab !== 'notifications' ? `
        <div style="margin-top:10px;">
          <input type="text" id="admin-search-input" placeholder="${escapeHtml(ADMIN_SEARCH_PLACEHOLDERS[state.adminTab] || 'Search\u2026')}" value="${escapeHtml(state.adminSearchQuery || '')}" style="width:100%;">
        </div>
        ` : ''}
        <div id="admin-body" style="margin-top:16px;">Loading\u2026</div>
      </div>
    </div>
  `;
  document.getElementById('admin-menu-btn').addEventListener('click', (e) => {
    openAdminMenu(e.currentTarget);
  });
  area.querySelectorAll('[data-admintab]').forEach(b => b.addEventListener('click', () => {
    state.adminTab = b.dataset.admintab;
    state.adminOrgDetailId = null;
    state.adminSearchQuery = '';
    renderAdminDashboard();
  }));
  document.getElementById('admin-search-input')?.addEventListener('input', (e) => {
    state.adminSearchQuery = e.target.value;
    renderAdminTabBody();
  });

  renderAdminTabBody();
}

// Simple case-insensitive "does this text contain the query" filter shared
// by every admin tab's search box below.
function adminMatchesSearch(query, ...fields){
  const q = (query || '').trim().toLowerCase();
  if(!q) return true;
  return fields.some(f => String(f || '').toLowerCase().includes(q));
}
const ADMIN_SEARCH_PLACEHOLDERS = {
  organizations: 'Search by company, owner, or mobile\u2026',
  requests: 'Search by boat name or owner\u2026',
  blocked: 'Search by name or mobile number\u2026',
  proRequests: 'Search by boat name or owner\u2026',
  proPayments: 'Search by boat name or owner\u2026',
};

function renderAdminTabBody(){
  const body = document.getElementById('admin-body');
  if(!body) return;

  if(state.adminTab === 'organizations'){
    (async () => {
      if(state.adminOrgs === null) await loadAdminOrgs();
      if(!document.getElementById('admin-body')) return; // tab changed while loading
      const orgs = (state.adminOrgs || []).filter(o => adminMatchesSearch(
        state.adminSearchQuery, o.boat_name, o.owner_name, o.mobile, o.contact_number,
        ...(o.boats||[]).map(b => `${b.name} ${b.contact_number||''}`)
      ));

      // Compact list -- tap an organization to open its details in a
      // popup (contact info, authenticator secret, Pro status, boats,
      // suspend/delete), rather than swapping this list out in place.
      // Split into Pro / Free sections so the admin can see at a glance
      // which organizations are actually paying, rather than scanning a
      // single mixed list for the Pro badge on each card.
      const isCurrentlyPro = (o) => o.is_pro && (!o.pro_expires_at || new Date(o.pro_expires_at).getTime() > Date.now());
      const orgCardHtml = (o) => `
        <button type="button" class="settings-block" data-open-org="${escapeHtml(o.id)}" style="display:block;width:100%;text-align:left;cursor:pointer;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
            <div>
              <h3 style="margin-bottom:4px;">${escapeHtml(o.boat_name)} \u2192</h3>
              <p class="sub" style="margin-bottom:8px;">${escapeHtml([o.owner_name, o.mobile].filter(Boolean).join(', '))}</p>
            </div>
            <span class="status-pill ${o.status==='suspended'?'status-in_transit':'status-delivered'}">${escapeHtml(o.status)}</span>
          </div>
          ${o.priorDeletion ? `<div class="status-pill" style="background:var(--amber);color:#3a2600;margin-bottom:8px;display:inline-block;">\u26a0 Previously deleted \u2014 tap for details</div>` : ''}
          ${PRO_ON && isCurrentlyPro(o) ? `<div class="status-pill status-delivered" style="margin-bottom:8px;display:inline-block;">Pro until ${escapeHtml(fmtDMY((o.pro_expires_at||'').slice(0,10)))}</div>` : ''}
          <div class="tag-label" style="font-size:calc(11.5px * var(--en-scale));color:var(--ink-soft);font-weight:500;margin-bottom:4px;">Boats (${(o.boats||[]).length})</div>
          ${(o.boats||[]).length ? (o.boats||[]).map(b => `<div class="tag-meta" style="margin-bottom:2px;">\u2022 ${escapeHtml(b.name)}${b.is_primary?' (primary)':''} \u2014 ${escapeHtml(b.status)}</div>`).join('') : '<div class="tag-meta">${t("No boats yet.")}</div>'}
        </button>
      `;
      const sectionHtml = (label, list) => list.length ? `
        <div class="tag-label" style="font-size:calc(12px * var(--en-scale));color:var(--ink-soft);font-weight:500;margin:14px 0 6px;">${escapeHtml(label)} (${list.length})</div>
        ${list.map(orgCardHtml).join('')}
      ` : '';

      if(orgs.length === 0){
        body.innerHTML = `<div class="empty">${t("No organizations yet. This phase only manages data — owner self-signup comes in a later phase.")}</div>`;
      } else {
        const proOrgs = orgs.filter(isCurrentlyPro);
        const freeOrgs = orgs.filter(o => !isCurrentlyPro(o));
        body.innerHTML = PRO_ON ? sectionHtml('Pro', proOrgs) + sectionHtml('Free', freeOrgs) : orgs.map(orgCardHtml).join('');
      }

      body.querySelectorAll('[data-open-org]').forEach(btn => btn.addEventListener('click', () => {
        openAdminOrgPopup(btn.dataset.openOrg);
      }));
    })();
  } else if(state.adminTab === 'proRequests'){
    (async () => {
      if(state.adminProRequests === null) await loadAdminProRequests();
      if(!document.getElementById('admin-body')) return;
      const reqs = (state.adminProRequests || []).filter(r => adminMatchesSearch(state.adminSearchQuery, r.ownerName, r.orgBoatName, r.boatName));
      body.innerHTML = reqs.length === 0 ? `<div class="empty">No pending Pro requests.</div>` : reqs.map(r => `
        <div class="settings-block">
          <h3 style="margin-bottom:4px;">${escapeHtml(r.ownerName)} \u2014 ${escapeHtml(r.orgBoatName)}</h3>
          <p class="sub" style="margin-bottom:8px;">Requested from boat: ${escapeHtml(r.boatName)}${r.requestedAt ? ` \u00b7 ${fmtDate(r.requestedAt)}` : ''}</p>
          ${r.screenshot ? `<img src="${escapeHtml(r.screenshot)}" style="max-width:100%;border-radius:8px;border:1px solid var(--line);margin-bottom:10px;">` : `<p class="sub" style="margin-bottom:10px;">No transfer slip attached.</p>`}
          <button class="btn btn-primary" style="width:100%;" data-pro-req-grant="${escapeHtml(r.organizationId)}" ${state.adminBusyId===r.organizationId?'disabled':''}>Grant Pro (30 days)</button>
        </div>
      `).join('');
      body.querySelectorAll('[data-pro-req-grant]').forEach(btn => btn.addEventListener('click', async () => {
        const orgId = btn.dataset.proReqGrant;
        confirmAdminAction('Grant Pro for this organization (30 days) \u2014 shared by every boat, owner, manager, and staff under it, and this clears the request', async () => {
          state.adminBusyId = orgId; renderAdminDashboard();
          try{ await adminApproveProForOrganization(orgId); }
          catch(e){ console.error(e); }
          state.adminBusyId = null; state.adminOrgs = null; state.adminProRequests = null;
          renderAdminDashboard();
        });
      }));
    })();
  } else if(state.adminTab === 'proPayments'){
    (async () => {
      if(state.adminProPayments === null) await loadAdminProPayments();
      if(!document.getElementById('admin-body')) return;
      const pays = (state.adminProPayments || []).filter(p => adminMatchesSearch(state.adminSearchQuery, p.owner_name, p.org_boat_name, p.boat_name));
      body.innerHTML = pays.length === 0 ? `<div class="empty">No card/Swipe payments yet.</div>` : pays.map(p => `
        <button type="button" class="settings-block" data-pro-payment-org="${escapeHtml(p.organization_id)}" style="display:block;width:100%;text-align:left;cursor:pointer;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
            <div>
              <h3 style="margin-bottom:4px;">${escapeHtml(p.owner_name)} \u2014 ${escapeHtml(p.org_boat_name)}</h3>
              <p class="sub" style="margin-bottom:2px;">Paid from boat: ${escapeHtml(p.boat_name)}</p>
              <p class="tag-meta">${p.completed_at ? fmtDate(p.completed_at) : ''}${p.provider === 'redotpay' ? ' \u2014 via Crypto (RedotPay)' : ' \u2014 via Swipe'}</p>
            </div>
            <span class="status-pill status-delivered">${escapeHtml(p.currency)} ${escapeHtml(String(p.amount))}</span>
          </div>
        </button>
      `).join('');
      body.querySelectorAll('[data-pro-payment-org]').forEach(btn => btn.addEventListener('click', async () => {
        const orgId = btn.dataset.proPaymentOrg;
        if(state.adminOrgs === null) await loadAdminOrgs();
        openAdminOrgPopup(orgId);
      }));
    })();
  } else if(state.adminTab === 'blocked'){
    (async () => {
      if(state.adminBlockedNumbers === null) await loadAdminBlockedNumbers();
      if(!document.getElementById('admin-body')) return;
      const groups = (state.adminBlockedNumbers || []).filter(g => adminMatchesSearch(
        state.adminSearchQuery, g.boatName, g.ownerName, ...(g.numbers||[]).map(n => n.mobile)
      ));
      body.innerHTML = `<p class="sub" style="margin-bottom:10px;">${t("Every number tied to a suspended or deleted account, grouped by the name they signed up with. Tap one to see all of its boats' numbers.")}</p>` + (groups.length === 0 ? `<div class="empty">${t("No blocked users yet.")}</div>` : groups.map(g => {
        const activeCount = (g.numbers||[]).filter(n => n.status === 'blocked').length;
        return `
        <button type="button" class="settings-block" data-blocked-boat="${escapeHtml(g.boatName)}" data-blocked-owner="${escapeHtml(g.ownerName)}" style="display:block;width:100%;text-align:left;cursor:pointer;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
            <div>
              <h3 style="margin-bottom:4px;">${escapeHtml(g.boatName)} \u2192</h3>
              <p class="sub" style="margin-bottom:4px;">${escapeHtml(g.ownerName)}</p>
            </div>
            <span class="status-pill ${g.orgStatus==='suspended'?'status-in_transit':(g.orgStatus==='deleted'?'status-pending':'status-delivered')}">${escapeHtml(g.orgStatus || 'deleted')}</span>
          </div>
          <div class="tag-meta">${activeCount} ${t("number(s) currently blocked")}${g.dueAmount ? ` \u00b7 ${t("Due")}: ${escapeHtml(g.dueCurrency||'MVR')} ${escapeHtml(String(g.dueAmount))}` : ''}</div>
        </button>
      `; }).join(''));
      body.querySelectorAll('[data-blocked-boat]').forEach(btn => btn.addEventListener('click', () => {
        openBlockedGroupPopup(btn.dataset.blockedBoat, btn.dataset.blockedOwner);
      }));
    })();
  } else if(state.adminTab === 'requests'){
    (async () => {
      if(state.adminRequests === null) await loadAdminRequests();
      if(!document.getElementById('admin-body')) return;
      const reqs = (state.adminRequests || []).filter(r => adminMatchesSearch(state.adminSearchQuery, r.requested_boat_name, r.owner_name, r.org_boat_name));
      // A notification tap can land here wanting one specific request
      // called out (see navigateToNotification) -- give that card's
      // wrapper a data-hook and a highlight ring so it's obvious which one
      // to look at, instead of dropping the admin into an unmarked list.
      const highlightId = state.adminHighlightRequestId || null;
      body.innerHTML = reqs.length === 0 ? `<div class="empty">${t("No boat requests yet.")}</div>` : reqs.map(r => `
        <div class="settings-block" data-request-card="${escapeHtml(r.id)}" ${r.id === highlightId ? 'style="border-color:var(--teal);box-shadow:0 0 0 2px var(--teal);"' : ''}>
          <div style="display:flex;justify-content:space-between;align-items:flex-start;">
            <div>
              <h3 style="margin-bottom:4px;">${escapeHtml(r.requested_boat_name)}</h3>
              <p class="sub" style="margin-bottom:8px;">For ${escapeHtml(r.owner_name)} (${escapeHtml(r.org_boat_name)}) \u00b7 ${fmtDate(r.created_at)}</p>
            </div>
            <span class="status-pill ${r.status==='approved'?'status-delivered':r.status==='rejected'?'status-in_transit':''}">${escapeHtml(r.status)}</span>
          </div>
          ${r.payment_screenshot ? `<img src="${escapeHtml(r.payment_screenshot)}" style="max-width:100%;border-radius:8px;border:1px solid var(--line);margin-bottom:10px;">` : `<p class="sub" style="margin-bottom:10px;">${t("No payment screenshot attached.")}</p>`}
          ${r.status === 'pending' ? `
            <div style="display:flex;gap:8px;">
              <button class="btn btn-primary" data-approve="${escapeHtml(r.id)}" ${state.adminBusyId===r.id?'disabled':''}>${t("Approve")}</button>
              <button class="btn btn-danger" data-reject="${escapeHtml(r.id)}" ${state.adminBusyId===r.id?'disabled':''}>${t("Reject")}</button>
            </div>
          ` : r.admin_note ? `<p class="sub">Note: ${escapeHtml(r.admin_note)}</p>` : ''}
        </div>
      `).join('');
      if(highlightId){
        // One-shot -- clears itself so the ring doesn't linger through
        // later re-renders of this tab (approve/reject, tab revisits, etc).
        state.adminHighlightRequestId = null;
        document.querySelector(`[data-request-card="${highlightId}"]`)?.scrollIntoView({ behavior:'smooth', block:'center' });
      }
      body.querySelectorAll('[data-approve]').forEach(b => b.addEventListener('click', async () => {
        const id = b.dataset.approve;
        const reqRow = (state.adminRequests||[]).find(r => r.id === id);
        if(reqRow && reqRow.payment_screenshot){
          const proceed = await themedConfirm('Approving will download the payment screenshot to this device, then permanently delete it from the database. Continue?');
          if(!proceed) return;
        }
        state.adminBusyId = id; renderAdminDashboard();
        try{
          const data = await adminFetch(`/api/admin/boat-requests/${id}/approve`, { method:'POST' });
          if(data && data.paymentScreenshot){
            downloadDataUrl(data.paymentScreenshot, `payment-slip-${(data.requestedBoatName||'boat').replace(/[^a-z0-9]+/gi,'-')}.jpg`);
          }
        }
        catch(e){ console.error(e); }
        state.adminBusyId = null; state.adminRequests = null; state.adminOrgs = null;
        renderAdminDashboard();
      }));
      body.querySelectorAll('[data-reject]').forEach(b => b.addEventListener('click', async () => {
        const note = prompt('Reason for rejecting (optional):') || '';
        state.adminBusyId = b.dataset.reject; renderAdminDashboard();
        try{ await adminFetch(`/api/admin/boat-requests/${b.dataset.reject}/reject`, { method:'POST', body:{ note } }); }
        catch(e){ console.error(e); }
        state.adminBusyId = null; state.adminRequests = null;
        renderAdminDashboard();
      }));
    })();
  } else if(state.adminTab === 'notifications'){
    (async () => {
      if(state.adminNotifications === null || state.adminNotifications === undefined) await loadAdminNotifications();
      if(state.adminPushSubscribed === null || state.adminPushSubscribed === undefined) state.adminPushSubscribed = await checkAdminPushSubscribed();
      if(!document.getElementById('admin-body')) return;
      const notes = state.adminNotifications || [];
      const unreadCount = notes.filter(n => !n.read).length;
      const typeLabels = { new_signup: 'New Signup', new_boat: 'New Boat', pending_request: 'Pending Request', resignup_after_deletion: '\u26a0 Re-signup After Deletion', pro_request: 'Pro Upgrade Requested', speedboat_interest: 'Speedboat Interest', sales_request: 'Ticket Sales To Allow', pro_paid_via_swipe: '\u2705 Paid via Swipe', pro_paid_via_redotpay: '\u2705 Paid via Crypto (RedotPay)' };
      body.innerHTML = `
        <button type="button" class="btn btn-ghost" id="admin-enable-push-btn" style="width:100%;margin-bottom:12px;">${state.adminPushSubscribed ? t('\u2713 Push Notifications Enabled \u2014 tap to disable') : t('\ud83d\udd14 Enable Push Notifications on This Device')}</button>
        ${unreadCount ? `<button type="button" class="btn btn-ghost" id="admin-notif-mark-all-btn" style="width:100%;margin-bottom:12px;">Mark all ${unreadCount} as read</button>` : ''}
        ${notes.length === 0 ? `<div class="empty">${t("No notifications yet.")}</div>` : notes.map(n => `
          <button type="button" class="settings-block" data-notif-id="${escapeHtml(n.id)}" style="display:block;width:100%;text-align:left;cursor:pointer;${n.read ? 'opacity:0.6;' : 'border-color:var(--teal);'}">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
              <span class="tag-label" style="font-size:calc(11.5px * var(--en-scale));color:${n.type==='resignup_after_deletion' ? 'var(--red)' : 'var(--ink-soft)'};font-weight:500;">${escapeHtml(typeLabels[n.type] || n.type)}</span>
              ${!n.read ? `<span class="status-pill" style="background:var(--teal);color:#fff;">New</span>` : ''}
            </div>
            <p class="sub" style="margin-top:4px;margin-bottom:2px;">${escapeHtml(n.message)}</p>
            <div class="tag-meta">${escapeHtml(String(n.created_at).slice(0,16).replace('T',' '))}</div>
          </button>
        `).join('')}
      `;
      document.getElementById('admin-enable-push-btn').addEventListener('click', async () => {
        const btn = document.getElementById('admin-enable-push-btn');
        btn.disabled = true;
        if(state.adminPushSubscribed){
          btn.textContent = t('Disabling\u2026');
          const ok = await unsubscribeAdminFromPush();
          state.adminPushSubscribed = ok ? false : state.adminPushSubscribed;
        } else {
          btn.textContent = t('Enabling\u2026');
          const ok = await subscribeAdminToPush();
          state.adminPushSubscribed = ok ? true : state.adminPushSubscribed;
        }
        btn.disabled = false;
        btn.textContent = state.adminPushSubscribed ? t('\u2713 Push Notifications Enabled \u2014 tap to disable') : t('\ud83d\udd14 Enable Push Notifications on This Device');
      });
      document.getElementById('admin-notif-mark-all-btn')?.addEventListener('click', async () => {
        state.adminNotifications.forEach(n => n.read = true);
        renderAdminDashboard();
        try{ await adminFetch('/api/admin/notifications/read-all', { method:'POST' }); }catch(e){ console.error(e); }
      });
      body.querySelectorAll('[data-notif-id]').forEach(btn => btn.addEventListener('click', async () => {
        const n = state.adminNotifications.find(x => x.id === btn.dataset.notifId);
        if(!n) return;
        // Tapping a notification always takes you to what it's about, read
        // or not -- marking it read shouldn't be the only thing tapping
        // does, and it was previously a dead end once a notification had
        // already been read.
        const wasUnread = !n.read;
        n.read = true;
        navigateToNotification(n);
        if(wasUnread){
          try{ await adminFetch(`/api/admin/notifications/${btn.dataset.notifId}/read`, { method:'POST' }); }catch(e){ console.error(e); }
        }
      }));
    })();
  }
}

/* ---------------- Owner signup / org login (Phase 2) ---------------- */
// Reads the owner's account and boats again. False if it couldn't.
async function loadOrg(){
  try{
    const data = await withRetries(signal => api('/api/org/me', { signal }));
    state.orgData = data.organization; state.orgBoats = data.boats || []; state.orgBoats.forEach(b => window.rememberBoat?.({ ...b, ownerType: data.organization.ownerType }));
    return true;
  }catch(e){ console.error('loadOrg failed', e); return false; }
}
function renderOrgArea(){
  hideNormalShell();
  if(state.suspended){ showSuspendedAccount(state.suspended); signOut('owner'); state.suspended = null; state.orgScreen = 'login'; }
  if(state.orgAuthed && !state.orgData){
    // Signed in from an earlier visit: the boats still have to be loaded.
    const area = document.getElementById('gate-area');
    area.innerHTML = `<div class="empty" style="padding:48px 20px;">${t('Loading\u2026')}</div>`;
    loadOrg().then(ok => {
      if(state.entryMode !== 'org' || !state.orgAuthed) return;
      if(ok){ renderOrgArea(); return; }
      area.innerHTML = `<div class="empty" style="padding:48px 20px;">${t('Could not load. Check your connection and try again.')}<br><button type="button" class="btn btn-primary" id="org-retry-btn" style="margin-top:16px;">${t('Try again')}</button></div>`;
      document.getElementById('org-retry-btn').addEventListener('click', renderOrgArea);
    });
    return;
  }
  document.body.classList.toggle('plan-choice-screen', !!(state.orgAuthed && state.showPlanChoice));
  if(state.orgAuthed){
    if(state.showPlanChoice){ renderChoosePlanScreen(); return; }
    // Right after signing up the boat list stays: it shows the secret once.
    if(!state.orgSignupTotpSecret && !state.boatRequestOpen && openOwnerHome()) return;
    if(!(state.orgBoats || []).length) renderFirstBoat(); else renderOrgDashboard();
    return;
  }
  if(state.orgScreen === 'signup') renderSignupForm();
  else renderOrgLogin();
}

// Shown exactly once, right after a brand-new signup completes and before
// the org dashboard -- lets the owner see the Free vs Pro tiers side by
// side and either continue on Free (no action needed, the account is
// already created that way) or go straight into the existing Upgrade to
// Pro payment flow. Never shown again after this first pass (see the
// choose-plan-free-btn/choose-plan-pro-btn handlers below, both of which
// clear state.showPlanChoice), and never shown at all for org logins --
// only immediately after POST /api/signup succeeds sets this flag.
//
// The dark navy hero strip reuses the exact sailing-boat/wave motif from
// the very first screen a new owner sees (renderLandingPage) -- this is
// the other "first moment" in the same signup journey, so bringing that
// same visual back here ties the two together rather than introducing a
// new decoration. Below it, feature rows use a small filled check badge
// (teal for Free, amber for Pro) instead of plain bullets, so "included"
// is something you see, not just read.
function planCheckIcon(colorVar){
  return `
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none">
      <circle cx="10" cy="10" r="10" fill="${colorVar}"/>
      <path d="M6 10.2l2.5 2.5L14 7.2" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `;
}
// The Pro tier's feature list, shared between the Choose-a-Plan screen
// (renderChoosePlanScreen) and the Upgrade to Pro popup (openUpgradeToProPopup)
// so both places advertise exactly the same thing and only need updating once.
const PRO_PLAN_FEATURES = [
  'Add and manage up to 15 boats',
  'Make unlimited shipments',
  'Add up to 10 staff per boat',
  'Add up to 2 managers per boat',
];
function proFeatures(){ return state.orgData && state.orgData.ownerType === 'speedboat' ? PRO_PLAN_FEATURES.filter(p => p !== 'Make unlimited shipments') : PRO_PLAN_FEATURES; }
// Builds one plan tier card -- used both side-by-side (Free + Pro) on the
// Choose-a-Plan screen, and standalone (Pro only, no button) as the visual
// header of the Upgrade to Pro popup, so the "this is what Pro gets you"
// card looks identical everywhere it's shown in the app.
function planCard(opts){
  return `
    <div class="plan-card${opts.highlight ? ' pro' : ''}">
      ${opts.highlight ? `<div class="plan-ribbon">${t('Most Popular')}</div>` : ''}
      <div class="plan-tier-icon ${opts.highlight ? 'pro' : 'free'}">
        <svg viewBox="0 0 24 24" fill="none" stroke="${opts.highlight ? 'var(--amber)' : 'var(--teal)'}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[opts.icon]}</svg>
      </div>
      <div class="plan-tier-name">${escapeHtml(opts.title)}</div>
      <div class="plan-tier-price">${opts.priceHtml}</div>
      <div class="plan-check-list">
        ${opts.points.map(p => `<div class="plan-check-row">${planCheckIcon(opts.highlight ? 'var(--amber)' : 'var(--teal)')}<span>${escapeHtml(p)}</span></div>`).join('')}
      </div>
      ${opts.btnId ? `<button class="btn ${opts.highlight ? 'btn-amber' : 'btn-ghost'}" id="${opts.btnId}" style="width:100%;">${escapeHtml(opts.btnLabel)}</button>` : ''}
    </div>
  `;
}
function renderChoosePlanScreen(){
  const area = document.getElementById('gate-area');
  // Once a bank-transfer request has actually been submitted, picking
  // "Pro" again would just reopen the same payment popup with nothing
  // new to do -- there's nothing left to submit until the Super Admin
  // confirms it. The Pro card's button reflects that: it becomes
  // "Continue with Free Version" so the person isn't stuck on this
  // screen waiting -- they can go use the app under Free right away
  // (see the pro-card click handler below) while the request sits
  // pending in the background. See renderUpgradeToProRequestArea(), the
  // moment this flips to true, and showToast() there, which is what
  // brings them back to this (re-rendered) screen right after
  // submitting.
  const proPending = !!(state.settings && state.settings.proRequestPending);
  area.innerHTML = `
    <div style="max-width:680px;margin:0 auto;padding:20px 16px 60px;">
      <div class="panel plan-panel">
        <div class="plan-hero">
          <div class="plan-hero-waves"></div>
          <svg class="plan-hero-boat" viewBox="50 130 425 235" fill="currentColor"><path d="M222 212V160Q222 144 238 144H290Q304 144 315 154L380 212ZM78 232H148A28 28 0 0 0 204 232H450Q467 232 458 247Q418 316 354 342Q341 347 327 347H204A28 28 0 0 0 148 347H126Q107 347 100 329L63 251Q56 232 78 232Z"/></svg>
        </div>
        <div class="plan-body">
          <div class="plan-heading">${t('Choose a Plan')}</div>
          <p class="sub">${t('You can upgrade to Pro anytime later from Settings.')}</p>
          <div class="plan-cards">
            ${planCard({
              title: t('Free'), priceHtml: t('Free'), icon: 'box', highlight: false,
              points: [
                t('1 boat'),
                state.orgData && state.orgData.ownerType === 'speedboat' ? t('Sell as many tickets as you like') : t('Up to 500 shipments total'),
                t('Up to 2 staff'),
                t('No managers'),
              ],
              btnId: 'choose-plan-free-btn', btnLabel: t('Continue with Free'),
            })}
            ${planCard({
              title: t('Pro'), priceHtml: `<strong>MVR 500</strong> / ${t('mo')}`, icon: 'crown', highlight: true,
              points: proFeatures().map(p => t(p)),
              btnId: 'choose-plan-pro-btn', btnLabel: proPending ? t('Continue with Free Version') : t('Continue with Pro'),
            })}
          </div>
        </div>
      </div>
    </div>
  `;
  // The next screen opens with the one-time authenticator secret, so it has
  // to start at the top rather than keep this screen's scroll position.
  const continueFree = () => {
    state.showPlanChoice = false;
    renderOrgArea();
    area.scrollTop = 0;
    window.scrollTo(0, 0);
  };
  document.getElementById('choose-plan-free-btn').addEventListener('click', continueFree);
  document.getElementById('choose-plan-pro-btn').addEventListener('click', () => {
    if(proPending){
      // Already requested and waiting on the Super Admin -- same "go use
      // the app" action as the Free card, just reached via the Pro card
      // since that's the one they actually picked.
      continueFree();
      return;
    }
    // Deliberately doesn't set state.showPlanChoice = false or call
    // renderOrgArea() here (unlike the Free button above) -- this screen
    // stays put underneath the popup, so if they submit a request the
    // Pro card above is right there to re-render with its new label
    // rather than needing to be reconstructed from scratch.
    openUpgradeToProPopup();
  });
}

function orgBackToStart(){
  state.entryMode = 'customer'; state.role = null;
  location.hash = '';
  handleHash();
}

// The first question of sign-up. It decides which half of the app the
// account opens with, so it comes before any typing.
const OWNER_TYPES = [
  { id:'speedboat', icon:'speed', name:'Speedboats', hint:'Passengers, seats and tickets' },
  { id:'cargo', icon:'cargo', name:'Cargo boats', hint:'Cargo, loading and delivery' },
  { id:'both', icon:'trip', name:'Both', hint:'Speedboats and cargo boats' },
];
function renderOwnerTypeQuestion(){
  const area = document.getElementById('gate-area');
  area.innerHTML = `
    <div class="sf-welcome">
      <h2>${t('What do you own?')}</h2>
      <p>${t('We set the app up for your boats.')}</p>
      ${OWNER_TYPES.map(o => `<button type="button" class="sf-choice" data-owns="${escapeHtml(o.id)}"><span class="ic">${uiIcon(o.icon)}</span><span><b>${t(o.name)}</b><small>${t(o.hint)}</small></span></button>`).join('')}
      <button type="button" class="btn btn-ghost" id="owns-login-btn" style="width:100%;margin-top:6px;">${t('Already registered? Log in')}</button>
      <button type="button" class="btn btn-ghost" id="owns-back-btn" style="width:100%;border-color:transparent;">${t('Back')}</button>
    </div>`;
  area.querySelectorAll('[data-owns]').forEach(b => b.addEventListener('click', () => { state.signupOwns = b.dataset.owns; renderOrgArea(); area.scrollTop = 0; window.scrollTo(0, 0); }));
  document.getElementById('owns-login-btn').addEventListener('click', () => { state.orgScreen = 'login'; state.orgError = ''; renderOrgArea(); });
  document.getElementById('owns-back-btn').addEventListener('click', orgBackToStart);
}
function renderSignupForm(){
  if(!state.signupOwns){ renderOwnerTypeQuestion(); return; }
  const area = document.getElementById('gate-area');
  area.innerHTML = `
    <div style="max-width:520px;margin:0 auto;padding:20px 16px 60px;">
      <div class="panel">
        <h2>${t("Register your company")}</h2>
        <p class="sub">${t("All your boats go under one company. You add them next.")}</p>

        <label for="su-company">${t("Company name *")}</label>
        <input type="text" id="su-company" maxlength="80" placeholder="${t("e.g. GreenLine Maldives")}" autocomplete="off">
        <label for="su-owner-name">${t("Owner name *")}</label>
        <input type="text" id="su-owner-name" placeholder="e.g. Ahmed Bassam" autocomplete="off">
        <label for="su-mobile">${t("Owner's personal mobile number *")}</label>
        <input type="tel" id="su-mobile" autocomplete="off">

        <button type="button" class="btn-link" id="su-extras-btn">${t("More details (optional)")}</button>
        <div id="su-extras-summary" class="tag-meta" style="margin:0 0 14px;"></div>

        <label style="margin-top:6px;">Set your PIN *</label>
        <input type="password" id="su-passkey" placeholder="${t("At least 6 characters")}" autocomplete="new-password">
        <p class="sub" style="margin-top:-10px;">${t("You'll log in later with your mobile number as your username and this PIN.")}</p>

        <div class="pin-error" id="su-error">${escapeHtml(state.orgError || '')}</div>
        <button class="btn btn-primary" id="su-submit-btn" style="width:100%;margin:10px 0;">${t("Sign Up")}</button>
        <button class="btn btn-ghost" id="su-login-instead-btn" style="width:100%;margin-bottom:8px;">${t("Already registered? Log in")}</button>
        <button class="btn btn-ghost" id="su-back-btn" style="width:100%;border-color:transparent;">${t("Back")}</button>
      </div>
    </div>
  `;
  document.getElementById('su-extras-btn').addEventListener('click', openSignupExtrasPopup);
  renderSuExtrasSummary();
  wireMobileValidation('su-mobile');
  document.getElementById('su-submit-btn').addEventListener('click', submitSignup);
  document.getElementById('su-login-instead-btn').addEventListener('click', () => { state.orgScreen = 'login'; state.orgError=''; renderOrgArea(); });
  document.getElementById('su-back-btn').addEventListener('click', () => { state.signupOwns = null; state.orgError = ''; renderOrgArea(); });
}

// Additional Setup Information -- optional signup fields (boat contact,
// gmail, bank details, routes, tracking/viber links, social links) live
// in their own popup rather than an inline expand/collapse section.
// Values persist in state.signupExtras (not the DOM) across opening and
// closing the popup, since the inputs themselves are torn down when it
// closes; submitSignup() reads from state.signupExtras rather than the
// DOM for these fields.
function defaultSignupExtras(){
  return { contactNumber:'', gmail:'', bankAccountName:'', bankAccountNumber:'', routes:'', trackingLink:'', viberLink:'', whatsappLink:'', socialLinks:'' };
}
function renderSuExtrasSummary(){
  const el = document.getElementById('su-extras-summary');
  if(!el) return;
  const x = state.signupExtras || {};
  const filledCount = Object.values(x).filter(v => (v || '').trim()).length;
  el.textContent = filledCount ? `${t('Added')}: ${filledCount} ${t('field(s)')}` : t('Nothing added yet \u2014 all optional, can be filled in later from Settings.');
}
function openSignupExtrasPopup(){
  closeSignupExtrasPopup();
  lockBodyScroll();
  const x = state.signupExtras || defaultSignupExtras();
  const overlay = document.createElement('div');
  overlay.id = 'signup-extras-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2300;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="panel" id="signup-extras-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:460px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px;">
        <h3 style="margin-bottom:2px;">${t("Additional Setup Information")}</h3>
        <button type="button" class="btn btn-ghost" id="signup-extras-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <p class="sub" style="margin-bottom:10px;">${t("All optional \u2014 you can add or change any of this later from Settings.")}</p>

      <label>${t("Company number for customers (optional)")}</label>
      <input type="tel" id="su-contact" placeholder="${t("e.g. 7777777 / 9999999")}" autocomplete="off" value="${escapeHtml(x.contactNumber)}">
      <p class="sub" style="margin-top:-10px;">${t("Leave it blank to use your own mobile number. A boat can also have its own number later.")}</p>

      <label style="margin-top:6px;">${t("Email address (optional, for future PIN reset)")}</label>
      <input type="email" id="su-gmail" autocomplete="off" value="${escapeHtml(x.gmail)}">

      <label style="margin-top:6px;">Bank account name (optional)</label>
      <input type="text" id="su-bank-name" autocomplete="off" value="${escapeHtml(x.bankAccountName)}">
      <label>${t("Bank account number (optional)")}</label>
      <input type="text" id="su-bank-number" autocomplete="off" value="${escapeHtml(x.bankAccountNumber)}">

      <label style="margin-top:6px;">Routes (one per line, optional)</label>
      <textarea id="su-routes" rows="2" placeholder="${t("e.g. Male' → Maalhos, Himandhoo, Feridhoo")}">${escapeHtml(x.routes)}</textarea>

      <label>${t("Tracking link (optional)")}</label>
      <input type="text" id="su-tracking" placeholder="${t("e.g. https://m.followme.mv/public/...")}" autocomplete="off" value="${escapeHtml(x.trackingLink)}">
      <label>${appIcon('whatsapp')}${t("WhatsApp number or group link (optional)")}</label>
      <input type="text" id="su-whatsapp" placeholder="${t("e.g. 7777777 or https://chat.whatsapp.com/...")}" autocomplete="off" value="${escapeHtml(x.whatsappLink)}">
      <label>${appIcon('viber')}${t("Viber group link (optional)")}</label>
      <input type="text" id="su-viber" placeholder="${t("e.g. https://invite.viber.com/...")}" autocomplete="off" value="${escapeHtml(x.viberLink)}">
      <label>${t("Other social media links (one per line, optional)")}</label>
      <textarea id="su-social" rows="2" placeholder="${t("e.g. https://instagram.com/yourboat")}">${escapeHtml(x.socialLinks)}</textarea>

      <button class="btn btn-primary" id="signup-extras-save-btn" style="width:100%;margin-top:10px;">${t("Save")}</button>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) saveAndCloseSignupExtrasPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('signup-extras-popup-close-btn').addEventListener('click', saveAndCloseSignupExtrasPopup);
  document.getElementById('signup-extras-save-btn').addEventListener('click', saveAndCloseSignupExtrasPopup);
}
function saveAndCloseSignupExtrasPopup(){
  const val = (id) => (document.getElementById(id)?.value || '').trim();
  state.signupExtras = {
    contactNumber: val('su-contact'), gmail: val('su-gmail'),
    bankAccountName: val('su-bank-name'), bankAccountNumber: val('su-bank-number'),
    routes: val('su-routes'), trackingLink: val('su-tracking'), viberLink: val('su-viber'), whatsappLink: val('su-whatsapp'),
    socialLinks: val('su-social'),
  };
  closeSignupExtrasPopup();
  renderSuExtrasSummary();
}
function closeSignupExtrasPopup(){
  const overlay = document.getElementById('signup-extras-popup-overlay');
  if(overlay) unlockBodyScroll();
  overlay?.remove();
}


const SIGNUP_FIELD_IDS = ['su-company','su-owner-name','su-mobile','su-passkey'];
function clearFieldErrors(ids){ ids.forEach(id => document.getElementById(id)?.classList.remove('field-error')); }
function markFieldError(id, clearValue){
  const el = document.getElementById(id);
  if(!el) return;
  el.classList.add('field-error');
  if(clearValue) el.value = '';
}

async function submitSignup(){
  const val = (id) => (document.getElementById(id).value || '').trim();
  const errorEl = document.getElementById('su-error');
  const btn = document.getElementById('su-submit-btn');
  clearFieldErrors(SIGNUP_FIELD_IDS);

  const extras = state.signupExtras || defaultSignupExtras();
  const body = {
    companyName: val('su-company'),
    ownerName: val('su-owner-name'),
    contactNumber: extras.contactNumber,
    mobile: val('su-mobile'),
    gmail: extras.gmail,
    bankAccountName: extras.bankAccountName,
    bankAccountNumber: extras.bankAccountNumber,
    routes: extras.routes.split('\n').map(s=>s.trim()).filter(Boolean),
    trackingLink: extras.trackingLink,
    viberLink: extras.viberLink,
    whatsappLink: extras.whatsappLink,
    socialLinks: extras.socialLinks.split('\n').map(s=>s.trim()).filter(Boolean),
    passkey: val('su-passkey'),
    ownerType: state.signupOwns,
  };

  const requiredMap = { companyName:'su-company', ownerName:'su-owner-name', mobile:'su-mobile', passkey:'su-passkey' };
  const missing = Object.keys(requiredMap).filter(k => !body[k]);
  if(missing.length){
    missing.forEach(k => markFieldError(requiredMap[k], false));
    errorEl.textContent = 'Please fill in all fields marked *.';
    return;
  }
  if(body.passkey.length < 6){
    markFieldError('su-passkey', true);
    errorEl.textContent = 'PIN must be at least 6 characters.';
    return;
  }
  if(!isValidMaldivesMobile(body.mobile)){
    markFieldError('su-mobile', false);
    errorEl.textContent = 'Invalid mobile number \u2014 must start with 7 or 9 and have 7 digits.';
    return;
  }
  if(body.gmail && !isValidEmail(body.gmail)){
    errorEl.textContent = t('Invalid email address.');
    return;
  }

  errorEl.textContent = '';
  btn.disabled = true; btn.textContent = 'Creating\u2026';
  try{
    const res = await fetch(`${API_BASE}/api/signup`, {
      method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    btn.disabled = false; btn.textContent = t('Sign Up');
    if(res.ok && data.token){
      state.orgSignupTotpSecret = data.totpSecret;
      state.orgAuthed = true;
      state.signupOwns = null;
      saveSession('owner', null, null, data.token);
      history.replaceState(null, '', '#org'); // so a refresh comes back to their boats
      state.orgData = {
        id: data.organizationId, ownerType: data.ownerType, companyName: body.companyName, companyNamed: true, ownerName: body.ownerName,
        contactNumber: body.contactNumber || body.mobile, gmail: body.gmail, mobile: body.mobile,
        bankAccountName: body.bankAccountName, bankAccountNumber: body.bankAccountNumber,
        trackingLink: body.trackingLink, viberLink: body.viberLink, whatsappLink: body.whatsappLink,
        socialLinks: body.socialLinks, routes: body.routes,
      };
      state.orgBoats = []; // the next screen adds the first one
      renderOrgArea();
      document.getElementById('gate-area').scrollTop = 0; window.scrollTo(0, 0);
    } else if(data && data.blocked){
      errorEl.textContent = '';
      openBlockedNumberPopup(data);
    } else {
      const msg = (data && data.error) || 'Could not create your account.';
      errorEl.textContent = msg;
      if(/company/i.test(msg)) markFieldError('su-company', false);
      if(/mobile number is already in use/i.test(msg)) markFieldError('su-mobile', false);
    }
  }catch(e){
    console.error('signup failed', e);
    btn.disabled = false; btn.textContent = t('Sign Up');
    errorEl.textContent = 'Something went wrong. Try again.';
  }
}

// Shown when a signup attempt uses a number tied to a suspended or
// deleted account (see the blocked-numbers check in POST /api/signup).
// Suspended accounts (still in the database) get a pay-to-continue path
// via Swipe; deleted accounts don't -- there's nothing left to pay off or
// resume.
let _blockedDuePaymentRef = null;
let _blockedDuePaymentOrgId = null;
function openBlockedNumberPopup(info){
  closeBlockedNumberPopup();
  lockBodyScroll();
  _blockedDuePaymentRef = null;
  _blockedDuePaymentOrgId = info.organizationId || null;
  const overlay = document.createElement('div');
  overlay.id = 'blocked-number-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2300;display:flex;align-items:center;justify-content:center;padding:20px;';
  const canPay = info.organizationId && info.reason === 'suspended';
  overlay.innerHTML = `
    <div class="panel" id="blocked-number-popup-panel" style="max-height:88vh;overflow-y:auto;width:100%;max-width:440px;margin:0;animation:invoice-pop-in 0.18s ease-out;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px;">
        <h3 style="margin-bottom:2px;">${t("Can't sign up with this number")}</h3>
        <button type="button" class="btn btn-ghost" id="blocked-number-popup-close-btn" style="padding:8px 14px;">\u2715</button>
      </div>
      <div id="blocked-number-popup-body"></div>
    </div>
  `;
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeBlockedNumberPopup(); });
  document.body.appendChild(overlay);
  document.getElementById('blocked-number-popup-close-btn').addEventListener('click', closeBlockedNumberPopup);

  const body = document.getElementById('blocked-number-popup-body');
  if(canPay){
    body.innerHTML = `
      <p class="sub">${t("This number belongs to a suspended account with an outstanding balance.")}</p>
      <div class="note" style="margin:10px 0;">${t('Amount due')}: <strong>${escapeHtml(info.dueCurrency||'MVR')} ${escapeHtml(String(info.dueAmount||0))}</strong></div>
      <p class="sub" style="margin-bottom:10px;">${t("Pay the outstanding balance to continue -- you can then choose to reactivate that account, or start a fresh one (the new one won't include Pro).")}</p>
      <div id="blocked-payment-area"></div>
    `;
    const area = document.getElementById('blocked-payment-area');
    area.innerHTML = `<button class="btn btn-primary" id="blocked-pay-btn" style="width:100%;">${t('Pay to Continue')}</button>`;
    document.getElementById('blocked-pay-btn').addEventListener('click', () => renderBlockedDuePaymentBody(info.organizationId));
  } else {
    body.innerHTML = `
      <p class="sub">${t("This number was used by an account that was removed or suspended, and can't be reused. Contact the Super Admin if you believe this is a mistake.")}</p>
      <button class="btn btn-ghost" id="blocked-number-ok-btn" style="width:100%;margin-top:10px;">${t('OK')}</button>
    `;
    document.getElementById('blocked-number-ok-btn').addEventListener('click', closeBlockedNumberPopup);
  }
}
function closeBlockedNumberPopup(){
  const overlay = document.getElementById('blocked-number-popup-overlay');
  if(overlay) unlockBodyScroll();
  overlay?.remove();
  _blockedDuePaymentRef = null;
  _blockedDuePaymentOrgId = null;
}
async function renderBlockedDuePaymentBody(organizationId){
  const area = document.getElementById('blocked-payment-area');
  if(!area) return;
  area.innerHTML = `<div class="note">${t('Generating a payment link\u2026')}</div>`;
  try{
    const res = await fetch(`${API_BASE}/api/blocked-numbers/due-payment-link`, {
      method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ organizationId }),
    });
    const data = await res.json().catch(() => ({}));
    if(!res.ok || !data.ok || !data.paymentUrl){
      area.innerHTML = `<div class="note" style="border-color:var(--red);color:var(--ink-soft);">${t('Could not create a payment link right now. Try again in a moment.')}</div>`;
      return;
    }
    _blockedDuePaymentRef = data.swipePaymentId;
    area.innerHTML = `
      <a href="${escapeHtml(data.paymentUrl)}" target="_blank" rel="noopener" class="btn btn-primary" style="width:100%;display:block;text-align:center;text-decoration:none;">${t('Open Payment Link')}</a>
      <button type="button" class="btn btn-ghost" id="blocked-payment-check-btn" style="width:100%;margin-top:8px;">${t('Check Now')}</button>
      <div id="blocked-payment-status" class="tag-meta" style="margin-top:8px;">${t('Status')}: ${escapeHtml(data.status || 'PENDING')}</div>
    `;
    document.getElementById('blocked-payment-check-btn').addEventListener('click', () => checkBlockedDuePaymentStatus(false));
  }catch(e){
    console.error('renderBlockedDuePaymentBody failed', e);
    area.innerHTML = `<div class="note" style="border-color:var(--red);color:var(--ink-soft);">${t('Could not create a payment link right now. Try again in a moment.')}</div>`;
  }
}
async function checkBlockedDuePaymentStatus(isAutoPoll){
  if(!_blockedDuePaymentRef) return;
  const btn = document.getElementById('blocked-payment-check-btn');
  const statusEl = document.getElementById('blocked-payment-status');
  if(!isAutoPoll && btn){ btn.disabled = true; btn.textContent = t('Checking\u2026'); }
  try{
    const res = await fetch(`${API_BASE}/api/blocked-numbers/due-payment-link/${encodeURIComponent(_blockedDuePaymentRef)}/status`);
    const data = await res.json().catch(() => ({}));
    if(data.ok && data.status === 'COMPLETED'){
      renderBlockedDuePaymentChoice();
      return;
    }
    if(statusEl) statusEl.textContent = `${t('Status')}: ${data.status || 'PENDING'}`;
  }catch(e){ console.error('checkBlockedDuePaymentStatus failed', e); }
  if(!isAutoPoll && btn){ btn.disabled = false; btn.textContent = t('Check Now'); }
}
function renderBlockedDuePaymentChoice(){
  const area = document.getElementById('blocked-payment-area');
  if(!area) return;
  area.innerHTML = `
    <div class="note" style="border-color:var(--green);margin-bottom:10px;">${t('Payment confirmed. What would you like to do?')}</div>
    <button class="btn btn-primary" id="blocked-resolve-existing-btn" style="width:100%;margin-bottom:8px;">${t('Continue with my previous account')}</button>
    <button class="btn btn-ghost" id="blocked-resolve-new-btn" style="width:100%;">${t('Start a new account instead')}</button>
    ${PRO_ON ? `<p class="sub" style="margin-top:8px;">${t('A new account starts on the free plan, not Pro.')}</p>` : ''}
  `;
  document.getElementById('blocked-resolve-existing-btn').addEventListener('click', () => submitBlockedDuePaymentResolve('existing'));
  document.getElementById('blocked-resolve-new-btn').addEventListener('click', askOldPin);
}
// Starting again removes the old account, so its owner's PIN is asked for.
function askOldPin(wrong){
  const area = document.getElementById('blocked-payment-area');
  if(!area) return;
  area.innerHTML = `
    <p class="sub">${t('This removes your previous account and its boats. Enter the PIN of that account.')}</p>
    <input type="password" id="blocked-old-pin" autocomplete="off" aria-label="${t('PIN of your previous account')}">
    <div class="pin-error" role="alert">${typeof wrong === 'string' ? escapeHtml(wrong) : ''}</div>
    <button class="btn btn-danger" id="blocked-old-pin-btn" style="width:100%;margin-bottom:8px;">${t('Remove it and start again')}</button>
    <button class="btn btn-ghost" id="blocked-old-pin-back" style="width:100%;">${t('Back')}</button>`;
  document.getElementById('blocked-old-pin-btn').addEventListener('click', () => submitBlockedDuePaymentResolve('new', document.getElementById('blocked-old-pin').value));
  document.getElementById('blocked-old-pin-back').addEventListener('click', renderBlockedDuePaymentChoice);
}
async function submitBlockedDuePaymentResolve(choice, passkey){
  const area = document.getElementById('blocked-payment-area');
  if(area) area.innerHTML = `<div class="note">${t('Working\u2026')}</div>`;
  try{
    const res = await fetch(`${API_BASE}/api/blocked-numbers/resolve`, {
      method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ reference: _blockedDuePaymentRef, choice, passkey }),
    });
    const data = await res.json().catch(() => ({}));
    if(choice === 'new' && (data.wrongPin || data.waitSeconds)) return askOldPin(t(data.error));
    if(!res.ok || !data.ok){
      if(area) area.innerHTML = `<div class="note" style="border-color:var(--red);color:var(--ink-soft);">${escapeHtml((data && data.error) || t('Something went wrong. Try again.'))}</div>`;
      return;
    }
    closeBlockedNumberPopup();
    if(choice === 'existing'){
      state.orgScreen = 'login';
      state.orgError = '';
      renderOrgArea();
      alert(t("Your account is reactivated. Log in with your mobile number and PIN."));
    } else {
      alert(t("You're clear to sign up with these numbers now. Please submit the form again."));
    }
  }catch(e){
    console.error('submitBlockedDuePaymentResolve failed', e);
    if(area) area.innerHTML = `<div class="note" style="border-color:var(--red);color:var(--ink-soft);">${t('Something went wrong. Try again.')}</div>`;
  }
}

function renderOrgLogin(){
  const area = document.getElementById('gate-area');
  area.innerHTML = `
    <div class="sf-welcome">
      <h2>${t('Sign in to seePlan')}</h2>
      <p>${t('Boat owners sign in with their mobile number and password.')}</p>
      <div class="sf-card">
        <label for="ol-mobile">${t('Your mobile number')}</label>
        <input type="tel" id="ol-mobile" autocomplete="username">
        <label for="ol-passkey">${t('Password')}</label>
        <input type="password" id="ol-passkey" autocomplete="current-password">
        <div class="pin-error" id="ol-error" role="alert">${escapeHtml(t(state.orgError || ''))}</div>
        <p class="fl-hint" id="ol-wait-note" style="display:none;">${t('This can take up to a minute if the server has been idle.')}</p>
        <button type="button" class="btn btn-primary btn-lg" id="ol-submit-btn">${t('Log In')}</button>
        <button type="button" class="btn-link" id="ol-forgot-link" style="margin-top:8px;">${t('Forgot password?')}</button>
        <p class="sf-or">${t('New to seePlan?')}</p>
        <button type="button" class="btn btn-ghost btn-lg" id="landing-signup-btn">${t('Create an account')}</button>
      </div>
      <button type="button" class="sf-choice" id="landing-staff-btn" style="margin-top:12px;"><span class="ic">${uiIcon('staff')}</span><span><b>${t('Staff sign in')}</b><small>${t('With your mobile number')}</small></span></button>
      <button type="button" class="sf-choice" id="landing-customer-btn"><span class="ic">${uiIcon('speed')}</span><span><b>${t('I am a customer')}</b><small>${t('Book a speedboat, send or find cargo')}</small></span></button>
    </div>
  `;
  document.getElementById('landing-staff-btn').addEventListener('click', () => { location.hash = INTERNAL_HASH; });
  document.getElementById('landing-customer-btn').addEventListener('click', () => { location.hash = 'customer'; });
  autoBlurOnAutofill(document.getElementById('ol-mobile'));
  autoBlurOnAutofill(document.getElementById('ol-passkey'));
  document.getElementById('ol-forgot-link').addEventListener('click', () => {
    state.orgForgotMobile = document.getElementById('ol-mobile').value.trim();
    renderOrgForgotPassword();
  });
  const submit = async () => {
    const errorEl = document.getElementById('ol-error');
    const waitNote = document.getElementById('ol-wait-note');
    const btn = document.getElementById('ol-submit-btn');
    clearFieldErrors(['ol-mobile','ol-passkey']);
    const mobile = document.getElementById('ol-mobile').value.trim();
    const passkey = document.getElementById('ol-passkey').value;
    if(!mobile) markFieldError('ol-mobile', false);
    if(!passkey) markFieldError('ol-passkey', false);
    if(!mobile || !passkey){ errorEl.textContent = t('Enter your mobile number and password.'); return; }
    errorEl.textContent = '';
    btn.disabled = true; btn.textContent = t('Logging in\u2026');
    // The backend sleeps when idle and can take up to ~50s to wake back
    // up on its first request -- surfacing that expectation up front
    // (rather than leaving "Logging in..." sitting there with zero
    // explanation) is what stops a genuinely-still-working request from
    // reading as a stuck/broken button. Also a hard cutoff via
    // AbortController so a request that's actually gone nowhere (bad
    // connection, server down) doesn't leave the button disabled
    // forever with no way to tell the difference or retry.
    const waitNoteTimer = setTimeout(() => { waitNote.style.display = 'block'; }, 4000);
    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), 55000);
    try{
      const res = await fetch(`${API_BASE}/api/org-login`, {
        method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ mobile, passkey }),
        signal: controller.signal
      });
      const data = await res.json().catch(() => ({}));
      clearTimeout(waitNoteTimer); clearTimeout(timeoutTimer);
      waitNote.style.display = 'none';
      btn.disabled = false; btn.textContent = t('Log In');
      if(res.ok && data.token){
        state.orgAuthed = true; state.orgError = '';
        state.orgData = data.organization; state.orgBoats = data.boats || []; state.orgBoats.forEach(b => window.rememberBoat?.({ ...b, ownerType: data.organization.ownerType }));
        saveSession('owner', null, null, data.token);
        renderOrgArea();
      } else {
        if(res.status === 403){
          errorEl.textContent = '';
          showSuspendedAccount(data);
        } else {
          errorEl.textContent = (data.ok || data.waitSeconds) ? signInError(data) : t(data.error || 'Login failed.');
        }
        markFieldError('ol-mobile', false);
        markFieldError('ol-passkey', true);
      }
    }catch(e){
      console.error('org login failed', e);
      clearTimeout(waitNoteTimer); clearTimeout(timeoutTimer);
      waitNote.style.display = 'none';
      btn.disabled = false; btn.textContent = t('Log In');
      errorEl.textContent = e.name === 'AbortError'
        ? 'Taking too long to respond. Check your connection and try again.'
        : 'Something went wrong. Try again.';
    }
  };
  document.getElementById('ol-submit-btn').addEventListener('click', submit);
  document.getElementById('ol-passkey').addEventListener('keydown', (e) => { if(e.key==='Enter') submit(); });
  document.getElementById('landing-signup-btn').addEventListener('click', () => {
    Object.assign(state, { orgScreen: 'signup', orgError: '' });
    if(location.hash === '#signup') renderOrgArea(); else location.hash = 'signup';
  });
}

function showSuspendedAccount(data){
  const warning = suspensionDeleteWarning(data.suspendedAt);
  const parts = [data.error || 'This account has been suspended.'];
  if(data.note) parts.push(`Reason given: "${data.note}"`);
  if(warning) parts.push(warning);
  showMessageBox('Account Suspended', parts.join('\n\n'));
}

function renderOrgForgotPassword(){
  const area = document.getElementById('gate-area');
  area.innerHTML = `
    <div class="gate-wrap">
      <div class="pin-box">
        <div class="rname">Reset Password</div>
        <p class="note" style="margin-top:0;text-align:left;">Enter your mobile number and the 6-digit code currently shown in your authenticator app.</p>
        <label style="text-align:left;display:block;margin-bottom:4px;">${t("Your mobile number")}</label>
        <input type="tel" id="ofp-mobile" style="text-align:left;letter-spacing:normal;font-family:inherit;font-size:calc(16px * var(--en-scale));" value="${escapeHtml(state.orgForgotMobile || '')}">
        <label style="text-align:left;display:block;margin:10px 0 4px;">Authenticator code</label>
        <input type="text" inputmode="numeric" maxlength="6" id="ofp-code" style="text-align:center;font-family:'Figtree',sans-serif;font-size:calc(18px * var(--en-scale));letter-spacing:4px;">
        <div class="pin-error" id="ofp-error"></div>
        <button class="btn btn-primary" id="ofp-submit-btn" style="width:100%;margin:10px 0;">${t("Verify Code")}</button>
        <button class="btn btn-ghost" id="ofp-back-btn" style="width:100%;">${t("Back to Login")}</button>
      </div>
    </div>
  `;
  const mobileInput = document.getElementById('ofp-mobile');
  (mobileInput.value ? document.getElementById('ofp-code') : mobileInput).focus();
  autoBlurOnAutofill(mobileInput);
  document.getElementById('ofp-submit-btn').addEventListener('click', async () => {
    const errorEl = document.getElementById('ofp-error');
    const btn = document.getElementById('ofp-submit-btn');
    clearFieldErrors(['ofp-mobile','ofp-code']);
    const mobile = mobileInput.value.trim();
    const code = document.getElementById('ofp-code').value.trim();
    if(!mobile) markFieldError('ofp-mobile', false);
    if(!/^\d{6}$/.test(code)) markFieldError('ofp-code', true);
    if(!mobile || !/^\d{6}$/.test(code)){ errorEl.textContent = 'Enter your mobile number and the 6-digit code.'; return; }
    errorEl.textContent = '';
    btn.disabled = true; btn.textContent = 'Verifying\u2026';
    try{
      const res = await fetch(`${API_BASE}/api/org-reset/totp-verify`, {
        method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ mobile, code })
      });
      const data = await res.json().catch(() => ({}));
      btn.disabled = false; btn.textContent = t('Verify Code');
      if(res.ok && data.ok && data.token){
        state.orgResetToken = data.token;
        state.orgForgotMobile = '';
        renderOrgResetConfirm();
      } else {
        errorEl.textContent = (data && data.error) || 'That code is incorrect or expired.';
        markFieldError('ofp-code', true);
      }
    }catch(e){
      console.error('org-reset totp-verify failed', e);
      btn.disabled = false; btn.textContent = t('Verify Code');
      errorEl.textContent = 'Something went wrong. Try again.';
    }
  });
  document.getElementById('ofp-back-btn').addEventListener('click', () => {
    state.orgForgotMobile = '';
    state.orgScreen = 'login';
    renderOrgArea();
  });
}

function renderOrgResetConfirm(){
  const area = document.getElementById('gate-area');
  area.innerHTML = `
    <div class="gate-wrap">
      <div class="pin-box">
        <div class="rname">Set New Password</div>
        <label style="text-align:left;display:block;margin-bottom:4px;">New password</label>
        <input type="password" id="orc-password" style="text-align:left;letter-spacing:normal;font-family:inherit;font-size:calc(16px * var(--en-scale));" placeholder="${t("At least 6 characters")}">
        <div class="pin-error" id="orc-error"></div>
        <button class="btn btn-primary" id="orc-submit-btn" style="width:100%;margin:10px 0;">${t("Save Password")}</button>
      </div>
    </div>
  `;
  const input = document.getElementById('orc-password');
  input.focus();
  autoBlurOnAutofill(input);
  document.getElementById('orc-submit-btn').addEventListener('click', async () => {
    const errorEl = document.getElementById('orc-error');
    const btn = document.getElementById('orc-submit-btn');
    const newPasskey = input.value;
    if(newPasskey.length < 6){ errorEl.textContent = 'Password must be at least 6 characters.'; markFieldError('orc-password', true); return; }
    errorEl.textContent = '';
    btn.disabled = true; btn.textContent = t('Saving\u2026');
    try{
      const res = await fetch(`${API_BASE}/api/org-reset/confirm`, {
        method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ token: state.orgResetToken, newPasskey })
      });
      const data = await res.json().catch(() => ({}));
      if(res.ok && data.ok){
        state.orgResetToken = null;
        state.orgScreen = 'login';
        state.orgError = 'Password updated. Log in with your new password.';
        renderOrgArea();
      } else {
        btn.disabled = false; btn.textContent = t('Save Password');
        errorEl.textContent = (data && data.error) || 'That link is invalid or expired. Request a new one.';
      }
    }catch(e){
      console.error('org-reset confirm failed', e);
      btn.disabled = false; btn.textContent = t('Save Password');
      errorEl.textContent = 'Something went wrong. Try again.';
    }
  });
}

// Light-blue tint/border pairs cycled across the "Your Boats" rows (see
// renderOrgDashboard) so multiple boats visually read as distinct tabs
// rather than a uniform stack -- all still within the app's navy/teal
// palette, just varied shades of it.
const BOAT_TAB_COLORS = [
  { bg: 'rgba(28,143,224,0.10)',  border: 'rgba(28,143,224,0.38)' },
  { bg: 'rgba(0,191,165,0.12)',   border: 'rgba(0,191,165,0.38)' },
  { bg: 'rgba(91,140,220,0.13)',  border: 'rgba(91,140,220,0.42)' },
  { bg: 'rgba(120,170,235,0.13)', border: 'rgba(120,170,235,0.42)' },
  { bg: 'rgba(0,150,199,0.11)',   border: 'rgba(0,150,199,0.38)' },
];
// Even a Pro organization can only run this many boats -- unlimited
// additional boats was never really the intent of Pro, just "more than
// one." Enforced both where the request form would otherwise open (so
// it's never shown at all once the cap is hit) and again right before
// actually submitting a request, in case the boat count changed in
// between (another tab, a stale render, etc).
// Even a Pro organization can only run this many boats -- matches the
// server's own boatCapReached() limit (see server.js) exactly, so the
// client blocks the request form before it ever opens instead of letting
// it through only to be rejected server-side with a different, plainer
// error message once submitted.
const MAX_BOATS_PER_ORG = 15;
// Warning popup for hitting that cap -- same frosted-glass wave-pattern
// treatment as the app's other themed panels, just in a translucent red
// instead of navy, since this is a hard stop rather than a normal action.
function showMaxBoatsPopup(){
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.id = 'max-boats-popup-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2400;display:flex;align-items:center;justify-content:center;padding:20px;';
  overlay.innerHTML = `
    <div class="max-boats-popup">
      <button type="button" class="btn btn-ghost" id="max-boats-popup-close-btn" style="position:absolute;top:10px;right:10px;padding:6px 11px;">\u2715</button>
      <svg class="max-boats-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
      <h3>${t('Maximum Boats Reached')}</h3>
      <p class="sub">${t('This account has reached the maximum of {count} boats \u2014 remove one before adding another, or contact support if you genuinely need more.').replace('{count}', MAX_BOATS_PER_ORG)}</p>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => { overlay.remove(); unlockBodyScroll(); };
  document.getElementById('max-boats-popup-close-btn').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if(e.target === overlay) close(); });
}
// A company without a boat: right after signing up, or when the last one was
// deleted. The first boat is free and added at once.
function renderFirstBoat(){
  const area = document.getElementById('gate-area'), org = state.orgData || {}, fresh = !!state.orgSignupTotpSecret;
  const kind = org.ownerType === 'speedboat' ? 'speedboat' : 'cargo';
  area.innerHTML = `
    <div style="max-width:520px;margin:0 auto;padding:20px 16px 60px;">
      <div class="panel">
        <h2>${escapeHtml(org.companyName || org.ownerName || '')}</h2>
        <p class="sub">${t(fresh ? 'Your company is ready. Now add your first boat. It is free.' : 'You have no boat yet. Your first one is free.')}</p>
        <form id="first-boat-form" novalidate>
          <label for="first-boat-kind">${t('Kind of boat')}</label><select id="first-boat-kind"><option value="speedboat" ${kind === 'speedboat' ? 'selected' : ''}>${t('Speedboat')}</option><option value="cargo" ${kind === 'cargo' ? 'selected' : ''}>${t('Cargo boat')}</option></select>
          <label for="first-boat-name">${t('Boat name')}</label>
          <input type="text" id="first-boat-name" maxlength="80" autocomplete="off">
          ${numberField('first-boat-number', companyNumbers())}<p class="fl-hint">${t('Leave it empty to use the company number. We send a code to a new number.')}</p>
          <div class="pin-error" id="first-boat-error" role="alert"></div>
          <button type="submit" class="btn btn-primary btn-lg" id="first-boat-submit-btn" style="width:100%;">${t('Add boat')}</button>
        </form>
        <button type="button" class="btn btn-ghost" id="org-logout-btn" style="width:100%;margin-top:10px;border-color:transparent;">${t('Log out')}</button>
      </div>
    </div>`;
  const val = id => document.getElementById(id).value.trim();
  wireNumberField('first-boat-number');
  document.getElementById('org-logout-btn').addEventListener('click', logOutOfCompany);
  document.getElementById('first-boat-form').addEventListener('submit', async e => {
    e.preventDefault();
    const error = document.getElementById('first-boat-error'), button = document.getElementById('first-boat-submit-btn');
    clearFieldErrors(['first-boat-name', 'first-boat-number']);
    const boatName = val('first-boat-name'), own = numberIn('first-boat-number');
    if(!boatName){ markFieldError('first-boat-name', false); error.textContent = t('Enter a name for your boat.'); return; }
    if(own === null){ markFieldError('first-boat-number', false); error.textContent = t('Check the mobile number.'); return; }
    if(button.disabled) return;
    error.textContent = ''; button.disabled = true;
    try{
      const res = await api('/api/boats/first-free', { method: 'POST', body: { boatName, kind: val('first-boat-kind') } }), data = await res.json().catch(() => ({}));
      // A lost answer to an earlier tap: the boat is there already.
      const loaded = await loadOrg();
      if(!(res.ok && data.ok) && !(loaded && state.orgBoats.length)){ error.textContent = t(data.error || 'Could not add your boat. Try again.'); button.disabled = false; return; }
      if(!loaded){ state.orgData = null; state.orgBoats = null; }
      if(data.boatId) CURRENT_BOAT_ID = data.boatId;
      const go = () => { state.showPlanChoice = PRO_ON && fresh && loaded; renderOrgArea(); area.scrollTop = 0; window.scrollTo(0, 0); };
      if(!own || !data.boatId){ go(); return; }
      // The boat is there; now its number, on the same page.
      const form = document.getElementById('first-boat-form'), body = document.createElement('div');
      area.querySelector('.sub').textContent = t('The boat is added. Now confirm its number.');
      form.replaceWith(body);
      boatNumberSteps(body, { boatId: data.boatId, start: own, skip: go, onDone: go });
    }catch(err){
      console.error('first boat failed', err);
      button.disabled = false; error.textContent = t('Something went wrong. Try again.');
    }
  });
}
function logOutOfCompany(){
  signOut('owner');
  state.orgSignupTotpSecret = null; state.boatRequestOpen = false; state.orgScreen = 'login'; state.showPlanChoice = false;
  resetDisplay();
  renderOrgArea();
}
function renderOrgDashboard(){
  const area = document.getElementById('gate-area');
  const org = state.orgData || {};
  const boats = state.orgBoats || [];
  const justSignedUp = !!state.orgSignupTotpSecret;
  area.innerHTML = `
    <div style="max-width:600px;margin:0 auto;padding:20px 16px 60px;">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
          <h2 style="margin:0;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>${escapeHtml(org.companyName || org.ownerName || '')}</span>
            <span class="tag-meta" style="font-size:calc(13px * var(--en-scale));font-weight:400;">${org.mobile ? telLink(org.mobile) : ''}</span>
            ${PRO_ON && isOrgPro() ? `<span class="status-pill status-delivered" style="font-size:calc(11.5px * var(--en-scale));vertical-align:middle;">PRO</span>` : ''}
          </h2>
          <button class="btn btn-ghost" id="org-logout-btn">${t("Log out")}</button>
        </div>

        ${justSignedUp ? `
          <div class="note" style="margin-bottom:16px;">
            <strong>Save this authenticator secret now \u2014 it won't be shown again:</strong><br>
            <span class="mono" style="word-break:break-all;">${escapeHtml(state.orgSignupTotpSecret)}</span><br>
            Add it to an authenticator app (OneAuth, Google Authenticator, Authy) via "Enter setup key manually."
          </div>
        ` : ''}

        <div class="settings-block">
          <h3>Your Boats (${boats.length})</h3>
          <div class="boats-scroll-list"${boats.length > 10 ? ' style="max-height:520px;overflow-y:auto;-webkit-overflow-scrolling:touch;padding-right:2px;"' : ''}>
          ${boats.map((b, i) => {
            // Cycles through a small palette of light-blue tints (still
            // the same navy/teal family as the rest of the theme, just
            // varied) so multiple boats read as distinct tappable tabs
            // rather than a uniform stack of identical rows.
            const c = BOAT_TAB_COLORS[i % BOAT_TAB_COLORS.length];
            const tint = `background-color:${c.bg};border-color:${c.border};`;
            return `
            ${b.status==='suspended' ? `
              <button type="button" class="boat-tab-row is-disabled" data-view-suspend-reason="${escapeHtml(b.id)}" style="margin-bottom:6px;${tint}">
                <span>${escapeHtml(b.name)}${b.is_primary?'':''}</span>
                <span class="rprice" style="color:var(--red);">Inactive</span>
              </button>
            ` : (!b.is_primary && !isOrgPro()) ? `
              <button type="button" class="boat-tab-row is-disabled" data-open-pro-required="${escapeHtml(b.id)}" style="margin-bottom:6px;${tint}">
                <span>${escapeHtml(b.name)}</span>
                <span class="rprice" style="color:var(--red);">${t('Needs Pro')} \u2192 ${t('Upgrade')}</span>
              </button>
            ` : `
              <button type="button" class="boat-tab-row" data-open-dispatch="${escapeHtml(b.id)}" style="margin-bottom:6px;${tint}">
                <span>${escapeHtml(b.name)}${b.is_primary?'':''}</span>
                <span class="rprice">${t('Open')} \u2192</span>
              </button>
            `}
          `;
          }).join('')}
          </div>
          ${`
            <button class="btn ${!isOrgPro() ? 'btn-ghost' : (!state.boatRequestOpen && boats.length >= MAX_BOATS_PER_ORG ? 'btn-ghost' : 'btn-amber')}" id="request-boat-toggle-btn" style="margin-top:10px;${!isOrgPro() || (!state.boatRequestOpen && boats.length >= MAX_BOATS_PER_ORG) ? 'opacity:0.65;' : ''}">${!isOrgPro() ? t('Upgrade to Add Another Boat') : (state.boatRequestOpen ? t('Cancel') : (boats.length >= MAX_BOATS_PER_ORG ? t('Maximum Boats Reached') : t('Add a boat')))}</button>
            ${(state.boatRequestOpen && isOrgPro()) ? `
              <div style="margin-top:14px;">
                ${PRO_ON ? `<p class="sub">${t("You're on Pro — additional boats are granted instantly, no payment or approval needed.")}</p>` : ''}
                <label for="req-boat-kind">${t('Kind of boat')}</label><select id="req-boat-kind"><option value="speedboat" ${org.ownerType === 'speedboat' ? 'selected' : ''}>${t('Speedboat')}</option><option value="cargo" ${org.ownerType === 'speedboat' ? '' : 'selected'}>${t('Cargo boat')}</option></select>
                <label>${t("New boat name")}</label>
                <input type="text" id="req-boat-name">
                <div class="pin-error" id="req-boat-error">${escapeHtml(state.orgError || '')}</div>
                <button class="btn btn-primary" id="req-boat-submit-btn" style="width:100%;margin-top:8px;">${t("Add Boat")}</button>
              </div>
            ` : ''}
          `}
        </div>

        <div class="settings-block">
          <h3>${t("Account Details")}</h3>
          <div class="tag-meta">Owner: ${escapeHtml(org.ownerName||'\u2014')}</div>
          <div class="tag-meta">Company number: ${org.contactNumber ? telLink(org.contactNumber) : '\u2014'}</div>
          <div class="tag-meta">Owner Mobile: ${org.mobile ? telLink(org.mobile) : '\u2014'}</div>
          <div class="tag-meta">Gmail: ${escapeHtml(org.gmail||'\u2014')}</div>
          <div class="tag-meta">Bank: ${escapeHtml(org.bankAccountName||'\u2014')} ${org.bankAccountNumber ? '\u00b7 '+escapeHtml(org.bankAccountNumber) : ''}</div>
          <div class="tag-meta">Tracking link: ${renderTruncatableLink('acct-tracking-link', org.trackingLink)}</div>
          <div class="tag-meta">${appIcon('whatsapp')}WhatsApp: ${renderTruncatableLink('acct-whatsapp-link', org.whatsappLink)}</div>
          <div class="tag-meta">${appIcon('viber')}Viber: ${renderTruncatableLink('acct-viber-link', org.viberLink)}</div>
          ${PRO_ON && isOrgPro() ? `<div class="tag-meta">Pro until: ${escapeHtml(fmtDMY((org.proExpiresAt||'').slice(0,10)))}</div>` : ''}
        </div>

        <div class="note">${t("Tap a boat to open it.")}</div>
      </div>
    </div>
  `;

  wireTruncatableLinks(['acct-tracking-link', 'acct-viber-link', 'acct-whatsapp-link']);
  document.getElementById('org-logout-btn').addEventListener('click', logOutOfCompany);
  document.querySelectorAll('[data-open-dispatch]').forEach(b => b.addEventListener('click', async () => {
    const boatId = b.dataset.openDispatch;
    b.disabled = true;
    CURRENT_BOAT_ID = boatId;
    resumeSessionState('owner', null);
    saveSession('owner', null, boatId);
    await refreshData();
    if(state.entryMode !== 'internal') return; // left while it was loading
    history.replaceState(null, '', '#' + OWNER_HASH + '/' + boatId);
    render();
  }));
  document.querySelectorAll('[data-view-suspend-reason]').forEach(b => b.addEventListener('click', () => {
    const boat = boats.find(x => x.id === b.dataset.viewSuspendReason);
    if(boat) renderBoatSuspendedPage(boat);
  }));
  // Non-primary boats are Pro-gated: once Pro lapses (or was never active),
  // only the free primary boat stays reachable from this list -- tapping
  // any other boat sends the owner straight to the Upgrade to Pro popup
  // instead of opening its dispatch app. Same "use the primary boat's ID
  // for the payment link" pattern as Request Additional Boat below, since
  // the popup's Payment Link tab needs a real, currently-open boat ID.
  document.querySelectorAll('[data-open-pro-required]').forEach(b => b.addEventListener('click', () => {
    const orgBoats = state.orgBoats || [];
    const primaryBoat = orgBoats.find(x => x.is_primary) || orgBoats[0];
    if(primaryBoat) CURRENT_BOAT_ID = primaryBoat.id;
    openProFeatureRequiredPopup(t('Managing more than one boat is a Pro feature. Upgrade to Pro to access this boat.'));
  }));
  document.getElementById('request-boat-toggle-btn')?.addEventListener('click', () => {
    // Free orgs can't add extra boats at all anymore -- point them at
    // Upgrade to Pro and stop there. The name/contact number form must
    // never expand for a non-Pro org, so this returns before touching
    // state.boatRequestOpen.
    if(!isOrgPro()){
      // The org dashboard doesn't set CURRENT_BOAT_ID until a specific
      // boat's dispatch app is opened -- but the popup's Payment Link tab
      // needs a real boat ID right now to create the Swipe payment for.
      // Use this org's primary boat (falling back to the first one) so
      // that request isn't sent against whatever CURRENT_BOAT_ID happened
      // to be left over from page load.
      const orgBoats = state.orgBoats || [];
      const primaryBoat = orgBoats.find(b => b.is_primary) || orgBoats[0];
      if(primaryBoat) CURRENT_BOAT_ID = primaryBoat.id;
      openProFeatureRequiredPopup(t('Managing more than one boat is a Pro feature. Upgrade to Pro to add another boat.'));
      return;
    }
    // Hard cap still applies to Pro orgs -- check this before anything
    // else so the request form (name/contact fields) never even opens
    // once the org is already at the limit.
    if(!state.boatRequestOpen && boats.length >= MAX_BOATS_PER_ORG){
      showMaxBoatsPopup();
      return;
    }
    const opening = !state.boatRequestOpen;
    state.boatRequestOpen = opening; state.orgError = '';
    if(opening) _boatRequestOpenedAt = Date.now();
    renderOrgDashboard();
  });
  document.getElementById('req-boat-submit-btn')?.addEventListener('click', async () => {
    const errorEl = document.getElementById('req-boat-error');
    const btn = document.getElementById('req-boat-submit-btn');
    const submitLabel = isOrgPro() ? 'Add Boat' : 'Submit Request';
    clearFieldErrors(['req-boat-name']);
    const name = document.getElementById('req-boat-name').value.trim();
    const kind = document.getElementById('req-boat-kind').value;
    // The screenshot field doesn't exist at all for a Pro org (see the
    // markup above) -- optional chaining so this doesn't throw there.
    const file = document.getElementById('req-boat-screenshot')?.files[0];
    if(!name){ markFieldError('req-boat-name', false); errorEl.textContent = 'Enter a name for the new boat.'; return; }
    // Re-checked here as a safety net in case the boat count changed
    // since the toggle button's own check above (stale render, another
    // tab open, etc) -- this is the check that actually blocks the
    // request from being sent, not just from being opened.
    if(boats.length >= MAX_BOATS_PER_ORG){
      showMaxBoatsPopup();
      return;
    }
    // No two boats under the same organization can share a name -- boat
    // names are just labels now (login is by mobile number), but two
    // identically-named boats would still be a confusing, ambiguous list.
    if(boats.some(b => b.name.trim().toLowerCase() === name.toLowerCase())){
      markFieldError('req-boat-name', false);
      errorEl.textContent = t('You already have a boat with this name — use a different name.');
      return;
    }
    if(!isOrgPro()){
      // Pro orgs skip payment entirely (see the markup above -- no
      // screenshot field is even rendered for them), so the slip check
      // only applies to the paid path.
      if(!file){ errorEl.textContent = 'Attach a screenshot of the transfer.'; return; }
      errorEl.textContent = '';
      btn.disabled = true; btn.textContent = t('Checking slip\u2026');
      if(!_proBankAccounts) _proBankAccounts = await fetchProBankAccounts();
      const check = await checkTransferSlipAnyBank(file, {
        bmlAccountNumber: _proBankAccounts.bml ? _proBankAccounts.bml.number : '',
        mibAccountNumber: _proBankAccounts.mib ? _proBankAccounts.mib.number : '',
        expectedAmount: SWIPE_PRO_DISPLAY_AMOUNT,
        referenceTime: _boatRequestOpenedAt || Date.now(),
        windowMinutes: 15
      });
      if(!check.valid){
        btn.disabled = false; btn.textContent = t(submitLabel);
        showTransferSlipErrorPopup(check.reason, () => {
          const screenshotInput = document.getElementById('req-boat-screenshot');
          if(screenshotInput) screenshotInput.value = '';
        });
        return;
      }
    }
    errorEl.textContent = '';
    btn.disabled = true; btn.textContent = isOrgPro() ? 'Adding\u2026' : 'Submitting\u2026';
    try{
      let screenshot = null;
      if(file) screenshot = await compressImageToDataUrl(file, 800, 0.55);
      const res = await api('/api/boat-requests', { method:'POST', body: { requestedBoatName: name, kind, paymentScreenshot: screenshot } });
      const data = await res.json().catch(() => ({}));
      if(res.ok && data.ok){
        state.boatRequestOpen = false;
        if(data.autoApproved){
          // The boat already exists server-side -- refresh the boat list
          // (same pattern as the free-first-boat flow) so it shows up
          // immediately instead of the org having to log out/in.
          await loadOrg();
          alert(t('Boat added.'));
        } else {
          alert(t('Request submitted. It will be reviewed once your payment is confirmed.'));
        }
        renderOrgDashboard();
      } else {
        btn.disabled = false; btn.textContent = t(submitLabel);
        errorEl.textContent = (data && data.error) || 'Could not submit your request.';
        markFieldError('req-boat-name', false);
      }
    }catch(e){
      console.error('boat request failed', e);
      btn.disabled = false; btn.textContent = t(submitLabel);
      errorEl.textContent = 'Something went wrong. Try again.';
    }
  });
}

/* ---------------- Routing ---------------- */
// #staff/<boatId> and #manager/<boatId>: straight in if this phone is still
// signed in to that boat, otherwise the PIN screen.
function openStaffLink(role, boatId){
  const alreadyIn = state.entryMode === 'internal' && state.role === role && CURRENT_BOAT_ID === boatId;
  if(!alreadyIn && !resumeSession(role, boatId)){
    CURRENT_BOAT_ID = boatId;
    Object.assign(state, { entryMode: 'internal', gateRole: role, role: null, gateMode: 'signin' });
  }
  return openBoat();
}
function handleHash(){
  putOnSide();
  handledAt = location.pathname;
  // From the customers' side: load afresh, so somebody still signed in comes
  // back to their boat.
  if(['customerhome', 'passenger'].includes(state.entryMode) && location.pathname === '/fleet/'){ location.reload(); return; }
  applyStaticTranslations();
  const h = pageHash();
  applyHomeScreenBranding(h);

  if(h === 'admin' || h.startsWith('admin/')){
    state.entryMode = 'admin';
    if(state.darkTheme){
      state.darkTheme = false;
      applyTheme();
    }
    updateHeaderLine();
    renderAdmin();
    return;
  }

  if(h === 'signup'){
    state.entryMode = 'org';
    if(!state.orgAuthed) state.orgScreen = 'signup';
    renderOrgArea();
    return;
  }
  if(h === 'org' || h.startsWith('org/')){
    state.entryMode = 'org';
    if(!state.orgAuthed) state.orgScreen = 'login';
    renderOrgArea();
    return;
  }

  if(h === OWNER_HASH || h.startsWith(OWNER_HASH + '/') || h.startsWith('reset-pin')){
    // Owners sign in with their mobile number and PIN. Old #owner and
    // #reset-pin links lead there too.
    location.hash = 'org';
    return;
  }
  if(h === INTERNAL_HASH || h.startsWith(INTERNAL_HASH + '/')){
    const boatId = h.includes('/') ? h.split('/')[1] : null;
    if(boatId) return openStaffLink('staff', boatId);
    // Without a boat the mobile number says which one.
    if(resumeSession('staff', null)) return openBoat();
    CURRENT_BOAT_ID = null;
    Object.assign(state, { entryMode: 'internal', gateRole: 'staff', role: null, gateMode: 'signin' });
    renderGate();
    return;
  }
  if(h === MANAGER_HASH || h.startsWith(MANAGER_HASH + '/')){
    const boatId = h.includes('/') ? h.split('/')[1] : null;
    if(!boatId){
      renderInvalidLinkScreen('This manager link is missing a boat reference. Ask your boat owner for the correct sign-in link from their Settings.');
      return;
    }
    return openStaffLink('manager', boatId);
  }

  // Customer entry (senders/receivers) is boat-scoped via #c/<boatId>, same
  // as owner/staff links -- each boat needs its own QR code / shared link
  // now that this is a multi-boat platform.
  if(h === 'c' || h.startsWith('c/')){
    const boatId = h.includes('/') ? h.split('/')[1] : null;
    if(!boatId){
      renderInvalidLinkScreen('This link is missing a boat reference. Ask the boat owner for the correct customer check-in link.');
      return;
    }
    CURRENT_BOAT_ID = boatId;
    state.entryMode = 'customer';
    if(window.isSpeedboat?.(boatId)){ location.replace('#book/' + boatId); return; }
    if(!['sender','receiver'].includes(state.role)) state.role = 'sender';
    const page = h.split('/')[2];
    state.tab = getRoleTabs().sender.some(x => x.id === page) ? page : 'start';
    return openBoat();
  }

  if(h === 'customer'){ renderCustomerHome(); return; }

  // Passengers: find a trip and book, or open a ticket. A signed-in person
  // comes back to their boat with the Back link or by opening the app again.
  if(['book', 't', 'my'].includes(h.split('/')[0])){ if(window.openPassengerPage) openPassengerPage(h.split('/')); else renderLandingPage(); return; }

  if(state.entryMode === 'internal' && INTERNAL_ROLES.includes(state.role)){
    if(getRoleTabs()[state.role].some(t => t.id === h)) state.tab = h;
    render();
    return;
  }
  if(state.entryMode === 'internal' && !INTERNAL_ROLES.includes(state.role) && h){
    render();
    return;
  }

  // Continuing navigation within an already-active customer session (tab
  // clicks, mode toggle, etc all just set location.hash to a plain tab id).
  if(state.entryMode === 'customer' && state.role){
    if(getRoleTabs()[state.role].some(t => t.id === h)) state.tab = h;
    render();
    return;
  }

  // Anything else unrecognized -- including the bare URL -- shows the
  // landing page rather than guessing at a boat to drop the visitor into.
  renderLandingPage();
}

window.addEventListener('hashchange', handleHash);
// The phone's Back from one side to another: no hashchange comes when more
// than the # differs.
let handledAt = '';
window.addEventListener('popstate', () => { if(handledAt && location.pathname !== handledAt) handleHash(); });

function tickClock(){
  updateHeaderLine();
}

// Tap-to-copy for every link box shown anywhere in the app (Owner Links,
// Staff Links, Manager Links, Customer Check-In Link, etc) -- one delegated
// listener covers all of them regardless of which screen renders them.
document.body.addEventListener('click', (e) => {
  const box = e.target.closest('.url-box');
  if(!box) return;
  const linkEl = box.querySelector('.u');
  if(!linkEl) return;
  const text = linkEl.textContent;
  const showCopied = () => {
    const label = box.querySelector('.tag-label');
    if(!label) return;
    const original = label.dataset.originalText || label.textContent;
    label.dataset.originalText = original;
    label.textContent = t('Copied!');
    label.style.color = 'var(--teal)';
    setTimeout(() => { label.textContent = original; label.style.color = ''; }, 1200);
  };
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(showCopied).catch(() => {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select();
      try{ document.execCommand('copy'); showCopied(); }catch(err){}
      ta.remove();
    });
  } else {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
    document.body.appendChild(ta); ta.select();
    try{ document.execCommand('copy'); showCopied(); }catch(err){}
    ta.remove();
  }
});

// Polling is the main data cost on a slow connection -- shipments carry
// embedded loading photos, so re-fetching them every few seconds on 3G
// both burns data and, worse, can queue up requests faster than 3G can
// finish them, which is what actually made the app feel broken rather
// than just slow. This: (1) skips starting a new poll while one is still
// in flight, (2) backs off the interval on a detected slow connection,
// and (3) skips entirely while offline instead of firing a doomed request.
//
// startPolling() is safe to call from any entry point that lands someone
// in the dispatch view, not just the bottom of init() -- it's idempotent
// (a second call is a no-op), which matters because several entry points
// (a returning owner's session resumed directly, and the org dashboard's
// "Open Dispatch" button that every freshly-signed-up boat goes through)
// used to skip polling setup entirely, leaving those sessions with no
// live updates from other devices until a manual reload.
let pollInFlight = false;
let pollingStarted = false;
let pollCycleCount = 0;
function currentPollIntervalMs(){
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const type = conn && conn.effectiveType;
  if(type === 'slow-2g' || type === '2g') return 45000;
  if(type === '3g') return 20000;
  return 8000;
}
async function pollCycle(){
  const boatId = CURRENT_BOAT_ID, role = state.role, saves = _saves;
  if(pollInFlight || !navigator.onLine || !boatId || !state.role || !['internal','customer'].includes(state.entryMode) || state.suspended){ scheduleNextPoll(); return; }
  pollInFlight = true;
  pollCycleCount++;
  try{
    if(state.entryMode === 'customer'){
      // Only the trip can change under a customer: is it still loading?
      const boat = await fetch(`${API_BASE}/api/public/boats/${boatId}`).then(r => r.ok ? r.json() : null).catch(() => null);
      if(!boat || state.entryMode !== 'customer' || boatId !== CURRENT_BOAT_ID) return;
      const trips = boat.trip ? [boat.trip] : [];
      if(JSON.stringify(trips) === JSON.stringify(state.trips)) return;
      state.trips = trips;
      if(!document.getElementById('panel').querySelector('form, #track-input')) render();
      return;
    }
    // Settings (routes, staff PINs, bank details, social links) change far
    // less often than shipments do -- checking it on every single poll
    // wastes a request almost every time for data that's usually
    // identical to what's already known. Only check every 5th cycle
    // (roughly every 40s on a fast connection, up to a few minutes on a
    // slow one) -- shipments still poll every cycle unchanged, since that
    // data genuinely does change often during active dispatch.
    const shouldCheckSettings = pollCycleCount % 5 === 1;
    // Trips are small and drive the whole Trip screen (at sea, arrived,
    // which cargo can be delivered), so every phone needs them each cycle.
    // null means the fetch failed or nothing is saved yet: keep what we have.
    const [liteShipments, freshTrips, freshSettings] = await Promise.all([
      loadShipmentsLite(),
      apiGet('trips', null),
      shouldCheckSettings ? apiGet('settings', null) : Promise.resolve(null)
    ]);
    if(boatId !== CURRENT_BOAT_ID || role !== state.role || saves !== _saves) return; // signed out, switched or changed something while waiting
    // The lite fetch deliberately omits photos -- merge in whatever
    // we already have locally before comparing/adopting, otherwise
    // every shipment would look "changed" purely because its photo
    // field is missing, not because anything real changed. The
    // tradeoff: if someone retakes a photo on another device, this
    // device won't pick up the new one via polling alone -- only a
    // full reload or an action that specifically re-fetches that
    // shipment will. Acceptable given how rarely photos get retaken
    // versus how often polling runs.
    const localPhotosById = {};
    state.shipments.forEach(s => { if(s.photo) localPhotosById[s.id] = s.photo; });
    const freshShipments = (liteShipments || state.shipments).map(s => localPhotosById[s.id] ? Object.assign({}, s, { photo: localPhotosById[s.id] }) : s);
    const shipmentsChanged = JSON.stringify(freshShipments) !== JSON.stringify(state.shipments);
    const newSettings = freshSettings && Object.assign({}, DEFAULT_SETTINGS, freshSettings);
    const settingsChanged = !!newSettings && JSON.stringify(newSettings) !== JSON.stringify(state.settings);
    const tripsChanged = Array.isArray(freshTrips) && JSON.stringify(freshTrips) !== JSON.stringify(state.trips);
    if(shipmentsChanged) state.shipments = freshShipments;
    if(tripsChanged) state.trips = freshTrips;
    if(settingsChanged) state.settings = newSettings;
    if(shipmentsChanged || tripsChanged || settingsChanged){
      const typingInField = document.activeElement && ['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName) && document.getElementById('panel').contains(document.activeElement);
      const hasOpenForm = typingInField || state.addCustomerOpen || !!document.getElementById('create-trip-btn') || !!document.getElementById('sf-form') || !!document.getElementById('deck-box') || !!document.getElementById('load-modal-overlay');
      if(settingsChanged) updateHeaderProBadge();
      if(state.role && !hasOpenForm && (state.tab === 'dashboard' || state.tab === 'shipments' || state.tab === 'track' || state.tab === 'settings')){ render(); }
      else if(state.role){ renderTabs(); }
    }
    if(pollCycleCount % 3 === 0) window.pollFleet?.().catch(e => console.error('fleet refresh failed', e));
    // Roughly every 20th poll cycle (a few minutes, not every single poll
    // -- checking timestamps doesn't need to happen that often for a
    // 3-hour threshold) check whether any delivered shipment's photo
    // retention window has passed.
    if(isTripLead() && pollCycleCount % 20 === 3){
      cleanupExpiredDeliveryPhotos().catch(e => console.error('photo cleanup failed', e));
    }
    // Same idea, offset to a different cycle so the two don't both fire at
    // once -- checks whether any delivered+paid shipment has passed its
    // 12-hour retention window and folds/removes it if so.
    if(isTripLead() && pollCycleCount % 20 === 13){
      cleanupCompletedShipments().catch(e => console.error('completed-shipment cleanup failed', e));
    }
  } finally {
    pollInFlight = false;
    scheduleNextPoll();
  }
}
function scheduleNextPoll(){
  setTimeout(pollCycle, currentPollIntervalMs());
}
function startPolling(){
  if(pollingStarted) return;
  pollingStarted = true;
  scheduleNextPoll();
}

async function init(){
  // In-app browsers (Viber, WhatsApp, Messenger, etc. opening a shared
  // link) run their own embedded webview with its own toolbar chrome,
  // which behaves differently from Safari/Chrome and can leave the page
  // scrolled to a stale position on first load, or settle its own chrome
  // height a moment after the page first paints. Both get corrected here.
  window.scrollTo(0, 0);

  const rawHash = pageHash();
  const [first, boatInLink] = rawHash.split('/');
  applyHomeScreenBranding(rawHash);
  let signInAgain = false;
  try{ signInAgain = !!sessionStorage.getItem(NOTICE_KEY); sessionStorage.removeItem(NOTICE_KEY); }catch(e){}

  // A refresh should never sign anybody out. Links that name a role only
  // pick up that role's saved session; #dashboard, #settings and so on only
  // occur mid-session, so they belong to whichever role was last active.
  // Customer links, sign-up and the admin page never use one.
  const linkRole = { [OWNER_HASH]:'owner', org:'owner', [INTERNAL_HASH]:'staff', [MANAGER_HASH]:'manager' }[first];
  const role = ['c','admin','signup','book','t','my','customer'].includes(first) ? null
    : linkRole || (rawHash === '' && loadSession('owner') ? 'owner' : loadLastActiveRole());
  if(first === 'admin'){
    state.entryMode = 'admin';
    const adminSession = loadAdminSession();
    if(adminSession){
      _tokens.admin = adminSession.token;
      state.adminAuthed = true;
      startAdminNotificationPolling();
    }
  } else if(role === 'owner' || (role && !linkRole)){
    const saved = readSavedSession(role);
    if(resumeSession(role, linkRole && first !== 'org' ? boatInLink : null)){
      if(state.entryMode === 'internal'){
        saveSession(role, state.staffName, CURRENT_BOAT_ID);
        if(getRoleTabs()[role].some(x => x.id === rawHash)) state.tab = rawHash;
        if(role !== 'owner' || !linkRole) history.replaceState(null, '', '#' + state.tab);
        await openBoat();
        hideStartupLoading();
        if(isTripLead()) resumeGpsTrackingIfAny();
        startApp();
        return;
      }
      history.replaceState(null, '', '#org');
    } else if(saved && saved.boatId){
      // Signed in before sessions existed: straight to the right sign-in.
      clearSession(role);
      signInAgain = true;
      history.replaceState(null, '', '#' + gateHash(role, saved.boatId));
    }
  }
  if(signInAgain){
    state.notice = state.orgError = 'Please sign in again.';
    try{ phoneGate.mobile = localStorage.getItem(STAFF_MOBILE) || ''; phoneGate.look = true; }catch(e){}
  }
  await handleHash();
  hideStartupLoading();
  startApp();
}
function startApp(){
  window.scrollTo(0, 0);
  setTimeout(() => { window.scrollTo(0, 0); setAppHeight(); }, 300);

  tickClock();
  setInterval(tickClock, 30000);
  startPolling();
}
// iOS Safari's address bar/toolbar showing or hiding changes the actual
// visible viewport height in ways 100vh (and even 100dvh, inconsistently)
// don't always track correctly, which is what caused the app shell to
// leave a blank gap above the bottom tab bar. Computing it directly and
// keeping it updated is the reliable fix. window.innerHeight alone isn't
// enough, though -- on iOS Safari it often doesn't change at all when the
// on-screen keyboard opens or closes (only the *visual* viewport does),
// which is exactly the moment that left vertically-centered screens like
// the login/gate forms looking shifted after typing. visualViewport
// tracks that correctly where it's available.
function setAppHeight(){
  const h = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
  document.documentElement.style.setProperty('--app-height', h + 'px');
}
setAppHeight();
window.addEventListener('resize', setAppHeight);
window.addEventListener('orientationchange', setAppHeight);
if(window.visualViewport){
  window.visualViewport.addEventListener('resize', setAppHeight);
}

// Most save actions (logging items, marking delivered, adding a customer,
// etc.) don't have their own try/catch around withFreshShipments/
// withFreshTrips -- on a total connection failure (after apiSet's own
// retries are exhausted) they'd fail completely silently: no error, no
// indication anything went wrong, the tap just seems to do nothing. This
// is a last-resort net so that never happens. It won't double up with
// spots that already catch their own errors (like the off-island delivery
// form), since a caught rejection never reaches here.
window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled promise rejection:', event.reason);
  alert('Something didn\'t save. Check your connection and try again.');
});

// Tapping the logo always refreshes the page at the exact URL currently
// open -- since the logged-in session (owner/staff/manager/customer)
// lives in the URL hash, the reload lands back in the same place, signed
// in, rather than resetting to a generic default screen. A fresh page
// load starts every scrollable panel at the top on its own, so this also
// covers "move to the top of the opened page" without any extra code.
document.getElementById('brand-logo-btn')?.addEventListener('click', () => {
  if(state.entryMode === 'customer' && state.role){ location.hash = 'c/' + CURRENT_BOAT_ID; return; }
  window.location.reload();
});

// Every <select> in the app opens this themed bottom-sheet list instead of
// the browser's own native picker popup (which can't be restyled to match
// the app -- that's an OS-drawn overlay, not something CSS reaches). This
// is wired once globally via event delegation on document, rather than
// per-element, since selects get torn down and recreated by innerHTML on
// every re-render -- delegation means new ones are covered automatically
// with no re-wiring needed anywhere else in the app.
// Shared by every dropdown in the app (both the plain <select> menus below
// and the island search popup further down): scrolls whichever field was
// tapped up to the top of the scrollable area first -- so there's room
// for the list (and, for text fields, the keyboard) underneath it -- then
// pins the dropdown directly below that field at the same width, sized to
// fit in whatever space is actually left above the keyboard/screen edge.
function scrollFieldToTop(field){
  const scrollable = document.getElementById('panel') || document.getElementById('gate-area');
  if(!scrollable) return;
  const fieldRect = field.getBoundingClientRect();
  const scrollableRect = scrollable.getBoundingClientRect();
  const offset = fieldRect.top - scrollableRect.top - Math.max(14, parseFloat(getComputedStyle(scrollable).scrollPaddingTop) || 0); // below the top bar
  if(Math.abs(offset) > 2) scrollable.scrollTop += offset;
}
let _anchoredDropdownMenu = null;
let _anchoredDropdownField = null;
let _anchoredDropdownPositionFn = null;
function positionAnchoredDropdown(menu, field){
  const r = field.getBoundingClientRect();
  const vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
  menu.style.left = Math.max(8, r.left) + 'px';
  menu.style.width = r.width + 'px';
  menu.style.top = (r.bottom + 6) + 'px';
  menu.style.maxHeight = Math.max(120, vh - (r.bottom + 6) - 10) + 'px';
}
// Locking here (rather than in each individual open function) covers
// every dropdown that goes through this shared anchoring -- plain
// <select> menus and the island search popup alike -- in one place.
// unlockBodyScroll is only called when a dropdown was actually open
// (see the guard below), so the many defensive "close before opening a
// new one" calls elsewhere don't unbalance the shared lock count.
// positionFn defaults to positionAnchoredDropdown (the plain "match the
// field's own width" layout used by <select>/date/time pickers) but
// callers with their own sizing -- openAppMenu/openAdminMenu's fixed-260px
// hamburger menu, which is wider than the button it hangs off -- pass
// their own (positionAppMenu) so repositionAnchoredDropdown() below
// re-runs the SAME formula the menu was opened with, not the generic one.
// Before this, any viewport resize (iOS's address bar collapsing/
// expanding on scroll fires this even with no keyboard involved) while
// the hamburger menu was open would silently reposition/resize it as if
// it were a field-width dropdown -- shrinking it down to the button's
// own ~38px width while its text still filled the original 260px, which
// is exactly what "the hamburger menu looks cut off/overflowing" was.
function setAnchoredDropdown(menu, field, positionFn){
  _anchoredDropdownMenu = menu;
  _anchoredDropdownField = field;
  _anchoredDropdownPositionFn = positionFn || positionAnchoredDropdown;
  lockBodyScroll();
}
function clearAnchoredDropdown(){
  if(_anchoredDropdownMenu) unlockBodyScroll();
  _anchoredDropdownMenu = null;
  _anchoredDropdownField = null;
  _anchoredDropdownPositionFn = null;
}
// The keyboard opening/closing (or the address bar showing/hiding) changes
// how much room is actually available below the field -- re-run the same
// positioning whenever that happens so the dropdown never ends up
// stranded behind the keyboard or cut off. Repositioning on scroll of the
// card itself is handled separately, together with the date/time pickers,
// by repositionOpenPickers further down.
function repositionAnchoredDropdown(){
  if(_anchoredDropdownMenu && _anchoredDropdownField && _anchoredDropdownMenu.isConnected){
    (_anchoredDropdownPositionFn || positionAnchoredDropdown)(_anchoredDropdownMenu, _anchoredDropdownField);
  }
}
if(window.visualViewport){
  window.visualViewport.addEventListener('resize', repositionAnchoredDropdown);
}

function openCustomSelectMenu(select){
  closeCustomSelectMenu();
  select.classList.add('select-open');
  const options = Array.from(select.options).filter(o => !o.hidden);
  if(!options.length) { select.classList.remove('select-open'); return; }
  scrollFieldToTop(select);
  const overlay = document.createElement('div');
  overlay.className = 'custom-select-overlay';
  overlay.id = 'custom-select-overlay';
  const menu = document.createElement('div');
  menu.className = 'custom-select-menu';
  const labelEl = select.id ? document.querySelector(`label[for="${select.id}"]`) : null;
  const title = (labelEl && labelEl.textContent.trim()) || (select.previousElementSibling && select.previousElementSibling.tagName === 'LABEL' ? select.previousElementSibling.textContent.trim() : '');
  menu.innerHTML = (title ? `<div class="custom-select-title">${escapeHtml(title)}</div>` : '') + options.map((o, idx) => `
    <button type="button" class="custom-select-option${o.value === select.value ? ' selected' : ''}" data-idx="${idx}" ${o.disabled ? 'disabled' : ''}>
      <span>${escapeHtml(o.text)}</span>
      ${o.value === select.value ? '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}
    </button>
  `).join('');
  overlay.appendChild(menu);
  document.body.appendChild(overlay);
  positionAnchoredDropdown(menu, select);
  setAnchoredDropdown(menu, select);
  overlay.addEventListener('click', (e) => { if(e.target === overlay) closeCustomSelectMenu(); });
  menu.querySelectorAll('.custom-select-option').forEach(btn => {
    btn.addEventListener('click', () => {
      if(btn.disabled) return;
      const opt = options[Number(btn.dataset.idx)];
      select.value = opt.value;
      closeCustomSelectMenu();
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
}
function closeCustomSelectMenu(){
  document.querySelectorAll('select.select-open').forEach(s => s.classList.remove('select-open'));
  document.getElementById('custom-select-overlay')?.remove();
  clearAnchoredDropdown();
}
function isEnhanceableSelect(target){
  return target && target.tagName === 'SELECT' && !target.disabled ? target : null;
}
function isEnhanceableDateInput(target){
  return target && target.tagName === 'INPUT' && target.type === 'date' && !target.disabled ? target : null;
}
function fmtISODate(d){
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
let _datePickerViewDate = null;
let _datePickerResizeHandler = null;
function openDatePicker(input){
  closeDatePicker();
  scrollFieldToTop(input);
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.className = 'custom-select-overlay';
  overlay.id = 'date-picker-overlay';
  const menu = document.createElement('div');
  menu.className = 'custom-select-menu date-picker-menu';
  overlay.appendChild(menu);
  document.body.appendChild(overlay);
  overlay.addEventListener('mousedown', (e) => {
    if(e.target !== overlay) return;
    e.preventDefault();
    closeDatePicker();
  });

  const existing = input.value ? new Date(input.value + 'T00:00:00') : null;
  _datePickerViewDate = (existing && !isNaN(existing)) ? new Date(existing.getFullYear(), existing.getMonth(), 1) : (() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); })();

  // A calendar grid needs real width to be usable -- unlike the plain
  // dropdowns, it isn't matched to the (often narrow, native-sized) date
  // field's own width, just anchored under its left edge and clamped to
  // fit the screen.
  const positionCalendar = () => {
    const r = input.getBoundingClientRect();
    const vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
    const width = Math.min(320, window.innerWidth - 16);
    let left = r.left;
    if(left + width > window.innerWidth - 8) left = window.innerWidth - 8 - width;
    if(left < 8) left = 8;
    menu.style.left = left + 'px';
    menu.style.width = width + 'px';
    menu.style.top = (r.bottom + 6) + 'px';
    menu.style.maxHeight = Math.max(220, vh - (r.bottom + 6) - 10) + 'px';
  };

  const redraw = () => {
    const y = _datePickerViewDate.getFullYear(), m = _datePickerViewDate.getMonth();
    const monthLabel = _datePickerViewDate.toLocaleString('en-US', { month: 'long', year: 'numeric' });
    const firstDow = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const todayStr = fmtISODate(new Date());
    const selectedStr = input.value || '';
    let cells = '';
    for(let i = 0; i < firstDow; i++) cells += `<button type="button" class="dp-day" disabled></button>`;
    for(let d = 1; d <= daysInMonth; d++){
      const dateStr = fmtISODate(new Date(y, m, d));
      const isToday = dateStr === todayStr;
      const isSelected = dateStr === selectedStr;
      cells += `<button type="button" class="dp-day${isToday ? ' dp-today' : ''}${isSelected ? ' dp-selected' : ''}" data-date="${dateStr}">${d}</button>`;
    }
    menu.innerHTML = `
      <div class="dp-header">
        <button type="button" class="dp-nav-btn" id="dp-prev">\u2039</button>
        <span class="dp-month">${escapeHtml(monthLabel)}</span>
        <button type="button" class="dp-nav-btn" id="dp-next">\u203a</button>
      </div>
      <div class="dp-weekdays"><span>S</span><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span></div>
      <div class="dp-days">${cells}</div>
      <div class="dp-footer">
        <button type="button" id="dp-clear">${t("Clear")}</button>
        <button type="button" id="dp-close">Close</button>
      </div>
    `;
    menu.querySelector('#dp-prev').addEventListener('mousedown', (e) => { e.preventDefault(); _datePickerViewDate = new Date(y, m - 1, 1); redraw(); });
    menu.querySelector('#dp-next').addEventListener('mousedown', (e) => { e.preventDefault(); _datePickerViewDate = new Date(y, m + 1, 1); redraw(); });
    menu.querySelectorAll('[data-date]').forEach(btn => btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      input.value = btn.dataset.date;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      closeDatePicker();
    }));
    menu.querySelector('#dp-clear').addEventListener('mousedown', (e) => {
      e.preventDefault();
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      closeDatePicker();
    });
    menu.querySelector('#dp-close').addEventListener('mousedown', (e) => { e.preventDefault(); closeDatePicker(); });
  };
  redraw();
  positionCalendar();
  _datePickerResizeHandler = positionCalendar;
  window.addEventListener('resize', _datePickerResizeHandler);
  if(window.visualViewport) window.visualViewport.addEventListener('resize', _datePickerResizeHandler);
}
function closeDatePicker(){
  const existedBefore = !!document.getElementById('date-picker-overlay');
  document.getElementById('date-picker-overlay')?.remove();
  if(_datePickerResizeHandler){
    window.removeEventListener('resize', _datePickerResizeHandler);
    if(window.visualViewport) window.visualViewport.removeEventListener('resize', _datePickerResizeHandler);
    _datePickerResizeHandler = null;
  }
  if(existedBefore) unlockBodyScroll();
}

function isEnhanceableTimeInput(target){
  return target && target.tagName === 'INPUT' && target.type === 'time' && !target.disabled ? target : null;
}
let _timePickerHour = 12, _timePickerMinute = 0, _timePickerAmPm = 'AM';
let _timePickerResizeHandler = null;
function openTimePicker(input){
  closeTimePicker();
  scrollFieldToTop(input);
  lockBodyScroll();
  const overlay = document.createElement('div');
  overlay.className = 'custom-select-overlay';
  overlay.id = 'time-picker-overlay';
  const menu = document.createElement('div');
  menu.className = 'custom-select-menu time-picker-menu';
  overlay.appendChild(menu);
  document.body.appendChild(overlay);
  overlay.addEventListener('mousedown', (e) => {
    if(e.target !== overlay) return;
    e.preventDefault();
    closeTimePicker();
  });

  let h24 = new Date().getHours(), m = new Date().getMinutes();
  if(input.value && /^\d{2}:\d{2}$/.test(input.value)){
    const [hh, mm] = input.value.split(':').map(Number);
    h24 = hh; m = mm;
  }
  _timePickerAmPm = h24 >= 12 ? 'PM' : 'AM';
  _timePickerHour = h24 % 12; if(_timePickerHour === 0) _timePickerHour = 12;
  _timePickerMinute = m;

  const positionPicker = () => {
    const r = input.getBoundingClientRect();
    const vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
    const width = Math.min(260, window.innerWidth - 16);
    let left = r.left;
    if(left + width > window.innerWidth - 8) left = window.innerWidth - 8 - width;
    if(left < 8) left = 8;
    menu.style.left = left + 'px';
    menu.style.width = width + 'px';
    menu.style.top = (r.bottom + 6) + 'px';
    menu.style.maxHeight = Math.max(220, vh - (r.bottom + 6) - 10) + 'px';
  };

  // Row/wheel sizing shared between the CSS (via inline custom
  // properties) and the JS scroll math below, so the two never drift
  // apart if either changes.
  const TP_ROW_H = 44;
  const TP_WHEEL_ROWS = 5;
  const TP_WHEEL_H = TP_ROW_H * TP_WHEEL_ROWS;

  const buildCol = (colId, items, fmt) => `
    <div class="tp-col" data-tp-col="${colId}">
      <div class="tp-pad"></div>
      ${items.map(v => `<div class="tp-item" data-tp-val="${v}">${fmt(v)}</div>`).join('')}
      <div class="tp-pad"></div>
    </div>
  `;

  // Wires one wheel column: keeps the row nearest the fixed center
  // highlight visually "selected" (larger/brighter, dimming with
  // distance) as it scrolls, snaps via native CSS scroll-snap, and
  // reports the settled value back once scrolling stops. Tapping a row
  // scrolls it to center rather than selecting it immediately, matching
  // how a real spinning wheel behaves.
  const wireWheelCol = (colEl, items, onSettle) => {
    let raf = null;
    let settleTimer = null;
    const applyStyles = () => {
      const idx = Math.max(0, Math.min(items.length - 1, Math.round(colEl.scrollTop / TP_ROW_H)));
      colEl.querySelectorAll('.tp-item').forEach((el, i) => {
        const dist = Math.abs(i - idx);
        el.classList.toggle('tp-center', dist === 0);
        el.style.opacity = dist === 0 ? '1' : dist === 1 ? '0.55' : dist === 2 ? '0.3' : '0.12';
      });
      return idx;
    };
    colEl.addEventListener('scroll', () => {
      if(!raf) raf = requestAnimationFrame(() => { raf = null; applyStyles(); });
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => onSettle(items[applyStyles()]), 90);
    }, { passive: true });
    colEl.querySelectorAll('.tp-item').forEach((el, i) => {
      el.addEventListener('click', () => colEl.scrollTo({ top: i * TP_ROW_H, behavior: 'smooth' }));
    });
    return applyStyles;
  };

  const redraw = () => {
    const hours = Array.from({length: 12}, (_,i) => i+1);
    const minutes = Array.from({length: 60}, (_,i) => i);
    menu.innerHTML = `
      <div class="tp-wheel" style="--tp-row-h:${TP_ROW_H}px;--tp-wheel-h:${TP_WHEEL_H}px;">
        <div class="tp-highlight"></div>
        <div class="tp-columns">
          ${buildCol('hour', hours, v => v)}
          ${buildCol('minute', minutes, v => String(v).padStart(2,'0'))}
          ${buildCol('ampm', ['AM','PM'], v => v)}
        </div>
      </div>
      <div class="dp-footer">
        <button type="button" id="tp-clear">Clear</button>
        <button type="button" id="tp-done">Done</button>
      </div>
    `;
    const hourCol = menu.querySelector('[data-tp-col="hour"]');
    const minuteCol = menu.querySelector('[data-tp-col="minute"]');
    const ampmCol = menu.querySelector('[data-tp-col="ampm"]');
    const applyHour = wireWheelCol(hourCol, hours, v => { _timePickerHour = v; });
    const applyMinute = wireWheelCol(minuteCol, minutes, v => { _timePickerMinute = v; });
    const applyAmpm = wireWheelCol(ampmCol, ['AM','PM'], v => { _timePickerAmPm = v; });

    document.getElementById('tp-clear').addEventListener('mousedown', (e) => {
      e.preventDefault();
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      closeTimePicker();
    });
    document.getElementById('tp-done').addEventListener('mousedown', (e) => {
      e.preventDefault();
      let h = _timePickerHour % 12;
      if(_timePickerAmPm === 'PM') h += 12;
      input.value = `${String(h).padStart(2,'0')}:${String(_timePickerMinute).padStart(2,'0')}`;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      closeTimePicker();
    });

    // Jump each column straight to its current selection (instant, no
    // animation) rather than always starting scrolled to the top --
    // most of the time the field already has a value, and hunting for
    // it near the bottom of a 60-row minute list every time it opens
    // would be tedious.
    requestAnimationFrame(() => {
      hourCol.scrollTop = hours.indexOf(_timePickerHour) * TP_ROW_H;
      minuteCol.scrollTop = _timePickerMinute * TP_ROW_H;
      ampmCol.scrollTop = (_timePickerAmPm === 'PM' ? 1 : 0) * TP_ROW_H;
      applyHour(); applyMinute(); applyAmpm();
    });
  };
  redraw();
  positionPicker();
  _timePickerResizeHandler = positionPicker;
  window.addEventListener('resize', _timePickerResizeHandler);
  if(window.visualViewport) window.visualViewport.addEventListener('resize', _timePickerResizeHandler);
}
function closeTimePicker(){
  const existedBefore = !!document.getElementById('time-picker-overlay');
  document.getElementById('time-picker-overlay')?.remove();
  if(_timePickerResizeHandler){
    window.removeEventListener('resize', _timePickerResizeHandler);
    if(window.visualViewport) window.visualViewport.removeEventListener('resize', _timePickerResizeHandler);
    _timePickerResizeHandler = null;
  }
  if(existedBefore) unlockBodyScroll();
}

// touchstart is what actually needs intercepting on iOS Safari -- calling
// preventDefault here (before the browser has decided to focus/open the
// native picker) is what stops that native popup from ever appearing, and
// also suppresses the synthetic mousedown/click that would otherwise
// follow, so this alone covers real devices.
document.addEventListener('touchstart', (e) => {
  const sel = isEnhanceableSelect(e.target);
  if(sel){ e.preventDefault(); openCustomSelectMenu(sel); return; }
  const dateInput = isEnhanceableDateInput(e.target);
  if(dateInput){ e.preventDefault(); openDatePicker(dateInput); return; }
  const timeInput = isEnhanceableTimeInput(e.target);
  if(timeInput){ e.preventDefault(); openTimePicker(timeInput); return; }
}, { passive: false, capture: true });
// mousedown covers non-touch input (desktop browser, trackpad, mouse) --
// touch devices won't also fire this once touchstart above has already
// preventDefault-ed the gesture, so the two don't double-open the menu.
document.addEventListener('mousedown', (e) => {
  const sel = isEnhanceableSelect(e.target);
  if(sel){ e.preventDefault(); openCustomSelectMenu(sel); return; }
  const dateInput = isEnhanceableDateInput(e.target);
  if(dateInput){ e.preventDefault(); openDatePicker(dateInput); return; }
  const timeInput = isEnhanceableTimeInput(e.target);
  if(timeInput){ e.preventDefault(); openTimePicker(timeInput); return; }
}, true);

// Every themed dropdown/popup above (select menus, the
// date picker, the time picker) is `position:fixed` and anchored to its
// field's on-screen coordinates only at the moment it opens. That's fine
// for keyboard/viewport changes (already handled via each one's resize
// listener), but scrolling the page itself -- e.g. the Home screen's
// trip-summary panel, which is taller than the screen -- moves the field
// out from under a popup that stays put, since nothing re-runs the
// positioning on scroll. Re-running all of them together on every scroll
// of the app's actual scroll container(s) keeps whichever popup is open
// pinned directly under its field the whole time, same as it looks the
// moment it opens.
function repositionOpenPickers(){
  repositionAnchoredDropdown();
  if(_datePickerResizeHandler) _datePickerResizeHandler();
  if(_timePickerResizeHandler) _timePickerResizeHandler();
}
document.getElementById('panel')?.addEventListener('scroll', repositionOpenPickers, { passive: true });
document.getElementById('gate-area')?.addEventListener('scroll', repositionOpenPickers, { passive: true });
window.addEventListener('scroll', repositionOpenPickers, { passive: true });

// iOS Safari's elastic bounce/rubber-band effect can still visually pan
// the whole viewport on a touch-drag even with overflow:hidden set on
// html/body/.shell (see the mobile media query above) -- that bounce is
// a viewport-level effect the OS applies, not something purely governed
// by CSS overflow, so it needed its own guard. This lets a drag that
// starts inside any genuinely scrollable element (.panel, #gate-area, or
// any open popup/dropdown menu with its own overflow-y:auto and content
// taller than its box) scroll normally, and blocks everything else --
// a drag starting on the header, the bottom nav, or plain background --
// which is what used to read as "the background is still scrollable".
// This also has to recognize HORIZONTALLY-scrollable rows (overflow-x,
// e.g. .filter-scroll-row's "Awaiting load / Loaded / In Transit / ..."
// chips on the dashboard) -- it originally only ever checked overflow-y,
// so a sideways drag on that row matched nothing in the loop below and
// fell through to the final preventDefault(), silently swallowing the
// gesture. That happened on every role's dashboard (owner, manager,
// staff alike, since they all share this one listener and the same
// dashboard markup) -- it just tended to get noticed on the staff end
// first, since Dashboard/that chip row is staff's main (often only)
// screen. Checking both axes here fixes it everywhere at once.
document.addEventListener('touchmove', (e) => {
  let el = e.target;
  while(el && el !== document.body){
    const style = window.getComputedStyle(el);
    const scrollsY = (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
    const scrollsX = (style.overflowX === 'auto' || style.overflowX === 'scroll') && el.scrollWidth > el.clientWidth;
    if(scrollsY || scrollsX){
      return;
    }
    el = el.parentElement;
  }
  e.preventDefault();
}, { passive: false });

applyStaticTranslations();

init();
