// Private hire rules: what a boat asks for a hire, what a customer may send,
// how long the boat is away, and what goes back when plans change. Pure
// functions only.
//
// A hire is one customer with the whole boat for one price. Locals pay in MVR
// and tourists in USD, each with a price of its own; locals and tourists in one
// group pay as tourists. Only the owner, a manager or staff they allow set a price.
const { text, number, day } = require('./fleet-rules');
const { placeOf, sameStop, clock, leavesAt } = require('./booking-rules');
const { mobileKeys } = require('./access');

const HOUR = 3600000, ANSWER_HOURS = 24, HOLD = 24;      // for an answer, and for the first payment
const DEPOSITS = [25, 30, 50, 75, 100], FREE_HOURS = [24, 48, 72, 168], MOST_WAIT = 24, USUAL_MINS = 60;
const WHO = ['local', 'tourist', 'both'];
const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
// When the boat already has something at that time. A trip with bookings (`booked`)
// or another hire (`hired`): hide the boat, or let them ask anyway. A trip nobody
// booked (`empty`): ask first, go on without asking, or keep the trip. `gap`:
// minutes the boat is free before and after a hire. `back`: a trip that was
// cancelled for a hire goes on sale again when the hire falls through.
const CHOICES = { booked: ['hide', 'ask'], empty: ['ask', 'go', 'keep'], hired: ['hide', 'ask'], gap: [0, 30, 60, 120, 180], back: [true, false] };
const START = { on: false, deposit: 50, free: 48, ...Object.fromEntries(Object.entries(CHOICES).map(([k, all]) => [k, all[0]])) };
const settings = stored => ({ ...START, ...(stored || {}) });
function cleanSettings(raw){
  const v = raw || {};
  if(typeof v.on !== 'boolean' || !DEPOSITS.includes(v.deposit) || !FREE_HOURS.includes(v.free)) return { error: 'Something went wrong. Try again.' };
  const more = Object.fromEntries(Object.entries(CHOICES).map(([k, all]) => [k, v[k] === undefined ? all[0] : v[k]]));
  if(Object.entries(CHOICES).some(([k, all]) => !all.includes(more[k]))) return { error: 'Something went wrong. Try again.' };
  return { data: { on: v.on, deposit: v.deposit, free: v.free, ...more } };
}

// Two different islands, each written with its atoll when there are two of them.
function cleanWay(from, to){
  const ends = [from, to].map(s => placeOf(text(s, 60) || '')), missing = ends.find(p => p.atolls && !p.atoll), names = ends.map(p => p.atoll ? `${p.name} (${p.atoll})` : p.name);
  if(names.some(n => !n)) return { error: 'Choose where the trip starts and ends.' };
  if(missing) return { error: `There is more than one ${missing.name}. Write the atoll too, like ${missing.name} (${missing.atolls[0]}).` };
  if(sameStop(...names)) return { error: 'Choose two different places.' };
  return { from: names[0], to: names[1] };
}
/* A rate: { from, to, both, local, localBack, usd, usdBack, wait, hour, hourUsd, mins }.
   both: also from `to` to `from`. ...Back: there and back. wait: the hours the
   boat waits for that price, hour: for each hour more. mins: one way. A price
   that is empty: the boat sends the price for that. */
function cleanRate(raw){
  const v = raw || {}, way = cleanWay(v.from, v.to);
  if(way.error) return way;
  const sums = Object.fromEntries([['local', 1000000], ['localBack', 1000000], ['usd', 100000], ['usdBack', 100000], ['hour', 100000], ['hourUsd', 10000]].map(([k, most]) => [k, number(v[k], most, 2) || (Number.isNaN(number(v[k], most, 2)) ? NaN : null)]));
  const wait = number(v.wait, MOST_WAIT, 0), mins = number(v.mins, 1440, 0);
  if([...Object.values(sums), wait, mins].some(Number.isNaN)) return { error: 'Check the numbers.' };
  if(!sums.local && !sums.localBack && !sums.usd && !sums.usdBack) return { error: 'Enter at least one price.' };
  return { data: { ...way, both: v.both !== false, ...sums, wait: wait === null ? 3 : wait, mins: mins || USUAL_MINS } };
}
const rateFor = (rates, from, to) => rates.find(r => sameStop(r.from, from) && sameStop(r.to, to)) || rates.find(r => r.both && sameStop(r.from, to) && sameStop(r.to, from)) || null;
// What this hire costs by the boat's rates, or null: then the boat sends the price.
function priceOf(rate, ask){
  const usd = ask.who !== 'local';
  if(!rate) return null;
  const base = rate[`${usd ? 'usd' : 'local'}${ask.back ? 'Back' : ''}`], more = ask.back ? Math.max(0, ask.wait - rate.wait) : 0, hour = rate[usd ? 'hourUsd' : 'hour'];
  return !base || (more && !hour) ? null : { price: round(base + more * (hour || 0)), usd };
}
// A price the boat writes itself: { price, usd }.
function cleanPrice(raw){
  const v = raw || {}, n = number(v.price, v.usd === true ? 100000 : 1000000, 2);
  return n ? { data: { price: n, usd: v.usd === true } } : { error: 'Enter the price.' };
}

