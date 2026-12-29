// Staff sign in with the mobile number the owner put on the staff list. The
// first time a code goes to that number and they choose a PIN; after that,
// number and PIN. Whichever link they open, they come in as staff of the boat
// they are assigned to.
const crypto = require('crypto');
const access = require('./access');
const sms = require('./sms');
const { answer, no } = require('./api-tools');

const CODE_MINUTES = 10, CODE_TRIES = 5, WAIT_SECONDS = 60, CODES_AN_HOUR = 5;
const EASY = /^(\d)\1+$|^(123456|654321|012345|123123)$/;

// Which PIN was chosen or used by someone who also had the code sent to this
// number. Names the stored hash, so a changed PIN has to be confirmed again.
const pinMark = stored => crypto.createHash('sha256').update(stored).digest('hex');

module.exports = function createStaffSignIn({ sql, auth, staff, logins, hashSecret, verifySecret, forgetPhones }){
  async function ensureSchema(){
    await sql`
      CREATE TABLE IF NOT EXISTS staff_codes (
        person_id   TEXT PRIMARY KEY REFERENCES staff_people(id) ON DELETE CASCADE,
        code_hash   TEXT NOT NULL,
        tries       INTEGER NOT NULL DEFAULT 0,
        sends       INTEGER NOT NULL DEFAULT 1,
        first_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    const [{ old }] = await sql`SELECT to_regclass('confirmed_pins') AS old`;
    await sql`
      CREATE TABLE IF NOT EXISTS confirmed_pins (
        mobile    TEXT NOT NULL,
        pin_mark  TEXT NOT NULL,
        PRIMARY KEY (mobile, pin_mark)
      )`;
    // Once: staff who registered with a code before this list existed.
    if(!old) await sql`
      INSERT INTO confirmed_pins (mobile, pin_mark)
      SELECT right(regexp_replace(p.mobile, '\\D', '', 'g'), 7), encode(sha256(convert_to(u->>'pin', 'UTF8')), 'hex')
      FROM staff_people p JOIN staff_codes c ON c.person_id = p.id AND c.code_hash = '' AND c.tries > 0
        JOIN app_data d ON d.boat_id = p.login_boat AND d.key = 'settings',
        jsonb_array_elements(CASE WHEN jsonb_typeof(d.value->'staffUsers') = 'array' THEN d.value->'staffUsers' ELSE '[]'::jsonb END) AS u
      WHERE p.left_at IS NULL AND u->>'id' = p.login_key AND u->>'phone' = 'true' AND u->>'pin' <> ''
      ON CONFLICT DO NOTHING`;
  }
  const confirmPin = (mobile, stored) => sql`INSERT INTO confirmed_pins (mobile, pin_mark) VALUES (${mobile}, ${pinMark(stored)}) ON CONFLICT DO NOTHING`;
  const isConfirmed = async (mobile, stored) => (await sql`SELECT 1 FROM confirmed_pins WHERE mobile = ${mobile} AND pin_mark = ${pinMark(stored)}`).length > 0;

  // The person behind a number, their boat, and their line in its list of
  // sign-ins. Answers the request itself and returns null when there is none.
  async function findPerson(req, res){
    const b = req.body || {}, [mobile, more] = access.mobileKeys(typeof b.mobile === 'string' ? b.mobile.slice(0, 40) : ''), boatId = typeof b.boatId === 'string' ? b.boatId : '';
    const stop = (status, error) => { no(res, status, error); return null; };
    if(more || !/^[79]\d{6}$/.test(mobile || '')) return stop(400, 'Check the mobile number.');
    let people;
    if(boatId){
      const boat = (await sql`SELECT organization_id FROM boats WHERE id = ${boatId}`)[0];
      if(!boat) return stop(404, 'Unknown boat.');
      people = await staff.everyone(boat.organization_id);
    } else people = await staff.withMobile(mobile);
    people = people.filter(p => !p.leftAt && access.mobileKeys(p.mobile).includes(mobile));
    const found = people.filter(p => p.signIn !== 'manager');
    if(!found.length) return stop(404, people.length ? 'Managers sign in with their own link and PIN.' : 'This number is not on the staff list. Ask the boat owner to add it.');
    const p = found.find(x => boatId && x.boatId === boatId) || found[0];
    if(found.length > 1 && !(boatId && p.boatId === boatId)) return stop(409, 'This number is on more than one list. Open the link the boat sent you.');
    const at = p.boatId || (p.signIn && p.loginBoat);
    if(!at){ res.status(409).json({ ok:false, waiting: true, hasPin: !!(p.waiting && p.waiting.phone), error: 'Please wait until the management assigns you a job.' }); return null; }
    const [boat] = await sql`SELECT b.organization_id, b.status, b.suspension_note, o.status AS org_status FROM boats b JOIN organizations o ON o.id = b.organization_id WHERE b.id = ${at}`;
    if(boat.status === 'suspended' || boat.org_status === 'suspended') return stop(403, 'This boat has been suspended.');
    const user = p.signIn ? (await logins.all(p.loginBoat)).find(u => access.userKey(u) === p.loginKey) : p.waiting;
    const registered = !!(user && user.phone && user.pin);
    if(!registered){
      const other = await staff.hasOther(mobile, p.id);
      if(other) return stop(409, other);
    }
    return { p, mobile, boatId: at, organizationId: boat.organization_id, user, registered };
  }

  // In on the boat they are assigned to, also when that changed.
  async function enter(res, w, change){
    const { p, boatId } = w, key = p.signIn ? p.loginKey : p.waiting ? p.waiting.id : p.id, moved = !p.signIn || p.loginBoat !== boatId;
    if(moved){
      const full = await logins.full(boatId);
      if(full) return no(res, 409, 'This boat has no room for more sign-ins. Ask the boat owner.');
    }
    if(moved || change){
      await sql.transaction([
        logins.put(boatId, key, { id: key, name: p.name, mobile: p.mobile, status: 'approved', ...(moved && w.user), ...change }),
        ...(moved && p.signIn ? [logins.drop(p.loginBoat, 'staffUsers', key)] : []),
        sql`UPDATE staff_people SET login_boat = ${boatId}, login_role = 'staff', login_key = ${key}, waiting = NULL WHERE id = ${p.id}`,
      ]);
      // A new PIN signs their other phones out; so does another boat.
      for(const b of new Set([p.loginBoat, boatId])) if(b) await auth.endPeopleSessions(b, 'staff', [key]);
      await auth.endSharedStaffSessions(boatId);
      if(change) await forgetPhones(p.id);
    }
    const token = await auth.createSession({ role: 'staff', organizationId: w.organizationId, boatId, userKey: key });
    res.json({ ok:true, token, name: p.name, boatId });
  }

  function addRoutes(app){
    const { limit, startAttempt } = auth;
    // What comes next for this number: 'pin', or 'code' after sending one.
    app.post('/api/staff-signin/start', limit('staff-signin', 40, 60), answer(async (req, res) => {
      const w = await findPerson(req, res);
      if(!w) return;
      if(w.registered && !(req.body && req.body.newCode === true)) return res.json({ ok:true, next: 'pin' });
      if(req.body.look === true) return res.json({ ok:true, next: 'mobile' }); // only asking: no code goes out
      if(!sms.ready()) return no(res, 503, 'Codes can\u2019t be sent yet. Ask the boat owner for a PIN.');
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'), hash = hashSecret(code);
      // One row a person, so two taps at once send one message. After the
      // last code allowed, the hour counts from that code. A used code has
      // nothing to wait for, so the next one goes out at once.
      const sent = await sql`
        INSERT INTO staff_codes AS c (person_id, code_hash) VALUES (${w.p.id}, ${hash})
        ON CONFLICT (person_id) DO UPDATE SET code_hash = ${hash}, tries = 0, sent_at = now(),
          sends = CASE WHEN c.first_at < now() - interval '1 hour' THEN 1 ELSE c.sends + 1 END,
          first_at = CASE WHEN c.first_at < now() - interval '1 hour' THEN now() ELSE c.first_at END
        WHERE (c.code_hash = '' OR c.sent_at <= now() - make_interval(secs => ${WAIT_SECONDS})) AND (c.sends < ${CODES_AN_HOUR}::int OR c.sent_at < now() - interval '1 hour')
        RETURNING sends`;
      if(!sent.length){
        const [c] = await sql`SELECT sends, ceil(extract(epoch FROM sent_at - now()))::int + ${WAIT_SECONDS}::int AS wait, code_hash FROM staff_codes WHERE person_id = ${w.p.id}`;
        if(c && c.code_hash && c.wait > 0) return res.json({ ok:true, next: 'code', early: true, waitSeconds: c.wait });
        return no(res, 429, 'You asked for too many codes. Try again after 1 hour.');
      }
      try{ await sms.sendCode(w.mobile, code); }
      catch(e){
        console.error('staff code not sent', e.message);
        // They may ask again at once, and it doesn't count.
        await sql`UPDATE staff_codes SET code_hash = '', sends = sends - 1, sent_at = now() - make_interval(secs => ${WAIT_SECONDS}) WHERE person_id = ${w.p.id} AND code_hash = ${hash}`;
        return res.status(502).json({ ok:false, error: 'The code could not be sent. Try again in a moment.', reason: e.reason });
      }
      res.json({ ok:true, next: 'code', waitSeconds: WAIT_SECONDS });
    }));

    app.post('/api/staff-signin/code', limit('staff-code', 40, 60), answer(async (req, res) => {
      const w = await findPerson(req, res), { code, pin } = req.body || {};
      if(!w) return;
      if(!/^\d{6}$/.test(String(pin || ''))) return no(res, 400, 'Choose a PIN of 6 numbers.');
      if(EASY.test(String(pin))) return no(res, 400, 'That PIN is too easy to guess. Choose another one.');
      // The try is counted before the code is looked at.
      const [c] = await sql`UPDATE staff_codes SET tries = tries + 1 WHERE person_id = ${w.p.id} AND tries < ${CODE_TRIES}::int AND sent_at > now() - make_interval(mins => ${CODE_MINUTES}) RETURNING code_hash`;
      if(!c) return no(res, 400, 'This code no longer works. Ask for a new one.');
      if(!verifySecret(String(code || ''), c.code_hash)) return no(res, 400, 'That code is not right. Look at the message again.');
      const used = await sql`UPDATE staff_codes SET code_hash = '' WHERE person_id = ${w.p.id} AND code_hash = ${c.code_hash} RETURNING person_id`; // works once
      if(!used.length) return no(res, 400, 'This code no longer works. Ask for a new one.');
      const stored = hashSecret(pin);
      await confirmPin(w.mobile, stored);
      await sql`DELETE FROM customers WHERE mobile = ${w.mobile}`; // one account: this PIN opens their tickets too
      await enter(res, w, { pin: stored, phone: true, mobile: w.p.mobile });
    }));

    app.post('/api/staff-signin/pin', limit('staff-pin', 60, 60), answer(async (req, res) => {
      const w = await findPerson(req, res);
      if(!w) return;
      if(!w.registered) return no(res, 409, 'Get a code first.');
      const right = await startAttempt(req, res, `staff-phone:${w.p.id}`);
      if(!right) return;
      if(!verifySecret(String((req.body && req.body.pin) || ''), w.user.pin)) return no(res, 401, 'Incorrect PIN. Try again.');
      await right();
      await enter(res, w);
    }));
  }
  return { ensureSchema, addRoutes, confirmPin, isConfirmed };
};
