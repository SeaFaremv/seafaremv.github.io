// Planned trips of a cargo boat, on the Trip page: one trip or the same trip
// every week, the coming trips, and for each of them who sails, when it leaves
// and cancelling it. Who sails is changed with the same popup as on speedboats
// (booking.js).

const cargoPath = more => `/api/cargo/${CURRENT_BOAT_ID}${more || ''}`;
const plan = createArea({
  tab: 'dashboard',
  isOpen: () => planOpen() && plan.view !== 'form', // planForm draws that one
  source: () => cargoPath(),
  screens: { '': comingTrips, weeks: weeklyTrips, trip: plannedTrip },
  on: {
    leave: () => leavePlan(),
    setup: () => backToSettings(),
    ahead: async v => { if(await plan.send('PUT', cargoPath('/ahead'), { days: Number(v) }, { say: 'Saved' })) await tripsChanged(); plan.draw(); },
    day: d => { if(d){ plan.day = d; plan.draw(); } },
    trip: id => { plan.day = planned(id).day; openPlan('trip', id); },
    form: arg => openPlanForm(arg),
    crew: arg => {
      const [id, job, personId] = arg.split('|'), x = planned(id);
      openDeck({ tripId: id, boatId: CURRENT_BOAT_ID, day: x.day, job, personId: personId || '', path: cargoPath(`/trips/${id}/crew`), from: plan });
    },
    time: id => timeForm(id),
    loading: id => loadingForm(id),
    cancel: async (id, b) => {
      const x = planned(id);
      if(!(await plan.ask('Cancel this trip?', `${sfWay(x.stops)}\n${tripWhen(x)}\n\n${x.plan ? `${t('The other weekly trips stay.')} ` : ''}${t('You can reschedule it later.')}`, 'Yes, cancel the trip', 'No, keep the trip'))) return;
      if(await plan.send('POST', cargoPath(`/trips/${id}/cancel`), {}, { button: b, say: 'Trip cancelled' })){ await tripsChanged(); leaveTrip(); }
    },
    again: async (id, b) => {
      const x = planned(id), pick = await askAgain(x, sfWay(x.stops), tripWhen(x) || t('Not set'), x.people);
      if(!pick) return;
      const path = cargoPath(`/trips/${id}/reschedule`), open = async () => { plan.closeForm(); await tripsChanged(); plan.draw(); };
      if(pick === 'same'){ if(await plan.send('POST', path, {}, { button: b, say: 'Trip rescheduled' })) await open(); return; }
      const form = againForm(x, passed(x));
      plan.openForm({ ...form, fields: [...form.fields, ...loadingFields(passed(x) ? { ...x, day: todayHere(), loadingDay: '' } : x)], check: v => form.check({ ...v, loading: '' }) || loadingWrong(v), wire: loadingFollows, submit: v => { plan.day = v.day || plan.day; return sfSend('POST', path, v); }, done: () => { showToast(t('Trip rescheduled')); open(); } });
    },
    use: async (id, b) => {
      if(!(await plan.ask(planned(id).taking ? 'Let customers send to this trip?' : 'Start loading now?', `${sfWay(planned(id).stops)}\n${tripWhen(planned(id))}\n\n${t('Customers then send their cargo to this trip.')}`, planned(id).taking ? 'Yes' : 'Yes, start loading'))) return;
      if(await plan.send('POST', cargoPath(`/trips/${id}/use`), {}, { button: b })){ await tripsChanged(); plan.draw(); }
    },
    backtrip: () => leaveTrip(),
    visit: id => visitBoat(id),
  },
});
Object.assign(plan, { shown: false, fromFleet: false, home: '', time: 0, at: '', day: '' });
const planData = () => plan.get(cargoPath());
const planned = id => [...planData().trips, ...(planData().cancelled || [])].find(x => x.id === id);
// When loading may start: on the day of the trip, or on an earlier one.
const loadingFields = x => [{ id: 'loadingDay', label: 'Loading date', type: 'date', value: x.loadingDay || x.day }, { id: 'loading', label: 'Loading time', type: 'time', value: x.loading, hint: 'Nobody can start loading before this.' }];
const loadingWrong = v => !v.loadingDay ? 'Choose the loading date.' : v.loadingDay > v.day ? 'Loading cannot start after the day it leaves.' : v.loadingDay < v.day && !v.loading ? 'Enter the loading time.'
  : v.loadingDay === v.day && v.loading && v.leaves && v.loading > v.leaves ? 'Departure time cannot be before loading time.' : '';
