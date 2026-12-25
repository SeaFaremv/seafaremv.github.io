// Who is on a boat: opened from its card in Fleet. People are moved between
// boats, taken off, or added here; everything else about them is in Staff.

const crew = createArea({
  tab: 'fleet',
  isOpen: () => state.entryMode === 'internal' && state.tab === 'fleet' && fleet.view === 'crew' && !fleet.form,
  source: (view, boatId) => `/api/staff/${boatId}/crew`,
  screens: { '': crewOfBoat },
  on: {
    back: () => { fleet.loadedAt = 0; if(crew.fromList){ fleetHome(); render(); } else fleetGo('boat'); },
    add: () => openPerson(null),
    person: async (id, b) => {
      const data = crew.get(crew.paths()[0]), p = data.people.find(x => x.id === id), here = p.boatId === crew.arg;
      const away = data.boats.filter(x => x.id !== crew.arg && here).map(x => ({ label: tf('Move to {boat}', { boat: x.name }), value: { to: x.id } }));
      const pick = !here ? { to: crew.arg } : await askChoice(p.name, p.canMove ? t(JOB_NAMES[p.job]) : t('Managers have a sign-in for their own boat, so they can\u2019t be moved here.'),
        [...(p.canMove ? away : []), { label: t('Edit'), value: { edit: true }, main: true }, ...(p.canMove ? [{ label: t('Take off this boat'), value: { to: null } }] : [])]);
      if(!pick) return;
      if(pick.edit){ openPerson(id); return; }
      const name = x => (data.boats.find(y => y.id === x) || {}).name || '';
      const more = pick.to ? (p.boatId ? tf('From {a} to {b}.', { a: name(p.boatId), b: name(pick.to) }) : name(pick.to)) + (p.signIn && p.boatId ? `\n${t('They sign in again, and then see the new boat.')}` : '')
        : t('They stay on the staff list.') + (p.signIn ? `\n${t('They can\u2019t open the app until you put them on a boat again. They then get a new code.')}` : '');
      if(!(await askChoice(pick.to ? tf('Move {name}?', { name: p.name }) : tf('Take {name} off this boat?', { name: p.name }), more, [{ label: t(pick.to ? 'Move' : 'Take off'), value: true, main: true }]))) return;
      fleet.loadedAt = 0; staff.stale();
      crew.act('PUT', `/api/staff/${crew.arg}/people/${encodeURIComponent(id)}/boat`, { boatId: pick.to, from: p.boatId }, { button: b, say: pick.to ? 'Moved' : 'Taken off this boat' });
    },
  },
});
function crewOfBoat(data, boatId){
  const name = id => (data.boats.find(x => x.id === id) || {}).name || '', here = data.people.filter(p => p.boatId === boatId), others = data.people.filter(p => p.boatId !== boatId && p.canMove);
  const away = p => p.away[0] ? dayPill(p.away[0].status) : '';
  return `${sfBack(arDo('back'), crew.fromList ? t('Fleet') : name(boatId))}<h2>${t('Staff')}</h2><p class="sub">${esc(name(boatId))}</p>
    ${here.length ? sfList(here.map(p => sfLine(p.name, t(JOB_NAMES[p.job]), away(p), p.canEdit ? arDo('person', p.id) : ''))) : sfEmpty(t('Nobody is on this boat yet.'))}
    <div class="fl-stack">${sfBtn(t('Add a new person'), arDo('add'))}</div>
    ${others.length ? sfGroup(t('Tap to put on this boat')) + sfList(others.map(p => sfLine(p.name, [t(JOB_NAMES[p.job]), boatOf(data, p)].join(', '), away(p), arDo('person', p.id)))) : ''}`;
}
// The person's form in Staff.
async function openPerson(id){
  const boatId = crew.arg;
  staff.show('');
  staff.stale();
  await staff.refresh();
  if(!staff.get(staffPath()) || (id && !staffPerson(id))){ alert(t('Could not load. Check your connection and try again.')); return; }
  staff.form = personForm(id ? staffPerson(id) : null, boatId);
  location.hash = 'people';
}
