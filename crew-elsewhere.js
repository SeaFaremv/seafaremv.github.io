// Who is away with another boat. Somebody put on a trip of another boat is off
// their own boat's trips that day; when they also go on the trip back, until
// that day. Afterwards they are on their own boat again.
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
// [{ from, to, boatId, boatName, leaves, since }] of one person. `rows`: trips
// with people from other boats on them, by day and time.
function spansOf(p, rows){
  const out = [];
  for(const r of rows.filter(x => x.day && x.boat_id !== p.boatId && x.crew.add.includes(p.id))){
    const last = out.filter(s => s.boatId === r.boat_id).pop();
    if(last && !last.back && goesBack(last.trip, r) && r.day <= dayPlus(last.from, FARTHEST)) Object.assign(last, { to: r.day, back: true });
    else out.push({ from: r.day, to: r.day, boatId: r.boat_id, boatName: r.boat_name, leaves: r.leaves, since: (r.crew.at || {})[p.id] || 0, trip: r });
  }
  return out;
}
// Where they are when trip `t` of their own boat goes, or undefined.
const elsewhereAt = (spans, t) => (spans || []).find(s => s.from <= t.day && t.day <= s.to && !(leavesAt(t) <= s.since));

module.exports = function createElsewhere({ sql }){
  // Map: person id -> spans. `from`: the first day asked about.
  return async function elsewhere(organizationId, people, from){
    const ids = people.filter(p => p.boatId).map(p => p.id);
    if(!ids.length || !from) return new Map();
    const rows = await sql`
      SELECT boat_id, boat_name, kind, day, leaves, stops, crew FROM sailings
      WHERE organization_id = ${organizationId} AND status <> 'cancelled' AND day >= ${dayPlus(from, -FARTHEST)} AND crew->'add' ?| ${ids}::text[] ORDER BY day, leaves`;
    return new Map(rows.length ? people.map(p => [p.id, spansOf(p, rows)]).filter(([, s]) => s.length) : []);
  };
};
Object.assign(module.exports, { spansOf, elsewhereAt, leavesAt, goesBack });
