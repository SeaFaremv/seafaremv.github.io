// How much each boat uses the app, for the super admin: trips done, tickets
// booked, packages delivered, what was paid and who opens the app.
//
// Supply boats: a package that is delivered and paid is folded into the boat's
// monthlyReports after 12 hours (see app.js), so both places are counted. Its
// month is the one it was loaded in, as in the owner's own reports.
const { answer, no, createNames } = require('./api-tools');
const { maldivesDay } = require('./fleet-rules');
const { month: goodMonth } = require('./staff-rules');

const list = v => Array.isArray(v) ? v : [];
const num = v => Number(v) || 0;
const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const COUNTS = ['done', 'sea', 'cancelled', 'unmarked', 'bookings', 'seats', 'byCustomers', 'lost', 'packages', 'pkgPaid', 'pkgPaidMvr', 'pkgDue', 'pkgDueMvr', 'mvr', 'usd', 'entries'];
const none = () => Object.fromEntries(COUNTS.map(k => [k, 0]));
const add = (to, more) => { for(const k of COUNTS) if(more[k]) to[k] = round(to[k] + num(more[k])); return to; };

// A supply boat's saved lists, as [month, counts] pairs.
function cargoUse({ shipments, reports, trips }, today){
  const out = [], monthOf = s => maldivesDay(Date.parse(s.loadedAt || s.createdAt) || 0).slice(0, 7);
  for(const s of list(shipments)){
    if(!s || s.foldedIntoReport) continue;
    const there = s.status === 'delivered' && !s.voided;
    out.push([monthOf(s), { packages: 1, ...(there && (s.paid ? { pkgPaid: 1, pkgPaidMvr: num(s.total) } : { pkgDue: 1, pkgDueMvr: num(s.total) })) }]);
  }
  for(const [m, r] of Object.entries(reports || {})) if(r) out.push([m, { packages: num(r.shipmentCount), pkgPaid: num(r.shipmentCount), pkgPaidMvr: num(r.revenue) }]);
  for(const t of list(trips)){
    if(!t || !/^\d{4}-\d{2}-\d{2}$/.test(t.date)) continue;
    // Closed without ever leaving is not a trip that was done.
    const is = t.cancelled || (t.finished && !t.departed) ? 'cancelled' : t.finished ? 'done' : t.departed ? 'sea' : t.date < today ? 'unmarked' : '';
    if(is) out.push([t.date.slice(0, 7), { [is]: 1 }]);
  }
  return out;
}
// Where its packages go, the most first.
function cargoPlaces({ shipments, reports }){
  const n = {};
  const more = (place, count) => { if(place) n[place] = (n[place] || 0) + num(count); };
  for(const s of list(shipments)) if(s && !s.foldedIntoReport) more(s.island, 1);
  for(const r of Object.values(reports || {})) for(const [place, x] of Object.entries((r && r.byIsland) || {})) more(place, x && x.count);
  return Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([place, count]) => ({ place, count }));
}