// The loading date goes along when the day of the trip changes.
function loadingFollows(root, _read, _fail, id = 'day'){
  const day = document.getElementById('sf-' + id), from = document.getElementById('sf-loadingDay');
  let was = day.value;
  day.addEventListener('change', () => { if(day.value){ if(from.value === was) from.value = day.value; was = day.value; } });
}
const asTrip = x => ({ date: x.day, loadingDate: x.loadingDay, loadingTime: x.loading });
// One trip: when it leaves, or when loading may start. Each form leaves the
// other time as it is; loading on the day of the trip goes along to a new day.
const loadingBlocks = v => v.loadingDay > v.day || (v.loadingDay === v.day && v.loading > v.leaves);
function openTimeForm(id, title, fields, all, check){
  const x = planned(id);
  plan.openForm({
    title, sub: `${sfWay(x.stops)}. ${t('Only this trip changes.')}`, fields, check: v => check(all(v)),
    submit: v => { plan.day = all(v).day; return sfSend('PUT', cargoPath(`/trips/${id}/time`), all(v)); }, done: () => { showToast(t('Saved')); plan.closeForm(); tripsChanged(); },
  });
}
function timeForm(id){
  const x = planned(id);
  openTimeForm(id, 'Change the departure', [{ id: 'day', label: 'Day', type: 'date', value: x.day }, { id: 'leaves', label: 'Leaves at', type: 'time', value: x.leaves }],
    v => { const all = { ...v, loading: x.loading, loadingDay: x.loadingDay || v.day }; return x.taking && loadingBlocks(all) ? { ...v, loading: '', loadingDay: '' } : all; }, // loading has started: its time is over
    v => !v.day ? 'Choose the day.' : !v.leaves ? 'Enter the time it leaves.' : loadingBlocks(v) ? 'The boat cannot leave before loading starts. Change the loading time first.' : '');
}
function loadingForm(id){
  const x = planned(id);
  openTimeForm(id, 'Change the loading time', loadingFields(x), v => ({ ...v, day: x.day, leaves: x.leaves }), loadingWrong);
}
// From the Trip page: the form for the loading time of this trip, or for when it `leaves`.
function changeTripTime(id, leaves){ openPlan('trip', id); if(planData() && planned(id)) (leaves ? timeForm : loadingForm)(id); }
const tripWhen = x => [x.day && dayName(x.day), x.leaves].filter(Boolean).join(', ');

/* ---------------- Opening and leaving ---------------- */
function planOpen(){ return plan.shown && state.entryMode === 'internal' && state.tab === 'dashboard' && !isSpeedboat(); }
function openPlan(view, arg, fromFleet, fromSettings){
  Object.assign(plan, { shown: true, fromSettings: !!view && (fromSettings || (plan.shown && plan.fromSettings)), fromFleet: fromFleet || (plan.shown && plan.fromFleet) });
  plan.show(view, arg);
  if(state.tab !== 'dashboard'){ location.hash = 'dashboard'; return; }
  plan.clear(); renderDashboard();
}
function closePlan(){ Object.assign(plan, { shown: false, fromFleet: false, fromSettings: false, day: '' }); plan.show(''); }
function leavePlan(){
  closePlan();
  plan.clear(); renderDashboard();
}
// Back from one trip: to Fleet when it was opened there.
function leaveTrip(){
  if(plan.fromFleet){ closePlan(); fleetHome(); location.hash = 'fleet'; }
  else openPlan('');
}
window.addEventListener('hashchange', () => { if(location.hash !== '#dashboard' && plan.shown) closePlan(); });
// Asks the server again for the trips, here and on the Trip page.
async function tripsChanged(){
  plan.stale(); plan.time = 0; fleet.loadedAt = 0;
  try{ await loadPlan(true); state.trips = await loadTrips(); }catch(e){ console.error('trips not loaded again', e); }
}
async function loadPlan(now){
  const path = cargoPath();
  if(isSpeedboat() || visiting() || (!now && plan.at === path && plan.get(path) && Date.now() - plan.time < 5000)) return;
  Object.assign(plan, { at: path, time: Date.now() });
  const was = JSON.stringify(plan.get(path));
  await plan.refresh();
  if(JSON.stringify(plan.get(path)) !== was && path === cargoPath() && state.tab === 'dashboard' && !plan.shown && !document.querySelector('[data-choice]')) renderDashboard();
}

