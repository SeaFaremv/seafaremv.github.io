// Agents: guesthouses and ticket offices that sell a company's seats to their
// guests. An agent signs in like a customer (customer-api.js) and has a
// business name in the table agents. A company adds the agent by mobile number;
// agent_links says on what terms. Whoever is added before signing up can sell
// as soon as they do.
//
// An agent who pays first sends a slip for every booking. One who pays later
// gets the ticket at once and the price goes on their account (on_account).
// What an agent pays is always the price without their commission.
const { answer, no, goodId, LEADS, createNames } = require('./api-tools');
const { mobileKeys } = require('./access');
const { maldivesDay, text, number } = require('./fleet-rules');
const { cleanAgent, round } = require('./agent-rules');

module.exports = function createAgents({ sql, auth, booking, staff, switches, notices }){
  const { requireBoat, limit, customerOf } = auth, nameOf = createNames(sql);
  const today = () => maldivesDay(Date.now());

  async function ensureSchema(){
    await sql`
      CREATE TABLE IF NOT EXISTS agents (
        mobile      TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        business    TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`
      CREATE TABLE IF NOT EXISTS agent_links (
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        mobile           TEXT NOT NULL,
        business         TEXT NOT NULL DEFAULT '',
        status           TEXT NOT NULL DEFAULT 'active',
        pay              TEXT NOT NULL DEFAULT 'first',
        owe_mvr          NUMERIC NOT NULL DEFAULT 0,
        owe_usd          NUMERIC NOT NULL DEFAULT 0,
        kind             TEXT NOT NULL DEFAULT 'pct',
        comm_mvr         NUMERIC NOT NULL DEFAULT 0,
        comm_usd         NUMERIC NOT NULL DEFAULT 0,
        seats            INTEGER NOT NULL DEFAULT 10,
        added_by         TEXT NOT NULL DEFAULT '',
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (organization_id, mobile)
      )`;
    await sql`CREATE INDEX IF NOT EXISTS agent_links_mobile_idx ON agent_links (mobile)`;
    await sql`
      CREATE TABLE IF NOT EXISTS agent_payments (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        mobile           TEXT NOT NULL,
        amount           NUMERIC NOT NULL DEFAULT 0,
        amount_usd       NUMERIC NOT NULL DEFAULT 0,
        method           TEXT NOT NULL,
        made_by          TEXT NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS agent_payments_organization_idx ON agent_payments (organization_id, mobile)`;
  }

  const showLink = l => ({ mobile: l.mobile, business: l.signed || l.business || '', name: l.name || '', signedUp: !!l.signed, status: l.status, pay: l.pay, limit: Number(l.owe_mvr), limitUsd: Number(l.owe_usd), kind: l.kind, comm: Number(l.comm_mvr), commUsd: Number(l.comm_usd), seats: l.seats });
  // What agents sold, earned and owe: one row for each company and agent.
  const sums = (organizationId, mobile) => sql`
    SELECT organization_id, mobile, sum(seats)::int AS seats, sum(earned)::float8 AS earned, sum(earned_usd)::float8 AS "earnedUsd", sum(owed)::float8 AS owed, sum(owed_usd)::float8 AS "owedUsd", sum(unpaid)::int AS unpaid FROM (
      SELECT t.organization_id, b.agent AS mobile, CASE WHEN b.status <> 'cancelled' THEN (SELECT count(*) FROM speed_passengers p WHERE p.booking_id = b.id) ELSE 0 END AS seats,
        CASE WHEN b.status <> 'cancelled' AND b.paid_at IS NOT NULL THEN b.commission ELSE 0 END AS earned, CASE WHEN b.status <> 'cancelled' AND b.paid_at IS NOT NULL THEN b.commission_usd ELSE 0 END AS earned_usd,
        CASE WHEN b.on_account THEN b.total - b.commission - b.refund ELSE 0 END AS owed, CASE WHEN b.on_account THEN b.total_usd - b.commission_usd - b.refund_usd ELSE 0 END AS owed_usd,
        CASE WHEN b.status <> 'cancelled' AND b.paid_at IS NULL THEN 1 ELSE 0 END AS unpaid
      FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE b.agent IS NOT NULL AND (${organizationId}::text IS NULL OR t.organization_id = ${organizationId}) AND (${mobile}::text IS NULL OR b.agent = ${mobile})
      UNION ALL
      SELECT organization_id, mobile, 0, 0, 0, -amount, -amount_usd, 0 FROM agent_payments WHERE (${organizationId}::text IS NULL OR organization_id = ${organizationId}) AND (${mobile}::text IS NULL OR mobile = ${mobile})
    ) x GROUP BY 1, 2`;
  const NONE = { seats: 0, earned: 0, earnedUsd: 0, owed: 0, owedUsd: 0, unpaid: 0 };
  const sumOf = (rows, organizationId, mobile) => { const s = rows.find(r => r.organization_id === organizationId && r.mobile === mobile) || NONE; return Object.fromEntries(Object.keys(NONE).map(k => [k, round(s[k])])); };
  const bookingsOf = (mobile, organizationId) => sql`
    SELECT b.code, b.name, b.from_stop, b.to_stop, b.total::float8 AS total, b.total_usd::float8 AS total_usd, b.commission::float8 AS commission, b.commission_usd::float8 AS commission_usd, b.refund::float8 AS refund, b.refund_usd::float8 AS refund_usd,
      b.status, b.paid_at, b.on_account, b.slip IS NOT NULL AS has_slip, b.trip_id, b.id, t.day, t.leaves, t.run->'stops' AS stops, n.name AS boat_name, (SELECT count(*)::int FROM speed_passengers p WHERE p.booking_id = b.id) AS seats
    FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id JOIN boats n ON n.id = t.boat_id
    WHERE b.agent = ${mobile} AND (${organizationId}::text IS NULL OR t.organization_id = ${organizationId}) ORDER BY t.day < ${today()}, CASE WHEN t.day >= ${today()} THEN t.day END, t.day DESC, t.leaves LIMIT 200`;
  const showBooking = b => ({
    id: b.id, tripId: b.trip_id, code: b.code, name: b.name, from: b.stops[b.from_stop], to: b.stops[b.to_stop], day: b.day, leaves: b.leaves, boatName: b.boat_name, seats: b.seats, status: b.status, paid: !!b.paid_at, onAccount: b.on_account, hasSlip: b.has_slip,
    due: round(b.total - b.commission - b.refund), dueUsd: round(b.total_usd - b.commission_usd - b.refund_usd), commission: b.commission, commissionUsd: b.commission_usd,
  });
  const paymentsOf = async (organizationId, mobile) => (await sql`SELECT id, amount::float8 AS amount, amount_usd::float8 AS "amountUsd", method, made_by AS by, created_at AS at FROM agent_payments WHERE organization_id = ${organizationId} AND mobile = ${mobile} ORDER BY created_at DESC LIMIT 100`);

  function addRoutes(app){
    /* ---------------- The agent's own side ---------------- */
    const at = '/api/agent';
    const signedIn = answer(async (req, res, next) => {
      req.mobile = await customerOf(req);
      if(!req.mobile) return res.status(401).json({ ok:false, signedOut:true, error: 'Sign in again.' });
      next();
    });
    const isAgent = answer(async (req, res, next) => {
      [req.agent] = await sql`SELECT * FROM agents WHERE mobile = ${req.mobile}`;
      if(req.agent) next(); else no(res, 403, 'Write the name of your business first.');
    });
    const own = [signedIn, isAgent], often = limit('agent', 600, 10);
    app.get(`${at}/me`, often, signedIn, answer(async (req, res) => {
      const [[me], links, all, set] = await Promise.all([
        sql`SELECT * FROM agents WHERE mobile = ${req.mobile}`,
        sql`SELECT l.*, o.boat_name AS company, o.contact_number FROM agent_links l JOIN organizations o ON o.id = l.organization_id WHERE l.mobile = ${req.mobile} AND l.status <> 'gone' AND o.status = 'active' ORDER BY company`,
        sums(null, req.mobile), switches.all(),
      ]);
      res.json({ ok:true, mobile: req.mobile, today: today(), open: set.agentTickets, agent: me ? { name: me.name, business: me.business } : null,
        companies: links.map(l => ({ id: l.organization_id, company: l.company, contact: l.contact_number, ...showLink(l), ...sumOf(all, l.organization_id, l.mobile), maxSeats: l.seats })) });
    }));
    app.put(`${at}/me`, limit('agent-me', 30, 60), signedIn, answer(async (req, res) => {
      const business = text(req.body && req.body.business, 80);
      if(!business) return no(res, 400, 'Enter the name of your guesthouse or agency.');
      const [c] = await sql`SELECT name FROM customers WHERE mobile = ${req.mobile}`, [other] = c ? [] : await staff.accounts(req.mobile), name = (c || other || {}).name || business;
      await sql`INSERT INTO agents (mobile, name, business) VALUES (${req.mobile}, ${name}, ${business}) ON CONFLICT (mobile) DO UPDATE SET name = EXCLUDED.name, business = EXCLUDED.business`;
      res.json({ ok:true });
    }));

    // The trips of the companies that added this agent.
    const tripsFor = mobile => async date => {
      await booking.forAgents.keepFilled(null);
      return sql`
        SELECT t.*, b.name AS boat_name, b.seats, EXISTS (SELECT 1 FROM speed_seats x WHERE x.trip_id = t.id) AS sold
        FROM agent_links l JOIN organizations o ON o.id = l.organization_id JOIN speed_trips t ON t.organization_id = o.id JOIN boats b ON b.id = t.boat_id
        WHERE l.mobile = ${mobile} AND l.status = 'active' AND o.status = 'active' AND b.status = 'active' AND b.seats IS NOT NULL
          AND t.status = 'open' AND t.step = 0 AND t.day >= ${today()} AND (${date}::text IS NULL OR t.day = ${date}) ORDER BY t.day, t.leaves LIMIT 3000`;
    };
    // The trip and the terms, or null after answering.
    async function sellable(req, res){
      const t = await booking.forAgents.tripRow(req.params.tripId);
      const [l] = t ? await sql`SELECT * FROM agent_links WHERE organization_id = ${t.organization_id} AND mobile = ${req.mobile} AND status = 'active'` : [];
      if(l && t.org_status === 'active' && t.boat_status === 'active') return { t, link: { ...showLink(l), organizationId: t.organization_id, business: req.agent.business } };
      no(res, 404, 'This trip is no longer here.');
      return null;
    }
    app.get(`${at}/stops`, often, ...own, answer(async (req, res) => {
      if(!(await switches.all()).agentTickets) return res.json({ ok:true, closed: true, stops: [], today: today() });
      res.json({ ok:true, stops: booking.forAgents.stopNames(await tripsFor(req.mobile)(null)), today: today() });
    }));
    app.get(`${at}/trips`, often, ...own, answer((req, res) => booking.forAgents.findTrips(req, res, tripsFor(req.mobile))));
    app.get(`${at}/trips/:tripId`, often, ...own, answer(async (req, res) => {
      const x = await sellable(req, res);
      if(x) await booking.forAgents.showSeats(req, res, x.t, x.link);
    }));
    app.post(`${at}/trips/:tripId/bookings`, limit('agent-book', 200, 60), ...own, answer(async (req, res) => {
      const x = await sellable(req, res);
      if(!x) return;
      const body = { ...req.body, mobile: (req.body && req.body.mobile) || req.mobile }; // a guest without a number
      await booking.forAgents.sellRequest(res, x.t, body, false, { by: req.agent.business, agent: x.link });
    }));
    app.get(`${at}/bookings`, often, ...own, answer(async (req, res) => {
      await booking.forAgents.releaseAll();
      res.json({ ok:true, today: today(), bookings: (await bookingsOf(req.mobile, null)).map(showBooking) });
    }));
    app.get(`${at}/companies/:organizationId`, often, ...own, answer(async (req, res) => {
      const org = req.params.organizationId, [l] = await sql`SELECT l.*, o.boat_name AS company, o.contact_number FROM agent_links l JOIN organizations o ON o.id = l.organization_id WHERE l.organization_id = ${org} AND l.mobile = ${req.mobile} AND l.status <> 'gone'`;
      if(!l) return no(res, 404, 'This is no longer here.');
      const [all, payments, bookings, bank] = await Promise.all([sums(org, req.mobile), paymentsOf(org, req.mobile), bookingsOf(req.mobile, org), booking.forAgents.bankOf(org)]);
      res.json({ ok:true, company: l.company, contact: l.contact_number, link: showLink(l), sums: sumOf(all, org, req.mobile), bank, payments: payments.map(({ by, ...p }) => p), bookings: bookings.map(showBooking) });
    }));

    /* ---------------- The company's side: the owner and managers ---------------- */
    const base = '/api/agents/:boatId', leads = requireBoat(...LEADS), orgOf = req => req.session.target.boat_org;
    const numberOf = v => { const m = mobileKeys(typeof v === 'string' ? v.slice(0, 40) : ''); return m.length === 1 && /^[79]\d{6}$/.test(m[0]) ? m[0] : null; };
    const linkRow = async (org, mobile) => (await sql`SELECT l.*, a.business AS signed, a.name FROM agent_links l LEFT JOIN agents a ON a.mobile = l.mobile WHERE l.organization_id = ${org} AND l.mobile = ${mobile}`)[0];
    app.get(base, leads, answer(async (req, res) => {
      const org = orgOf(req);
      const [links, all, set] = await Promise.all([sql`SELECT l.*, a.business AS signed, a.name FROM agent_links l LEFT JOIN agents a ON a.mobile = l.mobile WHERE l.organization_id = ${org} ORDER BY l.created_at`, sums(org, null), switches.all()]);
      // Somebody taken off stays in sight while there is money between them.
      res.json({ ok:true, open: set.agentTickets, agents: links.map(l => ({ ...showLink(l), maxSeats: l.seats, ...sumOf(all, org, l.mobile) })).filter(a => a.status !== 'gone' || a.owed || a.owedUsd) });
    }));
    // Who a number belongs to, before adding it: only for those who signed up as an agent.
    app.get(`${base}/who/:mobile`, limit('agent-who', 60, 60), leads, answer(async (req, res) => {
      const mobile = numberOf(req.params.mobile);
      if(!mobile) return no(res, 400, 'Check the mobile number.');
      const [a] = await sql`SELECT name, business FROM agents WHERE mobile = ${mobile}`, l = await linkRow(orgOf(req), mobile);
      res.json({ ok:true, mobile, agent: a || null, added: !!l && l.status !== 'gone' });
    }));
    app.get(`${base}/:mobile`, leads, answer(async (req, res) => {
      const org = orgOf(req), mobile = numberOf(req.params.mobile), l = mobile && await linkRow(org, mobile);
      if(!l) return no(res, 404, 'This is no longer here.');
      await booking.forAgents.releaseAll();
      const [all, payments, bookings] = await Promise.all([sums(org, mobile), paymentsOf(org, mobile), bookingsOf(mobile, org)]);
      res.json({ ok:true, agent: showLink(l), sums: sumOf(all, org, mobile), payments, bookings: bookings.map(showBooking) });
    }));
    // Adds an agent, or changes the terms. Bookings already made keep theirs.
    app.put(`${base}/:mobile`, limit('agent-add', 100, 60), leads, answer(async (req, res) => {
      const org = orgOf(req), mobile = numberOf(req.params.mobile), { data: d, error } = cleanAgent(req.body);
      if(!mobile) return no(res, 400, 'Check the mobile number.');
      if(error) return no(res, 400, error);
      const was = await linkRow(org, mobile);
      if(!d.business && !(was && (was.signed || was.business)) && !(await sql`SELECT 1 FROM agents WHERE mobile = ${mobile}`).length) return no(res, 400, 'Enter the name of the guesthouse or agency.');
      await sql`
        INSERT INTO agent_links AS l (organization_id, mobile, business, pay, owe_mvr, owe_usd, kind, comm_mvr, comm_usd, seats, added_by)
        VALUES (${org}, ${mobile}, ${d.business}, ${d.pay}, ${d.limit}, ${d.limitUsd}, ${d.kind}, ${d.comm}, ${d.commUsd}, ${d.seats}, ${await nameOf(req.session, req.boatId)})
        ON CONFLICT (organization_id, mobile) DO UPDATE SET business = COALESCE(NULLIF(${d.business}, ''), l.business), pay = ${d.pay}, owe_mvr = ${d.limit}, owe_usd = ${d.limitUsd}, kind = ${d.kind}, comm_mvr = ${d.comm}, comm_usd = ${d.commUsd}, seats = ${d.seats}, status = CASE WHEN l.status = 'gone' THEN 'active' ELSE l.status END`;
      if(!was || was.status === 'gone') notices.agentAdded(org, mobile);
      res.json({ ok:true, mobile });
    }));
    app.post(`${base}/:mobile/status`, leads, answer(async (req, res) => {
      const status = req.body && req.body.status, mobile = numberOf(req.params.mobile);
      if(!['active', 'paused', 'gone'].includes(status) || !mobile) return no(res, 400, 'Something went wrong. Try again.');
      const done = await sql`UPDATE agent_links SET status = ${status} WHERE organization_id = ${orgOf(req)} AND mobile = ${mobile} RETURNING mobile`;
      if(!done.length) return no(res, 404, 'This is no longer here.');
      res.json({ ok:true });
    }));
    // Money the agent gave to settle the account.
    app.post(`${base}/:mobile/payments`, leads, answer(async (req, res) => {
      const org = orgOf(req), mobile = numberOf(req.params.mobile), b = req.body || {}, amount = number(b.amount, 10000000, 2), usd = number(b.amountUsd, 1000000, 2);
      if(!goodId(b.id) || !['cash', 'transfer'].includes(b.method)) return no(res, 400, 'Something went wrong. Try again.');
      if(Number.isNaN(amount) || Number.isNaN(usd)) return no(res, 400, 'Check the numbers.');
      if(!amount && !usd) return no(res, 400, 'Enter the amount.');
      if(!mobile || !(await linkRow(org, mobile))) return no(res, 404, 'This is no longer here.');
      await sql`INSERT INTO agent_payments (id, organization_id, mobile, amount, amount_usd, method, made_by) VALUES (${b.id}, ${org}, ${mobile}, ${amount || 0}, ${usd || 0}, ${b.method}, ${await nameOf(req.session, req.boatId)}) ON CONFLICT (id) DO NOTHING`;
      res.json({ ok:true });
    }));
    app.delete(`${base}/:mobile/payments/:paymentId`, leads, answer(async (req, res) => {
      await sql`DELETE FROM agent_payments WHERE id = ${req.params.paymentId} AND organization_id = ${orgOf(req)} AND mobile = ${numberOf(req.params.mobile)}`;
      res.json({ ok:true });
    }));
  }
  return { ensureSchema, addRoutes };
};
