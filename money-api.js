// Money addresses, for the owner only: what came in from cargo, tickets and
// parcels, what went out for fuel, repairs, salaries and other costs, for each
// boat and each trip. Tourist tickets are in USD and are never added to the MVR.
const { maldivesDay, text, number, day: dateOf } = require('./fleet-rules');
const { month, daysOfMonth } = require('./staff-rules');
const { answer, no, goodId, createNames } = require('./api-tools');

const KINDS = ['harbour', 'food', 'supplies', 'fees', 'other'];
const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const list = v => Array.isArray(v) ? v : [];

// A boat's cargo for one month: paid cargo, plus paid cargo already folded
// into the boat's monthly totals. The month is the one it was loaded in, as in Reports.
function cargoMonth(shipments, reports, m){
  const monthOf = s => maldivesDay(Date.parse(s.loadedAt || s.createdAt) || 0).slice(0, 7);
  const mine = list(shipments).filter(s => s && !s.voided && !s.foldedIntoReport && monthOf(s) === m);
  const sum = rows => round(rows.reduce((n, s) => n + (Number(s.total) || 0), 0));
  return { paid: round(sum(mine.filter(s => s.paid)) + (Number(reports && reports[m] && reports[m].revenue) || 0)), unpaid: sum(mine.filter(s => s.invoiceId && !s.paid)) };
}
// Paid cargo for each trip, whether or not it has been folded yet.
function cargoTrips(shipments, reports){
  const out = {}, add = (id, n) => { if(id) out[id] = round((out[id] || 0) + (Number(n) || 0)); };
  for(const s of list(shipments)) if(s && s.paid && !s.voided && !s.foldedIntoReport) add(s.tripId, s.total);
  for(const r of Object.values(reports || {})) for(const [id, n] of Object.entries((r && r.byTrip) || {})) add(id, n);
  return out;
}
function cleanCost(raw){
  const v = raw || {}, amount = number(v.amount, 10000000, 2), date = dateOf(v.day);
  if(!KINDS.includes(v.kind)) return { error: 'Choose what it was for.' };
  if(!amount) return { error: 'Enter the amount.' };
  if(!date || Number.isNaN(date)) return { error: 'Enter the date.' };
  return { data: { kind: v.kind, amount, day: date, what: text(v.what, 200), tripId: text(v.tripId, 80) || null } };
}

