// The planned trips of a cargo boat: what may be saved, which trips a weekly
// plan makes and which one takes cargo now. Pure functions only.
//
// The trips of a cargo boat are one saved list. A trip with `plan` was made
// from the weekly plan of that id; `cancelled` keeps it from being made again.
const crypto = require('crypto');
const { text, day: dateOf } = require('./fleet-rules');
const { cleanSchedule, sameStop, clock, leavesAt } = require('./booking-rules');

const MOST_ISLANDS = 15;
const dayPlus = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);

// Where it goes and when, for a weekly plan.
function cleanPlan(raw){
  const v = raw || {}, origin = text(v.origin, 80), destinations = (Array.isArray(v.destinations) ? v.destinations : []).slice(0, MOST_ISLANDS).map(x => text(x, 80)).filter(Boolean);
  if(!origin || !destinations.length) return { error: 'Choose where the trip starts and where it goes.' };
  if([origin, ...destinations].some((x, i, all) => all.findIndex(y => sameStop(x, y)) !== i)) return { error: 'The same island is there twice.' };
  const { data, error } = cleanSchedule(v);
  if(error) return { error };
  if(v.loading && !clock(v.loading)) return { error: 'Check the loading time.' };
  if(v.loading && v.loading > data.leaves) return { error: 'Departure time cannot be before loading time.' };
  const { back, ...when } = data;
  return { data: { ...when, origin, destinations, loading: v.loading || '', location: text(v.location, 120) || '' } };
}
// Another day or time for one trip.
function cleanMove(raw, today){
  const v = raw || {}, date = dateOf(v.day);
  if(!date || Number.isNaN(date) || date < today) return { error: 'Choose today or a later day.' };
  if(!clock(v.leaves)) return { error: 'Enter the time it leaves.' };
  if(v.loading && !clock(v.loading)) return { error: 'Check the loading time.' };
  // Loading may start on an earlier day; on the day of the trip it isn't kept.
  const from = v.loadingDay ? dateOf(v.loadingDay) : date;
  if(!from || Number.isNaN(from)) return { error: 'Choose the loading date.' };
  if(from > date) return { error: 'Loading cannot start after the day it leaves.' };
  if(from < date && !v.loading) return { error: 'Enter the loading time.' };
  if(from === date && v.loading && v.loading > v.leaves) return { error: 'Departure time cannot be before loading time.' };
  return { data: { day: date, leaves: v.leaves, loading: v.loading || '', loadingDay: from < date ? from : '' } };
}

const list = v => (Array.isArray(v) ? v : []).filter(t => t && typeof t === 'object');
const soonest = trips => [...trips].sort((a, b) => `${a.date || ''} ${a.departureTime || '99'}`.localeCompare(`${b.date || ''} ${b.departureTime || '99'}`));
const tripId = (planId, day) => `plan-${crypto.createHash('md5').update(planId + day).digest('hex')}`;

