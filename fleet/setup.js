// Setup, under More: what the owner still has to fill in, for the company and
// for each boat. Every line opens the page where it is kept, which leads back
// here. What is filled in moves down, with where it is changed later. When
// everything is there, or the owner says it is done, Setup is not shown again;
// all of it stays in Settings.

let fromSetup = false; // a page was opened from here, and leads back
const SETUP_AT = '/api/fleet/setup';
const setupArea = createArea({
  tab: 'settings',
  root: () => document.getElementById('settings-body') || document.createElement('div'),
  isOpen: () => state.entryMode === 'internal' && state.tab === 'settings' && state.settingsTab === 'setup',
  source: () => SETUP_AT,
  screens: { '': setupList },
  on: {
    fold: id => { setupOpen = id; setupArea.draw(); },
    open: (arg, b) => openSetup(...arg.split('|'), b),
    done: async (arg, b) => {
      const n = setupLeft(setupArea.get(SETUP_AT));
      const more = `${n ? `${countOf(n, '1 thing is not filled in yet.', '{n} things are not filled in yet.')}\n` : ''}${t('Setup is not shown again after this. You can still add and change everything in Settings.')}`;
      if(!(await setupArea.ask('Is setup done?', more, 'Yes, setup is done'))) return;
      if(!(await setupArea.send('POST', `${SETUP_AT}/done`, {}, { button: b, say: 'Setup is done' }))) return;
      setupArea.get(SETUP_AT).closed = true;
      state.settingsTab = 'menu'; renderSettings(); document.getElementById('panel').scrollTop = 0;
    },
    boat: async () => {
      if(!(await ownBoats())) return;
      if((state.orgBoats || []).length >= MAX_BOATS_PER_ORG){ showMaxBoatsPopup(); return; }
      fromSetup = true;
      Object.assign(fleet, { view: '', form: { kind: 'boat', fromMore: true } });
      location.hash = 'fleet';
    },
  },
});