/* ---------------- On the Trip page ---------------- */
// Who sails the trip that is open: owner and managers.
function tripCrewBox(trip){
  const x = !visiting() && planData()?.trips.find(y => y.id === trip.id);
  return x && x.people && staffOn('crew') ? `<div data-plan-box>${crewLines(x.people, x.id, trip.departed)}</div>` : '';
}
function comingBox(trip){
  loadPlan().catch(e => console.error('planned trips not loaded', e));
  if(visiting()) return sfList([sfLine(tf('You are on {boat} for this trip', { boat: _boatNameCache[CURRENT_BOAT_ID] || t('another boat') }), t('Tap to go back to your own boat'), '', 'data-plan-home')]);
  const data = planData();
  if(!data) return '';
  const next = data.trips.filter(x => !trip || x.id !== trip.id), lead = isTripLead();
  const other = data.mine.map(x => sfLine(tf('Your trip on {boat}', { boat: x.boatName }), `${sfWay(x.stops)}, ${tripWhen(x)}`, '', arDo('visit', x.boatId)));
  if(!lead && !next.length && !other.length) return '';
  const more = next.length ? `${tripWhen(next[0])}${next.length > 1 ? `, ${countOf(next.length - 1, 'and 1 more', 'and {n} more')}` : ''}` : t(data.plans.length ? 'No coming trips' : 'Plan the same trip for every week');
  return `<div data-plan-box>${sfList([...other, ...(trip || next.length || data.plans.length ? [sfLine(t(lead ? 'Coming and weekly trips' : 'Your coming trips'), more, '', 'data-plan-open')] : [])])}</div>`;
}
function wirePlan(root){
  root.querySelectorAll('[data-plan-box]').forEach(b => plan.wire(b));
  root.querySelector('[data-plan-open]')?.addEventListener('click', () => openPlan(''));
  root.querySelector('[data-plan-home]')?.addEventListener('click', () => leaveVisit());
}

