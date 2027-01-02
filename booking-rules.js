// Booking rules: seat layouts, routes, fares, schedules, who may still buy a
// ticket and what comes next on a trip. Pure functions only.
//
// A trip's stops are numbered from 0. A leg is the way from one stop to the
// next, so a passenger from stop 0 to stop 2 needs their seat on legs 0 and 1.
const { text, number, day } = require('./fleet-rules');
const { mobileKeys } = require('./access');

const MAX_ROWS = 15, MAX_COLS = 4, MAX_STOPS = 6;
const PUBLIC_MAX = 6, COUNTER_MAX = 30;       // people in one booking
const PUBLIC_CLOSES = 30 * 60000;             // before leaving
const HOLD_HOURS = [1, 2, 6, 24];
const BOARD_MINS = [15, 20, 30, 45, 60, 90, 120]; // how long before a trip passengers may come on board
const PARCEL_STEPS = ['waiting', 'loaded', 'arrived', 'collected'];
const round = n => Math.round((n + Number.EPSILON) * 100) / 100;

/* Seats: { port: { rows, cols }, star: { rows, cols }, off: ['p-6-0'] } */
// Numbered from the front, left to right.
function seatList(layout){
  const out = [];
  if(!layout) return out;
  const off = new Set(layout.off);
  for(let r = 0; r < Math.max(layout.port.rows, layout.star.rows); r++){
    for(const [side, s] of [['p', layout.port], ['s', layout.star]]){
      for(let c = 0; r < s.rows && c < s.cols; c++) if(!off.has(`${side}-${r}-${c}`)) out.push({ n: String(out.length + 1), key: `${side}-${r}-${c}` });
    }
  }
  return out;
}
function cleanSeats(raw, passengers){
  const whole = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
  const v = raw || {}, side = s => s && whole(s.rows, 1, MAX_ROWS) && whole(s.cols, 0, MAX_COLS) ? { rows: s.rows, cols: s.cols } : null;
  const port = side(v.port), star = side(v.star);
  if(!port || !star) return { error: 'Check the rows and columns.' };
  const inside = k => { const m = /^([ps])-(\d+)-(\d+)$/.exec(k); const s = m && (m[1] === 'p' ? port : star); return s && +m[2] < s.rows && +m[3] < s.cols; };
  const data = { port, star, off: [...new Set(Array.isArray(v.off) ? v.off : [])].filter(k => typeof k === 'string' && inside(k)) };
  const count = seatList(data).length;
  if(!count) return { error: 'Add at least one seat.' };
  if(!passengers) return { error: 'First enter how many passengers the boat is registered for.' };
  if(count > passengers) return { error: 'There are more seats than the boat is registered to carry.' };
  return { data };
}

/* Routes: stops in order, and a fare for each pair of them: { local, usd }.
   Locals pay in MVR and tourists in USD. No usd price: no tourist tickets.
   Amounts in the two currencies are never added together.
   Children and infants have their own prices, in the same two currencies:
   { child: { local, usd }, infant: { local, usd } }. No child price: as an
   adult. No infant price: free. `ages` are the owner's: { infant: 2, child: 12 }
   means under 2, and 2 to 11. `off` are the ones the owner doesn't sell; their
   age and prices are kept for when they are turned on again.
   Routes saved before that have only childPct. */
const LITTLE = ['child', 'infant'];
function cleanAges(raw, off){
  const v = raw || {}, age = (who, usual) => { const n = number(v[who], 18, 2); return Number.isInteger(n) && n >= 1 ? n : off.includes(who) ? usual : NaN; };
  const infant = age('infant', 2), child = age('child', 12);
  return infant && child && (off.length || child > infant) ? { infant, child } : null;
}
const sells = (run, who) => !!run.ages && !(run.off || []).includes(who);
/* Islands with the same name in more than one atoll. A stop there is written
   with its atoll, "Maalhos (Baa)", so customers never get the wrong boat.
   The same atolls as MALDIVES_ATOLLS in index.html; a test compares them. */
