// Private hire: one customer takes the whole boat for one price. This file
// keeps what the boats charge and the requests. Once a request is accepted it
// is a trip with one booking on it that has every seat, so paying, tickets,
// boarding and tracking are those of booking-api.js.
//
// A request and the booking it becomes have the same code, so that the customer
// keeps one link. What it costs is decided in hire-rules.js.
const crypto = require('crypto');
const { answer, no, goodId, LEADS, EVERYONE, createNames, createNeeds } = require('./api-tools');
const { PRO_ON } = require('./plans');
const { maldivesDay, text } = require('./fleet-rules');
const rules = require('./booking-rules');
const hire = require('./hire-rules');
const agentRules = require('./agent-rules');
const ways = require('./way-rules');

const GONE = 'This is no longer here.', AGAIN = 'Something changed just now. Look at it again.', OFF = 'This boat does not take private hires now.';
const HIRED_THEN = 'The boat is hired at that time already. Choose another time or another boat.',
  FULL = 'The boat has a trip with bookings at that time, or can\u2019t be there in time for one. Change the departure of that trip or cancel it first.', KEPT = 'The boat has a scheduled trip at that time, or can\u2019t be there in time for one. By your private hire settings that trip stays.', MOST_OPEN = 3, MOST_AGENT = 20;
const CLEARED = 'Private hire';

