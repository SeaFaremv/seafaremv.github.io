// This page never works inside a page of somebody else.
if(window.top !== window.self){ document.documentElement.style.setProperty('display', 'none', 'important'); window.stop(); }
// Three addresses, one page: /fleet/ for owners and staff, /customer/ for
// customers and /admin/ for the super admin. The index.html in each of those
// folders comes here with ?side=, and the address is put right before
// anything loads. A link to the bare site (#c/..., #staff/...) goes to the
// side it belongs to, so old links and printed QR codes keep working.
const SIDES = ['fleet', 'customer', 'admin'];
function sideOf(hash, now){
  const first = hash.split('/')[0];
  if(first === 'admin') return 'admin';
  if(['c', 'book', 't', 'my', 'customer'].includes(first)) return 'customer';
  return first ? 'fleet' : now || 'fleet';
}
// What to show: the part after #, or the first page of this side.
function pageHash(){
  const hash = location.hash.replace('#', ''), side = location.pathname.split('/')[1];
  return hash || (side === 'admin' || side === 'customer' ? side : '');
}
function putOnSide(){
  const asked = (location.search.match(/[?&]side=(\w+)/) || [])[1], now = [asked, location.pathname.split('/')[1]].find(x => SIDES.includes(x));
  let hash = location.hash.replace('#', '');
  const side = sideOf(hash, now);
  if(hash === side && side !== 'fleet') hash = ''; // /admin/#admin is /admin/
  const to = `/${side}/${hash ? '#' + hash : ''}`;
  if(to !== location.pathname + location.search + location.hash) history.replaceState(history.state, '', to);
}
const siteLink = hash => `${location.origin}/${sideOf(hash)}/${hash === 'customer' ? '' : '#' + hash}`;
putOnSide();
// The app on the home screen opens the side it was added from, for staff,
// managers and agents their own sign-in. A manager's sign-in names the boat, so
// on an iPhone theirs has no manifest: it then keeps the address of the page.
const HOME_APPS = {
  owner: ['seePlan', 'manifest'], staff: ['seePlan Staff', 'manifest-staff'], manager: ['seePlan Manager', 'manifest-manager'],
  agent: ['seePlan Agent', 'manifest-agent'], customer: ['seePlan Customer', 'manifest-customer'], admin: ['seePlan Super Admin', 'manifest-admin'],
};
const onIphone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function homeEnd(){
  const hash = pageHash(), first = hash.split('/')[0];
  if(['admin', 'agent', 'staff', 'manager'].includes(first)) return first;
  if(sideOf(hash) === 'customer') return 'customer';
  if(['owner', 'org', 'signup'].includes(first)) return 'owner';
  // A page inside the app: whoever is signed in.
  try{
    const role = localStorage.getItem('cfl_last_active_role_v1');
    return ['staff', 'manager'].includes(role) && !(hash === '' && (sessionStorage.getItem('cfl_session_owner_v1') || localStorage.getItem('cfl_session_owner_v1'))) ? role : 'owner';
  }catch(e){ return 'owner'; }
}
// An iPhone keeps the first manifest of a page, so this is here from the start.
// To install for somebody else than the page was opened for, the page starts
// again (see install.js), and this says for whom: 'staff', 'manager/<boat>'.
let installFor = '';
try{ installFor = sessionStorage.getItem('seafare_install') || ''; }catch(e){ /* no storage */ }
const homeFirst = installFor.split('/')[0] || homeEnd();
function putHomeScreen(){
  const end = installFor ? homeFirst : homeEnd(), [title, file] = HOME_APPS[end];
  let name = document.querySelector('meta[name="apple-mobile-web-app-title"]'), link = document.getElementById('webapp-manifest-link');
  if(!name){ name = document.createElement('meta'); name.name = 'apple-mobile-web-app-title'; document.head.append(name); }
  if(name.content !== title) name.content = title;
  if(end === 'manager' && onIphone()){ link?.remove(); return; }
  if(!link){ link = document.createElement('link'); Object.assign(link, { rel: 'manifest', id: 'webapp-manifest-link' }); }
  if(link.getAttribute('href') !== `/${file}.json`) link.setAttribute('href', `/${file}.json`);
  if(!link.isConnected) document.head.append(link);
}
putHomeScreen();
// An Android phone says when it can install the app. Kept for the Install button.
let installAsk = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installAsk = e; window.installReady?.(); });
// Light or dark is a choice of this phone, for every page of the app. Light
// until somebody chooses dark. Set here, before anything is drawn.
const THEME_KEY = 'seafare_theme';
function darkChosen(){ try{ return localStorage.getItem(THEME_KEY) === 'dark'; }catch(e){ return false; } }
function putTheme(dark){
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#08191C' : '#2FD1C5');
}
putTheme(darkChosen());
document.addEventListener('DOMContentLoaded', () => putTheme(darkChosen()));
// A newer app. A phone keeps the page for some minutes, and an app on the home
// screen stays open for days, so it asks when it opens and when somebody comes
// back to it. Just opened it starts again by itself; later it only offers to,
// because something may be half filled in.
const APP_VERSION = (/[?&]v=(\d+)/.exec(document.currentScript.src) || [])[1];
let versionAt = 0, pageUsed = false;
for(const what of ['pointerdown', 'keydown']) addEventListener(what, () => { pageUsed = true; }, { capture: true, once: true });
async function lookForNewer(){
  if(!APP_VERSION || document.visibilityState !== 'visible' || Date.now() - versionAt < 60000) return;
  versionAt = Date.now();
  let now;
  try{
    // The address the page comes from: asking for it again also renews the kept copy.
    const page = await fetch(`/?side=${location.pathname.split('/')[1]}`, { cache: 'reload' });
    now = page.ok && (/start\.js\?v=(\d+)/.exec(await page.text()) || [])[1];
  }catch(e){ versionAt = 0; return; }
  if(!(Number(now) > Number(APP_VERSION))) return;
  let tried = now;
  try{ tried = sessionStorage.getItem('seafare_newer'); sessionStorage.setItem('seafare_newer', now); }catch(e){ /* no storage: only offer it */ }
  if(!pageUsed && tried !== now){ location.reload(); return; }
  if(document.getElementById('newer-app')) return;
  const bar = document.createElement('button');
  bar.id = 'newer-app'; bar.type = 'button';
  bar.innerHTML = '<span>The app has a new version</span><b>Update</b>';
  bar.addEventListener('click', () => location.reload());
  document.body.append(bar);
}
document.addEventListener('DOMContentLoaded', lookForNewer);
document.addEventListener('visibilitychange', lookForNewer);
addEventListener('pageshow', lookForNewer);
