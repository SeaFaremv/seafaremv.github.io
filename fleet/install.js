// Install: the button beside the bell, on a phone that opened the app in a
// browser. An Android phone installs it from there; an iPhone has no such way,
// so it shows the steps. Which app it is follows from who uses it (HOME_APPS).

const INSTALLED = 'seafare_installed_v1'; // for whom it is on this phone
const HOME_LINES = {
  owner: 'Opens on the sign-in for owners.', staff: 'Opens on the sign-in for staff.', manager: 'Opens on the sign-in for managers.',
  agent: 'Opens on the sign-in for agents.', customer: 'Book speedboats and see your tickets.', admin: 'Opens on the sign-in for the Super Admin.',
};
const onAndroid = () => /Android/.test(navigator.userAgent);
// Inside WhatsApp, Viber, Facebook and so on: a page there can't be installed.
const inOtherApp = () => /; wv\)|FBAN|FBAV|Instagram|Viber|WhatsApp/.test(navigator.userAgent) || (onIphone() && !/Safari\//.test(navigator.userAgent));
const markInstalled = (end, on) => keep(INSTALLED, { ...kept(INSTALLED, {}), [end]: on });
const managerBoat = () => (/^manager\/([^/]+)/.exec(pageHash()) || [])[1] || (state.role === 'manager' && CURRENT_BOAT_ID) || lastManagerBoat() || '';
function drawInstall(){
  const button = document.getElementById('header-install');
  button.hidden = !(onIphone() || onAndroid()) || fromHomeScreen() || !!kept(INSTALLED, {})[homeEnd()];
  if(!button.hidden && !button.firstChild) button.innerHTML = `${uiIcon('install')}<span>${t('Install')}</span>`;
}
function openInstall(){
  const end = homeEnd();
  if(end === homeFirst) return showInstall(end);
  // The phone took the page for somebody else's: start again as this one.
  try{ sessionStorage.setItem('seafare_install', end === 'manager' ? `manager/${managerBoat()}` : end); }catch(e){ return showInstall(end); }
  location.reload();
}
function installSteps(){
  if(inOtherApp()) return [['globe', tf('Open this page in {browser}. It can\u2019t be installed from inside another app.', { browser: onIphone() ? 'Safari' : 'Chrome' })], ['install', t('Tap Install there.')]];
  if(onIphone()) return [['share', t('Tap the Share button of the browser. If you don\u2019t see it, tap the three dots first.')], ['addhome', t('Scroll down and tap Add to Home Screen.')], ['check', t('Tap Add. Then open seePlan from your Home Screen and sign in there.')]];
  return [['dots', t('Tap the three dots at the top of the browser.')], ['install', t('Tap Install app or Add to Home screen.')], ['check', t('Tap Install. Then open seePlan from your home screen.')]];
}
function showInstall(end){
  document.getElementById('install-app')?.remove();
  const overlay = document.createElement('div'), boat = end === 'manager' ? managerBoat() : '', at = location.href;
  const link = `${location.origin}/${boat ? `fleet/#manager/${boat}` : { owner: 'fleet', admin: 'admin' }[end] || end}${boat ? '' : '/'}`;
  overlay.id = 'install-app';
  overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2150;display:flex;align-items:center;justify-content:center;padding:20px;';
  const draw = () => {
    const now = !!installAsk && !inOtherApp();
    overlay.innerHTML = `<div class="panel" role="dialog" aria-modal="true" aria-labelledby="install-title">
      <div class="install-head"><img src="/icon-192.png?v=2" alt="" width="52" height="52"><div><h3 id="install-title">${esc(tf(onIphone() ? 'Add {app} to your Home Screen' : 'Install {app}', { app: HOME_APPS[end][0] }))}</h3><p class="sub">${t(HOME_LINES[end])}</p></div></div>
      ${now ? '' : `<ol class="install-steps">${installSteps().map(([icon, words]) => `<li>${uiIcon(icon)}<span>${esc(words)}</span></li>`).join('')}</ol>`}
      <div class="trip-main">
        ${now ? `<button type="button" class="btn btn-primary" data-install="now">${t('Install')}</button>` : inOtherApp() ? `<button type="button" class="btn btn-primary" data-install="copy">${t('Copy the link')}</button>` : `<button type="button" class="btn btn-primary" data-install="done">${t('I added it')}</button>`}
        <button type="button" class="btn btn-ghost" data-install="close">${t('Not now')}</button>
      </div></div>`;
  };
  const close = () => { overlay.remove(); unlockBodyScroll(); if(location.href !== at) history.replaceState(history.state, '', at); };
  overlay.addEventListener('click', async e => {
    const what = e.target === overlay ? 'close' : e.target.closest('[data-install]')?.dataset.install;
    if(!what) return;
    if(what === 'copy') return copyText(link);
    if(what === 'now'){
      const ask = installAsk;
      installAsk = null; // it works once
      close(); ask.prompt();
      if((await ask.userChoice).outcome === 'accepted'){ markInstalled(end, true); drawInstall(); showToast(t('Installing. seePlan will be on your home screen soon.')); }
      return;
    }
    if(what === 'done'){ markInstalled(end, true); drawInstall(); }
    close();
  });
  overlay.redraw = draw; draw();
  lockBodyScroll(); document.body.append(overlay);
  // Without a manifest an iPhone keeps the address of the page (see start.js).
  if(boat && onIphone()) history.replaceState(history.state, '', `#manager/${boat}`);
}
// The phone says it can install: so it is not on it, or not any more.
function installReady(){
  if(kept(INSTALLED, {})[homeFirst]) markInstalled(homeFirst, false);
  drawInstall(); document.getElementById('install-app')?.redraw();
}
if(installAsk) installReady();
addEventListener('appinstalled', () => { markInstalled(homeFirst, true); drawInstall(); });
addEventListener('hashchange', drawInstall);
document.getElementById('header-install').addEventListener('click', openInstall);
document.addEventListener('DOMContentLoaded', () => {
  drawInstall();
  if(!installFor) return;
  // The page started again for this: go on once it is there.
  try{ sessionStorage.removeItem('seafare_install'); }catch(e){}
  const timer = setInterval(() => { if(document.getElementById('startup-loading')?.offsetHeight) return; clearInterval(timer); showInstall(homeFirst); }, 200);
});
