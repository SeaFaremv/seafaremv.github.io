// Customers who sign in to pay for seats a boat booked for them, and to see
// their tickets. A new mobile number gets a code by text message and signs up
// with a PIN, any six numbers; after that, number and PIN. Agents sign in the same
// way. So does whoever signs in to a boat already: a code the first time, and a
// PIN of their own for this side. Staff who chose their PIN with a code use that
// one. The boat's PIN or password opens this side too, once the number was
// confirmed with a code: anybody can type any number when they sign up a boat
// or add a person.
const crypto = require('crypto');
const access = require('./access');
const sms = require('./sms');
const { answer, no } = require('./api-tools');
const { maldivesDay } = require('./fleet-rules');

const CODE_MINUTES = 10, CODE_TRIES = 5, WAIT_SECONDS = 60, CODES_AN_HOUR = 5;
const STRANGERS_AN_HOUR = 100; // codes to numbers no boat has booked for

module.exports = function createCustomers({ sql, auth, hiresOf, switches, staff, staffSignIn, hashSecret, verifySecret }){
  async function ensureSchema(){
    await sql`
      CREATE TABLE IF NOT EXISTS customers (
        mobile      TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        pin         TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`
      CREATE TABLE IF NOT EXISTS customer_codes (
        mobile      TEXT PRIMARY KEY,
        code_hash   TEXT NOT NULL,
        tries       INTEGER NOT NULL DEFAULT 0,
        sends       INTEGER NOT NULL DEFAULT 1,
        first_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
  }
  // The number asked about, and the customer it belongs to, if any.
  async function findCustomer(req, res){
    const v = req.body && req.body.mobile, [mobile, more] = access.mobileKeys(typeof v === 'string' ? v.slice(0, 40) : '');
    if(more || !/^[79]\d{6}$/.test(mobile || '')){ no(res, 400, 'Check the mobile number.'); return null; }
    const [customer] = await sql`SELECT * FROM customers WHERE mobile = ${mobile}`, boat = await staff.accounts(mobile);
    return { mobile, customer, boat, known: !!customer || boat.length > 0, name: (customer || boat[0] || {}).name };
  }
  // Nobody types a name to sign up: it is the one on the last ticket booked for
  // their number. Only after the number was shown to be theirs.
  async function nameOf(w){
    if(w.name) return w.name;
    const [b] = await sql`SELECT name FROM speed_bookings WHERE mobile = ${w.mobile} AND agent IS NULL ORDER BY created_at DESC LIMIT 1`;
    return b ? b.name : '';
  }
  // Whether they chose a PIN after a code before, so no code is needed now.
  const hasPin = async w => !!w.customer || (await Promise.all(w.boat.filter(x => x.kind !== 'owner').map(x => staffSignIn.isConfirmed(w.mobile, x.pin)))).includes(true);
  async function enter(res, mobile, name){
    res.json({ ok:true, token: await auth.createSession({ role: 'customer', userKey: mobile }), name, mobile });
  }

  // Sends a code and answers with the step it is for.
  async function giveCode(res, w, next){
    if(!sms.ready()) return no(res, 503, `Codes can\u2019t be sent yet. ${['company', 'reset', 'sms'].includes(next) ? 'Try again later.' : 'Call the boat.'}`);
    const [busy] = await sql`
      SELECT (SELECT count(*) FROM customer_codes c WHERE c.sent_at > now() - interval '1 hour' AND NOT EXISTS (SELECT 1 FROM speed_bookings b WHERE b.mobile = c.mobile))::int AS strangers,
        EXISTS (SELECT 1 FROM speed_bookings WHERE mobile = ${w.mobile}) AS booked`;
    if(!w.customer && !(w.boat && w.boat.length) && !busy.booked && busy.strangers >= STRANGERS_AN_HOUR) return no(res, 429, 'Too many requests. Try again in a few minutes.');
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'), hash = hashSecret(code), about = { isNew: !w.known, boat: !!(w.boat && w.boat.length) };
    // One row a number, so two taps at once send one message (see staff-signin-api.js).
    // The minute between two codes is for a code still to come: a used one has nothing to wait for.
    const sent = await sql`
      INSERT INTO customer_codes AS c (mobile, code_hash) VALUES (${w.mobile}, ${hash})
      ON CONFLICT (mobile) DO UPDATE SET code_hash = ${hash}, tries = 0, sent_at = now(),
        sends = CASE WHEN c.first_at < now() - interval '1 hour' THEN 1 ELSE c.sends + 1 END,
        first_at = CASE WHEN c.first_at < now() - interval '1 hour' THEN now() ELSE c.first_at END
      WHERE (c.code_hash = '' OR c.sent_at <= now() - make_interval(secs => ${WAIT_SECONDS})) AND (c.sends < ${CODES_AN_HOUR}::int OR c.sent_at < now() - interval '1 hour')
      RETURNING sends`;
    if(!sent.length){
      const [c] = await sql`SELECT ceil(extract(epoch FROM sent_at - now()))::int + ${WAIT_SECONDS}::int AS wait, code_hash FROM customer_codes WHERE mobile = ${w.mobile}`;
      if(c && c.code_hash && c.wait > 0) return res.json({ ok:true, next, ...about, early: true, waitSeconds: c.wait });
      return no(res, 429, 'You asked for too many codes. Try again after 1 hour.');
    }
    try{ await sms.sendCode(w.mobile, code); }
    catch(e){
      console.error('customer code not sent', e.message);
      await sql`UPDATE customer_codes SET code_hash = '', sends = sends - 1, sent_at = now() - make_interval(secs => ${WAIT_SECONDS}) WHERE mobile = ${w.mobile} AND code_hash = ${hash}`;
      return no(res, 502, 'The code could not be sent. Try again in a moment.');
    }
    res.json({ ok:true, next, ...about, waitSeconds: WAIT_SECONDS });
  }
  // True when the code is right, or null after answering. The try is counted
  // before the code is looked at, and a code works once; with `keep` it is only
  // looked at, and a right one costs no try.
  async function goodCode(res, w, code, keep){
    const [c] = await sql`UPDATE customer_codes SET tries = tries + 1 WHERE mobile = ${w.mobile} AND tries < ${CODE_TRIES}::int AND sent_at > now() - make_interval(mins => ${CODE_MINUTES}) RETURNING code_hash`;
    const old = 'This code no longer works. Ask for a new one.', stop = error => { no(res, 400, error); return null; };
    if(!c) return stop(old);
    if(!verifySecret(String(code || ''), c.code_hash)) return stop('That code is not right. Look at the message again.');
    if(keep){ await sql`UPDATE customer_codes SET tries = tries - 1 WHERE mobile = ${w.mobile} AND code_hash = ${c.code_hash} AND tries > 0`; return true; }
    const used = await sql`UPDATE customer_codes SET code_hash = '' WHERE mobile = ${w.mobile} AND code_hash = ${c.code_hash} RETURNING mobile`;
    return used.length ? true : stop(old);
  }

  function addRoutes(app){
    const { limit, startAttempt } = auth, at = '/api/customer';
    // What comes next for this number: 'pin', or 'code' after sending one.
    app.post(`${at}/start`, limit('customer-start', 20, 60), answer(async (req, res) => {
      const w = await findCustomer(req, res);
      if(!w) return;
      if(req.body.newCode !== true && await hasPin(w)) return res.json({ ok:true, next: 'pin', boat: !w.customer });
      if(!w.known && !(await switches.all()).newCustomers) return switches.refuse(res, 'newCustomers');
      await giveCode(res, w, 'code');
    }));

    // The code alone, before the page where they choose a PIN. It isn't used up yet.
    app.post(`${at}/check`, limit('customer-code', 40, 60), answer(async (req, res) => {
      const w = await findCustomer(req, res);
      if(w && await goodCode(res, w, req.body.code, true)) res.json({ ok:true, next: 'newpin', isNew: !w.known, boat: w.boat.length > 0 });
    }));
    app.post(`${at}/code`, limit('customer-code', 40, 60), answer(async (req, res) => {
      const w = await findCustomer(req, res), { code, pin } = req.body || {};
      if(!w) return;
      if(!w.known && !(await switches.all()).newCustomers) return switches.refuse(res, 'newCustomers');
      if(!/^\d{6}$/.test(String(pin || ''))) return no(res, 400, 'Choose a PIN of 6 numbers.');
      if(!(await goodCode(res, w, code))) return;
      const name = await nameOf(w);
      await sql`INSERT INTO customers (mobile, name, pin) VALUES (${w.mobile}, ${name}, ${hashSecret(pin)}) ON CONFLICT (mobile) DO UPDATE SET pin = EXCLUDED.pin`;
      await auth.endCustomerSessions(w.mobile); // a new PIN signs other phones out
      await enter(res, w.mobile, name);
    }));

    app.post(`${at}/pin`, limit('customer-pin', 60, 60), answer(async (req, res) => {
      const w = await findCustomer(req, res);
      if(!w) return;
      if(!w.known) return no(res, 409, 'Get a code first.');
      const right = await startAttempt(req, res, `customer:${w.mobile}`);
      if(!right) return;
      const pin = String(req.body.pin || ''), own = w.customer && verifySecret(pin, w.customer.pin), fits = own ? [] : w.boat.filter(x => verifySecret(pin, x.pin));
      if(!own && !fits.length) return no(res, 401, 'Incorrect PIN. Try again.');
      await right();
      const sure = own || (await Promise.all(fits.map(x => staffSignIn.isConfirmed(w.mobile, x.pin)))).includes(true);
      if(!sure){
        if(!req.body.code) return giveCode(res, w, 'confirm');
        if(!(await goodCode(res, w, req.body.code))) return;
        await staffSignIn.confirmPin(w.mobile, fits[0].pin);
      }
      await enter(res, w.mobile, own ? await nameOf(w) : fits[0].name);
    }));

    // Every booking under their own number, the next trips first.
    app.get(`${at}/tickets`, limit('customer-tickets', 240, 10), answer(async (req, res) => {
      const mobile = await auth.customerOf(req);
      if(!mobile) return res.status(401).json({ ok:false, signedOut:true, error: 'Sign in again.' });
      const today = maldivesDay(Date.now());
      const rows = await sql`
        SELECT b.code, b.hire, b.got_at, b.agent, b.from_stop, b.to_stop, b.total, b.total_usd, b.status, b.paid_at, b.agent IS NULL AND b.status = 'cancelled' AND b.ended = 'trip' AND CASE WHEN b.paid_at IS NULL AND b.slip IS NULL THEN t.day >= ${today} AND COALESCE((SELECT o.ticket_rules->>'unpaidCancel' FROM organizations o WHERE o.id = t.organization_id), 'true') = 'true' ELSE b.refund + b.refund_usd > 0 AND b.refunded_at IS NULL AND b.refund_to IS NULL END AS choose, b.collect, CASE WHEN b.collect THEN b.guest_slip IS NOT NULL OR b.guest_paid_at IS NOT NULL ELSE b.slip IS NOT NULL END AS has_slip, t.day, t.leaves, t.run, n.name AS boat_name,
          (SELECT count(*)::int FROM speed_passengers p WHERE p.booking_id = b.id) AS seats
        FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id JOIN boats n ON n.id = t.boat_id
        WHERE b.mobile = ${mobile} AND (b.agent IS NULL OR (b.agent <> ${mobile} AND (b.paid_at IS NOT NULL OR b.collect))) AND NOT (b.status = 'held' AND b.keep_until IS NOT NULL AND b.keep_until < now())
        ORDER BY t.day < ${today}, CASE WHEN t.day >= ${today} THEN t.day END, t.day DESC, t.leaves LIMIT 50`;
      res.json({ ok:true, today, hires: (await hiresOf(mobile)).filter(h => !h.agent), tickets: rows.map(b => ({ code: b.code, from: b.run.stops[b.from_stop], to: b.hire ? b.hire.to : b.run.stops[b.to_stop], hire: b.hire ? { back: b.hire.back, guests: b.hire.guests, got: !!b.got_at } : undefined, day: b.day, leaves: b.leaves, boatName: b.boat_name, seats: b.seats, ...(!b.agent && { total: Number(b.total), totalUsd: Number(b.total_usd) }), status: b.status, paid: !!b.paid_at, hasSlip: b.has_slip, choose: b.choose })) });
    }));
  }
  // Somebody signs up a boat with their customer number: the same PIN shows it
  // is theirs, and it goes on opening their tickets. Answers the
  // request itself and returns null when it can't be done.
  async function becomeOwner(req, res, mobile, pin){
    const [c] = await sql`SELECT pin FROM customers WHERE mobile = ${mobile}`;
    if(!c) return async () => {};
    const right = await auth.startAttempt(req, res, `customer:${mobile}`);
    if(!right) return null;
    if(!verifySecret(pin, c.pin)) return no(res, 409, 'This number already has a customer account. Enter the same PIN you use for it.'), null;
    await right();
    return stored => staffSignIn.confirmPin(mobile, stored);
  }
  // A company signs up with a number once a code sent to it comes back. True
  // then; otherwise the request is answered, first by sending that code.
  const sendCode = (res, mobile, next) => giveCode(res, { mobile, known: true, customer: next !== 'company' }, next);
  const checkCode = async (res, mobile, code, keep) => !!(await goodCode(res, { mobile }, code, keep));
  async function ownNumber(req, res, mobile){
    const { code, newCode } = req.body;
    if(code && newCode !== true) return checkCode(res, mobile, code);
    await sendCode(res, mobile, 'company');
    return false;
  }
  return { ensureSchema, addRoutes, becomeOwner, ownNumber, sendCode, checkCode };
};
