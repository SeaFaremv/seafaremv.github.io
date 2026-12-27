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
  if(['c', 'book', 't', 'my', 'agent', 'customer'].includes(first)) return 'customer';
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