module.exports = function createMoney({ sql, auth }){
  const { requireBoat } = auth;
  const nameOf = createNames(sql);

  async function ensureSchema(){
    await sql`
      CREATE TABLE IF NOT EXISTS costs (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        boat_id          TEXT REFERENCES boats(id) ON DELETE CASCADE,
        trip_id          TEXT,
        day              TEXT NOT NULL,
        kind             TEXT NOT NULL,
        what             TEXT NOT NULL DEFAULT '',
        amount           NUMERIC NOT NULL,
        made_by          TEXT NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS costs_organization_idx ON costs (organization_id, day)`;
  }

  function addRoutes(app){
    app.get('/api/money/:boatId/:month', requireBoat('owner'), answer(async (req, res) => {
      const org = req.session.target.boat_org, m = month(req.params.month);
      if(!m) return no(res, 400, 'Something went wrong. Try again.');
      const { from, to } = daysOfMonth(m), a = `${from}T00:00:00+05:00`, b = new Date(Date.parse(`${to}T00:00:00+05:00`) + 86400000).toISOString();
      const [boats, docs, entries, tickets, parcels, pay, costs, trips, [agents]] = await Promise.all([
        sql`SELECT id, name, kind FROM boats WHERE organization_id = ${org} ORDER BY created_at`,
        // Without the photos, which can be large.
        sql`SELECT d.boat_id, d.key, CASE WHEN d.key = 'settings' THEN d.value->'monthlyReports'
              WHEN d.key = 'shipments' AND jsonb_typeof(d.value) = 'array' THEN (SELECT jsonb_agg(jsonb_build_object('total', e->'total', 'paid', e->'paid', 'voided', e->'voided', 'foldedIntoReport', e->'foldedIntoReport', 'invoiceId', e->'invoiceId', 'tripId', e->'tripId', 'loadedAt', e->'loadedAt', 'createdAt', e->'createdAt')) FROM jsonb_array_elements(d.value) AS e)
              WHEN d.key = 'trips' THEN d.value END AS value
            FROM app_data d JOIN boats x ON x.id = d.boat_id WHERE x.organization_id = ${org} AND d.key IN ('shipments', 'settings', 'trips')`,
        sql`SELECT e.boat_id, e.kind, sum(CASE WHEN e.kind = 'fuel' THEN (e.data->>'total')::numeric ELSE (e.data->>'cost')::numeric END)::float8 AS n FROM fleet_entries e JOIN boats x ON x.id = e.boat_id
            WHERE x.organization_id = ${org} AND e.kind IN ('fuel', 'repair') AND e.at >= ${a}::timestamptz AND e.at < ${b}::timestamptz GROUP BY e.boat_id, e.kind`,
        // The deposit of a private hire (got_at) is income of the day it came, and the rest of the day all is paid.
        sql`SELECT t.id, t.boat_id, sum(CASE WHEN b.paid_at IS NOT NULL THEN b.total - b.commission ELSE b.deposit END - b.refund) FILTER (WHERE b.paid_at IS NOT NULL OR b.got_at IS NOT NULL)::float8 AS paid, sum(b.total - b.commission - CASE WHEN b.got_at IS NOT NULL THEN b.deposit ELSE 0 END) FILTER (WHERE b.paid_at IS NULL AND b.status = 'booked')::float8 AS unpaid,
                   sum(b.total - b.commission - CASE WHEN b.got_at IS NOT NULL THEN b.deposit ELSE 0 END - CASE WHEN b.agent IS NULL THEN b.refund ELSE 0 END) FILTER (WHERE NOT b.on_account AND b.paid_at >= ${a}::timestamptz AND b.paid_at < ${b}::timestamptz)::float8 AS month_paid,
                   sum(b.deposit - CASE WHEN b.agent IS NULL AND b.paid_at IS NULL THEN b.refund ELSE 0 END) FILTER (WHERE b.got_at >= ${a}::timestamptz AND b.got_at < ${b}::timestamptz)::float8 AS month_deposit, sum(b.deposit_usd - CASE WHEN b.agent IS NULL AND b.paid_at IS NULL THEN b.refund_usd ELSE 0 END) FILTER (WHERE b.got_at >= ${a}::timestamptz AND b.got_at < ${b}::timestamptz)::float8 AS month_deposit_usd,
                   sum(CASE WHEN b.paid_at IS NOT NULL THEN b.total_usd - b.commission_usd ELSE b.deposit_usd END - b.refund_usd) FILTER (WHERE b.paid_at IS NOT NULL OR b.got_at IS NOT NULL)::float8 AS usd, sum(b.total_usd - b.commission_usd - CASE WHEN b.got_at IS NOT NULL THEN b.deposit_usd ELSE 0 END) FILTER (WHERE b.paid_at IS NULL AND b.status = 'booked')::float8 AS unpaid_usd,
                   sum(b.total_usd - b.commission_usd - CASE WHEN b.got_at IS NOT NULL THEN b.deposit_usd ELSE 0 END - CASE WHEN b.agent IS NULL THEN b.refund_usd ELSE 0 END) FILTER (WHERE NOT b.on_account AND b.paid_at >= ${a}::timestamptz AND b.paid_at < ${b}::timestamptz)::float8 AS month_usd
            FROM speed_trips t JOIN speed_bookings b ON b.trip_id = t.id WHERE t.organization_id = ${org} AND ((b.paid_at >= ${a}::timestamptz AND b.paid_at < ${b}::timestamptz) OR (b.got_at >= ${a}::timestamptz AND b.got_at < ${b}::timestamptz) OR (t.day >= ${from} AND t.day <= ${to})) GROUP BY t.id`,
        sql`SELECT t.id, t.boat_id, sum(p.price) FILTER (WHERE p.paid_at IS NOT NULL)::float8 AS paid, sum(p.price) FILTER (WHERE p.paid_at >= ${a}::timestamptz AND p.paid_at < ${b}::timestamptz)::float8 AS month_paid
            FROM speed_trips t JOIN speed_parcels p ON p.trip_id = t.id WHERE t.organization_id = ${org} AND ((p.paid_at >= ${a}::timestamptz AND p.paid_at < ${b}::timestamptz) OR (t.day >= ${from} AND t.day <= ${to})) GROUP BY t.id`,
        sql`SELECT y.boat_id, sum((y.slip->>'cost')::numeric)::float8 AS n FROM staff_pay y JOIN staff_people p ON p.id = y.person_id WHERE p.organization_id = ${org} AND y.month = ${m} AND y.paid_at IS NOT NULL GROUP BY y.boat_id`,
        sql`SELECT id, boat_id, trip_id, day, kind, what, amount::float8 AS amount, made_by FROM costs WHERE organization_id = ${org} AND day >= ${from} AND day <= ${to} ORDER BY day DESC, created_at DESC`,
        sql`SELECT id, boat_id, run->'stops' AS stops, day, leaves, status FROM speed_trips WHERE organization_id = ${org} AND day >= ${from} AND day <= ${to} AND status IN ('sea', 'done') ORDER BY day DESC, leaves DESC`,
        // Tickets on an agent's account count when the agent pays, and what an agent
        // gets back counts when the company pays it.
        sql`SELECT (SELECT COALESCE(sum(amount), 0) FROM agent_payments WHERE organization_id = ${org} AND status = 'ok' AND created_at >= ${a}::timestamptz AND created_at < ${b}::timestamptz)::float8 AS mvr,
                   (SELECT COALESCE(sum(amount_usd), 0) FROM agent_payments WHERE organization_id = ${org} AND status = 'ok' AND created_at >= ${a}::timestamptz AND created_at < ${b}::timestamptz)::float8 AS usd,
                   (SELECT COALESCE(sum(greatest(mvr, 0)), 0) FROM (SELECT sum(mvr) AS mvr FROM agent_lines WHERE organization_id = ${org} GROUP BY mobile) x)::float8 AS owed,
                   (SELECT COALESCE(sum(greatest(usd, 0)), 0) FROM (SELECT sum(usd) AS usd FROM agent_lines WHERE organization_id = ${org} GROUP BY mobile) x)::float8 AS owed_usd`,
      ]);
      const sum = (rows, key) => round(rows.reduce((n, r) => n + (Number(r[key]) || 0), 0));
      const doc = (id, key) => { const d = docs.find(x => x.boat_id === id && x.key === key); return d ? d.value : null; };
      const of = (rows, id) => rows.filter(r => r.boat_id === id);
      const line = (id, name, kind) => {
        const cargo = id ? cargoMonth(doc(id, 'shipments'), doc(id, 'settings'), m) : { paid: 0, unpaid: 0 };
        const x = {
          id, name, kind, cargo: cargo.paid, tickets: round(sum(of(tickets, id), 'month_paid') + sum(of(tickets, id), 'month_deposit')), usd: round(sum(of(tickets, id), 'month_usd') + sum(of(tickets, id), 'month_deposit_usd')), unpaidUsd: sum(of(tickets, id), 'unpaid_usd'), parcels: sum(of(parcels, id), 'month_paid'), unpaid: round(cargo.unpaid + sum(of(tickets, id), 'unpaid')),
          fuel: sum(of(entries, id).filter(e => e.kind === 'fuel'), 'n'), repairs: sum(of(entries, id).filter(e => e.kind === 'repair'), 'n'), pay: sum(of(pay, id), 'n'), other: sum(of(costs, id), 'amount'),
        };
        x.income = round(x.cargo + x.tickets + x.parcels); x.costs = round(x.fuel + x.repairs + x.pay + x.other); x.profit = round(x.income - x.costs);
        return x;
      };
      // Pay and costs that belong to no boat, or to one that was deleted.
      const known = new Set(boats.map(x => x.id)), lost = r => ({ ...r, boat_id: known.has(r.boat_id) ? r.boat_id : null });
      pay.forEach((r, i) => { pay[i] = lost(r); });
      const lines = boats.map(x => line(x.id, x.name, x.kind)), office = line(null, '', 'office');
      office.agents = round(agents.mvr); office.usd = round(office.usd + agents.usd); office.income = round(office.income + office.agents); office.profit = round(office.profit + office.agents);
      office.unpaid = round(agents.owed); office.unpaidUsd = round(agents.owed_usd);
      const all = lines.concat(office), total = {};
      for(const k of ['cargo', 'tickets', 'agents', 'parcels', 'income', 'fuel', 'repairs', 'pay', 'other', 'costs', 'profit', 'unpaid', 'usd', 'unpaidUsd']) total[k] = sum(all, k);
      const spent = id => sum(costs.filter(c => c.trip_id === id), 'amount');
      const speed = trips.map(t => ({ id: t.id, boatId: t.boat_id, stops: t.stops, day: t.day, leaves: t.leaves, income: round(sum(tickets.filter(x => x.id === t.id), 'paid') + sum(parcels.filter(x => x.id === t.id), 'paid')), usd: sum(tickets.filter(x => x.id === t.id), 'usd'), costs: spent(t.id) }));
      const ferry = boats.flatMap(x => {
        const paid = cargoTrips(doc(x.id, 'shipments'), doc(x.id, 'settings'));
        return list(doc(x.id, 'trips')).filter(t => t && t.departed && String(t.date || '').startsWith(m)).map(t => ({ id: t.id, boatId: x.id, stops: [t.origin, ...list(t.destinations)], day: t.date, leaves: t.departureTime || '', income: paid[t.id] || 0, costs: spent(t.id) }));
      });
      res.json({
        ok:true, month: m, today: maldivesDay(Date.now()), total, boats: lines, office,
        trips: speed.concat(ferry).map(t => ({ ...t, left: round(t.income - t.costs) })).sort((x, y) => y.day.localeCompare(x.day) || y.leaves.localeCompare(x.leaves)),
        costs: costs.map(c => ({ id: c.id, boatId: c.boat_id, tripId: c.trip_id, day: c.day, kind: c.kind, what: c.what, amount: c.amount, by: c.made_by })),
      });
    }));
    app.put('/api/money/:boatId/costs/:costId', requireBoat('owner'), answer(async (req, res) => {
      const org = req.session.target.boat_org, id = req.params.costId, { data, error } = cleanCost(req.body), wanted = req.body && req.body.costBoat;
      if(!goodId(id)) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      const boat = wanted ? (await sql`SELECT id FROM boats WHERE id = ${String(wanted)} AND organization_id = ${org}`)[0] : null;
      if(wanted && !boat) return no(res, 400, 'Choose the boat.');
      const saved = await sql`
        INSERT INTO costs AS c (id, organization_id, boat_id, trip_id, day, kind, what, amount, made_by)
        VALUES (${id}, ${org}, ${boat ? boat.id : null}, ${boat ? data.tripId : null}, ${data.day}, ${data.kind}, ${data.what}, ${data.amount}, ${await nameOf(req.session, req.boatId)})
        ON CONFLICT (id) DO UPDATE SET boat_id = ${boat ? boat.id : null}, trip_id = ${boat ? data.tripId : null}, day = ${data.day}, kind = ${data.kind}, what = ${data.what}, amount = ${data.amount} WHERE c.organization_id = ${org} RETURNING id`;
      if(!saved.length) return no(res, 409, 'Something went wrong. Try again.');
      res.json({ ok:true });
    }));
    app.delete('/api/money/:boatId/costs/:costId', requireBoat('owner'), answer(async (req, res) => {
      await sql`DELETE FROM costs WHERE id = ${req.params.costId} AND organization_id = ${req.session.target.boat_org}`;
      res.json({ ok:true });
    }));
  }
  return { ensureSchema, addRoutes };
};
Object.assign(module.exports, { cargoMonth, cargoTrips, cleanCost });
