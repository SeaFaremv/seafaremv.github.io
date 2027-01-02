// Staff screens: the list of people for all of an owner's boats, their days,
// leave, papers and salaries; and "My work", where each person sees their own.

const JOB_NAMES = { captain: 'Captain', crew: 'Crew', engineer: 'Engineer', office: 'Office, ticket booking', other: 'Other' };
const DAY_NAMES = { work: 'At work', off: 'Off', sick: 'Sick', absent: 'Didn\u2019t come', leave: 'On leave' };
const LEAVE_NAMES = { annual: 'Annual leave', sick: 'Medical leave', family: 'Family responsibility leave', unpaid: 'Unpaid leave', other: 'Other leave' };
const CREW_PAPERS = { id: 'ID card or passport', licence: 'Captain\u2019s licence', medical: 'Medical check', training: 'Safety training', other: 'Other' };
const options = names => Object.entries(names).map(([k, v]) => [k, t(v)]);

const staffPath = more => `/api/staff/${CURRENT_BOAT_ID}${more || ''}`;
const dayPill = s => s ? fleetPill({ work: 'delivered', leave: 'loaded', off: 'loaded', sick: 'pending', absent: 'bad' }[s], t(DAY_NAMES[s])) : staffOn('days') ? fleetPill('loaded', t('Not entered')) : '';
// People on a boat are at work each day up to today, unless something else was entered.
const usualDay = (p, day, today) => p.worksFrom && p.worksFrom <= day && day <= today ? 'work' : '';
const leaveDays = l => l.from === l.to ? fmtDMY(l.from) : tf('{a} to {b}', { a: fmtDMY(l.from), b: fmtDMY(l.to) });
const dayCount = n => n === 1 ? t('1 day') : tf('{n} days', { n });
const leaveLength = l => dayCount(Math.round((Date.parse(l.to) - Date.parse(l.from)) / 86400000) + 1);
// What is left this year of each kind of leave that has a limit.
const daysLeft = x => Math.max(0, x.days - x.used);
const leaveLeftCard = list => list ? `${sfGroup(t('Leave left this year'))}${sfSums(list.map(x => [t(LEAVE_NAMES[x.kind]), tf('{a} of {b} days', { a: daysLeft(x), b: x.days })]))}` : '';
const hoursWord = n => tf('{n} hours', { n: fleetNumber(n) });

const staff = createArea({
  tab: 'people',
  source: (view, arg) => view === 'roster' ? [staffPath(`/roster?from=${arg}`), staffPath()] : view === 'week' ? staffPath(`?from=${arg}`) : view === 'pay' ? staffPath(`/pay/${arg}`) : ['slip', 'payslip'].includes(view) ? staffPath(`/pay/${arg.split('|')[0]}`) : staffPath(),
  screens: Object.fromEntries(Object.entries({ '': [staffHome], person: [personScreen], setup: [personSettings], part: [staffPart], one: [staffPartOf], roster: [rosterScreen, 'roster'], week: [weekScreen, 'days'], leave: [leaveScreen, 'leave'], pay: [payScreen, 'pay'], slip: [slipScreen, 'pay'], payslip: [payslipScreen, 'pay'] }).map(([k, [screen, part]]) => [k, (...a) => ifStaff(part, screen)(...a)])),
  on: {
    rosterback: () => { if(roster.from === 'more'){ staff.show(''); state.settingsTab = 'menu'; location.hash = 'settings'; } else staff.go(''); },
    rosterkind: kind => { Object.assign(roster, { kind, boatId: '' }); staff.draw(); },
    rosterboat: id => { roster.boatId = id; staff.draw(); },
    rosterday: d => { if(d) staff.go('roster', dayPlus(d, -new Date(d).getUTCDay())); },
    duty: (arg, b) => changeDuty(...arg.split('|'), b),
    pickweek: d => { if(d) staff.go('week', dayPlus(d, -new Date(d).getUTCDay())); },
    add: () => staff.openForm(personForm()),
    setup: () => backToSettings(),
    return: () => staffReturn(),
    roster: () => openRoster('staff'),
    allow: async (arg, b) => {
      const [id, key] = arg.split('|'), on = b.getAttribute('aria-checked') !== 'true';
      b.setAttribute('aria-checked', on); // at once; drawn again from the answer
      staff.act('PUT', staffPath(`/people/${id}/allow`), { [key]: on }, { button: b, say: on ? 'Turned on' : 'Turned off' });
    },
    pin: async (id, b) => {
      const p = staffPerson(id);
      if(!(await staff.ask('Give a new PIN?', `${p.name}. ${t('A PIN they have now stops working, and their phone is signed out.')}`))) return;
      const r = await staff.act('POST', staffPath(`/people/${id}/pin`), {}, { button: b, say: '' });
      if(r) await askChoice(tf('PIN for {name}: {pin}', { name: p.name, pin: r.pin }), t(p.signIn === 'manager' ? 'It is shown only now. They open the manager link and enter it.' : 'It is shown only now. They open the staff link, choose \u201cI got a PIN from the boat owner\u201d and enter it.'), [{ label: t('Send the PIN'), value: true, main: true }])
        .then(go => { if(go) shareText(`${tf(p.signIn === 'manager' ? '{name}, sign in to seePlan as manager of {boat}.' : '{name}, sign in to seePlan as staff of {boat}.', { name: p.name, boat: boatNameOf(staff.get(staffPath()), r.boatId) })}\nPIN: ${r.pin}\n${siteLink(`${p.signIn === 'manager' ? 'manager' : 'staff'}/${r.boatId}`)}`); });
    },
    captains: (on, b) => staff.act('PUT', staffPath('/captains-leave'), { together: !!on }, { button: b, say: on ? 'Allowed' : 'Not allowed' }),
    settings: () => { if(gearReturn?.direct){ gearBack(); return; } state.settingsTab = 'staff'; location.hash = 'settings'; },
    sendlink: id => { const p = staffPerson(id); shareText(`${tf('{name}, sign in to seePlan as staff of {boat} with your mobile number {n}:', { name: p.name, boat: boatNameOf(staff.get(staffPath()), p.boatId), n: p.mobile })}\n${staffLink(p)}`); },
    copylink: id => { const p = staffPerson(id); copyText(p.signIn === 'manager' ? managerLink(p) : staffLink(p)); },
    edit: id => staff.openForm(personForm(staffPerson(id))),
    terms: id => staff.openForm(termsForm(staffPerson(id))),
    approve: (id, b) => staff.act('POST', staffPath(`/leave/${id}/decide`), { approve: true }, { button: b, say: 'Approved' }),
    refuse: (id, b) => staff.act('POST', staffPath(`/leave/${id}/decide`), { approve: false }, { button: b, say: 'Refused' }),
    day: async (arg, b) => {
      const [id, day] = arg.split('|'), p = staffPerson(id), data = staff.get(staff.paths()[0]), now = data.days.find(d => d.personId === id && d.day === day);
      const pick = await askChoice(`${p.name}, ${dayName(day)}`, '', [...['work', 'off', 'sick', 'absent'].map(s => ({ label: t(DAY_NAMES[s]), value: s, main: (now ? now.status : usualDay(p, day, data.today)) === s })), { label: t('Extra hours'), value: 'hours' }, ...(now ? [{ label: t('Clear this day'), value: 'clear' }] : [])]);
      if(!pick) return;
      if(pick === 'hours'){ staff.openForm(hoursForm(p, day, now)); return; }
      staff.act('PUT', staffPath(`/people/${id}/days/${day}`), { status: pick === 'clear' ? '' : pick, overtime: now ? now.overtime : 0, holiday: now ? now.holiday : 0 }, { button: b });
    },
    giveleave: id => staff.openForm(leaveForm(staff, staffPerson(id), staffPerson(id).leaveLeft)),
    dropleave: async (id, b) => { if(await staff.ask('Remove this leave?', '', 'Remove')) staff.act('DELETE', staffPath(`/leave/${id}`), {}, { button: b, say: 'Removed' }); },
    paper: arg => { const [id, paper] = arg.split('|'), p = staffPerson(id); staff.openForm(crewPaperForm(p, p.papers.find(x => x.id === paper))); },
    paid: async (arg, b) => {
      const [m, id] = arg.split('|'), p = staff.get(staffPath(`/pay/${m}`)).people.find(x => x.id === id);
      if(!(await staff.ask('Mark this salary as paid?', `${p.name}: ${fmtMoney(p.slip.net)}\n${t('The amount is then fixed.')}`))) return;
      staff.act('PUT', staffPath(`/pay/${m}/${id}`), { ...p.extra, paid: true }, { button: b });
    },
    unpaid: async (arg, b) => {
      const [m, id] = arg.split('|'), p = staff.get(staffPath(`/pay/${m}`)).people.find(x => x.id === id);
      if(await staff.ask('Mark this salary as not paid?', p.name)) staff.act('PUT', staffPath(`/pay/${m}/${id}`), { ...p.extra, paid: false }, { button: b });
    },
    extra: arg => { const [m, id] = arg.split('|'); staff.openForm(extraForm(m, staff.get(staffPath(`/pay/${m}`)).people.find(x => x.id === id))); },
    printslip: () => {
      const title = document.title;
      document.title = payslip.name; // the name of the PDF
      document.body.classList.add('printing-list'); window.print(); document.body.classList.remove('printing-list');
      document.title = title;
    },
    shareslip: (_, b) => sendPicture(payslip, b, 'The picture could not be made. Check your connection, or use Print.'),
    mine: () => { location.hash = 'work'; },
    more: () => { state.settingsTab = 'menu'; location.hash = 'settings'; },
  },
});
function staffPerson(id){ const d = staff.get(staffPath()) || staff.get(staff.paths()[0]); return d.people.find(p => p.id === id); }
const managerLink = p => siteLink(`manager/${p.boatId}`);
const staffLink = p => siteLink(`staff/${p.boatId}`);
// The link for one person, or what is missing before they can sign in.
function signInCard(p){
  if(!p.canEdit) return '';
  if(p.signIn === 'manager') return `${sfGroup(t('Sign-in link'))}<div class="fl-card"><b class="sf-link">${esc(managerLink(p))}</b><p class="fl-hint" style="margin:4px 0 12px;">${t('Managers sign in with their PIN.')}</p><div class="fl-pair" style="margin:0;">${sfBtn(t('New PIN'), arDo('pin', p.id))}${sfBtn(t('Copy'), arDo('copylink', p.id))}</div></div>`;
  const missing = !p.mobile ? 'Add their mobile number first.' : !p.boatId ? 'Choose their boat first.' : '';
  return `${sfGroup(t('Sign-in link'))}<div class="fl-card">${missing ? `<p class="sub" style="margin:0 0 12px;">${t(missing)}</p>${sfBtn(t('Name, job and boat'), `${arDo('edit', p.id)} style="width:100%;"`)}`
    : `<b class="sf-link">${esc(staffLink(p))}</b><p class="fl-hint" style="margin:4px 0 12px;">${esc(tf('They sign in with {n}. The first time, a code goes to that number.', { n: p.mobile }))}</p><div class="fl-pair" style="margin:0;">${sfBtn(t('Send the link'), arDo('sendlink', p.id), 'btn-primary')}${sfBtn(t('Copy'), arDo('copylink', p.id))}</div>`}
    ${p.boatId ? `<button type="button" class="btn-link" ${arDo('pin', p.id)} style="margin-top:10px;">${t('No code coming? Give a PIN instead')}</button>` : ''}</div>`;
}
const boatNameOf = (data, id) => { const b = data.boats.find(x => x.id === id); return b ? b.name : t('All boats'); };
// Office people can work for all boats; crew without a boat are on none.
const boatOf = (data, p) => !p.boatId && ['captain', 'crew', 'engineer'].includes(p.job) ? t('No boat') : boatNameOf(data, p.boatId);
const staffInMore = () => !getRoleTabs()[state.role].some(x => x.id === 'people' && !x.hidden);

