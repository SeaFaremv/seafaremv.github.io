/* The small gear at the top right of a page: straight to the settings of what
   is on that page. Back from there leads to the page again. Settings only
   hold settings; the logs and lists are on More and on the tabs. */

let gearReturn = null; // the page to go back to
// `part`: the gear opened a list of settings. Back from one of them leads to that list first.
function gearPart(){ return (gearReturn && gearReturn.part) || ''; }
function gearLabel(){
  const part = !(state.tab === 'settings' && state.settingsTab === 'all') && settingsParts().find(p => p.id === gearPart());
  return part ? partTitle(part) : gearReturn ? gearReturn.label : '';
}
function forgetGear(){ gearReturn = null; }

// What the gear opens on this page: { name, open }, or null without settings.
function pageGear(){
  const owner = state.role === 'owner';
  if(typeof fleet === 'undefined' || state.entryMode !== 'internal' || !(owner || state.role === 'manager') || document.querySelector('#panel #sf-form, #panel #fl-form, #create-trip-btn')) return null;
  const part = (id, name) => settingsParts().some(p => p.id === id) ? { name, part: id, open: () => navigateToSettingsSubtab('all') } : null;
  const sub = (name, to) => ({ name, open: () => navigateToSettingsSubtab(to) });
  const pages = {
    fleet: () => {
      if(['fuel', 'faults'].includes(fleet.view)) return owner && fleetBoat() ? { name: fleet.view === 'fuel' ? 'Fuel and engine hours' : 'Faults and repairs', open: openServiceSettings } : null;
      if(fleet.view === '' || fleet.view === 'boat') return !owner ? part('fleet', 'Boat') : fleet.view ? { name: settingsBoatName(), oneBoat: true, open: () => { settingsBoat = CURRENT_BOAT_ID; navigateToSettingsSubtab('boat'); } } : sub('Fleet', 'boats');
      return null;
    },
    booking: () => booking.view === 'hires' ? { name: 'Private hire', stays: true, open: () => booking.run('hireset') } : booking.view === '' ? part('booking', 'Speedboat booking') : null,
    dashboard: () => planOpen() && plan.view ? null : part('cargo', 'Trip'),
    shipments: () => part('cargo', 'Cargo'),
    invoices: () => owner ? sub('Invoices', 'owner') : null,
    money: () => owner ? { name: 'Money', open: () => openBoatSetting('owner') } : null,
    people: () => {
      if(cameFromSettings || fromSetup) return staff.view === 'roster' && !fromSetup ? sub('Duty roster', 'staff') : null;
      if(staff.view === 'person') return staffPerson(staff.arg)?.canEdit ? { name: 'Staff', stays: true, open: () => staff.go('setup', staff.arg) } : null;
      if(staff.view === 'week' || staff.view === 'leave') return owner ? { name: staff.view === 'week' ? 'Work days' : 'Leave', direct: true, open: openAllStaff } : null;
      if(staff.view === 'pay') return owner ? { name: 'Salaries', direct: true, open: () => openStaffPart('salary') } : null;
      return ['', 'roster'].includes(staff.view) ? sub(staff.view ? 'Duty roster' : 'Staff', 'staff') : null;
    },
    settings: () => ['reports', 'customers'].includes(state.settingsTab) ? part('cargo', state.settingsTab === 'reports' ? 'Reports' : 'Customers') : null,
  };
  return pages[state.tab] ? pages[state.tab]() : null;
}
function openServiceSettings(){
  Object.assign(fleet, { form: { kind: 'service', fromMore: true } });
  fleetGo(fleet.view, fleet.form); renderTabs();
}
function openGear(){
  const g = pageGear();
  if(!g) return;
  if(g.stays){ g.open(); return; }
  const area = { booking, people: staff, money }[state.tab];
  leaveBoatSettings(); settingsPart = '';
  gearReturn = {
    label: t(g.name), direct: g.direct, part: g.part, oneBoat: g.oneBoat, tab: state.tab, settingsTab: state.settingsTab, boatId: state.tab === 'fleet' && !fleet.view ? '' : CURRENT_BOAT_ID,
    fleet: { view: fleet.view, record: fleet.record }, plan: { shown: plan.shown, fromFleet: plan.fromFleet, fromSettings: false }, planAt: [plan.view, plan.arg], area, at: area && [area.view, area.arg],
  };
  document.getElementById('panel').scrollTop = 0;
  g.open();
}
// To a tab, also when it is the one that is open.
function goTab(tab){
  const panel = document.getElementById('panel');
  panel.innerHTML = ''; panel.scrollTop = 0;
  if(location.hash === '#' + tab) render(); else location.hash = tab;
}
// Leads back to that page. False when no gear was used.
async function gearBack(){
  const g = gearReturn;
  gearReturn = null;
  leaveBoatSettings();
  if(g.boatId && !(await switchBoat(g.boatId))) return;
  fromMore = false; cameFromSettings = false; staffReturn = null; staff.form = null;
  Object.assign(fleet, { ...g.fleet, form: null, loadedAt: 0 });
  Object.assign(plan, g.plan); plan.show(...g.planAt);
  if(g.area){ g.area.show(...g.at); g.area.stale(); }
  state.settingsTab = g.settingsTab;
  if(g.tab === 'people' && g.at[0] === 'roster') cameFromSettings = roster.from === 'more';
  goTab(g.tab);
}

// Every page draws itself in its own way, so the gear is put on afterwards.
new MutationObserver(() => {
  const panel = document.getElementById('panel'), there = document.getElementById('page-gear'), g = panel.firstElementChild ? pageGear() : null;
  if(!g){ there?.remove(); return; }
  const say = tf('Settings for {name}', { name: t(g.name) });
  if(there){ if(there.getAttribute('aria-label') !== say) there.setAttribute('aria-label', say); return; }
  const b = document.createElement('button');
  b.type = 'button'; b.id = 'page-gear';
  b.setAttribute('aria-label', say);
  b.innerHTML = uiIcon('gear');
  b.addEventListener('click', openGear);
  if(panel.firstElementChild.matches('.cols,.trip-card,.fl-card,.fl-list,.empty')) b.className = 'alone'; // a page that starts with a card
  panel.prepend(b);
}).observe(document.getElementById('panel'), { childList: true });