const TWINS = {
  Dhidhdhoo: ['Haa Alifu', 'Alifu Dhaalu'], Feydhoo: ['Shaviyani', 'Seenu'], Goidhoo: ['Shaviyani', 'Baa'], Magoodhoo: ['Noonu', 'Faafu'],
  Maduvvari: ['Raa', 'Meemu'], Meedhoo: ['Raa', 'Dhaalu', 'Seenu'], Vaadhoo: ['Raa', 'Gaafu Dhaalu'], Maalhos: ['Baa', 'Alifu Alifu'],
  Guraidhoo: ['Kaafu', 'Thaa'], Omadhoo: ['Alifu Dhaalu', 'Thaa'], Thinadhoo: ['Vaavu', 'Gaafu Dhaalu'], Nilandhoo: ['Faafu', 'Gaafu Alifu'],
  Hithadhoo: ['Laamu', 'Seenu'], Maamendhoo: ['Laamu', 'Gaafu Alifu'],
};
// A stop as its island and atoll. No atoll: it is missing, or not needed.
function placeOf(stop){
  const m = /^(?:[a-z]{1,3}\.\s*)?([^(]*?)\s*(?:\((.*)\)?)?$/i.exec(String(stop).trim()) || [], name = Object.keys(TWINS).find(k => plain(k) === plain(m[1]));
  return name ? { name, atolls: TWINS[name], atoll: TWINS[name].find(a => plain(a) === plain(String(m[2] || '').replace(')', ''))) || '' } : { name: String(stop), atolls: null, atoll: '' };
}
const withAtoll = stop => { const p = placeOf(stop); return p.atoll ? `${p.name} (${p.atoll})` : stop; };
// The same place, also when one of the two was saved before atolls were.
const sameStop = (a, b) => { const x = placeOf(a), y = placeOf(b); return plain(x.name) === plain(y.name) && (!x.atoll || !y.atoll || x.atoll === y.atoll); };
// The same islands in the same order: only the atoll may be filled in.
const sameIslands = (a, b) => a.length === b.length && a.every((s, i) => s === b[i] || (placeOf(s).atolls && placeOf(s).name === placeOf(b[i]).name));
function atollMissing(stops){
  const p = stops.map(placeOf).find(x => x.atolls && !x.atoll);
  return p ? `There is more than one ${p.name}. Write the atoll too, like ${p.name} (${p.atolls[0]}).` : '';
}
function cleanRoute(raw){
  const v = raw || {}, stops = (Array.isArray(v.stops) ? v.stops : []).map(s => withAtoll(text(s, 60))).filter(Boolean);
  if(stops.length < 2) return { error: 'Enter where the route starts and ends.' };
  if(stops.length > MAX_STOPS) return { error: 'A route can have up to 6 stops.' };
  if(new Set(stops.map(plain)).size !== stops.length) return { error: 'The same stop is there twice.' };
  const fares = {}, given = v.fares || {}, off = LITTLE.filter(who => Array.isArray(v.off) && v.off.includes(who)), ages = v.ages === undefined ? null : cleanAges(v.ages, off);
  if(v.ages !== undefined && !ages) return { error: 'Check the ages. A child is older than an infant.' };
  for(let a = 0; a < stops.length; a++) for(let b = a + 1; b < stops.length; b++){
    const f = given[`${a}-${b}`] || {}, local = number(f.local, 1000000, 2), usd = number(f.usd, 100000, 2);
    if(!local || Number.isNaN(local) || Number.isNaN(usd)) return { error: 'Enter every ticket price.' };
    const one = { local, usd: usd || null };
    if(ages) for(const who of LITTLE){
      const p = f[who] || {}, mvr = number(p.local, 1000000, 2), dollars = number(p.usd, 100000, 2);
      if(Number.isNaN(mvr) || Number.isNaN(dollars)) return { error: 'Check the numbers.' };
      one[who] = { local: mvr, usd: one.usd ? dollars : null };
    }
    fares[`${a}-${b}`] = one;
  }
  const childPct = number(v.childPct, 100, 0), parcel = number(v.parcel, 1000000, 2);
  if(Number.isNaN(childPct) || Number.isNaN(parcel)) return { error: 'Check the numbers.' };
  // How long each part takes, for when the boat is free again and for the arrival times.
  const parts = Array.isArray(v.mins) ? v.mins.map(m => number(m, 600, 0)) : [], stay = number(v.stay, 120, 0), timed = parts.some(Boolean);
  if(parts.some(Number.isNaN) || Number.isNaN(stay)) return { error: 'Check the minutes.' };
  if(timed && (parts.length !== stops.length - 1 || !parts.every(Boolean))) return { error: 'Enter the minutes for every part of the route.' };
  return { data: { stops, ...(timed && { mins: parts, stay: stay || 0 }), fares, childPct: ages || childPct === null ? 100 : childPct, parcel: parcel || 0, ...(ages && { ages, off }) } };
}
// The route as it is travelled: the other way round, the fares stay the same.
function direction(route, back){
  const same = { childPct: route.childPct, parcel: route.parcel, ...(route.ages && { ages: route.ages, off: route.off }) };
  if(route.mins) Object.assign(same, { mins: back ? [...route.mins].reverse() : route.mins, stay: route.stay });
  if(!back) return { stops: route.stops, fares: route.fares, ...same };
  const last = route.stops.length - 1, fares = {};
  for(const [k, f] of Object.entries(route.fares)){ const [a, b] = k.split('-').map(Number); fares[`${last - b}-${last - a}`] = f; }
  return { stops: [...route.stops].reverse(), fares, ...same };
}
const fare = (run, from, to, p) => {
  const f = run.fares[`${from}-${to}`], money = p.visitor ? 'usd' : 'local', set = who => f[who] ? f[who][money] : null;
  if(p.infant) return set('infant') || 0;
  if(p.child && run.ages) return set('child') === null ? f[money] : set('child');
  return round(f[money] * (p.child ? run.childPct / 100 : 1));
};

const clock = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
function cleanSchedule(raw){
  const v = raw || {}, days = [...new Set(Array.isArray(v.days) ? v.days : [])].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  const from = day(v.from), to = day(v.to);
  if(!days.length) return { error: 'Choose at least one day.' };
  if(!clock(v.leaves)) return { error: 'Enter the time it leaves.' };
  if(!from || Number.isNaN(from) || Number.isNaN(to)) return { error: 'Enter the first day.' };
  if(to && to < from) return { error: 'The last day is before the first day.' };
  return { data: { days, leaves: v.leaves, back: v.back === true, from, to } };
}
function cleanTrip(raw, today){
  const v = raw || {}, date = day(v.day);
  if(!date || Number.isNaN(date) || date < today) return { error: 'Choose today or a later day.' };
  if(!clock(v.leaves)) return { error: 'Enter the time it leaves.' };
  return { data: { day: date, leaves: v.leaves, back: v.back === true } };
}

function goodMobile(v){ const m = mobileKeys(v); return m.length === 1 && /^[79]\d{6}$/.test(m[0]) ? m[0] : null; }
// A visitor's own number may be from any country.
function anyMobile(v){ const s = text(v, 24); return goodMobile(s) || (/^\+?[\d\s()-]{7,24}$/.test(s) && s.replace(/\D/g, '').length >= 7 ? s : null); }
const goodStops = (run, from, to) => Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from < to && to < run.stops.length;

const sumOf = (people, usd) => round(people.filter(p => p.usd === usd).reduce((n, p) => n + p.fare, 0));

// Who travels, with a free seat for each. `free` is the set of seat numbers.
function cleanBooking(raw, run, free, isPublic, most = PUBLIC_MAX){
  const v = raw || {}, people = Array.isArray(v.people) ? v.people : [], name = text(v.name, 80), mobile = anyMobile(v.mobile);
  if(!goodStops(run, v.from, v.to)) return { error: 'Choose where the trip starts and ends.' };
  if(!people.length) return { error: 'Choose at least one seat.' };
  if(people.length > (isPublic ? most : COUNTER_MAX)) return { error: 'That is too many people for one booking.' };
  if(!name) return { error: 'Enter the name.' };
  if(!mobile) return { error: 'Check the mobile number.' };
  const out = [];
  for(const p of people){
    if(!p || !text(p.name, 80)) return { error: 'Enter the name of every passenger.' };
    if(typeof p.seat !== 'string' || out.some(o => o.seat === p.seat)) return { error: 'Choose a seat for every passenger.' };
    if(!free.has(p.seat)) return { taken: true, error: 'One of these seats was just taken. Choose again.' };
    const one = { name: text(p.name, 80), seat: p.seat, visitor: p.visitor === true, child: p.child === true && p.infant !== true, infant: p.infant === true, idNo: text(p.idNo, 40) };
    if(one.visitor && !run.fares[`${v.from}-${v.to}`].usd) return { error: 'There is no tourist price for this trip yet.' };
    if(one.child && run.ages && !sells(run, 'child')) return { error: 'There is no child price for this trip.' };
    if(one.infant && !sells(run, 'infant')) return { error: 'There is no infant price for this trip.' };
    out.push({ ...one, usd: one.visitor, fare: fare(run, v.from, v.to, one) });
  }
  // Nobody at the boat sees a free booking first, so little ones come with an adult.
  if(isPublic && !out.some(p => p.fare)) return { error: 'An infant travels with an adult. Add a seat for the adult.' };
  return { data: { from: v.from, to: v.to, name, mobile, people: out, total: sumOf(out, false), totalUsd: sumOf(out, true) } };
}

const leavesAt = trip => Date.parse(`${trip.day}T${trip.leaves}:00+05:00`);
/* Where a trip is: step 0 is at the first stop, 1 on the way, 2 at the second */
const lastStep = trip => 2 * (trip.stops.length - 1);
// No boat leaves before its departure time; without a time, before its day.
// Answers why not, or ''. Only the owner and managers change that time.
function leavesTooEarly(day, leaves, now = Date.now()){
  const at = clock(leaves) || '00:00';
  if(!day || !(now < leavesAt({ day, leaves: at }))) return '';
  return `The boat can leave on ${String(day).split('-').reverse().join('/')} at ${at}. To leave earlier, the owner or a manager changes the departure date and time.`;
}
function nextStep(trip){
  const step = trip.step + 1;
  return { step, status: step >= lastStep(trip) ? 'done' : 'sea', leaving: step % 2 === 1 };
}
// Can a seat from this stop still be sold? Not once the boat has left its first stop.
// Nobody marked it as leaving within an hour of its time: it is closed, and
// goes only at a new time.
const LATEST = 60 * 60000;
const overdue = (trip, now = Date.now()) => trip.status === 'open' && !trip.step && now >= leavesAt(trip) + LATEST;
function selling(trip, from, isPublic, now, closes = PUBLIC_CLOSES){
  if(overdue(trip, now) || trip.status !== 'open' || trip.step > 2 * from) return false;
  return !isPublic || now < leavesAt(trip) - closes;
}
// When passengers may come on board: some minutes before it leaves, or from the
// moment the owner or a manager let it start earlier (trip.boardFrom).
const boardsAt = (trip, mins) => Math.min(leavesAt(trip) - mins * 60000, trip.boardFrom ? new Date(trip.boardFrom).getTime() : Infinity);
function boards(trip, mins){
  const at = new Date(boardsAt(trip, mins) + 5 * 3600000).toISOString();
  return { day: at.slice(0, 10), time: at.slice(11, 16) };
}
const boardingOpen = (trip, mins, now) => trip.status === 'sea' || now >= boardsAt(trip, mins);
// Starting earlier is for a trip of today, not one of another day.
const EARLY_BOARDING = 12 * 3600000;
const mayBoardEarly = (trip, now) => trip.status === 'open' && !overdue(trip, now) && leavesAt(trip) - now <= EARLY_BOARDING;
// How long seats are kept for somebody who hasn't paid.
const holdUntil = (trip, hours, now) => new Date(Math.min(now + hours * 3600000, leavesAt(trip))).toISOString();

/* ---------------- Changing plans ----------------
   What a customer may do with a paid ticket. The owner sets it: how many hours
   before the trip leaves counts as early and as too late, how much money goes
   back, and whether the trip can be changed or the money given back at all.
   charge, chargeUsd: kept by the boat for each passenger who paid in MVR or USD,
   only when the customer cancels. What the boat cancels goes back in full.
   unpaidCancel, unpaidMoved: a booking that is not paid yet may go on another
   trip at its own price when the boat cancels the trip or changes its time. */
const TICKET_RULES = { changes: true, refunds: true, early: 24, late: 3, pctEarly: 100, pctLate: 50, charge: 0, chargeUsd: 0, unpaidCancel: true, unpaidMoved: true };
// How many days ahead regular trips can be made.
const DAYS_AHEAD = [7, 14, 30, 60, 90];
const EARLY_HOURS = [6, 12, 24, 48, 72], LATE_HOURS = [1, 2, 3, 6, 12], CHANGE_DAYS = 30;
const ticketRules = stored => ({ ...TICKET_RULES, ...(stored || {}) });
function cleanTicketRules(raw){
  const v = raw || {}, pct = n => Number.isInteger(n) && n >= 0 && n <= 100;
  if(typeof v.changes !== 'boolean' || typeof v.refunds !== 'boolean' || !EARLY_HOURS.includes(v.early) || !LATE_HOURS.includes(v.late)) return { error: 'Something went wrong. Try again.' };
  if(v.late >= v.early) return { error: 'The first time must be longer before the trip than the last one.' };
  if(!pct(v.pctEarly) || !pct(v.pctLate)) return { error: 'Enter how much goes back, from 0 to 100 percent.' };
  const charge = v.charge || 0, chargeUsd = v.chargeUsd || 0, sum = n => typeof n === 'number' && n >= 0 && n <= 10000 && Math.round(n * 100) / 100 === n;
  if(!sum(charge) || !sum(chargeUsd)) return { error: 'Enter the refund charge as an amount, like 50.' };
  if(v.pctLate > v.pctEarly) return { error: 'Later can\u2019t give more money back than earlier.' };
  const unpaidCancel = v.unpaidCancel === undefined || v.unpaidCancel, unpaidMoved = v.unpaidMoved === undefined || v.unpaidMoved; // an older page doesn't send them
  if(typeof unpaidCancel !== 'boolean' || typeof unpaidMoved !== 'boolean') return { error: 'Something went wrong. Try again.' };
  return { data: { changes: v.changes, refunds: v.refunds, early: v.early, late: v.late, pctEarly: v.pctEarly, pctLate: v.pctLate, charge, chargeUsd, unpaidCancel, unpaidMoved } };
}
// A booking nobody paid yet: 'cancelled' or 'moved' when it may go on another
// trip because of the boat, or null. There is no money to give back. The rules
// are those of the boat now. `b`: { ended (by the trip), moved, boarded }.
function unpaidMay(b, trip, stored, now = Date.now()){
  const r = ticketRules(stored), at = leavesAt(trip);
  if(b.ended) return r.unpaidCancel && now < at + CHANGE_DAYS * 86400000 ? 'cancelled' : null;
  return b.moved && r.unpaidMoved && !b.boarded && trip.status === 'open' && now < at ? 'moved' : null;
}
// { change, pct, fault }: may they go on another trip, how many percent of the
// money goes back, and is it because of the boat: 'moved' or 'cancelled'. Then
// it is free and all of the money. `b`: { rules, cancelled, waits (money that
// still has to go back), asked, moved, changes, cap, boarded }.
function ticketMay(b, trip, now = Date.now()){
  const none = { change: false, pct: 0, fault: null }, at = leavesAt(trip);
  if(b.cancelled) return b.waits && !b.asked && now < at + CHANGE_DAYS * 86400000 ? { change: true, pct: 100, fault: 'cancelled' } : none;
  if(b.boarded || trip.status !== 'open' || now >= at) return none;
  if(b.moved) return { change: true, pct: 100, fault: 'moved' };
  const r = ticketRules(b.rules), left = at - now;
  if(left < r.late * 3600000) return none;
  // Going to a later trip doesn't bring back money that was gone already.
  const pct = r.refunds ? Math.min(left >= r.early * 3600000 ? r.pctEarly : r.pctLate, b.cap === null || b.cap === undefined ? 100 : b.cap) : 0;
  return { change: r.changes && !b.changes, pct, fault: null };
}

// What a scanned ticket is, on this trip. `later`: it may board before it is paid.
function ticketState(b, tripId, later){
  if(!b) return 'unknown';
  if(b.status === 'cancelled') return 'cancelled';
  if(b.tripId !== tripId) return 'wrong';
  if(b.people.every(p => p.boardedAt)) return 'used';
  return b.paidAt || later ? 'valid' : 'unpaid';
}
// Letters, accents and apostrophes don't matter when names are compared.
const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f'\u2019`.\s-]/g, '').toLowerCase();

function cleanParcel(raw, run){
  const v = raw || {}, price = number(v.price, 1000000, 2);
  const data = { sender: text(v.sender, 80), senderMobile: goodMobile(v.senderMobile), receiver: text(v.receiver, 80), receiverMobile: goodMobile(v.receiverMobile), what: text(v.what, 200), from: v.from, to: v.to, price: price || 0 };
  if(!goodStops(run, v.from, v.to)) return { error: 'Choose where the trip starts and ends.' };
  if(!data.sender || !data.receiver || !data.what) return { error: 'Please fill in every box.' };
  if(!data.senderMobile || !data.receiverMobile) return { error: 'Check the mobile number.' };
  if(Number.isNaN(price)) return { error: 'Check the numbers.' };
  return { data };
}

module.exports = {
  goodMobile,  HOLD_HOURS, BOARD_MINS, boards, boardsAt, boardingOpen, mayBoardEarly, PUBLIC_MAX, COUNTER_MAX, PARCEL_STEPS, seatList, cleanSeats, cleanRoute, direction, fare, cleanSchedule, cleanTrip, cleanBooking,
  leavesAt, LATEST, overdue, leavesTooEarly, nextStep, selling, holdUntil, ticketState, plain, cleanParcel, clock,
  DAYS_AHEAD, TICKET_RULES, CHANGE_DAYS, ticketRules, cleanTicketRules, ticketMay, unpaidMay, TWINS, placeOf, sameStop, sameIslands, atollMissing,
};
