// Setup, under More: what the owner still has to fill in, for the company and
// for each boat. Every line opens the page where it is kept, which leads back
// here. Only what is not there yet is on top; the rest is under Filled in. When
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
    filled: () => { setupFilled = !setupFilled; }, // the browser opens and closes it; this keeps it so when drawn again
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
    assign: async (id, b) => {
      const d = setupArea.get(SETUP_AT), p = d.people.find(x => x.id === id), name = x => (d.boats.find(y => y.id === x) || {}).name;
      const pick = await askChoice(tf('Which boat is {name} on?', { name: p.name }), t(p.boatId ? 'This is their default job. A new boat is for all trips from now on.' : 'This is their default job. They sail all of its trips.'),
        [...d.boats.filter(x => x.id !== p.boatId).map(x => ({ label: x.name, value: { to: x.id } })), ...(p.boatId ? [{ label: t('No boat for now'), value: { to: null } }] : [])]);
      if(!pick) return;
      // One captain a boat: the one who is there changes places with this one.
      const there = p.job === 'captain' && pick.to ? d.people.filter(x => x.job === 'captain' && x.boatId === pick.to) : [];
      if(there.length === 1){ if(await changePlaces(setupArea, pick.to, d, there[0], p, b)) setupArea.draw(); return; }
      await setupArea.act('PUT', `/api/staff/${pick.to || p.boatId}/people/${encodeURIComponent(id)}/boat`, { from: p.boatId, boatId: pick.to }, { button: b, say: pick.to ? tf('{name} is on {boat}', { name: p.name, boat: name(pick.to) }) : 'Taken off this boat' });
      crewChanged();
    },
    tips: () => { if(tipsOn()) stopTips(); else startTips(); setupArea.draw(); },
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
const SETUP_STEPS = { fleet: 'Fleet', staff: 'Staff', assign: 'Assign staff to boats', agents: 'Agents and guesthouses', company: 'Company and payment', rules: 'How you work' };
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
  if(staffOn()){
  put('staff', null, 'manager', 'Managers', names('manager'), 'They run a boat for you', 'Staff', free);
  put('staff', null, 'captains', 'Captains', names('captain'), 'One for each boat', 'Staff', staffOn('crew') ? undefined : free);
  put('staff', null, 'crew', 'Crew and engineers', names('crew', 'engineer'), 'Who else works on the boats', 'Staff', free);
  put('staff', null, 'office', 'Ticket office and others', names('office', 'other'), 'Who sells tickets or helps on land', 'Staff', free);
  // Everybody's boat is their default job: they sail all of its trips.
  for(const b of d.boats) put('assign', b, 'captain', 'Captain', d.people.some(p => p.boatId === b.id && p.job === 'captain'), 'Who sails this boat', 'Staff', staffOn('crew') ? undefined : free);
  if(d.people.some(onDeck)) put('assign', null, 'boats', 'A boat for all crew', !d.people.some(p => onDeck(p) && !p.boatId), 'They sail all trips of that boat', 'Staff', staffOn('crew') ? undefined : free);
  }
  if(speedboats.length && hasPart('agents')) for(const [id, type, title, why] of [['guesthouses', 'guesthouse', 'Guesthouses', 'They book seats for their guests'], ['agencies', 'agency', 'Agents and ticket offices', 'They sell your tickets']]){
    const names = (d.agents || []).filter(a => a.type === type).map(a => a.name).join(', ');
    put('agents', null, id, title, names, names ? '' : why, '', { optional: true, ...(names && { set: true, why: names }) });
  }
  put('company', null, 'company', 'Company name', d.company.named, 'All your boats are under it', 'Company');
  put('company', null, 'contact', 'Company number', d.company.number, 'Customers call this number', 'Company');
  put('company', null, 'bank', 'Bank account', d.company.bank, 'Customers pay into it', 'Company');
  if(staffRulesName()) put('rules', null, 'leave', staffRulesName(), true, 'The same for all your staff', 'Staff', { set: true });
  if(speedboats.length){
    put('rules', null, 'boarding', 'Boarding', true, '', 'Fleet', { set: true, why: tf('{n} minutes before a speedboat leaves', { n: d.boardMins }) });
    put('rules', null, 'sales', 'Booking by passengers', true, 'Send your booking link, and how long unpaid seats are kept', 'Speedboat booking', { set: true });
  }
  return lines;
}
const setupLeft = d => setupLines(d).filter(l => !l.done && !l.optional).length;
let setupFilled = false; // whether Filled in is open
let setupOpen = null; // the boat whose lines are open; null: the first one with something left
function setupList(d){
  const lines = setupLines(d);
  // Nothing is left at all: said once here, and then it is not on More any more.
  if(!d.closed && lines.every(l => l.done)) sfSend('POST', `${SETUP_AT}/done`, {}).then(() => { d.closed = true; }, e => console.error('setup not closed', e));
  const need = lines.filter(l => !l.optional && !l.set), done = need.filter(l => l.done).length, filled = lines.filter(l => l.done);
  const row = (l, title, more, end) => sfLine(title, more, end, l.wait && !l.done ? '' : arDo('open', `${l.id}|${l.boatId}`));
  const todo = l => row(l, l.title, l.why, l.optional ? `<span class="setup-free">${t('Optional')}</span>` : l.wait ? '' : fleetPill('pending', t('Needed')));
  // What the count is about, by name, so nobody has to look for it.
  const missing = need.filter(l => !l.done), SHOWN = 5;
  const missingList = missing.length ? `${sfList(missing.slice(0, SHOWN).map(l => row(l, l.title, l.wait ? l.why : l.boat || l.why, '')))}${missing.length > SHOWN ? `<p class="fl-hint">${tf('And {n} more below', { n: missing.length - SHOWN })}</p>` : ''}` : '';
  const left = step => lines.filter(l => l.step === step && !l.done);
  const open = setupOpen === null ? (left('fleet').find(l => !l.optional) || {}).boatId : setupOpen;
  const boat = b => {
    const mine = lines.filter(l => l.step === 'fleet' && l.boatId === b.id), rest = mine.filter(l => !l.done), must = rest.filter(l => !l.optional).length, on = open === b.id && rest.length > 0;
    const head = `<div class="fl-top"><span class="ic">${uiIcon(b.kind === 'speedboat' ? 'speed' : 'fleet')}</span><div><b>${esc(b.name)}</b><small>${esc(must ? tf('Needed: {what}', { what: rest.filter(l => !l.optional).map(l => l.title).join(', ') }) : t(b.kind === 'speedboat' ? 'Speedboat' : 'Cargo boat'))}</small></div>${must ? fleetPill('pending', tf('{n} left', { n: must })) : fleetPill('delivered', t('Ready'))}${rest.length ? uiIcon('chev', 'chev') : ''}</div>`;
    return `<div class="fl-card setup-boat">${rest.length ? `<button type="button" class="fl-tap fl-head" aria-expanded="${on}" ${arDo('fold', on ? '' : b.id)}>${head}</button>` : head}${on ? sfList(rest.map(todo)) : ''}</div>`;
  };
  // Who is on which boat. A tap on somebody chooses another one.
  const person = p => sfLine(p.name, t({ manager: 'Manager', ...JOB_NAMES }[p.job]), p.boatId ? '' : onDeck(p) || p.job === 'captain' ? fleetPill('pending', t('Choose a boat')) : '', p.job === 'manager' ? '' : arDo('assign', p.id));
  const onBoat = b => { const mine = d.people.filter(p => p.boatId === b.id), captains = mine.some(p => p.job === 'captain'); return `<div class="fl-card setup-boat"><div class="fl-top"><span class="ic">${uiIcon(b.kind === 'speedboat' ? 'speed' : 'fleet')}</span><div><b>${esc(b.name)}</b><small>${mine.length ? countOf(mine.length, '1 staff', '{n} staff') : t('No staff on this boat yet.')}</small></div>${captains ? '' : fleetPill('pending', t('No captain'))}</div>${sfList(mine.map(person))}</div>`; };
  const ashore = d.people.filter(p => !d.boats.some(b => b.id === p.boatId));
  const hasCaptain = b => d.people.some(p => p.boatId === b.id && p.job === 'captain'), lost = staffOn() ? ashore.filter(p => onDeck(p) || p.job === 'captain') : [];
  const steps = Object.keys(SETUP_STEPS).filter(s => left(s).length || (s === 'assign' && lost.length));
  const addBoat = sfBtn(t('Add a boat'), `${arDo('boat')} style="width:100%;"`), addPerson = sfBtn(t('Add staff'), `${arDo('open', 'person|')} style="width:100%;"`), scanAgent = sfBtn(t('Scan their QR code'), `${arDo('open', 'agentscan|')} style="width:100%;"`);
  const ashoreCard = list => list.length ? `<div class="fl-card setup-boat"><div class="fl-top"><span class="ic">${uiIcon('people')}</span><div><b>${t('On no boat')}</b><small>${countOf(list.length, '1 staff', '{n} staff')}</small></div></div>${sfList(list.map(person))}</div>` : '';
  const inside = {
    fleet: () => `${d.boats.filter(b => left('fleet').some(l => l.boatId === b.id)).map(boat).join('')}${addBoat}`,
    staff: () => `${sfList(left('staff').map(todo))}${addPerson}`,
    assign: () => !d.people.length ? sfEmpty(t('Add your staff first. Then choose the boat of each one here.')) : `<p class="sub">${t('The boat you choose is their default job. They sail all of its trips. Tap a name to choose.')}</p>
      ${ashoreCard(lost)}${d.boats.filter(b => !hasCaptain(b)).map(onBoat).join('')}`,
    agents: () => `<p class="sub">${t('Add them with their mobile number or QR code. Then choose what they can sell and how they pay.')}</p>${sfList(left('agents').map(todo))}${scanAgent}`,
    company: () => sfList(left('company').map(todo)),
    rules: () => sfList(left('rules').map(todo)),
  };
  // Under Filled in: the same steps, with what is there already.
  const there = Object.keys(SETUP_STEPS).map(s => {
    const list = filled.filter(l => l.step === s);
    const more = s === 'assign' ? !staffOn() ? '' : `${d.boats.filter(hasCaptain).map(onBoat).join('')}${ashoreCard(ashore.filter(p => !lost.includes(p)))}`
      : sfList(list.map(l => row(l, l.boat ? `${l.title}, ${l.boat}` : l.title, l.set ? l.why : tf('Now in Settings, {part}', { part: l.where })))) + (steps.includes(s) ? '' : { fleet: addBoat, staff: staffOn() && addPerson }[s] || '');
    return more ? `<h3>${t(SETUP_STEPS[s])}</h3>${more}` : '';
  }).join('');
  return `<p class="sub">${t('Fill in what is missing. What you fill in moves down to Filled in. You can change it there or in Settings.')}</p>
    <button type="button" class="tips-switch" ${arDo('tips')}>${t(tipsOn() ? 'Turn off tips' : 'Show me how, with tips')}</button>
    <div class="fl-card setup-bar"><div><b>${done === need.length ? t('Everything needed is filled in') : tf('{a} of {b} filled in', { a: done, b: need.length })}</b></div><div class="setup-track" aria-hidden="true"><i style="width:${Math.round(done / need.length * 100)}%"></i></div>${missing.length ? `<p class="setup-need">${t('Still needed')}</p>${missingList}` : ''}</div>
    ${steps.map((s, i) => `<section class="setup-step" data-step="${s}"><h3>${i + 1}. ${t(SETUP_STEPS[s])}</h3>${inside[s]()}</section>`).join('')}
    ${filled.length ? `<details class="setup-done"${setupFilled ? ' open' : ''}><summary ${arDo('filled')}><span class="fl-card"><b>${t('Filled in')} (${filled.length})</b>${uiIcon('chev', 'chev')}</span></summary><div>${there}</div></details>` : ''}
    ${featuresOff().length ? `${sfGroup(t('When you need more'))}${sfList([sfLine(t('Features'), featuresOff().map(k => t(FEATURES[k][0])).join(', '), '', arDo('open', 'features|'))])}` : ''}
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
  const d = setupArea.get(SETUP_AT), line = setupLines(d).find(l => l.id === id && l.boatId === boatId), add = !line || !line.done;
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
  if(['rates', 'trip', 'features'].includes(id)){ navigateToSettingsSubtab(id); return; }
  if(['routes', 'times'].includes(id)){ openBookingSetting(id); return; }
  if(id === 'seats'){ openBookingSetting('seats', boatId); return; }
  if(id === 'weeks'){ openPlan('weeks'); return; }
  if(id === 'boarding'){ navigateToSettingsSubtab('boarding'); return; }
  if(id === 'sales'){ openBookingSetting('sales'); return; }
  if(id === 'leave'){ await openAllStaff(); return; }
  if(['guesthouses', 'agencies', 'agentscan'].includes(id)){
    agents.show(''); agents.stale();
    if(id !== 'agentscan' && add) agents.form = addAgentForm(id === 'agencies' ? 'agency' : 'guesthouse');
    location.hash = 'agents';
    if(id === 'agentscan') scanAgentCode();
    return;
  }
  if(id === 'manager'){
    navigateToSettingsSubtab('staff');
    if(add) document.getElementById('open-manager-invite-btn')?.click();
    return;
  }
  if(['captains', 'crew', 'office', 'person', 'boats'].includes(id)){
    if(id === 'boats' || (!add && id !== 'person')){ staff.show(''); location.hash = 'people'; return; }
    staff.show(''); await staff.refresh();
    if(!staff.get(staffPath())){ alert(t('Could not load. Check your connection and try again.')); return; }
    staff.form = { ...personForm(null, id === 'captains' ? (d.boats.find(b => !d.people.some(p => p.boatId === b.id && p.job === 'captain')) || d.boats[0]).id : CURRENT_BOAT_ID, { captains: ['captain'], crew: ['crew', 'engineer'], office: ['office', 'other'] }[id]), back: backToSettings };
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
  agents.show('');
  setupArea.stale();
  navigateToSettingsSubtab('setup');
  document.getElementById('panel').scrollTop = 0;
}