// A trip takes cargo from when somebody marked that loading started
// (`loadingAt`) until it leaves.
const takesCargo = t => !!t && !!t.loadingAt && !t.departed && !t.finished;
// No trip starts loading before its loading time; without one, before its day.
// Answers why not, or ''. Only the owner and managers change that time.
function tooEarly(t, now = Date.now()){
  const day = t.loadingDate || t.date, at = clock(t.loadingTime) || '00:00';
  if(!day || !(now < leavesAt({ day, leaves: at }))) return '';
  return `Loading can start on ${String(day).split('-').reverse().join('/')} at ${at}. To start earlier, the owner or a manager changes the loading date and time.`;
}
// Customers send cargo to the one active trip. When that one is over, the next
// planned trip takes its place.
function nextUp(trips){
  const open = list(trips).filter(t => !t.finished);
  if(open.some(t => t.active) || !open.some(t => t.plan || t.waits)) return trips; // `waits`: added while an earlier trip took cargo
  const next = soonest(open)[0];
  return trips.map(t => t === next ? { ...t, active: true } : t);
}
// The list with the trips of the coming days in it. `plans` are the boat's
// weekly plans, `used` the ids of trips with cargo. A planned trip without
// cargo that never left goes away again when its day is over or its plan is
// gone, or when it is more than `ahead` days away; with `remake` (the id of a plan that changed) its trips are made anew.
function planTrips(trips, plans, used, today, remake, ahead = 30){
  const idle = t => t.plan && !t.departed && !t.finished && !used.has(t.id);
  const last = dayPlus(today, ahead), far = t => t.date > last && t.id === tripId(t.plan, t.date); // one moved there by hand stays
  const kept = list(trips).filter(t => !(idle(t) && (t.date < today || (far(t) && !t.loadingAt) || (!t.loadingAt && (t.plan === remake || !plans.some(p => p.id === t.plan)))))), there = new Set(kept.map(t => t.id));
  const made = plans.flatMap(p => Array.from({ length: ahead + 1 }, (_, i) => dayPlus(today, i))
    .filter(day => p.days.includes(new Date(day).getUTCDay()) && day >= p.from && (!p.to || day <= p.to) && !there.has(tripId(p.id, day)))
    .map(day => ({ id: tripId(p.id, day), plan: p.id, origin: p.origin, destinations: p.destinations, date: day, loadingTime: p.loading, departureTime: p.leaves, location: p.location, active: false, createdAt: new Date().toISOString() })));
  // Before it has cargo, a planned trip makes way for an earlier one.
  const free = t => t.active && idle(t) && !t.picked;
  const all = [...kept, ...soonest(made)].map(t => free(t) ? { ...t, active: false } : t);
  return nextUp(all);
}

function startLoading(trips, trip){
  // Customers go on sending to a trip that is being loaded already.
  const busy = trips.some(t => t.id !== trip.id && t.active && takesCargo(t));
  return { loadingAt: new Date().toISOString(), picked: true, ...(busy ? { waits: true } : { active: true }) };
}
// What the people on board may change on a trip: that loading started, that it left, where it is and
// that it is over. null when they changed something else.
function crewTrips(stored, sent, sees){
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b), mine = list(stored).filter(t => sees(t.id));
  if(list(sent).length !== mine.length || !Array.isArray(sent)) return null;
  const out = [];
  for(const was of list(stored)){
    if(!sees(was.id)){ out.push(was); continue; }
    const now = sent.find(t => t && t.id === was.id);
    if(!now) return null;
    const { departed, arrivedIsland, arrivedAt, finished, finishedAt, active, loadingAt, picked, ...rest } = now, old = { ...was };
    for(const k of ['departed', 'arrivedIsland', 'arrivedAt', 'finished', 'finishedAt', 'active', 'loadingAt', 'picked']) delete old[k];
    if(!Object.keys({ ...old, ...rest }).every(k => same(old[k], rest[k]))) return null;
    if(was.finished){ out.push(was); continue; }
    if(arrivedIsland && !list(stored).some(t => t.id === was.id && (t.destinations || []).includes(arrivedIsland))) return null;
    if(finished && !departed) return null;
    const next = { ...was, departed: !!departed };
    if(arrivedIsland !== undefined) Object.assign(next, { arrivedIsland: arrivedIsland || null, arrivedAt: arrivedAt ? String(arrivedAt).slice(0, 40) : null });
    if(finished) Object.assign(next, { finished: true, finishedAt: new Date().toISOString() });
    if(loadingAt && !was.loadingAt && !was.departed) Object.assign(next, startLoading(list(stored), was));
    out.push(next);
  }
  // One trip at a time is the one customers send to.
  const now = out.find(t => t.active && !list(stored).some(x => x.id === t.id && x.active));
  return now ? out.map(t => t !== now && t.active ? { ...t, active: false } : t) : out;
}

module.exports = { cleanPlan, cleanMove, nextUp, planTrips, crewTrips, soonest, takesCargo, tooEarly };
