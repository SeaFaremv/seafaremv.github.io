// Agents: guesthouses and ticket offices that sell a company's seats to their
// guests. An agent signs in like a customer (customer-api.js) and has a
// business name in the table agents. A company adds the agent by mobile number;
// agent_links says on what terms. Whoever is added before signing up can sell
// as soon as they do.
//
// An agent who pays first sends a slip for every booking. One who pays later
// gets the ticket at once and the price goes on their account (on_account).
// What an agent pays is always the price without their commission. Money that
// goes back for a paid booking comes off the account, so a company can owe an
// agent too. Either side settles by bank transfer with a slip; what the company
// pays out is a payment below zero.
const { answer, no, goodId, photoOf, LEADS, createNames } = require('./api-tools');
const { mobileKeys } = require('./access');
const { maldivesDay, text, number } = require('./fleet-rules');
const { sameStop } = require('./booking-rules');
const { cleanAgent, reaches, priced, cleanBank, openTickets, TYPES, round } = require('./agent-rules'), { dueNow } = require('./hire-rules');

module.exports = function createAgents({ sql, auth, encryptField, decryptField, booking, staff, switches, notices }){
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
    await sql`ALTER TABLE agents ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'guesthouse', ADD COLUMN IF NOT EXISTS bank_name TEXT, ADD COLUMN IF NOT EXISTS bank_number TEXT, ADD COLUMN IF NOT EXISTS bank_usd TEXT`;
    // boats: the speedboats they may sell for; nothing there is the whole fleet.
    await sql`ALTER TABLE agent_links ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'guesthouse', ADD COLUMN IF NOT EXISTS boats JSONB, ADD COLUMN IF NOT EXISTS comm_on BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS reach TEXT NOT NULL DEFAULT 'all', ADD COLUMN IF NOT EXISTS islands JSONB NOT NULL DEFAULT '[]', ADD COLUMN IF NOT EXISTS locals BOOLEAN NOT NULL DEFAULT true`;
    // collect: a guest may pay to the agent's bank account with the link of the booking.
    await sql`ALTER TABLE agent_links ADD COLUMN IF NOT EXISTS collect BOOLEAN NOT NULL DEFAULT false`;
    // status: ok, wait (the agent's slip is not looked at yet) or no (not accepted).
    await sql`ALTER TABLE agent_payments ADD COLUMN IF NOT EXISTS slip TEXT, ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ok'`;
    // What an agent owes a company is the sum of these lines; below zero the company owes.
    await sql`
      CREATE OR REPLACE VIEW agent_lines AS
        SELECT t.organization_id, b.agent AS mobile, CASE WHEN b.on_account THEN b.total - b.commission - b.refund ELSE -b.refund END AS mvr, CASE WHEN b.on_account THEN b.total_usd - b.commission_usd - b.refund_usd ELSE -b.refund_usd END AS usd
        FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE b.agent IS NOT NULL
        UNION ALL SELECT organization_id, mobile, -amount, -amount_usd FROM agent_payments WHERE status = 'ok'`;
  }

  const showLink = l => ({ mobile: l.mobile, business: l.signed || l.business || '', name: l.name || '', signedUp: !!l.signed, type: l.signed_type || l.type, boats: l.boats, reach: l.reach, islands: l.islands, locals: l.locals, collect: l.collect, status: l.status, pay: l.pay, limit: Number(l.owe_mvr), limitUsd: Number(l.owe_usd), commOn: l.comm_on, kind: l.kind, comm: Number(l.comm_mvr), commUsd: Number(l.comm_usd), seats: l.seats });
  const bankFor = a => ({ name: decryptField(a.bank_name, `agent:${a.mobile}`) || '', number: decryptField(a.bank_number, `agent:${a.mobile}`) || '', usd: decryptField(a.bank_usd, `agent:${a.mobile}`) || '' });
  // Every island the speedboats of a company go to, once.
  const islandsOf = async org => (await sql`SELECT data->'stops' AS stops FROM speed_routes WHERE organization_id = ${org} AND NOT gone ORDER BY created_at`)
    .flatMap(r => r.stops).filter((s, i, all) => all.findIndex(x => sameStop(x, s)) === i).sort((a, b) => a.localeCompare(b));
  const speedboats = org => sql`SELECT id, name FROM boats WHERE organization_id = ${org} AND kind = 'speedboat' ORDER BY created_at`;
  // What agents sold, earned and owe: one row for each company and agent.
  const sums = (organizationId, mobile) => sql`
    SELECT organization_id, mobile, sum(seats)::int AS seats, sum(earned)::float8 AS earned, sum(earned_usd)::float8 AS "earnedUsd", sum(owed)::float8 AS owed, sum(owed_usd)::float8 AS "owedUsd", sum(unpaid)::int AS unpaid FROM (
      SELECT t.organization_id, b.agent AS mobile, CASE WHEN b.status <> 'cancelled' THEN (SELECT count(*) FROM speed_passengers p WHERE p.booking_id = b.id) ELSE 0 END AS seats,
        CASE WHEN b.status <> 'cancelled' AND b.paid_at IS NOT NULL THEN b.commission ELSE 0 END AS earned, CASE WHEN b.status <> 'cancelled' AND b.paid_at IS NOT NULL THEN b.commission_usd ELSE 0 END AS earned_usd,
        0 AS owed, 0 AS owed_usd,
        CASE WHEN b.status <> 'cancelled' AND b.paid_at IS NULL THEN 1 ELSE 0 END AS unpaid
      FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE b.agent IS NOT NULL AND (${organizationId}::text IS NULL OR t.organization_id = ${organizationId}) AND (${mobile}::text IS NULL OR b.agent = ${mobile})
      UNION ALL
      SELECT organization_id, mobile, 0, 0, 0, mvr, usd, 0 FROM agent_lines WHERE (${organizationId}::text IS NULL OR organization_id = ${organizationId}) AND (${mobile}::text IS NULL OR mobile = ${mobile})
    ) x GROUP BY 1, 2`;
  const NONE = { seats: 0, earned: 0, earnedUsd: 0, owed: 0, owedUsd: 0, unpaid: 0 };
  const sumOf = (rows, organizationId, mobile) => { const s = rows.find(r => r.organization_id === organizationId && r.mobile === mobile) || NONE; return Object.fromEntries(Object.keys(NONE).map(k => [k, round(s[k])])); };
  const bookingsOf = (mobile, organizationId) => sql`
    SELECT b.code, b.name, b.from_stop, b.to_stop, b.total::float8 AS total, b.total_usd::float8 AS total_usd, b.commission::float8 AS commission, b.commission_usd::float8 AS commission_usd, b.refund::float8 AS refund, b.refund_usd::float8 AS refund_usd,
      b.status, b.paid_at, b.on_account, b.slip IS NOT NULL AS has_slip, b.collect, b.hire, b.deposit::float8 AS deposit, b.deposit_usd::float8 AS deposit_usd, b.got_at, b.guest_slip IS NOT NULL AS guest_slip, b.guest_paid_at, b.trip_id, b.id, t.day, t.leaves, t.run->'stops' AS stops, n.name AS boat_name, (SELECT count(*)::int FROM speed_passengers p WHERE p.booking_id = b.id) AS seats
    FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id JOIN boats n ON n.id = t.boat_id
    WHERE b.agent = ${mobile} AND (${organizationId}::text IS NULL OR t.organization_id = ${organizationId}) ORDER BY t.day < ${today()}, CASE WHEN t.day >= ${today()} THEN t.day END, t.day DESC, t.leaves LIMIT 200`;
  const showBooking = b => ({
    id: b.id, tripId: b.trip_id, code: b.code, name: b.name, from: b.stops[b.from_stop], to: b.hire ? b.hire.to : b.stops[b.to_stop], ...(b.hire && { hire: { back: b.hire.back, guests: b.hire.guests, got: !!b.got_at, now: (x => x.mvr + x.usd)(dueNow(b)), usd: b.hire.usd } }), day: b.day, leaves: b.leaves, boatName: b.boat_name, seats: b.seats, status: b.status, paid: !!b.paid_at, onAccount: b.on_account, hasSlip: b.has_slip, collect: b.collect, guestSlip: b.guest_slip, guestPaid: !!b.guest_paid_at,
    due: round(b.total - b.commission - b.refund), dueUsd: round(b.total_usd - b.commission_usd - b.refund_usd), commission: b.commission, commissionUsd: b.commission_usd,
  });
  const paymentsOf = (organizationId, mobile) => sql`SELECT id, amount::float8 AS amount, amount_usd::float8 AS "amountUsd", method, status, slip IS NOT NULL AS "hasSlip", made_by AS by, created_at AS at FROM agent_payments WHERE organization_id = ${organizationId} AND mobile = ${mobile} ORDER BY created_at DESC LIMIT 100`;
  // The tickets an agent has not paid for yet, newest first, with the guests on each.
  async function openOf(organizationId, mobile, owed){
    if(!(owed.owed > 0 || owed.owedUsd > 0)) return [];
    const rows = await sql`
      SELECT b.id, b.trip_id AS "tripId", b.code, b.name, b.from_stop, b.to_stop, b.status, (b.total - b.commission - b.refund)::float8 AS due, (b.total_usd - b.commission_usd - b.refund_usd)::float8 AS "dueUsd",
        t.day, t.leaves, t.run->'stops' AS stops, n.name AS "boatName", (SELECT count(*)::int FROM speed_passengers p WHERE p.booking_id = b.id) AS seats
      FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id JOIN boats n ON n.id = t.boat_id
      WHERE b.agent = ${mobile} AND b.on_account AND t.organization_id = ${organizationId} AND (b.total - b.commission > b.refund OR b.total_usd - b.commission_usd > b.refund_usd) ORDER BY b.created_at DESC, b.id LIMIT 1000`;
    return openTickets(rows, owed).map(({ stops, from_stop, to_stop, ...b }) => ({ ...b, from: stops[from_stop], to: stops[to_stop] }));
  }
  const countsOf = list => ({ tickets: list.length, guests: list.reduce((n, b) => n + b.seats, 0) });

  // A bank transfer for all that is owed in one currency, with its slip. The
  // amount is looked at inside, one at a time, so that nothing is paid twice.
  // `out`: the company pays the agent. False when something changed meanwhile.
  async function transfer({ id, org, mobile, usd, amount, photo, by, out }){
    const sign = out ? -1 : 1, slip = encryptField(photo, id);
    await sql.transaction([
      sql`SELECT pg_advisory_xact_lock(hashtext(${`agent:${org}:${mobile}`}))`,
      sql`
        INSERT INTO agent_payments (id, organization_id, mobile, amount, amount_usd, method, made_by, slip, status)
        SELECT ${id}, ${org}, ${mobile}, ${usd ? 0 : sign * amount}::numeric, ${usd ? sign * amount : 0}::numeric, 'transfer', ${by}, ${slip}, ${out ? 'ok' : 'wait'}
        WHERE (SELECT COALESCE(sum(CASE WHEN ${!!usd}::boolean THEN usd ELSE mvr END), 0) FROM agent_lines WHERE organization_id = ${org} AND mobile = ${mobile}) = ${sign * amount}::numeric
          AND NOT EXISTS (SELECT 1 FROM agent_payments WHERE organization_id = ${org} AND mobile = ${mobile} AND status = 'wait' AND (amount_usd <> 0) = ${!!usd}::boolean)
        ON CONFLICT (id) DO NOTHING`,
    ]);
    return (await sql`SELECT 1 FROM agent_payments WHERE id = ${id} AND organization_id = ${org} AND mobile = ${mobile}`).length > 0;
  }
  // What was sent for a transfer, or null after answering.
  function transferOf(req, res){
    const b = req.body || {}, amount = number(b.amount, 10000000, 2), photo = photoOf(b.photo);
    if(!goodId(b.id) || !amount) no(res, 400, 'Something went wrong. Try again.');
    else if(!photo) no(res, 400, 'That photo can\u2019t be used. Try another one.');
    else return { id: b.id, amount, photo, usd: b.usd === true };
    return null;
  }
  const MOVED = 'The amount changed just now. Look at it again.';
  const slipOf = async (res, org, mobile, id) => {
    const [p] = await sql`SELECT id, slip FROM agent_payments WHERE id = ${id} AND organization_id = ${org} AND mobile = ${mobile}`;
    if(!p || !p.slip) return no(res, 404, 'There is no photo.');
    res.json({ ok:true, photo: decryptField(p.slip, p.id) });
  };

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
    const { hires } = booking.forAgents;
    app.get(`${at}/me`, often, signedIn, answer(async (req, res) => {
      const [[me], links, all, set] = await Promise.all([
        sql`SELECT * FROM agents WHERE mobile = ${req.mobile}`,
        sql`SELECT l.*, o.boat_name AS company, o.contact_number FROM agent_links l JOIN organizations o ON o.id = l.organization_id WHERE l.mobile = ${req.mobile} AND o.status = 'active' ORDER BY company`,
        sums(null, req.mobile), switches.all(),
      ]);
      res.json({ ok:true, mobile: req.mobile, today: today(), open: set.agentTickets, hire: set.agentTickets && await hires.any({ agent: req.mobile }), agent: me ? { name: me.name, business: me.business, type: me.type, bank: bankFor(me) } : null,
        companies: links.map(l => ({ id: l.organization_id, company: l.company, contact: l.contact_number, ...showLink(l), ...sumOf(all, l.organization_id, l.mobile), maxSeats: l.seats })).filter(c => c.status !== 'gone' || c.owed || c.owedUsd) });
    }));
    app.put(`${at}/me`, limit('agent-me', 30, 60), signedIn, answer(async (req, res) => {
      const business = text(req.body && req.body.business, 80);
      if(!business) return no(res, 400, 'Enter the name of your guesthouse or agency.');
      const { data: bank, error } = cleanBank(req.body.bank), type = req.body.type || 'guesthouse', lock = x => x ? encryptField(x, `agent:${req.mobile}`) : null;
      if(!TYPES.includes(type)) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      const [c] = await sql`SELECT name FROM customers WHERE mobile = ${req.mobile}`, [other] = c ? [] : await staff.accounts(req.mobile), name = (c || other || {}).name || business;
      await sql`INSERT INTO agents (mobile, name, business, type, bank_name, bank_number, bank_usd) VALUES (${req.mobile}, ${name}, ${business}, ${type}, ${lock(bank.name)}, ${lock(bank.number)}, ${lock(bank.usd)})
        ON CONFLICT (mobile) DO UPDATE SET name = EXCLUDED.name, business = EXCLUDED.business, type = EXCLUDED.type, bank_name = EXCLUDED.bank_name, bank_number = EXCLUDED.bank_number, bank_usd = EXCLUDED.bank_usd`;
      res.json({ ok:true });
    }));

    // The trips of the companies that added this agent.
    const tripsFor = mobile => async date => {
      await booking.forAgents.keepFilled(null);
      const rows = await sql`
        SELECT t.*, l.reach, l.islands, l.locals, b.name AS boat_name, b.seats, b.reserved AS boat_reserved, EXISTS (SELECT 1 FROM speed_seats x WHERE x.trip_id = t.id) AS sold
        FROM agent_links l JOIN organizations o ON o.id = l.organization_id JOIN speed_trips t ON t.organization_id = o.id JOIN boats b ON b.id = t.boat_id
        WHERE l.mobile = ${mobile} AND l.status = 'active' AND o.status = 'active' AND b.status = 'active' AND b.seats IS NOT NULL AND (l.boats IS NULL OR l.boats @> to_jsonb(t.boat_id))
          AND t.hire IS NULL AND t.status = 'open' AND t.step = 0 AND t.day >= ${today()} AND (${date}::text IS NULL OR t.day = ${date}) ORDER BY t.day, t.leaves LIMIT 3000`;
      return rows.filter(t => reaches(t, t.run.stops) && priced(t, t.run.fares));
    };
    // The trip and the terms, or null after answering. `v`: { from, to }.
    async function sellable(req, res, v){
      const t = await booking.forAgents.tripRow(req.params.tripId);
      const [l] = t ? await sql`SELECT * FROM agent_links WHERE organization_id = ${t.organization_id} AND mobile = ${req.mobile} AND status = 'active'` : [];
      if(l && !t.hire && (!l.boats || l.boats.includes(t.boat_id)) && t.org_status === 'active' && t.boat_status === 'active' && reaches(l, t.run.stops, Number(v.from), Number(v.to)) && priced(l, t.run.fares, Number(v.from), Number(v.to))) return { t, link: { ...showLink(l), hasBank: !!(req.agent.bank_number || req.agent.bank_usd), organizationId: t.organization_id, business: req.agent.business } };
      no(res, 404, 'This trip is no longer here.');
      return null;
    }
    app.get(`${at}/stops`, often, ...own, answer(async (req, res) => {
      if(!(await switches.all()).agentTickets) return res.json({ ok:true, closed: true, stops: [], today: today() });
      res.json({ ok:true, stops: booking.forAgents.stopNames(await tripsFor(req.mobile)(null)), today: today() });
    }));
    app.get(`${at}/trips`, often, ...own, answer((req, res) => booking.forAgents.findTrips(req, res, tripsFor(req.mobile), (t, from, to) => reaches(t, t.run.stops, from, to) && priced(t, t.run.fares, from, to))));
    app.get(`${at}/trips/:tripId`, often, ...own, answer(async (req, res) => {
      const x = await sellable(req, res, req.query);
      if(x) await booking.forAgents.showSeats(req, res, x.t, x.link);
    }));
    app.post(`${at}/trips/:tripId/bookings`, limit('agent-book', 200, 60), ...own, answer(async (req, res) => {
      const x = await sellable(req, res, req.body || {});
      if(!x) return;
      const body = { ...req.body, mobile: (req.body && req.body.mobile) || req.mobile }; // a guest without a number
      await booking.forAgents.sellRequest(res, x.t, body, false, { by: req.agent.business, agent: x.link });
    }));
    /* A whole boat: the price is the boat's, never the agent's */
    const asAgent = req => ({ mobile: req.mobile, business: req.agent.business });
    app.get(`${at}/hire`, often, ...own, answer(async (req, res) => (await switches.all()).agentTickets ? hires.about(res, { agent: req.mobile }) : res.json({ ok:true, open: false, stops: [], today: today() })));
    app.get(`${at}/hire/boats`, often, ...own, answer((req, res) => hires.findBoats(req, res, req.mobile)));
    app.post(`${at}/hire`, limit('agent-book', 200, 60), ...own, answer((req, res) => hires.request(req, res, asAgent(req))));
    app.get(`${at}/bookings`, often, ...own, answer(async (req, res) => {
      await booking.forAgents.releaseAll();
      res.json({ ok:true, today: today(), bookings: (await bookingsOf(req.mobile, null)).map(showBooking), hires: (await hires.waitingOf(req.mobile)).filter(h => h.agent) });
    }));
    // What a guest sent to the agent's own account: only the agent looks at it.
    app.get(`${at}/bookings/:code/slip`, often, ...own, answer(async (req, res) => {
      const b = await booking.forAgents.guestBooking(req.mobile, req.params.code);
      if(!b || !b.guest_slip) return no(res, 404, 'There is no photo.');
      res.json({ ok:true, photo: decryptField(b.guest_slip, b.id) });
    }));
    app.post(`${at}/bookings/:code/got`, limit('agent-got', 200, 60), ...own, answer((req, res) => booking.forAgents.guestPaid(res, req.mobile, req.params.code, req.agent.business)));
    app.post(`${at}/bookings/:code/refuse`, limit('agent-got', 200, 60), ...own, answer((req, res) => booking.forAgents.guestRefused(res, req.mobile, req.params.code)));
    app.get(`${at}/companies/:organizationId`, often, ...own, answer(async (req, res) => {
      const org = req.params.organizationId, [l] = await sql`SELECT l.*, o.boat_name AS company, o.contact_number FROM agent_links l JOIN organizations o ON o.id = l.organization_id WHERE l.organization_id = ${org} AND l.mobile = ${req.mobile}`;
      if(!l) return no(res, 404, 'This is no longer here.');
      const [all, payments, bookings, bank, boats] = await Promise.all([sums(org, req.mobile), paymentsOf(org, req.mobile), bookingsOf(req.mobile, org), booking.forAgents.bankOf(org), speedboats(org)]);
      const sum = sumOf(all, org, req.mobile);
      res.json({ ok:true, id: org, company: l.company, contact: l.contact_number, link: showLink(l), boats: boats.filter(b => l.boats && l.boats.includes(b.id)).map(b => b.name), sums: sum, open: await openOf(org, req.mobile, sum), bank, payments: payments.map(({ by, ...p }) => p), bookings: bookings.map(showBooking) });
    }));
    // The agent paid all they owe in one currency; the company looks at the slip.
    app.post(`${at}/companies/:organizationId/payments`, limit('agent-pay', 20, 60), ...own, answer(async (req, res) => {
      const org = req.params.organizationId, v = transferOf(req, res);
      if(!v) return;
      if(!(await sql`SELECT 1 FROM agent_links WHERE organization_id = ${org} AND mobile = ${req.mobile}`).length) return no(res, 404, 'This is no longer here.');
      if(!(await transfer({ ...v, org, mobile: req.mobile, by: req.agent.business }))) return no(res, 409, MOVED);
      const [boat] = await speedboats(org);
      if(boat) notices.agentSlip(org, boat.id, req.agent.business, v.usd ? 0 : v.amount, v.usd ? v.amount : 0);
      res.json({ ok:true });
    }));
    app.get(`${at}/companies/:organizationId/payments/:paymentId/slip`, often, ...own, answer((req, res) => slipOf(res, req.params.organizationId, req.mobile, req.params.paymentId)));

    /* ---------------- The company's side: the owner and managers ---------------- */
    const base = '/api/agents/:boatId', leads = requireBoat(...LEADS), orgOf = req => req.session.target.boat_org;
    const numberOf = v => { const m = mobileKeys(typeof v === 'string' ? v.slice(0, 40) : ''); return m.length === 1 && /^[79]\d{6}$/.test(m[0]) ? m[0] : null; };
    const linkRow = async (org, mobile) => (await sql`SELECT l.*, a.business AS signed, a.type AS signed_type, a.name FROM agent_links l LEFT JOIN agents a ON a.mobile = l.mobile WHERE l.organization_id = ${org} AND l.mobile = ${mobile}`)[0];
    app.get(base, leads, answer(async (req, res) => {
      const org = orgOf(req);
      const [links, all, set, boats, waits] = await Promise.all([sql`SELECT l.*, a.business AS signed, a.type AS signed_type, a.name FROM agent_links l LEFT JOIN agents a ON a.mobile = l.mobile WHERE l.organization_id = ${org} ORDER BY l.created_at`, sums(org, null), switches.all(), speedboats(org), sql`SELECT mobile FROM agent_payments WHERE organization_id = ${org} AND status = 'wait'`]);
      const agents = links.map(l => ({ ...showLink(l), maxSeats: l.seats, ...sumOf(all, org, l.mobile), toCheck: waits.some(w => w.mobile === l.mobile) })).filter(a => a.status !== 'gone' || a.owed || a.owedUsd);
      for(const a of agents) a.open = countsOf(await openOf(org, a.mobile, a));
      // Somebody taken off stays in sight while there is money between them.
      res.json({ ok:true, open: set.agentTickets, boats, agents });
    }));
    // Who a number belongs to, before adding it: only for those who signed up as an agent.
    app.get(`${base}/who/:mobile`, limit('agent-who', 60, 60), leads, answer(async (req, res) => {
      const mobile = numberOf(req.params.mobile);
      if(!mobile) return no(res, 400, 'Check the mobile number.');
      const [a] = await sql`SELECT name, business, type FROM agents WHERE mobile = ${mobile}`, l = await linkRow(orgOf(req), mobile);
      res.json({ ok:true, mobile, agent: a || null, added: !!l && l.status !== 'gone', boats: await speedboats(orgOf(req)), islands: await islandsOf(orgOf(req)) });
    }));
    app.get(`${base}/:mobile`, leads, answer(async (req, res) => {
      const org = orgOf(req), mobile = numberOf(req.params.mobile), l = mobile && await linkRow(org, mobile);
      if(!l) return no(res, 404, 'This is no longer here.');
      await booking.forAgents.releaseAll();
      const [all, payments, bookings, boats, [a]] = await Promise.all([sums(org, mobile), paymentsOf(org, mobile), bookingsOf(mobile, org), speedboats(org), sql`SELECT * FROM agents WHERE mobile = ${mobile}`]);
      const sum = sumOf(all, org, mobile);
      res.json({ ok:true, agent: showLink(l), boats, islands: await islandsOf(org), bank: a ? bankFor(a) : {}, sums: sum, open: await openOf(org, mobile, sum), payments, bookings: bookings.map(showBooking) });
    }));
    // Adds an agent, or changes the terms. Bookings already made keep theirs.
    app.put(`${base}/:mobile`, limit('agent-add', 100, 60), leads, answer(async (req, res) => {
      const org = orgOf(req), mobile = numberOf(req.params.mobile), { data: d, error } = cleanAgent(req.body, (await speedboats(org)).map(b => b.id)), boats = d && d.boats ? JSON.stringify(d.boats) : null;
      if(!mobile) return no(res, 400, 'Check the mobile number.');
      if(error) return no(res, 400, error);
      const was = await linkRow(org, mobile);
      if(!d.business && !(was && (was.signed || was.business)) && !(await sql`SELECT 1 FROM agents WHERE mobile = ${mobile}`).length) return no(res, 400, 'Enter the name of the guesthouse or agency.');
      await sql`
        INSERT INTO agent_links AS l (organization_id, mobile, business, pay, owe_mvr, owe_usd, kind, comm_mvr, comm_usd, seats, added_by, type, boats, comm_on, reach, islands, locals, collect)
        VALUES (${org}, ${mobile}, ${d.business}, ${d.pay}, ${d.limit}, ${d.limitUsd}, ${d.kind}, ${d.comm}, ${d.commUsd}, ${d.seats}, ${await nameOf(req.session, req.boatId)}, ${d.type}, ${boats}::jsonb, ${d.commOn}::boolean, ${d.reach}, ${JSON.stringify(d.islands)}::jsonb, ${d.locals}::boolean, COALESCE(${d.collect}::boolean, false))
        ON CONFLICT (organization_id, mobile) DO UPDATE SET business = COALESCE(NULLIF(${d.business}, ''), l.business), pay = ${d.pay}, owe_mvr = ${d.limit}, owe_usd = ${d.limitUsd}, kind = ${d.kind}, comm_mvr = ${d.comm}, comm_usd = ${d.commUsd}, seats = ${d.seats}, type = ${d.type}, boats = ${boats}::jsonb, comm_on = ${d.commOn}::boolean, reach = ${d.reach}, islands = ${JSON.stringify(d.islands)}::jsonb, locals = ${d.locals}::boolean, collect = COALESCE(${d.collect}::boolean, l.collect), status = CASE WHEN l.status = 'gone' THEN 'active' ELSE l.status END`;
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
    // The company pays back what it owes the agent, with the slip of the transfer.
    app.post(`${base}/:mobile/payouts`, limit('agent-payout', 60, 60), leads, answer(async (req, res) => {
      const org = orgOf(req), mobile = numberOf(req.params.mobile), v = transferOf(req, res);
      if(!v) return;
      if(!mobile || !(await linkRow(org, mobile))) return no(res, 404, 'This is no longer here.');
      if(!(await transfer({ ...v, org, mobile, out: true, by: await nameOf(req.session, req.boatId) }))) return no(res, 409, MOVED);
      notices.agentMoney(org, mobile, 'out', v.usd ? 0 : v.amount, v.usd ? v.amount : 0);
      res.json({ ok:true });
    }));
    app.get(`${base}/:mobile/payments/:paymentId/slip`, leads, answer((req, res) => slipOf(res, orgOf(req), numberOf(req.params.mobile), req.params.paymentId)));
    // A slip of the agent: the money is there, or the slip is not right.
    app.post(`${base}/:mobile/payments/:paymentId/check`, leads, answer(async (req, res) => {
      const org = orgOf(req), mobile = numberOf(req.params.mobile), yes = !!req.body && req.body.ok === true;
      const [p] = await sql`UPDATE agent_payments SET status = ${yes ? 'ok' : 'no'} WHERE id = ${req.params.paymentId} AND organization_id = ${org} AND mobile = ${mobile} AND status = 'wait' RETURNING amount::float8 AS amount, amount_usd::float8 AS usd`;
      if(!p) return no(res, 409, 'Somebody looked at this slip already.');
      notices.agentMoney(org, mobile, yes ? 'ok' : 'no', p.amount, p.usd);
      res.json({ ok:true });
    }));
    app.delete(`${base}/:mobile/payments/:paymentId`, leads, answer(async (req, res) => {
      await sql`DELETE FROM agent_payments WHERE id = ${req.params.paymentId} AND organization_id = ${orgOf(req)} AND mobile = ${numberOf(req.params.mobile)}`;
      res.json({ ok:true });
    }));
  }
  return { ensureSchema, addRoutes };
};
