// The mobile numbers of a company: each boat's, the company's own and the
// owner's. A new number is saved after a code sent to it is typed.
// A boat uses the company's number until the owner gives it its own. What
// customers see is tripDefaults.boatContacts in the boat's settings, and
// boats.mobile is the confirmed number, empty while it is the company's.
// The owner's number is the one they sign in with, so it takes the password
// too and always a code.
const crypto = require('crypto');
const access = require('./access');
const sms = require('./sms');
const { answer, no } = require('./api-tools');

const CODE_MINUTES = 10, CODE_TRIES = 5, WAIT_SECONDS = 60, CODES_AN_HOUR = 5;

module.exports = function createBoatNumbers({ sql, auth, staff, staffSignIn, hashSecret, verifySecret, usedElsewhere }){
  async function ensureSchema(){
    await sql`ALTER TABLE boats ADD COLUMN IF NOT EXISTS mobile TEXT`;
    await sql`
      CREATE TABLE IF NOT EXISTS number_codes (
        id               TEXT PRIMARY KEY, -- boat:<id>, company:<id> or owner:<id>
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        mobile           TEXT NOT NULL,
        code_hash        TEXT NOT NULL,
        tries            INTEGER NOT NULL DEFAULT 0,
        sends            INTEGER NOT NULL DEFAULT 1,
        first_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        sent_at          TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
  }
  const companyOf = async id => (await sql`SELECT COALESCE(NULLIF(trim(contact_number), ''), mobile) AS number FROM organizations WHERE id = ${id}`)[0].number;
  const showOnBoat = (boatId, shown) => sql`
    INSERT INTO app_data AS d (boat_id, key, value, updated_at) VALUES (${boatId}, 'settings', ${JSON.stringify({ tripDefaults: { boatContacts: shown } })}::jsonb, clock_timestamp())
    ON CONFLICT (boat_id, key) DO UPDATE SET updated_at = clock_timestamp(), value = d.value || jsonb_build_object('tripDefaults',
      CASE WHEN jsonb_typeof(d.value->'tripDefaults') = 'object' THEN d.value->'tripDefaults' ELSE '{}'::jsonb END || jsonb_build_object('boatContacts', ${shown}::text))`;
  // The number asked for, or null after answering.
  function numberOf(req, res){
    const given = req.body && req.body.mobile, [mobile, more] = access.mobileKeys(typeof given === 'string' ? given.slice(0, 40) : '');
    if(!more && /^[79]\d{6}$/.test(mobile || '')) return mobile;
    no(res, 400, 'Check the mobile number.');
    return null;
  }
  const TAKEN = 'Another company uses this number. Choose a different one.';
  // The company's number, the owner's, and those its boats confirmed: any boat
  // of the company can use them, and no other company can.
  async function known(organizationId){
    const [o] = await sql`SELECT mobile FROM organizations WHERE id = ${organizationId}`;
    const boats = await sql`SELECT DISTINCT mobile FROM boats WHERE organization_id = ${organizationId} AND mobile IS NOT NULL ORDER BY mobile`;
    return [...new Set([...access.mobileKeys(o.mobile), ...boats.map(b => b.mobile)])];
  }

  // The three kinds. `now` is the number that is always theirs to take, and
  // `atOnce` lets one the company has confirmed already through without a code.
  const kinds = {
    boat: {
      id: req => `boat:${req.boatId}`,
      now: companyOf, atOnce: true,
      async save(req, mobile){
        const company = await companyOf(req.session.organizationId), own = access.mobileKeys(company).includes(mobile) ? null : mobile, shown = own || company;
        await sql.transaction([sql`UPDATE boats SET mobile = ${own} WHERE id = ${req.boatId}`, showOnBoat(req.boatId, shown)]);
        return { own, number: shown };
      },
    },
    company: {
      id: req => `company:${req.session.organizationId}`,
      now: companyOf, atOnce: true,
      // Boats that show the company's number go along.
      async save(req, mobile){
        const { organizationId } = req.session, old = await companyOf(organizationId);
        const boats = await sql`
          SELECT b.id FROM boats b LEFT JOIN app_data d ON d.boat_id = b.id AND d.key = 'settings'
          WHERE b.organization_id = ${organizationId} AND b.mobile IS NULL AND COALESCE(trim(d.value->'tripDefaults'->>'boatContacts'), '') IN ('', trim(${old}::text))`;
        await sql.transaction([sql`UPDATE organizations SET contact_number = ${mobile} WHERE id = ${organizationId}`, ...boats.map(b => showOnBoat(b.id, mobile))]);
        return { number: mobile };
      },
    },
    owner: {
      id: req => `owner:${req.session.organizationId}`,
      now: async org => (await sql`SELECT mobile FROM organizations WHERE id = ${org}`)[0].mobile,
      // One number, one account.
      async wrong(mobile, org){
        const other = (await staff.accounts(mobile)).some(x => x.kind !== 'owner' || x.organizationId !== org);
        return other ? 'This number already signs in to a boat. Use another number.' : '';
      },
      // The code proves the number is theirs, so a customer account it had
      // becomes this one, as when an owner signs up.
      async save(req, mobile){
        const { organizationId } = req.session;
        const [o] = await sql`SELECT mobile, contact_number, passkey_hash FROM organizations WHERE id = ${organizationId}`;
        if(access.mobileKeys(o.mobile).includes(mobile)) return { number: mobile };
        // The company keeps the number customers see until that one is changed.
        await sql.transaction([
          sql`UPDATE organizations SET mobile = ${mobile}, contact_number = COALESCE(NULLIF(trim(contact_number), ''), ${o.mobile}) WHERE id = ${organizationId}`,
          sql`DELETE FROM customers WHERE mobile = ${mobile}`,
        ]);
        await staffSignIn.confirmPin(mobile, o.passkey_hash);
        return { number: mobile };
      },
    },
  };
  // Whether this is really the owner, for the number they sign in with.
  async function passwordRight(req, res){
    const { organizationId } = req.session, right = await auth.startAttempt(req, res, `number:${organizationId}`);
    if(!right) return false;
    const [o] = await sql`SELECT passkey_hash FROM organizations WHERE id = ${organizationId}`;
    if(!verifySecret(String((req.body && req.body.passkey) || ''), o.passkey_hash)) return no(res, 400, 'Incorrect password.'), false;
    await right();
    return true;
  }

  function addNumber(app, at, kind, owner){
    const { limit } = auth, k = kinds[kind];
    const done = async (req, res, mobile) => res.json({ ok:true, done: true, ...await k.save(req, mobile) });
    app.post(`${at}/start`, limit(`${kind}-number`, 30, 60), owner, answer(async (req, res) => {
      const mobile = numberOf(req, res), { organizationId } = req.session;
      if(!mobile) return;
      if(kind === 'owner' && !(await passwordRight(req, res))) return;
      if(access.mobileKeys(await k.now(organizationId)).includes(mobile)) return done(req, res, mobile);
      if(await usedElsewhere(mobile, organizationId)) return no(res, 409, TAKEN);
      const wrong = k.wrong && await k.wrong(mobile, organizationId);
      if(wrong) return no(res, 409, wrong);
      if(k.atOnce && (await known(organizationId)).includes(mobile)) return done(req, res, mobile);
      if(!sms.ready()) return no(res, 503, 'Codes can\u2019t be sent yet. Try again later.');
      const id = k.id(req), code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'), hash = hashSecret(code);
      // One row for each, so two taps at once send one message.
      const sent = await sql`
        INSERT INTO number_codes AS c (id, organization_id, mobile, code_hash) VALUES (${id}, ${organizationId}, ${mobile}, ${hash})
        ON CONFLICT (id) DO UPDATE SET mobile = ${mobile}, code_hash = ${hash}, tries = 0, sent_at = now(),
          sends = CASE WHEN c.first_at < now() - interval '1 hour' THEN 1 ELSE c.sends + 1 END,
          first_at = CASE WHEN c.first_at < now() - interval '1 hour' THEN now() ELSE c.first_at END
        WHERE c.sent_at <= now() - make_interval(secs => ${WAIT_SECONDS}) AND (c.sends < ${CODES_AN_HOUR}::int OR c.sent_at < now() - interval '1 hour')
        RETURNING sends`;
      if(!sent.length){
        const [c] = await sql`SELECT mobile, code_hash, ceil(extract(epoch FROM sent_at - now()))::int + ${WAIT_SECONDS}::int AS wait FROM number_codes WHERE id = ${id}`;
        if(c.wait > 0 && c.mobile === mobile && c.code_hash) return res.json({ ok:true, next: 'code', early: true, waitSeconds: c.wait });
        if(c.wait > 0) return res.status(429).json({ ok:false, error: `We just sent a code. Try again in ${c.wait} seconds.` });
        return no(res, 429, 'You asked for too many codes. Try again after 1 hour.');
      }
      try{ await sms.sendCode(mobile, code); }
      catch(e){
        console.error('number code not sent', e.message);
        await sql`UPDATE number_codes SET code_hash = '', sends = sends - 1, sent_at = now() - make_interval(secs => ${WAIT_SECONDS}) WHERE id = ${id} AND code_hash = ${hash}`;
        return no(res, 502, 'The code could not be sent. Try again in a moment.');
      }
      res.json({ ok:true, next: 'code', waitSeconds: WAIT_SECONDS });
    }));

    app.post(`${at}/code`, limit(`${kind}-number-code`, 40, 60), owner, answer(async (req, res) => {
      const mobile = numberOf(req, res), { organizationId } = req.session, id = k.id(req), old = 'This code no longer works. Ask for a new one.';
      if(!mobile) return;
      // The try is counted before the code is looked at, and a code works once.
      const [c] = await sql`UPDATE number_codes SET tries = tries + 1 WHERE id = ${id} AND mobile = ${mobile} AND code_hash <> '' AND tries < ${CODE_TRIES}::int AND sent_at > now() - make_interval(mins => ${CODE_MINUTES}) RETURNING code_hash`;
      if(!c) return no(res, 400, old);
      if(!verifySecret(String((req.body && req.body.code) || ''), c.code_hash)) return no(res, 400, 'That code is not right. Look at the message again.');
      if(await usedElsewhere(mobile, organizationId)) return no(res, 409, TAKEN);
      const wrong = k.wrong && await k.wrong(mobile, organizationId);
      if(wrong) return no(res, 409, wrong);
      const used = await sql`UPDATE number_codes SET code_hash = '' WHERE id = ${id} AND code_hash = ${c.code_hash} RETURNING id`;
      if(!used.length) return no(res, 400, old);
      await done(req, res, mobile);
    }));
  }
  function addRoutes(app){
    addNumber(app, '/api/boats/:boatId/number', 'boat', auth.requireBoat('owner'));
    for(const kind of ['company', 'owner']) addNumber(app, `/api/org/number/${kind}`, kind, auth.requireOwner);
  }
  return { ensureSchema, addRoutes };
};
