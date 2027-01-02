// Where a boat is, and whether it can be somewhere in time. No database here.
//
// A route may say how long each part takes: mins [75, 20, 25] and stay, the
// minutes at each island on the way. Without that an hour is counted for each part.
const { sameStop, leavesAt } = require('./booking-rules');

const PART = 60, STEP = 15 * 60000, MIN = 60000;
const isTimed = run => Array.isArray(run.mins) && run.mins.length === run.stops.length - 1;
const partsOf = run => isTimed(run) ? run.mins : run.stops.slice(1).map(() => PART);
const sum = list => list.reduce((n, x) => n + x, 0);
// Minutes from leaving the first island to arriving at the last one.
const takes = run => sum(partsOf(run)) + (isTimed(run) ? (run.stay || 0) * (run.stops.length - 2) : 0);

// Minutes between two islands without stopping, by what this fleet entered:
// its routes with times, then its hire prices, then an hour for each part.
function travel(routes, rates){
  const along = (a, b, list) => {
    const found = list.flatMap(r => {
      const i = r.stops.findIndex(s => sameStop(s, a)), j = r.stops.findIndex(s => sameStop(s, b));
      return i < 0 || j < 0 ? [] : [sum(partsOf(r).slice(Math.min(i, j), Math.max(i, j)))];
    });
    return found.length ? Math.min(...found) : null;
  };
  const priced = (a, b) => { const r = rates.find(x => (sameStop(x.from, a) && sameStop(x.to, b)) || (sameStop(x.from, b) && sameStop(x.to, a))); return r ? r.mins : null; };
  const timed = routes.filter(isTimed), rest = routes.filter(r => !isTimed(r));
  const any = list => { for(const f of list){ const n = f(); if(n !== null) return n; } return PART; };
  return {
    empty: (a, b) => sameStop(a, b) ? 0 : any([() => along(a, b, timed), () => priced(a, b), () => along(a, b, rest)]),
    // A hire goes straight there: the time of its price counts first.
    hire: (a, b) => any([() => priced(a, b), () => along(a, b, timed), () => along(a, b, rest)]),
  };
}

/* One thing a boat does: { id, from, until, start, end, hired, timed } with from and
   until in milliseconds, start and end the islands. */
const tripItem = t => { const from = leavesAt(t); return { id: t.id, from, until: from + takes(t.run) * MIN, start: t.run.stops[0], end: t.run.stops[t.run.stops.length - 1], stops: t.run.stops, day: t.day, leaves: t.leaves, hired: false, timed: isTimed(t.run), ...(isTimed(t.run) && { mins: t.run.mins, stay: t.run.stay }) }; };
// When the boat can be where `b` starts, after `a`.
const readyAt = (a, b, way, gap) => a.until + (way.empty(a.end, b.start) + (a.hired || b.hired ? gap : 0)) * MIN;
// Can't both be done: { first, then, ready }. Two trips of the plan only count
// when both have times, as an hour for each part is only a guess.
function clash(a, b, way, gap = 0){
  if(!a.hired && !b.hired && !(a.timed && b.timed)) return null;
  const [first, then] = a.from <= b.from ? [a, b] : [b, a], ready = readyAt(first, then, way, gap);
  return ready > then.from ? { first, then, ready } : null;
}
const dayOf = ms => new Date(ms + 5 * 3600000).toISOString().slice(0, 10), clockOf = ms => new Date(ms + 5 * 3600000).toISOString().slice(11, 16);
// The first time that day at which a trip can go after all, or null. `others`: what else the boat does.
function newTime(trip, others, way, gap){
  const length = trip.until - trip.from;
  let at = trip.from;
  for(let i = 0; i < 12; i++){
    const moved = { ...trip, from: at, until: at + length }, hit = others.map(x => clash(moved, x, way, gap)).find(Boolean) || (others.some(x => x.from === at) ? { first: { from: at }, ready: at + STEP } : null);
    if(!hit) return at === trip.from ? null : clockOf(at);
    // Before something else: it has to go after that.
    const other = hit.first === moved ? hit.then : hit.first;
    at = Math.ceil((hit.first === moved ? readyAt(other, trip, way, gap) : hit.ready) / STEP) * STEP;
    if(dayOf(at) !== trip.day) return null;
  }
  return null;
}
module.exports = { PART, isTimed, partsOf, takes, travel, tripItem, readyAt, clash, newTime, dayOf, clockOf };
