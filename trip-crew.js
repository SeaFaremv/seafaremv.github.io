// Who sails one trip, the same way for speedboats and cargo boats.
//
// A trip goes with the people of its boat. `crew` holds what is different on
// that one trip: { add: [ids], off: [ids] }. A speedboat trip has it in its own
// row; a cargo trip is part of the boat's saved list, so its crew is in
// cargo_crews, where saving that list can't change it.
// `at` in it says when each of those from another boat was put on; they are off
// their own boat meanwhile (crew-elsewhere.js).
// The view `sailings` shows the trips of both kinds alike.
const { elsewhereAt, goesBack, leavesAt } = require('./crew-elsewhere');
const { sameStop } = require('./booking-rules');
const { no } = require('./api-tools');

const CREW = ['captain', 'crew', 'engineer'], NOBODY = { id: '', deck: false, away: [] }, NONE = { add: [], off: [] };
const SEEN = 'Someone else just changed this. Look at it again.';

module.exports = function createTripCrew({ sql, elsewhere, onTrip, standInFor, notices }){
  // After the tables of speedboat trips.
  async function ensureSchema(){
    await sql`
      CREATE TABLE IF NOT EXISTS cargo_crews (
        boat_id  TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
        trip_id  TEXT NOT NULL,
        crew     JSONB NOT NULL,
        PRIMARY KEY (boat_id, trip_id)
      )`;
    await sql`
      CREATE OR REPLACE VIEW sailings AS
      SELECT t.id, t.organization_id, t.boat_id, b.name AS boat_name, 'speedboat' AS kind, t.day, t.leaves, t.status, t.crew, t.run->'stops' AS stops, t.done_at::text AS ended,
             CASE WHEN t.step % 2 = 0 THEN t.run->'stops'->>(t.step / 2) END AS at_stop, CASE WHEN t.step % 2 = 1 THEN t.run->'stops'->>((t.step + 1) / 2) END AS next_stop -- of a trip at sea
      FROM speed_trips t JOIN boats b ON b.id = t.boat_id
      UNION ALL
      SELECT x->>'id', b.organization_id, b.id, b.name, 'cargo', COALESCE(x->>'date', ''), COALESCE(x->>'departureTime', ''),
             CASE WHEN x->>'finished' = 'true' THEN CASE WHEN x->>'departed' = 'true' THEN 'done' ELSE 'cancelled' END WHEN x->>'departed' = 'true' THEN 'sea' ELSE 'open' END,
             c.crew, jsonb_build_array(COALESCE(x->'origin', '""'::jsonb)) || CASE WHEN jsonb_typeof(x->'destinations') = 'array' THEN x->'destinations' ELSE '[]'::jsonb END,
             COALESCE(CASE WHEN x->>'arrivedIsland' = x->'destinations'->>-1 THEN x->>'arrivedAt' END, x->>'finishedAt'),
             x->>'arrivedIsland', NULL::text
      FROM app_data d JOIN boats b ON b.id = d.boat_id
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(d.value) = 'array' THEN d.value ELSE '[]'::jsonb END) AS x
        LEFT JOIN cargo_crews c ON c.boat_id = d.boat_id AND c.trip_id = x->>'id'
      WHERE d.key = 'trips' AND jsonb_typeof(x) = 'object' AND x->>'id' IS NOT NULL`;
    // Those put on a trip before the time was kept: from now on.
    const since = Date.now();
    await sql`UPDATE cargo_crews SET crew = crew || jsonb_build_object('at', (SELECT jsonb_object_agg(i, ${since}::bigint) FROM jsonb_array_elements_text(crew->'add') AS i)) WHERE jsonb_array_length(crew->'add') > 0 AND NOT jsonb_exists(crew, 'at')`;
    await sql`UPDATE speed_trips SET crew = crew || jsonb_build_object('at', (SELECT jsonb_object_agg(i, ${since}::bigint) FROM jsonb_array_elements_text(crew->'add') AS i)) WHERE crew IS NOT NULL AND jsonb_array_length(crew->'add') > 0 AND NOT jsonb_exists(crew, 'at')`;
  }
  /* ---------------- At sea ---------------- */
  // Who is on a trip that has left and not ended: Map person id -> that trip.
  // One that nobody ended for days doesn't hold them for ever.
  const LONGEST = 2, dayFromNow = n => new Date(Date.now() + 5 * 3600000 + n * 864e5).toISOString().slice(0, 10);
  async function atSea(organizationId){
    const trips = await sql`SELECT * FROM sailings WHERE organization_id = ${organizationId} AND status = 'sea' AND day >= ${dayFromNow(-LONGEST)}`, out = new Map();
    if(trips.length) (await onTrip(organizationId, trips)).forEach((people, i) => people.forEach(p => { if(CREW.includes(p.job)) out.set(p.id, trips[i]); }));
    return out;
  }
  // The trip somebody is on now, for the warning before they are given another.
  const seaWords = (p, x) => ({ id: p.id, name: p.name, boatName: x.boat_name, stops: x.stops, day: x.day, leaves: x.leaves });
  // Somebody who just came to a boat isn't on the trip it is making.
  async function joinedBoat(boatId, person){
    const none = JSON.stringify(NONE);
    await sql`UPDATE speed_trips SET crew = jsonb_set(COALESCE(crew, ${none}::jsonb), '{off}', (COALESCE(crew, ${none}::jsonb)->'off') || to_jsonb(${person}::text))
      WHERE boat_id = ${boatId} AND status = 'sea' AND NOT jsonb_exists(COALESCE(crew, ${none}::jsonb)->'add', ${person}) AND NOT jsonb_exists(COALESCE(crew, ${none}::jsonb)->'off', ${person})`;
    await sql`INSERT INTO cargo_crews (boat_id, trip_id, crew) SELECT boat_id, id, ${none}::jsonb FROM sailings WHERE boat_id = ${boatId} AND kind = 'cargo' AND status = 'sea' ON CONFLICT DO NOTHING`;
    await sql`UPDATE cargo_crews c SET crew = jsonb_set(c.crew, '{off}', (c.crew->'off') || to_jsonb(${person}::text)) FROM sailings t
      WHERE c.boat_id = ${boatId} AND t.boat_id = c.boat_id AND t.id = c.trip_id AND t.kind = 'cargo' AND t.status = 'sea' AND NOT jsonb_exists(c.crew->'add', ${person}) AND NOT jsonb_exists(c.crew->'off', ${person})`;
  }
  // Given another trip or boat while at sea: the trip they are on stays theirs
  // until it has ended, and after that for their pay.
  async function keepOn(x, person){
    const none = JSON.stringify(NONE), at = JSON.stringify({ [person]: Date.now() });
    if(x.kind !== 'cargo'){
      await sql`UPDATE speed_trips SET crew = COALESCE(crew, ${none}::jsonb) || jsonb_build_object('add', (COALESCE(crew, ${none}::jsonb)->'add') || to_jsonb(${person}::text), 'at', COALESCE(crew->'at', '{}'::jsonb) || ${at}::jsonb)
        WHERE id = ${x.id} AND NOT jsonb_exists(COALESCE(crew, ${none}::jsonb)->'add', ${person})`;
      return;
    }
    await sql`INSERT INTO cargo_crews (boat_id, trip_id, crew) VALUES (${x.boat_id}, ${x.id}, ${none}::jsonb) ON CONFLICT DO NOTHING`;
    await sql`UPDATE cargo_crews SET crew = crew || jsonb_build_object('add', (crew->'add') || to_jsonb(${person}::text), 'at', COALESCE(crew->'at', '{}'::jsonb) || ${at}::jsonb)
      WHERE boat_id = ${x.boat_id} AND trip_id = ${x.id} AND NOT jsonb_exists(crew->'add', ${person})`;
  }

  const row = r => r && { ...r, run: { stops: r.stops } };
  const sailing = async (boatId, id) => row((await sql`SELECT * FROM sailings WHERE boat_id = ${boatId} AND id = ${id}`)[0]);

  /* ---------------- Who sees a trip ---------------- */
  const crewChanged = t => !!t.crew && t.crew.add.length + t.crew.off.length > 0;
  // Who a staff session is. Captain and crew (`deck`) see only the trips they are
  // on: those of their boat without the ones they were taken off, and the ones on
  // another boat they were put on. Office staff see all trips of their boat.
  // `away`: the trips of their boat that go while they are with another.
  async function personOf(s){
    if(s.role !== 'staff' || !s.userKey) return NOBODY;
    const [p] = await sql`SELECT id, name, job FROM staff_people WHERE login_boat = ${s.boatId} AND login_role = 'staff' AND login_key = ${s.userKey} AND left_at IS NULL`;
    if(!p) return NOBODY;
    const deck = CREW.includes(p.job);
    return { id: p.id, name: p.name, deck, away: deck ? await awayTrips(s, p.id) : [] };
  }
  async function awayTrips(s, id){
    const spans = (await elsewhere(s.target.boat_org, [{ id, boatId: s.boatId }], '2000-02-01')).get(id);
    if(!spans) return [];
    const first = spans.map(x => x.from).sort()[0];
    return (await sql`SELECT id, day, leaves, crew FROM sailings WHERE boat_id = ${s.boatId} AND day >= ${first}`).filter(t => !(t.crew && t.crew.add.includes(id)) && elsewhereAt(spans, t)).map(t => t.id);
  }
  async function mayOpen(req, t){
    const s = req.session, same = t && t.organization_id === s.target.boat_org, ok = same && (s.role === 'owner' || t.boat_id === req.boatId);
    if(!same || s.role !== 'staff') return ok;
    const me = await personOf(s), { add, off } = t.crew || NONE;
    return add.includes(me.id) || (ok && !(me.deck && (off.includes(me.id) || me.away.includes(t.id))));
  }
  // Which cargo trips of a boat somebody sees: a check by trip id, or null for all.
  async function cargoSeenBy(s, boatId){
    if(s.role !== 'staff') return null;
    const me = await personOf(s), own = s.boatId === boatId;
    if(own && !me.deck) return null;
    const rows = me.id ? await sql`SELECT trip_id, jsonb_exists(crew->'add', ${me.id}) AS aboard, jsonb_exists(crew->'off', ${me.id}) AS ashore FROM cargo_crews WHERE boat_id = ${boatId}` : [];
    const by = new Map(rows.map(r => [r.trip_id, r]));
    return id => { const r = by.get(id); return !!(r && r.aboard) || (own && !(r && r.ashore) && !me.away.includes(id)); };
  }
  // On a trip of another cargo boat that is not over yet: they work on that
  // boat's cargo until it is.
  async function standsIn(s, boatId){
    const me = await personOf(s);
    return !!me.id && (await sql`SELECT 1 FROM sailings WHERE boat_id = ${boatId} AND organization_id = ${s.target.boat_org} AND kind = 'cargo' AND status IN ('open', 'sea') AND jsonb_exists(crew->'add', ${me.id}) LIMIT 1`).length > 0;
  }

  /* ---------------- Changing who sails ---------------- */
  // Who can sail this one trip: who is on it, who was taken off it, and when
  // the others go that day, on boats of either kind.
  async function thatDay(t){
    const others = await sql`SELECT * FROM sailings WHERE organization_id = ${t.organization_id} AND day = ${t.day} AND status IN ('open', 'sea') AND NOT (id = ${t.id} AND boat_id = ${t.boat_id}) ORDER BY leaves`;
    const [aboard, ...rest] = await onTrip(t.organization_id, [t, ...others]), goes = {};
    others.forEach((x, i) => rest[i].forEach(p => { (goes[p.id] = goes[p.id] || []).push({ leaves: x.leaves, boatName: x.boat_name, sea: x.status === 'sea' }); }));
    return { aboard, goes };
  }
  // The boat's next trip the other way.
  async function tripBack(t){
    const later = await sql`SELECT * FROM sailings WHERE boat_id = ${t.boat_id} AND status = 'open' AND id <> ${t.id} AND (day, leaves) > (${t.day}, ${t.leaves}) ORDER BY day, leaves LIMIT 200`;
    return row(later.find(x => goesBack({ kind: t.kind, stops: t.run.stops }, x))) || null;
  }
  // { person id: island } of those who will be on another island than where this
  // trip starts: their last trip before it ends there. Trips of their own boat
  // they would be taken off for this one don't count.
  async function otherIsland(t){
    if(!t.day || !t.run.stops[0]) return {};
    const first = new Date(Date.parse(t.day) - 14 * 864e5).toISOString().slice(0, 10), at = {}, now = Date.now();
    const before = await sql`SELECT * FROM sailings WHERE organization_id = ${t.organization_id} AND status <> 'cancelled' AND day >= ${first} AND day <> '' AND (day, leaves) < (${t.day}, ${t.leaves || '99'}) AND NOT (id = ${t.id} AND boat_id = ${t.boat_id}) ORDER BY day, leaves`;
    if(!before.length) return {};
    (await onTrip(t.organization_id, before)).forEach((people, i) => {
      const x = before[i], coming = x.boat_id !== t.boat_id && x.day === t.day && x.status === 'open' && !(leavesAt(x) <= now);
      for(const p of people) if(CREW.includes(p.job) && !(coming && !p.standIn)) at[p.id] = x.stops[x.stops.length - 1];
    });
    return Object.fromEntries(Object.entries(at).filter(([, place]) => place && !sameStop(place, t.run.stops[0])));
  }
  // The trips they would leave. One at sea stays theirs until it ends.
  const leaving = goes => Object.fromEntries(Object.entries(goes).map(([id, list]) => [id, list.filter(x => !x.sea).map(({ leaves, boatName }) => ({ leaves, boatName }))]).filter(([, list]) => list.length));
  async function show(t, res){
    const [{ aboard, goes }, back, where, sea] = await Promise.all([thatDay(t), t.status === 'open' ? tripBack(t) : null, otherIsland(t), atSea(t.organization_id)]), then = back && await thatDay(back);
    res.json({ ok:true, on: aboard.map(p => p.id), off: [...(t.crew ? t.crew.off : []), ...aboard.gone.map(p => p.id)], goes: leaving(goes), where, from: t.run.stops[0] || '',
      sea: Object.fromEntries([...sea].filter(([, x]) => x.id !== t.id).map(([id, x]) => [id, { boatName: x.boat_name }])),
      back: back && { id: back.id, stops: back.run.stops, day: back.day, leaves: back.leaves, on: then.aboard.map(p => p.id), goes: leaving(then.goes) } });
  }
  // Both trips or neither, and only when nobody changed them in between.
  async function save(t, changes){
    const json = JSON.stringify(changes), none = JSON.stringify(NONE), n = changes.length;
    if(t.kind !== 'cargo'){
      const saved = await sql`
        WITH want AS (SELECT * FROM jsonb_to_recordset(${json}::jsonb) AS w(id text, was jsonb, next jsonb)),
          now AS (SELECT x.id FROM speed_trips x JOIN want w ON w.id = x.id WHERE x.status = 'open' AND COALESCE(x.crew, ${none}::jsonb) = w.was ORDER BY x.id FOR UPDATE OF x),
          good AS (SELECT count(*) = ${n}::int AS ok FROM now)
        UPDATE speed_trips x SET crew = w.next FROM want w, good WHERE good.ok AND x.id = w.id RETURNING x.id`;
      // The same change, sent twice at once, is not somebody else's.
      const there = saved.length ? n : (await sql`SELECT x.id FROM speed_trips x JOIN jsonb_to_recordset(${json}::jsonb) AS w(id text, next jsonb) ON w.id = x.id WHERE x.crew - 'at' = w.next - 'at'`).length;
      return { ok: there === n, now: saved.length > 0 };
    }
    await sql`INSERT INTO cargo_crews (boat_id, trip_id, crew) SELECT ${t.boat_id}, w.id, ${none}::jsonb FROM jsonb_to_recordset(${json}::jsonb) AS w(id text) ON CONFLICT DO NOTHING`;
    const saved = await sql`
      WITH want AS (SELECT * FROM jsonb_to_recordset(${json}::jsonb) AS w(id text, was jsonb, next jsonb)),
        now AS (SELECT c.trip_id FROM cargo_crews c JOIN want w ON w.id = c.trip_id WHERE c.boat_id = ${t.boat_id} AND c.crew = w.was ORDER BY c.trip_id FOR UPDATE OF c),
        good AS (SELECT count(*) = ${n}::int AS ok FROM now)
      UPDATE cargo_crews c SET crew = w.next FROM want w, good WHERE good.ok AND c.boat_id = ${t.boat_id} AND c.trip_id = w.id RETURNING c.trip_id`;
    const there = saved.length ? n : (await sql`SELECT c.trip_id FROM cargo_crews c JOIN jsonb_to_recordset(${json}::jsonb) AS w(id text, next jsonb) ON w.id = c.trip_id WHERE c.boat_id = ${t.boat_id} AND c.crew - 'at' = w.next - 'at'`).length;
    return { ok: there === n, now: saved.length > 0 };
  }
  // For this trip only: `out` stays ashore, `in` sails. Nobody changes boat.
  // With `back` (the id of the trip back) that trip gets the same change, both
  // or neither; the trips after it keep the usual people.
  async function change(t, req, res){
    const s = req.session, b = req.body || {}, out = b.out ? String(b.out) : null, inn = b.in ? String(b.in) : null;
    if((!out && !inn) || out === inn) return no(res, 400, 'Something went wrong. Try again.');
    if(t.status === 'sea') return no(res, 409, 'The boat has left, so the staff of this trip can\u2019t be changed.');
    if(t.status !== 'open') return no(res, 409, 'This trip has ended.');
    const back = b.back ? await tripBack(t) : null;
    if(b.back && (!back || back.id !== b.back)) return no(res, 409, SEEN);
    const { aboard, goes } = await thatDay(t), then = back && await thatDay(back), on = id => aboard.find(p => p.id === id), p = out && on(out);
    const q = inn && await standInFor(s, t.boat_id, inn);
    if(inn && !q) return no(res, 404, 'This staff member is no longer on the list.');
    const already = (!out || !p) && (!inn || on(inn)); // sent again after the answer was lost
    if(already && !back) return res.json({ ok:true });
    if(!already && ((out && !p) || (inn && on(inn)))) return no(res, 409, SEEN);
    if(p && !CREW.includes(p.job)) return no(res, 400, 'Something went wrong. Try again.');
    if(q && s.role !== 'owner' && q.boatId !== t.boat_id && (goes[q.id] || (then && then.goes[q.id]))) return no(res, 409, 'This staff member sails another boat that day. Ask the owner.');
    const sea = !already && q && (await atSea(t.organization_id)).get(q.id);
    if(sea && !b.sure) return res.status(409).json({ ok:false, error: `${q.name} is at sea now with ${sea.boat_name}. Look at it again.`, atSea: [seaWords(q, sea)] });
    // Their own boat's trip while they are away with another: put on by name.
    const named = trip => q && (q.boatId !== t.boat_id || (trip === t ? aboard : then.aboard).gone.some(x => x.id === inn));
    const alter = (trip, leaving) => {
      const now = trip.crew || NONE, ids = leaving.map(x => x.id), rest = list => list.filter(x => ![...ids, out, inn].includes(x)), add = [...rest(now.add), ...(named(trip) ? [inn] : [])];
      const at = Object.fromEntries(add.map(x => [x, x === inn ? Date.now() : (now.at || {})[x]]).filter(([, ms]) => ms));
      return { id: trip.id, was: now, next: {
        add, off: [...rest(now.off), ...leaving.filter(x => !x.standIn).map(x => x.id)], ...(add.length && { at }) } };
    };
    // On the trip back a new captain replaces whoever is captain there.
    const leavesBack = back ? then.aboard.filter(x => x.id !== inn && (x.id === out || (q && q.job === 'captain' && x.job === 'captain'))) : [];
    const changes = [...(already ? [] : [alter(t, p ? [p] : [])]), ...(leavesBack.length || (back && inn && !then.aboard.some(x => x.id === inn)) ? [alter(back, leavesBack)] : [])];
    if(!changes.length) return res.json({ ok:true });
    if(sea && q.boatId === sea.boat_id && t.boat_id !== sea.boat_id) await keepOn(sea, q.id);
    const saved = await save(t, changes);
    if(!saved.ok) return no(res, 409, SEEN);
    if(saved.now) notices.crewChanged(changes.map(c => ({ ...c, trip: c.id === t.id ? t : back })), s);
    res.json({ ok:true });
  }

  /* ---------------- When somebody changes boat ---------------- */
  // `p` left this boat and `q` took the place. A trip that sails without `p`
  // then also sails without `q`, so its stand-in stays the only one.
  async function placesChanged(boatId, from, p, q){
    const swap = async (boat, was, is) => {
      await sql`UPDATE speed_trips SET crew = jsonb_set(crew, '{off}', ((crew->'off') - ${was}::text) || to_jsonb(${is}::text)) WHERE boat_id = ${boat} AND status IN ('open', 'sea') AND jsonb_exists(crew->'off', ${was})`;
      await sql`UPDATE cargo_crews c SET crew = jsonb_set(c.crew, '{off}', ((c.crew->'off') - ${was}::text) || to_jsonb(${is}::text)) FROM sailings t WHERE c.boat_id = ${boat} AND t.boat_id = c.boat_id AND t.id = c.trip_id AND t.status IN ('open', 'sea') AND jsonb_exists(c.crew->'off', ${was})`;
    };
    await swap(boatId, p, q);
    if(from) await swap(from, q, p);
  }
  // Somebody left this boat: also off its trips they were put on one by one.
  // On no boat at all (`to` null) they have no trips. Put on this boat again
  // later they are on all of its trips, also one they were taken off before,
  // but for one where somebody else stands in by then.
  // Which boat they were on until now is kept, for the trips they are paid for.
  async function leftBoat(organizationId, person, from, to){
    await sql`UPDATE staff_people SET boats_before = COALESCE(boats_before, '[]'::jsonb) || jsonb_build_object('boatId', ${from}::text, 'until', ${Date.now()}::bigint) WHERE id = ${person}`;
    await sql`UPDATE speed_trips SET crew = jsonb_set(crew, '{off}', (crew->'off') - ${person}::text) WHERE boat_id = ${from}::text AND status = 'open' AND jsonb_exists(crew->'off', ${person}) AND crew->'add' = '[]'::jsonb`;
    await sql`UPDATE cargo_crews c SET crew = jsonb_set(c.crew, '{off}', (c.crew->'off') - ${person}::text) FROM sailings t
      WHERE c.boat_id = ${from}::text AND t.boat_id = c.boat_id AND t.id = c.trip_id AND t.status = 'open' AND jsonb_exists(c.crew->'off', ${person}) AND c.crew->'add' = '[]'::jsonb`;
    await sql`
      UPDATE speed_trips SET crew = jsonb_set(crew, '{add}', (crew->'add') - ${person}::text)
      WHERE organization_id = ${organizationId} AND status IN ('open', 'sea') AND jsonb_exists(crew->'add', ${person}) AND (boat_id = ${from}::text OR ${to}::text IS NULL)`;
    await sql`
      UPDATE cargo_crews c SET crew = jsonb_set(c.crew, '{add}', (c.crew->'add') - ${person}::text) FROM sailings t
      WHERE t.organization_id = ${organizationId} AND t.boat_id = c.boat_id AND t.id = c.trip_id AND t.status IN ('open', 'sea') AND jsonb_exists(c.crew->'add', ${person}) AND (c.boat_id = ${from}::text OR ${to}::text IS NULL)`;
  }
  // Trips made in a month, of boats of either kind.
  async function tripsDone(organizationId, m){
    return sql`SELECT boat_id, day, leaves, crew FROM sailings WHERE organization_id = ${organizationId} AND status IN ('sea', 'done') AND day LIKE ${m + '-%'}`;
  }

  return { ensureSchema, atSea, seaWords, keepOn, joinedBoat, sailing, crewChanged, personOf, mayOpen, cargoSeenBy, standsIn, show, change, placesChanged, leftBoat, tripsDone, CREW };
};
