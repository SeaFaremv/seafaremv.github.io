// Who is on a boat: opened from its card in Fleet. People are moved between
// boats, taken off, or added here; everything else about them is in Staff.

const crew = createArea({
  tab: 'fleet',
  isOpen: () => state.entryMode === 'internal' && state.tab === 'fleet' && fleet.view === 'crew' && !fleet.form,
  source: (view, boatId) => `/api/staff/${boatId}/crew`,
  screens: { '': crewOfBoat },
  on: {
    back: () => { fleet.loadedAt = 0; if(fromSetup) backToSettings(); else if(crew.fromList){ fleetHome(); render(); } else fleetGo('boat'); },
    // From Setup's line for the captain, only a captain is added.
    add: () => openPerson(null, '', fromSetup ? ['captain'] : null),
    person: async (id, b) => {
      const data = crew.get(crew.paths()[0]), p = data.people.find(x => x.id === id), here = p.boatId === crew.arg;
      const away = data.boats.filter(x => x.id !== crew.arg && here).map(x => ({ label: tf('Move to {boat}', { boat: x.name }), value: { to: x.id } }));
      const pick = !here ? { to: crew.arg } : await askChoice(p.name, p.canMove ? t(JOB_NAMES[p.job]) : t('Managers have a sign-in for their own boat, so they can\u2019t be moved here.'),
        [...(p.canMove ? away : []), { label: t('Edit'), value: { edit: true }, main: true }, ...(p.canMove ? [{ label: t('Take off this boat'), value: { to: null } }] : [])]);
      if(!pick) return;
      if(pick.edit){ openPerson(id); return; }
      if(p.sea && !pick.to){ await askChoice(tf('{name} is at sea now', { name: p.name }), tf('They are on a trip with {boat}. You can take them off when it has ended.', { boat: p.sea }), [], '', t('Close')); return; }
      const name = x => (data.boats.find(y => y.id === x) || {}).name || '';
      // One captain a boat: two captains on two boats change places.
      const captains = p.job === 'captain' && p.boatId && pick.to ? data.people.filter(x => x.job === 'captain' && x.canMove && x.id !== id && x.boatId === (here ? pick.to : crew.arg)) : [];
      if(captains.length === 1){ if(await changePlaces(crew, crew.arg, data, ...(here ? [p, captains[0]] : [captains[0], p]), b)) crew.draw(); return; }
      const more = pick.to ? (p.boatId ? tf('From {a} to {b}, for all trips.', { a: name(p.boatId), b: name(pick.to) }) : name(pick.to)) + (p.signIn && p.boatId ? `\n${t('They sign in again, and then see the new boat.')}` : '')
        : t('They come off all trips of this boat and stay on the staff list.') + (p.signIn ? `\n${t('Until you put them on a boat again, the app tells them to wait for a job. They keep their PIN, so no new code is needed.')}` : '');
      if(!(await askChoice(pick.to ? tf('Move {name}?', { name: p.name }) : tf('Take {name} off this boat?', { name: p.name }), more, [{ label: t(pick.to ? 'Move' : 'Take off'), value: true, main: true }]))) return;
      fleet.loadedAt = 0; staff.stale();
      crew.act('PUT', `/api/staff/${crew.arg}/people/${encodeURIComponent(id)}/boat`, { boatId: pick.to, from: p.boatId }, { button: b, say: pick.to ? 'Moved' : 'Taken off this boat' });
    },
  },
});
// When boarding starts, for all speedboats of the owner. A page of the settings.
const boardingTime = createArea({
  tab: 'settings',
  root: () => document.getElementById('settings-body') || document.createElement('div'),
  isOpen: () => state.entryMode === 'internal' && state.tab === 'settings' && state.settingsTab === 'boarding',
  source: () => `/api/speed/${CURRENT_BOAT_ID}`,
  screens: { '': boardingTimeScreen },
  on: {
    boardmins: async v => { await boardingTime.act('PUT', `/api/speed/${CURRENT_BOAT_ID}/sales`, { boardMins: Number(v) }); booking.stale(); },
    boardunpaid: async (v, b) => { await boardingTime.act('PUT', `/api/speed/${CURRENT_BOAT_ID}/boarding`, { unpaid: v === 'on' }, { button: b }); booking.stale(); },
    staffsettings: () => navigateToSettingsSubtab('staff'),
  },
});
function boardingTimeScreen(data){
  const owner = state.role === 'owner', unpaid = data.boardUnpaid; // an older server doesn't know it
  return `${owner ? `<label for="board-mins">${t('Boarding starts')}</label><select id="board-mins" ${arDo('boardmins')}>${[15, 20, 30, 45, 60, 90, 120].map(n => `<option value="${n}" ${n === data.boardMins ? 'selected' : ''}>${tf('{n} minutes before', { n })}</option>`).join('')}</select>` : sfSums([[t('Boarding starts'), tf('{n} minutes before', { n: data.boardMins })]])}
    <p class="fl-hint" style="margin:6px 0 14px;">${t('Counted from the time each speedboat trip leaves. Nobody can be put on board before that.')}</p>
    ${unpaid === undefined ? '' : `${sfList([`<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${unpaid}" ${arDo('boardunpaid', unpaid ? 'off' : 'on')}><div><b>${t('Board before paying')}</b><small>${t(unpaid ? 'Bookings made by you or your staff can board and pay later.' : 'Off: every booking must be paid before boarding.')}</small></div><i></i></button>`])}
    <p class="fl-hint" style="margin:0 0 14px;">${t('Customers who book by themselves in the app, and agents, always pay before boarding.')}</p>`}
    ${!staffOn() ? '' : sfList([sfLine(t('Who can board the passengers'), t('Captains. Turn on others in the staff settings.'), '', arDo('staffsettings'))])}`;
}
const signInAgain = people => people.some(p => p.signIn) ? `\n${t('They sign in again, and then see the new boat.')}` : '';
// `q` takes the place of `p`, who is on this boat. True when it is done.
async function changePlaces(area, boatId, data, p, q, button){
  const name = id => (data.boats.find(x => x.id === id) || {}).name || '';
  const more = q.boatId ? `${tf('{name} goes to {boat}.', { name: q.name, boat: name(boatId) })}\n${tf('{name} goes to {boat}.', { name: p.name, boat: name(q.boatId) })}${signInAgain([p, q])}`
    : `${tf('{name} goes to {boat}.', { name: q.name, boat: name(boatId) })}\n${tf('{name} comes off all trips of this boat and stays on the staff list.', { name: p.name })}${p.signIn ? ` ${t('Until you put them on a boat again, the app tells them to wait for a job. They keep their PIN, so no new code is needed.')}` : ''}`;
  if(!(await askChoice(tf(q.boatId ? 'Switch {a} and {b}?' : 'Replace {a} with {b}?', { a: p.name, b: q.name }), more, [{ label: t(q.boatId ? 'Switch' : 'Replace'), value: true, main: true }]))) return false;
  const ok = await area.send('PUT', `/api/staff/${boatId}/people/${encodeURIComponent(p.id)}/swap`, { with: q.id, from: q.boatId }, { button, say: q.boatId ? 'Switched' : 'Replaced' });
  crewChanged();
  return !!ok;
}
function crewChanged(){ fleet.loadedAt = 0; staff.stale(); crew.stale(); booking.stale(); deck.stale(); plan.stale(); plan.time = 0; }
function crewOfBoat(data, boatId){
  const name = id => (data.boats.find(x => x.id === id) || {}).name || '', here = data.people.filter(p => p.boatId === boatId), others = data.people.filter(p => p.boatId !== boatId && p.canMove && !p.swapOnly);
  const away = p => p.sea ? fleetPill('in_transit', t('At sea')) : p.away[0] ? dayPill(p.away[0].status) : '';
  return `${sfBack(arDo('back'), fromSetup ? t('Setup') : crew.fromList ? t('Fleet') : name(boatId))}<h2>${t('Staff')}</h2><p class="sub">${esc(name(boatId))}</p>
    ${here.length ? sfList(here.map(p => sfLine(p.name, t(JOB_NAMES[p.job]), away(p), p.canEdit ? arDo('person', p.id) : ''))) : sfEmpty(t('Nobody is on this boat yet.'))}
    <div class="fl-stack">${sfBtn(t('Add a new person'), arDo('add'))}</div>
    ${others.length ? sfGroup(t('Tap to put on this boat')) + sfList(others.map(p => sfLine(p.name, [t(JOB_NAMES[p.job]), boatOf(data, p)].join(', '), away(p), arDo('person', p.id)))) : ''}`;
}
// The person's form in Staff. Back, there and after saving, is the page it was
// opened from. `jobs`: the only ones that can be chosen.
async function openPerson(id, boat, jobs){
  const boatId = boat || crew.arg, from = location.hash, trip = plan.shown && [plan.view, plan.arg, plan.fromFleet];
  staff.show('');
  staff.stale();
  await staff.refresh();
  if(!staff.get(staffPath()) || (id && !staffPerson(id))){ alert(t('Could not load. Check your connection and try again.')); return; }
  staffReturn = () => {
    staffReturn = null;
    staff.show('');
    crewChanged();
    if(trip) openPlan(...trip); else location.hash = from;
    if(from === '#dashboard') tripsChanged().then(() => { if(state.tab === 'dashboard') renderDashboard(); });
  };
  staff.form = { ...personForm(id ? staffPerson(id) : null, boatId, jobs), back: staffReturn };
  location.hash = 'people';
}
