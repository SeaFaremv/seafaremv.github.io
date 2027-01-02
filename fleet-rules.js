// Fleet rules: what an entry may hold, what looks wrong, what is due. Pure
// functions only -- no database, no request, no clock -- so each can be
// tested on its own.

const KINDS = ['fuel', 'hours', 'fault', 'repair', 'paper'];
const PAPERS = ['insurance', 'registration', 'safety', 'radio', 'other'];
const PAPER_WARN_DAYS = 30;
const SERVICE_WARN_HOURS = 20;
const SERVICE_WARN_DAYS = 14;
const DAY = 86400000;

const maldivesDay = ms => new Date(ms + 5 * 3600000).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

const text = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const number = (v, max, places) => {
  if(v === null || v === undefined || v === '') return null;
  const n = Number(v), f = 10 ** places;
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * f) / f : NaN;
};
const day = v => {
  if(!v) return null;
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
  return ok ? v : NaN;
};
// One number for each engine. null: none given. NaN: something is wrong.
const engineHours = v => {
  if(v === null || v === undefined || (Array.isArray(v) && v.every(x => x === null || x === ''))) return null;
  if(!Array.isArray(v) || v.length > 4) return NaN;
  const out = v.map(x => number(x, 999999, 1));
  return out.some(x => x === null || Number.isNaN(x)) ? NaN : out;
};

// Returns { data } with only the fields this kind may hold, or { error }.
function cleanEntry(kind, raw){
  const v = raw && typeof raw === 'object' ? raw : {};
  if(kind === 'fuel'){
    const litres = number(v.litres, 100000, 1), total = number(v.total, 10000000, 2), hours = engineHours(v.hours);
    if(!litres) return { error: 'Enter the litres.' };
    if(!total) return { error: 'Enter the total price.' };
    if(Number.isNaN(hours)) return { error: 'Enter the hours for each engine.' };
    return { data: { litres, total, ...(hours && { hours }), ...(text(v.place, 80) && { place: text(v.place, 80) }) } };
  }
  if(kind === 'hours'){
    const hours = engineHours(v.hours);
    if(!hours || Number.isNaN(hours)) return { error: 'Enter the hours for each engine.' };
    return { data: { hours, ...(v.replaced === true && { replaced: true }) } };
  }
  if(kind === 'fault'){
    if(!text(v.what, 200)) return { error: 'Say what is wrong.' };
    return { data: { what: text(v.what, 200), stops: v.stops === true } };
  }
  if(kind === 'repair'){
    const cost = number(v.cost, 10000000, 2);
    if(!text(v.what, 200)) return { error: 'Say what work is being done.' };
    if(Number.isNaN(cost)) return { error: 'Check the cost.' };
    return { data: { what: text(v.what, 200), workshop: text(v.workshop, 80), cost, stops: v.stops === true, service: v.service === true,
      ...(text(v.faultId, 64) && { faultId: text(v.faultId, 64) }) } };
  }
  if(kind === 'paper'){
    const ends = day(v.ends);
    if(!PAPERS.includes(v.type)) return { error: 'Choose the kind of paper.' };
    if(v.type === 'other' && !text(v.name, 80)) return { error: 'Enter the name of the paper.' };
    if(!ends || Number.isNaN(ends)) return { error: 'Enter the date it ends.' };
    return { data: { type: v.type, ends, ...(v.type === 'other' && { name: text(v.name, 80) }) } };
  }
  return { error: 'Unknown kind of entry.' };
}

function cleanDetails(raw){
  const v = raw && typeof raw === 'object' ? raw : {};
  const length = number(v.length, 1000, 1), engines = number(v.engines, 4, 0), every = number(v.every, 100000, 0),
    serviceAt = number(v.serviceAt, 999999, 1), serviceOn = day(v.serviceOn), passengers = number(v.passengers, 500, 0);
  if([passengers, length, every, serviceAt, serviceOn].some(Number.isNaN) || engines === 0 || Number.isNaN(engines)) return { error: 'Check the numbers.' };
  return { data: { registration: text(v.registration, 40), length, engines: engines || 1, every: every || null, serviceAt, serviceOn, ...(passengers && { passengers }) } };
}

// A new reading against the last one. 'lower', 'high' (more than 24 hours a
// day since) or null. Only engines in both readings are compared.
function checkHours(last, next){
  if(!last || !next || !next.hours || next.replaced) return null;
  const spent = Math.max(0, (next.at - last.at) / 3600000);
  let high = false;
  for(let i = 0; i < Math.min(last.hours.length, next.hours.length); i++){
    if(next.hours[i] < last.hours[i]) return 'lower';
    if(next.hours[i] - last.hours[i] > spent + 1) high = true; // an hour of slack for rounding
  }
  return high ? 'high' : null;
}
// Price for a litre against the usual one: 'price' if more than 25% away.
function checkFuel(data, usual){
  return usual > 0 && Math.abs(data.total / data.litres - usual) / usual > 0.25 ? 'price' : null;
}

const highest = hours => hours && hours.length ? Math.max(...hours) : null;