module.exports = function createHires(o){
  const { sql, auth, notices, switches, allowOf, tripRow, newCode, cleanCode, refusal, boatsFor, agentGuard, agentNow, asksSignIn, tripMoved } = o;
  const { requireBoat, limit } = auth, needs = createNeeds(allowOf), nameOf = createNames(sql);
  const orgOf = s => s.target.boat_org, isOwner = s => s.role === 'owner';
  const deciders = [requireBoat(...EVERYONE), needs('hire')];

  async function ensureSchema(){
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS hire JSONB`;
    await sql`
      CREATE TABLE IF NOT EXISTS speed_hire_rates (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        boat_id          TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
        data             JSONB NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS speed_hire_rates_boat_idx ON speed_hire_rates (boat_id)`;
    // status: asked (the boat answers), priced (the customer answers), open (a
    // trip), refused (by the boat), ended (no answer in time) or dropped (by the customer).
    // terms: the deposit and the free cancelling when it was asked. clear: the
    // boat's empty trips at that time may be cancelled for it. want: another day asked for.
    await sql`
      CREATE TABLE IF NOT EXISTS speed_hires (
        id               TEXT PRIMARY KEY,
        code             TEXT NOT NULL UNIQUE,
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        boat_id          TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
        data             JSONB NOT NULL,
        terms            JSONB NOT NULL,
        name             TEXT NOT NULL,
        mobile           TEXT NOT NULL,
        agent            TEXT,
        agent_name       TEXT,
        price            NUMERIC,
        usd              BOOLEAN NOT NULL,
        status           TEXT NOT NULL,
        reason           TEXT,
        from_at          TIMESTAMPTZ NOT NULL,
        until_at         TIMESTAMPTZ NOT NULL,
        answer_by        TIMESTAMPTZ NOT NULL,
        clear            BOOLEAN NOT NULL DEFAULT false,
        public           BOOLEAN NOT NULL,
        made_by          TEXT NOT NULL,
        sold_by          TEXT,
        want             JSONB,
        told             INTEGER NOT NULL DEFAULT 0,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    // shift: those empty trips go at another time instead. fit_ok: trips close after each other that the owner wants to keep.
    await sql`ALTER TABLE speed_hires ADD COLUMN IF NOT EXISTS shift BOOLEAN NOT NULL DEFAULT false`;
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS fit_ok JSONB NOT NULL DEFAULT '[]'::jsonb`;
    await sql`CREATE INDEX IF NOT EXISTS speed_hires_organization_idx ON speed_hires (organization_id, created_at)`;
    await sql`CREATE INDEX IF NOT EXISTS speed_hires_mobile_idx ON speed_hires (mobile)`;
    await sql`CREATE INDEX IF NOT EXISTS speed_hires_waiting_idx ON speed_hires (answer_by) WHERE status IN ('asked', 'priced')`;
    // When each boat is away: the trips it makes. `booked`: somebody counts on it.
    await sql`
      CREATE OR REPLACE VIEW speed_spans AS
        SELECT t.id, t.boat_id, t.day, t.leaves, t.run->'stops' AS stops, t.status, t.hire, x.at AS from_at,
          COALESCE(t.hire_until, x.at + (jsonb_array_length(t.run->'stops') - 1) * interval '1 hour') AS until_at,
          t.hire IS NOT NULL OR t.status = 'sea' OR EXISTS (SELECT 1 FROM speed_bookings b WHERE b.trip_id = t.id AND b.status <> 'cancelled') OR EXISTS (SELECT 1 FROM speed_changes c WHERE c.trip_id = t.id) OR EXISTS (SELECT 1 FROM speed_parcels p WHERE p.trip_id = t.id) AS booked
        FROM speed_trips t, LATERAL (SELECT (t.day || 'T' || t.leaves || ':00+05:00')::timestamptz AS at) x WHERE t.status IN ('open', 'sea')`;
  }

  /* ---------------- Is the boat free? ---------------- */
  const iso = ms => new Date(ms).toISOString();
  const HOUR = 3600000, AFTER = 24 * HOUR, BEFORE = 36 * HOUR;
  // What these boats do around that time, and how long they take between islands.
  // Prices sent to other customers that still wait for an answer count as hires.
  async function timetable(boatIds, from, until){
    const a = iso(from - BEFORE), z = iso(until + AFTER);
    const [trips, priced, routes, rates] = await Promise.all([
      sql`SELECT s.id, s.boat_id, s.day, s.leaves, s.booked, s.status, s.from_at, t.run, t.schedule_id, h.data AS hire FROM speed_spans s JOIN speed_trips t ON t.id = s.id LEFT JOIN speed_hires h ON h.id = s.hire WHERE s.boat_id = ANY(${boatIds}::text[]) AND s.from_at < ${z}::timestamptz AND s.until_at > ${a}::timestamptz`,
      sql`SELECT id, boat_id, data, from_at FROM speed_hires WHERE boat_id = ANY(${boatIds}::text[]) AND status = 'priced' AND answer_by > now() AND from_at < ${z}::timestamptz AND until_at > ${a}::timestamptz`,
      sql`SELECT b.id AS boat_id, r.data->'stops' AS stops, r.data->'mins' AS mins FROM speed_routes r JOIN boats b ON b.organization_id = r.organization_id WHERE b.id = ANY(${boatIds}::text[]) AND NOT r.gone`,
      ratesOf(boatIds),
    ]);
    const known = new Map(boatIds.map(id => [id, ways.travel(routes.filter(r => r.boat_id === id), rates.filter(r => r.boatId === id))]));
    const items = [
      ...trips.map(t => t.hire ? { ...hireItem(t, t.hire, Date.parse(t.from_at), known.get(t.boat_id)), day: t.day, leaves: t.leaves, booked: true, status: t.status } : { ...ways.tripItem(t), boatId: t.boat_id, booked: t.booked, status: t.status, plan: t.schedule_id }),
      ...priced.map(h => ({ ...hireItem(h, h.data, Date.parse(h.from_at), known.get(h.boat_id)), booked: true, priced: true })),
    ];
    return { way: id => known.get(id), of: id => items.filter(x => x.boatId === id).sort((x, y) => x.from - y.from) };
  }
  const hireLength = (ask, way) => { const [x, y] = hire.spanOf(ask, way.hire(ask.from, ask.to)); return y - x; };
  const hireItem = (h, ask, from, way) => ({ id: h.id, boatId: h.boat_id, from, until: from + hireLength(ask, way), start: ask.from, end: ask.back ? ask.from : ask.to, stops: hire.stopsOf(ask), day: ask.day, leaves: ask.leaves, hired: true });
  const nameKey = x => `${x.id}|${x.day}|${x.leaves}`;
  // What has to go for a hire: { error }, or the empty trips in its way. `go`: the
  // boat doesn't want to be asked about those. `could`: when such a trip can still
  // go that day, once the boat is back. `stay`: everything that is fine as it is.
  async function inTheWay(h, from, set){
    const table = await timetable([h.boat_id], from, from + 48 * HOUR), way = table.way(h.boat_id), me = hireItem(h, h.data, from, way), all = table.of(h.boat_id).filter(x => x.id !== h.id);
    const hits = all.filter(x => ways.clash(me, x, way, set.gap)), booked = hits.filter(x => x.booked), stay = all.filter(x => !hits.includes(x));
    if(booked.length) return { error: booked.some(x => x.hired) ? HIRED_THEN : FULL };
    if(hits.length && set.empty === 'keep') return { error: KEPT };
    const done = [...stay, me], empty = hits.map(x => {
      const could = ways.newTime(x, done, way, set.gap);
      if(could){ const at = rules.leavesAt({ day: x.day, leaves: could }); done.push({ ...x, from: at, until: at + x.until - x.from, leaves: could }); }
      return { ...x, could };
    });
    return { me, empty, stay, go: set.empty === 'go' };
  }
  const askFirst = (res, empty) => res.status(409).json({ ok:false, error: 'The boat has a trip without passengers at that time.', trips: empty.map(t => ({ id: t.id, day: t.day, leaves: t.leaves, stops: t.stops, mins: t.mins, stay: t.stay, could: t.could || undefined })) });
  // What the boat said about those trips: true cancels them, 'move' gives them a new time.
  const modeOf = v => v.force === 'move' ? 'move' : v.force === true;
  // For a transaction: nobody else gives this boat away meanwhile, the empty
  // trips go or are moved, and nothing new is there. Dividing by zero stops it all.
  const takeBoat = (way, mode) => {
    const { me, empty, stay } = way, moved = mode === 'move' ? empty.filter(t => t.could) : [], gone = empty.filter(t => !moved.includes(t)).map(t => t.id), fine = [...stay, ...moved.map(t => ({ ...t, leaves: t.could }))].map(nameKey);
    const a = iso(me.from - BEFORE), z = iso(me.from + 48 * HOUR + AFTER);
    return [
      sql`SELECT pg_advisory_xact_lock(hashtext(${`hire:${me.boatId}`}))`,
      sql`SELECT id FROM speed_trips WHERE id = ANY(${empty.map(t => t.id)}::text[]) ORDER BY id FOR UPDATE`,
      sql`UPDATE speed_trips t SET status = 'cancelled', cancel_reason = ${CLEARED}, cleared = true FROM speed_spans s WHERE s.id = t.id AND NOT s.booked AND t.id = ANY(${gone}::text[])`,
      sql`UPDATE speed_trips t SET leaves = m.leaves, board_from = NULL, board_by = NULL, board_ask = NULL, late_asked = NULL, late_told = 0 FROM speed_spans s, jsonb_to_recordset(${JSON.stringify(moved.map(x => ({ id: x.id, leaves: x.could })))}::jsonb) AS m(id text, leaves text) WHERE m.id = t.id AND s.id = t.id AND NOT s.booked`,
      sql`SELECT 1 / (CASE WHEN EXISTS (SELECT 1 FROM speed_spans WHERE boat_id = ${me.boatId} AND from_at < ${z}::timestamptz AND until_at > ${a}::timestamptz AND id <> ${me.id} AND NOT (id || '|' || day || '|' || leaves) = ANY(${fine}::text[]))
        OR EXISTS (SELECT 1 FROM speed_hires WHERE boat_id = ${me.boatId} AND status = 'priced' AND answer_by > now() AND from_at < ${z}::timestamptz AND until_at > ${a}::timestamptz AND id <> ${me.id} AND NOT (id || '|' || (data->>'day') || '|' || (data->>'leaves')) = ANY(${fine}::text[])) THEN 0 ELSE 1 END) AS ok`,
    ];
  };
  async function tellCleared(empty, session){
    for(const x of empty){
      const t = await tripRow(x.id);
      if(t && t.status === 'cancelled') notices.changed(t, [], session, undefined, false, CLEARED);
      else if(t && t.leaves !== x.leaves) notices.changed({ ...t, leaves: x.leaves }, [], session, t.leaves);
    }
  }

  /* ---------------- Trips that don't fit after each other ---------------- */
  // For the same two trips of the plan on every day there is one key; `fit_ok` has
  // those the owner or a manager wants to keep.
  const pairKey = ({ first, then }) => { const both = first.plan && then.plan; return [first, then].map(x => both ? `${x.plan}@${x.leaves}` : nameKey(x)).join('>'); };
  const keptOf = async org => new Set((await sql`SELECT fit_ok FROM organizations WHERE id = ${org}`)[0].fit_ok);
  const keep = (org, keys) => sql`
    UPDATE organizations SET fit_ok = (SELECT COALESCE(jsonb_agg(k ORDER BY n), '[]'::jsonb) FROM (SELECT k, n FROM jsonb_array_elements(fit_ok || ${JSON.stringify(keys)}::jsonb) WITH ORDINALITY AS x(k, n) ORDER BY n DESC LIMIT 300) AS y) WHERE id = ${org}`;
  const shown = ({ first, then, ready }) => ({ first: { id: first.id, stops: first.stops, day: first.day, leaves: first.leaves, hired: first.hired || undefined, end: first.end, until: ways.clockOf(first.until) }, then: { id: then.id, stops: then.stops, mins: then.mins, stay: then.stay, day: then.day, leaves: then.leaves, hired: then.hired || undefined }, at: then.start, ready: { day: ways.dayOf(ready), leaves: ways.clockOf(ready) } });
  // A trip somebody adds or moves, { id, boat_id, day, leaves, run }: null when it
  // fits, { hired } while the boat is away for a hire, or { tight, keys }.
  async function fits(org, t){
    const me = { ...ways.tripItem(t), boatId: t.boat_id, plan: undefined }, [set, table] = await Promise.all([settingsOf(org), timetable([t.boat_id], me.from, me.until)]), pause = set.gap * 60000;
    const hits = table.of(t.boat_id).filter(x => x.id !== t.id).map(x => ({ x, hit: ways.clash(me, x, table.way(t.boat_id), set.gap) })).filter(y => y.hit);
    if(hits.some(({ x }) => x.hired && x.from - pause < me.until && x.until + pause > me.from)) return { hired: true };
    return hits.length ? { tight: shown(hits[0].hit), keys: hits.map(y => pairKey(y.hit)) } : null;
  }
  // The coming trips a boat can't be in time for, for the owner and managers.
  async function clashes(org, boats){
    if(!boats.length) return [];
    const now = Date.now(), [set, table, kept] = await Promise.all([settingsOf(org), timetable(boats.map(b => b.id), now, now + Math.max(...rules.DAYS_AHEAD) * 24 * HOUR), keptOf(org)]), found = new Map(), had = new Set();
    for(const b of boats){
      const all = table.of(b.id), way = table.way(b.id);
      all.forEach((then, j) => {
        for(const first of all.slice(0, j).filter(x => x.until > then.from - AFTER)){
          const hit = then.from > now && ways.clash(first, then, way, set.gap);
          if(!hit) continue;
          // The one to change: never the hire, and not what is at sea.
          const key = pairKey(hit), trip = then.hired && !first.hired && first.status === 'open' ? first : then;
          if(kept.has(key) || had.has(trip.id)) continue;
          had.add(trip.id);
          if(found.has(key)) found.get(key).more++;
          else found.set(key, { key, ...shown(hit), boatName: b.name, trip: { id: trip.id, stops: trip.stops, mins: trip.mins, stay: trip.stay, day: trip.day, leaves: trip.leaves, hired: trip.hired || undefined, booked: trip.booked }, could: (!trip.hired && ways.newTime(trip, all.filter(x => x.id !== trip.id), way, set.gap)) || undefined, more: 0 });
        }
      });
    }
    return [...found.values()].slice(0, 20);
  }
  // Trips of the plan that are left out as the boat is hired: ["schedule|day"].
  async function leftOut(org){
    const from = rules.leavesAt({ day: maldivesDay(Date.now()), leaves: '00:00' });
    const plan = await sql`
      SELECT s.id, s.boat_id, s.leaves, s.organization_id, b.days_ahead, CASE WHEN s.back THEN r.back ELSE r.ahead END AS run FROM speed_schedules s JOIN speed_routes r ON r.id = s.route_id JOIN boats b ON b.id = s.boat_id
      WHERE (${org}::text IS NULL OR s.organization_id = ${org}) AND EXISTS (SELECT 1 FROM speed_trips h WHERE h.boat_id = s.boat_id AND h.hire IS NOT NULL AND h.status IN ('open', 'sea'))`;
    if(!plan.length) return [];
    const table = await timetable([...new Set(plan.map(s => s.boat_id))], from, from + Math.max(...plan.map(s => s.days_ahead)) * 24 * HOUR), sets = new Map();
    for(const id of new Set(plan.map(s => s.organization_id))) sets.set(id, [await settingsOf(id), await keptOf(id)]);
    return plan.flatMap(s => {
      const hired = table.of(s.boat_id).filter(x => x.hired && !x.priced), [set, kept] = sets.get(s.organization_id);
      return Array.from({ length: s.days_ahead + 1 }, (_, i) => ways.dayOf(from + i * 24 * HOUR)).filter(day => {
        const me = ways.tripItem({ ...s, id: crypto.createHash('md5').update(s.id + day).digest('hex'), day });
        return hired.some(x => { const hit = ways.clash(me, x, table.way(s.boat_id), set.gap); return hit && !kept.has(pairKey(hit)); });
      }).map(day => `${s.id}|${day}`);
    });
  }

  /* ---------------- Reading ---------------- */
  const settingsOf = async org => hire.settings((await sql`SELECT hire FROM organizations WHERE id = ${org}`)[0].hire);
  const ratesOf = async boatIds => (await sql`SELECT id, boat_id, data FROM speed_hire_rates WHERE boat_id = ANY(${boatIds}::text[]) ORDER BY created_at`).map(r => ({ id: r.id, boatId: r.boat_id, ...r.data }));
  const hireRow = async (key, by = 'id') => (await sql`SELECT h.*, b.name AS boat_name, b.seats, o.contact_number FROM speed_hires h JOIN boats b ON b.id = h.boat_id JOIN organizations o ON o.id = h.organization_id WHERE CASE WHEN ${by} = 'code' THEN h.code ELSE h.id END = ${key}`)[0];
  const showHire = h => ({ id: h.id, code: h.code, boatId: h.boat_id, boatName: h.boat_name, ...h.data, stops: hire.stopsOf(h.data), name: h.name, mobile: h.mobile, agentName: h.agent_name || undefined, price: h.price === null ? null : Number(h.price), usd: h.usd, status: h.status, reason: h.reason || undefined, answerBy: h.answer_by, until: h.until_at, by: h.made_by, public: h.public, terms: h.terms });
  // Trips that were cancelled for a hire go on sale again when that hire was not
  // paid, was cancelled by the customer or goes on another day. Not when the boat
  // cancelled the hire: then the boat itself may not be able to go.
  async function bringBack(){
    const waiting = await sql`
      SELECT t.id, t.boat_id, t.organization_id, t.day, t.leaves, t.run FROM speed_trips t JOIN organizations o ON o.id = t.organization_id
      WHERE t.cleared AND t.status = 'cancelled' AND t.cancel_reason = ${CLEARED} AND (o.hire->>'back') IS DISTINCT FROM 'false' AND (t.day || 'T' || t.leaves || ':00+05:00')::timestamptz > now() LIMIT 200`;
    for(const t of waiting){
      const me = ways.tripItem(t), set = await settingsOf(t.organization_id), table = await timetable([t.boat_id], me.from, me.until), way = table.way(t.boat_id);
      const off = (await sql`SELECT t.id, t.boat_id, t.day, t.leaves, h.data FROM speed_trips t JOIN speed_hires h ON h.id = t.hire WHERE t.boat_id = ${t.boat_id} AND t.status = 'cancelled' AND EXISTS (SELECT 1 FROM speed_bookings b WHERE b.trip_id = t.id AND b.ended = 'trip')`).map(h => hireItem(h, h.data, rules.leavesAt(h), way));
      if([...table.of(t.boat_id).filter(x => x.hired), ...off].some(x => ways.clash(me, x, way, set.gap))) continue;
      const on = await sql`
        UPDATE speed_trips t SET status = 'open', cancel_reason = NULL, cleared = false WHERE id = ${t.id} AND cleared AND status = 'cancelled' AND NOT EXISTS (SELECT 1 FROM speed_trips s WHERE s.boat_id = t.boat_id AND s.day = t.day AND s.leaves = t.leaves AND s.status <> 'cancelled') RETURNING id`.catch(e => { if(e.code === '23505') return []; throw e; });
      if(on.length) notices.again(await tripRow(t.id), null);
    }
  }
  // Requests nobody answered end, and the customer hears of it. Also: who still
  // has to pay the rest before a hire that leaves within a day.
  async function endLate(){
    const late = await sql`UPDATE speed_hires SET status = 'ended', reason = CASE WHEN status = 'asked' THEN 'boat' ELSE 'customer' END WHERE status IN ('asked', 'priced') AND answer_by <= now() RETURNING id`;
    for(const h of late) notices.hire(await hireRow(h.id), 'ended');
    const unpaid = await sql`UPDATE speed_hires h SET told = 1 FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.hire = h.id AND h.told = 0 AND b.status = 'cancelled' AND b.ended = 'late' AND h.status = 'open' RETURNING b.id`;
    for(const b of unpaid){ notices.booking(b.id, 'unpaid'); notices.fromCustomer(b.id, 'unpaid'); }
    const rest = await sql`UPDATE speed_hires h SET told = 2 FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.hire = h.id AND h.told < 2 AND h.status = 'open' AND b.status = 'booked' AND b.got_at IS NOT NULL AND b.paid_at IS NULL AND b.slip IS NULL AND t.status = 'open' AND h.from_at BETWEEN now() AND now() + interval '24 hours' RETURNING b.id`;
    for(const b of rest) notices.booking(b.id, 'rest');
    await bringBack();
  }

  /* ---------------- A request ---------------- */
  // Boats that can be hired for this: { ...boat, price, usd, mins }. `boatId`:
  // only the boats of that company. `agent`: only those they may book on.
  async function boatsFree(ask, { boatId, agent } = {}){
    const rows = await sql`
      SELECT b.id, b.name, b.seats, b.organization_id, o.boat_name AS company, o.hire, l.reach, l.islands, l.locals, l.kind, l.comm_on, l.comm_mvr::float8 AS comm_mvr, l.comm_usd::float8 AS comm_usd
      FROM boats b JOIN organizations o ON o.id = b.organization_id LEFT JOIN agent_links l ON l.organization_id = o.id AND l.mobile = ${agent || null} AND l.status = 'active'
      WHERE b.kind = 'speedboat' AND b.seats IS NOT NULL AND b.status = 'active' AND o.status = 'active' AND (o.hire->>'on') = 'true' AND (b.is_primary OR ${!PRO_ON}::boolean OR (o.is_pro AND (o.pro_expires_at IS NULL OR o.pro_expires_at > now())))
        AND CASE WHEN ${agent || null}::text IS NULL THEN o.sells = 'yes' ELSE l.mobile IS NOT NULL AND (l.boats IS NULL OR l.boats @> to_jsonb(b.id)) END
        AND (${boatId || null}::text IS NULL OR o.id = (SELECT organization_id FROM boats WHERE id = ${boatId || null})) ORDER BY b.created_at LIMIT 300`;
    if(!ask) return rows;
    const ids = rows.map(b => b.id), start = rules.leavesAt(ask), [rates, table] = await Promise.all([ratesOf(ids), timetable(ids, start, start + 48 * HOUR)]);
    const list = rows.map(b => {
      const who = agent && b.locals === false ? 'tourist' : ask.who, mine = { ...ask, who }, rate = hire.rateFor(rates.filter(r => r.boatId === b.id), ask.from, ask.to), cost = hire.priceOf(rate, mine), set = hire.settings(b.hire), me = hireItem({ id: '', boat_id: b.id }, mine, start, table.way(b.id));
      return { ...b, set, who, me, from: me.from, until: me.until, price: cost ? cost.price : null, usd: who !== 'local', wait: rate && ask.back ? rate.wait : null, room: rules.seatList(b.seats).length };
    }).filter(b => b.room >= ask.guests && (!agent || agentRules.reaches(b, [ask.from, ask.to], 0, 1)));
    if(!list.length) return [];
    // `busy`: the boat has something then, and wants to be asked anyway.
    return list.flatMap(b => {
      const there = table.of(b.id).filter(x => ways.clash(b.me, x, table.way(b.id), b.set.gap)), hidden = there.some(s => s.hired ? b.set.hired === 'hide' : s.booked ? b.set.booked === 'hide' : b.set.empty === 'keep');
      return hidden ? [] : [{ ...b, busy: there.some(s => s.booked) }];
    });
  }
  const linkOf = b => ({ commOn: b.comm_on, kind: b.kind, comm: b.comm_mvr, commUsd: b.comm_usd });
  const showFree = (b, ask, agent) => ({ id: b.id, name: b.name, company: b.company, seats: b.room, price: b.price, usd: b.usd, wait: b.wait, busy: b.busy || undefined, terms: { deposit: hire.settings(b.hire).deposit, free: hire.settings(b.hire).free }, ...(agent && { who: b.who, commission: b.price === null || !b.comm_on ? 0 : (x => x.mvr + x.usd)(hire.shareOf(linkOf(b), b.price, b.usd, ask.guests)) }) });
  const byPrice = (a, b) => (a.price === null) - (b.price === null) || a.price - b.price;
  async function findBoats(req, res, agent){
    const q = req.query, { data, error } = hire.cleanAsk({ ...q, back: q.back === '1' });
    if(error) return no(res, 400, error);
    res.json({ ok:true, boats: (await boatsFree(data, { boatId: q.boat, agent })).map(b => showFree(b, data, agent)).sort(byPrice) });
  }
  // Is anybody for hire at all, and the islands the boats have a price for.
  async function about(res, more){
    const boats = await boatsFree(null, more), names = [];
    for(const r of await ratesOf(boats.map(b => b.id))) for(const s of [r.from, r.to]) if(!names.some(n => rules.sameStop(n, s))) names.push(s);
    res.json({ ok:true, open: boats.length > 0, today: maldivesDay(Date.now()), stops: names.sort((a, b) => a.localeCompare(b)) });
  }
  const any = async more => (await boatsFree(null, more)).length > 0;
  const save = h => sql`
    INSERT INTO speed_hires (id, code, organization_id, boat_id, data, terms, name, mobile, agent, agent_name, price, usd, status, from_at, until_at, answer_by, clear, public, made_by, sold_by)
    VALUES (${h.id}, ${h.code}, ${h.org}, ${h.boatId}, ${JSON.stringify(h.data)}::jsonb, ${JSON.stringify(h.terms)}::jsonb, ${h.name}, ${h.mobile}, ${h.agent || null}, ${h.agentName || null}, ${h.price}, ${h.usd}, ${h.status || 'asked'}, ${iso(h.from)}::timestamptz, ${iso(h.until)}::timestamptz, ${hire.answerBy(h.data)}::timestamptz, ${!!h.clear}::boolean, ${!!h.public}::boolean, ${h.by}, ${h.soldBy || null})
    ON CONFLICT (id) DO NOTHING`;
  // A customer or an agent asks. A price they might send is never looked at.
  async function request(req, res, agent){
    const v = req.body || {}, { data, error } = hire.cleanAsk(v), who = hire.cleanWho(v, agent && agent.mobile);
    if(!goodId(v.id)) return no(res, 400, 'Something went wrong. Try again.');
    if(error || who.error) return no(res, 400, error || who.error);
    const before = await sql`SELECT code FROM speed_hires WHERE id = ${v.id}`; // sent again after the answer was lost
    if(before.length) return res.json({ ok:true, code: before[0].code });
    await endLate();
    const b = (await boatsFree(data, { agent: agent && agent.mobile })).find(x => x.id === v.boatId);
    if(!b) return no(res, 409, 'This boat was just taken for that time. Choose another one.');
    const [n] = await sql`SELECT count(*)::int AS n FROM speed_hires WHERE status IN ('asked', 'priced') AND CASE WHEN ${!!agent}::boolean THEN agent = ${agent ? agent.mobile : null} ELSE agent IS NULL AND mobile = ${who.data.mobile} END`;
    if(n.n >= (agent ? MOST_AGENT : MOST_OPEN)) return no(res, 429, 'You are waiting for answers to other requests already. Wait for those first, or take one back.');
    const h = { id: v.id, code: newCode(), org: b.organization_id, boatId: b.id, data: { ...data, who: b.who, note: who.data.note }, terms: hire.settings(b.hire), name: who.data.name, mobile: who.data.mobile, agent: agent && agent.mobile, agentName: agent && agent.business, price: b.price, usd: b.usd, from: b.from, until: b.until, public: !agent, by: agent ? agent.business : 'Customer' };
    await save(h);
    const saved = await hireRow(h.id);
    notices.hireAsked(saved);
    res.json({ ok:true, code: saved.code });
  }

  /* ---------------- It becomes a trip ---------------- */
  // `from`: the states it may be in now. Returns null when done, or what is wrong.
  async function open(h, from, { clear, session } = {}){
    const ask = h.data, seats = rules.seatList(h.seats).map(s => s.n), start = iso(Date.parse(h.from_at)), until = iso(Date.parse(h.until_at));
    if(Date.parse(start) <= Date.now()) return { error: 'The time of this hire has passed.' };
    if(seats.length < ask.guests) return { error: seats.length ? `This boat has ${seats.length} seats.` : 'Set up this boat\u2019s seats first.' };
    const way = await inTheWay(h, Date.parse(start), await settingsOf(h.organization_id));
    if(way.error) return way;
    if(way.empty.length && !clear && !way.go) return way;
    const price = Number(h.price), stops = hire.stopsOf(ask), legs = stops.length - 1, total = h.usd ? 0 : price, totalUsd = h.usd ? price : 0;
    const [l] = h.agent ? await sql`SELECT l.*, l.comm_mvr::float8 AS comm_mvr, l.comm_usd::float8 AS comm_usd FROM agent_links l WHERE organization_id = ${h.organization_id} AND mobile = ${h.agent} AND status = 'active'` : [];
    if(h.agent && !l) return { error: 'This agent is no longer one of yours.' };
    const share = l ? hire.shareOf(linkOf(l), price, h.usd, ask.guests) : { mvr: 0, usd: 0 }, due = { mvr: agentRules.round(total - share.mvr), usd: agentRules.round(totalUsd - share.usd) };
    const [owes] = l ? await agentNow(h.organization_id, h.agent) : [], later = !!l && l.pay === 'later' && agentRules.fits({ limit: Number(l.owe_mvr), limitUsd: Number(l.owe_usd) }, owes, due), free = due.mvr + due.usd <= 0;
    const first = k => later || free ? 0 : hire.depositOf(due[k], h.terms.deposit), paid = later || free;
    const keep = paid ? null : iso(Math.min(Date.now() + hire.HOLD * 3600000, Date.parse(start)));
    const facts = { id: h.id, ...h.terms, price, usd: h.usd, guests: ask.guests, who: ask.who, back: ask.back, wait: ask.wait, note: ask.note || '', to: ask.to };
    const people = Array.from({ length: ask.guests }, (_, i) => ({ id: `${h.id}:${i}`, seat: seats[i], name: i ? `Guest ${i + 1}` : h.name, fare: i ? 0 : price }));
    try{
      await sql.transaction([
        ...takeBoat(way, clear),
        sql`WITH up AS (UPDATE speed_hires SET status = 'open' WHERE id = ${h.id} AND status = ANY(${from}::text[]) AND price = ${price} RETURNING 1) SELECT 1 / (SELECT count(*) FROM up)::int AS ok`,
        ...(later ? agentGuard({ organizationId: h.organization_id, mobile: h.agent }, { total, totalUsd, people }, share, true) : []),
        sql`INSERT INTO speed_trips (id, organization_id, boat_id, route_id, back, run, day, leaves, layout, hire, hire_until)
            VALUES (${h.id}, ${h.organization_id}, ${h.boat_id}, NULL, false, ${JSON.stringify({ stops, fares: {}, childPct: 100, parcel: 0 })}::jsonb, ${ask.day}, ${ask.leaves}, ${JSON.stringify(h.seats)}::jsonb, ${h.id}, ${until}::timestamptz)`,
        sql`INSERT INTO speed_bookings (id, code, trip_id, from_stop, to_stop, name, mobile, total, total_usd, status, keep_until, method, paid_at, paid_by, made_by, public, pay_first, agent, agent_name, commission, commission_usd, on_account, sold_by, hire, deposit, deposit_usd)
            VALUES (${h.id}, ${h.code}, ${h.id}, 0, ${legs}, ${h.name}, ${h.mobile}, ${total}, ${totalUsd}, ${paid ? 'booked' : 'held'}, ${keep}::timestamptz, ${later ? 'account' : null}, CASE WHEN ${paid}::boolean THEN now() END, ${paid ? h.made_by : null}, ${h.made_by}, ${h.public}::boolean, true, ${h.agent}, ${h.agent_name}, ${share.mvr}, ${share.usd}, ${later}::boolean, ${h.sold_by}, ${JSON.stringify(facts)}::jsonb, ${first('mvr')}, ${first('usd')})`,
        sql`INSERT INTO speed_passengers (id, booking_id, seat, name, visitor, child, infant, fare, usd) SELECT p.id, ${h.id}, p.seat, p.name, ${h.usd}::boolean, false, false, p.fare, ${h.usd}::boolean FROM jsonb_to_recordset(${JSON.stringify(people)}::jsonb) AS p(id text, seat text, name text, fare numeric)`,
        allSeats(h.id, h.id, seats, legs),
      ]);
    }catch(e){ if(!refusal(e)) throw e; return { error: AGAIN }; }
    await tellCleared(way.empty, session);
    notices.newTrip(await tripRow(h.id), session);
    return null;
  }
  // Every seat on every leg, so that nobody else can have one.
  const allSeats = (tripId, bookingId, seats, legs) => sql`INSERT INTO speed_seats (trip_id, seat, leg, booking_id) SELECT ${tripId}, s, leg, ${bookingId} FROM unnest(${seats.map(String)}::text[]) AS s, generate_series(0, ${legs - 1}::int) AS leg`;
  const opened = (res, h, bad) => bad.empty && bad.empty.length ? askFirst(res, bad.empty) : no(res, 409, bad.error);

  // Another day or time. A hire the boat cancelled, or that was not paid in
  // time, goes on again with what was paid for it.
  async function move(req, res, t){
    const v = req.body || {}, leaves = rules.clock(v.leaves || t.leaves);
    if(!leaves) return no(res, 400, 'Enter the time it leaves.');
    const { data, error } = rules.cleanTrip({ day: v.day || t.day, leaves, back: false }, maldivesDay(Date.now()));
    if(error) return no(res, 400, error);
    const at = rules.leavesAt(data), same = data.day === t.day && leaves === t.leaves, [b] = await sql`SELECT * FROM speed_bookings WHERE trip_id = ${t.id}`, h = await hireRow(t.hire);
    if(at <= Date.now()) return no(res, 400, 'This time has passed. Choose another day or time.');
    if(!['open', 'cancelled'].includes(t.status)) return no(res, 409, 'This trip has already left.');
    if(t.status === 'open' && same) return res.json({ ok:true, id: t.id });
    const again = t.status === 'cancelled';
    if(again && !(['trip', 'late'].includes(b.ended) && !b.refund_to && (!b.refunded_at || b.agent))) return no(res, 409, b.ended === 'trip' ? 'The customer asked for the money back. Add a new hire if they still want to go.' : 'The customer cancelled this hire. Add a new one if they still want to go.');
    const from = iso(at), until = iso(at + Date.parse(t.hire_until) - rules.leavesAt(t)), way = await inTheWay({ id: t.id, boat_id: t.boat_id, data: { ...h.data, day: data.day, leaves } }, at, await settingsOf(t.organization_id));
    if(way.error) return no(res, 409, way.error);
    if(way.empty.length && !modeOf(v) && !way.go) return askFirst(res, way.empty);
    const wanted = !!h.want && h.want.day === data.day && h.want.leaves === leaves, keep = iso(Math.min(Date.now() + hire.HOLD * 3600000, at)), booked = again ? [] : await notices.bookedOn(t);
    try{
      await sql.transaction([
        ...takeBoat(way, modeOf(v)),
        sql`WITH up AS (UPDATE speed_trips SET status = 'open', missed = false, cancel_reason = NULL, step = 0, day = ${data.day}, leaves = ${leaves}, hire_until = ${until}::timestamptz, board_from = NULL, board_by = NULL, board_ask = NULL, late_asked = NULL, late_told = 0 WHERE id = ${t.id} AND status = ${t.status} AND day = ${t.day} AND leaves = ${t.leaves} RETURNING 1) SELECT 1 / (SELECT count(*) FROM up)::int AS ok`,
        sql`UPDATE speed_hires SET want = NULL, told = 0, from_at = ${from}::timestamptz, until_at = ${until}::timestamptz WHERE id = ${h.id}`,
        ...(again ? [
          sql`WITH up AS (UPDATE speed_bookings SET status = CASE WHEN paid_at IS NULL AND got_at IS NULL THEN 'held' ELSE 'booked' END, keep_until = CASE WHEN paid_at IS NULL AND got_at IS NULL AND slip IS NULL THEN ${keep}::timestamptz END, ended = NULL, refund = 0, refund_usd = 0, refunded_at = NULL, moved_from = NULL
            WHERE id = ${b.id} AND status = 'cancelled' AND refund_to IS NULL RETURNING 1) SELECT 1 / (SELECT count(*) FROM up)::int AS ok`,
          allSeats(t.id, b.id, rules.seatList(t.layout).map(s => s.n), t.run.stops.length - 1),
        ] : []),
      ]);
    }catch(e){ if(!refusal(e)) throw e; return no(res, 409, AGAIN); }
    await tellCleared(way.empty, req.session);
    if(again){ notices.again(await tripRow(t.id), req.session); notices.booking(b.id, 'newdate'); }
    else {
      await tripMoved(t, data.day, leaves, wanted);
      notices.changed(t, booked, req.session, data.day === t.day ? leaves : `${leaves} on ${notices.dayWord(data.day)}`);
    }
    res.json({ ok:true, id: t.id });
  }

  function addRoutes(app, base){
    const mine = (s, boatId, h) => h && h.organization_id === orgOf(s) && (isOwner(s) || h.boat_id === boatId);
    /* ---------------- The boat ---------------- */
    app.get(`${base}/hires`, ...deciders, answer(async (req, res) => {
      await o.releaseAll(); await endLate();
      const s = req.session, org = orgOf(s), boats = await boatsFor(s, req.boatId), ids = boats.map(b => b.id);
      const rows = await sql`
        SELECT h.*, n.name AS boat_name, t.status AS trip_status, t.day AS trip_day, t.leaves AS trip_leaves, b.status AS booking_status, b.ended, b.paid_at, b.got_at, b.slip IS NOT NULL AS has_slip FROM speed_hires h JOIN boats n ON n.id = h.boat_id LEFT JOIN speed_trips t ON t.hire = h.id LEFT JOIN speed_bookings b ON b.id = h.id
        WHERE h.organization_id = ${org} AND h.boat_id = ANY(${ids}::text[]) AND (h.status IN ('asked', 'priced') OR (h.status = 'open' AND t.day >= ${maldivesDay(Date.now() - 30 * 86400000)}) OR h.created_at > now() - interval '14 days') ORDER BY h.from_at LIMIT 300`;
      // Requests where the boat has something at that time: what has to be solved first.
      const set = await settingsOf(org), clash = {};
      for(const h of rows.filter(x => x.status === 'asked')){
        const from = Date.parse(h.from_at), table = await timetable([h.boat_id], from, from + 48 * HOUR), way = table.way(h.boat_id), me = hireItem(h, h.data, from, way);
        const x = table.of(h.boat_id).find(y => y.booked && y.id !== h.id && ways.clash(me, y, way, set.gap));
        if(x) clash[h.id] = { id: x.id, day: x.day, leaves: x.leaves, stops: x.priced ? [] : x.stops, hired: x.hired, late: !(x.from < me.until && x.until > me.from) };
      }
      res.json({ ok:true, settings: set, lead: LEADS.includes(s.role), today: maldivesDay(Date.now()), boats: boats.map(b => ({ id: b.id, name: b.name, seats: rules.seatList(b.seats).length })), rates: await ratesOf(ids),
        hires: rows.map(h => ({ ...showHire(h), clash: clash[h.id], ...(h.trip_status && { day: h.trip_day, leaves: h.trip_leaves, trip: { status: h.trip_status, off: h.booking_status === 'cancelled', ended: h.ended, paid: !!h.paid_at, got: !!h.got_at, hasSlip: h.has_slip } }) })) });
    }));
    // Two trips close after each other that stay as they are.
    app.post(`${base}/fits`, requireBoat(...LEADS), answer(async (req, res) => {
      const key = text((req.body || {}).key, 300);
      if(!key) return no(res, 400, 'Something went wrong. Try again.');
      await keep(orgOf(req.session), [key]);
      res.json({ ok:true });
    }));
    app.put(`${base}/hire-settings`, requireBoat(...LEADS), answer(async (req, res) => {
      const { data, error } = hire.cleanSettings(req.body);
      if(error) return no(res, 400, error);
      await sql`UPDATE organizations SET hire = ${JSON.stringify(data)}::jsonb WHERE id = ${orgOf(req.session)}`;
      res.json({ ok:true });
    }));
    app.put(`${base}/hire-rates/:rateId`, requireBoat(...LEADS), answer(async (req, res) => {
      const v = req.body || {}, id = req.params.rateId, { data, error } = hire.cleanRate(v), ids = (await boatsFor(req.session, req.boatId)).map(b => b.id);
      if(!goodId(id)) return no(res, 400, 'Something went wrong. Try again.');
      if(!ids.includes(v.boatId)) return no(res, 400, 'Choose the boat.');
      if(error) return no(res, 400, error);
      const there = (await ratesOf([v.boatId])).filter(r => r.id !== id);
      if([[data.from, data.to], ...(data.both ? [[data.to, data.from]] : [])].some(([a, b]) => hire.rateFor(there, a, b))) return no(res, 400, 'This boat already has a price for this route.');
      const saved = await sql`INSERT INTO speed_hire_rates AS r (id, organization_id, boat_id, data) VALUES (${id}, ${orgOf(req.session)}, ${v.boatId}, ${JSON.stringify(data)}::jsonb) ON CONFLICT (id) DO UPDATE SET boat_id = EXCLUDED.boat_id, data = EXCLUDED.data WHERE r.boat_id = ANY(${ids}::text[]) RETURNING id`;
      if(!saved.length) return no(res, 409, 'Something went wrong. Try again.');
      res.json({ ok:true });
    }));
    app.delete(`${base}/hire-rates/:rateId`, requireBoat(...LEADS), answer(async (req, res) => {
      await sql`DELETE FROM speed_hire_rates WHERE id = ${req.params.rateId} AND boat_id = ANY(${(await boatsFor(req.session, req.boatId)).map(b => b.id)}::text[])`;
      res.json({ ok:true });
    }));
    // For somebody who calls: the boat writes it down and sets the price.
    app.post(`${base}/hires`, ...deciders, answer(async (req, res) => {
      const v = req.body || {}, s = req.session, { data, error } = hire.cleanAsk(v), who = hire.cleanWho(v), price = hire.cleanPrice(v);
      if(!goodId(v.id)) return no(res, 400, 'Something went wrong. Try again.');
      if(error || who.error || price.error) return no(res, 400, error || who.error || price.error);
      const boat = (await boatsFor(s, req.boatId)).find(b => b.id === v.boatId), terms = await settingsOf(orgOf(s));
      if(!boat) return no(res, 400, 'Choose the boat.');
      if(!terms.on) return no(res, 409, 'Switch on private hire in the settings first.');
      const old = await hireRow(v.id);
      if(old && old.status === 'open') return mine(s, req.boatId, old) ? res.json({ ok:true, id: old.id }) : no(res, 409, 'Something went wrong. Try again.');
      const from = rules.leavesAt(data), until = from + hireLength(data, (await timetable([boat.id], from, from)).way(boat.id));
      await o.releaseAll();
      // Saved and opened in one go: when it can't be opened, nothing stays.
      const h = { id: v.id, code: newCode(), org: orgOf(s), boatId: boat.id, data: { ...data, note: who.data.note }, terms, name: who.data.name, mobile: who.data.mobile, price: price.data.price, usd: price.data.usd, status: 'new', from, until, by: await nameOf(s, req.boatId), soldBy: await notices.whoOf(s) };
      await sql`DELETE FROM speed_hires WHERE id = ${v.id} AND status = 'new' AND organization_id = ${h.org}`;
      await save(h);
      const bad = await open(await hireRow(v.id), ['new'], { clear: modeOf(v), session: s });
      if(bad){ await sql`DELETE FROM speed_hires WHERE id = ${v.id} AND status = 'new'`; return opened(res, h, bad); }
      notices.booking(v.id, 'hired');
      res.json({ ok:true, id: v.id });
    }));
    // { yes: false, reason }, { yes: true }, or { yes: true, price, usd }: the customer looks at that price first.
    app.post(`${base}/hires/:hireId/answer`, ...deciders, answer(async (req, res) => {
      await endLate();
      const v = req.body || {}, s = req.session, h = await hireRow(req.params.hireId);
      if(!mine(s, req.boatId, h)) return no(res, 404, GONE);
      if(!['asked', 'priced'].includes(h.status)) return no(res, 409, h.status === 'open' ? 'This hire is accepted already.' : h.status === 'ended' ? 'Nobody answered in 24 hours, so this request has ended.' : 'The customer took this request back.');
      if(v.yes === false){
        const done = await sql`UPDATE speed_hires SET status = 'refused', reason = ${text(v.reason, 60) || null} WHERE id = ${h.id} AND status = ${h.status} RETURNING id`;
        if(!done.length) return no(res, 409, AGAIN);
        notices.hire({ ...h, reason: text(v.reason, 60) }, 'refused');
        return res.json({ ok:true });
      }
      const own = v.price !== undefined && v.price !== null && v.price !== '' ? hire.cleanPrice(v) : null;
      if(own && own.error) return no(res, 400, own.error);
      if(!own && h.price === null) return no(res, 400, 'Enter the price.');
      await o.releaseAll();
      if(own && (own.data.price !== Number(h.price) || own.data.usd !== h.usd)){
        const way = await inTheWay(h, Date.parse(h.from_at), await settingsOf(h.organization_id));
        if(way.error) return no(res, 409, way.error);
        if(way.empty.length && !modeOf(v) && !way.go) return askFirst(res, way.empty);
        const sent = await sql`UPDATE speed_hires SET status = 'priced', price = ${own.data.price}, usd = ${own.data.usd}, clear = ${!!modeOf(v) || way.go}::boolean, shift = ${modeOf(v) === 'move'}::boolean, answer_by = ${hire.answerBy(h.data)}::timestamptz, sold_by = ${await notices.whoOf(s)} WHERE id = ${h.id} AND status = ${h.status} RETURNING id`;
        if(!sent.length) return no(res, 409, AGAIN);
        notices.hire(await hireRow(h.id), 'priced');
        return res.json({ ok:true, sent: true });
      }
      if(h.status === 'priced') return no(res, 409, 'The customer has this price already. Wait for the answer.');
      const bad = await open({ ...h, sold_by: await notices.whoOf(s) }, ['asked'], { clear: modeOf(v), session: s });
      if(bad) return opened(res, h, bad);
      notices.booking(h.id, 'hired');
      res.json({ ok:true });
    }));

    /* ---------------- The customer ---------------- */
    const pub = '/api/public/hire', at = '/api/public/speed/tickets/:code';
    app.get(pub, limit('hire', 120, 10), answer(async (req, res) => (await switches.all()).customerTickets ? about(res, { boatId: req.query.boat }) : res.json({ ok:true, open: false, stops: [], today: maldivesDay(Date.now()) })));
    app.get(`${pub}/boats`, limit('hire-boats', 120, 10), answer((req, res) => findBoats(req, res)));
    app.post(pub, limit('hire-ask', 10, 60), answer((req, res) => request(req, res)));
    const theirs = async (req, res) => {
      await endLate();
      const h = await hireRow(cleanCode(req.params.code), 'code');
      if(!h) return no(res, 404, GONE), null;
      if(await asksSignIn(req, h)) return no(res, 401, 'Sign in with the mobile number of this hire.'), null;
      return h;
    };
    app.post(`${at}/hire`, limit('hire-answer', 30, 60), answer(async (req, res) => {
      const h = await theirs(req, res), yes = (req.body || {}).yes;
      if(!h) return;
      if(typeof yes !== 'boolean') return no(res, 400, 'Something went wrong. Try again.');
      if(h.status === 'open' && yes) return res.json({ ok:true });
      if(yes ? h.status !== 'priced' : !['asked', 'priced'].includes(h.status)) return no(res, 409, h.status === 'ended' ? 'This request has ended. Ask again.' : AGAIN);
      if(!yes){
        const done = await sql`UPDATE speed_hires SET status = 'dropped' WHERE id = ${h.id} AND status = ${h.status} RETURNING id`;
        if(!done.length) return no(res, 409, AGAIN);
        notices.hireAnswer(h, false);
        return res.json({ ok:true });
      }
      // The price they saw, and no other.
      if(Number(req.body.price) !== Number(h.price)) return no(res, 409, AGAIN);
      await o.releaseAll();
      const bad = await open(h, ['priced'], { clear: h.shift ? 'move' : h.clear });
      if(bad) return no(res, 409, bad.error || 'The boat has another trip at that time now. Call the boat.');
      notices.hireAnswer(h, true);
      res.json({ ok:true });
    }));
    // Another day for a hire that is booked, or that the boat cancelled. The boat decides.
    app.post(`${at}/newdate`, limit('hire-answer', 30, 60), answer(async (req, res) => {
      const h = await theirs(req, res), v = req.body || {};
      if(!h) return;
      const { data, error } = hire.cleanAsk({ ...h.data, day: v.day, leaves: v.leaves }), [b] = await sql`SELECT * FROM speed_bookings WHERE id = ${h.id}`, t = b && await tripRow(b.trip_id);
      if(error) return no(res, 400, error);
      if(h.status !== 'open' || !(b.status !== 'cancelled' ? t.status === 'open' : b.ended === 'trip' && !b.refund_to && (!b.refunded_at || b.agent))) return no(res, 409, 'This can\u2019t be changed any more. Call the boat.');
      await sql`UPDATE speed_hires SET want = ${JSON.stringify({ day: data.day, leaves: data.leaves, at: new Date().toISOString() })}::jsonb WHERE id = ${h.id}`;
      notices.hireDate(h, data);
      res.json({ ok:true });
    }));
  }
  // The page of a request that is not a trip yet (or never was).
  async function page(req, code){
    await endLate();
    const h = await hireRow(code, 'code');
    if(!h) return null;
    const signIn = await asksSignIn(req, h), x = showHire(h);
    return { ok:true, hire: { code: x.code, boatName: x.boatName, stops: x.stops, from: x.from, to: x.to, day: x.day, leaves: x.leaves, guests: x.guests, back: x.back, wait: x.wait, who: x.who, note: signIn ? '' : x.note, name: signIn ? '' : x.name, status: x.status, reason: x.reason, answerBy: x.answerBy, terms: x.terms, signIn, agent: h.agent ? { name: h.agent_name, mine: !signIn } : undefined, ...(!signIn && { price: x.price, usd: x.usd }) }, contact: h.contact_number || '' };
  }
  // Requests without a trip, for the list of somebody who is signed in.
  const waitingOf = async mobile => (await sql`SELECT h.*, b.name AS boat_name FROM speed_hires h JOIN boats b ON b.id = h.boat_id WHERE CASE WHEN h.agent IS NULL THEN h.mobile ELSE h.agent END = ${mobile} AND (h.status IN ('asked', 'priced') OR (h.status IN ('refused', 'ended') AND h.created_at > now() - interval '3 days')) ORDER BY h.from_at LIMIT 50`)
    .map(h => ({ code: h.code, agent: !!h.agent, name: h.name, boatName: h.boat_name, stops: hire.stopsOf(h.data), day: h.data.day, leaves: h.data.leaves, guests: h.data.guests, status: h.status, price: h.price === null ? null : Number(h.price), usd: h.usd }));
  // How many requests wait for an answer of the boat, and is it switched on at all.
  async function forHome(org, boatId){
    const [x] = await sql`SELECT hire, (SELECT count(*)::int FROM speed_hires h WHERE h.organization_id = o.id AND (${boatId}::text IS NULL OR h.boat_id = ${boatId}) AND h.status = 'asked' AND h.answer_by > now()) AS n FROM organizations o WHERE id = ${org}`;
    return { on: hire.settings(x.hire).on, n: x.n };
  }
  const wantOf = async id => ((await sql`SELECT want FROM speed_hires WHERE id = ${id}`)[0] || {}).want || undefined;
  return { ensureSchema, addRoutes, endLate, fits, keep, clashes, leftOut, move, page, waitingOf, forHome, wantOf, any, about, findBoats, request };
};
