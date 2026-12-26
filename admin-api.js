// What the super admin sees of the whole app: how it is doing, what waits for
// them, every company's trips, tickets and people, messages to the users and a
// list of what was done here. Suspending, deleting and the settings are in
// server.js; allowing ticket sales is in booking-api.js.
//
// Pay, ID card numbers, slips and bank accounts are not shown here.
const sms = require('./sms');
const createUsage = require('./admin-usage-api');
const { answer, no } = require('./api-tools');
const { SWITCHES, deedOf } = require('./app-switches');
const { maldivesDay, day: dateOf, text } = require('./fleet-rules');

const KEEP_LOG_DAYS = 365, MOST = 60;
// What was done, by address. The ones left out change nothing worth keeping.
const DEEDS = [
  ['POST', /^\/login$/, 'Signed in'],
  ['POST', /^\/organizations\/([^/]+)\/suspend$/, 'Suspended the company'],
  ['POST', /^\/organizations\/([^/]+)\/unsuspend$/, 'Opened the company again'],
  ['DELETE', /^\/organizations\/([^/]+)$/, 'Deleted the company'],
  ['POST', /^\/organizations\/([^/]+)\/sales$/, b => b.allow === true ? 'Allowed ticket sales' : 'Stopped ticket sales'],
  ['POST', /^\/organizations\/([^/]+)\/pro\/grant$/, 'Gave Pro'],
  ['POST', /^\/organizations\/([^/]+)\/pro\/revoke$/, 'Took Pro away'],
  ['GET', /^\/organizations\/([^/]+)\/authenticator$/, 'Looked at the authenticator secret'],
  ['POST', /^\/boats\/([^/]+)\/suspend$/, 'Suspended the boat'],
  ['POST', /^\/boats\/([^/]+)\/unsuspend$/, 'Opened the boat again'],
  ['DELETE', /^\/boats\/([^/]+)$/, 'Deleted the boat'],
  ['POST', /^\/blocked-numbers\/([^/]+)\/unblock$/, 'Unblocked a number'],
  ['POST', /^\/boat-requests\/([^/]+)\/approve$/, 'Approved a boat'],
  ['POST', /^\/boat-requests\/([^/]+)\/reject$/, 'Refused a boat'],
  ['POST', /^\/settings\/credentials$/, 'Changed the admin sign-in'],
  ['POST', /^\/settings\/bank$/, 'Changed the bank accounts'],
  ['POST', /^\/switches$/, deedOf],
  ['POST', /^\/message$/, b => `Sent a message: ${text(b.title, 60)}`],
  ['POST', /^\/sign-out-others$/, 'Signed out the other devices'],
];