/* ---------------- The coming trips ---------------- */
// One day at a time, like Speedboat booking. It opens on today, or on the next
// day with a trip.
const planDay = data => plan.day || (data.trips.find(x => x.sea || x.day === data.today) || data.trips.find(x => x.day > data.today) || {}).day || data.today;
function comingTrips(data){
  const lead = isTripLead(), day = planDay(data), all = [...data.trips, ...(data.cancelled || []), ...(data.past || [])];
  const pill = x => x.cancelled ? fleetPill('bad', t('Cancelled')) : x.done ? fleetPill('loaded', t('Finished')) : x.sea ? fleetPill('in_transit', t('At sea')) : x.taking ? fleetPill('delivered', t('Taking cargo')) : '';
  const card = x => `<button type="button" class="fl-card fl-tap trip-shade" ${lead && !x.done ? arDo('trip', x.id) : 'disabled'}><div class="fl-top"><b class="trip-time">${esc(x.leaves || '--:--')}</b><div><b>${esc(sfWay(x.stops))}</b><small class="trip-boat">${uiIcon('cargo')}${esc(_boatNameCache[CURRENT_BOAT_ID] || '')}</small><small>${esc([x.cargo ? tf('{n} cargo', { n: x.cargo }) : x.done || x.cancelled ? '' : t('No cargo yet'), x.loading ? `${t('Loading')} ${loadingWords(asTrip(x))}` : '', x.otherCrew && !lead && staffOn('crew') ? t('other crew') : ''].filter(Boolean).join(', '))}</small>${lead && x.people && !x.cancelled && staffOn('crew') ? `<small>${esc(sailsWords(x.people))}</small>` : ''}</div>${pill(x)}</div></button>`;
  const here = all.filter(x => x.day === day).sort((x, y) => x.leaves < y.leaves ? -1 : 1), undated = data.trips.filter(x => !x.day);
  const next = here.length ? null : data.trips.find(x => x.day > day) || data.trips.filter(x => x.day).pop();
  return `${sfBack(arDo('leave'), t('Trip'))}<h2>${t(lead ? 'Coming trips' : 'Your coming trips')}</h2>
    ${sfStepper(day === data.today ? t('Today') : esc(dayName(day)), arDo('day', dayPlus(day, -1)), arDo('day', dayPlus(day, 1)), { day, act: 'day' })}
    ${here.map(card).join('') || sfEmpty(t(all.length ? 'No trips on this day.' : 'No trip has been planned yet.'))}
    ${next ? sfList([sfLine(t(next.day > day ? 'Next trip' : 'Last planned trip'), `${tripWhen(next)}, ${sfWay(next.stops)}`, '', arDo('day', next.day))]) : ''}
    ${undated.length ? sfGroup(t('No day set')) + undated.map(card).join('') : ''}
    ${lead ? `<div class="fl-pair">${sfBtn(t('Weekly trips'), arGo('weeks'))}${sfBtn(t('Add a trip'), arDo('form', 'one'), 'btn-primary')}</div>` : ''}
    ${data.mine.length ? sfGroup(t('On another boat')) + sfTrips(data.mine.map(x => sfLine(sfWay(x.stops), `${tripWhen(x)}, ${x.boatName}`, '', arDo('visit', x.boatId)))) : ''}`;
}
// Opened from the settings of the boat.
const weeksOfBoat = () => !fromSetup && inBoatSettings();
function plansFromSettings(){ return plan.shown && ['weeks', 'form'].includes(plan.view) && weeksOfBoat(); }
function weeklyTrips(data){
  const line = p => sfLine(`${p.leaves} ${sfWay([p.origin, ...p.destinations])}`, [daysWords(p.days), p.loading ? `${t('Loading')} ${p.loading}` : '', p.from > data.today ? tf('from {date}', { date: fmtDMY(p.from) }) : '', p.to ? tf('until {date}', { date: fmtDMY(p.to) }) : ''].filter(Boolean).join(', '), '', arDo('form', p.id));
  if(weeksOfBoat()) return `${sfBack(arDo('setup'), settingsBoatName())}<h2>${t('Trip settings')}</h2><p class="sub">${t(TRIP_SETTINGS)}</p>
    ${aheadPick(data.ahead)}
    ${regularTrips(data.plans, line)}
    <div class="fl-pair">${sfBtn(t('Add a daily trip'), arDo('form', 'day'), 'btn-primary')}${sfBtn(t('Add a weekly trip'), arDo('form', 'week'), 'btn-primary')}</div>`;
  return `${fromSetup || gearReturn || plan.fromSettings ? sfBack(arDo('setup'), fromSetup ? t('Setup') : settingsName()) : sfBack(arGo(''), t('Coming trips'))}<h2>${t('Weekly trips')}</h2><p class="sub">${t('Trips are made from these by themselves.')}</p>
    ${aheadPick(data.ahead)}
    ${sfTrips(data.plans.map(line)) || sfEmpty(t('No weekly trips yet.'))}
    ${sfBtn(t('Add a weekly trip'), `${arDo('form', 'week')} style="width:100%;"`, 'btn-primary')}`;
}
function plannedTrip(data, id){
  const x = planned(id), back = sfBack(arDo('backtrip'), t(plan.fromFleet ? 'Fleet' : 'Coming trips'));
  if(!x) return `${back}${sfEmpty(t('This trip is over.'))}`;
  if(x.cancelled) return `${back}
    <div class="fl-top" style="margin-bottom:10px;"><div><h2>${esc(sfWay(x.stops))}</h2><small>${esc([tripWhen(x), x.location].filter(Boolean).join(', '))}</small></div>${fleetPill('bad', t('Cancelled'))}</div>
    ${againBtn({ status: 'cancelled' }, id)}`;
  const waits = !x.sea && isTripLead(), early = waits && !x.taking ? loadingEarly(asTrip(x)) : '';
  return `${back}
    <div class="fl-top" style="margin-bottom:10px;"><div><h2>${esc(sfWay(x.stops))}</h2><small>${esc([tripWhen(x), x.location].filter(Boolean).join(', '))}</small></div>${x.sea ? fleetPill('in_transit', t('At sea')) : x.taking ? fleetPill('delivered', t('Taking cargo')) : ''}</div>
    ${x.people && staffOn('crew') ? sfGroup(t('Who sails')) + crewLines(x.people, id) : ''}
    ${sfGroup(t('Times'))}${sfList([
      sfLine(t('Departure'), waits ? t('Day and time it leaves') : '', `<b>${esc(tripWhen(x) || t('Not set'))}</b>`, waits ? arDo('time', id) : ''),
      sfLine(t('Loading'), waits && !x.taking ? t('Nobody can start before this') : '', `<b>${esc(x.day ? `${dayName(x.loadingDay || x.day)}, ${x.loading || '00:00'}` : x.loading || t('Not set'))}</b>`, waits && !x.taking ? arDo('loading', id) : ''),
      waits ? sfLine(t('Cancel this trip'), x.cargo ? t('Not possible while it has cargo') : '', '', x.cargo ? '' : arDo('cancel', id)) : '',
    ].filter(Boolean))}
    ${sfSums([[t('Cargo'), x.cargo || t('None')]])}
    ${x.active && (x.taking || x.sea) ? sfBtn(t('Open the trip'), `${arDo('leave')} style="width:100%;"`, 'btn-primary') : early ? `<p class="sub">${esc(early)}</p>` : waits ? sfBtn(t(x.taking ? 'Let customers send to this trip' : 'Start loading'), `${arDo('use', id)} style="width:100%;"`, x.active || x.taking ? 'btn-primary' : '') : ''}`;
}