// null when nothing is set. left is in engine hours, days in days.
function nextService(details, hours, today){
  const d = details || {}, now = highest(hours);
  if(d.serviceAt == null && !d.serviceOn) return null;
  return {
    at: d.serviceAt == null ? null : d.serviceAt, on: d.serviceOn || null,
    left: d.serviceAt == null || now === null ? null : Math.round((d.serviceAt - now) * 10) / 10,
    days: d.serviceOn ? daysBetween(today, d.serviceOn) : null,
  };
}
// After a service: count again from the hours it was finished at. The next
// date is the owner's to set.
function afterService(details, hours){
  const d = details || {}, now = highest(hours);
  return { ...d, serviceOn: null, serviceAt: d.every && now !== null ? now + d.every : null };
}
// After a new meter: the same hours are left as before it.
function afterNewMeter(details, before, after){
  const d = details || {};
  if(d.serviceAt == null || !before || !after) return d;
  return { ...d, serviceAt: Math.max(0, Math.round((d.serviceAt - highest(before) + highest(after)) * 10) / 10) };
}

// What needs doing on one boat, worst first.
function needsAttention({ faults = [], repairs = [], papers = [], service = null, waitingStaff = 0, waitingLeave = 0 }, today){
  const out = [];
  const stop = stoppedBy(faults, repairs);
  if(stop) out.push({ rank: 0, code: 'stopped', what: stop.what });
  for(const p of papers){
    const days = daysBetween(today, p.ends), paper = { type: p.type, name: p.name, ends: p.ends };
    if(days < 0) out.push({ rank: 1, code: 'paper_ended', ...paper });
    else if(days <= PAPER_WARN_DAYS) out.push({ rank: 3, code: 'paper_soon', days, ...paper });
  }
  if(service){
    if((service.left !== null && service.left <= 0) || (service.days !== null && service.days < 0)) out.push({ rank: 2, code: 'service_due' });
    else if(service.left !== null && service.left <= SERVICE_WARN_HOURS) out.push({ rank: 4, code: 'service_hours', hours: service.left });
    else if(service.days !== null && service.days <= SERVICE_WARN_DAYS) out.push({ rank: 4, code: 'service_days', days: service.days });
  }
  for(const f of faults) if(!f.stops) out.push({ rank: 5, code: 'fault', what: f.what });
  if(waitingStaff) out.push({ rank: 6, code: 'staff', count: waitingStaff });
  if(waitingLeave) out.push({ rank: 6, code: 'leave', count: waitingLeave });
  return out.sort((a, b) => a.rank - b.rank || (a.days || 0) - (b.days || 0));
}
// The open fault or unfinished repair that keeps the boat in, if any.
function stoppedBy(faults, repairs){ return faults.find(f => f.stops) || repairs.find(r => r.stops) || null; }

// Would saving `next` over `stored` make a trip leave?
function departing(stored, next){
  const gone = new Set((Array.isArray(stored) ? stored : []).filter(t => t && t.departed).map(t => t.id));
  return (Array.isArray(next) ? next : []).some(t => t && t.departed && !t.finished && !gone.has(t.id));
}
// What changed on a cargo boat's trips, to tell people: [{ trip, what, place }].
function tripNews(stored, next){
  const list = v => (Array.isArray(v) ? v : []).filter(t => t && t.id), before = list(stored);
  return list(next).flatMap(trip => {
    const was = before.find(t => t.id === trip.id);
    if(!was) return trip.departed || trip.finished ? [] : [{ trip, what: 'new' }];
    return [
      trip.loadingAt && !was.loadingAt && !trip.departed && !trip.finished && { trip, what: 'loading' },
      trip.departed && !was.departed && !was.finished && { trip, what: 'departed' },
      trip.departed && trip.arrivedIsland && trip.arrivedIsland !== was.arrivedIsland && { trip, what: 'arrived', place: String(trip.arrivedIsland) },
      trip.finished && !was.finished && { trip, what: 'finished' },
    ].filter(Boolean);
  });
}
// The status of a cargo boat and its next trips. A trip on a
// later day that is not being loaded doesn't keep the boat busy.
function tripStatus(trips, today){
  const open = (Array.isArray(trips) ? trips : []).filter(t => t && !t.finished);
  const trip = open.find(t => t.active) || open[0];
  if(!trip) return { status: 'free', trip: null, trips: [] };
  const show = t => ({ id: t.id, stops: [t.origin, ...(Array.isArray(t.destinations) ? t.destinations : [])].filter(Boolean), day: t.date || '', leaves: t.departureTime || '', sea: !!t.departed });
  const { origin, destinations, date, departureTime, arrivedIsland } = trip;
  return { status: !trip.departed ? trip.loadingAt ? 'loading' : trip.date === today ? 'planned' : 'free' : arrivedIsland ? 'delivering' : 'sea', trip: { origin, destinations, date, departureTime, arrivedIsland }, trips: [trip, ...open.filter(t => t !== trip).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))].slice(0, 3).map(show) };
}

// Parts of the app the owner can switch on when they need them. A new company
// starts without; one from before this has nothing stored, and keeps all.
const APP_PARTS = ['agents', 'hire', 'fuel'];
const SIMPLE_START = Object.fromEntries(APP_PARTS.map(k => [k, false]));
const appParts = stored => Object.fromEntries(APP_PARTS.map(k => [k, !stored || stored[k] !== false]));

module.exports = {
  APP_PARTS, SIMPLE_START, appParts,
  tripNews, text, number, day, daysBetween, PAPER_WARN_DAYS,
  KINDS, maldivesDay, cleanEntry, cleanDetails, checkHours, checkFuel, nextService, afterService, afterNewMeter,
  needsAttention, stoppedBy, departing, tripStatus,
};