module.exports = function createAdmin({ sql, auth, notify, booking, switches, encrypted }){
  const { requireAdmin, limit } = auth, today = () => maldivesDay(Date.now());

  async function ensureSchema(){
    await sql`
      CREATE TABLE IF NOT EXISTS admin_log (
        id     BIGSERIAL PRIMARY KEY,
        at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        what   TEXT NOT NULL,
        about  TEXT NOT NULL DEFAULT ''
      )`;
    await sql`DELETE FROM admin_log WHERE at < now() - make_interval(days => ${KEEP_LOG_DAYS})`;
    await usage.ensureSchema();
  }

  const usage = createUsage({ sql, auth, tripsBetween: (...a) => tripsBetween(...a) });

  /* ---------------- What was done here ---------------- */
  // The name is read before the work: afterwards it may be gone.
  async function nameOf(path, id){
    const [row] = path.startsWith('/organizations/') ? await sql`SELECT boat_name AS name FROM organizations WHERE id = ${id}`
      : path.startsWith('/boats/') ? await sql`SELECT b.name || ', ' || o.boat_name AS name FROM boats b JOIN organizations o ON o.id = b.organization_id WHERE b.id = ${id}`
      : path.startsWith('/blocked-numbers/') ? await sql`SELECT mobile || ', ' || boat_name AS name FROM blocked_numbers WHERE id = ${id}`
      : await sql`SELECT requested_boat_name AS name FROM boat_requests WHERE id = ${id}`;
    return row ? row.name : '';
  }
  async function watch(req, res, next){
    const deed = DEEDS.find(d => d[0] === req.method && d[1].test(req.path));
    if(!deed || (req.path !== '/login' && !req.get('authorization'))) return next();
    let about = '';
    try{ const id = deed[1].exec(req.path)[1]; if(id) about = await nameOf(req.path, decodeURIComponent(id)); }catch(e){ console.error('admin log', e); }
    const what = typeof deed[2] === 'string' ? deed[2] : deed[2](req.body || {});
    // Before the answer goes out, so the list is right when it is asked for next.
    const send = res.json.bind(res);
    res.json = data => {
      if(res.statusCode >= 400 || !data || !data.ok) return send(data);
      sql`INSERT INTO admin_log (what, about) VALUES (${what}, ${about})`.catch(e => console.error('admin log', e)).then(() => send(data));
      return res;
    };
    next();
  }

  /* ---------------- Reading ---------------- */
  // Text to look for: a part of a name, or of a number without its spaces.
  const looked = v => text(v, 60).replace(/[\\%_]/g, '\\$&');
  const staffWord = p => ({ id: p.id, name: p.name, mobile: p.mobile, job: p.job, manager: p.login_role === 'manager', boat: p.boat || '', company: p.company, organizationId: p.organization_id });

  // Cargo trips are kept in each boat's saved list.
  const cargoTrips = (from, to, organizationId = null) => sql`
    SELECT b.id AS boat_id, b.name AS boat, o.boat_name AS company, o.id AS organization_id, x AS trip
    FROM app_data d JOIN boats b ON b.id = d.boat_id AND b.kind = 'cargo' JOIN organizations o ON o.id = b.organization_id,
      jsonb_array_elements(CASE WHEN jsonb_typeof(d.value) = 'array' THEN d.value ELSE '[]'::jsonb END) AS x
    WHERE d.key = 'trips' AND x->>'date' BETWEEN ${from} AND ${to} AND (${organizationId}::text IS NULL OR o.id = ${organizationId})
    ORDER BY x->>'date', x->>'departureTime' LIMIT 500`;
  const showCargo = r => ({
    id: String(r.trip.id), kind: 'cargo', boatId: r.boat_id, boat: r.boat, company: r.company, organizationId: r.organization_id, day: r.trip.date, leaves: r.trip.departureTime || '',
    stops: [r.trip.origin, ...(Array.isArray(r.trip.destinations) ? r.trip.destinations : [])].filter(x => typeof x === 'string' && x),
    status: r.trip.cancelled || (r.trip.finished && !r.trip.departed) ? 'cancelled' : r.trip.finished ? 'done' : r.trip.departed ? 'sea' : 'open',
  });
  async function tripsBetween(from, to, organizationId = null){
    const [speed, cargo] = await Promise.all([booking.tripsBetween(from, to, organizationId), cargoTrips(from, to, organizationId)]);
    return [...speed, ...cargo.map(showCargo)].sort((a, b) => (a.day + a.leaves).localeCompare(b.day + b.leaves));
  }

  function addRoutes(app){
    usage.addRoutes(app);
    app.get('/api/admin/overview', requireAdmin, answer(async (req, res) => {
      const now = today();
      const [[n], waiting, leaving, trips, [asked]] = await Promise.all([
        sql`SELECT
          (SELECT count(*) FROM organizations)::int AS companies, (SELECT count(*) FROM organizations WHERE status = 'suspended')::int AS suspended,
          (SELECT count(*) FROM organizations WHERE created_at > now() - interval '7 days')::int AS new_companies,
          (SELECT count(*) FROM boats WHERE kind = 'speedboat')::int AS speedboats, (SELECT count(*) FROM boats WHERE kind <> 'speedboat')::int AS cargo,
          (SELECT count(*) FROM staff_people WHERE left_at IS NULL)::int AS staff, (SELECT count(*) FROM customers)::int AS customers,
          (SELECT count(*) FROM speed_passengers p JOIN speed_bookings b ON b.id = p.booking_id WHERE b.status <> 'cancelled' AND b.created_at > now() - interval '7 days')::int AS seats,
          (SELECT COALESCE(sum(total), 0) FROM speed_bookings WHERE paid_at > now() - interval '7 days' AND status <> 'cancelled')::float8 AS mvr,
          (SELECT COALESCE(sum(total_usd), 0) FROM speed_bookings WHERE paid_at > now() - interval '7 days' AND status <> 'cancelled')::float8 AS usd,
          (SELECT count(*) FROM admin_notifications WHERE NOT read)::int AS unread`,
        sql`SELECT o.id, o.boat_name AS name, o.owner_name AS owner FROM organizations o WHERE o.sells IN ('waiting', 'no') AND o.status = 'active' AND EXISTS (SELECT 1 FROM boats b WHERE b.organization_id = o.id AND b.kind = 'speedboat') ORDER BY o.created_at`,
        sql`SELECT o.id, o.boat_name AS name, NULL AS boat, o.suspended_at AS since FROM organizations o WHERE o.status = 'suspended'
            UNION ALL SELECT o.id, o.boat_name, b.name, b.suspended_at FROM boats b JOIN organizations o ON o.id = b.organization_id WHERE b.status = 'suspended' AND o.status <> 'suspended' ORDER BY since`,
        tripsBetween(now, now),
        sql`SELECT count(*)::int AS n FROM boat_requests WHERE status = 'pending'`,
      ]);
      const set = await switches.all();
      const on = trips.filter(t => t.status !== 'cancelled'), is = s => on.filter(t => t.status === s).length;
      res.json({
        ok:true, today: now, off: Object.keys(SWITCHES).filter(k => k !== 'autoSales' && !set[k]), waiting, leaving, boatRequests: asked.n, unread: n.unread,
        counts: { companies: n.companies, suspended: n.suspended, newCompanies: n.new_companies, speedboats: n.speedboats, cargo: n.cargo, staff: n.staff, customers: n.customers },
        trips: { all: on.length, open: is('open'), sea: is('sea'), done: is('done'), hidden: trips.filter(t => t.hidden && t.status === 'open').length }, week: { seats: n.seats, mvr: n.mvr, usd: n.usd },
        health: { messages: sms.ready(), lastMessage: sms.last(), phones: notify.ready(), encrypted, version: (process.env.RENDER_GIT_COMMIT || 'local').slice(0, 7) },
      });
    }));

    app.get('/api/admin/trips', requireAdmin, answer(async (req, res) => {
      const day = req.query.day ? dateOf(req.query.day) : today();
      if(!day || Number.isNaN(day)) return no(res, 400, 'Choose a day.');
      res.json({ ok:true, today: today(), day, trips: await tripsBetween(day, day) });
    }));

    // A ticket by its code, or the newest of a name or number.
    app.get('/api/admin/tickets', requireAdmin, answer(async (req, res) => {
      res.json({ ok:true, tickets: await booking.findTickets(looked(req.query.q), MOST) });
    }));

    // Anybody in the app, by name or number: owners, staff and customers.
    app.get('/api/admin/people', requireAdmin, answer(async (req, res) => {
      const q = looked(req.query.q), like = `%${q}%`, digits = q.replace(/\D/g, ''), number = digits.length >= 3 && !/[a-z]/i.test(q) ? `%${digits.length > 7 ? digits.slice(-7) : digits}%` : null;
      const [owners, staff, customers] = await Promise.all([
        q ? sql`SELECT id, boat_name AS company, owner_name AS name, mobile FROM organizations WHERE owner_name ILIKE ${like} OR mobile ILIKE ${number || like} ORDER BY owner_name LIMIT ${MOST}` : [],
        q ? sql`SELECT p.*, b.name AS boat, o.boat_name AS company FROM staff_people p JOIN organizations o ON o.id = p.organization_id LEFT JOIN boats b ON b.id = p.boat_id
            WHERE p.left_at IS NULL AND (p.name ILIKE ${like} OR p.mobile ILIKE ${number || like}) ORDER BY p.name LIMIT ${MOST}` : [],
        sql`SELECT c.name, c.mobile, c.created_at, (SELECT count(*) FROM speed_bookings b WHERE b.mobile = c.mobile AND b.status <> 'cancelled')::int AS tickets FROM customers c
            WHERE ${q} = '' OR c.name ILIKE ${like} OR c.mobile ILIKE ${number || like} ORDER BY c.created_at DESC LIMIT ${MOST}`,
      ]);
      res.json({ ok:true, owners, staff: staff.map(staffWord), customers: customers.map(c => ({ name: c.name, mobile: c.mobile, since: c.created_at, tickets: c.tickets })) });
    }));

    // One company: what its page shows beside the list's own line.
    app.get('/api/admin/organizations/:id/more', requireAdmin, answer(async (req, res) => {
      const id = req.params.id, now = today(), end = maldivesDay(Date.now() + 7 * 86400000);
      const [[o], staff, trips, [sold], [seen], routes, boats] = await Promise.all([
        sql`SELECT id, whatsapp_link, viber_link, bank_account_number IS NOT NULL AS bank, due_amount, due_currency FROM organizations WHERE id = ${id}`,
        sql`SELECT p.*, b.name AS boat, '' AS company FROM staff_people p LEFT JOIN boats b ON b.id = p.boat_id WHERE p.organization_id = ${id} AND p.left_at IS NULL ORDER BY p.name`,
        tripsBetween(now, end, id),
        sql`SELECT count(DISTINCT b.id)::int AS tickets, COALESCE(sum(b.total) FILTER (WHERE b.paid_at IS NOT NULL), 0)::float8 AS mvr, COALESCE(sum(b.total_usd) FILTER (WHERE b.paid_at IS NOT NULL), 0)::float8 AS usd,
              count(*) FILTER (WHERE b.paid_at IS NOT NULL AND t.status = 'open' AND t.day >= ${now})::int AS coming
            FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.organization_id = ${id} AND b.status <> 'cancelled' AND (b.created_at > now() - interval '30 days' OR t.day >= ${now})`,
        sql`SELECT max(s.last_used_at) AS at FROM sessions s LEFT JOIN boats b ON b.id = s.boat_id WHERE s.organization_id = ${id} OR b.organization_id = ${id}`,
        sql`SELECT count(*)::int AS n FROM speed_routes WHERE organization_id = ${id} AND NOT gone`,
        sql`SELECT id, mobile, seats IS NOT NULL AS seats FROM boats WHERE organization_id = ${id}`,
      ]);
      if(!o) return no(res, 404, 'Unknown company.');
      res.json({ ok:true, more: { whatsapp: o.whatsapp_link || '', viber: o.viber_link || '', bank: o.bank, due: Number(o.due_amount) || 0, dueCurrency: o.due_currency || 'MVR', lastSeen: seen.at, routes: routes[0].n, sold, boats, staff: staff.map(staffWord), trips } });
    }));

    // To the notifications of everybody of a kind, or of one company's owner.
    app.post('/api/admin/message', requireAdmin, limit('admin-message', 20, 60), answer(async (req, res) => {
      const b = req.body || {}, title = text(b.title, 80), body = text(b.body, 300), to = String(b.to || '');
      if(!title) return no(res, 400, 'Write the message.');
      const groups = {
        owners: () => sql`SELECT 'owner:' || id AS who, '/fleet/' AS url FROM organizations WHERE status = 'active'`,
        staff: () => sql`SELECT 'person:' || p.id AS who, '/fleet/' AS url FROM staff_people p JOIN organizations o ON o.id = p.organization_id WHERE p.left_at IS NULL AND o.status = 'active'`,
        customers: () => sql`SELECT 'customer:' || mobile AS who, '/customer/' AS url FROM customers`,
        company: () => sql`SELECT 'owner:' || id AS who, '/fleet/' AS url FROM organizations WHERE id = ${String(b.organizationId || '')}`,
      };
      const kinds = to === 'everyone' ? ['owners', 'staff', 'customers'] : Object.hasOwn(groups, to) ? [to] : [];
      if(!kinds.length) return no(res, 400, 'Choose who gets the message.');
      const list = (await Promise.all(kinds.map(k => groups[k]()))).flat();
      if(!list.length) return no(res, 404, 'There is nobody to send it to yet.');
      res.json({ ok:true, sent: list.length });
      for(const url of ['/fleet/', '/customer/']) notify.tell(() => notify.send(list.filter(x => x.url === url).map(x => x.who), { title, body, url }));
    }));

    app.get('/api/admin/log', requireAdmin, answer(async (req, res) => {
      const [log, [devices]] = await Promise.all([sql`SELECT id::int AS id, at, what, about FROM admin_log ORDER BY id DESC LIMIT 200`, sql`SELECT count(*)::int AS n FROM sessions WHERE role = 'admin'`]);
      res.json({ ok:true, log, devices: devices.n });
    }));
    app.post('/api/admin/sign-out-others', requireAdmin, answer(async (req, res) => {
      await auth.endOtherAdminSessions(req.session.hash);
      res.json({ ok:true });
    }));
  }
  return { ensureSchema, addRoutes, watch, packages: usage.packages };
};
