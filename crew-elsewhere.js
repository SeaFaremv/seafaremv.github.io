// Who is away with another boat. Somebody put on a trip of another boat is off
// their own boat's trips from that day until they have arrived, with the trip
// back when they go on that too. The first trip their own boat then makes from
// there has them on it again.
//
// Nothing is saved for it: the trips they were put on say it. `crew.at` keeps
// when they were put on one, so a trip that had left by then stays theirs. Put
// on a trip of their own boat by name (`crew.add`), they are on it all the same.
const { sameStop } = require('./booking-rules');

const FARTHEST = 31; // days between a trip and the trip back
const leavesAt = t => Date.parse(`${t.day}T${t.leaves}:00+05:00`); // NaN when it has no time
const dayPlus = (day, n) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);
// Whether trip `b` goes back from where `a` went. A cargo boat may start back
// from any island it called at. `stops`: from the first to the last.
function goesBack(a, b){
  const [from, ...to] = a.stops || [], [start, ...ends] = b.stops || [];
  if(!to.length || !ends.length) return false;
  return a.kind === 'cargo' ? to.some(x => sameStop(x, start)) && ends.some(x => sameStop(x, from)) : sameStop(start, to[to.length - 1]) && sameStop(ends[ends.length - 1], from);
}
// When trip `r` is where it goes: as marked in the app, else by the usual time a
// boat takes. One that is still at sea after that takes at least another half hour.
const HOUR = 3600000, TAKES = { speedboat: 3 * HOUR, cargo: 8 * HOUR };
function arrives(r, now){
  const ended = Date.parse(r.ended || ''), left = leavesAt(r), due = (left || Date.parse(`${r.day}T23:59:00+05:00`)) + (left ? TAKES[r.kind] || TAKES.cargo : 0);
  if(ended) return ended;
  return r.status === 'sea' && now > due - HOUR / 2 && now < due + 24 * HOUR ? now + HOUR / 2 + 60000 : due;
}
// [{ from, to, until, next, boatId, boatName, since }] of one person. `rows`:
// trips with people from other boats on them, `own`: those of their own boat,
// both by day and time. They are away until they are back where the last trip
// ends and their own boat leaves from there: that is `next`, from `until`.
function spansOf(p, rows, own, now = Date.now()){
  const out = [];
  for(const r of rows.filter(x => x.day && x.boat_id !== p.boatId && x.crew.add.includes(p.id))){
    const last = out.filter(s => s.boatId === r.boat_id).pop();
    if(last && !last.back && goesBack(last.trip, r) && r.day <= dayPlus(last.from, FARTHEST)) Object.assign(last, { to: r.day, back: r });
    else out.push({ from: r.day, to: r.day, boatId: r.boat_id, boatName: r.boat_name, since: (r.crew.at || {})[p.id] || 0, trip: r });
  }
  for(const s of out){
    const end = s.back || s.trip, there = arrives(end, now), later = own.filter(t => t.boat_id === p.boatId && leavesAt(t) >= there && leavesAt(t) < there + 48 * HOUR);
    s.next = later.find(t => t.stops.length && sameStop(t.stops[0], end.stops[end.stops.length - 1])) || later[0] || null;
    s.until = s.next ? leavesAt(s.next) : there;
  }
  return out;
}
// Where they are when trip `t` of their own boat goes, or undefined. On the day
// they go they are off all day, but for what had left when they were put on.
const elsewhereAt = (spans, t) => (spans || []).find(s => s.from <= t.day && !(leavesAt(t) <= s.since) && (leavesAt(t) || Date.parse(`${t.day}T00:00:00+05:00`)) < s.until);

module.exports = function createElsewhere({ sql }){
  // Map: person id -> spans. `from`: the first day asked about.
  return async function elsewhere(organizationId, people, from){
    const ids = people.filter(p => p.boatId).map(p => p.id);
    if(!ids.length || !from) return new Map();
    const rows = await sql`
      SELECT boat_id, boat_name, kind, day, leaves, status, stops, crew, ended FROM sailings
      WHERE organization_id = ${organizationId} AND status <> 'cancelled' AND day >= ${dayPlus(from, -FARTHEST)} AND crew->'add' ?| ${ids}::text[] ORDER BY day, leaves`;
    if(!rows.length) return new Map();
    const lent = people.filter(p => rows.some(r => r.crew.add.includes(p.id)));
    const own = await sql`SELECT boat_id, day, leaves, stops FROM sailings WHERE boat_id = ANY(${[...new Set(lent.map(p => p.boatId).filter(Boolean))]}::text[]) AND status <> 'cancelled' AND day >= ${rows[0].day} ORDER BY day, leaves`;
    return new Map(lent.map(p => [p.id, spansOf(p, rows, own)]).filter(([, s]) => s.length));
  };
};
Object.assign(module.exports, { spansOf, elsewhereAt, leavesAt, goesBack });