function leaveRequest(data, l){
  const p = data.people.find(x => x.id === l.personId);
  if(!p) return '';
  const left = (p.leaveLeft || []).find(x => x.kind === l.kind);
  return `<div class="fl-card"><div class="fl-top"><div><b>${esc(p.name)}</b><small>${esc(`${t(LEAVE_NAMES[l.kind])}, ${leaveDays(l)}, ${leaveLength(l)}`)}</small>${left ? `<small>${esc(tf('{n} left this year', { n: dayCount(daysLeft(left)) }))}</small>` : ''}${l.note ? `<small>${esc(l.note)}</small>` : ''}</div>${fleetPill('pending', t('Asked'))}</div>
    <div class="fl-pair" style="margin-bottom:0;">${sfBtn(t('Refuse'), arDo('refuse', l.id))}${sfBtn(t('Approve'), arDo('approve', l.id), 'btn-primary')}</div></div>`;
}
// The switches for one person. Seats are for speedboats; payment for cargo, and
// moving a cargo trip on, need the cargo.
const ALLOW_NAMES = {
  sell: ['Book seats and take the money', 'Sell tickets, move or cancel bookings not paid'], board: ['Board the passengers', 'Scan tickets or tap a name, on every boat they are put on'], early: ['Change the boarding time', 'Start boarding before its time, on every trip they are put on'], sail: ['Mark the trip status', 'When loading starts, the boat leaves, arrives and is finished'],
  cargo: ['Cargo and parcels', 'See, add, load and deliver'], accept: ['Accept customers\u2019 cargo', 'Before it can be loaded, on every trip they are put on'], hire: ['Private hire', 'Answer requests, set the price and add hires'], pay: ['Take payment for cargo', 'Cash or bank transfer'], fuel: ['Fuel and engine hours', 'Log fuel and read the meter'],
};
const canBoard = (data, p) => !!p.allow && p.allow.board && (data.boats.find(b => b.id === p.boatId) || {}).kind !== 'cargo' && data.boats.some(b => b.kind === 'speedboat');
// What can be switched for this person, by the one who is signed in.
function allowKeys(data, p){
  if(!p.allow) return [];
  const boat = data.boats.find(b => b.id === p.boatId), speed = boat ? boat.kind === 'speedboat' : data.boats.some(b => b.kind === 'speedboat');
  const more = data.boats.some(b => b.kind === 'cargo') ? ['accept'] : [];
  // For captains only, and not known to a server from before this.
  const early = speed && p.job === 'captain' && p.signIn !== 'manager' && p.allow.early !== undefined ? ['early'] : [];
  if(state.role !== 'owner') return [...(speed ? ['board'] : []), ...early, ...(p.allow.accept === undefined ? [] : more)];
  return p.signIn === 'manager' ? (speed ? ['board'] : []) : [...(speed ? ['sell', 'board'] : []), ...(speed && p.allow.hire !== undefined && hasPart('hire') ? ['hire'] : []), ...early, 'sail', 'cargo', ...more, 'pay', ...(hasPart('fuel') ? ['fuel'] : [])];
}
function allowCard(data, p){
  const title = sfGroup(tf('What {name} can use', { name: p.name }));
  if(!p.allow) return '';
  const boat = data.boats.find(b => b.id === p.boatId), speed = boat ? boat.kind === 'speedboat' : data.boats.some(b => b.kind === 'speedboat');
  const row = k => `<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${p.allow[k]}" ${arDo('allow', `${p.id}|${k}`)} ${(k === 'early' && !p.allow.board) || !p.allow.cargo && (k === 'pay' || k === 'accept' || (k === 'sail' && !speed)) ? 'disabled' : ''}><div><b>${t(ALLOW_NAMES[k][0])}</b><small>${t(ALLOW_NAMES[k][1])}</small></div><i></i></button>`;
  const rows = allowKeys(data, p);
  if(state.role !== 'owner'){
    return rows.length ? `${title}${sfList(rows.map(row))}` : '';
  }
  if(p.signIn === 'manager') return `${title}<div class="fl-card"><p class="sub" style="margin:0;">${t('Managers can use everything on their boat, except prices and the owner\u2019s account. They see salaries and can make payslips, but can\u2019t change them.')}</p></div>${rows.length ? sfList(rows.map(row)) : ''}`;
  return `${title}${sfList(rows.map(row))}
    <p class="fl-hint" style="margin:-4px 0 14px;">${esc(`${boat ? tf('They see only {boat}.', { boat: boat.name }) : t('They can\u2019t sign in until you choose their boat.')} ${t('Everyone can report a fault and see their own work.')}`)}</p>`;
}
// The list on the settings page. `id` '' opens the form for a new person.
async function staffListIn(box){
  const draw = data => {
    box.innerHTML = sfList(data.people.map(p => sfLine(p.name, [t(p.signIn === 'manager' ? 'Manager' : JOB_NAMES[p.job]), boatOf(data, p), canBoard(data, p) ? t('can board') : ''].filter(Boolean).join(', '), p.signIn ? '' : fleetPill('loaded', t('Not signed in yet')), `data-person="${esc(p.id)}"`))) || sfEmpty(t('No staff on the list yet.'));
    box.querySelectorAll('[data-person]').forEach(b => b.addEventListener('click', () => openStaffPerson(b.dataset.person)));
  };
  const known = staff.get(staffPath());
  if(known) draw(known); else box.innerHTML = `<div class="empty">${t('Loading\u2026')}</div>`;
  try{ const data = await fleetGet(staffPath()); if(box.isConnected) draw(data); }
  catch(e){ console.error('staff list failed', e); if(box.isConnected && !known) box.innerHTML = `<div class="empty">${t(fleetFailure(e))}</div>`; }
}
// Staff settings by what they are about: everybody in one list, each opening only that part.
const ALLOW_SHORT = { sell: 'Seats', board: 'Boarding', early: 'Boarding time', sail: 'Trip status', cargo: 'Cargo', accept: 'Customers\u2019 cargo', hire: 'Private hire', pay: 'Cargo payment', fuel: 'Fuel' };
const PARTS = { allow: ['Permissions', 'Tap a name to choose what they can use.'], salary: ['Salaries', 'Tap a name to set their salary.'], sign: ['Sign-in', 'Tap a name for their link or a new PIN.'], papers: ['Papers', 'Tap a name to see or add their papers.'], captains: ['Captains\u2019 annual leave', 'For annual leave only. Medical and other leave can be on the same dates.'] };
const payTerms = p => p.pay && [p.pay.basic ? tf('{n} a month', { n: fmtMoney(p.pay.basic) }) : '', p.pay.rate ? tf('{n} a trip', { n: fmtMoney(p.pay.rate) }) : ''].filter(Boolean).join(', ');
const papersCard = (data, p) => `${sfGroup(t('Papers'))}${sfList(p.papers.map(x => sfLine(crewPaperName(x), tf('Ends {date}', { date: fmtDMY(x.ends) }), x.ends < data.today ? fleetPill('bad', t('Ended')) : x.due ? fleetPill('pending', t('Soon')) : fleetPill('delivered', t('In date')), p.canEdit ? arDo('paper', `${p.id}|${x.id}`) : '')))}
    ${p.canEdit ? sfBtn(t('Add a paper'), `${arDo('paper', `${p.id}|`)} style="width:100%;margin-bottom:18px;"`) : ''}`;
