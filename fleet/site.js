/* The website for the boat side on a computer (site.css): a menu at the side
   with every page, and the settings on a page of their own. Phones and tablets
   keep the app as it is, and so do customers and the super admin. */
const siteWide = matchMedia('(min-width:1024px)');
function siteOn(){ return siteWide.matches && state.entryMode === 'internal' && INTERNAL_ROLES.includes(state.role) && document.getElementById('tabs').style.display !== 'none'; }

// Which line of the menu is open.
function siteNow(){
  const lead = state.role !== 'staff';
  if(!lead) return state.tab;
  if(state.tab === 'settings') return ['reports', 'customers', 'setup'].includes(state.settingsTab) && !gearLabel() ? state.settingsTab : 'settings';
  if(state.tab === 'fleet' && fleet.record && ['fuel', 'faults'].includes(fleet.view) && !fleet.form?.fromMore) return fleet.view;
  if(state.tab === 'people' && staff.view === 'roster') return 'roster';
  if(document.querySelector('#tabs [data-tab=settings].active') && !document.querySelector(`#side-more [data-go="${state.tab}"]`)) return 'settings';
  return state.tab;
}
let siteMenu = '';
function drawSite(){
  const on = siteOn(), more = document.getElementById('side-more');
  document.body.classList.toggle('site', on);
  if(on) document.body.classList.remove('site-gate');
  more.hidden = !on || state.role === 'staff';
  if(more.hidden){ siteMenu = ''; more.innerHTML = ''; return; }
  const html = `${moreGroups(true).map(([title, rows]) => `<h3>${t(title)}</h3>${rows.join('')}`).join('')}
    <div class="side-end">${moreRow('gear', 'Settings', 'data-side="settings"', waitingBadge())}${setupRow()}${moreRow('out', 'Log out', 'data-act="logout"', '', 'danger')}${MADE_BY}</div>`;
  if(html !== siteMenu){
    siteMenu = html;
    more.innerHTML = html;
    more.querySelectorAll('button').forEach(b => b.addEventListener('click', leaveSitePage)); // first
    // These three are about a supply boat. With a speedboat open, that boat opens first.
    for(const about of ['[data-go=invoices]', '[data-sub=reports]', '[data-sub=customers]']) more.querySelector(about)?.addEventListener('click', async e => {
      if(!isSpeedboat()) return;
      e.stopImmediatePropagation();
      if(!(await ownBoats())) return;
      const boat = usableBoats().find(b => b.kind === 'cargo');
      if(boat && await switchBoat(boat.id)){ drawSite(); if(!isSpeedboat()) more.querySelector(about)?.click(); }
    });
    wireMorePages(more);
    more.querySelector('[data-side]').addEventListener('click', () => navigateToSettingsSubtab('menu'));
  }
  markSite();
}
// What the tabs do as well before another page opens.
function leaveSitePage(){
  state.addCustomerOpen = false;
  leaveBoatSettings(); closePlan(); forgetGear(); settingsPart = '';
  document.getElementById('panel').scrollTop = 0;
}
function markSite(){
  if(!document.body.classList.contains('site')) return;
  const now = siteNow(), panel = document.getElementById('panel');
  document.querySelectorAll('#side-more button').forEach(b => {
    const d = b.dataset, on = [d.go, d.record, d.sub, d.side, d.act].includes(now);
    b.classList.toggle('active', on);
    if(on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  document.body.dataset.page = [state.tab, state.tab === 'settings' ? state.settingsTab : state.tab === 'fleet' ? fleet.view || (fleetShowsList() ? 'list' : 'boat') : state.tab === 'dashboard' ? (state.addCustomerOpen ? 'add' : planOpen() ? `plan${plan.view}` : '') : window.areaOf?.(state.tab)?.view].filter(Boolean).join('-');
  // The menu is always there, so nothing leads back to More.
  const back = panel.querySelector(':scope > .sf-back');
  if(back) back.hidden = back.textContent.trim() === t('More');
}
// More, on the website: all settings, by what they are about.
function renderSettingsPage(panel){
  panel.innerHTML = `<h2>${t('Settings')}</h2>${settingsSearch()}<div class="set-page">${settingsParts().map(p => `<section><h3>${uiIcon(p.icon)}${t(p.name)}</h3><div class="sf-list">${p.rows.join('')}</div></section>`).join('')}</div>`;
  forgetGear();
  wireMoreRows(panel, () => leaveBoatSettings());
  wireSettingsSearch(panel, panel.querySelector('.set-page'));
}
// Signing in, for the boat side: the form next to a picture.
function markGate(){ document.body.classList.toggle('site-gate', ['org', 'internal'].includes(state.entryMode) && !siteOn() && !!document.querySelector('#gate-area input, #gate-area button')); }
new MutationObserver(markGate).observe(document.getElementById('gate-area'), { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
markGate(); // it may be on the screen before this file is
new MutationObserver(drawSite).observe(document.getElementById('tabs'), { childList: true, attributes: true, attributeFilter: ['style'] });
new MutationObserver(markSite).observe(document.getElementById('panel'), { childList: true });
siteWide.addEventListener('change', () => { drawSite(); if(state.entryMode === 'internal' && state.role && !document.querySelector('#panel form')) render(); });