/* ---------------- Planning: one trip, or every week ---------------- */
// `arg`: 'one', 'week' or the id of a weekly trip to change.
function openPlanForm(arg){ openPlan('form', arg); }
function planForm(panel, top){
  if(document.getElementById('create-trip-btn')) return; // keeps what has been typed
  const arg = plan.shown && plan.view === 'form' ? plan.arg : 'one', old = (planData()?.plans || []).find(p => p.id === arg), id = old ? old.id : newEntryId();
  const way = { from: old ? old.origin : '', add: '' }, routes = state.settings.routes || [], jetties = state.settings.originLoadingLocations || {}, today = todayHere();
  let islands = old ? [...old.destinations] : [], daily = arg === 'day', weekly = !!old || daily || arg === 'week';
  const last = !old && (state.trips || []).filter(x => x.finished && !x.cancelled).sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))[0];
  const known = [...new Set([...routes.flatMap(r => [r.origin, ...(r.destinations || [])]), ...(last ? [last.origin, ...(last.destinations || [])] : [])])].filter(Boolean);
  const field = f => formField(f);
  panel.innerHTML = `${plan.shown ? `<button type="button" class="btn-link sf-back" id="plan-back">${uiIcon('back')}${t(weeksOfBoat() ? 'Trip settings' : weekly ? 'Weekly trips' : 'Coming trips')}</button>` : ''}${top || ''}
    <h2>${t(old ? old.days.length === 7 ? 'Daily trip' : 'Weekly trip' : daily ? 'Add a daily trip' : weeksOfBoat() ? 'Add a weekly trip' : 'Plan the next trip')}</h2>
    ${old || daily || weeksOfBoat() ? '' : `<div class="mode-toggle plan-kind" role="group" aria-label="${t('How often')}"><button type="button" data-kind="">${t('One trip')}</button><button type="button" data-kind="week">${t('Every week')}</button></div>`}
    <p class="sub" id="plan-say"></p>
    ${last ? `<button type="button" class="btn btn-ghost" id="repeat-trip-btn" style="width:100%;margin-bottom:14px;">${t('Same as last trip')}: ${escapeHtml(last.origin)} \u2192 ${escapeHtml((last.destinations || []).join(', '))}</button>` : ''}
    <form id="plan-form" class="sf-card" novalidate>
      ${placeFields(way, [[['from', 'From'], ['add', 'To which islands?']]], known, 'Your islands')}
      <div class="dest-chips" id="trip-dest-chips"></div>
      <div ${daily ? 'hidden' : 'data-when="week"'}>${field({ id: 'days', label: 'Days', type: 'days', value: old ? old.days : daily ? [0, 1, 2, 3, 4, 5, 6] : [] })}</div>
      <div data-when="one">${field({ id: 'date', label: 'Trip date', type: 'date', value: today })}</div>
      <div data-when="one">${field({ id: 'loadingDay', label: 'Loading date', type: 'date', value: today, hint: 'Nobody can start loading before this date and time.' })}</div>
      <div class="sf-two"><div>${field({ id: 'loading', label: 'Loading time', type: 'time', value: old ? old.loading : '' })}</div><div>${field({ id: 'leaves', label: 'Leaves at', type: 'time', value: old ? old.leaves : '' })}</div></div>
      ${field({ id: 'location', label: 'Loading place or jetty (optional)', type: 'text', max: 120, value: old ? old.location : '' })}
      <div data-when="week" class="sf-two"><div>${field({ id: 'first', label: 'First day', type: 'date', value: old ? old.from : today })}</div><div>${field({ id: 'last', label: 'Last day (optional)', type: 'date', value: old && old.to })}</div></div>
      <div class="pin-error" id="plan-error" role="alert"></div>
      <button type="submit" class="btn btn-primary btn-lg" id="create-trip-btn"></button>
    </form>
    ${old ? `<button type="button" class="btn btn-danger" id="plan-remove" style="width:100%;margin-top:12px;">${t(old.days.length === 7 ? 'Remove this daily trip' : 'Remove this weekly trip')}</button>` : ''}`;
  const el = x => document.getElementById(x), val = x => el('sf-' + x).value.trim(), fail = words => { el('plan-error').textContent = words ? t(words) : ''; };
  const chips = () => {
    el('trip-dest-chips').innerHTML = islands.map((d, i) => `<button type="button" data-drop="${i}" aria-label="${t('Remove')} ${escapeHtml(d)}">${escapeHtml(d)} \u2715</button>`).join('');
    el('trip-dest-chips').querySelectorAll('[data-drop]').forEach(b => b.addEventListener('click', () => { islands.splice(+b.dataset.drop, 1); chips(); }));
  };
  const kind = () => {
    panel.querySelectorAll('[data-when]').forEach(x => { x.hidden = (x.dataset.when === 'week') !== weekly; });
    panel.querySelectorAll('[data-kind]').forEach(b => { const on = (b.dataset.kind === 'week') === weekly; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on); });
    el('plan-say').textContent = t(weekly ? 'The trips are made by themselves.' : 'Customers can send cargo once loading has started.');
    el('create-trip-btn').textContent = t(weekly ? 'Save' : 'Create trip');
    fail('');
  };
  const redraw = () => wirePlaceFields(panel, picked);
  const jetty = () => { if(!val('location')) el('sf-location').value = (routes.find(r => r.origin === way.from && r.location) || {}).location || jetties[way.from] || ''; };
  function picked(){
    fail('');
    if(way.add){
      if(!islands.some(x => sameStop(x, way.add))) islands.push(way.add);
      Object.assign(way, { add: '', addIn: '' });
    } else if(way.from){
      jetty();
      if(!islands.length) islands = [...new Set(routes.filter(r => r.origin === way.from).flatMap(r => r.destinations || []))];
    }
    chips();
  }
  redraw(); chips(); kind();
  el('plan-back')?.addEventListener('click', () => openPlan(weekly ? 'weeks' : ''));
  panel.querySelectorAll('[data-kind]').forEach(b => b.addEventListener('click', () => { weekly = b.dataset.kind === 'week'; kind(); }));
  panel.querySelectorAll('.sf-days button').forEach(b => b.addEventListener('click', () => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true')));
  el('repeat-trip-btn')?.addEventListener('click', () => {
    Object.assign(way, { from: last.origin, fromIn: '' }); islands = [...(last.destinations || [])];
    el('find-from').innerHTML = `<span>${esc(placeOf(last.origin).name)}</span>${uiIcon('chev', 'chev')}`;
    for(const [box, value] of [['location', last.location || jetties[last.origin]], ['loading', last.loadingTime], ['leaves', last.departureTime]]) el('sf-' + box).value = value || '';
    chips(); fail('');
  });
  loadingFollows(panel, null, null, 'date');
  el('plan-remove')?.addEventListener('click', async e => {
    if(!(await plan.ask(old.days.length === 7 ? 'Remove this daily trip?' : 'Remove this weekly trip?', t('Its coming trips are taken off the list. Trips that already have cargo stay.'), 'Remove'))) return;
    if(await plan.send('DELETE', cargoPath(`/plans/${old.id}`), {}, { button: e.target, say: 'Removed' })){ await tripsChanged(); openPlan('weeks'); }
  });
  el('plan-form').addEventListener('submit', async e => {
    e.preventDefault();
    const loading = val('loading'), leaves = val('leaves'), days = [...panel.querySelectorAll('.sf-days [aria-pressed="true"]')].map(b => +b.dataset.day), btn = el('create-trip-btn');
    const wrong = !way.from || !islands.length ? 'Choose where the trip starts and where it goes.' : islands.some(x => sameStop(x, way.from)) ? 'The same island is there twice.'
      : weekly && !days.length ? 'Choose at least one day.' : !weekly && !val('date') ? 'Choose the day.' : weekly && !leaves ? 'Enter the time it leaves.' : !weekly ? loadingWrong({ day: val('date'), loadingDay: val('loadingDay'), loading, leaves }) : loading && leaves && leaves < loading ? 'Departure time cannot be before loading time.' : '';
    fail(wrong);
    if(wrong || btn.disabled) return;
    btn.disabled = true;
    try{
      if(weekly){
        await sfSend('PUT', cargoPath(`/plans/${id}`), { origin: way.from, destinations: islands, days, loading, leaves, location: val('location'), from: val('first') || today, to: val('last') || null });
        btn.remove(); // the form is done
        await tripsChanged();
        showToast(t('Saved')); openPlan('weeks');
      } else {
        const date = val('date'), now = await addOneTrip({ origin: way.from, destinations: islands, date, loadingDate: val('loadingDay') < date ? val('loadingDay') : '', loadingTime: loading, departureTime: leaves, location: val('location') });
        btn.remove();
        await tripsChanged();
        if(now) leavePlan(); else { showToast(t('Saved')); plan.day = date; openPlan(''); }
        document.getElementById('panel').scrollTop = 0; window.scrollTo(0, 0);
      }
    }catch(err){
      console.error('trip not saved', err);
      btn.disabled = false;
      fail(err.status && err.status < 500 ? err.message : 'Could not save. Check your connection and try again.');
    }
  });
}
// Answers whether it takes cargo now. It waits when an earlier trip still does.
async function addOneTrip(x){
  const def = state.settings.tripDefaults || {}, at = y => `${y.date} ${y.departureTime || ''}`;
  const trip = { id: 'trip-' + Date.now(), ...x, boatContacts: def.boatContacts || '', trackingLink: def.trackingLink || '', viberLink: def.viberLink || '', whatsappLink: def.whatsappLink || '', active: true, createdAt: new Date().toISOString() };
  await withFreshTrips(list => {
    trip.active = !list.some(y => y.active && !y.finished && at(y) <= at(trip));
    if(trip.active) list.forEach(y => { y.active = false; }); else trip.waits = true;
    list.push(trip);
  });
  if(x.location) withFreshSettings(s => { s.originLoadingLocations = { ...s.originLoadingLocations, [x.origin]: x.location }; }).catch(e => console.error('could not remember jetty', e));
  createGoogleSheetForTrip(trip);
  return trip.active;
}

/* ---------------- On another boat for one trip ---------------- */
// Somebody put on a trip of another cargo boat works with that boat's cargo
// until they go back or the trip is over. Loading the app again starts at home.
function visiting(){ return state.role === 'staff' && !!plan.home && plan.home !== CURRENT_BOAT_ID; }
async function goToBoat(id){
  closePlan();
  CURRENT_BOAT_ID = id;
  rememberBoat({ id, kind: 'cargo' });
  Object.assign(state, { shipments: [], trips: [], addCustomerOpen: false });
  document.getElementById('panel').innerHTML = `<div class="empty" style="padding:48px 20px;">${t('Loading\u2026')}</div>`;
  await refreshData();
  updateHeaderLine();
  if(state.tab === 'dashboard') render(); else location.hash = 'dashboard';
}
async function visitBoat(id){
  const x = planData()?.mine.find(y => y.boatId === id);
  if(x) _boatNameCache[id] = x.boatName;
  if(!visiting()) plan.home = CURRENT_BOAT_ID;
  await goToBoat(id);
}
async function leaveVisit(){ const home = plan.home; plan.home = ''; await goToBoat(home); }
// Are they still on it?
async function checkVisit(){
  const at = CURRENT_BOAT_ID, data = await fleetGet(`/api/cargo/${plan.home}`);
  if(!visiting() || at !== CURRENT_BOAT_ID || data.mine.some(x => x.boatId === at)) return;
  showToast(t('That trip is over for you. You are back on your own boat.'), 4000);
  await leaveVisit();
}
