// When plans change. Two sides of the same thing:
//  - a trip nobody marked as left: the owner and the managers are asked what
//    happened, and after 24 hours without an answer the app decides;
//  - a paid ticket: the customer goes on another trip or gets money back, by
//    the rules of the boat (ticketMay in booking-rules.js).
const crypto = require('crypto');
const { answer, no, photoOf, LEADS } = require('./api-tools');
const { maldivesDay } = require('./fleet-rules');
const rules = require('./booking-rules');
const agentRules = require('./agent-rules'), hireRules = require('./hire-rules');

const HOUR = 3600000, DECIDE = 24 * HOUR, REMIND = [8 * HOUR, 20 * HOUR];
const GONE = 'We can\u2019t find that ticket. Check the code.', SIGN_IN = 'Sign in with the mobile number this ticket was booked with.', NOT_NOW = 'This can\u2019t be changed any more. Call the boat.';
const CHECKING = 'The boat is checking your payment for the other trip first.', AGAIN = 'Something changed just now. Look at it again.', TAKEN = 'One of these seats was just taken. Choose again.';
const words = (v, most) => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, most) : '';

module.exports = function createTicketChanges(o){
  const { sql, auth, notices, switches, encryptField, decryptField, tripRow, stepOf, layoutOf, freeSeats, heldSeats, takenSeats, release, releaseAll, refusal, closing, keepFilled, showTrip, myTrip, myBooking, cancelBooking, cleanCode, newCode, sellers } = o;
  const { limit, requireBoat } = auth;

  async function ensureSchema(){
    // rules: those the customer saw when booking. moved_from: the time this trip
    // had before the boat changed it. changes: how often the customer chose
    // another trip, and refund_cap the most percent that can go back since then.
    // refund_to: the account they want the money on; refund_slip: the boat's transfer.
    await sql`ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS rules JSONB, ADD COLUMN IF NOT EXISTS moved_from TEXT, ADD COLUMN IF NOT EXISTS changes INTEGER NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS refund_cap INTEGER, ADD COLUMN IF NOT EXISTS refund_to TEXT, ADD COLUMN IF NOT EXISTS refund_slip TEXT`;
    // Why the boat cancelled the trip, in its own words. Passengers read it.
    await sql`ALTER TABLE speed_trips ADD COLUMN IF NOT EXISTS cancel_reason TEXT`;
    // A group that went on over several trips: the booking they were all on first.
    await sql`ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS split_of TEXT`;
    await sql`CREATE INDEX IF NOT EXISTS speed_bookings_split_idx ON speed_bookings (split_of) WHERE split_of IS NOT NULL`;
    // Another trip that costs more: its seats are kept until the difference is paid.
    await sql`
      CREATE TABLE IF NOT EXISTS speed_changes (
        booking_id  TEXT PRIMARY KEY REFERENCES speed_bookings(id) ON DELETE CASCADE,
        trip_id     TEXT NOT NULL REFERENCES speed_trips(id) ON DELETE CASCADE,
        from_stop   INTEGER NOT NULL,
        to_stop     INTEGER NOT NULL,
        people      JSONB NOT NULL,
        extra       NUMERIC NOT NULL,
        extra_usd   NUMERIC NOT NULL,
        cap         INTEGER NOT NULL,
        keep_until  TIMESTAMPTZ,
        slip        TEXT,
        refused     BOOLEAN NOT NULL DEFAULT false,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS speed_changes_trip_idx ON speed_changes (trip_id)`;
  }

  /* ---------------- A trip nobody marked as left ---------------- */
  // Ends a trip with everything booked on it. A slip nobody looked at counts as
  // money that goes back: the boat sees it before paying.
  async function endTrip(t, { session, missed, reason: why } = {}){
    const reason = words(why, 60).replace(/[.\s]+$/, '') || null;
    const booked = await notices.bookedOn(t);
    const [ended] = await sql.transaction([
      sql`UPDATE speed_trips SET status = 'cancelled', missed = ${!!missed}::boolean, cancel_reason = ${reason} WHERE id = ${t.id} AND status = 'open' AND day = ${t.day} AND leaves = ${t.leaves} RETURNING id`,
      sql`UPDATE speed_bookings SET status = 'cancelled', ended = 'trip', keep_until = NULL, moved_from = NULL, 
            refund = CASE WHEN paid_at IS NOT NULL OR (slip IS NOT NULL AND agent IS NULL AND (got_at IS NOT NULL OR deposit + deposit_usd = 0)) THEN total - commission WHEN got_at IS NOT NULL OR (slip IS NOT NULL AND agent IS NULL) THEN deposit ELSE 0 END,
            refund_usd = CASE WHEN paid_at IS NOT NULL OR (slip IS NOT NULL AND agent IS NULL AND (got_at IS NOT NULL OR deposit + deposit_usd = 0)) THEN total_usd - commission_usd WHEN got_at IS NOT NULL OR (slip IS NOT NULL AND agent IS NULL) THEN deposit_usd ELSE 0 END, refunded_at = CASE WHEN agent IS NOT NULL THEN now() END
          WHERE trip_id = ${t.id} AND status <> 'cancelled' AND EXISTS (SELECT 1 FROM speed_trips WHERE id = ${t.id} AND status = 'cancelled')`,
      // Changes to or from this trip that were not paid yet end too. What was paid stays for the boat to look at.
      sql`WITH gone AS (DELETE FROM speed_changes c WHERE c.slip IS NULL AND (c.trip_id = ${t.id} OR EXISTS (SELECT 1 FROM speed_bookings b WHERE b.id = c.booking_id AND b.trip_id = ${t.id})) AND EXISTS (SELECT 1 FROM speed_trips WHERE id = ${t.id} AND status = 'cancelled') RETURNING booking_id, trip_id)
          DELETE FROM speed_seats WHERE (booking_id, trip_id) IN (SELECT booking_id, trip_id FROM gone) OR (trip_id = ${t.id} AND EXISTS (SELECT 1 FROM speed_trips WHERE id = ${t.id} AND status = 'cancelled'))`,
    ]);
    if(ended.length) notices.changed(t, booked, session, undefined, missed, reason);
    return ended.length > 0;
  }
  // The boat did leave: somebody only forgot to mark it. Tickets stay as they were used.
  async function sailed(t, by){
    const last = 2 * (t.run.stops.length - 1);
    const done = await sql`
      UPDATE speed_trips SET status = 'done', step = ${last}, left_at = (day || 'T' || leaves || ':00+05:00')::timestamptz, done_at = now(), board_ask = NULL
      WHERE id = ${t.id} AND status = 'open' AND step = 0 AND day = ${t.day} AND leaves = ${t.leaves} RETURNING id`;
    if(!done.length) return false;
    // A change to this trip that was never paid.
    await sql`WITH gone AS (DELETE FROM speed_changes WHERE trip_id = ${t.id} AND slip IS NULL RETURNING booking_id) DELETE FROM speed_seats WHERE trip_id = ${t.id} AND booking_id IN (SELECT booking_id FROM gone)`;
    if(by === 'app') notices.countsAsLeft(t);
    notices.unpaid(t);
    return true;
  }
  // Asks about the trips whose time is over, reminds twice, and decides after a
  // day: with somebody on board the boat has left, otherwise it was cancelled.
  // The day counts from the question, so a server that slept never surprises anyone.
  async function askLate(organizationId){
    const rows = await sql`
      SELECT t.id, t.late_asked, t.late_told FROM speed_trips t WHERE t.status = 'open' AND t.step = 0 AND t.day <= ${maldivesDay(Date.now())} AND (${organizationId}::text IS NULL OR t.organization_id = ${organizationId})
        AND (t.day || 'T' || t.leaves || ':00+05:00')::timestamptz <= now() - interval '1 hour' LIMIT 200`;
    for(const r of rows){
      const since = r.late_asked ? Date.now() - new Date(r.late_asked).getTime() : -1;
      if(since >= DECIDE){
        await release(r.id);
        const t = await tripRow(r.id);
        if(!t || !rules.overdue(t)) continue;
        const aboard = await sql`SELECT 1 FROM speed_passengers p JOIN speed_bookings b ON b.id = p.booking_id WHERE b.trip_id = ${t.id} AND b.status <> 'cancelled' AND p.boarded_at IS NOT NULL LIMIT 1`;
        if(aboard.length) await sailed(t, 'app'); else await endTrip(t, { missed: true });
        continue;
      }
      const stage = since < 0 ? 0 : REMIND.filter(x => since >= x).length;
      if(since >= 0 && stage <= r.late_told) continue;
      const [told] = await sql`UPDATE speed_trips SET late_asked = COALESCE(late_asked, now()), late_told = ${stage} WHERE id = ${r.id} AND status = 'open' AND step = 0 AND (${since < 0}::boolean AND late_asked IS NULL OR ${since >= 0}::boolean AND late_told < ${stage}) RETURNING late_asked`;
      if(told) notices.happened(await tripRow(r.id), stage, new Date(new Date(told.late_asked).getTime() + DECIDE));
    }
  }
  // Somebody opens a ticket of such a trip.
  async function askLateOf(code){
    const [t] = await sql`SELECT t.organization_id, t.day, t.leaves, t.status, t.step FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE b.code = ${code}`;
    if(t && rules.overdue(t)) await askLate(t.organization_id);
  }
  // While the server runs it looks by itself, when the next answer is due.
  let timer = null;
  async function watchLate(){
    let wait = HOUR;
    try{
      await askLate(null);
      const rows = await sql`SELECT day, leaves, late_asked FROM speed_trips t WHERE status = 'open' AND step = 0 AND day <= ${maldivesDay(Date.now() + 24 * HOUR)} AND EXISTS (SELECT 1 FROM speed_bookings b WHERE b.trip_id = t.id AND b.status <> 'cancelled')`;
      const due = rows.flatMap(t => t.late_asked ? [...REMIND, DECIDE].map(x => new Date(t.late_asked).getTime() + x) : [rules.leavesAt(t) + rules.LATEST]).map(at => at - Date.now()).filter(x => x > 0);
      wait = Math.max(60000, Math.min(HOUR, ...due) + 1000);
    }catch(e){ console.error('late trips failed', e); }
    clearTimeout(timer);
    timer = setTimeout(watchLate, wait);
    timer.unref();
  }
  const lateTrips = async (organizationId, boatId) => (await sql`
    SELECT t.id, t.boat_id, t.day, t.leaves, t.run, t.late_asked, b.name AS boat_name, (SELECT count(*)::int FROM speed_bookings x WHERE x.trip_id = t.id AND x.status <> 'cancelled') AS bookings
    FROM speed_trips t JOIN boats b ON b.id = t.boat_id WHERE t.status = 'open' AND t.step = 0 AND t.day <= ${maldivesDay(Date.now())} AND t.organization_id = ${organizationId} AND (${boatId}::text IS NULL OR t.boat_id = ${boatId})
      AND (t.day || 'T' || t.leaves || ':00+05:00')::timestamptz <= now() - interval '1 hour' ORDER BY t.day, t.leaves LIMIT 50`)
    .map(t => ({ id: t.id, boatId: t.boat_id, day: t.day, leaves: t.leaves, stops: t.run.stops, boatName: t.boat_name, bookings: t.bookings, until: t.late_asked ? new Date(new Date(t.late_asked).getTime() + DECIDE).toISOString() : undefined }));
  // The boat gave the trip another time: tickets go along, and whoever paid may
  // choose. Back at its first time nothing has changed. Those who were counted
  // on board of a trip that did not go board again.
  // `wanted`: the customer asked for it.
  async function tripMoved(t, day, leaves, wanted){
    const was = `${t.day} ${t.leaves}`, now = `${day} ${leaves}`;
    if(!wanted) await sql`UPDATE speed_bookings SET moved_from = CASE WHEN moved_from = ${now} THEN NULL ELSE COALESCE(moved_from, ${was}) END WHERE trip_id = ${t.id} AND status <> 'cancelled'`;
    // Seats kept until they are paid: there is time again to pay or to choose.
    const keep = rules.holdUntil({ day, leaves }, t.hold_hours, Date.now());
    await sql`UPDATE speed_bookings SET keep_until = GREATEST(keep_until, ${keep}::timestamptz) WHERE trip_id = ${t.id} AND status = 'held' AND keep_until > now()`;
    if(rules.overdue(t)) await sql`UPDATE speed_passengers SET boarded_at = NULL WHERE booking_id IN (SELECT id FROM speed_bookings WHERE trip_id = ${t.id} AND status <> 'cancelled')`;
  }

  /* ---------------- What a ticket may do ---------------- */
  const paidIn = b => !!b.paid_at || (!b.agent && !!b.slip && b.status === 'cancelled');
  const money = b => ({ mvr: agentRules.round(b.total - b.commission), usd: agentRules.round(b.total_usd - b.commission_usd) });
  // The refund charge is per person who paid, and never for what the boat did.
  function mayOf(b, t, people, now = Date.now()){
    const boarded = people.some(p => p.boarded_at || p.boardedAt);
    if(b.hire) return hireMay(b, t, boarded, now);
    if(!paidIn(b)){
      // Money on its way, to the boat or from a guest to the agent, is looked at first.
      const open = !b.slip && !b.guest_slip && !b.guest_paid_at && (b.status !== 'cancelled' || (b.ended === 'trip' && !b.agent));
      const fault = open ? rules.unpaidMay({ ended: b.status === 'cancelled', moved: !!b.moved_from, boarded }, t, t.ticket_rules, now) : null;
      return { change: !!fault, pct: 0, fault, unpaid: true, refund: 0, refundUsd: 0 };
    }
    const may = rules.ticketMay({ rules: b.rules || t.ticket_rules, cancelled: b.status === 'cancelled', waits: b.ended === 'trip' && !b.agent && !b.refunded_at && Number(b.refund) + Number(b.refund_usd) > 0, asked: !!b.refund_to, moved: !!b.moved_from, changes: b.changes, cap: b.refund_cap, boarded }, t, now);
    const all = money(b), r = rules.ticketRules(b.rules || t.ticket_rules), payers = usd => people.filter(p => p.usd === usd && Number(p.fare) > 0).length;
    const part = (n, charge, usd) => Math.max(0, agentRules.round(n * may.pct / 100 - (may.fault ? 0 : charge * payers(usd))));
    return { ...may, refund: b.status === 'cancelled' ? Number(b.refund) : part(all.mvr, r.charge, false), refundUsd: b.status === 'cancelled' ? Number(b.refund_usd) : part(all.usd, r.chargeUsd, true) };
  }
  // A private hire: all of it back until some hours before it leaves, after that
  // all but the deposit. What the boat cancels or moves goes back in full.
  function hireMay(b, t, boarded, now){
    const none = { change: false, pct: 0, fault: null, refund: 0, refundUsd: 0, hire: true };
    if(b.status === 'cancelled'){
      const waits = !b.agent && !b.refunded_at && Number(b.refund) + Number(b.refund_usd) > 0;
      return { ...none, pct: waits ? 100 : 0, fault: waits && b.ended === 'trip' ? 'trip' : null, refund: waits ? Number(b.refund) : 0, refundUsd: waits ? Number(b.refund_usd) : 0 };
    }
    if(!b.paid_at && !b.got_at) return { ...none, unpaid: true, cancel: !b.slip };
    if(boarded || b.slip || t.status !== 'open' || now >= rules.leavesAt(t)) return none;
    const back = hireRules.backNow(b, t, b.hire.deposit, b.hire.free, now), all = hireRules.paidSoFar(b), full = b.moved_from || back.early;
    return { ...none, cancel: true, pct: full ? 100 : 0, fault: b.moved_from ? 'moved' : null, refund: full ? all.mvr : back.mvr, refundUsd: full ? all.usd : back.usd };
  }
  // Is this phone theirs? A number of the Maldives signs in with a code. One
  // from abroad gets no text message, so there the link is all there is, and
  // the boat is told to check before it pays.
  const local = b => /^[79]\d{6}$/.test(b.mobile);
  const owns = async (req, b) => { const me = await auth.customerOf(req); return b.agent ? me === b.agent : !local(b) || me === b.mobile; };
  const full = async code => (await sql`SELECT * FROM speed_bookings WHERE code = ${cleanCode(code)}`)[0];
  const peopleOf = b => sql`SELECT * FROM speed_passengers WHERE booking_id = ${b.id} ORDER BY length(seat), seat`;
  const changeOf = async b => (await sql`SELECT * FROM speed_changes WHERE booking_id = ${b.id} AND (keep_until IS NULL OR keep_until > now())`)[0];
  const account = b => { try{ return b.refund_to ? JSON.parse(decryptField(b.refund_to, b.id)) : null; }catch(e){ return null; } };
  const showChange = (c, t) => ({ tripId: t.id, day: t.day, leaves: t.leaves, stops: t.run.stops, from: c.from_stop, to: c.to_stop, boatName: t.boat_name, seats: c.people.map(p => p.seat), extra: Number(c.extra), extraUsd: Number(c.extra_usd), keepUntil: c.keep_until || undefined, hasSlip: !!c.slip, refused: c.refused, off: t.status !== 'open' });

  // For the page of a ticket.
  async function forCustomer(req, b, t){
    const late = rules.overdue(t);
    if(b.agent && (await auth.customerOf(req)) !== b.agent) return { late };
    const people = await peopleOf(b), may = mayOf(b, t, people), mine = await owns(req, b), c = await changeOf(b);
    const first = b.split_of || b.id, parts = mine ? await sql`SELECT x.code, x.status, t.day, t.leaves, n.name AS "boatName", (SELECT count(*)::int FROM speed_passengers p WHERE p.booking_id = x.id) AS seats FROM speed_bookings x JOIN speed_trips t ON t.id = x.trip_id JOIN boats n ON n.id = t.boat_id WHERE (x.split_of = ${first} OR x.id = ${first}) AND x.id <> ${b.id} ORDER BY t.day, t.leaves` : [];
    const repaid = b.status === 'cancelled' && !b.agent && Number(b.refund) + Number(b.refund_usd) > 0;
    return {
      late, rules: rules.ticketRules(b.rules || t.ticket_rules), may: { ...may, signIn: !mine }, movedFrom: b.status !== 'cancelled' && b.moved_from ? { day: b.moved_from.slice(0, 10), leaves: b.moved_from.slice(11) } : undefined,
      change: c ? showChange(c, await tripRow(c.trip_id)) : undefined, parts: parts.length ? parts : undefined,
      back: repaid ? { asked: !!b.refund_to, to: mine ? account(b) : undefined, slip: !!b.refund_slip } : undefined,
    };
  }
  // For the people of the boat: what waits on a booking, and what the rules say.
  async function forStaff(t, rows, shown, sells){
    const waiting = sells ? await sql`SELECT c.* FROM speed_changes c JOIN speed_bookings b ON b.id = c.booking_id WHERE b.trip_id = ${t.id} AND (c.keep_until IS NULL OR c.keep_until > now())` : [];
    const to = {};
    for(const c of waiting) to[c.trip_id] = to[c.trip_id] || await tripRow(c.trip_id);
    const byId = new Map(rows.map(b => [b.id, b]));
    return shown.map(b => {
      const row = byId.get(b.id), c = waiting.find(x => x.booking_id === b.id);
      const may = b.status !== 'cancelled' && (row.paid_at || row.got_at) ? mayOf(row, t, b.people) : null, free = !row.paid_at && !row.slip && mayOf(row, t, b.people).change;
      return { ...b, ...(may && { rulePct: may.pct, ruleBack: { mvr: may.refund, usd: may.refundUsd }, fault: may.fault || undefined }), ...(free && { canChoose: true }), ...(c && { change: showChange(c, to[c.trip_id]) }), ...(sells && b.refundAsked && { refundTo: account(row), abroad: !local(row) }) };
    });
  }
  // Slips for the difference, for the list of payments to check.
  const toCheck = async (organizationId, boatId) => (await sql`
    SELECT b.id, b.code, b.name, b.trip_id, c.extra::float8 AS total, c.extra_usd::float8 AS "totalUsd" FROM speed_changes c JOIN speed_bookings b ON b.id = c.booking_id JOIN speed_trips t ON t.id = b.trip_id
    WHERE c.slip IS NOT NULL AND t.organization_id = ${organizationId} AND (${boatId}::text IS NULL OR t.boat_id = ${boatId}) ORDER BY c.created_at LIMIT 50`);

  /* ---------------- Another trip ---------------- */
  // The same islands in the same order on trip `t`, or null.
  function partOf(t, old, b){
    const at = i => t.run.stops.findIndex(s => rules.sameStop(s, old.run.stops[i])), from = at(b.from_stop), to = at(b.to_stop);
    return from < 0 || to <= from ? null : { from, to };
  }
  // What it costs more than the ticket did. The boat's own change is free, and
  // a cheaper trip gives nothing back. Null: no price for one of them.
  function moreFor(t, part, people, b, fault){
    if(people.some(p => p.usd) && !t.run.fares[`${part.from}-${part.to}`].usd) return null;
    const fares = people.map(p => rules.fare(t.run, part.from, part.to, { visitor: p.usd, child: p.child, infant: p.infant })), sum = usd => agentRules.round(people.reduce((n, p, i) => p.usd === usd ? n + fares[i] : n, 0));
    const extra = fault ? 0 : Math.max(0, agentRules.round(sum(false) - b.total)), extraUsd = fault ? 0 : Math.max(0, agentRules.round(sum(true) - b.total_usd));
    return { extra, extraUsd, fares: people.map((p, i) => (p.usd ? extraUsd : extra) ? fares[i] : Number(p.fare)) };
  }
  // Every trip this ticket can go on: { t, part, more }, the first ones first.
  async function choices(b, old, people, fault, only){
    await keepFilled(null);
    const until = maldivesDay(rules.leavesAt(old) + rules.CHANGE_DAYS * 24 * HOUR), now = Date.now(), closes = closing(await switches.all());
    const rows = await sql`
      SELECT t.*, x.name AS boat_name, x.seats, x.reserved AS boat_reserved, o.hold_hours, EXISTS (SELECT 1 FROM speed_seats y WHERE y.trip_id = t.id) AS sold
      FROM speed_trips t JOIN boats x ON x.id = t.boat_id JOIN organizations o ON o.id = t.organization_id
      WHERE t.organization_id = ${old.organization_id} AND t.hire IS NULL AND t.status = 'open' AND t.step = 0 AND t.day >= ${maldivesDay(now)} AND t.day <= ${until} AND (${only || null}::text IS NULL OR t.id = ${only || null})
        AND x.status = 'active' AND o.status = 'active' AND NOT (${b.status !== 'cancelled'}::boolean AND t.id = ${b.trip_id}) ORDER BY t.day, t.leaves LIMIT 1000`;
    return rows.map(t => { const part = partOf(t, old, b); return { t, part, more: part && moreFor(t, part, people, b, fault) }; })
      .filter(x => x.more && rules.selling(stepOf(x.t), x.part.from, true, now, closes));
  }
  /* Some of the group go on this trip and the others on another one, or they
     get their money back. Those who go now become a booking of their own first,
     with their share of the money, and that one moves like any other. */
  // Only what is paid and checked can be shared out.
  const canSplit = (b, people) => people.length > 1 && !b.agent && !!b.paid_at;
  // What `some` of the people paid of `sum`.
  function shareOf(people, some, sum, usd){
    const of = list => list.reduce((n, p) => p.usd === usd ? n + Number(p.fare) : n, 0), all = of(people);
    return all ? agentRules.round(Number(sum) * of(some) / all) : 0;
  }
  function partFrom(b, people, some){
    const part = { id: crypto.randomUUID(), code: newCode(), split_of: b.split_of || b.id };
    for(const k of ['total', 'commission', 'refund']){ part[k] = shareOf(people, some, b[k], false); part[`${k}_usd`] = shareOf(people, some, b[`${k}_usd`], true); }
    if(b.slip) part.slip = encryptField(decryptField(b.slip, b.id), part.id);
    return part;
  }
  const splitOff = (b, people, some, x) => [
    sql`SELECT 1 FROM speed_bookings WHERE id = ${b.id} FOR UPDATE`,
    sql`INSERT INTO speed_bookings SELECT (jsonb_populate_record(b, ${JSON.stringify(x)}::jsonb)).* FROM speed_bookings b WHERE id = ${b.id}`,
    sql`WITH up AS (
          UPDATE speed_bookings SET total = total - ${x.total}, total_usd = total_usd - ${x.total_usd}, commission = commission - ${x.commission}, commission_usd = commission_usd - ${x.commission_usd}, refund = refund - ${x.refund}, refund_usd = refund_usd - ${x.refund_usd}
          WHERE id = ${b.id} AND trip_id = ${b.trip_id} AND status = ${b.status} AND changes = ${b.changes} AND total = ${b.total} AND total_usd = ${b.total_usd} AND refund = ${b.refund} AND refund_usd = ${b.refund_usd} AND paid_at IS NOT NULL AND refunded_at IS NULL AND refund_to IS NULL AND moved_from IS NOT DISTINCT FROM ${b.moved_from}
            AND (SELECT count(*) FROM speed_passengers p WHERE p.booking_id = ${b.id} AND p.boarded_at IS NULL) = ${people.length}::int RETURNING 1)
        SELECT 1 / (SELECT count(*) FROM up)::int AS ok`,
    // Seats kept for the whole group on another trip, not paid yet.
    sql`WITH gone AS (DELETE FROM speed_changes WHERE booking_id = ${b.id} AND slip IS NULL RETURNING trip_id) DELETE FROM speed_seats WHERE booking_id = ${b.id} AND trip_id IN (SELECT trip_id FROM gone)`,
    sql`WITH up AS (UPDATE speed_passengers SET booking_id = ${x.id} WHERE booking_id = ${b.id} AND id = ANY(${some.map(p => p.id)}::text[]) RETURNING 1) SELECT 1 / (CASE WHEN (SELECT count(*) FROM up) = ${some.length}::int THEN 1 ELSE 0 END) AS ok`,
    sql`UPDATE speed_seats SET booking_id = ${x.id} WHERE booking_id = ${b.id} AND trip_id = ${b.trip_id} AND seat = ANY(${some.map(p => p.seat)}::text[])`,
  ];
  // Puts the booking on its new trip, all of it or nothing.
  async function goOn(b, t, part, people, seats, more, { cap, counts, change, before = [] }){
    // Booked in the app and not paid yet: the seats are kept for a while, as always.
    const keep = !b.paid_at && !b.slip && (b.public || b.agent) ? rules.holdUntil(stepOf(t), t.hold_hours, Date.now()) : null;
    try{
      await sql.transaction([
        ...before,
        release(t.id),
        sql`WITH up AS (
              UPDATE speed_bookings b SET trip_id = ${t.id}, from_stop = ${part.from}, to_stop = ${part.to}, total = total + ${more.extra}, total_usd = total_usd + ${more.extraUsd}, status = ${keep ? 'held' : 'booked'}, ended = NULL, keep_until = ${keep}::timestamptz,
                refund = 0, refund_usd = 0, moved_from = NULL, changes = changes + ${counts ? 1 : 0}::int, refund_cap = LEAST(COALESCE(refund_cap, 100), ${cap}::int)
              WHERE b.id = ${b.id} AND b.trip_id = ${b.trip_id} AND b.status = ${b.status} AND b.changes = ${b.changes} AND b.refunded_at IS NULL AND b.refund_to IS NULL AND b.moved_from IS NOT DISTINCT FROM ${b.moved_from}
                AND NOT EXISTS (SELECT 1 FROM speed_passengers p WHERE p.booking_id = b.id AND p.boarded_at IS NOT NULL) AND EXISTS (SELECT 1 FROM speed_trips WHERE id = ${t.id} AND status = 'open' AND step <= ${2 * part.from}::int) RETURNING 1)
            SELECT 1 / (SELECT count(*) FROM up)::int AS ok`,
        ...(change ? [sql`WITH c AS (DELETE FROM speed_changes WHERE booking_id = ${b.id} AND trip_id = ${t.id} RETURNING 1) SELECT 1 / (SELECT count(*) FROM c)::int AS ok`]
          : [sql`WITH c AS (DELETE FROM speed_changes WHERE booking_id = ${b.id} AND slip IS NULL RETURNING 1) SELECT count(*) FROM c`]),
        sql`DELETE FROM speed_seats WHERE booking_id = ${b.id}`,
        ...takeSeats(b, t, part, seats),
        ...people.map((p, i) => sql`UPDATE speed_passengers SET seat = ${seats[i]}, fare = ${more.fares[i]} WHERE id = ${p.id}`),
      ]);
      return null;
    }catch(e){ const why = refusal(e); if(!why) throw e; return why; }
  }
  // In one order, so two groups wanting the same seats don't wait for each other.
  const takeSeats = (b, t, part, seats) => [
    sql`UPDATE speed_trips SET layout = CASE WHEN layout IS NOT NULL AND EXISTS (SELECT 1 FROM speed_seats WHERE trip_id = ${t.id}) THEN layout ELSE ${JSON.stringify(layoutOf(t))}::jsonb END WHERE id = ${t.id}`,
    ...[...seats].sort((x, y) => x - y).map(n => sql`INSERT INTO speed_seats (trip_id, seat, leg, booking_id) SELECT (SELECT id FROM speed_trips WHERE id = ${t.id} AND status = 'open' AND run->'stops' = ${JSON.stringify(t.run.stops)}::jsonb), ${n}, leg, ${b.id} FROM generate_series(${part.from}::int, ${part.to - 1}::int) AS leg`),
  ];

  // The ticket of a request, when its owner may still do something with it.
  async function mine(req, res, need){
    const b = await full(req.params.code);
    if(!b) return no(res, 404, GONE), null;
    if(!(await owns(req, b))) return res.status(401).json({ ok:false, signIn: true, error: SIGN_IN }), null;
    const t = await tripRow(b.trip_id), people = await peopleOf(b), may = mayOf(b, t, people);
    if(need && !need(may, b)) return no(res, 409, NOT_NOW), null;
    const c = await changeOf(b);
    if(need && c && c.slip) return no(res, 409, CHECKING), null;
    return { b, t, people, may, c };
  }

  function addRoutes(app, base){
    /* The boat */
    app.post(`${base}/trips/:tripId/sailed`, requireBoat(...LEADS), answer(async (req, res) => {
      const t = await myTrip(req, req.params.tripId);
      if(!t) return no(res, 404, 'This is no longer here.');
      if(t.status === 'done') return res.json({ ok:true });
      if(!rules.overdue(t)) return no(res, 409, AGAIN);
      await release(t.id);
      if(!(await sailed(t))) return no(res, 409, AGAIN);
      res.json({ ok:true });
    }));
    // The difference for another trip: it is there, or the slip is not right.
    app.post(`${base}/bookings/:bookingId/change`, ...sellers, answer(async (req, res) => {
      const own = await myBooking(req, req.params.bookingId), yes = (req.body || {}).ok;
      if(!own) return no(res, 404, 'This is no longer here.');
      if(typeof yes !== 'boolean') return no(res, 400, 'Something went wrong. Try again.');
      const [b] = await sql`SELECT * FROM speed_bookings WHERE id = ${own.id}`, c = await changeOf(b), t = c && await tripRow(c.trip_id);
      if(!c) return no(res, 409, AGAIN);
      if(yes){
        if(t.status !== 'open') return no(res, 409, 'That trip does not go any more. Give the difference back to the customer and choose \u201cNot right\u201d.');
        const people = await peopleOf(b), of = people.map(p => c.people.find(x => x.id === p.id));
        if(of.some(x => !x)) return no(res, 409, AGAIN);
        const why = await goOn(b, t, { from: c.from_stop, to: c.to_stop }, people, of.map(x => x.seat), { extra: Number(c.extra), extraUsd: Number(c.extra_usd), fares: of.map(x => x.fare) }, { cap: c.cap, counts: true, change: true });
        if(why) return no(res, 409, why);
        notices.booking(b.id, 'other');
        return res.json({ ok:true, tripId: t.id });
      }
      const keep = b.status !== 'cancelled' && t.status === 'open' ? keepFor(t, await tripRow(b.trip_id)) : null;
      if(keep) await sql`UPDATE speed_changes SET slip = NULL, refused = true, keep_until = ${keep}::timestamptz WHERE booking_id = ${b.id}`;
      else await dropChange(b.id);
      notices.booking(b.id, 'notother');
      res.json({ ok:true });
    }));
    app.get(`${base}/bookings/:bookingId/changeslip`, ...sellers, answer(async (req, res) => {
      const b = await myBooking(req, req.params.bookingId), c = b && await changeOf(b);
      if(!c || !c.slip) return no(res, 404, 'There is no photo.');
      res.json({ ok:true, photo: decryptField(c.slip, b.id) });
    }));

    /* The customer, with the code of the ticket */
    const at = '/api/public/speed/tickets/:code';
    const canChange = may => may.change;
    app.get(`${at}/trips`, limit('ticket-trips', 120, 10), answer(async (req, res) => {
      await releaseAll();
      const x = await mine(req, res, canChange);
      if(!x) return;
      const all = await choices(x.b, x.t, x.people, x.may.fault), days = [...new Set(all.map(y => y.t.day))], day = days.includes(req.query.day) ? req.query.day : days[0] || null;
      // `list`: from this day on, a dozen trips or so, and the day to go on from. Otherwise only this day.
      let last = days.indexOf(day);
      if(req.query.list) while(last < days.length - 1 && all.filter(y => y.t.day >= day && y.t.day <= days[last]).length < 12) last++;
      res.json({ ok:true, days, day, free: !!x.may.fault, unpaid: x.may.unpaid, from: x.t.run.stops[x.b.from_stop], to: x.t.run.stops[x.b.to_stop], seats: x.people.length, agent: !!x.b.agent, split: canSplit(x.b, x.people), next: (req.query.list && days[last + 1]) || undefined,
        trips: await Promise.all(all.filter(y => y.t.day >= day && y.t.day <= days[last]).map(async ({ t, part, more }) => ({ id: t.id, day: t.day, leaves: t.leaves, boatName: t.boat_name, extra: more.extra, extraUsd: more.extraUsd, left: (await freeSeats(t, part.from, part.to)).size }))) });
    }));
    app.get(`${at}/trips/:tripId`, limit('ticket-trip', 240, 10), answer(async (req, res) => {
      await release(req.params.tripId);
      const x = await mine(req, res, canChange);
      if(!x) return;
      const [y] = await choices(x.b, x.t, x.people, x.may.fault, req.params.tripId);
      if(!y) return no(res, 404, 'This trip can\u2019t be chosen any more.');
      const { b, people, may } = x, r = y.t.run, each = canSplit(b, people);
      res.json({ ok:true, seats: x.people.length, old: x.people.map(p => p.seat), split: each, free: !!may.fault, unpaid: may.unpaid, waits: b.status === 'cancelled',
        // What each of them paid, and pays on this trip.
        people: each ? people.map(p => ({ id: p.id, name: p.name, seat: p.seat, usd: p.usd, paid: shareOf(people, [p], p.usd ? b.total_usd : b.total, p.usd), fare: rules.fare(r, y.part.from, y.part.to, { visitor: p.usd, child: p.child, infant: p.infant }) })) : undefined,
        extra: y.more.extra, extraUsd: y.more.extraUsd,
        trip: { id: y.t.id, day: y.t.day, leaves: y.t.leaves, boatName: y.t.boat_name, stops: y.t.run.stops, ...y.part, left: (await freeSeats(y.t, y.part.from, y.part.to)).size, layout: layoutOf(y.t), taken: [...new Set([...await takenSeats(y.t.id, y.part.from, y.part.to), ...heldSeats(y.t)])] } });
    }));
    app.post(`${at}/move`, limit('ticket-move', 30, 60), answer(async (req, res) => {
      const x = await mine(req, res, canChange), v = req.body || {}, seats = Array.isArray(v.seats) ? v.seats : [];
      if(!x) return;
      const { t: old, may } = x, who = Array.isArray(v.people) ? v.people : null;
      let { b, people } = x, before = [];
      if(who && who.length !== people.length){
        const some = people.filter(p => who.includes(p.id));
        if(!some.length || some.length !== who.length) return no(res, 409, AGAIN); // somebody went on already
        if(!canSplit(b, people)) return no(res, 409, NOT_NOW);
        const own = partFrom(b, people, some);
        before = splitOff(b, people, some, own);
        b = { ...b, ...own }; people = some;
      }
      await release(String(v.tripId || ''));
      const [y] = await choices(b, old, people, may.fault, String(v.tripId || 'none'));
      if(!y) return no(res, 409, 'This trip can\u2019t be chosen any more.');
      const { t, part, more } = y;
      if(seats.length !== people.length || new Set(seats).size !== seats.length || !seats.every(n => rules.seatList(layoutOf(t)).some(s => s.n === n))) return no(res, 400, 'Choose a seat for every passenger.');
      // Seats kept for this ticket already, before it was paid, can be chosen again.
      const own = x.c && x.c.trip_id === t.id && !before.length ? new Set(x.c.people.map(p => p.seat)) : new Set(), free = await freeSeats(t, part.from, part.to);
      if(!seats.every(n => free.has(n) || own.has(n))) return res.status(409).json({ ok:false, taken: true, error: TAKEN });
      const more0 = more.extra + more.extraUsd <= 0;
      if(!more0 && b.agent) return no(res, 409, 'This trip costs more. Call the boat to change it.');
      if(more0){
        const why = await goOn(b, t, part, people, seats, more, { cap: may.fault ? 100 : may.pct, counts: !may.fault, before });
        if(why) return res.status(409).json({ ok:false, taken: why === TAKEN, error: why });
        notices.booking(b.id, 'other'); notices.fromCustomer(b.id, 'other');
        return res.json({ ok:true, code: b.code, rest: x.people.length - people.length });
      }
      const list = people.map((p, i) => ({ id: p.id, seat: seats[i], fare: more.fares[i] }));
      try{
        await sql.transaction([
          ...before,
          release(t.id),
          sql`WITH gone AS (DELETE FROM speed_changes WHERE booking_id = ${b.id} AND slip IS NULL RETURNING trip_id) DELETE FROM speed_seats WHERE booking_id = ${b.id} AND trip_id IN (SELECT trip_id FROM gone)`,
          sql`INSERT INTO speed_changes (booking_id, trip_id, from_stop, to_stop, people, extra, extra_usd, cap, keep_until) SELECT id, ${t.id}, ${part.from}, ${part.to}, ${JSON.stringify(list)}::jsonb, ${more.extra}, ${more.extraUsd}, ${may.pct}, ${keepFor(t, old)}::timestamptz FROM speed_bookings WHERE id = ${b.id} AND trip_id = ${b.trip_id} AND status <> 'cancelled'`,
          ...takeSeats(b, t, part, seats),
        ]);
      }catch(e){ const why = refusal(e); if(!why) throw e; return res.status(409).json({ ok:false, taken: why === TAKEN, error: why }); }
      res.json({ ok:true, pay: true, code: b.code, rest: x.people.length - people.length });
    }));
    app.post(`${at}/change/slip`, limit('slip', 20, 60), answer(async (req, res) => {
      const x = await mine(req, res), photo = photoOf(req.body && req.body.photo);
      if(!x) return;
      if(!photo) return no(res, 400, 'That photo can\u2019t be used. Try another one.');
      const kept = await sql`UPDATE speed_changes SET slip = ${encryptField(photo, x.b.id)}, refused = false, keep_until = NULL WHERE booking_id = ${x.b.id} AND (keep_until IS NULL OR keep_until > now()) RETURNING booking_id`;
      if(!kept.length) return no(res, 409, 'These seats are no longer kept for you. Choose the trip again.');
      notices.fromCustomer(x.b.id, 'change');
      res.json({ ok:true });
    }));
    app.post(`${at}/change/drop`, limit('ticket-move', 30, 60), answer(async (req, res) => {
      const x = await mine(req, res);
      if(!x) return;
      if(x.c && x.c.slip) return no(res, 409, CHECKING);
      await dropChange(x.b.id);
      res.json({ ok:true });
    }));
    // The money back. An agent's goes on their account; everybody else says
    // where the boat sends it. The account can be put right until it is paid.
    app.post(`${at}/refund`, limit('refund', 20, 60), answer(async (req, res) => {
      const x = await mine(req, res), v = req.body || {};
      if(!x) return;
      const { b, may, c } = x, waits = b.status === 'cancelled' && !b.agent && !b.refunded_at && Number(b.refund) + Number(b.refund_usd) > 0;
      if(c && c.slip) return no(res, 409, CHECKING);
      if(b.status === 'cancelled' ? !waits : !(may.refund + may.refundUsd > 0)) return no(res, 409, b.refunded_at ? 'The money was given back already.' : NOT_NOW);
      // What the customer saw: with the clock at a border, less money is not taken silently.
      if(b.status !== 'cancelled' && v.pct !== may.pct) return res.status(409).json({ ok:false, error: AGAIN });
      const usd = b.status === 'cancelled' ? Number(b.refund_usd) : may.refundUsd, mvr = b.status === 'cancelled' ? Number(b.refund) : may.refund;
      const to = { name: words(v.name, 80), number: words(v.number, 40).replace(/[^A-Za-z0-9]/g, ''), usd: words(v.usd, 40).replace(/[^A-Za-z0-9]/g, '') };
      if(!b.agent){
        if(!to.name) return no(res, 400, 'Enter the name on the account.');
        if((mvr && !/\d{5}/.test(to.number)) || (usd && !/\d{5}/.test(to.usd))) return no(res, 400, 'Check the account number.');
        if(!mvr) to.number = ''; if(!usd) to.usd = '';
      }
      const saved = b.agent ? null : encryptField(JSON.stringify(to), b.id);
      if(b.status !== 'cancelled' && !(await cancelBooking(b, 'passenger', mvr, usd))) return no(res, 409, AGAIN);
      if(saved){
        const set = await sql`UPDATE speed_bookings SET refund_to = ${saved} WHERE id = ${b.id} AND status = 'cancelled' AND refunded_at IS NULL RETURNING id`;
        if(!set.length) return no(res, 409, AGAIN);
      }
      notices.fromCustomer(b.id, b.refund_to ? 'account' : 'refund');
      res.json({ ok:true });
    }));
    app.get(`${at}/refundslip`, limit('ticket', 120, 10), answer(async (req, res) => {
      const x = await mine(req, res);
      if(!x) return;
      if(!x.b.refund_slip) return no(res, 404, 'There is no photo.');
      res.json({ ok:true, photo: decryptField(x.b.refund_slip, x.b.id) });
    }));
  }
  // The seats on the new trip are kept like any other booking, but never longer than the old trip waits.
  const keepFor = (t, old) => new Date(Math.min(Date.now() + (old.hold_hours || t.hold_hours) * HOUR, rules.leavesAt(t), rules.leavesAt(old))).toISOString();
  const dropChange = id => sql`WITH gone AS (DELETE FROM speed_changes WHERE booking_id = ${id} RETURNING booking_id, trip_id) DELETE FROM speed_seats WHERE (booking_id, trip_id) IN (SELECT booking_id, trip_id FROM gone)`;

  return { ensureSchema, askLate, askLateOf, watchLate, endTrip, tripMoved, lateTrips, toCheck, forCustomer, forStaff, addRoutes };
};