// What somebody asks for. `boat`: written by the boat's own people.
function cleanAsk(raw, now = Date.now()){
  const v = raw || {}, way = cleanWay(v.from, v.to), date = day(v.day), guests = number(v.guests, 200, 0), wait = v.back === true ? number(v.wait, MOST_WAIT, 0) : 0;
  if(way.error) return way;
  if(!date || Number.isNaN(date)) return { error: 'Choose the day.' };
  if(!clock(v.leaves)) return { error: 'Enter the time it leaves.' };
  if(leavesAt({ day: date, leaves: v.leaves }) <= now) return { error: 'This time has passed. Choose another day or time.' };
  if(leavesAt({ day: date, leaves: v.leaves }) > now + 366 * 24 * HOUR) return { error: 'Choose a day in the next 12 months.' };
  if(!guests) return { error: 'Enter how many guests.' };
  if(Number.isNaN(wait) || wait === null) return { error: 'Enter how many hours the boat waits.' };
  if(!WHO.includes(v.who)) return { error: 'Choose who travels.' };
  return { data: { ...way, day: date, leaves: v.leaves, guests, back: v.back === true, wait, who: v.who } };
}
function cleanWho(raw, spare){
  const v = raw || {}, name = text(v.name, 80), typed = text(v.mobile, 24), own = mobileKeys(typed || ''), mobile = own.length === 1 && /^[79]\d{6}$/.test(own[0]) ? own[0] : typed && /^\+?[\d\s()-]{7,24}$/.test(typed) && typed.replace(/\D/g, '').length >= 7 ? typed : !typed && spare || null;
  if(!name) return { error: 'Enter the name.' };
  if(!mobile) return { error: 'Check the mobile number.' };
  return { data: { name, mobile, note: text(v.note, 300) || '' } };
}

// When the boat is away for this hire: [from, until].
const spanOf = (ask, mins) => { const at = leavesAt(ask), m = mins || USUAL_MINS; return [at, at + (ask.back ? 2 * m + ask.wait * 60 : m) * 60000]; };
// The stops of the trip it becomes.
const stopsOf = ask => ask.back ? [ask.from, ask.to, ask.from] : [ask.from, ask.to];
const answerBy = (ask, now = Date.now()) => new Date(Math.min(now + ANSWER_HOURS * HOUR, leavesAt(ask))).toISOString();

/* Money. `b` is the booking of the hire: what is due is the price without the
   agent's share, and the deposit is a part of that. */
const KEYS = [['mvr', 'total', 'commission', 'deposit'], ['usd', 'total_usd', 'commission_usd', 'deposit_usd']];
const sums = (b, f) => Object.fromEntries(KEYS.map(([k, total, share, dep]) => [k, round(Math.max(0, f(Number(b[total]) - Number(b[share]), Number(b[dep]))))]));
const inParts = b => Number(b.deposit) + Number(b.deposit_usd) > 0;
const paidSoFar = b => sums(b, (due, dep) => b.paid_at ? due : b.got_at ? dep : 0);
const dueNow = b => sums(b, (due, dep) => b.paid_at ? 0 : b.got_at ? due - dep : inParts(b) ? dep : due);
const depositOf = (due, pct) => pct >= 100 ? 0 : round(due * pct / 100); // 0: all of it at once
// What goes back when the customer cancels now: everything until `free` hours
// before it leaves, and after that all but the deposit.
function backNow(b, trip, pct, free, now = Date.now()){
  const all = paidSoFar(b), early = now <= leavesAt(trip) - free * HOUR;
  return { early, ...(early ? all : sums(b, (due, dep) => (b.paid_at ? due : b.got_at ? dep : 0) - (pct >= 100 ? due : dep))) };
}
// An agent's share of a hire: a part of the price, or an amount for each guest.
function shareOf(link, price, usd, guests){
  const rate = link && link.commOn ? Number(usd ? link.commUsd : link.comm) : 0, n = round(link && link.kind === 'pct' ? price * rate / 100 : Math.min(rate * guests, price));
  return { mvr: usd ? 0 : n, usd: usd ? n : 0 };
}

module.exports = { settings, cleanSettings, cleanRate, rateFor, priceOf, cleanPrice, cleanAsk, cleanWho, spanOf, stopsOf, answerBy, paidSoFar, dueNow, depositOf, backNow, shareOf, inParts, HOLD, DEPOSITS, FREE_HOURS };