module.exports = function createUsage({ sql, auth, tripsBetween }){
  const { requireAdmin } = auth, nameOf = createNames(sql), today = () => maldivesDay(Date.now());

  // The day each package was delivered. A supply boat's own list forgets it
  // after 12 hours, so it is kept here, without anything about whose it was.
  async function ensureSchema(){
    const [had] = await sql`SELECT to_regclass('delivered_packages') AS it`;
    await sql`
      CREATE TABLE IF NOT EXISTS delivered_packages (
        boat_id  TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
        id       TEXT NOT NULL,
        day      TEXT NOT NULL,
        PRIMARY KEY (boat_id, id)
      )`;
    if(had.it) return;
    // The first time: the ones that are still in the lists.
    for(const r of await sql`SELECT d.boat_id, (SELECT jsonb_agg(jsonb_build_object('id', e->'id', 'status', e->'status', 'deliveredAt', e->'deliveredAt')) FROM jsonb_array_elements(d.value) e) AS value
      FROM app_data d JOIN boats b ON b.id = d.boat_id WHERE d.key = 'shipments' AND jsonb_typeof(d.value) = 'array'`) await packages(r.boat_id, r.value);
    await sql`INSERT INTO delivered_packages (boat_id, id, day) SELECT t.boat_id, p.id, t.day FROM speed_parcels p JOIN speed_trips t ON t.id = p.trip_id WHERE p.status = 'collected' ON CONFLICT DO NOTHING`;
  }
  // After a supply boat's list was saved. Never in the way of saving it.
  async function packages(boatId, saved){
    try{
      const all = list(saved).filter(s => s && s.id), there = all.filter(s => s.status === 'delivered'), id = s => String(s.id).slice(0, 80);
      const day = s => { const at = Date.parse(s.deliveredAt); return maldivesDay(at > 0 && at < Date.now() ? at : Date.now()); };
      if(there.length) await sql`INSERT INTO delivered_packages (boat_id, id, day) SELECT ${boatId}, x.id, x.day FROM unnest(${there.map(id)}::text[], ${there.map(day)}::text[]) AS x(id, day) ON CONFLICT DO NOTHING`;
      await sql`DELETE FROM delivered_packages WHERE boat_id = ${boatId} AND id = ANY(${all.filter(s => s.status !== 'delivered').map(id)}::text[])`;
    }catch(e){ console.error('packages not counted', e); }
  }

  // Without names, numbers and photos: only what is counted.
  async function docsOf(boatId){
    const rows = await sql`
      SELECT d.boat_id, d.key, CASE WHEN d.key = 'settings' THEN d.value->'monthlyReports'
          WHEN jsonb_typeof(d.value) <> 'array' THEN NULL
          WHEN d.key = 'shipments' THEN (SELECT jsonb_agg(jsonb_build_object('status', e->'status', 'total', e->'total', 'paid', e->'paid', 'voided', e->'voided', 'foldedIntoReport', e->'foldedIntoReport', 'loadedAt', e->'loadedAt', 'createdAt', e->'createdAt', 'island', e->'island')) FROM jsonb_array_elements(d.value) e)
          ELSE (SELECT jsonb_agg(jsonb_build_object('date', e->'date', 'cancelled', e->'cancelled', 'finished', e->'finished', 'departed', e->'departed')) FROM jsonb_array_elements(d.value) e) END AS value
      FROM app_data d JOIN boats b ON b.id = d.boat_id WHERE b.kind <> 'speedboat' AND d.key IN ('shipments', 'settings', 'trips') AND (${boatId}::text IS NULL OR b.id = ${boatId})`;
    const docs = new Map();
    for(const r of rows){
      if(!docs.has(r.boat_id)) docs.set(r.boat_id, {});
      docs.get(r.boat_id)[r.key === 'settings' ? 'reports' : r.key] = r.value;
    }
    return docs;
  }
  // boat id -> month -> counts. One boat, or all.
  async function usage(boatId = null){
    const now = today();
    const [docs, ...speed] = await Promise.all([
      docsOf(boatId),
      sql`SELECT boat_id, left(day, 7) AS month, count(*) FILTER (WHERE status = 'done')::int AS done, count(*) FILTER (WHERE status = 'sea')::int AS sea, count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
            count(*) FILTER (WHERE status = 'open' AND day < ${now})::int AS unmarked FROM speed_trips WHERE (${boatId}::text IS NULL OR boat_id = ${boatId}) GROUP BY 1, 2`,
      sql`SELECT t.boat_id, to_char(b.created_at AT TIME ZONE 'Indian/Maldives', 'YYYY-MM') AS month, count(*) FILTER (WHERE b.status <> 'cancelled')::int AS bookings, count(*) FILTER (WHERE b.status <> 'cancelled' AND b.public)::int AS "byCustomers",
            count(*) FILTER (WHERE b.status = 'cancelled')::int AS lost, sum(CASE WHEN b.status <> 'cancelled' THEN (SELECT count(*) FROM speed_passengers p WHERE p.booking_id = b.id) ELSE 0 END)::int AS seats
          FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE (${boatId}::text IS NULL OR t.boat_id = ${boatId}) GROUP BY 1, 2`,
      sql`SELECT t.boat_id, to_char(b.paid_at AT TIME ZONE 'Indian/Maldives', 'YYYY-MM') AS month, sum(b.total - b.refund)::float8 AS mvr, sum(b.total_usd - b.refund_usd)::float8 AS usd
          FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE b.paid_at IS NOT NULL AND (${boatId}::text IS NULL OR t.boat_id = ${boatId}) GROUP BY 1, 2`,
      sql`SELECT t.boat_id, to_char(p.created_at AT TIME ZONE 'Indian/Maldives', 'YYYY-MM') AS month, count(*)::int AS packages,
            count(*) FILTER (WHERE p.status = 'collected' AND p.paid_at IS NOT NULL)::int AS "pkgPaid", sum(p.price) FILTER (WHERE p.status = 'collected' AND p.paid_at IS NOT NULL)::float8 AS "pkgPaidMvr",
            count(*) FILTER (WHERE p.status = 'collected' AND p.paid_at IS NULL)::int AS "pkgDue", sum(p.price) FILTER (WHERE p.status = 'collected' AND p.paid_at IS NULL)::float8 AS "pkgDueMvr"
          FROM speed_parcels p JOIN speed_trips t ON t.id = p.trip_id WHERE (${boatId}::text IS NULL OR t.boat_id = ${boatId}) GROUP BY 1, 2`,
      sql`SELECT boat_id, to_char(at AT TIME ZONE 'Indian/Maldives', 'YYYY-MM') AS month, count(*)::int AS entries FROM fleet_entries WHERE (${boatId}::text IS NULL OR boat_id = ${boatId}) GROUP BY 1, 2`,
    ]);
    const out = new Map(), put = (id, m, counts) => {
      if(!out.has(id)) out.set(id, new Map());
      const months = out.get(id);
      if(!months.has(m)) months.set(m, none());
      add(months.get(m), counts);
    };
    for(const r of speed.flat()) put(r.boat_id, r.month, r);
    for(const [id, doc] of docs) for(const [m, counts] of cargoUse(doc, now)) put(id, m, counts);
    return { byBoat: out, docs };
  }
  const total = months => [...(months ? months.values() : [])].reduce(add, none());

  function addRoutes(app){
    // Every boat in one month, or since the start ("all").
    app.get('/api/admin/usage', requireAdmin, answer(async (req, res) => {
      const now = today().slice(0, 7), all = req.query.month === 'all', m = all ? null : req.query.month ? goodMonth(req.query.month) : now;
      if(!all && !m) return no(res, 400, 'Choose a month.');
      const [{ byBoat }, boats, [seen], [first], [joined]] = await Promise.all([
        usage(),
        sql`SELECT b.id, b.name, b.kind, o.boat_name AS company FROM boats b JOIN organizations o ON o.id = b.organization_id ORDER BY b.created_at`,
        sql`SELECT count(DISTINCT who) FILTER (WHERE role = 'owner')::int AS owners, count(DISTINCT who) FILTER (WHERE role IN ('manager', 'staff'))::int AS staff, count(DISTINCT who) FILTER (WHERE role = 'customer')::int AS customers
            FROM app_use WHERE ${m}::text IS NULL OR left(day, 7) = ${m}`,
        sql`SELECT min(day) AS day FROM app_use`,
        sql`SELECT (SELECT count(*) FROM organizations WHERE ${m}::text IS NULL OR to_char(created_at AT TIME ZONE 'Indian/Maldives', 'YYYY-MM') = ${m})::int AS companies,
                   (SELECT count(*) FROM customers WHERE ${m}::text IS NULL OR to_char(created_at AT TIME ZONE 'Indian/Maldives', 'YYYY-MM') = ${m})::int AS customers`,
      ]);
      const rows = boats.map(b => ({ ...b, ...(all ? total(byBoat.get(b.id)) : (byBoat.get(b.id) && byBoat.get(b.id).get(m)) || none()) }));
      const work = r => r.done + r.sea + r.bookings + r.packages;
      res.json({ ok:true, month: all ? 'all' : m, now, total: rows.reduce(add, none()), boats: rows.sort((a, b) => work(b) - work(a)), people: seen, since: first.day, joined });
    }));

    // The lines on Home, from one day to another: by day, and for more than 62
    // days by month, in whole months. all=1 is from the first company on.
    const MOST_DAYS = 62;
    app.get('/api/admin/usage-lines', requireAdmin, answer(async (req, res) => {
      const now = today(), day = v => /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
      const [start] = await sql`SELECT to_char(min(created_at) AT TIME ZONE 'Indian/Maldives', 'YYYY-MM-DD') AS day FROM organizations`, first = start.day || now;
      let from = req.query.all ? first : req.query.from || maldivesDay(Date.now() - 29 * 86400000), to = req.query.all ? now : req.query.to || now;
      if(!day(from) || !day(to)) return no(res, 400, 'Choose two dates.');
      if(from > to) return no(res, 400, 'The first date must be before the last one.');
      if(to > now) to = now;
      if(from > now) return no(res, 400, 'Choose a day that has been.');
      if(from < '2020-01-01') from = '2020-01-01';
      const count = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1, byMonth = count > MOST_DAYS;
      const points = [];
      if(byMonth) for(let m = from.slice(0, 7); m <= to.slice(0, 7); m = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 1)).toISOString().slice(0, 7)) points.push(m);
      else for(let i = 0; i < count; i++) points.push(new Date(Date.parse(from) + i * 86400000).toISOString().slice(0, 10));
      const [seen, [since], ...rest] = await Promise.all([
        byMonth ? sql`SELECT left(day, 7) AS at, count(DISTINCT who)::int AS n FROM app_use WHERE left(day, 7) BETWEEN ${points[0]} AND ${points.at(-1)} GROUP BY 1`
          : sql`SELECT day AS at, count(DISTINCT who)::int AS n FROM app_use WHERE day BETWEEN ${from} AND ${to} GROUP BY 1`,
        sql`SELECT min(day) AS day FROM app_use`,
        ...(byMonth ? [usage()] : [
          sql`SELECT day AS at, count(*)::int AS n FROM speed_trips WHERE status = 'done' AND day BETWEEN ${from} AND ${to} GROUP BY 1`,
          sql`SELECT e->>'date' AS at, count(*)::int AS n FROM app_data d JOIN boats b ON b.id = d.boat_id AND b.kind <> 'speedboat', jsonb_array_elements(CASE WHEN jsonb_typeof(d.value) = 'array' THEN d.value ELSE '[]'::jsonb END) e
              WHERE d.key = 'trips' AND e->>'finished' = 'true' AND e->>'departed' = 'true' AND COALESCE(e->>'cancelled', 'false') <> 'true' AND e->>'date' BETWEEN ${from} AND ${to} GROUP BY 1`,
          sql`SELECT to_char(created_at AT TIME ZONE 'Indian/Maldives', 'YYYY-MM-DD') AS at, count(*)::int AS n FROM speed_bookings WHERE status <> 'cancelled' AND created_at >= ${from + 'T00:00:00+05:00'}::timestamptz AND created_at < ${to + 'T00:00:00+05:00'}::timestamptz + interval '1 day' GROUP BY 1`,
          sql`SELECT day AS at, count(*)::int AS n FROM delivered_packages WHERE day BETWEEN ${from} AND ${to} GROUP BY 1`,
        ]),
      ]);
      const of = (rows, at) => rows.filter(r => r.at === at).reduce((n, r) => n + r.n, 0);
      const line = at => {
        if(!byMonth){ const [speed, cargo, booked, there] = rest; return { trips: of([...speed, ...cargo], at), bookings: of(booked, at), packages: of(there, at) }; }
        const x = [...rest[0].byBoat.values()].map(m => m.get(at)).filter(Boolean).reduce(add, none());
        return { trips: x.done, bookings: x.bookings, packages: x.pkgPaid + x.pkgDue };
      };
      res.json({ ok:true, from, to, today: now, byMonth, since: since.day, points: points.map(at => ({ at, people: of(seen, at), ...line(at) })) });
    }));

    // One boat: since the start, month by month, its last trips and its people.
    app.get('/api/admin/boats/:id/usage', requireAdmin, answer(async (req, res) => {
      const id = req.params.id, now = today(), from = maldivesDay(Date.now() - 30 * 86400000);
      const [boat] = await sql`SELECT b.id, b.name, b.kind, b.mobile, b.seats IS NOT NULL AS seats, b.organization_id, o.owner_name FROM boats b JOIN organizations o ON o.id = b.organization_id WHERE b.id = ${id}`;
      if(!boat) return no(res, 404, 'This boat is not in the app any more.');
      const [{ byBoat, docs }, trips, used, [first], ways] = await Promise.all([
        usage(id), tripsBetween(from, now, boat.organization_id),
        sql`SELECT role, user_key, count(*)::int AS days, max(day) AS last FROM app_use WHERE day >= ${from} AND (boat_id = ${id} OR (role = 'owner' AND organization_id = ${boat.organization_id})) GROUP BY role, user_key ORDER BY last DESC, days DESC LIMIT 60`,
        sql`SELECT min(day) AS day FROM app_use`,
        sql`SELECT t.run->'stops'->>b.from_stop AS a, t.run->'stops'->>b.to_stop AS z, count(p.id)::int AS count FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id JOIN speed_passengers p ON p.booking_id = b.id
            WHERE t.boat_id = ${id} AND b.status <> 'cancelled' GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT 5`,
      ]);
      const months = byBoat.get(id), people = await Promise.all(used.map(async p => ({ role: p.role, days: p.days, last: p.last, name: p.role === 'owner' ? boat.owner_name : await nameOf({ role: p.role, userKey: p.user_key }, id) })));
      res.json({
        ok:true, today: now, boat: { id, name: boat.name, kind: boat.kind, mobile: boat.mobile || '', seats: boat.seats, organizationId: boat.organization_id },
        total: total(months), months: [...(months || [])].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 24).map(([month, counts]) => ({ month, ...counts })),
        places: boat.kind === 'speedboat' ? ways.map(w => ({ place: `${w.a} \u2192 ${w.z}`, count: w.count })) : cargoPlaces(docs.get(id) || {}),
        trips: trips.filter(t => t.boatId === id).reverse().slice(0, 10), people, since: first.day,
      });
    }));
  }
  return { ensureSchema, packages, addRoutes };
};
Object.assign(module.exports, { cargoUse, cargoPlaces });