// The steps, in the order a fleet is set up. Each line: what it is, whether it
// is there, what it is for and where it is kept. `optional`: a fleet can do
// without it. `set`: works already, and can be changed.
const SETUP_STEPS = { fleet: 'Fleet', staff: 'Staff', company: 'Company and payment', rules: 'How you work' };
function setupLines(d){
  const lines = [], put = (step, boat, id, title, done, why, where, more) => lines.push({ step, boatId: boat ? boat.id : '', boat: boat ? boat.name : '', id, title: t(title), done: !!done, why: t(why), where: t(where), ...more });
  const speedboats = d.boats.filter(b => b.kind === 'speedboat'), free = { optional: true };
  for(const b of d.boats){
    const speed = b.kind === 'speedboat', add = (...x) => put('fleet', b, ...x);
    add('details', 'Boat details', b.details, 'Registration, length, engines and service', 'Fleet, Boats');
    if(speed){
      add('seats', 'Boat seats', b.seats > 0, 'Rows, columns and removed seats', 'Fleet, Boats');
      if(b === speedboats[0]) add('routes', 'Routes and prices', d.routes > 0, 'Where your speedboats go and what a seat costs', 'Speedboat booking');
      const wait = !(d.routes && b.seats);
      add('times', 'Trip schedule', b.times, wait ? 'First add the seats and a route.' : 'The days and times it goes every week', 'Speedboat booking, Times', { wait });
    } else {
      add('weeks', 'Trip schedule', b.times, 'The days, times and islands of every week', 'Supply boat, Weekly trips');
      add('rates', 'Item prices', b.prices, 'What each kind of cargo costs', 'Supply boat', free);
    }
    add('papers', 'Papers', b.papers, 'Insurance, licences and the dates they end', 'Fleet, Boats', free);
    add('trip', 'Tracking link', b.tracking, 'Customers see where the boat is', 'Fleet, Boats', free);
  }
  const names = (...jobs) => d.people.filter(p => jobs.includes(p.job)).map(p => p.name).join(', ');
  put('staff', null, 'manager', 'Managers', names('manager'), 'They run a boat for you', 'Staff', free);
  for(const b of d.boats){
    const captain = d.people.find(p => p.boatId === b.id && p.job === 'captain');
    put('staff', b, 'captain', 'Captain', captain, 'Who sails this boat', 'Staff');
  }
  put('staff', null, 'crew', 'Crew and engineers', names('crew', 'engineer'), 'Who else works on the boats', 'Staff', free);
  put('staff', null, 'office', 'Ticket office and others', names('office', 'other'), 'Who sells tickets or helps on land', 'Staff', free);
  put('company', null, 'company', 'Company name', d.company.named, 'All your boats are under it', 'Company');
  put('company', null, 'contact', 'Company number', d.company.number, 'Customers call this number', 'Company');
  put('company', null, 'bank', 'Bank account', d.company.bank, 'Customers pay into it', 'Company');
  put('rules', null, 'leave', 'Leave days and extra hours', true, 'The same for all your staff', 'Staff', { set: true });
  if(speedboats.length){
    put('rules', null, 'boarding', 'Boarding time', true, '', 'Fleet', { set: true, why: tf('{n} minutes before a speedboat leaves', { n: d.boardMins }) });
    put('rules', null, 'sales', 'Booking by passengers', true, 'Send your booking link, and how long unpaid seats are kept', 'Speedboat booking', { set: true });
  }
  return lines;
}
const setupLeft = d => setupLines(d).filter(l => !l.done && !l.optional).length;
let setupOpen = null; // the boat whose lines are open; null: the first one with something left
function setupList(d){
  const lines = setupLines(d);
  // Nothing is left at all: said once here, and then it is not on More any more.
  if(!d.closed && lines.every(l => l.done)) sfSend('POST', `${SETUP_AT}/done`, {}).then(() => { d.closed = true; }, e => console.error('setup not closed', e));
  const need = lines.filter(l => !l.optional && !l.set), done = need.filter(l => l.done).length, filled = lines.filter(l => l.done && !l.set);
  const row = (l, title, more, end) => sfLine(title, more, end, l.wait && !l.done ? '' : arDo('open', `${l.id}|${l.boatId}`));
  const todo = l => row(l, l.step === 'staff' && l.boat ? `${l.title}, ${l.boat}` : l.title, l.why, l.optional ? `<span class="setup-free">${t('Optional')}</span>` : '');
  const left = step => lines.filter(l => l.step === step && (!l.done || l.set));
  const open = setupOpen === null ? (left('fleet').find(l => !l.optional) || {}).boatId : setupOpen;
  const boat = b => {
    const mine = lines.filter(l => l.step === 'fleet' && l.boatId === b.id), rest = mine.filter(l => !l.done), must = rest.filter(l => !l.optional).length, on = open === b.id && rest.length > 0;
    const head = `<div class="fl-top"><span class="ic">${uiIcon(b.kind === 'speedboat' ? 'speed' : 'fleet')}</span><div><b>${esc(b.name)}</b><small>${t(b.kind === 'speedboat' ? 'Speedboat' : 'Cargo boat')}</small></div>${must ? fleetPill('pending', tf('{n} left', { n: must })) : fleetPill('delivered', t('Ready'))}${rest.length ? uiIcon('chev', 'chev') : ''}</div>`;
    return `<div class="fl-card setup-boat">${rest.length ? `<button type="button" class="fl-tap fl-head" aria-expanded="${on}" ${arDo('fold', on ? '' : b.id)}>${head}</button>` : head}${on ? sfList(rest.map(todo)) : ''}</div>`;
  };
  const steps = Object.keys(SETUP_STEPS).filter(s => ['fleet', 'staff'].includes(s) || left(s).length);
  const inside = {
    fleet: () => `${d.boats.map(boat).join('')}${sfBtn(t('Add a boat'), `${arDo('boat')} style="width:100%;"`)}`,
    staff: () => `${sfList(left('staff').map(todo))}${sfBtn(t('Add a person'), `${arDo('open', 'person|')} style="width:100%;"`)}`,
    company: () => sfList(left('company').map(todo)),
    rules: () => sfList(left('rules').map(todo)),
  };
  return `<p class="sub">${t('Fill in what is missing. What you fill in moves to Settings, where you can change it later.')}</p>
    <div class="fl-card setup-bar"><div><b>${done === need.length ? t('Everything needed is filled in') : tf('{a} of {b} filled in', { a: done, b: need.length })}</b></div><div class="setup-track" aria-hidden="true"><i style="width:${Math.round(done / need.length * 100)}%"></i></div></div>
    ${steps.map((s, i) => `<section class="setup-step"><h3>${i + 1}. ${t(SETUP_STEPS[s])}</h3>${inside[s]()}</section>`).join('')}
    ${filled.length ? `<details class="fl-card setup-done"><summary><b>${t('Filled in')} (${filled.length})</b>${uiIcon('chev', 'chev')}</summary>${sfList(filled.map(l => row(l, l.boat ? `${l.title}, ${l.boat}` : l.title, tf('Now in Settings, {part}', { part: l.where })))) }</details>` : ''}
    ${sfBtn(t('Setup is done'), `${arDo('done')} style="width:100%;margin-top:18px;"`, 'btn-primary btn-lg')}`;
}
function drawSetup(){
  if(state.role !== 'owner') return;
  setupArea.stale();
  setupArea.draw();
}
// The row on More: how much is left, and nothing once Setup is done.
function setupBadge(el){
  const show = d => { const n = setupLeft(d); el.textContent = n ? tf('{n} left', { n }) : ''; el.closest('button').hidden = d.closed; };
  if(setupArea.get(SETUP_AT)) show(setupArea.get(SETUP_AT));
  setupArea.refresh().then(() => { const d = setupArea.get(SETUP_AT); if(d && el.isConnected) show(d); });
}
async function openSetup(id, boatId, button){
  const line = setupLines(setupArea.get(SETUP_AT)).find(l => l.id === id && l.boatId === boatId), add = !line || !line.done;
  if(button) button.disabled = true;
  try{
    if(!(await ownBoats())) return;
    if(id === 'manager' && add && usableBoats().length > 1) boatId = await askChoice(t('Which boat?'), t('A manager runs one boat.'), usableBoats().map(b => ({ label: b.name, value: b.id })));
    if(id === 'manager' && add && !boatId && usableBoats().length > 1) return;
    if(boatId && !(await switchBoat(boatId))) return;
    if(['details', 'papers'].includes(id) && !(await loadFleetBoat())){ alert(t('Could not load. Check your connection and try again.')); return; }
  } finally { if(button) button.disabled = false; }
  leaveBoatSettings();
  settingsBoat = boatId || '';
  [booking, plan, staff].forEach(a => a.stale());
  fromSetup = true;
  document.getElementById('panel').scrollTop = 0;
  if(['company', 'contact', 'bank'].includes(id)){ companyPage.want = id; navigateToSettingsSubtab('me'); return; }
  if(['rates', 'trip'].includes(id)){ navigateToSettingsSubtab(id); return; }
  if(['routes', 'times'].includes(id)){ openBookingSetting(id); return; }
  if(id === 'seats'){ openBookingSetting('seats', boatId); return; }
  if(id === 'weeks'){ openPlan('weeks'); return; }
  if(id === 'boarding'){ navigateToSettingsSubtab('boarding'); return; }
  if(id === 'sales'){ openBookingSetting('sales'); return; }
  if(id === 'leave'){ await openAllStaff(); return; }
  if(id === 'manager'){
    navigateToSettingsSubtab('staff');
    if(add) document.getElementById('open-manager-invite-btn')?.click();
    return;
  }
  if(['crew', 'office', 'person'].includes(id)){
    if(!add && id !== 'person'){ staff.show(''); location.hash = 'people'; return; }
    staff.show(''); await staff.refresh();
    if(!staff.get(staffPath())){ alert(t('Could not load. Check your connection and try again.')); return; }
    staff.form = { ...personForm(null, CURRENT_BOAT_ID, { crew: ['crew', 'engineer'], office: ['office', 'other'] }[id]), back: backToSettings };
    location.hash = 'people';
    return;
  }
  if(id === 'captain'){ crew.fromList = false; crew.show('', boatId); crew.stale(); Object.assign(fleet, { view: 'crew', form: null }); }
  else Object.assign(fleet, id === 'details' ? { view: 'boat', form: { kind: 'details', fromMore: true } } : { view: 'papers', form: null });
  location.hash = 'fleet';
}
function backToSetup(){
  Object.assign(fleet, { view: '', form: null, loadedAt: 0 });
  leaveBoatSettings();
  staff.show('');
  setupArea.stale();
  navigateToSettingsSubtab('setup');
  document.getElementById('panel').scrollTop = 0;
}
