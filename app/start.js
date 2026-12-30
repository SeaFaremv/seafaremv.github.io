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
// The home screen icon opens the side it was added from. These are here from
// the start: an iPhone keeps the first manifest of a page.
function putHomeScreen(){
  const side = location.pathname.split('/')[1], own = side === 'admin' || side === 'customer' ? side : '';
  const name = document.createElement('meta'), link = document.createElement('link');
  name.name = 'apple-mobile-web-app-title';
  name.content = { admin: 'seePlan Super Admin', customer: 'seePlan Customer' }[own] || 'seePlan';
  Object.assign(link, { rel: 'manifest', id: 'webapp-manifest-link', href: own ? `/manifest-${own}.json` : '/manifest.json' });
  document.head.append(name, link);
}
putHomeScreen();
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