const linkBox = (label, url) => `<div class="url-box"><div><div class="tag-label">${t(label)}</div><div class="u">${esc(url)}</div></div></div>`;
async function openStaffPart(part){
  staffReturn = null; justAdded = false;
  staff.show('part', part);
  staff.stale(); cameFromSettings = true;
  goTab('people');
}
function staffPart(data, part){
  if(part === 'captains') return captainsPart(data);
  const line = {
    allow: p => { const keys = allowKeys(data, p), on = keys.filter(k => p.allow[k]).map(k => t(ALLOW_SHORT[k])); return [p.signIn === 'manager' && state.role === 'owner' ? [t('Manager, uses everything'), ...on].join(', ') : keys.length ? on.join(', ') || t('Nothing is on') : t('Nothing to change'), '', keys.length || (p.signIn === 'manager' && state.role === 'owner') ? arGo('one', `allow|${p.id}`) : '']; },
    salary: p => { const terms = payTerms(p); return [terms || t('No salary entered yet'), terms ? '' : fleetPill('loaded', t('Add')), arDo('terms', p.id)]; },
    sign: p => [p.mobile || t('No mobile number'), p.signIn ? '' : fleetPill('loaded', t('Not signed in yet')), arGo('one', `sign|${p.id}`)],
    papers: p => { const bad = p.papers.some(x => x.ends < data.today), n = p.papers.length; return [n ? n === 1 ? t('1 paper') : tf('{n} papers', { n }) : t('No papers yet'), bad ? fleetPill('bad', t('Ended')) : p.papers.some(x => x.due) ? fleetPill('pending', t('Soon')) : '', arGo('one', `papers|${p.id}`)]; },
  }[part];
  const people = data.people.filter(p => part === 'allow' || p.canEdit), own = { boatId: CURRENT_BOAT_ID };
  return `${sfBack(arDo('settings'), gearReturn?.direct ? gearLabel() : t('Staff settings'))}<h2>${t(PARTS[part][0])}</h2><p class="sub">${t(PARTS[part][1])}</p>
    ${people.length ? sfList(people.map(p => { const [sub, end, go] = line(p); return sfLine(p.name, sub, end, go); })) : sfEmpty(t('No staff on the list yet.'))}
    ${part === 'sign' ? `<details class="sf-details"><summary>${t('Sign-in links')}</summary>${linkBox('Staff, to sign in or ask for access', staffLink(own))}${linkBox('Staff, to add to the Home Screen', `${baseUrl()}staff/`)}${state.role === 'manager' ? '' : linkBox('Managers, to sign in', managerLink(own))}</details>` : ''}`;
}
// Whether two captains may be on annual leave on the same dates.
function captainsPart(data){
  const on = data.captainsTogether, top = `${sfBack(arDo('settings'), gearReturn?.direct ? gearLabel() : t('Staff settings'))}<h2>${t(PARTS.captains[0])}</h2><p class="sub">${t(PARTS.captains[1])}</p>`;
  if(on === undefined) return `${top}${sfEmpty(t('The app is being updated. Try again in a few minutes.'))}`;
  const captains = data.people.filter(p => p.job === 'captain'), away = data.leave.filter(l => l.kind === 'annual' && captains.some(p => p.id === l.personId));
  return `${top}${sfList([`<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${on}" ${arDo('captains', on ? '' : '1')}><div><b>${t('Allow the same dates')}</b><small>${t(on ? 'Two captains can ask for annual leave on the same dates.' : 'Off: when one captain has annual leave or asked for it, another captain can\u2019t ask for those dates.')}</small></div><i></i></button>`])}
    ${sfGroup(t('How a captain asks for leave'))}<div class="fl-card"><p class="sub" style="margin:0;">${t('They open My work, tap a day and tap Ask for leave. They see there which dates another captain has. The owner or manager then approves or refuses it.')}</p></div>
    ${away.length ? sfGroup(t('Captains\u2019 annual leave')) + sfList(away.map(l => sfLine(captains.find(p => p.id === l.personId).name, leaveDays(l), leavePill(l)))) : ''}`;
}
function staffPartOf(data, arg){
  const [part, id] = arg.split('|'), p = data.people.find(x => x.id === id), back = sfBack(arGo('part', part), t(PARTS[part][0]));
  if(!p) return `${back}${sfEmpty(t('This staff member is no longer on the list.'))}`;
  return `${back}<div class="fl-top" style="margin-bottom:14px;"><div><h2>${esc(p.name)}</h2><small>${esc(`${t(p.signIn === 'manager' ? 'Manager' : JOB_NAMES[p.job])}, ${boatOf(data, p)}`)}</small></div></div>
    ${{ allow: () => allowCard(data, p), sign: () => signInCard(p), papers: () => papersCard(data, p) }[part]()}`;
}
let cameFromSettings = false, justAdded = false, staffReturn = null; // staffReturn: back to the page a person was opened from
async function openStaffPerson(id){
  staffReturn = null;
  if(!id && !staff.get(staffPath())){ staff.show(''); await staff.refresh(); if(!staff.get(staffPath())){ alert(t(staff.failed)); return; } }
  staff.show(id ? 'setup' : '', id || null); staff.stale();
  cameFromSettings = true;
  if(!id) staff.form = personForm();
  location.hash = 'people';
}
// A person's settings and their days are two pages; the one opened first leads back.
const personBack = id => cameFromSettings ? sfBack(arGo('setup', id), t('Settings')) : sfBack(arGo(''), t('Staff'));
const setupBackOf = id => fromSetup ? sfBack(arDo('setup'), t('Setup')) : staffReturn ? sfBack(arDo('return'), t('Back')) : cameFromSettings ? sfBack(arDo('settings'), t('Staff settings')) : justAdded ? sfBack(arGo(''), t('Staff')) : sfBack(arGo('person', id), t('Back'));
function staffFromSettings(){ return cameFromSettings && (!!staff.view || !!staff.form); } // also asked by the tabs

function staffHome(data){
  cameFromSettings = justAdded = false; staffReturn = null;
  const { people } = data, here = people.filter(p => p.now === 'work').length, waiting = data.leave.filter(l => l.status === 'waiting');
  const due = people.flatMap(p => p.papers.filter(x => x.due).map(x => ({ p, x }))), pending = ((state.settings || {}).pendingStaff || []).length;
  const line = p => sfLine(p.name, [t(JOB_NAMES[p.job]), data.boats.length > 1 || !p.boatId ? boatOf(data, p) : ''].filter(Boolean).join(', '), dayPill(p.now), arGo('person', p.id));
  return `${fromSetup ? sfBack(arDo('setup'), t('Setup')) : staffInMore() ? sfBack(arDo('more'), t('More')) : ''}<h2>${t('Staff')}</h2><p class="sub">${!staffOn('days') ? countOf(people.length, '1 staff', '{n} staff') : people.length === 1 ? tf('1 staff, {b} at work today', { b: here }) : tf('{a} staff, {b} at work today', { a: people.length, b: here })}</p>
    <div class="cols"><div>${waiting.length ? sfGroup(t('Leave request')) + waiting.map(l => leaveRequest(data, l)).join('') : ''}
    ${due.length ? sfGroup(t('Needs attention')) + sfList(due.map(({ p, x }) => sfLine(`${p.name}: ${crewPaperName(x)}`, tf('Ends {date}', { date: fmtDMY(x.ends) }), x.ends < data.today ? fleetPill('bad', t('Ended')) : fleetPill('pending', t('Soon')), arGo('person', p.id)))) : ''}
    ${people.length ? sfList(people.map(line)) : sfEmpty(t('No staff on the list yet.'))}
    <div class="fl-stack" style="margin-top:0;">${sfBtn(t('Add staff'), arDo('add'))}</div>
    </div><div>${sfList([
      staffOn('roster') && sfLine(t('Duty roster'), t('Who is on which trip, for each boat'), '', arDo('roster')),
      staffOn('days') && sfLine(t('Work days'), t('Who works, who is off, extra hours'), '', arGo('week', dayPlus(data.today, -new Date(data.today).getUTCDay()))),
      staffOn('leave') && sfLine(t('Leave'), data.leave.length ? tf('{n} planned or asked for', { n: data.leave.length }) : t('No staff on leave'), '', arGo('leave')),
      staffOn('pay') && sfLine(t('Salaries'), monthName(data.today.slice(0, 7)), '', arGo('pay', data.today.slice(0, 7))),
      sfLine(t('Staff settings'), pending ? tf('Staff waiting for approval: {n}', { n: pending }) : t('What each staff member can use, links and PINs'), pending ? `<span class="badge" style="padding:3px 9px;">${pending}</span>` : '', arDo('settings')),
      state.role === 'manager' && workOn() ? sfLine(t('My work days and leave'), '', '', arDo('mine')) : '',
    ].filter(Boolean))}</div></div>`;
}
const crewPaperName = x => x.type === 'other' ? x.name : t(CREW_PAPERS[x.type]);
function personScreen(data, id){
  const p = data.people.find(x => x.id === id);
  if(!p) return `${cameFromSettings ? sfBack(arDo('settings'), t('Staff settings')) : personBack(id)}${sfEmpty(t('This staff member is no longer on the list.'))}`;
  const leave = data.leave.filter(l => l.personId === id), today = data.days.find(d => d.personId === id && d.day === data.today);
  return `${personBack(id)}
    <div class="fl-top" style="margin-bottom:14px;"><div><h2>${esc(p.name)}</h2><small>${esc(`${t(JOB_NAMES[p.job])}, ${boatOf(data, p)}`)}</small>${p.mobile ? `<small>${telLink(p.mobile)}</small>` : ''}</div>${dayPill(p.now)}</div>
    <div class="cols"><div>${p.canEdit && (staffOn('days') || staffOn('leave')) ? `<div class="${staffOn('days') && staffOn('leave') ? 'fl-pair' : 'fl-stack'}">${staffOn('days') ? sfBtn(t(p.now ? 'Change today' : 'Enter today'), arDo('day', `${id}|${data.today}`), 'btn-primary') : ''}${staffOn('leave') ? sfBtn(t('Give leave'), arDo('giveleave', id)) : ''}</div>` : ''}
    ${today && (today.overtime || today.holiday) ? `<p class="fl-hint" style="margin:0 0 12px;">${esc([today.overtime ? `${t('Extra hours')}: ${fleetNumber(today.overtime)}` : '', today.holiday ? `${t('Friday or holiday hours')}: ${fleetNumber(today.holiday)}` : ''].filter(Boolean).join(', '))}</p>` : ''}
    ${leave.some(l => l.status === 'waiting') ? leave.filter(l => l.status === 'waiting').map(l => p.canEdit ? leaveRequest(data, l) : '').join('') : ''}
    ${leave.some(l => l.status === 'approved') ? sfGroup(t('Leave')) + sfList(leave.filter(l => l.status === 'approved').map(l => sfLine(t(LEAVE_NAMES[l.kind]), leaveDays(l), '', p.canEdit ? arDo('dropleave', l.id) : ''))) : ''}
    ${leaveLeftCard(p.leaveLeft)}
    </div><div>${staffOn('papers') ? papersCard(data, p) : ''}
    ${sfList([
      p.canEdit && !cameFromSettings ? sfLine(t('Settings'), t('What they can use, sign-in, name, job and boat'), '', arGo('setup', id)) : '',
    ].filter(Boolean))}</div></div>`;
}
// Everything that is set for one person, on one page.
function personSettings(data, id){
  const p = data.people.find(x => x.id === id);
  if(!p) return `${sfBack(arDo('settings'), t('Staff settings'))}${sfEmpty(t('This staff member is no longer on the list.'))}`;
  return `${setupBackOf(id)}
    <div class="fl-top" style="margin-bottom:14px;"><div><h2>${esc(p.name)}</h2><small>${esc(`${t(p.signIn === 'manager' ? 'Manager' : JOB_NAMES[p.job])}, ${boatOf(data, p)}`)}</small>${p.mobile ? `<small>${telLink(p.mobile)}</small>` : ''}</div>${p.signIn ? '' : fleetPill('loaded', t('Not signed in yet'))}</div>
    ${p.canEdit ? allowCard(data, p) : ''}
    ${state.role === 'owner' && staffOn('pay') ? sfGroup(t('Salary')) + sfList([sfLine(t('Salary'), payTerms(p) || t('Not entered'), '', arDo('terms', id))]) : ''}
    ${signInCard(p)}
    ${sfGroup(t('Details'))}${sfList([
      p.canEdit ? sfLine(t('Name, job and boat'), t('Change these, or remove this staff member'), '', arDo('edit', id)) : '',
      ['days', 'leave', 'papers'].some(staffOn) && sfLine(t(['days', 'leave', 'papers'].every(staffOn) ? 'Days, leave and papers' : 'Their page'), p.now ? `${t('Today')}: ${t(DAY_NAMES[p.now])}` : staffOn('days') ? t('Today is not entered') : '', '', arGo('person', id)),
    ].filter(Boolean))}`;
}
function weekScreen(data, from){
  const days = Array.from({ length: 7 }, (_, i) => dayPlus(from, i));
  const short = { work: '\u2713', off: t('Off'), sick: t('Sick'), absent: '\u2715', leave: t('Leave') };
  const status = (p, day) => { const d = data.days.find(x => x.personId === p.id && x.day === day); return d ? d.status : data.leave.some(l => l.personId === p.id && l.status === 'approved' && l.from <= day && l.to >= day) ? 'leave' : usualDay(p, day, data.today); };
  return `${sfBack(arGo(''), t('Staff'))}<h2>${t('Work days')}</h2>
    ${sfStepper(`${fmtDMY(days[0])} \u2013 ${fmtDMY(days[6])}`, arGo('week', dayPlus(from, -7)), arGo('week', dayPlus(from, 7)), { day: from, act: 'pickweek' })}
    <p class="sub">${t('Tap a day to change it.')}</p>
    ${data.people.map(p => `<div class="fl-card"><b class="week-name">${esc(p.name)}</b><div class="week">${days.map(d => {
      const s = status(p, d), e = data.days.find(x => x.personId === p.id && x.day === d), extra = e && (e.overtime + e.holiday);
      return `<button type="button" class="${s || 'none'}${d === data.today ? ' now' : ''}" ${p.canEdit ? arDo('day', `${p.id}|${d}`) : 'disabled'} aria-label="${esc(`${dayName(d)}: ${s ? t(DAY_NAMES[s]) : t('Not entered')}`)}"><small>${t(weekdayOf(d))}</small><b>${short[s] || '\u2013'}</b>${extra ? `<small>+${fleetNumber(extra)}</small>` : ''}</button>`;
    }).join('')}</div></div>`).join('') || sfEmpty(t('No staff on the list yet.'))}`;
}
/* ---------------- Duty roster ---------------- */
// Who is on which trip in a week. Speedboats and supply boats each have their
// own; one boat can be chosen. A tap on a day changes that person's duty.
const roster = { kind: '', boatId: '', from: 'more' };
function openRoster(from){
  Object.assign(roster, { from, boatId: '' });
  staffReturn = null; justAdded = false;
  const now = todayHere();
  staff.show('roster', dayPlus(now, -new Date(now).getUTCDay())); staff.stale();
  cameFromSettings = from === 'more';
  if(location.hash === '#people') staff.draw(); else location.hash = 'people';
}
const dutyTrips = (d, id, day) => d.trips.filter(x => x.day === day && x.on.includes(id));
// An island in three letters: the first one and the next that are no vowels, so
// that Maalhos (MLH) and Maafushi (MFS) differ. Male is MLE, as everybody writes it.
function placeShort(stop){
  const name = placeOf(stop).name.toUpperCase().replace(/[^A-Z]/g, '');
  if(name === 'MALE') return 'MLE';
  const some = name.slice(0, 1) + name.slice(1).replace(/[AEIOU]/g, '').replace(/(.)\1+/g, '$1');
  return some.length > 2 ? some.slice(0, 3) : name.slice(0, 3);
}
// The trips of a day in a small box: when each leaves, and from where to where.
const dutyShort = trips => trips.map(x => `<span class="day-trip"><b>${esc(x.leaves || t('Trip'))}</b>${x.stops.length > 1 ? `<small class="way"><i>(</i>${placeShort(x.stops[0])}-${placeShort(x.stops[x.stops.length - 1])}<i>)</i></small>` : ''}</span>`).join('');
const dutyWay = x => [x.leaves, sfWay(x.stops)].filter(Boolean).join(' ');
// The day somebody has: off, sick or on leave, as entered; '' is as usual.
const dutyDay = (d, id, day) => (d.days.find(x => x.personId === id && x.day === day) || {}).status || (d.leave.some(l => l.personId === id && l.from <= day && l.to >= day) ? 'leave' : '');
function rosterScreen(d, from){
  const kinds = ['speedboat', 'cargo'].filter(k => d.boats.some(b => b.kind === k));
  if(!kinds.includes(roster.kind)) roster.kind = (d.boats.find(b => b.id === CURRENT_BOAT_ID) || {}).kind || kinds[0];
  const fleetBoats = d.boats.filter(b => b.kind === roster.kind);
  if(!fleetBoats.some(b => b.id === roster.boatId)) roster.boatId = '';
  const boats = fleetBoats.filter(b => !roster.boatId || b.id === roster.boatId), here = new Set(boats.map(b => b.id)), shown = d.trips.filter(x => here.has(x.boatId));
  const days = Array.from({ length: 7 }, (_, i) => dayPlus(from, i)), short = { off: t('Off'), sick: t('Sick'), absent: '\u2715', leave: t('Leave') };
  const cell = (p, day) => {
    const trips = dutyTrips(d, p.id, day), s = dutyDay(d, p.id, day), not = s && s !== 'work';
    const words = not ? short[s] : s === 'work' ? '\u2713' : '\u2013', more = trips.length && not ? short[s] : '';
    const say = [trips.map(x => `${dutyWay(x)}, ${boatNameOf(d, x.boatId)}`).join('; '), s ? t(DAY_NAMES[s]) : ''].filter(Boolean).join('. ') || t('No trip');
    return `<button type="button" class="${trips.length ? not ? 'sick' : 'work' : not ? s : 'none'}${day === d.today ? ' now' : ''}" ${p.canEdit || p.sails ? arDo('duty', `${p.id}|${day}`) : 'disabled'} aria-label="${esc(`${p.name}, ${dayName(day)}: ${say}`)}"><small>${t(weekdayOf(day))}</small>${dutyShort(trips) || `<b>${esc(words)}</b>`}${more ? `<small>${esc(more)}</small>` : ''}</button>`;
  };
  const card = p => `<div class="fl-card"><div class="duty-name"><b class="week-name">${esc(p.name)}</b><small>${t({ manager: 'Manager', ...JOB_NAMES }[p.job])}</small></div><div class="week duty">${days.map(x => cell(p, x)).join('')}</div></div>`;
  const group = (title, list) => list.length ? sfGroup(title) + list.map(card).join('') : '';
  const helps = p => !here.has(p.boatId) && shown.some(x => x.on.includes(p.id)), chip = (on, words, attr) => `<button type="button" class="filter-chip ${on ? 'active' : ''}" aria-pressed="${on}" ${attr}>${esc(words)}</button>`;
  const cards = `${boats.map(b => group(b.name, d.people.filter(p => p.boatId === b.id))).join('')}${group(t('From other boats'), d.people.filter(helps))}${roster.boatId ? '' : group(t('On no boat'), d.people.filter(p => !p.boatId && !helps(p)))}`;
  return `${sfBack(arDo('rosterback'), t(roster.from === 'more' ? 'More' : 'Staff'))}<h2>${t('Duty roster')}</h2>
    ${kinds.length > 1 ? `<div class="duty-kinds">${kinds.map(k => `<button type="button" class="pref-chip ${roster.kind === k ? 'on' : ''}" aria-pressed="${roster.kind === k}" ${arDo('rosterkind', k)}>${t(k === 'speedboat' ? 'Speedboats' : 'Supply boats')}</button>`).join('')}</div>` : ''}
    ${fleetBoats.length > 1 ? `<div class="filter-scroll-row duty-boats">${chip(!roster.boatId, t('All boats'), arDo('rosterboat', ''))}${fleetBoats.map(b => chip(roster.boatId === b.id, b.name, arDo('rosterboat', b.id))).join('')}</div>` : ''}
    ${sfStepper(`${fmtDMY(days[0])} \u2013 ${fmtDMY(days[6])}`, arGo('roster', dayPlus(from, -7)), arGo('roster', dayPlus(from, 7)), { day: from, act: 'rosterday' })}
    <p class="sub">${t('The time is when their trip leaves. Tap a day to change the duty.')}</p>
    ${cards || sfEmpty(t('No staff on these boats yet.'))}`;
}
async function changeDuty(id, day, button){
  const d = staff.get(staff.paths()[0]), p = d.people.find(x => x.id === id), mine = dutyTrips(d, id, day), s = dutyDay(d, id, day), past = day < d.today, name = x => boatNameOf(d, x.boatId);
  const free = past || !p.sails ? [] : d.trips.filter(x => x.day === day && x.status === 'open' && !x.on.includes(id) && (d.boats.find(b => b.id === x.boatId) || {}).kind === roster.kind && (!roster.boatId || x.boatId === roster.boatId));
  const state = x => x.status === 'sea' ? `, ${t('at sea now')}` : x.status === 'done' ? `, ${t('finished')}` : '';
  const now = [mine.length ? mine.map(x => `${dutyWay(x)}, ${name(x)}${state(x)}`).join('\n') : t('No trip'), s ? t(DAY_NAMES[s]) : ''].filter(Boolean).join('\n');
  const say = (label, value) => ({ label: t(label), value });
  const pick = await askChoice(`${p.name}, ${dayName(day)}`, now, [
    ...(free.length ? [{ label: t('Put on a trip'), value: 'put', main: true }] : []),
    ...(past ? [] : mine.filter(x => x.status === 'open').map(x => ({ label: tf('Take off {trip}', { trip: dutyWay(x) }), value: { off: x } }))),
    ...(p.canEdit ? [...(s === 'leave' || !staffOn('days') ? [] : [...(s === 'work' ? [] : [say('At work', 'work')]), ...(s === 'off' ? [] : [say('Day off', 'off')]), ...(s === 'sick' ? [] : [say('Sick', 'sick')])]), ...(d.days.some(x => x.personId === id && x.day === day) ? [say('Clear this day', 'clear')] : []), ...(past || s === 'leave' || !staffOn('leave') ? [] : [say('Give leave', 'leave')])] : []),
  ], '', t('Close'));
  if(!pick) return;
  if(pick === 'leave'){ staff.openForm(leaveForm(staff, staffPerson(id), staffPerson(id).leaveLeft)); return; }
  if(pick === 'put'){
    const x = free.length === 1 ? free[0] : await askChoice(tf('Which trip for {name}?', { name: p.name }), dayName(day), free.map(y => ({ label: `${dutyWay(y)}, ${name(y)}`, value: y })));
    if(x) await dutyOn(d, p, x, button);
    return;
  }
  if(pick.off){ await dutyOn(d, p, pick.off, button, true); return; }
  const was = d.days.find(x => x.personId === id && x.day === day) || { overtime: 0, holiday: 0 };
  if(!(await staff.send('PUT', staffPath(`/people/${id}/days/${day}`), { status: pick === 'clear' ? '' : pick, overtime: was.overtime, holiday: was.holiday }, { button }))) return;
  // Off or sick: the trips they are on that day need somebody else.
  const open = ['off', 'sick'].includes(pick) && !past ? mine.filter(x => x.status === 'open') : [];
  if(open.length && await staff.ask(tf('Also take {name} off the trips that day?', { name: p.name }), `${open.map(x => `${dutyWay(x)}, ${name(x)}`).join('\n')}\n${t('Then put other staff on them.')}`, 'Yes, take off', 'No, leave as it is')){
    for(const x of open) if(!(await staff.send('PUT', dutyPath(x), { out: id, in: null }, { button, say: 'Taken off' }))) break;
    crewChanged();
  }
  staff.stale(); staff.draw();
}
const dutyPath = x => `${x.kind === 'cargo' ? `/api/cargo/${x.boatId}` : `/api/speed/${CURRENT_BOAT_ID}`}/trips/${x.id}/crew`;
// The same questions as on the trip's own page: another island, the return
// trip, and whose place it is. A new captain takes the place of the one there.
async function dutyOn(d, p, x, button, off){
  const captain = !off && p.job === 'captain' && d.people.find(q => q.job === 'captain' && x.on.includes(q.id));
  Object.assign(place, { tripId: x.id, boatId: x.boatId, day: x.day, job: p.job, personId: captain ? captain.id : '', path: dutyPath(x), from: staff });
  deck.forget();
  button.disabled = true;
  await deck.refresh();
  button.disabled = false;
  if(!deck.paths().every(y => deck.get(y))){ alert(t('Could not load. Check your connection and try again.')); return; }
  const now = crewNow();
  if(!(off ? now.here : now.people).some(q => q.id === p.id)){ alert(t('Someone else just changed this. Look at it again.')); staff.stale(); staff.draw(); return; }
  await (off ? deckDo.takeoff : deckDo.put)(p.id, button);
}
function leaveScreen(data){
  cameFromSettings = justAdded = false;
  const waiting = data.leave.filter(l => l.status === 'waiting'), planned = data.leave.filter(l => l.status === 'approved');
  return `${sfBack(arGo(''), t('Staff'))}<h2>${t('Leave')}</h2><p class="sub">${t('To give leave, open their name.')}</p>
    ${waiting.length ? sfGroup(t('Leave request')) + waiting.map(l => leaveRequest(data, l)).join('') : ''}
    ${planned.length ? sfGroup(t('Planned')) + sfList(planned.map(l => { const p = data.people.find(x => x.id === l.personId); return p ? sfLine(p.name, `${t(LEAVE_NAMES[l.kind])}, ${leaveDays(l)}`, '', arGo('person', p.id)) : ''; })) : ''}
    ${data.leave.length ? '' : sfEmpty(t('No staff on leave'))}`;
}
function payScreen(data, m){
  const shown = data.people.filter(p => p.slip), total = shown.reduce((n, p) => n + p.slip.net, 0), left = shown.filter(p => !p.paidAt).reduce((n, p) => n + p.slip.net, 0);
  return `${sfBack(arGo(''), t('Staff'))}<h2>${t('Salaries')}</h2>${sfStepper(monthName(m), arGo('pay', monthPlus(m, -1)), arGo('pay', monthPlus(m, 1)))}
    ${sfSums([[t('Total'), fmtMoney(total)], [t('Still to pay'), fmtMoney(left)]])}
    ${sfList(data.people.map(p => p.slip ? sfLine(p.name, fmtMoney(p.slip.net), p.paidAt ? fleetPill('delivered', t('Paid')) : fleetPill('pending', t('Not paid')), arGo('slip', `${m}|${p.id}`))
      : state.role === 'owner' ? sfLine(p.name, t('No salary entered yet'), fleetPill('loaded', t('Add')), arGo('setup', p.id)) : sfLine(p.name, t('No salary entered yet')))) || sfEmpty(t('No staff on the list yet.'))}`;
}
function slipRows(s, count, trips){
  return [
    [t('Monthly salary'), fmtMoney(s.basic)], s.tripPay ? [tf('Trips ({n})', { n: trips }), fmtMoney(s.tripPay)] : null,
    s.overtime ? [tf('Extra hours ({n})', { n: fleetNumber(count.overtime + count.holiday) }), fmtMoney(s.overtime)] : null, s.allowance ? [t('Allowance'), fmtMoney(s.allowance)] : null,
    s.absence ? [tf('Days missed ({n})', { n: count.absent + count.unpaid }), `\u2212${fmtMoney(s.absence)}`] : null, /* only in months paid before the pension was removed */ s.pension ? [t('Pension, 7%'), `\u2212${fmtMoney(s.pension)}`] : null,
    s.advance ? [t('Paid in advance'), `\u2212${fmtMoney(s.advance)}`] : null, [t('To receive'), fmtMoney(s.net), 'sum'],
  ];
}
function slipScreen(data, arg){
  const [m, id] = arg.split('|'), p = data.people.find(x => x.id === id), back = sfBack(arGo('pay', m), t('Salaries'));
  if(!p || !p.slip) return `${back}${sfEmpty(t('No salary entered yet'))}`;
  const count = p.paidAt ? p.slip.count : p.count, extra = p.extra || {};
  return `${back}<div class="fl-top" style="margin-bottom:14px;"><div><h2>${esc(p.name)}</h2><small>${esc(monthName(m))}</small></div>${p.paidAt ? fleetPill('delivered', t('Paid')) : fleetPill('pending', t('Not paid'))}</div>
    ${sfSums(slipRows(p.slip, count, p.paidAt ? p.slip.trips : extra.trips))}
    ${extra.note ? `<p class="fl-hint" style="margin:0 0 12px;">${esc(extra.note)}</p>` : ''}
    <div class="fl-stack" style="margin-bottom:10px;">${sfBtn(t('Make the payslip'), arGo('payslip', arg), state.role === 'owner' ? '' : 'btn-primary btn-lg')}</div>
    ${state.role === 'owner' ? `<div class="fl-stack">${p.paidAt ? sfBtn(t('Mark as not paid'), arDo('unpaid', arg)) : sfBtn(t('Mark as paid'), arDo('paid', arg), 'btn-primary btn-lg') + sfBtn(t('Trips, allowance and advance'), arDo('extra', arg))}</div>` : ''}
    <p class="fl-hint" style="margin:0 0;">${tf('Extra hours count {a} times, on Fridays and holidays {b} times. A day missed takes off one thirtieth.', { a: fleetNumber((p.slip.times || [1.25, 1.5])[0]), b: fleetNumber((p.slip.times || [1.25, 1.5])[1]) })}</p>`;
}

/* ---------------- The payslip ----------------
   A page to print, save as a PDF or send as a picture. The owner and managers
   make it; it changes nothing. Always dark on white, like paper. */
const payslip = { name: '', html: '', file: null, making: null };
function payslipScreen(data, arg){
  const [m, id] = arg.split('|'), p = data.people.find(x => x.id === id), back = sfBack(arGo('slip', arg), t('Back'));
  if(!p || !p.slip) return `${back}${sfEmpty(t('No salary entered yet'))}`;
  const boats = (staff.get(staffPath()) || { boats: [] }).boats, boat = (boats.find(b => b.id === p.boatId) || {}).name || _boatNameCache[CURRENT_BOAT_ID] || '';
  const count = p.paidAt ? p.slip.count : p.count, trips = p.paidAt ? p.slip.trips : (p.extra || {}).trips;
  const html = `<div class="payslip-top"><div><h3>${t('Payslip')}</h3><span>${esc(monthName(m))}</span></div><b>${esc(boat)}</b></div>
    <dl><div><dt>${t('Name')}</dt><dd>${esc(p.name)}</dd></div><div><dt>${t('Job')}</dt><dd>${esc(t(JOB_NAMES[p.job]))}</dd></div><div><dt>${t('Salary')}</dt><dd>${p.paidAt ? esc(tf('Paid on {date}', { date: fmtDMY(fleetDay(p.paidAt)) })) : t('Not paid yet')}</dd></div></dl>
    <dl class="payslip-rows">${slipRows(p.slip, count, trips).filter(Boolean).map(([a, b, sum]) => `<div${sum ? ' class="sum"' : ''}><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>
    <div class="payslip-sign"><span>${t('For the boat')}</span><span>${t('Received by')}</span></div>`;
  if(html !== payslip.html){
    Object.assign(payslip, { html, name: `${t('Payslip')} ${p.name} ${monthName(m)}` });
    makePayslipPicture();
  }
  return `<div class="no-print">${back}</div><div class="payslip">${html}</div>
    <div class="fl-stack no-print">${sfBtn(t('Send the payslip'), arDo('shareslip'), 'btn-primary btn-lg')}${sfBtn(t('Print or save as PDF'), arDo('printslip'))}</div>
    ${p.paidAt ? '' : `<p class="fl-hint no-print" style="margin:0 2px;">${t('This salary is not marked as paid, so the amount can still change.')}</p>`}`;
}
function makePayslipPicture(){ makePicture(payslip); }

/* ---------------- Forms ---------------- */
function personForm(p, boatId, jobs){
  const data = staff.get(staffPath()), id = p ? p.id : newEntryId(), only = jobs && jobs.length === 1 && jobs[0];
  return {
    title: p ? 'Name, job and boat' : { captain: 'Add a captain', crew: 'Add crew', engineer: 'Add an engineer' }[only] || 'Add staff', sub: p ? '' : t('They sign in to the app with this mobile number. You get the link after saving.'),
    fields: [
      { id: 'name', label: 'Name', type: 'text', value: p && p.name }, { id: 'mobile', label: 'Mobile number', type: 'tel', value: p && p.mobile, hint: 'Leave it empty for staff who doesn\u2019t use the app.' },
      only ? null : { id: 'job', label: 'Job', type: 'select', value: p ? p.job : jobs ? jobs[0] : 'crew', options: options(JOB_NAMES).filter(([job]) => !jobs || jobs.includes(job)), hint: 'Captains and the ticket office can book seats for customers. You can change this for each staff member.' },
      state.role === 'owner' ? { id: 'boatId', label: 'Boat', type: 'select', value: p ? p.boatId || '' : boatId || (data.boats[0] || {}).id, options: [...data.boats.map(b => [b.id, b.name]), ['', t('No boat, or all boats')]] } : null,
    ],
    check: v => v.name ? '' : 'Enter the name.',
    submit: v => sfSend(p ? 'PUT' : 'POST', staffPath(p ? `/people/${id}` : '/people'), { ...(only && { job: only }), ...v, id }),
    done: () => { showToast(t('Saved')); if(p && staff.view === 'one'){ staff.closeForm(); return; } if(!p) justAdded = true; staff.go('setup', id); },
    ...(p && { remove: { label: 'Remove from staff', ask: 'Remove this staff member?', more: p.signIn ? 'Their sign-in to the app stops working too.' : '', path: staffPath(`/people/${id}`), done: () => { refreshSettings(); if(cameFromSettings) toStaffSettings(); else staff.go(''); } } }),
  };
}
// Removing somebody also takes them off the boat's sign-in list.
function refreshSettings(){ loadSettings().then(s => { state.settings = s; renderTabs(); }).catch(() => {}); }
function termsForm(p){
  const pay = p.pay || { type: 'monthly' };
  const need = type => { const show = (id, on) => ['sf-' + id].forEach(x => { const e = document.getElementById(x); e.closest('div[data-part]').style.display = on ? '' : 'none'; }); show('basic', type !== 'trip'); show('rate', type !== 'monthly'); };
  return {
    title: 'Salary', sub: p.name,
    fields: [
      { id: 'type', label: 'How are they paid?', type: 'select', value: pay.type, options: [['monthly', t('By the month')], ['trip', t('By the trip')], ['both', t('By the month and by the trip')]] },
      { id: 'h1', type: 'html', html: `<div data-part><label for="sf-basic">${t('Monthly salary, MVR')}</label><input type="text" inputmode="decimal" id="sf-basic" value="${esc(pay.basic || '')}"></div><div data-part><label for="sf-rate">${t('Pay for each trip, MVR')}</label><input type="text" inputmode="decimal" id="sf-rate" value="${esc(pay.rate || '')}"></div>` },
    ],
    wire: () => { const s = document.getElementById('sf-type'); s.addEventListener('change', () => need(s.value)); need(s.value); },
    submit: v => { const n = id => document.getElementById(`sf-${id}`).value.replace(/[,\s]/g, ''); return sfSend('PUT', staffPath(`/people/${p.id}/pay`), { ...v, basic: n('basic'), rate: n('rate') }); },
  };
}
function hoursForm(p, day, now){
  return {
    title: 'Extra hours', sub: `${p.name}, ${dayName(day)}`,
    fields: [{ id: 'overtime', label: 'Extra hours', type: 'num', value: now && now.overtime ? now.overtime : '' }, { id: 'holiday', label: 'Friday or holiday hours', type: 'num', value: now && now.holiday ? now.holiday : '' }],
    submit: v => sfSend('PUT', staffPath(`/people/${p.id}/days/${day}`), { status: 'work', ...v }),
  };
}
// What is the same for all staff. Only the owner opens it, from the staff settings.
function rulesForm(set){
  const days = (id, label, hint) => ({ id, label, type: 'num', value: set[id], hint });
  return {
    title: staffRulesName(), sub: t('These are the same for all staff on all your boats.'), back: toStaffSettings,
    fields: [...(!staffOn('leave') ? [] : [
      { id: 'h1', type: 'html', html: sfGroup(t('Days of leave each year')) },
      days('annual', 'Annual leave'), days('sick', 'Medical leave', 'Days you mark as Sick count too.'), days('family', 'Family responsibility leave', 'All days count, Fridays too. Each year starts again on 1 January.')]), ...(!staffOn('days') ? [] : [
      { id: 'h2', type: 'html', html: sfGroup(t('Extra hours')) },
      days('overtime', 'An extra hour is paid, times'), days('holiday', 'On Fridays and holidays, times', 'Salaries already marked as paid do not change.')]),
    ],
    submit: v => sfSend('PUT', staffPath('/rules'), { ...set, ...v }),
    done: () => { showToast(t('Saved')); toStaffSettings(); },
  };
}
function toStaffSettings(){ if(fromSetup){ backToSettings(); return; } if(gearReturn?.direct){ gearBack(); return; } staff.show(''); staff.stale(); navigateToSettingsSubtab('staff'); }
async function openAllStaff(){
  staffReturn = null;
  staff.show(''); staff.stale(); await staff.refresh();
  const data = staff.get(staffPath());
  if(!data || !data.rules){ alert(t(staff.failed || 'The app is being updated. Try again in a few minutes.')); return; }
  cameFromSettings = true;
  staff.form = rulesForm(data.rules);
  goTab('people');
}
// `ask` is for somebody's own request: the first day, and the dates other captains have.
function leaveForm(area, p, left, ask = {}){
  const id = newEntryId(), taken = ask.taken || [];
  return {
    title: p ? 'Give leave' : 'Ask for leave', sub: p ? p.name : '', save: p ? 'Save' : 'Send the request',
    fields: [{ id: 'kind', label: 'Kind of leave', type: 'select', value: 'annual', options: options(LEAVE_NAMES).map(([k, name]) => { const x = (left || []).find(y => y.kind === k); return [k, x ? tf('{name}, {n} left', { name, n: dayCount(daysLeft(x)) }) : name]; }) }, taken.length ? { id: 'taken', type: 'html', html: `<div class="fl-stop" id="leave-taken"><b>${t('Another captain has these dates')}</b>${taken.map(x => esc(leaveDays(x))).join('<br>')}</div>` } : null, { id: 'from', label: 'First day', type: 'date', value: ask.from }, { id: 'to', label: 'Last day', type: 'date', value: ask.from }, { id: 'note', label: 'Note (optional)', type: 'text', max: 200 }],
    wire: () => { const kind = document.getElementById('sf-kind'), note = document.getElementById('leave-taken'); if(note) kind.addEventListener('change', () => { note.hidden = kind.value !== 'annual'; }); },
    check: v => v.from && v.to ? v.to < v.from ? 'The last day is before the first day.' : '' : 'Enter the first and last day.',
    submit: v => sfSend('POST', staffPath('/leave'), { ...v, id, ...(p && { personId: p.id }) }),
    done: () => { showToast(t(p ? 'Saved' : 'Sent')); area.closeForm(); },
  };
}
function crewPaperForm(p, x){
  const id = x ? x.id : newEntryId();
  return {
    title: x ? crewPaperName(x) : t('Add a paper'), raw: true, sub: p.name,
    fields: [
      { id: 'type', label: 'Kind of paper', type: 'select', value: x ? x.type : 'licence', options: options(CREW_PAPERS) },
      { id: 'h', type: 'html', html: `<div id="paper-name"><label for="sf-other">${t('Name of the paper')}</label><input type="text" id="sf-other" maxlength="80" value="${esc(x && x.name)}"></div>` },
      { id: 'ends', label: 'Date it ends', type: 'date', value: x && x.ends },
      x && x.hasPhoto ? { id: 'seen', type: 'html', html: `<div id="paper-photo"><button type="button" class="btn btn-ghost" id="paper-see" style="width:100%;margin-bottom:12px;">${t('See the photo')}</button></div>` } : null,
      { id: 'photo', label: x && x.hasPhoto ? 'Change photo' : 'Add photo', type: 'photo' },
    ],
    wire: () => {
      const s = document.getElementById('sf-type'), show = () => { document.getElementById('paper-name').style.display = s.value === 'other' ? '' : 'none'; };
      s.addEventListener('change', show); show();
      document.getElementById('paper-see')?.addEventListener('click', e => showPhotoIn(document.getElementById('paper-photo'), staffPath(`/papers/${id}/photo`), e.currentTarget));
    },
    submit: v => sfSend('POST', staffPath(`/people/${p.id}/papers`), { ...v, id, name: document.getElementById('sf-other').value.trim() }, true),
    ...(x && { remove: { label: 'Delete', ask: 'Delete this paper?', path: staffPath(`/papers/${id}`) } }),
  };
}
async function showPhotoIn(box, path, button){
  button.disabled = true;
  try{ const r = await fleetGet(path); box.innerHTML = `<img class="fl-photo" alt="${t('Photo')}">`; box.firstChild.src = r.photo; }
  catch(e){ console.error('photo failed', e); button.disabled = false; alert(t(e.status && e.status < 500 ? e.message : 'Could not load. Check your connection and try again.')); }
}
function extraForm(m, p){
  const x = p.extra;
  return {
    title: 'Trips, allowance and advance', sub: `${p.name}, ${monthName(m)}`,
    fields: [
      p.terms && p.terms.type !== 'monthly' ? { id: 'trips', label: 'Trips this month', type: 'num', value: x.trips, hint: 'Counted from the boat\u2019s trips. Change it if they missed some.' } : null,
      { id: 'allowance', label: 'Allowance, MVR', type: 'num', value: x.allowance || '' }, { id: 'advance', label: 'Already paid in advance, MVR', type: 'num', value: x.advance || '' }, { id: 'note', label: 'Note (optional)', type: 'text', max: 200, value: x.note },
    ],
    submit: v => sfSend('PUT', staffPath(`/pay/${m}/${p.id}`), { trips: x.trips, ...v }),
  };
}

/* ---------------- My work ---------------- */
const workCal = { month: '', day: '' }; // what is open in the calendar; '' is now
const work = createArea({
  tab: 'work', source: () => staffPath(`/me?month=${workCal.month || todayHere().slice(0, 7)}`), screens: { '': (...a) => workOn() ? workHome(...a) : staffOffNote() },
  reset: () => Object.assign(workCal, { month: '', day: '' }),
  on: {
    month: m => { Object.assign(workCal, { month: m, day: '' }); work.draw(); },
    calday: day => { workCal.day = day; work.draw(); },
    ask: () => { const data = work.get(work.paths()[0]); work.openForm(leaveForm(work, null, data.leaveLeft, { from: workCal.day >= data.today ? workCal.day : '', taken: data.captainsOff })); },
    drop: async (id, b) => { if(await work.ask('Take back this request?', '', 'Take back')) work.act('DELETE', staffPath(`/leave/${id}`), {}, { button: b, say: 'Removed' }); },
    staff: () => { location.hash = 'people'; },
  },
});
const LEAVE_STATE = { waiting: ['pending', 'Asked'], approved: ['delivered', 'Approved'], refused: ['bad', 'Refused'] };
const leavePill = l => fleetPill(LEAVE_STATE[l.status][0], t(LEAVE_STATE[l.status][1]));
// One day of one person: what was entered, the leave on it and the trips.
// `status` is '' for a day still to come with nothing entered.
function workDay(data, c, day){
  const entry = c.days.find(d => d.day === day), on = c.leave.filter(l => l.from <= day && l.to >= day), leave = on.find(l => l.status === 'approved') || on.find(l => l.status === 'waiting');
  return { entry, leave, trips: (c.trips || []).filter(x => x.day === day), status: entry ? entry.status : leave && leave.status === 'approved' ? 'leave' : usualDay(data.person, day, data.today) };
}
const daysIn = m => Array.from({ length: Math.round((Date.parse(`${monthPlus(m, 1)}-01`) - Date.parse(`${m}-01`)) / 86400000) }, (_, i) => dayPlus(`${m}-01`, i));
function workCalendar(data, c, open){
  const short = { off: 'Off', sick: 'Sick', absent: '\u2715', leave: 'Leave', work: '\u2713' };
  const cell = day => {
    const { leave, trips, status: s } = workDay(data, c, day), not = s && s !== 'work', asked = !s && leave;
    const look = trips.length ? not ? 'sick' : 'work' : not ? s : asked ? 'asked' : 'none', words = t(short[s] || (asked ? 'Asked' : ''));
    const more = trips.length && (not || asked) ? t(not ? short[s] : 'Asked') : '';
    const say = [trips.map(x => `${dutyWay(x)}, ${x.boat}`).join('; '), s ? t(DAY_NAMES[s]) : asked ? t('Leave asked for') : ''].filter(Boolean).join('. ');
    return `<button type="button" class="${look}${day === data.today ? ' now' : ''}" aria-pressed="${day === open}" ${arDo('calday', day)} aria-label="${esc([dayName(day), say].filter(Boolean).join(': '))}"><small>${+day.slice(8)}</small>${dutyShort(trips) || `<b>${esc(words)}</b>`}${more ? `<small>${esc(more)}</small>` : ''}</button>`;
  };
  return `${sfStepper(monthName(c.month), arDo('month', monthPlus(c.month, -1)), arDo('month', monthPlus(c.month, 1)))}
    <div class="fl-card"><div class="week month-cal">${WEEK.map(d => `<span>${t(d)}</span>`).join('')}${'<i></i>'.repeat(new Date(`${c.month}-01`).getUTCDay())}${daysIn(c.month).map(cell).join('')}</div></div>`;
}
function workDayCard(data, c, day){
  const { entry, leave, trips, status } = workDay(data, c, day), hours = entry ? entry.overtime + entry.holiday : 0;
  const pills = { sea: ['in_transit', 'At sea'], done: ['delivered', 'Finished'] };
  const lines = [
    leave ? sfLine(t(LEAVE_NAMES[leave.kind]), [`${leaveDays(leave)}, ${leaveLength(leave)}`, leave.note].filter(Boolean).join('. '), leavePill(leave)) : '',
    status && !(leave && status === 'leave') ? sfLine(t(DAY_NAMES[status]), hours ? `${t('Extra hours')}: ${fleetNumber(hours)}` : '') : '',
  ].filter(Boolean);
  return `${sfGroup(day === data.today ? `${t('Today')}, ${dayName(day)}` : dayName(day))}
    ${sfTrips(trips.map(x => sfLine(dutyWay(x), x.boat, pills[x.status] ? fleetPill(pills[x.status][0], t(pills[x.status][1])) : '')))}${sfList(lines)}
    ${trips.length || lines.length ? '' : `<div class="fl-card"><span class="sub">${t('Nothing is planned for this day.')}</span></div>`}`;
}
function workHome(data){
  const p = data.person, back = state.role === 'manager' ? sfBack(arDo('staff'), t('Staff')) : '';
  if(!p) return `${back}<h2>${t('My work')}</h2>${sfEmpty(t('Ask the owner to add you to the staff list first.'))}`;
  // An older server sends no month: then there is no calendar yet.
  const now = data.today.slice(0, 7), c = data.month || { month: now, days: data.days.filter(d => d.day.startsWith(now)), leave: data.leave.filter(l => l.status !== 'refused') };
  const day = workCal.day || (c.month === now ? data.today : `${c.month}-01`), all = daysIn(c.month).filter(d => d <= data.today).map(d => workDay(data, c, d));
  const n = s => all.filter(x => x.status === s).length, extra = c.days.reduce((a, d) => a + d.overtime + d.holiday, 0), today = data.days.find(d => d.day === data.today), off = data.leave.find(l => l.status === 'approved' && l.from <= data.today && l.to >= data.today);
  return `${back}<div class="fl-top" style="margin-bottom:14px;"><div><h2>${t('My work')}</h2><small>${esc(`${p.name}, ${t(JOB_NAMES[p.job])}`)}</small></div>${dayPill(today ? today.status : off ? 'leave' : usualDay(p, data.today, data.today))}</div>
    <div class="cols"><div>${data.month ? `${workCalendar(data, c, day)}${workDayCard(data, c, day)}` : ''}
    ${staffOn('leave') ? sfBtn(t('Ask for leave'), `${arDo('ask')} style="width:100%;margin-bottom:18px;"`, 'btn-primary') : ''}</div>
    <div>${staffOn('days') || (c.trips && c.trips.length) ? sfGroup(monthName(c.month)) + sfSums([c.trips && c.trips.length ? [t('Trips'), c.trips.length] : null, ...(staffOn('days') ? [[t('Days at work'), n('work')], [t('Extra hours'), fleetNumber(extra)]] : []), n('absent') ? [t('Days missed'), n('absent')] : null]) : ''}
    ${leaveLeftCard(data.leaveLeft)}
    ${data.leave.length ? sfGroup(t('Leave')) + sfList(data.leave.map(l => sfLine(t(LEAVE_NAMES[l.kind]), leaveDays(l), leavePill(l), l.status === 'waiting' ? arDo('drop', l.id) : ''))) : ''}</div></div>`;
}
