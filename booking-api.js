// Speedboat booking addresses: seats, routes, schedules, trips, tickets,
// boarding and small parcels, for the boat's own people and for passengers.
// What is right and what it costs is decided in booking-rules.js.
//
// The table speed_seats has one row for each seat on each leg of a trip, and
// that is its key. So the database itself refuses to sell a seat twice, even
// when two phones ask at the same moment.
const crypto = require('crypto');
const { PRO_ON } = require('./plans');
const rules = require('./booking-rules');
const { maldivesDay, day: dateOf, text, number } = require('./fleet-rules');
const { LEADS, EVERYONE, answer, no, goodId, photoOf, isLead, createNames, createNeeds, NOT_ALLOWED } = require('./api-tools');

const { leavesAt } = require('./crew-elsewhere');
const agentRules = require('./agent-rules');

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I
const newCode = () => Array.from(crypto.randomBytes(10), n => LETTERS[n % 32]).join('');
const cleanCode = v => String(v || '').toUpperCase().replace(/^SEAFARE:/, '').replace(/[^A-Z0-9]/g, '').slice(0, 10);
const NOT_PAID = 'Not paid in time', HIRED = 'The boat is hired at that time. Choose another time.', WHOLE = 'The whole boat is hired for this trip.';

const NOT_NOW = 'Boarding can\u2019t start now. The trip is on another day, or it is over.';
const createTicketChanges = require('./ticket-changes');
const createHires = require('./hire-api'), hireRules = require('./hire-rules');
module.exports = function createBooking({ sql, auth, encryptField, decryptField, stoppedBy, notifyAdmin, allowOf, mayDo, onTrip, tripCrew, notices, switches }){
  const { requireBoat, limit, requireAdmin } = auth;
  const nameOf = createNames(sql);
  const today = () => maldivesDay(Date.now());
  // The owner decides what each person on the boat may do; without a decision
  // seats are sold by captains and the ticket office (staff-rules.js).
  const { personOf, mayOpen, crewChanged, CREW } = tripCrew; // who sails, and who sees it
  const needs = createNeeds(allowOf), sellers = [requireBoat(...EVERYONE), needs('sell')];

  async function ensureSchema(){
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS sells TEXT NOT NULL DEFAULT 'no'`;
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS hold_hours INTEGER NOT NULL DEFAULT 2`;
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS board_mins INTEGER NOT NULL DEFAULT 30`;
    // Bookings made by the boat's people can board before they are paid, until the owner or a manager turns it off.
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS board_unpaid BOOLEAN NOT NULL DEFAULT true`;
    // When a customer may change the trip or get money back (ticketRules in booking-rules.js); NULL: the usual rules.
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS ticket_rules JSONB`;
    await sql`ALTER TABLE boats ADD COLUMN IF NOT EXISTS seats JSONB`;
    // Where the boat lies at each island: [{ stop, place }].
    await sql`ALTER TABLE boats ADD COLUMN IF NOT EXISTS places JSONB`;
    // Small parcels on the trips of this speedboat: off until the owner turns it on.
    await sql`ALTER TABLE boats ADD COLUMN IF NOT EXISTS parcels BOOLEAN NOT NULL DEFAULT false`;
    // Seats nobody can book, by their place on the boat (['p-0-1']).
    await sql`ALTER TABLE boats ADD COLUMN IF NOT EXISTS reserved JSONB`;
    await sql`ALTER TABLE boat_requests ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'cargo'`;
    await sql`
      CREATE TABLE IF NOT EXISTS speed_routes (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        data             JSONB NOT NULL,
        ahead            JSONB NOT NULL,
        back             JSONB NOT NULL,
        gone             BOOLEAN NOT NULL DEFAULT false,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS speed_routes_organization_idx ON speed_routes (organization_id)`;
    await sql`
      CREATE TABLE IF NOT EXISTS speed_schedules (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        boat_id          TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
        route_id         TEXT NOT NULL REFERENCES speed_routes(id) ON DELETE CASCADE,
        back             BOOLEAN NOT NULL,
        days             JSONB NOT NULL,
        leaves           TEXT NOT NULL,
        from_day         TEXT NOT NULL,
        to_day           TEXT,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS speed_schedules_organization_idx ON speed_schedules (organization_id)`;
    await sql`
      CREATE TABLE IF NOT EXISTS speed_trips (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        boat_id          TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
        route_id         TEXT NOT NULL REFERENCES speed_routes(id) ON DELETE CASCADE,
        schedule_id      TEXT,
        back             BOOLEAN NOT NULL,
        run              JSONB NOT NULL,
        day              TEXT NOT NULL,
        leaves           TEXT NOT NULL,
        status           TEXT NOT NULL DEFAULT 'open',
        step             INTEGER NOT NULL DEFAULT 0,
        layout           JSONB,
        left_at          TIMESTAMPTZ,
        done_at          TIMESTAMPTZ
      )`;
    // Boarding that the owner or a manager started earlier: since when and by whom. board_ask: who asked for it.
    await sql`ALTER TABLE speed_trips ADD COLUMN IF NOT EXISTS board_from TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS board_by TEXT, ADD COLUMN IF NOT EXISTS board_ask JSONB`;
    // Who sails this one trip instead of the boat's own people: { add: [ids], off: [ids] }.
    await sql`ALTER TABLE speed_trips ADD COLUMN IF NOT EXISTS crew JSONB`;
    // Cancelled by the app, as nobody marked it as leaving (closeOverdue).
    await sql`ALTER TABLE speed_trips ADD COLUMN IF NOT EXISTS missed BOOLEAN NOT NULL DEFAULT false`;
    // Since when, and how often, the owner is asked what happened to a trip nobody marked as left.
    await sql`ALTER TABLE speed_trips ADD COLUMN IF NOT EXISTS late_asked TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS late_told INTEGER NOT NULL DEFAULT 0`;
    // Reserved seats of this one trip; NULL: the same as the boat.
    await sql`ALTER TABLE speed_trips ADD COLUMN IF NOT EXISTS reserved JSONB`;
    await sql`CREATE INDEX IF NOT EXISTS speed_trips_open_idx ON speed_trips (day) WHERE status = 'open'`;
    await sql`CREATE INDEX IF NOT EXISTS speed_trips_organization_idx ON speed_trips (organization_id, day)`;
    await sql`CREATE INDEX IF NOT EXISTS speed_trips_day_idx ON speed_trips (day)`;
    await sql`CREATE INDEX IF NOT EXISTS speed_trips_boat_idx ON speed_trips (boat_id, day)`;
    // A private hire (hire-api.js) is a trip without a route. Until when the boat is away for it.
    await sql`ALTER TABLE speed_trips ALTER COLUMN route_id DROP NOT NULL`;
    await sql`ALTER TABLE speed_trips ADD COLUMN IF NOT EXISTS hire TEXT, ADD COLUMN IF NOT EXISTS hire_until TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS cleared BOOLEAN NOT NULL DEFAULT false`;
    await sql`
      CREATE TABLE IF NOT EXISTS speed_bookings (
        id           TEXT PRIMARY KEY,
        code         TEXT NOT NULL UNIQUE,
        trip_id      TEXT NOT NULL REFERENCES speed_trips(id) ON DELETE CASCADE,
        from_stop    INTEGER NOT NULL,
        to_stop      INTEGER NOT NULL,
        name         TEXT NOT NULL,
        mobile       TEXT NOT NULL,
        total        NUMERIC NOT NULL,
        status       TEXT NOT NULL,
        keep_until   TIMESTAMPTZ,
        slip         TEXT,
        method       TEXT,
        paid_at      TIMESTAMPTZ,
        paid_by      TEXT,
        refund       NUMERIC NOT NULL DEFAULT 0,
        refunded_at  TIMESTAMPTZ,
        ended        TEXT,
        made_by      TEXT NOT NULL,
        public       BOOLEAN NOT NULL,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    // Tourists pay in USD, beside the MVR in total and refund.
    await sql`ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS total_usd NUMERIC NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS refund_usd NUMERIC NOT NULL DEFAULT 0`;
    // The boat looked at the slip and it was not right: the customer sends another.
    await sql`ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS slip_refused BOOLEAN NOT NULL DEFAULT false`;
    // The customer added seats to it in the app: paid before boarding, like what they book themselves.
    await sql`ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS pay_first BOOLEAN NOT NULL DEFAULT false`;
    // Who sold it for the boat (a reader of notify-api.js), and when the passenger was last asked to pay after the trip.
    await sql`ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS sold_by TEXT, ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ`;
    // Sold by an agent (agent-api.js): who, their share, and whether it goes on their account.
    // collect: the guest pays the agent with the link of the booking. That is
    // between the two of them; paid_at is still about the agent and the boat.
    await sql`ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS collect BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS guest_slip TEXT, ADD COLUMN IF NOT EXISTS guest_refused BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS guest_paid_at TIMESTAMPTZ`;
    await sql`ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS agent TEXT, ADD COLUMN IF NOT EXISTS agent_name TEXT, ADD COLUMN IF NOT EXISTS commission NUMERIC NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS commission_usd NUMERIC NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS on_account BOOLEAN NOT NULL DEFAULT false`;
    // The booking of a private hire: what was agreed, and the deposit that is paid
    // first (a part of what the boat gets). got_at: the deposit is there. paid_at: all of it.
    await sql`ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS hire JSONB, ADD COLUMN IF NOT EXISTS deposit NUMERIC NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS deposit_usd NUMERIC NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS got_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS deposit_slip TEXT`;
    await sql`CREATE INDEX IF NOT EXISTS speed_bookings_agent_idx ON speed_bookings (agent) WHERE agent IS NOT NULL`;
    await sql`CREATE INDEX IF NOT EXISTS speed_bookings_trip_idx ON speed_bookings (trip_id)`;
    await sql`CREATE INDEX IF NOT EXISTS speed_bookings_mobile_idx ON speed_bookings (mobile)`;
    await sql`
      CREATE TABLE IF NOT EXISTS speed_passengers (
        id          TEXT PRIMARY KEY,
        booking_id  TEXT NOT NULL REFERENCES speed_bookings(id) ON DELETE CASCADE,
        seat        TEXT NOT NULL,
        name        TEXT NOT NULL,
        visitor     BOOLEAN NOT NULL,
        child       BOOLEAN NOT NULL,
        id_no       TEXT,
        fare        NUMERIC NOT NULL,
        boarded_at  TIMESTAMPTZ
      )`;
    await sql`ALTER TABLE speed_passengers ADD COLUMN IF NOT EXISTS usd BOOLEAN NOT NULL DEFAULT false`;
    await sql`ALTER TABLE speed_passengers ADD COLUMN IF NOT EXISTS infant BOOLEAN NOT NULL DEFAULT false`;
    await sql`CREATE INDEX IF NOT EXISTS speed_passengers_booking_idx ON speed_passengers (booking_id)`;
    await sql`
      CREATE TABLE IF NOT EXISTS speed_seats (
        trip_id     TEXT NOT NULL REFERENCES speed_trips(id) ON DELETE CASCADE,
        seat        TEXT NOT NULL,
        leg         INTEGER NOT NULL,
        booking_id  TEXT NOT NULL REFERENCES speed_bookings(id) ON DELETE CASCADE,
        PRIMARY KEY (trip_id, seat, leg)
      )`;
    await sql`CREATE INDEX IF NOT EXISTS speed_seats_booking_idx ON speed_seats (booking_id)`;
    await sql`
      CREATE TABLE IF NOT EXISTS speed_parcels (
        id          TEXT PRIMARY KEY,
        code        TEXT NOT NULL UNIQUE,
        trip_id     TEXT NOT NULL REFERENCES speed_trips(id) ON DELETE CASCADE,
        data        JSONB NOT NULL,
        price       NUMERIC NOT NULL,
        status      TEXT NOT NULL DEFAULT 'waiting',
        method      TEXT,
        paid_at     TIMESTAMPTZ,
        made_by     TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS speed_parcels_trip_idx ON speed_parcels (trip_id)`;
    await changes.ensureSchema();
    await hires.ensureSchema();
  }

  /* ---------------- Trips from the schedule ---------------- */
  // Fills in the coming days, as many as set for the boat. A trip's id comes from its schedule and day, so
  // running this again, or twice at once, adds nothing.
  const fillTrips = async organizationId => sql`
    INSERT INTO speed_trips (id, organization_id, boat_id, route_id, schedule_id, back, run, day, leaves)
    SELECT md5(s.id || d.day), s.organization_id, s.boat_id, s.route_id, s.id, s.back, CASE WHEN s.back THEN r.back ELSE r.ahead END, d.day, s.leaves
    FROM speed_schedules s JOIN speed_routes r ON r.id = s.route_id JOIN boats b ON b.id = s.boat_id,
      LATERAL (SELECT to_char(g, 'YYYY-MM-DD') AS day, extract(dow FROM g)::int AS dow FROM generate_series(${today()}::timestamp, ${today()}::timestamp + make_interval(days => b.days_ahead), interval '1 day') AS g) AS d
    WHERE (${organizationId}::text IS NULL OR s.organization_id = ${organizationId}) AND s.days @> to_jsonb(d.dow) AND d.day >= s.from_day AND (s.to_day IS NULL OR d.day <= s.to_day)
      AND (d.day || 'T' || s.leaves || ':00+05:00')::timestamptz > now() - interval '1 hour'
      AND NOT (s.id || '|' || d.day) = ANY(${await hires.leftOut(organizationId)}::text[])
    ON CONFLICT DO NOTHING`;
  // An hour after its time, a trip nobody marked as leaving is cancelled. One
  // with tickets or parcels is only closed (rules.overdue): people have paid for
  // it, so the owner or a manager is asked what happened (ticket-changes.js).
  const closeOverdue = async organizationId => { await closeEmpty(organizationId); await changes.askLate(organizationId); };
  const closeEmpty = organizationId => sql`
    UPDATE speed_trips t SET status = 'cancelled', missed = true
    WHERE t.status = 'open' AND t.step = 0 AND t.day <= ${today()} AND (${organizationId}::text IS NULL OR t.organization_id = ${organizationId}) AND (t.day || 'T' || t.leaves || ':00+05:00')::timestamptz <= now() - interval '1 hour'
      AND NOT EXISTS (SELECT 1 FROM speed_bookings WHERE trip_id = t.id AND status <> 'cancelled') AND NOT EXISTS (SELECT 1 FROM speed_parcels WHERE trip_id = t.id)`;
  const filled = new Map(); // owner (or 'all') -> when, so looking at the list doesn't do it every time
  async function keepFilled(organizationId){
    const key = `${organizationId || 'all'}:${today()}`;
    if(Date.now() - (filled.get(key) || 0) < 600000) return;
    if(filled.size > 2000) filled.clear();
    await fillTrips(organizationId);
    filled.set(key, Date.now());
  }
  // Trips nobody has booked, sent a parcel on or started are made again from the schedule.
  const dropEmptyTrips = (column, id) => sql`
    DELETE FROM speed_trips t WHERE CASE WHEN ${column} = 'schedule' THEN t.schedule_id = ${id} ELSE t.route_id = ${id} END AND t.status = 'open' AND t.step = 0 AND t.day >= ${today()}
      AND NOT EXISTS (SELECT 1 FROM speed_bookings WHERE trip_id = t.id) AND NOT EXISTS (SELECT 1 FROM speed_changes WHERE trip_id = t.id) AND NOT EXISTS (SELECT 1 FROM speed_parcels WHERE trip_id = t.id)`;

  // Seats kept for somebody who didn't pay in time go back on sale.
  const release = tripId => sql`
    WITH late AS (UPDATE speed_bookings SET status = 'cancelled', ended = 'late' WHERE trip_id = ${tripId} AND status = 'held' AND keep_until < now() RETURNING id, trip_id),
      hired AS (UPDATE speed_trips SET status = 'cancelled', cancel_reason = ${NOT_PAID} WHERE hire IS NOT NULL AND status = 'open' AND id IN (SELECT trip_id FROM late)),
      unpaid AS (DELETE FROM speed_changes WHERE trip_id = ${tripId} AND slip IS NULL AND keep_until < now() RETURNING booking_id, trip_id)
    DELETE FROM speed_seats WHERE booking_id IN (SELECT id FROM late) OR (booking_id, trip_id) IN (SELECT booking_id, trip_id FROM unpaid)`;
  const releaseAll = () => sql`
    WITH late AS (UPDATE speed_bookings SET status = 'cancelled', ended = 'late' WHERE status = 'held' AND keep_until < now() RETURNING id, trip_id),
      hired AS (UPDATE speed_trips SET status = 'cancelled', cancel_reason = ${NOT_PAID} WHERE hire IS NOT NULL AND status = 'open' AND id IN (SELECT trip_id FROM late)),
      unpaid AS (DELETE FROM speed_changes WHERE slip IS NULL AND keep_until < now() RETURNING booking_id, trip_id)
    DELETE FROM speed_seats WHERE booking_id IN (SELECT id FROM late) OR (booking_id, trip_id) IN (SELECT booking_id, trip_id FROM unpaid)`;

  /* ---------------- Reading ---------------- */
  const orgOf = s => s.target.boat_org, isOwner = s => s.role === 'owner';
  const boatsFor = (s, boatId) => sql`SELECT id, name, seats, places, parcels, fleet, days_ahead FROM boats WHERE organization_id = ${orgOf(s)} AND kind = 'speedboat' AND (${isOwner(s)}::boolean OR id = ${boatId}) ORDER BY created_at`;
  // A trip with everything needed to sell on it.
  async function tripRow(id){
    return (await sql`
      SELECT t.*, b.name AS boat_name, b.seats, b.reserved AS boat_reserved, b.places, b.parcels AS takes_parcels, b.fleet, b.status AS boat_status, b.is_primary, o.sells, o.hold_hours, o.board_mins, o.board_unpaid, o.ticket_rules, o.status AS org_status, o.contact_number,
             (${!PRO_ON}::boolean OR o.is_pro AND (o.pro_expires_at IS NULL OR o.pro_expires_at > now())) AS is_pro,
             EXISTS (SELECT 1 FROM speed_seats x WHERE x.trip_id = t.id) AS sold
      FROM speed_trips t JOIN boats b ON b.id = t.boat_id JOIN organizations o ON o.id = t.organization_id WHERE t.id = ${id}`)[0];
  }
  async function myTrip(req, id){ const t = await tripRow(id); return await mayOpen(req, t) ? t : null; }
  const isPublicTrip = t => t && !t.hire && t.sells === 'yes' && t.org_status === 'active' && t.boat_status === 'active' && (t.is_primary || t.is_pro);
  // A trip that has tickets keeps the seats it was sold with.
  const layoutOf = t => t.sold && t.layout ? t.layout : t.seats;
  // The seats of a trip that the owner or a manager keeps back from everyone.
  const heldKeys = t => t.reserved || t.boat_reserved || [];
  const heldSeats = t => { const keys = new Set(heldKeys(t)); return rules.seatList(layoutOf(t)).filter(s => keys.has(s.key)).map(s => s.n); };
  const stepOf = t => ({ status: t.status, step: t.step, day: t.day, leaves: t.leaves, stops: t.run.stops, boardFrom: t.board_from });
  // Booked by the customer in the app or by an agent: paid before boarding.
  const paysFirst = b => !!(b.public || b.agent || b.pay_first);
  const boardsUnpaid = (b, t) => !b.paid_at && t.board_unpaid && !paysFirst(b);
  // Boarding of a trip: from when, is it open, and can it be started earlier.
  function boardingOf(t){
    const x = stepOf(t), open = rules.boardingOpen(x, t.board_mins, Date.now());
    return { boards: rules.boards(x, t.board_mins), boardOpen: open, boardEarly: !open && rules.mayBoardEarly(x, Date.now()), boardUnpaid: t.board_unpaid, boardBy: t.board_by || undefined, boardAsk: !open && t.board_ask ? { name: t.board_ask.name, at: t.board_ask.at } : undefined };
  }
  // What the customers of this trip are told: where the boat leaves from at each
  // stop, its tracking link, where to pay and the number to call.
  const placeAt = (places, stop) => ((places || []).find(p => rules.sameStop(p.stop, stop)) || {}).place || '';
  // A link that is safe to open, or nothing.
  const webLink = v => { try{ const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(v) ? v : `https://${v}`); return /^https?:$/.test(url.protocol) && url.hostname.includes('.') && /[a-z]/i.test(url.hostname) ? url.href : ''; }catch(e){ return ''; } };
  async function payTo(t){
    const [s = {}] = await sql`SELECT value->'bankAccountName' AS a, value->'bankAccountNumber' AS n, value->'bankAccountNumberUsd' AS u, value->'tripDefaults'->>'boatContacts' AS c, value->'tripDefaults'->>'trackingLink' AS l FROM app_data WHERE boat_id = ${t.boat_id} AND key = 'settings'`;
    const bank = v => typeof v === 'string' && v ? decryptField(v, t.boat_id) : '';
    return { places: t.run.stops.map(x => placeAt(t.places, x)), tracking: webLink(String(s.l || '').trim()), contact: s.c || t.contact_number || '', bank: { name: bank(s.a), number: bank(s.n), usd: bank(s.u) } };
  }
  const showTrip = t => ({ id: t.id, boatId: t.boat_id, boatName: t.boat_name, routeId: t.route_id, scheduleId: t.schedule_id, day: t.day, leaves: t.leaves, status: t.status, step: t.step, missed: !!t.missed, reason: (t.status === 'cancelled' && t.cancel_reason) || undefined, late: rules.overdue(t), hire: t.hire || undefined, until: t.hire_until || undefined, ...t.run });
  async function takenSeats(tripId, from, to){
    return new Set((await sql`SELECT DISTINCT seat FROM speed_seats WHERE trip_id = ${tripId} AND leg >= ${from} AND leg < ${to}`).map(r => r.seat));
  }
  const freeSeats = async (t, from, to, taken) => { taken = taken || await takenSeats(t.id, from, to); const held = new Set(heldSeats(t)); return new Set(rules.seatList(layoutOf(t)).map(s => s.n).filter(n => !taken.has(n) && !held.has(n))); };

  // Trips with the numbers shown in a list.
  async function withNumbers(trips){
    const ids = trips.map(t => t.id);
    const [legs, people, owing, parcels] = await Promise.all([
      sql`SELECT trip_id, leg, array_agg(seat) AS seats FROM speed_seats WHERE trip_id = ANY(${ids}::text[]) GROUP BY trip_id, leg`,
      sql`SELECT b.trip_id, count(p.id)::int AS sold, count(p.boarded_at)::int AS boarded, count(DISTINCT b.id) FILTER (WHERE b.paid_at IS NULL AND b.slip IS NOT NULL)::int AS slips, count(DISTINCT b.id) FILTER (WHERE b.paid_at IS NULL)::int AS unpaid
          FROM speed_bookings b JOIN speed_passengers p ON p.booking_id = b.id WHERE b.trip_id = ANY(${ids}::text[]) AND b.status <> 'cancelled' GROUP BY b.trip_id`,
      // Trips that have ended: customers who still have to pay the boat.
      sql`SELECT trip_id, sum((SELECT count(*) FROM speed_passengers p WHERE p.booking_id = b.id))::int AS people, sum(total - CASE WHEN got_at IS NOT NULL THEN deposit ELSE 0 END)::float8 AS total, sum(total_usd - CASE WHEN got_at IS NOT NULL THEN deposit_usd ELSE 0 END)::float8 AS "totalUsd"
          FROM speed_bookings b WHERE trip_id = ANY(${trips.filter(t => t.status === 'done').map(t => t.id)}::text[]) AND status <> 'cancelled' AND paid_at IS NULL AND agent IS NULL AND total + total_usd > 0 GROUP BY trip_id`,
      sql`SELECT trip_id, count(*)::int AS n FROM speed_parcels WHERE trip_id = ANY(${ids}::text[]) GROUP BY trip_id`,
    ]);
    return trips.map(t => {
      const p = people.find(x => x.trip_id === t.id) || { sold: 0, boarded: 0, slips: 0, unpaid: 0 }, seats = rules.seatList(layoutOf(t)).length;
      const mine = legs.filter(x => x.trip_id === t.id), held = heldSeats(t), booked = new Set(mine.flatMap(x => x.seats));
      const most = Math.max(held.length, ...mine.map(x => new Set([...x.seats, ...held]).size));
      return { ...showTrip(t), seats, left: Math.max(0, seats - most), reserved: held.filter(n => !booked.has(n)).length, sold: p.sold, boarded: p.boarded, slips: p.slips, unpaid: p.unpaid, owing: (o => o && { people: o.people, total: o.total, totalUsd: o.totalUsd })(owing.find(x => x.trip_id === t.id)), parcels: (parcels.find(x => x.trip_id === t.id) || { n: 0 }).n };
    });
  }
  // The money of a private hire: the price, what is paid, and what is to pay now.
  const showHire = b => {
    const now = hireRules.dueNow(b), paid = hireRules.paidSoFar(b);
    return { ...b.hire, deposit: Number(b.deposit) + Number(b.deposit_usd), pct: b.hire.deposit, got: !!b.got_at, gotAt: b.got_at || undefined, now: now.mvr + now.usd, paid: paid.mvr + paid.usd, hasDepositSlip: !!(b.has_deposit_slip || b.deposit_slip) };
  };
  // What the boat gets for a booking now; for a hire that is paid in two parts, the next part.
  const dueOf = b => b.hire && !b.paid_at ? hireRules.dueNow(b) : { mvr: agentRules.round(b.total - b.commission), usd: agentRules.round(b.total_usd - b.commission_usd) };
  const showBooking = (b, people, organizationId) => ({
    id: b.id, code: b.code, tripId: b.trip_id, from: b.from_stop, to: b.to_stop, name: b.name, mobile: b.mobile, total: Number(b.total), totalUsd: Number(b.total_usd), status: b.status,
    keepUntil: b.keep_until, hasSlip: b.has_slip, slipRefused: b.slip_refused, method: b.method, paidAt: b.paid_at, refund: Number(b.refund), refundUsd: Number(b.refund_usd), refundedAt: b.refunded_at, ended: b.ended, by: b.made_by, isPublic: b.public, payFirst: paysFirst(b), remindedAt: b.reminded_at || undefined,
    movedFrom: b.moved_from || undefined, refundAsked: !!b.refund_to, refundSlip: !!b.has_refund_slip,
    // What the boat gets: the price without the agent's share.
    due: dueOf(b).mvr, dueUsd: dueOf(b).usd, ...(b.hire && { hire: showHire(b) }), ...(b.agent && { agent: b.agent, agentName: b.agent_name, commission: Number(b.commission), commissionUsd: Number(b.commission_usd), onAccount: b.on_account, collect: b.collect, guestPaid: !!b.guest_paid_at }),
    people: people.filter(p => p.booking_id === b.id).map(p => ({ id: p.id, seat: p.seat, name: p.name, visitor: p.visitor, child: p.child, infant: p.infant, fare: Number(p.fare), usd: p.usd, boardedAt: p.boarded_at, ...(organizationId && { idNo: p.id_no ? decryptField(p.id_no, organizationId) : '' }) })),
  });
  async function bookingsWhere(rows, organizationId){
    const people = await sql`SELECT * FROM speed_passengers WHERE booking_id = ANY(${rows.map(b => b.id)}::text[]) ORDER BY length(seat), seat`;
    return rows.map(b => showBooking(b, people, organizationId));
  }
  const showParcel = p => ({ id: p.id, code: p.code, tripId: p.trip_id, ...p.data, price: Number(p.price), status: p.status, method: p.method, paidAt: p.paid_at, by: p.made_by });
  async function myBooking(req, id){
    const b = (await sql`SELECT *, slip IS NOT NULL AS has_slip FROM speed_bookings WHERE id = ${id}`)[0];
    // Whoever sold it looks after its payment, also when they work on another boat now.
    return b && (await myTrip(req, b.trip_id) || (b.sold_by && b.sold_by === await notices.whoOf(req.session))) ? b : null;
  }
  // Money that was given back, the latest first: of the trips of one day, or of all
  // of them. `n` is how many there are on every day. An agent's is on their account instead.
  const refundedOf = (org, boatId, day) => sql`SELECT b.id, b.code, b.name, b.refund::float8 AS refund, b.refund_usd::float8 AS "refundUsd", b.trip_id, b.refunded_at AS at, b.n FROM (
    SELECT b.*, t.day, (count(*) OVER ())::int AS n FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.organization_id = ${org} AND (${boatId}::text IS NULL OR t.boat_id = ${boatId}) AND b.status = 'cancelled' AND b.agent IS NULL AND b.refund + b.refund_usd > 0 AND b.refunded_at IS NOT NULL) b
    WHERE ${day}::text IS NULL OR b.day = ${day} ORDER BY b.refunded_at DESC, b.id LIMIT 300`;
  // Trips that have ended with passengers who still have to pay: all of them for
  // the owner, those of the boat for a manager, and for everybody what they sold.
  async function owedTo(req){
    const s = req.session, rows = await sql`
      SELECT b.*, b.slip IS NOT NULL AS has_slip, t.day, t.leaves, t.run, x.name AS boat_name, EXISTS (SELECT 1 FROM customers c WHERE c.mobile = b.mobile) AS in_app
      FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id JOIN boats x ON x.id = t.boat_id
      WHERE t.organization_id = ${orgOf(s)} AND t.status = 'done' AND b.status <> 'cancelled' AND b.paid_at IS NULL AND b.agent IS NULL AND b.total + b.total_usd > 0
        AND (${isOwner(s)}::boolean OR (${isLead(s)}::boolean AND t.boat_id = ${req.boatId}) OR b.sold_by = ${await notices.whoOf(s)})
      ORDER BY t.day DESC, t.leaves DESC, b.created_at LIMIT 300`;
    return (await bookingsWhere(rows, null)).map((b, i) => ({ ...b, ...(b.hire && { total: b.due, totalUsd: b.dueUsd }), inApp: rows[i].in_app || rows[i].public, remindedAt: rows[i].reminded_at, trip: { id: rows[i].trip_id, day: rows[i].day, leaves: rows[i].leaves, stops: rows[i].run.stops, boatName: rows[i].boat_name } }));
  }
  async function myParcel(req, id){
    const p = (await sql`SELECT * FROM speed_parcels WHERE id = ${id}`)[0];
    return p && await myTrip(req, p.trip_id) ? p : null;
  }

  const TAKEN = 'One of these seats was just taken. Choose again.', CLOSED = 'Seats on this trip are no longer sold.', GONE = 'This is no longer here.', LEFT = 'This trip has already left.', CHANGED = 'Something changed just now. Try again.';
  // What the database said no to: a seat (or id) already there, or a trip that closed meanwhile.
  const refusal = e => e && ['23505', '40P01'].includes(e.code) ? TAKEN : e && ['23503', '23502'].includes(e.code) ? CLOSED : e && e.code === '22012' ? CHANGED : null;

  // What an agent owes now, and how many seats they keep without having paid.
  const agentNow = (organizationId, mobile) => sql`
    SELECT (SELECT COALESCE(sum(mvr), 0) FROM agent_lines WHERE organization_id = ${organizationId} AND mobile = ${mobile})::float8 AS mvr, (SELECT COALESCE(sum(usd), 0) FROM agent_lines WHERE organization_id = ${organizationId} AND mobile = ${mobile})::float8 AS usd,
      (SELECT count(*) FROM speed_passengers p JOIN speed_bookings b ON b.id = p.booking_id JOIN speed_trips t ON t.id = b.trip_id WHERE b.agent = ${mobile} AND t.organization_id = ${organizationId} AND b.status <> 'cancelled' AND b.hire IS NULL AND b.paid_at IS NULL AND (b.keep_until IS NULL OR b.keep_until > now()))::int AS seats`;
  // Looked at again inside the sale, one sale of this agent at a time, so that
  // two phones together can't go over the limit. Dividing by zero stops it all.
  const agentGuard = (a, data, share, later) => {
    const org = a.organizationId, mvr = data.total - share.mvr, usd = data.totalUsd - share.usd;
    return [
      sql`SELECT pg_advisory_xact_lock(hashtext(${`agent:${org}:${a.mobile}`}))`,
      later ? sql`
        SELECT 1 / (CASE WHEN EXISTS (SELECT 1 FROM agent_links l WHERE l.organization_id = ${org} AND l.mobile = ${a.mobile} AND l.status = 'active' AND l.pay = 'later'
          AND (${mvr}::numeric <= 0 OR ${mvr}::numeric + (SELECT COALESCE(sum(mvr), 0) FROM agent_lines WHERE organization_id = ${org} AND mobile = ${a.mobile}) <= l.owe_mvr + 0.001)
          AND (${usd}::numeric <= 0 OR ${usd}::numeric + (SELECT COALESCE(sum(usd), 0) FROM agent_lines WHERE organization_id = ${org} AND mobile = ${a.mobile}) <= l.owe_usd + 0.001)) THEN 1 ELSE 0 END) AS ok`
      : sql`
        SELECT 1 / (CASE WHEN EXISTS (SELECT 1 FROM agent_links l WHERE l.organization_id = ${org} AND l.mobile = ${a.mobile} AND l.status = 'active' AND ${data.people.length}::int
          + (SELECT count(*) FROM speed_passengers p JOIN speed_bookings b ON b.id = p.booking_id JOIN speed_trips t ON t.id = b.trip_id WHERE b.agent = ${a.mobile} AND t.organization_id = ${org} AND b.status <> 'cancelled' AND b.hire IS NULL AND b.paid_at IS NULL AND (b.keep_until IS NULL OR b.keep_until > now())) <= l.seats) THEN 1 ELSE 0 END) AS ok`,
    ];
  };

  // A request that was saved before: as a booking, or as seats added to one.
  const sentBefore = async id => (await sql`SELECT code, trip_id FROM speed_bookings WHERE id = ${id} OR id = (SELECT booking_id FROM speed_passengers WHERE id = ${`${id}:0`})`)[0];
  // In one order, so two groups wanting the same seats don't wait for each other.
  const seatRows = (t, id, bookingId, data) => [...data.people].sort((a, b) => a.seat - b.seat).flatMap((p, i) => [
    sql`INSERT INTO speed_passengers (id, booking_id, seat, name, visitor, child, infant, id_no, fare, usd) VALUES (${`${id}:${i}`}, ${bookingId}, ${p.seat}, ${p.name}, ${p.visitor}, ${p.child}, ${p.infant}, ${p.idNo ? encryptField(p.idNo, t.organization_id) : null}, ${p.fare}, ${p.usd})`,
    sql`INSERT INTO speed_seats (trip_id, seat, leg, booking_id) SELECT ${t.id}, ${p.seat}, leg, ${bookingId} FROM generate_series(${data.from}::int, ${data.to - 1}::int) AS leg`,
  ]);
  // Saves a booking with its seats, all of it or nothing. Returns { code } or { error }.
  async function sell(t, id, data, { by, soldBy, isPublic, method, paidBy, agent, collect }){
    const share = agent ? agentRules.commission(agent, data.people) : { mvr: 0, usd: 0 }, later = !!agent && method === 'account';
    const layout = JSON.stringify(layoutOf(t)), code = newCode(), paid = !!method || agentRules.round(data.total + data.totalUsd - (collect ? 0 : share.mvr + share.usd)) <= 0;
    const keep = (isPublic || agent) && !paid ? rules.holdUntil(stepOf(t), t.hold_hours, Date.now()) : null;
    try{
      await sql.transaction([
        ...(agent ? agentGuard(agent, data, share, later) : []),
        release(t.id),
        sql`UPDATE speed_trips SET layout = CASE WHEN layout IS NOT NULL AND EXISTS (SELECT 1 FROM speed_seats WHERE trip_id = ${t.id}) THEN layout ELSE ${layout}::jsonb END WHERE id = ${t.id}`,
        sql`INSERT INTO speed_bookings (id, code, trip_id, from_stop, to_stop, name, mobile, total, total_usd, status, keep_until, method, paid_at, paid_by, made_by, public, agent, agent_name, commission, commission_usd, on_account, collect, sold_by, rules)
            SELECT ${id}, ${code}, id, ${data.from}, ${data.to}, ${data.name}, ${data.mobile}, ${data.total}, ${data.totalUsd}, ${keep ? 'held' : 'booked'}, ${keep}::timestamptz, ${method || null}, CASE WHEN ${paid}::boolean THEN now() END, ${paid ? paidBy || by : null}, ${by}, ${!!isPublic}::boolean, ${agent ? agent.mobile : null}, ${agent ? agent.business : null}, ${share.mvr}, ${share.usd}, ${later}::boolean, ${!!collect}::boolean, ${soldBy || null}::text, ${JSON.stringify(rules.ticketRules(t.ticket_rules))}::jsonb
            FROM speed_trips WHERE id = ${t.id} AND status = 'open' AND step <= ${2 * data.from}::int AND run->'stops' = ${JSON.stringify(t.run.stops)}::jsonb`,
        ...seatRows(t, id, id, data),
      ]);
      return { code };
    }catch(e){
      const why = refusal(e);
      if(!why) throw e;
      const same = await sentBefore(id); // the same request, sent again
      return same && same.trip_id === t.id ? { code: same.code } : { error: why };
    }
  }
  // An unpaid booking of the same person, for the same islands on this trip: new
  // seats can go with it. Not once a slip was sent: that is for the old amount.
  const sameWords = v => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
  async function unpaidOf(t, data){
    const rows = await sql`
      SELECT b.id, b.code, b.name, b.public, b.total, b.total_usd, ARRAY(SELECT seat FROM speed_passengers p WHERE p.booking_id = b.id ORDER BY length(seat), seat) AS seats
      FROM speed_bookings b WHERE b.trip_id = ${t.id} AND b.mobile = ${data.mobile} AND b.from_stop = ${data.from} AND b.to_stop = ${data.to} AND b.agent IS NULL
        AND b.status <> 'cancelled' AND b.paid_at IS NULL AND b.slip IS NULL AND (b.keep_until IS NULL OR b.keep_until > now()) ORDER BY b.created_at DESC`;
    return rows.filter(b => sameWords(b.name) === sameWords(data.name));
  }
  // The new seats go into the booking `b`, all of them or none. Like sell().
  async function addSeats(t, id, b, data, isPublic, most, soldBy){
    const keep = isPublic ? rules.holdUntil(stepOf(t), t.hold_hours, Date.now()) : null;
    try{
      await sql.transaction([
        release(t.id),
        // Paid, cancelled or moved meanwhile: dividing by zero stops it all.
        sql`WITH up AS (
              UPDATE speed_bookings b SET total = total + ${data.total}, total_usd = total_usd + ${data.totalUsd}, pay_first = b.pay_first OR ${!!isPublic}::boolean, sold_by = COALESCE(b.sold_by, ${soldBy || null}::text),
                status = CASE WHEN ${!!isPublic}::boolean THEN b.status ELSE 'booked' END, keep_until = CASE WHEN ${!!isPublic}::boolean AND b.status = 'held' THEN ${keep}::timestamptz END
              WHERE b.id = ${b.id} AND b.trip_id = ${t.id} AND b.from_stop = ${data.from} AND b.to_stop = ${data.to} AND b.status <> 'cancelled' AND b.paid_at IS NULL AND b.slip IS NULL
                AND (SELECT count(*) FROM speed_passengers p WHERE p.booking_id = b.id) + ${data.people.length}::int <= ${most}::int
                AND EXISTS (SELECT 1 FROM speed_trips WHERE id = ${t.id} AND status = 'open' AND step <= ${2 * data.from}::int) RETURNING 1)
            SELECT 1 / (SELECT count(*) FROM up)::int AS ok`,
        ...seatRows(t, id, b.id, data),
      ]);
      return { code: b.code };
    }catch(e){
      const why = refusal(e);
      if(!why) throw e;
      const same = await sentBefore(id);
      return same && same.trip_id === t.id ? { code: same.code } : { error: why };
    }
  }
  const closing = set => set.closesMins * 60000, AGENT_MOST = 30; // seats in one booking
  // `more.agent`: the agent who sells and their terms. The rules of a customer
  // count for them too; who they are and what they owe decides the rest.
  async function sellRequest(res, t, body, isPublic, more){
    const agent = more.agent, own = isPublic || !!agent;
    const b = body || {}, sent = () => sentBefore(b.id);
    if(!goodId(b.id)) return no(res, 400, 'Something went wrong. Try again.');
    // The same request sent again, also when the first one was saved while this one was being checked.
    const again = found => found.trip_id === t.id ? res.json({ ok:true, code: found.code }) : no(res, 409, 'Something went wrong. Try again.');
    let found = await sent();
    if(found) return again(found);
    await release(t.id);
    const set = await switches.all();
    if(t.hire) return no(res, 409, WHOLE);
    if(t.status === 'sea') return no(res, 409, LEFT);
    if(Number.isInteger(b.from) && !rules.selling(stepOf(t), b.from, own, Date.now(), closing(set))) return no(res, 409, CLOSED);
    const free = Number.isInteger(b.from) && Number.isInteger(b.to) ? await freeSeats(t, b.from, b.to) : new Set();
    const { data, error, taken } = rules.cleanBooking(b, t.run, free, own, agent ? AGENT_MOST : set.mostSeats);
    if(taken && (found = await sent())) return again(found);
    if(error) return res.status(taken ? 409 : 400).json({ ok:false, taken: !!taken, error });
    // The page asks first (`ask`), then sends `join`: the code of that booking.
    if(!agent && !more.method && (b.ask === true || b.join)){
      const most = isPublic ? set.mostSeats : rules.COUNTER_MAX, codes = isPublic && Array.isArray(b.codes) ? b.codes.slice(0, 20).map(cleanCode) : [];
      // A customer hears only about bookings that are theirs: signed in, or made on this phone.
      const signedIn = isPublic && await more.customer() === data.mobile;
      const list = (await unpaidOf(t, data)).filter(x => (!isPublic || signedIn || codes.includes(x.code)) && x.seats.length + data.people.length <= most);
      if(b.join){
        const old = list.find(x => x.code === cleanCode(b.join));
        if(!old) return (found = await sent()) ? again(found) : no(res, 409, CHANGED);
        const done = await addSeats(t, b.id, old, data, isPublic, most, more.soldBy);
        if(done.error) return res.status(409).json({ ok:false, taken: done.error === TAKEN, error: done.error });
        if(isPublic) notices.fromCustomer(old.id, 'more'); else notices.booking(old.id, 'more');
        return res.json({ ok:true, code: done.code });
      }
      if(list.length){
        const [x] = list;
        return res.status(409).json({ ok:false, error: 'There is already a booking that is not paid yet.', same: { code: x.code, name: x.name, seats: x.seats, total: Number(x.total), totalUsd: Number(x.total_usd) } });
      }
    }
    if(isPublic){
      const open = await sql`SELECT count(*)::int AS n FROM speed_bookings WHERE mobile = ${data.mobile} AND status = 'held'`;
      if(open[0].n >= 3 && (found = await sent())) return again(found);
      if(open[0].n >= 3) return no(res, 429, 'Pay for the seats you already keep first, or cancel them.');
    }
    if(agent){
      if(agent.locals === false && data.people.some(p => !p.visitor)) return no(res, 400, 'You can sell tickets to tourists only on this boat.');
      const [now] = await agentNow(t.organization_id, agent.mobile), share = agentRules.commission(agent, data.people);
      const due = { mvr: data.total - share.mvr, usd: data.totalUsd - share.usd };
      // With `collect` the guest pays the agent first; only then it goes on the
      // account (guestPaid), so until that the seats are kept without payment.
      const collect = b.collect === true, later = !collect && agent.pay === 'later' && b.payNow !== true;
      if(collect && !agent.collect) return no(res, 409, 'This boat does not let guests pay to your account now. Choose the other way to pay.');
      if(collect && !agent.hasBank) return no(res, 409, 'Add your bank account to your business first.');
      if(later && !agentRules.fits(agent, now, due)){
        if(found = await sent()) return again(found);
        return res.status(409).json({ ok:false, over: true, error: 'This goes over what you may owe this company. Pay for this booking now, or settle your account first.' });
      }
      if(!later && now.seats + data.people.length > agent.seats){
        if(found = await sent()) return again(found);
        return no(res, 409, `You can keep ${agent.seats} seats without paying. Pay for the ones you have first.`);
      }
      more = { ...more, collect, method: later ? 'account' : null };
    }
    const done = await sell(t, b.id, data, { isPublic, ...more });
    if(done.error) return res.status(409).json({ ok:false, taken: done.error === TAKEN, error: done.error });
    if(own) notices.fromCustomer(b.id, 'new');
    else notices.booking(b.id, more.method || data.total + data.totalUsd === 0 ? 'issued' : 'booked');
    res.json({ ok:true, code: done.code });
  }

  /* ---------------- A guest who pays the agent ---------------- */
  const guestBooking = async (mobile, code) => (await sql`SELECT *, slip IS NOT NULL AS has_slip FROM speed_bookings WHERE code = ${cleanCode(code)} AND agent = ${mobile} AND collect`)[0];
  const MOVED_ON = 'Someone else just changed this. Look at it again.';
  // The agent has the guest's money. When they pay the boat later and this fits
  // what they may owe, the ticket comes at once and goes on their account.
  // Otherwise they pay the boat now, and the seats are kept for that.
  async function guestPaid(res, mobile, code, by){
    const b = await guestBooking(mobile, code);
    if(!b) return no(res, 404, GONE);
    if(b.guest_paid_at) return res.json({ ok:true, issued: !!b.paid_at });
    const t = await tripRow(b.trip_id), org = t.organization_id, mvr = agentRules.round(b.total - b.commission), usd = agentRules.round(b.total_usd - b.commission_usd);
    const keep = t.status === 'open' && leavesAt(t) > Date.now() ? rules.holdUntil(stepOf(t), t.hold_hours, Date.now()) : null;
    const [, done] = await sql.transaction([
      sql`SELECT pg_advisory_xact_lock(hashtext(${`agent:${org}:${mobile}`}))`,
      sql`
        WITH now AS (SELECT ${mvr + usd <= 0}::boolean AS nothing, EXISTS (SELECT 1 FROM agent_links l WHERE l.organization_id = ${org} AND l.mobile = ${mobile} AND l.status = 'active' AND l.pay = 'later'
          AND (${mvr}::numeric <= 0 OR ${mvr}::numeric + (SELECT COALESCE(sum(mvr), 0) FROM agent_lines WHERE organization_id = ${org} AND mobile = ${mobile}) <= l.owe_mvr + 0.001)
          AND (${usd}::numeric <= 0 OR ${usd}::numeric + (SELECT COALESCE(sum(usd), 0) FROM agent_lines WHERE organization_id = ${org} AND mobile = ${mobile}) <= l.owe_usd + 0.001)) AS fits)
        UPDATE speed_bookings b SET guest_paid_at = now(), guest_refused = false,
          paid_at = CASE WHEN b.slip IS NULL AND (nothing OR fits) THEN now() END, paid_by = CASE WHEN b.slip IS NULL AND (nothing OR fits) THEN ${by} END,
          method = CASE WHEN b.slip IS NULL AND NOT nothing AND fits THEN 'account' END, on_account = b.slip IS NULL AND NOT nothing AND fits,
          status = CASE WHEN b.slip IS NULL AND (nothing OR fits) THEN 'booked' ELSE b.status END, keep_until = CASE WHEN b.slip IS NULL AND NOT nothing AND NOT fits THEN ${keep}::timestamptz END
        FROM now WHERE b.id = ${b.id} AND b.collect AND b.status <> 'cancelled' AND b.paid_at IS NULL AND b.guest_paid_at IS NULL AND (b.keep_until IS NULL OR b.keep_until > now()) RETURNING b.paid_at`,
    ]);
    if(!done.length){ // a second tap at the same moment: the first one did it
      const again = await guestBooking(mobile, code);
      return again && again.guest_paid_at ? res.json({ ok:true, issued: !!again.paid_at }) : no(res, 409, MOVED_ON);
    }
    notices.guest(b.id, done[0].paid_at ? 'issued' : 'got');
    res.json({ ok:true, issued: !!done[0].paid_at });
  }
  async function guestRefused(res, mobile, code){
    const b = await guestBooking(mobile, code), t = b && await tripRow(b.trip_id);
    if(!b) return no(res, 404, GONE);
    const keep = b.status === 'held' ? rules.holdUntil(stepOf(t), t.hold_hours, Date.now()) : null;
    const done = await sql`UPDATE speed_bookings SET guest_slip = NULL, guest_refused = true, keep_until = ${keep}::timestamptz WHERE id = ${b.id} AND guest_slip IS NOT NULL AND guest_paid_at IS NULL AND paid_at IS NULL AND status <> 'cancelled' RETURNING id`;
    if(!done.length) return no(res, 409, MOVED_ON);
    notices.guest(b.id, 'refused');
    res.json({ ok:true });
  }

  /* ---------------- Finding a trip, for customers and agents ---------------- */
  // `trips(date)` gives the trips this person may book, of one day or all.
  function stopNames(trips){
    const names = new Map();
    for(const t of trips) for(const s of t.run.stops) if(!names.has(rules.plain(s))) names.set(rules.plain(s), s);
    return [...names.values()].sort((a, b) => a.localeCompare(b));
  }
  // Whose prices an agent sees: tourists first, or tourists only.
  const whoFor = link => link.locals === false ? 'tourists' : 'both';
  // `may(trip, from, to)`: are they allowed to book this part of the trip?
  async function findTrips(req, res, trips, may = () => true){
    const date = dateOf(req.query.day), a = rules.plain(req.query.from), b = rules.plain(req.query.to);
    if(!date || Number.isNaN(date) || !a || !b) return no(res, 400, 'Choose where you go and the day.');
    await releaseAll();
    const closes = closing(await switches.all());
    const going = list => list.map(t => ({ t, from: t.run.stops.map(rules.plain).indexOf(a), to: t.run.stops.map(rules.plain).indexOf(b) }))
      .filter(x => x.from >= 0 && x.to > x.from && may(x.t, x.from, x.to) && rules.selling(stepOf(x.t), x.from, true, Date.now(), closes));
    const found = going(await trips(date));
    // Nothing that day: the nearest days with this trip.
    const next = found.length ? [] : [...new Set(going(await trips(null)).map(x => x.t.day))].sort((x, y) => Math.abs(Date.parse(x) - Date.parse(date)) - Math.abs(Date.parse(y) - Date.parse(date))).slice(0, 4).sort();
    res.json({ ok:true, next, trips: await Promise.all(found.map(async ({ t, from, to }) => ({ id: t.id, boatName: t.boat_name, day: t.day, leaves: t.leaves, stops: t.run.stops, from, to, fare: t.run.fares[`${from}-${to}`], ...(t.locals !== undefined && { who: whoFor(t) }), left: (await freeSeats(t, from, to)).size }))) });
  }
  // One trip with its free seats; `agent` are the terms of the agent who looks.
  async function showSeats(req, res, t, agent){
    await release(t.id);
    const from = Number(req.query.from), to = Number(req.query.to), set = await switches.all();
    if(!(from >= 0 && from < to && to < t.run.stops.length)) return no(res, 404, 'This trip is no longer here.');
    if(!rules.selling(stepOf(t), from, true, Date.now(), closing(set))) return no(res, 409, CLOSED);
    const seen = await tripRow(t.id);
    const [now] = agent ? await agentNow(t.organization_id, agent.mobile) : [];
    res.json({ ok:true, trip: { id: t.id, boatName: t.boat_name, day: t.day, leaves: t.leaves, stops: t.run.stops, from, to, fare: t.run.fares[`${from}-${to}`], childPct: t.run.childPct, ages: t.run.ages, off: t.run.off, layout: layoutOf(seen), taken: [...new Set([...await takenSeats(t.id, from, to), ...heldSeats(seen)])], holdHours: t.hold_hours, most: agent ? AGENT_MOST : set.mostSeats, rules: rules.ticketRules(t.ticket_rules),
      ...(agent && { who: whoFor(agent), terms: { pay: agent.pay, collect: agent.collect && agent.hasBank, commOn: agent.commOn, kind: agent.kind, comm: agent.comm, commUsd: agent.commUsd, limit: agent.limit, limitUsd: agent.limitUsd, owed: agentRules.round(now.mvr), owedUsd: agentRules.round(now.usd) } }) } });
  }

  // The day to open the list of trips on: today, or the day of the next trip
  // when none of today's still goes. `skipped` says why today is not shown.
  async function firstDay(s, boatId, me, now){
    const rows = await sql`
      SELECT t.day, t.leaves, t.status, t.step FROM speed_trips t
      WHERE t.organization_id = ${orgOf(s)} AND (${isOwner(s)}::boolean OR (t.boat_id = ${boatId} AND NOT (${me.deck}::boolean AND (COALESCE(jsonb_exists(t.crew->'off', ${me.id}), false) OR t.id = ANY(${me.away}::text[])))) OR jsonb_exists(t.crew->'add', ${me.id}))
        AND (t.day = ${now} OR t.status = 'sea' OR (t.day > ${now} AND t.status = 'open')) ORDER BY t.day, t.leaves LIMIT 200`;
    const next = rows.find(t => t.status === 'sea' || (t.status === 'open' && !rules.overdue(t))), here = rows.filter(t => t.day === now);
    if(!next || next.status === 'sea' || next.day <= now) return { day: now };
    return { day: next.day, skipped: !here.length ? 'none' : here.every(t => t.status === 'cancelled') ? 'cancelled' : 'over' };
  }

  // Seats booked by the boat are paid by a signed-in customer. A visitor's
  // number from abroad gets no text messages, so there the link is enough.
  const asksSignIn = async (req, b) => b.agent ? (await auth.customerOf(req)) !== b.agent : !b.public && /^[79]\d{6}$/.test(b.mobile) && !(await auth.customerOf(req));
  const hires = createHires({ sql, auth, notices, switches, allowOf, tripRow, newCode, cleanCode, refusal, boatsFor, agentGuard, agentNow, asksSignIn, releaseAll, tripMoved: (...x) => changes.tripMoved(...x) });
  const changes = createTicketChanges({ sql, auth, notices, switches, encryptField, decryptField, tripRow, stepOf, layoutOf, freeSeats, heldSeats, takenSeats, release, releaseAll, refusal, closing, keepFilled, showTrip, myTrip, myBooking, cancelBooking: (...x) => cancelBooking(...x), cleanCode, newCode, sellers });
  function addRoutes(app){
    const base = '/api/speed/:boatId';
    hires.addRoutes(app, base);
    app.get(base, requireBoat(...EVERYONE), answer(async (req, res) => {
      const { session: s, boatId } = req, org = orgOf(s), date = dateOf(req.query.day), now = today(), chosen = !!date && !Number.isNaN(date);
      await keepFilled(org); await releaseAll(); await closeOverdue(org); await hires.endLate();
      const me = await personOf(s), first = chosen ? { day: date } : await firstDay(s, boatId, me, now), show = first.day;
      const [can, boats, orgs, routes, schedules, trips, slips, back, later] = await Promise.all([
        allowOf(s, boatId),
        boatsFor(s, boatId),
        sql`SELECT sells, hold_hours, board_mins, board_unpaid, ticket_rules FROM organizations WHERE id = ${org}`,
        sql`SELECT id, data FROM speed_routes WHERE organization_id = ${org} AND NOT gone ORDER BY created_at`,
        sql`SELECT * FROM speed_schedules WHERE organization_id = ${org} AND (${isOwner(s)}::boolean OR boat_id = ${boatId}) AND (to_day IS NULL OR to_day >= ${now}) ORDER BY leaves`,
        sql`SELECT t.*, b.name AS boat_name, b.seats, b.reserved AS boat_reserved, EXISTS (SELECT 1 FROM speed_seats x WHERE x.trip_id = t.id) AS sold FROM speed_trips t JOIN boats b ON b.id = t.boat_id
            WHERE t.organization_id = ${org} AND (${isOwner(s)}::boolean OR (t.boat_id = ${boatId} AND NOT (${me.deck}::boolean AND (COALESCE(jsonb_exists(t.crew->'off', ${me.id}), false) OR t.id = ANY(${me.away}::text[])))) OR jsonb_exists(t.crew->'add', ${me.id})) AND (t.day = ${show} OR (t.status = 'sea' AND ${show} = ${now})) ORDER BY t.day, t.leaves, b.name`,
        sql`SELECT b.id, b.code, b.name, b.agent_name AS "agentName", (CASE WHEN b.got_at IS NOT NULL THEN b.total - b.commission - b.deposit WHEN b.deposit > 0 THEN b.deposit ELSE b.total - b.commission END)::float8 AS total, (CASE WHEN b.got_at IS NOT NULL THEN b.total_usd - b.commission_usd - b.deposit_usd WHEN b.deposit_usd > 0 THEN b.deposit_usd ELSE b.total_usd - b.commission_usd END)::float8 AS "totalUsd", b.trip_id FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.organization_id = ${org} AND (${isOwner(s)}::boolean OR (t.boat_id = ${boatId} AND NOT (${me.deck}::boolean AND (COALESCE(jsonb_exists(t.crew->'off', ${me.id}), false) OR t.id = ANY(${me.away}::text[])))) OR jsonb_exists(t.crew->'add', ${me.id})) AND b.status <> 'cancelled' AND b.paid_at IS NULL AND b.slip IS NOT NULL ORDER BY b.created_at LIMIT 50`,
        sql`SELECT b.id, b.code, b.name, b.refund::float8 AS refund, b.refund_usd::float8 AS "refundUsd", b.trip_id, b.refund_to IS NOT NULL AS asked, b.ended = 'trip' AS choosing FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.organization_id = ${org} AND (${isOwner(s)}::boolean OR t.boat_id = ${boatId}) AND b.status = 'cancelled' AND b.refund + b.refund_usd > 0 AND b.refunded_at IS NULL ORDER BY b.refund_to IS NULL, b.created_at LIMIT 50`,
        me.deck ? sql`SELECT t.id, t.day, t.leaves, t.run, b.name AS boat_name FROM speed_trips t JOIN boats b ON b.id = t.boat_id WHERE t.organization_id = ${org} AND t.status = 'open' AND t.day >= ${now} AND t.day <> ${show}
            AND ((t.boat_id = ${boatId} AND NOT COALESCE(jsonb_exists(t.crew->'off', ${me.id}), false) AND NOT t.id = ANY(${me.away}::text[])) OR jsonb_exists(t.crew->'add', ${me.id})) ORDER BY t.day, t.leaves LIMIT 10` : [],
      ]);
      const set = await switches.all(), tight = isLead(s) ? await hires.clashes(org, isOwner(s) ? boats : boats.filter(b => b.id === boatId)) : [];
      res.json({
        ok:true, tight, hires: can.hire ? await hires.forHome(org, isOwner(s) ? null : boatId) : undefined, today: now, day: show, skipped: first.skipped, can, canSell: can.sell, counterOpen: set.boatTickets, customersOpen: set.customerTickets, sells: orgs[0].sells, holdHours: orgs[0].hold_hours, boardMins: orgs[0].board_mins, deck: me.deck || undefined, boardUnpaid: orgs[0].board_unpaid, ticketRules: rules.ticketRules(orgs[0].ticket_rules), ...(isLead(s) && { late: await changes.lateTrips(org, isOwner(s) ? null : boatId) }), changes: can.sell ? await changes.toCheck(org, isOwner(s) ? null : boatId) : [],
        boats: boats.map(b => ({ id: b.id, name: b.name, places: b.places || [], parcels: b.parcels, ahead: b.days_ahead, layout: b.seats, seats: rules.seatList(b.seats).length, passengers: (b.fleet && b.fleet.passengers) || 0 })),
        routes: routes.map(r => ({ id: r.id, ...r.data })),
        schedules: schedules.map(x => ({ id: x.id, boatId: x.boat_id, routeId: x.route_id, back: x.back, days: x.days, leaves: x.leaves, from: x.from_day, to: x.to_day })),
        trips: (await withNumbers(trips)).map((x, i) => ({ ...x, otherCrew: crewChanged(trips[i]) })),
        mine: later.map(t => ({ id: t.id, day: t.day, leaves: t.leaves, stops: t.run.stops, boatName: t.boat_name })), slips: can.sell ? slips : [], refunds: isLead(s) ? back : [], refunded: isLead(s) ? (list => ({ n: list.length ? list[0].n : 0, last: list }))(await refundedOf(org, isOwner(s) ? null : boatId, show)) : undefined, owed: can.sell ? (list => ({ n: list.length, total: agentRules.round(list.reduce((n, b) => n + b.total, 0)), totalUsd: agentRules.round(list.reduce((n, b) => n + b.totalUsd, 0)) }))(await owedTo(req)) : undefined,
      });
    }));

    app.put(`${base}/seats`, requireBoat('owner'), answer(async (req, res) => {
      const boat = (await sql`SELECT kind, fleet FROM boats WHERE id = ${req.boatId}`)[0];
      if(boat.kind !== 'speedboat') return no(res, 400, 'Only a speedboat has seats.');
      const given = req.body && req.body.passengers, passengers = given === undefined ? (boat.fleet && boat.fleet.passengers) || 0 : number(given, 500, 0);
      if(Number.isNaN(passengers)) return no(res, 400, 'Check the numbers.');
      const { data, error } = rules.cleanSeats(req.body, passengers);
      if(error) return no(res, 400, error);
      await sql`UPDATE boats SET seats = ${JSON.stringify(data)}::jsonb, fleet = COALESCE(fleet, '{}'::jsonb) || jsonb_build_object('passengers', ${passengers}::int) WHERE id = ${req.boatId}`;
      res.json({ ok:true, seats: rules.seatList(data).length });
    }));
    app.put(`${base}/places`, requireBoat(...LEADS), answer(async (req, res) => {
      const given = req.body && req.body.places, words = v => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
      if(!Array.isArray(given) || given.length > 60) return no(res, 400, 'Something went wrong. Try again.');
      const places = given.map(p => ({ stop: words(p && p.stop), place: words(p && p.place) })).filter(p => p.stop);
      if(places.some(p => p.stop.length > 80 || p.place.length > 120)) return no(res, 400, 'That is too long.');
      const [boat] = await sql`SELECT places FROM boats WHERE id = ${req.boatId} AND kind = 'speedboat'`;
      if(!boat) return no(res, 400, 'Only for a speedboat.');
      // The islands that are not named keep what they have; an empty place is taken off.
      const all = [...(boat.places || []).filter(p => !places.some(x => rules.sameStop(x.stop, p.stop))), ...places.filter(p => p.place)];
      await sql`UPDATE boats SET places = ${JSON.stringify(all)}::jsonb WHERE id = ${req.boatId}`;
      res.json({ ok:true });
    }));
    // Seats nobody can book: on every trip of the boat, or on chosen ones.
    const aheadOf = boatId => sql`
      SELECT t.*, b.name AS boat_name, b.seats, b.reserved AS boat_reserved, EXISTS (SELECT 1 FROM speed_seats x WHERE x.trip_id = t.id) AS sold,
             ARRAY(SELECT DISTINCT seat FROM speed_seats x WHERE x.trip_id = t.id) AS booked
      FROM speed_trips t JOIN boats b ON b.id = t.boat_id WHERE t.boat_id = ${boatId} AND t.hire IS NULL AND t.status = 'open' AND t.step = 0 AND t.day >= ${today()} ORDER BY t.day, t.leaves LIMIT 1000`;
    app.get(`${base}/reserved`, requireBoat(...LEADS), answer(async (req, res) => {
      await keepFilled(orgOf(req.session)); await releaseAll(); await closeOverdue(orgOf(req.session));
      const [boat] = await sql`SELECT name, seats, reserved FROM boats WHERE id = ${req.boatId} AND kind = 'speedboat'`;
      if(!boat) return no(res, 400, 'Only for a speedboat.');
      const trips = (await aheadOf(req.boatId)).filter(t => !rules.overdue(t));
      res.json({ ok:true, boat: { name: boat.name, layout: boat.seats, reserved: boat.reserved || [] }, trips: trips.map(t => {
        const list = rules.seatList(layoutOf(t)), there = new Set(list.map(s => s.key));
        return { id: t.id, day: t.day, leaves: t.leaves, stops: t.run.stops, layout: layoutOf(t), reserved: heldKeys(t).filter(k => there.has(k)), own: !!t.reserved, booked: list.filter(s => t.booked.includes(s.n)).map(s => s.key) };
      }) });
    }));
    app.put(`${base}/reserved`, requireBoat(...LEADS), answer(async (req, res) => {
      const b = req.body || {}, seats = Array.isArray(b.seats) ? [...new Set(b.seats)] : null, ids = b.trips === null ? null : Array.isArray(b.trips) ? [...new Set(b.trips)] : undefined;
      if(!seats || seats.length > 200 || ids === undefined || (ids && (!ids.length || ids.length > 1000 || ids.some(x => typeof x !== 'string')))) return no(res, 400, 'Something went wrong. Try again.');
      const [boat] = await sql`SELECT seats, reserved FROM boats WHERE id = ${req.boatId} AND kind = 'speedboat'`;
      if(!boat || !boat.seats) return no(res, 400, 'Set up this boat\u2019s seats first.');
      const chosen = ids ? (await aheadOf(req.boatId)).filter(t => ids.includes(t.id) && !rules.overdue(t)) : [];
      if(ids && chosen.length !== ids.length) return no(res, 409, 'One of these trips has left or was cancelled. Look at the trips again.');
      const known = new Set([boat.seats, ...chosen.map(layoutOf)].flatMap(l => rules.seatList(l).map(s => s.key)));
      if(!seats.every(k => known.has(k))) return no(res, 409, 'The seats of this boat were changed. Open this page again.');
      const list = JSON.stringify(seats.sort());
      if(!ids) await sql.transaction([
        sql`UPDATE boats SET reserved = ${list}::jsonb WHERE id = ${req.boatId}`,
        sql`UPDATE speed_trips SET reserved = NULL WHERE boat_id = ${req.boatId} AND status = 'open' AND step = 0 AND reserved IS NOT NULL`,
      ]);
      else await sql`UPDATE speed_trips SET reserved = ${list}::jsonb WHERE id = ANY(${ids}::text[]) AND boat_id = ${req.boatId} AND status = 'open' AND step = 0`;
      res.json({ ok:true });
    }));
    app.put(`${base}/parcels`, requireBoat('owner'), answer(async (req, res) => {
      const on = req.body && req.body.on;
      if(typeof on !== 'boolean') return no(res, 400, 'Something went wrong. Try again.');
      if(!(await sql`UPDATE boats SET parcels = ${on}::boolean WHERE id = ${req.boatId} AND kind = 'speedboat' RETURNING id`).length) return no(res, 400, 'Only for a speedboat.');
      res.json({ ok:true });
    }));
    app.put(`${base}/ahead`, requireBoat(...LEADS), answer(async (req, res) => {
      const days = req.body && req.body.days;
      if(!rules.DAYS_AHEAD.includes(days)) return no(res, 400, 'Something went wrong. Try again.');
      if(!(await sql`UPDATE boats SET days_ahead = ${days} WHERE id = ${req.boatId} AND kind = 'speedboat' RETURNING id`).length) return no(res, 400, 'Only for a speedboat.');
      // Fewer days: later trips go again, but not one that was booked or changed by hand.
      await sql`
        DELETE FROM speed_trips t USING speed_schedules s WHERE s.id = t.schedule_id AND t.boat_id = ${req.boatId} AND t.day > ${maldivesDay(Date.now() + days * 86400000)} AND t.id = md5(s.id || t.day) AND t.leaves = s.leaves
          AND t.status = 'open' AND t.step = 0 AND t.crew IS NULL AND t.reserved IS NULL AND NOT EXISTS (SELECT 1 FROM speed_bookings WHERE trip_id = t.id)
          AND NOT EXISTS (SELECT 1 FROM speed_changes WHERE trip_id = t.id) AND NOT EXISTS (SELECT 1 FROM speed_parcels WHERE trip_id = t.id)`;
      await fillTrips(orgOf(req.session));
      res.json({ ok:true });
    }));
    app.put(`${base}/sales`, requireBoat('owner'), answer(async (req, res) => {
      const { holdHours = null, boardMins = null } = req.body || {};
      if((holdHours === null) === (boardMins === null) || (holdHours !== null && !rules.HOLD_HOURS.includes(holdHours)) || (boardMins !== null && !rules.BOARD_MINS.includes(boardMins))) return no(res, 400, 'Something went wrong. Try again.');
      await sql`UPDATE organizations SET hold_hours = COALESCE(${holdHours}::int, hold_hours), board_mins = COALESCE(${boardMins}::int, board_mins) WHERE id = ${orgOf(req.session)}`;
      res.json({ ok:true });
    }));

    app.put(`${base}/rules`, requireBoat('owner'), answer(async (req, res) => {
      const { data, error } = rules.cleanTicketRules(req.body);
      if(error) return no(res, 400, error);
      await sql`UPDATE organizations SET ticket_rules = ${JSON.stringify(data)}::jsonb WHERE id = ${orgOf(req.session)}`;
      res.json({ ok:true });
    }));
    changes.addRoutes(app, base);
    // The boats that are boarding right now, for whoever may board their passengers.
    // `next`: in how many milliseconds the next one starts, when that is today.
    // `sea`: the trips at sea, of speedboats and of cargo boats, for everybody who may see them.
    app.get(`${base}/boarding`, requireBoat(...EVERYONE), answer(async (req, res) => {
      const { session: s, boatId } = req, can = await allowOf(s, boatId), now = Date.now(), day = n => new Date(now + (5 + n * 24) * 3600000).toISOString().slice(0, 10);
      const away = await sql`SELECT * FROM sailings WHERE organization_id = ${orgOf(s)} AND status = 'sea' AND (day = '' OR day >= ${day(-14)}) ORDER BY day, leaves, boat_name`, sea = [];
      for(const t of away) if(await mayOpen(req, t)) sea.push({ id: t.id, boatId: t.boat_id, boatName: t.boat_name, kind: t.kind, stops: t.stops, at: t.at_stop || undefined, next: t.next_stop || undefined });
      if(!can.board) return res.json({ ok:true, off: true, trips: [], sea });
      const me = await personOf(s), rows = await sql`
        SELECT t.*, b.name AS boat_name, o.board_mins, o.board_unpaid FROM speed_trips t JOIN boats b ON b.id = t.boat_id JOIN organizations o ON o.id = t.organization_id
        WHERE t.organization_id = ${orgOf(s)} AND t.status = 'open' AND t.step = 0 AND t.day IN (${day(-1)}, ${day(0)}, ${day(1)}) AND (${isOwner(s)}::boolean OR t.boat_id = ${boatId} OR jsonb_exists(t.crew->'add', ${me.id})) ORDER BY t.day, t.leaves, b.name`;
      const live = rows.filter(t => !rules.overdue(t)), on = [];
      for(const t of live) if(rules.boardingOpen(stepOf(t), t.board_mins, now) && await mayOpen(req, t)) on.push(t);
      const counts = on.length ? await sql`SELECT b.trip_id, count(p.id)::int AS sold, count(p.boarded_at)::int AS boarded FROM speed_bookings b JOIN speed_passengers p ON p.booking_id = b.id WHERE b.trip_id = ANY(${on.map(t => t.id)}::text[]) AND b.status <> 'cancelled' GROUP BY b.trip_id` : [];
      const starts = live.map(t => rules.boardsAt(stepOf(t), t.board_mins) - now).filter(n => n > 0);
      res.json({ ok:true, sea, next: starts.length ? Math.min(...starts) : undefined, trips: on.map(t => { const n = counts.find(x => x.trip_id === t.id) || { sold: 0, boarded: 0 }; return { id: t.id, boatId: t.boat_id, boatName: t.boat_name, stops: t.run.stops, day: t.day, leaves: t.leaves, sold: n.sold, boarded: n.boarded }; }) });
    }));
    app.put(`${base}/boarding`, requireBoat(...LEADS), answer(async (req, res) => {
      const { unpaid } = req.body || {};
      if(typeof unpaid !== 'boolean') return no(res, 400, 'Something went wrong. Try again.');
      await sql`UPDATE organizations SET board_unpaid = ${unpaid} WHERE id = ${orgOf(req.session)}`;
      res.json({ ok:true });
    }));

    /* Routes belong to the owner; every boat can use them */
    app.put(`${base}/routes/:routeId`, requireBoat('owner'), answer(async (req, res) => {
      const org = orgOf(req.session), id = req.params.routeId, { data, error } = rules.cleanRoute(req.body);
      if(!goodId(id)) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      const old = (await sql`SELECT organization_id, data FROM speed_routes WHERE id = ${id}`)[0];
      if(old && old.organization_id !== org) return no(res, 409, 'Something went wrong. Try again.');
      // A page opened before routes had times would wipe them.
      if(old && old.data.mins && req.body.mins === undefined) Object.assign(data, { mins: old.data.mins, stay: old.data.stay });
      const sameNames = old && JSON.stringify(old.data.stops) === JSON.stringify(data.stops), noAtoll = !sameNames && rules.atollMissing(data.stops);
      if(noAtoll) return no(res, 400, noAtoll);
      // A page opened before children had prices of their own would wipe them.
      if(old && old.data.ages && !data.ages) return no(res, 409, 'The app was updated. Close it, open it again and change the prices.');
      const ahead = JSON.stringify(rules.direction(data, false)), back = JSON.stringify(rules.direction(data, true));
      const other = !!old && !rules.sameIslands(old.data.stops, data.stops), was = old ? old.data.stops : data.stops, wasBack = [...was].reverse();
      const save = sql`
        INSERT INTO speed_routes (id, organization_id, data, ahead, back) VALUES (${id}, ${org}, ${JSON.stringify(data)}::jsonb, ${ahead}::jsonb, ${back}::jsonb)
        ON CONFLICT (id) DO UPDATE SET data = ${JSON.stringify(data)}::jsonb, ahead = ${ahead}::jsonb, back = ${back}::jsonb`;
      // New prices count for tickets sold from now on; sold ones keep theirs. With
      // other islands, or in another order, a trip that somebody booked or sent a
      // parcel on stays as it is: a ticket says from which stop to which.
      const [,, , { kept }] = (await sql.transaction([
        sql`SELECT id FROM speed_trips WHERE route_id = ${id} AND status IN ('open', 'sea') ORDER BY id FOR UPDATE`,
        save,
        sql`UPDATE speed_trips t SET run = CASE WHEN back THEN ${back}::jsonb ELSE ${ahead}::jsonb END WHERE route_id = ${id}
          AND CASE WHEN ${other}::boolean THEN status = 'open' AND step = 0 AND NOT EXISTS (SELECT 1 FROM speed_bookings WHERE trip_id = t.id) AND NOT EXISTS (SELECT 1 FROM speed_changes WHERE trip_id = t.id) AND NOT EXISTS (SELECT 1 FROM speed_parcels WHERE trip_id = t.id)
            ELSE status IN ('open', 'sea') AND run->'stops' = CASE WHEN back THEN ${JSON.stringify(wasBack)}::jsonb ELSE ${JSON.stringify(was)}::jsonb END END`,
        sql`SELECT count(*)::int AS kept FROM speed_trips WHERE route_id = ${id} AND status IN ('open', 'sea') AND run->'stops' <> CASE WHEN back THEN ${back}::jsonb ELSE ${ahead}::jsonb END->'stops'`,
      ])).map((x, i) => i === 3 ? x[0] : x);
      res.json({ ok:true, kept: other ? kept : 0 });
    }));
    app.delete(`${base}/routes/:routeId`, requireBoat('owner'), answer(async (req, res) => {
      const id = req.params.routeId, mine = await sql`SELECT id FROM speed_routes WHERE id = ${id} AND organization_id = ${orgOf(req.session)}`;
      if(!mine.length) return res.json({ ok:true });
      await sql`DELETE FROM speed_schedules WHERE route_id = ${id}`;
      await dropEmptyTrips('route', id);
      await sql`UPDATE speed_routes SET gone = true WHERE id = ${id}`; // trips already sold keep it
      res.json({ ok:true });
    }));

    // Can the boat be there in time? If not, it is asked first; `anyway` is their yes.
    async function fitsIn(req, res, t){
      const org = orgOf(req.session), bad = await hires.fits(org, t);
      if(!bad) return true;
      if(bad.hired) no(res, 400, HIRED);
      else if(req.body.anyway === true){ await hires.keep(org, bad.keys); return true; }
      else res.status(409).json({ ok:false, error: 'The boat can\u2019t be there in time. Choose another time.', tight: bad.tight });
      return false;
    }
    // The boat and route a schedule or trip is for.
    async function boatAndRoute(req, res){
      const b = req.body || {}, s = req.session, boat = (await boatsFor(s, req.boatId)).find(x => x.id === b.boatId);
      const route = (await sql`SELECT * FROM speed_routes WHERE id = ${String(b.routeId || '')} AND organization_id = ${orgOf(s)} AND NOT gone`)[0];
      if(!boat) no(res, 400, 'Choose the boat.');
      else if(!boat.seats) no(res, 400, 'Set up this boat\u2019s seats first.');
      else if(!route) no(res, 400, 'Choose the route.');
      else return { boat, route };
      return null;
    }
    const BUSY = 'This boat already has a trip at that time.', PASSED = 'This time has passed. Choose another day or time.';
    const OVER = 'The departure time passed more than 1 hour ago. The owner or a manager can change the departure or cancel the trip.';
    // requireBoat looks at the path first, so body.boatId is only the boat chosen in the form.
    app.put(`${base}/schedules/:scheduleId`, requireBoat(...LEADS), answer(async (req, res) => {
      const s = req.session, org = orgOf(s), id = req.params.scheduleId, { data, error } = rules.cleanSchedule(req.body);
      if(!goodId(id)) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      const old = (await sql`SELECT organization_id, boat_id FROM speed_schedules WHERE id = ${id}`)[0];
      if(old && (old.organization_id !== org || (!isOwner(s) && old.boat_id !== req.boatId))) return no(res, 403, 'You don\u2019t have access to this.');
      const use = await boatAndRoute(req, res);
      if(!use) return;
      const same = await sql`SELECT days, from_day, to_day FROM speed_schedules WHERE boat_id = ${use.boat.id} AND leaves = ${data.leaves} AND id <> ${id}`;
      if(same.some(x => x.days.some(d => data.days.includes(d)) && (!x.to_day || x.to_day >= data.from) && (!data.to || data.to >= x.from_day))) return no(res, 400, BUSY);
      await sql`
        INSERT INTO speed_schedules (id, organization_id, boat_id, route_id, back, days, leaves, from_day, to_day)
        VALUES (${id}, ${org}, ${use.boat.id}, ${use.route.id}, ${data.back}, ${JSON.stringify(data.days)}::jsonb, ${data.leaves}, ${data.from}, ${data.to})
        ON CONFLICT (id) DO UPDATE SET boat_id = ${use.boat.id}, route_id = ${use.route.id}, back = ${data.back}, days = ${JSON.stringify(data.days)}::jsonb, leaves = ${data.leaves}, from_day = ${data.from}, to_day = ${data.to}`;
      const kept = await sql`SELECT day, reserved FROM speed_trips WHERE schedule_id = ${id} AND boat_id = ${use.boat.id} AND reserved IS NOT NULL AND status = 'open' AND day >= ${today()}`;
      await dropEmptyTrips('schedule', id);
      await fillTrips(org);
      // The trips are made again: their own reserved seats stay reserved.
      if(kept.length) await sql`UPDATE speed_trips t SET reserved = k.reserved FROM jsonb_to_recordset(${JSON.stringify(kept)}::jsonb) AS k(day text, reserved jsonb) WHERE t.schedule_id = ${id} AND t.day = k.day AND t.status = 'open'`;
      res.json({ ok:true });
    }));
    app.delete(`${base}/schedules/:scheduleId`, requireBoat(...LEADS), answer(async (req, res) => {
      const s = req.session, gone = await sql`DELETE FROM speed_schedules WHERE id = ${req.params.scheduleId} AND organization_id = ${orgOf(s)} AND (${isOwner(s)}::boolean OR boat_id = ${req.boatId}) RETURNING id`;
      if(gone.length) await dropEmptyTrips('schedule', req.params.scheduleId);
      res.json({ ok:true });
    }));

    app.post(`${base}/trips`, requireBoat(...LEADS), answer(async (req, res) => {
      const b = req.body || {}, { data, error } = rules.cleanTrip(b, today());
      if(!goodId(b.id)) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      if(rules.overdue({ status: 'open', step: 0, ...data })) return no(res, 400, PASSED);
      const use = await boatAndRoute(req, res);
      if(!use) return;
      if((await sql`SELECT id FROM speed_trips WHERE boat_id = ${use.boat.id} AND day = ${data.day} AND leaves = ${data.leaves} AND status <> 'cancelled' AND id <> ${b.id}`).length) return no(res, 400, BUSY);
      if(!(await fitsIn(req, res, { id: b.id, boat_id: use.boat.id, day: data.day, leaves: data.leaves, run: rules.direction(use.route.data, data.back) }))) return;
      await sql`
        INSERT INTO speed_trips (id, organization_id, boat_id, route_id, back, run, day, leaves)
        VALUES (${b.id}, ${orgOf(req.session)}, ${use.boat.id}, ${use.route.id}, ${data.back}, ${JSON.stringify(rules.direction(use.route.data, data.back))}::jsonb, ${data.day}, ${data.leaves}) ON CONFLICT (id) DO NOTHING`;
      const made = await tripRow(b.id);
      if(made && made.organization_id === orgOf(req.session)) notices.newTrip(made, req.session);
      res.json({ ok:true });
    }));
    app.get(`${base}/trips/:tripId`, requireBoat(...EVERYONE), answer(async (req, res) => {
      await release(req.params.tripId); await closeOverdue(orgOf(req.session));
      const t = await myTrip(req, req.params.tripId);
      if(!t) return no(res, 404, GONE);
      const [can, rows, seats, parcels, [aboard], trips] = await Promise.all([
        allowOf(req.session, req.boatId),
        sql`SELECT id, code, trip_id, from_stop, to_stop, name, mobile, total, total_usd, status, keep_until, method, paid_at, refund, refund_usd, refunded_at, ended, made_by, public, pay_first, reminded_at, agent, agent_name, commission, commission_usd, on_account, collect, guest_paid_at, slip_refused, hire, deposit, deposit_usd, got_at, deposit_slip IS NOT NULL AS has_deposit_slip, slip IS NOT NULL AS has_slip, moved_from, refund_to, refund_slip IS NOT NULL AS has_refund_slip FROM speed_bookings WHERE trip_id = ${t.id} ORDER BY created_at`,
        sql`SELECT seat, leg, booking_id FROM speed_seats WHERE trip_id = ${t.id}`,
        sql`SELECT * FROM speed_parcels WHERE trip_id = ${t.id} ORDER BY created_at`,
        onTrip(t.organization_id, [t]),
        withNumbers([t]),
      ]);
      // Who sails it, while it still can be changed: only for the owner and managers.
      const to = can.sell || can.board ? await payTo(t) : {}; // for what a customer gets
      if(!can.sell) delete to.bank;
      const people = isLead(req.session) && ['open', 'sea'].includes(t.status) ? aboard : undefined;
      res.json({ ok:true, can, canSell: can.sell, ticketRules: rules.ticketRules(t.ticket_rules), counterOpen: (await switches.all()).boatTickets, takesParcels: t.takes_parcels, people, ...to, trip: { ...trips[0], ...boardingOf(t), registration: (t.fleet && t.fleet.registration) || '', layout: layoutOf(t), held: heldSeats(t), oldSeats: t.sold && !!t.layout && JSON.stringify(t.layout) !== JSON.stringify(t.seats) },
        bookings: can.sell || can.board ? await changes.forStaff(t, rows, await bookingsWhere(rows, t.organization_id), can.sell) : [], taken: seats.map(x => ({ seat: x.seat, leg: x.leg, bookingId: x.booking_id })), parcels: can.cargo ? parcels.map(showParcel) : [], want: t.hire ? await hires.wantOf(t.hire) : undefined, crew: aboard.filter(p => CREW.includes(p.job) && !p.away.length).map(p => ({ name: p.name, job: p.job })) });
    }));
    // Who sails this one trip.
    app.get(`${base}/trips/:tripId/crew`, requireBoat(...LEADS), answer(async (req, res) => { const t = await myTrip(req, req.params.tripId); if(t) await tripCrew.show(t, res); else no(res, 404, GONE); }));
    app.put(`${base}/trips/:tripId/crew`, requireBoat(...LEADS), answer(async (req, res) => { const t = await myTrip(req, req.params.tripId); if(t && rules.overdue(t)) no(res, 409, OVER); else if(t) await tripCrew.change(t, req, res); else no(res, 404, GONE); }));
    app.put(`${base}/trips/:tripId/time`, requireBoat(...LEADS), answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId), b = req.body || {}, leaves = rules.clock(b.leaves);
      if(!t) return no(res, 404, GONE);
      if(t.hire) return hires.move(req, res, t);
      if(!leaves) return no(res, 400, 'Enter the time it leaves.');
      const { data, error } = b.day && b.day !== t.day ? rules.cleanTrip({ day: b.day, leaves }, today()) : { data: { day: t.day } }, day = data && data.day;
      if(error) return no(res, 400, error);
      if(t.status !== 'open') return no(res, 409, t.status === 'cancelled' ? 'This trip is cancelled.' : 'This trip has already left.');
      if(rules.overdue({ status: 'open', step: 0, day, leaves })) return no(res, 400, PASSED);
      if((await sql`SELECT id FROM speed_trips WHERE boat_id = ${t.boat_id} AND day = ${day} AND leaves = ${leaves} AND status <> 'cancelled' AND id <> ${t.id}`).length) return no(res, 400, BUSY);
      if((day !== t.day || leaves !== t.leaves) && !(await fitsIn(req, res, { ...t, day, leaves }))) return;
      const set = await sql`UPDATE speed_trips SET day = ${day}, leaves = ${leaves}, board_from = CASE WHEN day = ${day} AND leaves = ${leaves} THEN board_from END, board_by = CASE WHEN day = ${day} AND leaves = ${leaves} THEN board_by END, board_ask = NULL, late_asked = NULL, late_told = 0 WHERE id = ${t.id} AND status = 'open' AND day = ${t.day} AND leaves = ${t.leaves} RETURNING id`;
      if(set.length && (day !== t.day || leaves !== t.leaves)) await changes.tripMoved(t, day, leaves);
      if(set.length && (day !== t.day || leaves !== t.leaves)) notices.changed(t, await notices.bookedOn(t), req.session, day === t.day ? leaves : `${leaves} on ${notices.dayWord(day)}`);
      res.json({ ok:true });
    }));
    // What keeps the boat from leaving: [status, answer], or null.
    const held = async (t, at = Date.now()) => {
      const stop = await stoppedBy(t.boat_id);
      if(stop) return [423, { stopped: stop.what, error: 'This boat can\u2019t sail.' }];
      // The times are those of the first stop.
      const early = t.step === 0 && rules.leavesTooEarly(t.day, t.leaves, at);
      if(early) return [400, { error: early }];
      const other = await sql`SELECT id FROM speed_trips WHERE boat_id = ${t.boat_id} AND status = 'sea' AND id <> ${t.id}`;
      return other.length ? [409, { error: 'This boat is still on another trip. Finish that one first.' }] : null;
    };
    // Tapped without a signal and sent later: it counts for when it was tapped. 0: now.
    const tappedAt = v => { const at = v && typeof v.when === 'string' ? Date.parse(v.when) : NaN; return at > Date.now() - 3 * 86400000 && at < Date.now() + 300000 ? Math.min(at, Date.now()) : 0; };
    // The boat left a stop or arrived at the next one. `step` is what the phone saw.
    app.post(`${base}/trips/:tripId/next`, requireBoat(...EVERYONE), needs('sail'), answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId), when = tappedAt(req.body), step = req.body && req.body.step;
      if(!t) return no(res, 404, GONE);
      if(when && Number.isInteger(step) && ['sea', 'done'].includes(t.status) && t.step > step) return res.json({ ok:true }); // it got here the first time, or somebody else marked it
      // Nobody had booked it, so the app had closed it meanwhile (closeEmpty).
      const closed = when && t.missed && t.status === 'cancelled' && t.step === 0 && !(await sql`SELECT 1 FROM speed_bookings WHERE trip_id = ${t.id} LIMIT 1`).length;
      if((!['open', 'sea'].includes(t.status) && !closed) || t.step !== step) return no(res, 409, 'Someone else just changed this. Look at it again.');
      if(rules.overdue(t, when || Date.now())) return no(res, 409, OVER);
      const next = rules.nextStep(stepOf(t));
      const why = next.leaving && await held(t, when || Date.now());
      if(why) return res.status(why[0]).json({ ok:false, ...why[1] });
      const moved = await sql`
        UPDATE speed_trips SET step = ${next.step}, status = ${next.status}, missed = false, left_at = COALESCE(left_at, ${new Date(when || Date.now()).toISOString()}::timestamptz), done_at = CASE WHEN ${next.status} = 'done' THEN ${new Date(when || Date.now()).toISOString()}::timestamptz END
        WHERE id = ${t.id} AND step = ${t.step} AND status = ${t.status} RETURNING id`;
      if(!moved.length) return no(res, 409, 'Someone else just changed this. Look at it again.');
      if(!when || Date.now() - when < 1800000) notices.moved(t, next); // not hours later
      if(next.status === 'done') notices.unpaid(t);
      res.json({ ok:true });
    }));
    app.post(`${base}/trips/:tripId/cancel`, requireBoat(...LEADS), answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId);
      if(!t) return no(res, 404, GONE);
      if(t.status !== 'open') return no(res, 409, 'This trip has already left.');
      await changes.endTrip(t, { session: req.session, reason: req.body && req.body.reason });
      res.json({ ok:true });
    }));

    // A cancelled trip goes after all, with the same people. At its own time it
    // is the same trip again. At another one it is a new trip, so what was
    // cancelled keeps its day. The bookings that ended with it stay cancelled.
    app.post(`${base}/trips/:tripId/reschedule`, requireBoat(...LEADS), answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId), b = req.body || {};
      if(!t) return no(res, 404, GONE);
      if(t.hire) return hires.move(req, res, t);
      const { data, error } = rules.cleanTrip({ day: b.day || t.day, leaves: b.leaves || t.leaves, back: t.back }, today());
      if(error) return no(res, 400, error);
      const same = data.day === t.day && data.leaves === t.leaves, id = same ? t.id : crypto.createHash('md5').update(`${t.id}|${data.day}|${data.leaves}`).digest('hex');
      const isOn = x => !!x && x.status === 'open' && x.day === data.day && x.leaves === data.leaves;
      if(isOn(same ? t : await tripRow(id))) return res.json({ ok:true, id }); // sent again after the answer was lost
      if(t.status !== 'cancelled') return no(res, 409, 'This trip is not cancelled.');
      if(leavesAt(data) <= Date.now()) return no(res, 400, PASSED);
      if(!(await fitsIn(req, res, { ...t, day: data.day, leaves: data.leaves }))) return;
      const free = `${t.boat_id}|${data.day}|${data.leaves}`;
      const [, on] = await sql.transaction([
        sql`SELECT pg_advisory_xact_lock(hashtext(${free}))`,
        sql`
          INSERT INTO speed_trips (id, organization_id, boat_id, route_id, schedule_id, back, run, day, leaves, crew, reserved)
          SELECT ${id}, organization_id, boat_id, route_id, CASE WHEN ${same}::boolean THEN schedule_id END, back, run, ${data.day}, ${data.leaves}, crew, reserved FROM speed_trips
          WHERE id = ${t.id} AND status = 'cancelled' AND NOT EXISTS (SELECT 1 FROM speed_trips WHERE boat_id = ${t.boat_id} AND day = ${data.day} AND leaves = ${data.leaves} AND status <> 'cancelled')
          ON CONFLICT (id) DO UPDATE SET status = 'open', missed = false, cancel_reason = NULL, step = 0, board_from = NULL, board_by = NULL, board_ask = NULL, late_asked = NULL, late_told = 0, day = EXCLUDED.day, leaves = EXCLUDED.leaves, crew = EXCLUDED.crew WHERE speed_trips.status = 'cancelled' RETURNING id`,
      ]);
      if(on.length) await sql`UPDATE speed_trips SET cleared = false WHERE id = ${t.id} AND cleared`; // it goes at another time now
      if(!on.length) return isOn(await tripRow(id)) ? res.json({ ok:true, id }) : no(res, 400, BUSY); // two taps at once
      notices.again(await tripRow(id), req.session);
      res.json({ ok:true, id });
    }));

    /* Tickets */
    app.post(`${base}/trips/:tripId/bookings`, ...sellers, answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId), method = req.body && req.body.method;
      if(!t) return no(res, 404, GONE);
      if(![undefined, null, '', 'cash', 'transfer'].includes(method)) return no(res, 400, 'Something went wrong. Try again.');
      await sellRequest(res, t, req.body, false, { by: await nameOf(req.session, req.boatId), soldBy: await notices.whoOf(req.session), method: method || null });
    }));
    app.post(`${base}/bookings/:bookingId/pay`, ...sellers, answer(async (req, res) => {
      const b = await myBooking(req, req.params.bookingId), method = req.body && req.body.method;
      if(!b) return no(res, 404, GONE);
      if(!['cash', 'transfer'].includes(method)) return no(res, 400, 'Something went wrong. Try again.');
      if(b.paid_at) return res.json({ ok:true });
      // A hire is paid in two parts: the deposit first, unless all of it came at once.
      if(b.hire && !b.got_at && hireRules.inParts(b) && req.body.all !== true){
        const first = await sql`UPDATE speed_bookings SET got_at = now(), method = ${method}, paid_by = ${await nameOf(req.session, req.boatId)}, status = 'booked', keep_until = NULL, slip_refused = false, deposit_slip = ${b.slip && encryptField(decryptField(b.slip, b.id), b.id)}, slip = NULL
          WHERE id = ${b.id} AND status <> 'cancelled' AND paid_at IS NULL AND got_at IS NULL RETURNING id`;
        if(!first.length) return no(res, 409, 'Someone else just changed this. Look at it again.');
        notices.booking(b.id, 'deposit');
        return res.json({ ok:true });
      }
      const done = await sql`
        UPDATE speed_bookings SET paid_at = now(), method = ${method}, paid_by = ${await nameOf(req.session, req.boatId)}, status = 'booked', keep_until = NULL
        WHERE id = ${b.id} AND status <> 'cancelled' AND paid_at IS NULL RETURNING id`;
      if(!done.length) return no(res, 409, 'This booking is cancelled.');
      notices.booking(b.id, 'issued');
      res.json({ ok:true });
    }));
    /* The trip has ended and the money is not there yet */
    app.get(`${base}/refunded`, requireBoat(...LEADS), answer(async (req, res) => res.json({ ok:true, bookings: await refundedOf(orgOf(req.session), isOwner(req.session) ? null : req.boatId, null) })));
    app.get(`${base}/owed`, ...sellers, answer(async (req, res) => res.json({ ok:true, bookings: await owedTo(req) })));
    app.post(`${base}/bookings/:bookingId/remind`, ...sellers, answer(async (req, res) => {
      const b = (await owedTo(req)).find(x => x.id === req.params.bookingId);
      if(!b) return no(res, 409, 'This is paid or cancelled already.');
      if(b.hasSlip) return no(res, 409, 'They have sent a payment slip. Look at it first.');
      const now = await sql`UPDATE speed_bookings SET reminded_at = now() WHERE id = ${b.id} AND paid_at IS NULL AND (reminded_at IS NULL OR reminded_at < now() - interval '1 hour') RETURNING id`;
      if(!now.length) return no(res, 429, 'A reminder was sent less than an hour ago.');
      notices.booking(b.id, 'owes');
      res.json({ ok:true, inApp: b.inApp });
    }));
    app.get(`${base}/bookings/:bookingId/slip`, ...sellers, answer(async (req, res) => {
      const b = await myBooking(req, req.params.bookingId), photo = b && (req.query.deposit ? b.deposit_slip : b.slip);
      if(!photo) return no(res, 404, 'There is no photo.');
      res.json({ ok:true, photo: decryptField(photo, b.id) });
    }));
    // The slip is not right: it goes, and the customer is asked for another one.
    app.post(`${base}/bookings/:bookingId/refuse`, ...sellers, answer(async (req, res) => {
      const b = await myBooking(req, req.params.bookingId), t = b && await tripRow(b.trip_id);
      if(!b) return no(res, 404, GONE);
      const keep = b.status === 'held' ? rules.holdUntil(stepOf(t), t.hold_hours, Date.now()) : null;
      const done = await sql`UPDATE speed_bookings SET slip = NULL, slip_refused = true, keep_until = ${keep}::timestamptz WHERE id = ${b.id} AND slip IS NOT NULL AND paid_at IS NULL AND status <> 'cancelled' RETURNING id`;
      if(!done.length) return no(res, 409, 'Someone else just changed this. Look at it again.');
      notices.booking(b.id, 'refused');
      res.json({ ok:true });
    }));
    app.post(`${base}/bookings/:bookingId/cancel`, ...sellers, answer(async (req, res) => {
      const b = await myBooking(req, req.params.bookingId), v = req.body || {}, got = b ? hireRules.paidSoFar(b) : {}, back = [[v.refund, got.mvr], [v.refundUsd, got.usd]].map(([n, most]) => ({ n: Number(n || 0), most }));
      if(!b) return no(res, 404, GONE);
      if((b.paid_at || b.got_at) && !isLead(req.session)) return no(res, 403, 'Only the owner or a manager can cancel a paid ticket.');
      if(back.some(x => !(x.n >= 0) || x.n > x.most)) return no(res, 400, 'Check the amount to give back.');
      if(!b.paid_at && b.status !== 'cancelled' && await aboard(b)) return no(res, 409, 'These passengers are already on board.');
      if(!(await cancelBooking(b, 'staff', ...back.map(x => Math.round(x.n * 100) / 100)))) return no(res, 409, 'Someone else just changed this. Look at it again.');
      if(b.status !== 'cancelled') notices.booking(b.id, 'cancelled');
      res.json({ ok:true });
    }));
    app.post(`${base}/bookings/:bookingId/refunded`, requireBoat(...LEADS), answer(async (req, res) => {
      const b = await myBooking(req, req.params.bookingId);
      if(!b) return no(res, 404, GONE);
      const photo = photoOf(req.body && req.body.photo);
      if(photo === false) return no(res, 400, 'That photo can\u2019t be used. Try another one.');
      const done = await sql`UPDATE speed_bookings SET refunded_at = now(), refund_slip = ${photo && encryptField(photo, b.id)} WHERE id = ${b.id} AND status = 'cancelled' AND refund + refund_usd > 0 AND refunded_at IS NULL RETURNING id`;
      // Meanwhile the customer went on another trip with this money.
      if(!done.length && (await sql`SELECT status FROM speed_bookings WHERE id = ${b.id}`)[0].status !== 'cancelled') return no(res, 409, 'The customer has just chosen another trip. Do not give the money back.');
      if(done.length) notices.booking(b.id, 'repaid');
      res.json({ ok:true });
    }));
    // New seats, on this trip or another one with the same stops.
    app.post(`${base}/bookings/:bookingId/move`, ...sellers, answer(async (req, res) => {
      const b = await myBooking(req, req.params.bookingId), v = req.body || {}, t = b && await myTrip(req, String(v.tripId || ''));
      if(!t) return no(res, 404, GONE);
      if(b.hire || t.hire) return no(res, 409, WHOLE);
      if(b.status === 'cancelled') return no(res, 409, 'This booking is cancelled.');
      const old = await tripRow(b.trip_id), people = await sql`SELECT id, boarded_at FROM speed_passengers WHERE booking_id = ${b.id} ORDER BY length(seat), seat`;
      if(people.some(p => p.boarded_at)) return no(res, 409, 'These passengers are already on board.');
      const at = i => t.run.stops.findIndex(s => rules.sameStop(s, old.run.stops[i])), from = at(b.from_stop), to = at(b.to_stop);
      if(from < 0 || to <= from) return no(res, 400, 'That trip doesn\u2019t go the same way.');
      if(!rules.selling(stepOf(t), from, false, Date.now())) return no(res, 409, t.status === 'sea' ? LEFT : CLOSED);
      await release(t.id);
      const own = t.id === b.trip_id ? new Set((await sql`SELECT seat FROM speed_seats WHERE booking_id = ${b.id}`).map(x => x.seat)) : new Set();
      const all = new Set(rules.seatList(layoutOf(t)).map(s => s.n)), free = await freeSeats(t, from, to);
      const seats = Array.isArray(v.seats) ? v.seats : [];
      if(seats.length !== people.length || new Set(seats).size !== seats.length || !seats.every(n => all.has(n))) return no(res, 400, 'Choose a seat for every passenger.');
      if(!seats.every(n => free.has(n) || own.has(n))) return res.status(409).json({ ok:false, taken:true, error: TAKEN });
      try{
        await sql.transaction([
          sql`DELETE FROM speed_changes WHERE booking_id = ${b.id}`,
          sql`DELETE FROM speed_seats WHERE booking_id = ${b.id}`,
          sql`UPDATE speed_trips SET layout = CASE WHEN layout IS NOT NULL AND EXISTS (SELECT 1 FROM speed_seats WHERE trip_id = ${t.id}) THEN layout ELSE ${JSON.stringify(layoutOf(t))}::jsonb END WHERE id = ${t.id}`,
          ...[...seats].sort((a, b) => a - b).map(n => sql`INSERT INTO speed_seats (trip_id, seat, leg, booking_id) 
            SELECT (SELECT id FROM speed_trips WHERE id = ${t.id} AND status = 'open'), ${n}, leg, (SELECT id FROM speed_bookings WHERE id = ${b.id} AND status <> 'cancelled') FROM generate_series(${from}::int, ${to - 1}::int) AS leg`),
          ...people.map((p, i) => sql`UPDATE speed_passengers SET seat = ${seats[i]} WHERE id = ${p.id}`),
          sql`UPDATE speed_bookings SET trip_id = ${t.id}, from_stop = ${from}, to_stop = ${to}, moved_from = CASE WHEN trip_id = ${t.id} THEN moved_from END WHERE id = ${b.id}`,
        ]);
      }catch(e){ const why = refusal(e); if(!why) throw e; return res.status(409).json({ ok:false, taken: why === TAKEN, error: why }); }
      notices.booking(b.id, 'changed');
      res.json({ ok:true });
    }));
    app.post(`${base}/bookings/:bookingId/board`, requireBoat(...EVERYONE), needs('board'), answer(async (req, res) => {
      const b = await myBooking(req, req.params.bookingId), v = req.body || {}, ids = Array.isArray(v.people) ? v.people.map(String) : null, when = tappedAt(v), at = when || Date.now();
      if(!b) return no(res, 404, GONE);
      if(b.status === 'cancelled') return no(res, 409, 'This booking is cancelled.');
      let t = await tripRow(b.trip_id);
      if(v.on !== false && !b.paid_at && !boardsUnpaid(b, t)) return res.status(402).json({ ok:false, unpaid:true, error: 'This ticket is not paid yet.' });
      if(!['open', 'sea'].includes(t.status) && !(when && t.status === 'done')) return no(res, 409, t.status === 'done' ? 'This trip is finished.' : 'This trip is cancelled.');
      if(v.on !== false && rules.overdue(t, at)) return no(res, 409, OVER);
      if(v.on !== false && t.status !== 'done' && !rules.boardingOpen(stepOf(t), t.board_mins, at)){
        const from = rules.boards(stepOf(t), t.board_mins);
        return res.status(409).json({ ok:false, boards: from, error: from.day > today() ? 'This trip is on a later day.' : `Boarding starts at ${from.time}.` });
      }
      // They get on at an island where the boat is not marked as arrived yet. A
      // page that can ask (`asks`) asks whether it is there; `at` is the yes, and
      // the trip goes on to that island. Only for who may mark the trip.
      const stop = b.from_stop, to = 2 * stop, behind = x => x.step < to && ['open', 'sea'].includes(x.status);
      if(v.on !== false && v.asks === true && behind(t) && req.can.sail && !(t.step === 0 && rules.leavesTooEarly(t.day, t.leaves))){
        if(v.at !== stop){
          const [n] = await sql`SELECT count(*)::int AS n FROM speed_bookings b JOIN speed_passengers p ON p.booking_id = b.id WHERE b.trip_id = ${t.id} AND b.status <> 'cancelled' AND b.from_stop < ${stop} AND p.boarded_at IS NULL`;
          return res.status(409).json({ ok:false, island: { stop, place: t.run.stops[stop], now: t.run.stops[Math.ceil(t.step / 2)], sailing: t.step % 2 === 1, waiting: n.n }, error: `The boat is not marked as arrived at ${t.run.stops[stop]} yet.` });
        }
        const why = t.step % 2 === 0 && await held(t);
        if(why) return res.status(why[0]).json({ ok:false, ...why[1] });
        const moved = await sql`UPDATE speed_trips SET step = ${to}, status = 'sea', left_at = COALESCE(left_at, now()) WHERE id = ${t.id} AND step = ${t.step} AND status = ${t.status} RETURNING id`;
        if(moved.length) notices.moved(t, { step: to, leaving: false });
        t = await tripRow(t.id);
        if(!moved.length && behind(t)) return no(res, 409, 'Someone else just changed this. Look at it again.');
      }
      await sql`UPDATE speed_passengers SET boarded_at = CASE WHEN ${v.on !== false}::boolean THEN COALESCE(boarded_at, ${new Date(at).toISOString()}::timestamptz) END WHERE booking_id = ${b.id} AND (${ids === null}::boolean OR id = ANY(${ids || []}::text[]))`;
      if(v.on !== false && t.status !== 'done') notices.boarded(t);
      res.json({ ok:true });
    }));
    /* Boarding before its time. Who boards passengers asks for it; the owner, a manager or a captain they let do it starts it. */
    app.post(`${base}/trips/:tripId/boarding/ask`, requireBoat(...EVERYONE), needs('board'), answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId);
      if(!t) return no(res, 404, GONE);
      if(rules.boardingOpen(stepOf(t), t.board_mins, Date.now())) return res.json({ ok:true, open: true });
      if(!rules.mayBoardEarly(stepOf(t), Date.now())) return no(res, 409, NOT_NOW);
      const ask = { who: await notices.whoOf(req.session), name: await nameOf(req.session, req.boatId), at: new Date().toISOString() };
      // Tapped again, or by two people at once: the owner is asked once in five minutes.
      const asked = await sql`UPDATE speed_trips SET board_ask = ${JSON.stringify(ask)}::jsonb WHERE id = ${t.id} AND status = 'open' AND board_from IS NULL AND (board_ask IS NULL OR (board_ask->>'at')::timestamptz < now() - interval '5 minutes') RETURNING id`;
      if(asked.length) notices.boardAsked(t, ask.name, mayDo, req.session);
      res.json({ ok:true });
    }));
    app.post(`${base}/trips/:tripId/boarding`, requireBoat(...EVERYONE), needs('early'), answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId), start = (req.body || {}).start;
      if(!t) return no(res, 404, GONE);
      if(typeof start !== 'boolean') return no(res, 400, 'Something went wrong. Try again.');
      if(rules.boardingOpen(stepOf(t), t.board_mins, Date.now())) return res.json({ ok:true, open: true, by: t.board_by || undefined });
      const by = await nameOf(req.session, req.boatId);
      if(!start){
        const said = await sql`UPDATE speed_trips SET board_ask = NULL WHERE id = ${t.id} AND board_ask IS NOT NULL AND board_from IS NULL RETURNING id`;
        if(said.length) notices.boardLater(t, by, t.board_ask && t.board_ask.who, rules.boards(stepOf(t), t.board_mins).time);
        return res.json({ ok:true });
      }
      if(!rules.mayBoardEarly(stepOf(t), Date.now())) return no(res, 409, NOT_NOW);
      const on = await sql`UPDATE speed_trips SET board_from = now(), board_by = ${by}, board_ask = NULL WHERE id = ${t.id} AND status = 'open' AND board_from IS NULL AND day = ${t.day} AND leaves = ${t.leaves} RETURNING id`;
      if(on.length) notices.boardStarted(t, by, t.board_ask && t.board_ask.who, mayDo, req.session);
      res.json({ ok:true, open: true });
    }));
    // A ticket scanned from any page: which trip it is for, and can it board now?
    app.post(`${base}/scan`, requireBoat(...EVERYONE), answer(async (req, res) => {
      const can = await allowOf(req.session, req.boatId);
      if(!isLead(req.session) && !can.board && !can.sell) return no(res, 403, 'The owner has not turned this on for you.');
      const row = (await sql`SELECT b.*, b.slip IS NOT NULL AS has_slip FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE b.code = ${cleanCode(req.body && req.body.code)} AND t.organization_id = ${orgOf(req.session)}`)[0];
      if(!row) return res.json({ ok:true, can, state: 'unknown' });
      const t = await tripRow(row.trip_id), trip = { ...showTrip(t), ...boardingOf(t) };
      if(!(await mayOpen(req, t))) return res.json({ ok:true, can, state: 'wrong', trip });
      const [b] = await bookingsWhere([row], t.organization_id);
      res.json({ ok:true, can, state: rules.ticketState(b, t.id, boardsUnpaid(row, t)), booking: b, trip });
    }));
    // A scanned or typed ticket code.
    app.post(`${base}/trips/:tripId/scan`, requireBoat(...EVERYONE), needs('board'), answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId);
      if(!t) return no(res, 404, GONE);
      const row = (await sql`SELECT b.*, b.slip IS NOT NULL AS has_slip, t.organization_id, t.boat_id FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE b.code = ${cleanCode(req.body && req.body.code)}`)[0];
      const mine = row && row.organization_id === t.organization_id ? (await bookingsWhere([row], t.organization_id))[0] : null;
      const other = mine && mine.tripId !== t.id ? await tripRow(mine.tripId) : null;
      if(other && !isOwner(req.session) && other.boat_id !== req.boatId) return res.json({ ok:true, state: 'wrong', trip: showTrip(other) });
      res.json({ ok:true, state: rules.ticketState(mine, t.id, mine && boardsUnpaid(row, t)), booking: mine, trip: other && showTrip(other) });
    }));
    // By code, name or mobile number, for somebody on the phone.
    app.get(`${base}/find`, requireBoat(...EVERYONE), needs('sell', 'board'), answer(async (req, res) => {
      const s = req.session, q = text(req.query.q, 60), code = cleanCode(q), digits = q.replace(/\D/g, '');
      if(q.length < 3) return res.json({ ok:true, bookings: [] });
      const like = `%${q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
      const me = await personOf(s);
      const rows = await sql`
        SELECT b.*, b.slip IS NOT NULL AS has_slip, t.day, t.leaves, t.run, x.name AS boat_name FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id JOIN boats x ON x.id = t.boat_id
        WHERE t.organization_id = ${orgOf(s)} AND (${isOwner(s)}::boolean OR (t.boat_id = ${req.boatId} AND NOT (${me.deck}::boolean AND (COALESCE(jsonb_exists(t.crew->'off', ${me.id}), false) OR t.id = ANY(${me.away}::text[])))) OR jsonb_exists(t.crew->'add', ${me.id}))
          AND (b.code = ${code} OR lower(b.name) LIKE ${like} OR (${digits.length >= 5}::boolean AND regexp_replace(b.mobile, '\\D', '', 'g') LIKE ${`%${digits}%`}) OR EXISTS (SELECT 1 FROM speed_passengers p WHERE p.booking_id = b.id AND lower(p.name) LIKE ${like}))
        ORDER BY t.day DESC, b.created_at DESC LIMIT 30`;
      const shown = await bookingsWhere(rows, null);
      res.json({ ok:true, bookings: shown.map((b, i) => ({ ...b, trip: { day: rows[i].day, leaves: rows[i].leaves, stops: rows[i].run.stops, boatName: rows[i].boat_name } })) });
    }));

    // The name somebody booked with before, for the form of the ticket office.
    app.get(`${base}/passenger`, ...sellers, answer(async (req, res) => {
      const mobile = rules.goodMobile(req.query.mobile);
      const [b] = mobile ? await sql`
        SELECT b.name, EXISTS (SELECT 1 FROM speed_passengers p WHERE p.booking_id = b.id AND p.name = b.name AND p.visitor) AS visitor
        FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id
        WHERE t.organization_id = ${orgOf(req.session)} AND b.mobile = ${mobile} AND b.agent IS NULL ORDER BY b.created_at DESC LIMIT 1` : [];
      res.json({ ok:true, name: b ? b.name : '', visitor: !!b && b.visitor });
    }));
    // The next trips back for a booking, with a free seat for everybody on it.
    app.get(`${base}/bookings/:bookingId/back`, ...sellers, answer(async (req, res) => {
      const b = await myBooking(req, req.params.bookingId), t = b && await tripRow(b.trip_id);
      if(!b) return no(res, 404, GONE);
      const org = orgOf(req.session), [home, there] = [t.run.stops[b.from_stop], t.run.stops[b.to_stop]], n = (await sql`SELECT count(*)::int AS n FROM speed_passengers WHERE booking_id = ${b.id}`)[0].n;
      await keepFilled(org); await releaseAll();
      const rows = (await sql`
        SELECT id, run->'stops' AS stops FROM speed_trips WHERE organization_id = ${org} AND status = 'open' AND hire IS NULL AND (day > ${t.day} OR (day = ${t.day} AND leaves > ${t.leaves})) AND day >= ${today()}
          AND (${isOwner(req.session)}::boolean OR boat_id = ${req.boatId}) ORDER BY day, leaves LIMIT 300`)
        .filter(r => [home, there].every(s => r.stops.some(x => rules.sameStop(x, s)))).slice(0, 40);
      const trips = [];
      for(const r of rows){
        const x = await tripRow(r.id), from = x.run.stops.findIndex(s => rules.sameStop(s, there)), to = x.run.stops.findIndex(s => rules.sameStop(s, home));
        if(from < 0 || to <= from || !x.run.fares[`${from}-${to}`] || !rules.selling(stepOf(x), from, false, Date.now())) continue;
        if((await freeSeats(x, from, to)).size < n) continue;
        trips.push({ id: x.id, day: x.day, leaves: x.leaves, boatName: x.boat_name, stops: x.run.stops, from, to });
        if(trips.length === 5) break;
      }
      res.json({ ok:true, trips });
    }));

    /* Small parcels */
    app.post(`${base}/trips/:tripId/parcels`, requireBoat(...EVERYONE), needs('cargo'), answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId), b = req.body || {};
      if(!t) return no(res, 404, GONE);
      if(t.hire) return no(res, 409, WHOLE);
      if(!t.takes_parcels) return no(res, 400, 'This boat does not take parcels. The owner can turn it on in the boat settings.');
      if(!goodId(b.id) || ![undefined, null, '', 'cash', 'transfer'].includes(b.method)) return no(res, 400, 'Something went wrong. Try again.');
      if(b.method && !req.can.pay) return no(res, 403, NOT_ALLOWED);
      const { data, error } = rules.cleanParcel(b, t.run);
      if(error) return no(res, 400, error);
      if(!rules.selling(stepOf(t), data.from, false, Date.now())) return no(res, 409, t.status === 'sea' ? LEFT : 'This trip is no longer taking parcels.');
      const { price, ...rest } = data, paid = !!b.method;
      await sql`
        INSERT INTO speed_parcels (id, code, trip_id, data, price, method, paid_at, made_by)
        SELECT ${b.id}, ${newCode()}, id, ${JSON.stringify(rest)}::jsonb, ${price}, ${b.method || null}, CASE WHEN ${paid}::boolean THEN now() END, ${await nameOf(req.session, req.boatId)} FROM speed_trips WHERE id = ${t.id} AND status = 'open' AND run->'stops' = ${JSON.stringify(t.run.stops)}::jsonb ON CONFLICT (id) DO NOTHING`;
      const saved = (await sql`SELECT code FROM speed_parcels WHERE id = ${b.id}`)[0];
      if(!saved) return no(res, 409, LEFT); // it left meanwhile
      res.json({ ok:true, code: saved.code });
    }));
    app.post(`${base}/parcels/:parcelId`, requireBoat(...EVERYONE), needs('cargo'), answer(async (req, res) => {
      const p = await myParcel(req, req.params.parcelId), v = req.body || {};
      if(!p) return no(res, 404, GONE);
      if(v.method && !req.can.pay) return no(res, 403, NOT_ALLOWED);
      if(['cash', 'transfer'].includes(v.method)) await sql`UPDATE speed_parcels SET paid_at = now(), method = ${v.method} WHERE id = ${p.id} AND paid_at IS NULL`;
      else if(rules.PARCEL_STEPS.includes(v.status)){
        if(!isLead(req.session) && rules.PARCEL_STEPS.indexOf(v.status) < rules.PARCEL_STEPS.indexOf(p.status)) return no(res, 403, 'Only the owner or a manager can change this.');
        await sql`UPDATE speed_parcels SET status = ${v.status} WHERE id = ${p.id}`;
        // The day it was delivered, for the super admin's graph.
        if(v.status === 'collected') await sql`INSERT INTO delivered_packages (boat_id, id, day) SELECT boat_id, ${p.id}, ${today()} FROM speed_trips WHERE id = ${p.trip_id} ON CONFLICT DO NOTHING`;
        else await sql`DELETE FROM delivered_packages WHERE id = ${p.id}`;
      } else return no(res, 400, 'Something went wrong. Try again.');
      res.json({ ok:true });
    }));
    app.delete(`${base}/parcels/:parcelId`, requireBoat(...LEADS), answer(async (req, res) => {
      const p = await myParcel(req, req.params.parcelId);
      if(!p) return res.json({ ok:true });
      const gone = await sql`DELETE FROM speed_parcels x USING speed_trips t WHERE x.id = ${p.id} AND t.id = x.trip_id AND t.status NOT IN ('sea', 'done') RETURNING x.id`;
      if(!gone.length && await myParcel(req, p.id)) return no(res, 409, LEFT);
      res.json({ ok:true });
    }));

    /* ---------------- Passengers, without signing in ---------------- */
    const open = '/api/public/speed';
    // Everything on sale on one day, or from today on.
    async function publicTrips(date, boatId){
      await keepFilled(null);
      return sql`
        SELECT t.*, b.name AS boat_name, b.seats, b.reserved AS boat_reserved, EXISTS (SELECT 1 FROM speed_seats x WHERE x.trip_id = t.id) AS sold
        FROM speed_trips t JOIN boats b ON b.id = t.boat_id JOIN organizations o ON o.id = t.organization_id
        WHERE t.status = 'open' AND t.step = 0 AND t.hire IS NULL AND t.day >= ${today()} AND (${date}::text IS NULL OR t.day = ${date}) AND o.sells = 'yes' AND o.status = 'active' AND b.status = 'active'
          AND (b.is_primary OR (${!PRO_ON}::boolean OR o.is_pro AND (o.pro_expires_at IS NULL OR o.pro_expires_at > now())))
          AND (${boatId}::text IS NULL OR t.organization_id = (SELECT organization_id FROM boats WHERE id = ${boatId}))
        ORDER BY t.day, t.leaves LIMIT 3000`;
    }
    app.get(`${open}/stops`, limit('stops', 120, 10), answer(async (req, res) => {
      if(!(await switches.all()).customerTickets) return res.json({ ok:true, closed: true, stops: [], today: today() });
      res.json({ ok:true, stops: stopNames(await publicTrips(null, req.query.boat || null)), today: today(), hire: await hires.any({ boatId: req.query.boat }) });
    }));
    app.get(`${open}/trips`, limit('trips', 120, 10), answer((req, res) => findTrips(req, res, date => publicTrips(date, req.query.boat || null))));
    app.get(`${open}/trips/:tripId`, limit('trip', 240, 10), answer(async (req, res) => {
      const t = await tripRow(req.params.tripId);
      if(isPublicTrip(t)) await showSeats(req, res, t); else no(res, 404, 'This trip is no longer here.');
    }));
    app.post(`${open}/trips/:tripId/bookings`, limit('book', 20, 60), answer(async (req, res) => {
      const t = await tripRow(req.params.tripId);
      if(!isPublicTrip(t)) return no(res, 404, 'This trip is no longer here.');
      await sellRequest(res, t, req.body, true, { by: 'Passenger', customer: () => auth.customerOf(req) });
    }));
    // An agent's booking is paid by the agent only; the guest just gets the ticket.
    const SIGN_IN = 'Sign in to pay for this booking.';
    async function byCode(code){ return (await sql`SELECT *, slip IS NOT NULL AS has_slip FROM speed_bookings WHERE code = ${cleanCode(code)}`)[0]; }
    app.get(`${open}/tickets/:code`, limit('ticket', 120, 10), answer(async (req, res) => {
      await releaseAll();
      await changes.askLateOf(cleanCode(req.params.code));
      const row = await byCode(req.params.code), parcel = row ? null : (await sql`SELECT * FROM speed_parcels WHERE code = ${cleanCode(req.params.code)}`)[0];
      const asked = row || parcel ? null : await hires.page(req, cleanCode(req.params.code));
      if(asked) return res.json(asked);
      if(!row && !parcel) return no(res, 404, 'We can\u2019t find that ticket. Check the code.');
      const t = await tripRow((row || parcel).trip_id), trip = { ...showTrip(t), boards: rules.boards(stepOf(t), t.board_mins), registration: undefined, fares: undefined };
      if(parcel) return res.json({ ok:true, trip, parcel: { code: parcel.code, status: parcel.status, sender: parcel.data.sender, receiver: parcel.data.receiver, what: parcel.data.what, from: parcel.data.from, to: parcel.data.to } });
      const b = showBooking(row, await sql`SELECT * FROM speed_passengers WHERE booking_id = ${row.id} ORDER BY length(seat), seat`, null);
      const to = await payTo(t);
      const mine = !!row.agent && !(await asksSignIn(req, row)), guest = !!row.agent && !mine;
      const signIn = !row.agent && !row.paid_at && row.status !== 'cancelled' && await asksSignIn(req, row);
      // The agent sees what they pay the boat. The guest sees no price: that is
      // between them. Unless they pay the agent here: then the full price.
      const pays = guest && row.collect;
      if(mine || (row.hire && !row.agent && !row.paid_at)) Object.assign(b, { total: b.due, totalUsd: b.dueUsd });
      const { id: hireId, note, ...agreed } = b.hire || {}, hired = row.hire ? { ...agreed, want: await hires.wantOf(hireId), ...(!signIn && !guest && { note }), ...(guest && { price: 0, deposit: 0, now: 0, paid: 0 }) } : undefined;
      if(pays) Object.assign(b, { hasSlip: !!row.guest_slip || !!row.guest_paid_at, slipRefused: row.guest_refused, refund: 0, refundUsd: 0 });
      else if(guest){ Object.assign(b, { total: 0, totalUsd: 0, refund: 0, refundUsd: 0 }); b.people = b.people.map(p => ({ ...p, fare: 0 })); }
      const agent = row.agent ? { name: row.agent_name, mobile: row.agent, mine, collect: row.collect, guestPaid: !!row.guest_paid_at, ...(mine && row.collect && { guestSlip: !!row.guest_slip, guestRefused: row.guest_refused }), ...(mine && { price: Number(row.total), priceUsd: Number(row.total_usd), commission: Number(row.commission), commissionUsd: Number(row.commission_usd), onAccount: row.on_account, guest: row.mobile === row.agent ? '' : row.mobile }) } : undefined;
      res.json({ ok:true, trip, agent, hire: hired, ...(await changes.forCustomer(req, row, t)), contact: to.contact, place: to.places[row.from_stop], tracking: to.tracking, signIn, bank: pays ? await agentBank(row.agent) : signIn || guest ? {} : to.bank,
        ticket: { code: b.code, from: b.from, to: b.to, name: signIn ? '' : b.name, total: b.total, totalUsd: b.totalUsd, status: b.status, keepUntil: b.keepUntil, hasSlip: b.hasSlip, slipRefused: b.slipRefused, byBoat: !b.isPublic && !mine, paid: !!b.paidAt, boards: row.status !== 'cancelled' && boardsUnpaid(row, t), refund: b.refund, refundUsd: b.refundUsd, refunded: !!b.refundedAt, ended: b.ended, people: b.people.map(p => ({ seat: p.seat, name: signIn ? '' : p.name, visitor: p.visitor, child: p.child, infant: p.infant, fare: p.fare, usd: p.usd, boarded: !!p.boardedAt })) } });
    }));
    app.post(`${open}/tickets/:code/slip`, limit('slip', 20, 60), answer(async (req, res) => {
      const b = await byCode(req.params.code), photo = photoOf(req.body && req.body.photo);
      if(!b) return no(res, 404, 'We can\u2019t find that ticket. Check the code.');
      const other = await asksSignIn(req, b), guest = other && !!b.agent && b.collect;
      if(other && !guest) return no(res, 401, SIGN_IN);
      if(!photo) return no(res, 400, 'That photo can\u2019t be used. Try another one.');
      if(guest){ // paid to the agent, who looks at it
        const sent = await sql`UPDATE speed_bookings SET guest_slip = ${encryptField(photo, b.id)}, guest_refused = false, keep_until = NULL WHERE id = ${b.id} AND status <> 'cancelled' AND paid_at IS NULL AND guest_paid_at IS NULL AND (keep_until IS NULL OR keep_until > now()) RETURNING id`;
        if(!sent.length) return no(res, 409, b.paid_at || b.guest_paid_at ? 'This ticket is already paid.' : 'These seats are no longer kept for you. Book again.');
        notices.guestSlip(b.id);
        return res.json({ ok:true });
      }
      // Once a slip is there the seats are kept until somebody has looked at it.
      const kept = await sql`UPDATE speed_bookings SET slip = ${encryptField(photo, b.id)}, slip_refused = false, keep_until = NULL WHERE id = ${b.id} AND status <> 'cancelled' AND paid_at IS NULL AND (keep_until IS NULL OR keep_until > now()) RETURNING id`;
      if(!kept.length) return no(res, 409, b.paid_at ? 'This ticket is already paid.' : 'These seats are no longer kept for you. Book again.');
      notices.fromCustomer(b.id, 'slip');
      res.json({ ok:true });
    }));
    app.post(`${open}/tickets/:code/cancel`, limit('cancel', 20, 60), answer(async (req, res) => {
      const b = await byCode(req.params.code);
      if(!b) return no(res, 404, 'We can\u2019t find that ticket. Check the code.');
      if(await asksSignIn(req, b)) return no(res, 401, SIGN_IN);
      // A hire whose deposit stays with the boat: the customer said that they know.
      if(b.hire && (b.got_at || b.paid_at) && !b.has_slip && req.body && req.body.lose === true){
        // Money is lost: only the person who booked it, as for a refund.
        if(!b.agent && /^[79]\d{6}$/.test(b.mobile) && (await auth.customerOf(req)) !== b.mobile) return no(res, 401, 'Sign in with the mobile number this ticket was booked with.');
        const t = await tripRow(b.trip_id), back = hireRules.backNow(b, t, b.hire.deposit, b.hire.free);
        if(t.status !== 'open' || b.moved_from || back.mvr + back.usd > 0 || await aboard(b) || !(await cancelBooking(b, 'passenger', 0, 0))) return no(res, 409, CHANGED);
        notices.fromCustomer(b.id, 'gone');
        return res.json({ ok:true });
      }
      if(b.paid_at || b.got_at || b.has_slip) return no(res, 409, 'You have paid already. Call the boat to cancel.');
      // The guest's money is with the agent: they say that they know.
      if(b.agent && (b.guest_slip || b.guest_paid_at) && !(req.body && req.body.guest === true)) return no(res, 409, 'The guest sent a payment slip. Look at it first.');
      if(await aboard(b)) return no(res, 409, 'You are on board already. Call the boat to cancel.');
      if(!(await cancelBooking(b, 'passenger', 0, 0))) return no(res, 409, 'You have paid already. Call the boat to cancel.');
      res.json({ ok:true });
    }));

    app.post('/api/admin/organizations/:id/sales', requireAdmin, answer(async (req, res) => {
      const allow = !!req.body && req.body.allow === true, next = allow ? 'yes' : 'refused';
      const [org] = await sql`UPDATE organizations o SET sells = ${next} FROM (SELECT id, sells FROM organizations WHERE id = ${req.params.id} FOR UPDATE) AS was WHERE o.id = was.id RETURNING was.sells AS was`;
      if(!org) return no(res, 404, 'Unknown company.');
      if(org.was !== next) notices.salesAnswer(req.params.id, allow);
      res.json({ ok:true });
    }));
  }

  const aboard = async b => (await sql`SELECT 1 FROM speed_passengers WHERE booking_id = ${b.id} AND boarded_at IS NOT NULL LIMIT 1`).length > 0;
  // False when it was paid (or a slip was sent) since the caller looked at it.
  async function cancelBooking(b, ended, refund, refundUsd){
    await sql`
      WITH gone AS (UPDATE speed_bookings SET status = 'cancelled', ended = ${ended}, refund = ${refund}, refund_usd = ${refundUsd}, keep_until = NULL, refunded_at = CASE WHEN agent IS NOT NULL THEN now() END
        WHERE id = ${b.id} AND status <> 'cancelled' AND (paid_at IS NULL) = ${!b.paid_at}::boolean AND (got_at IS NULL) = ${!b.got_at}::boolean AND (${ended} = 'staff' OR slip IS NULL OR ${refund + refundUsd > 0}::boolean) RETURNING id, trip_id),
        hired AS (UPDATE speed_trips SET status = 'cancelled', cancel_reason = 'The customer cancelled' WHERE hire IS NOT NULL AND status = 'open' AND id IN (SELECT trip_id FROM gone)), waiting AS (DELETE FROM speed_changes WHERE booking_id IN (SELECT id FROM gone))
      DELETE FROM speed_seats WHERE booking_id IN (SELECT id FROM gone)`;
    const off = (await sql`SELECT status FROM speed_bookings WHERE id = ${b.id}`)[0].status === 'cancelled';
    if(off && b.hire && b.status !== 'cancelled') notices.hireOff(await tripRow(b.trip_id));
    return off;
  }

  /* ---------------- For the other parts of the app ---------------- */
  async function agentBank(mobile){
    const [a = {}] = await sql`SELECT bank_name, bank_number, bank_usd FROM agents WHERE mobile = ${mobile}`, open = v => v ? decryptField(v, `agent:${mobile}`) || '' : '';
    return { name: open(a.bank_name), number: open(a.bank_number), usd: open(a.bank_usd) };
  }
  // Where a company is paid: the account of its first speedboat that has one.
  async function bankOf(organizationId){
    for(const b of await sql`SELECT id FROM boats WHERE organization_id = ${organizationId} AND kind = 'speedboat' ORDER BY created_at`){
      const { bank } = await payTo({ boat_id: b.id, run: { stops: [] } });
      if(bank.number || bank.usd) return bank;
    }
    return {};
  }
  // An owner's first speedboat: they become a speedboat (or both) owner and
  // wait for the Super Admin before the public can buy.
  async function boatAdded(organizationId, kind){
    const other = kind === 'speedboat' ? 'cargo' : 'speedboat';
    await sql`UPDATE organizations SET owner_type = 'both' WHERE id = ${organizationId} AND owner_type = ${other}`;
    if(kind !== 'speedboat') return;
    if((await switches.all()).autoSales){ // switched on: nobody has to wait
      await sql`UPDATE organizations SET sells = 'yes' WHERE id = ${organizationId} AND sells = 'no'`;
      return;
    }
    const now = await sql`UPDATE organizations SET sells = 'waiting' WHERE id = ${organizationId} AND sells = 'no' RETURNING boat_name, owner_name`;
    if(now.length) await notifyAdmin('sales_request', `${now[0].owner_name} (${now[0].boat_name}) has a speedboat. Allow them to sell tickets to the public?`, { type:'organization', id: organizationId });
  }
  // What each speedboat is doing, for the Fleet list.
  async function statusOf(boatIds){
    const rows = await sql`
      SELECT * FROM (SELECT t.*, b.name AS boat_name, b.seats, b.reserved AS boat_reserved, row_number() OVER (PARTITION BY t.boat_id ORDER BY t.status = 'sea' DESC, t.day, t.leaves) AS n
        FROM speed_trips t JOIN boats b ON b.id = t.boat_id WHERE t.boat_id = ANY(${boatIds}::text[]) AND (t.status = 'sea' OR (t.status = 'open' AND t.day >= ${today()} AND (t.day || 'T' || t.leaves || ':00+05:00')::timestamptz > now() - interval '1 hour'))) AS x
      WHERE n <= 3 ORDER BY n`;
    const [trips, sailing] = await Promise.all([withNumbers(rows), rows.length ? onTrip(rows[0].organization_id, rows) : []]);
    const names = id => sailing[rows.findIndex(r => r.id === id)].filter(p => CREW.includes(p.job)).map(p => ({ name: p.name, job: p.job, away: p.away }));
    return Object.fromEntries(boatIds.map(id => {
      const mine = trips.filter(t => t.boatId === id), t = mine[0], now = t && (t.status === 'sea' || t.day === today());
      return [id, {
        status: !now ? 'free' : t.status === 'sea' ? 'sea' : 'planned', trip: now ? { origin: t.stops[0], destinations: t.stops.slice(1), date: t.day, departureTime: t.leaves } : null,
        trips: mine.map(x => ({ id: x.id, stops: x.stops, day: x.day, leaves: x.leaves, sea: x.status === 'sea', hire: x.hire, sold: x.sold, seats: x.seats, parcels: x.parcels, crew: names(x.id), otherCrew: crewChanged(rows.find(r => r.id === x.id)) })),
      }];
    }));
  }
  // What waits for the owner (`boatId` null: all boats) or the manager of a boat:
  // how many of each kind, and the first one to open.
  async function waiting(organizationId, boatId){
    const first = (code, rows) => rows.length ? [{ code, n: rows.length, boatId: rows[0].boat_id, tripId: rows[0].trip_id, id: rows[0].id, name: rows[0].name }] : [];
    const [slips, extras, refunds, late, asked, [agents]] = await Promise.all([
      sql`SELECT b.id, b.name, b.trip_id, t.boat_id FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.organization_id = ${organizationId} AND (${boatId}::text IS NULL OR t.boat_id = ${boatId}) AND b.status <> 'cancelled' AND b.paid_at IS NULL AND b.slip IS NOT NULL ORDER BY b.created_at LIMIT 50`,
      sql`SELECT b.id, b.name, b.trip_id, t.boat_id FROM speed_changes c JOIN speed_bookings b ON b.id = c.booking_id JOIN speed_trips t ON t.id = b.trip_id WHERE c.slip IS NOT NULL AND t.organization_id = ${organizationId} AND (${boatId}::text IS NULL OR t.boat_id = ${boatId}) ORDER BY c.created_at LIMIT 50`,
      // While the customer still chooses between another trip and the money there is nothing to do.
      sql`SELECT b.id, b.name, b.trip_id, t.boat_id FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.organization_id = ${organizationId} AND (${boatId}::text IS NULL OR t.boat_id = ${boatId}) AND b.status = 'cancelled' AND b.refund + b.refund_usd > 0 AND b.refunded_at IS NULL AND (b.refund_to IS NOT NULL OR b.ended IS DISTINCT FROM 'trip') ORDER BY b.created_at LIMIT 50`,
      changes.lateTrips(organizationId, boatId), hires.forHome(organizationId, boatId),
      sql`SELECT count(*)::int AS n FROM agent_payments WHERE organization_id = ${organizationId} AND status = 'wait'`,
    ]);
    return [
      ...first('late', late.map(x => ({ boat_id: x.boatId, trip_id: x.id, name: `${x.stops[0]} \u2192 ${x.stops[x.stops.length - 1]}, ${x.leaves}` }))),
      ...first('pay', [...slips, ...extras]), ...first('refund', refunds),
      ...(asked.on && asked.n ? [{ code: 'hire', n: asked.n }] : []), ...(agents.n ? [{ code: 'agents', n: agents.n }] : []),
    ];
  }
  /* ---------------- For the super admin ---------------- */
  async function tripsBetween(from, to, organizationId = null){
    if(to >= today()) await keepFilled(organizationId);
    await releaseAll(); await closeOverdue(organizationId);
    const rows = await sql`
      SELECT t.*, b.name AS boat_name, b.seats, b.reserved AS boat_reserved, b.status AS boat_status, b.is_primary, o.sells, o.status AS org_status, o.boat_name AS company,
             (${!PRO_ON}::boolean OR o.is_pro AND (o.pro_expires_at IS NULL OR o.pro_expires_at > now())) AS is_pro, EXISTS (SELECT 1 FROM speed_seats x WHERE x.trip_id = t.id) AS sold
      FROM speed_trips t JOIN boats b ON b.id = t.boat_id JOIN organizations o ON o.id = t.organization_id
      WHERE t.day BETWEEN ${from} AND ${to} AND (${organizationId}::text IS NULL OR o.id = ${organizationId}) ORDER BY t.day, t.leaves LIMIT 500`;
    // Why customers can't find a trip, if they can't.
    const hidden = t => isPublicTrip(t) ? '' : t.hire ? 'A private hire' : t.org_status !== 'active' ? 'The company is suspended' : t.boat_status !== 'active' ? 'The boat is suspended' : t.sells !== 'yes' ? 'Ticket sales are not allowed yet' : 'The company needs Pro';
    return (await withNumbers(rows)).map((t, i) => ({ id: t.id, kind: 'speedboat', boatId: rows[i].boat_id, boat: t.boatName, company: rows[i].company, organizationId: rows[i].organization_id, day: t.day, leaves: t.leaves, stops: t.stops, status: t.status, seats: t.seats, sold: t.sold, boarded: t.boarded, slips: t.slips, unpaid: t.unpaid, hidden: hidden(rows[i]) }));
  }
  async function findTickets(q, most){
    await releaseAll();
    const like = `%${q}%`, code = cleanCode(q), digits = q.replace(/\D/g, ''), number = digits.length >= 3 && !/[a-z]/i.test(q) ? `%${digits.slice(-7)}%` : null;
    const rows = await sql`
      SELECT b.*, b.slip IS NOT NULL AS has_slip, t.day, t.leaves, t.run, t.status AS trip_status, bo.name AS boat, o.boat_name AS company, o.id AS organization_id, o.contact_number
      FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id JOIN boats bo ON bo.id = t.boat_id JOIN organizations o ON o.id = t.organization_id
      WHERE ${q} = '' OR (${code} <> '' AND b.code = ${code}) OR b.name ILIKE ${like} OR b.mobile ILIKE ${number || like} ORDER BY b.created_at DESC LIMIT ${most}`;
    const list = await bookingsWhere(rows);
    return list.map((b, i) => {
      const r = rows[i];
      return { code: b.code, name: b.name, mobile: b.mobile, day: r.day, leaves: r.leaves, way: r.run.stops.slice(b.from, b.to + 1), boat: r.boat, company: r.company, organizationId: r.organization_id, call: r.contact_number, tripStatus: r.trip_status,
        status: b.status, paid: !!b.paidAt, hasSlip: b.hasSlip, slipRefused: b.slipRefused, ended: b.ended, total: b.total, totalUsd: b.totalUsd, refund: b.refund, refundUsd: b.refundUsd, refundedAt: b.refundedAt, madeAt: r.created_at,
        people: b.people.map(p => ({ seat: p.seat, name: p.name, boarded: !!p.boardedAt })) };
    });
  }

  const forAgents = { guestBooking, guestPaid, guestRefused, keepFilled, releaseAll, tripRow, stopNames, findTrips, showSeats, sellRequest, bankOf, hires };
  // While the server runs: trips nobody marked as left, and hires nobody answered or paid.
  async function watchHires(){
    try{ await releaseAll(); await hires.endLate(); }catch(e){ console.error('hires not looked at', e); }
    setTimeout(watchHires, 10 * 60000).unref();
  }
  const watchLate = () => { changes.watchLate(); watchHires(); };
  return { forAgents, hiresOf: hires.waitingOf, watchLate, keepFilled, ensureSchema, addRoutes, boatAdded, statusOf, waiting, tripsBetween, findTickets };
};
