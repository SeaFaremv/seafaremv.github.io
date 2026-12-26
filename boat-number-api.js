// The mobile number of each boat. A boat uses the company's number until the
// owner gives it its own; that one is saved after a code sent to it is typed.
// What customers see is tripDefaults.boatContacts in the boat's settings, and
// boats.mobile is the confirmed number, empty while it is the company's.
const crypto = require('crypto');
const access = require('./access');
const sms = require('./sms');
const { answer, no } = require('./api-tools');

const CODE_MINUTES = 10, CODE_TRIES = 5, WAIT_SECONDS = 60, CODES_AN_HOUR = 5;

module.exports = function createBoatNumbers({ sql, auth, hashSecret, verifySecret, usedElsewhere }){
  async function ensureSchema(){
    await sql`ALTER TABLE boats ADD COLUMN IF NOT EXISTS mobile TEXT`;
    await sql`
      CREATE TABLE IF NOT EXISTS boat_codes (
        boat_id     TEXT PRIMARY KEY REFERENCES boats(id) ON DELETE CASCADE,
        mobile      TEXT NOT NULL,
        code_hash   TEXT NOT NULL,
        tries       INTEGER NOT NULL DEFAULT 0,
        sends       INTEGER NOT NULL DEFAULT 1,
        first_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
  }
  const companyOf = async id => (await sql`SELECT COALESCE(NULLIF(trim(contact_number), ''), mobile) AS number FROM organizations WHERE id = ${id}`)[0].number;
  // `own` is the boat's own number, or null for the company's.
  async function save(res, boatId, own, company){
    const shown = own || company, fresh = JSON.stringify({ tripDefaults: { boatContacts: shown } });
    await sql.transaction([
      sql`UPDATE boats SET mobile = ${own} WHERE id = ${boatId}`,
      sql`INSERT INTO app_data AS d (boat_id, key, value, updated_at) VALUES (${boatId}, 'settings', ${fresh}::jsonb, clock_timestamp())
        ON CONFLICT (boat_id, key) DO UPDATE SET updated_at = clock_timestamp(), value = d.value || jsonb_build_object('tripDefaults',
          CASE WHEN jsonb_typeof(d.value->'tripDefaults') = 'object' THEN d.value->'tripDefaults' ELSE '{}'::jsonb END || jsonb_build_object('boatContacts', ${shown}::text))`,
    ]);
    res.json({ ok:true, done: true, own, number: shown });
  }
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

  function addRoutes(app){
    const { limit, requireBoat } = auth, at = '/api/boats/:boatId/number', owner = requireBoat('owner');
    app.get(at, owner, answer(async (req, res) => {
      const company = await companyOf(req.session.organizationId);
      const [b] = await sql`SELECT b.mobile, d.value->'tripDefaults'->>'boatContacts' AS shown FROM boats b LEFT JOIN app_data d ON d.boat_id = b.id AND d.key = 'settings' WHERE b.id = ${req.boatId}`;
      const others = (await known(req.session.organizationId)).filter(m => !access.mobileKeys(company).includes(m));
      res.json({ ok:true, company, own: b.mobile, number: b.shown || company, others });
    }));
    // The same number as the company.
    app.put(`${at}/company`, owner, answer(async (req, res) => save(res, req.boatId, null, await companyOf(req.session.organizationId))));

    app.post(`${at}/start`, limit('boat-number', 30, 60), owner, answer(async (req, res) => {
      const mobile = numberOf(req, res), { organizationId } = req.session;
      if(!mobile) return;
      const company = await companyOf(organizationId);
      if(access.mobileKeys(company).includes(mobile)) return save(res, req.boatId, null, company);
      if(await usedElsewhere(mobile, organizationId)) return no(res, 409, TAKEN);
      if((await known(organizationId)).includes(mobile)) return save(res, req.boatId, mobile, company);
      if(!sms.ready()) return no(res, 503, 'Codes can\u2019t be sent yet. Try again later.');
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'), hash = hashSecret(code);
      // One row a boat, so two taps at once send one message.
      const sent = await sql`
        INSERT INTO boat_codes AS c (boat_id, mobile, code_hash) VALUES (${req.boatId}, ${mobile}, ${hash})
        ON CONFLICT (boat_id) DO UPDATE SET mobile = ${mobile}, code_hash = ${hash}, tries = 0, sent_at = now(),
          sends = CASE WHEN c.first_at < now() - interval '1 hour' THEN 1 ELSE c.sends + 1 END,
          first_at = CASE WHEN c.first_at < now() - interval '1 hour' THEN now() ELSE c.first_at END
        WHERE c.sent_at <= now() - make_interval(secs => ${WAIT_SECONDS}) AND (c.sends < ${CODES_AN_HOUR}::int OR c.sent_at < now() - interval '1 hour')
        RETURNING sends`;
      if(!sent.length){
        const [c] = await sql`SELECT mobile, code_hash, ceil(extract(epoch FROM sent_at - now()))::int + ${WAIT_SECONDS}::int AS wait FROM boat_codes WHERE boat_id = ${req.boatId}`;
        if(c.wait > 0 && c.mobile === mobile && c.code_hash) return res.json({ ok:true, next: 'code', early: true, waitSeconds: c.wait });
        if(c.wait > 0) return res.status(429).json({ ok:false, error: `We just sent a code. Try again in ${c.wait} seconds.` });
        return no(res, 429, 'You asked for too many codes. Try again after 1 hour.');
      }
      try{ await sms.sendCode(mobile, code); }
      catch(e){
        console.error('boat code not sent', e.message);
        await sql`UPDATE boat_codes SET code_hash = '', sends = sends - 1, sent_at = now() - make_interval(secs => ${WAIT_SECONDS}) WHERE boat_id = ${req.boatId} AND code_hash = ${hash}`;
        return no(res, 502, 'The code could not be sent. Try again in a moment.');
      }
      res.json({ ok:true, next: 'code', waitSeconds: WAIT_SECONDS });
    }));

    app.post(`${at}/code`, limit('boat-number-code', 40, 60), owner, answer(async (req, res) => {
      const mobile = numberOf(req, res), { organizationId } = req.session, old = 'This code no longer works. Ask for a new one.';
      if(!mobile) return;
      // The try is counted before the code is looked at, and a code works once.
      const [c] = await sql`UPDATE boat_codes SET tries = tries + 1 WHERE boat_id = ${req.boatId} AND mobile = ${mobile} AND code_hash <> '' AND tries < ${CODE_TRIES}::int AND sent_at > now() - make_interval(mins => ${CODE_MINUTES}) RETURNING code_hash`;
      if(!c) return no(res, 400, old);
      if(!verifySecret(String((req.body && req.body.code) || ''), c.code_hash)) return no(res, 400, 'That code is not right. Look at the message again.');
      if(await usedElsewhere(mobile, organizationId)) return no(res, 409, TAKEN);
      const used = await sql`UPDATE boat_codes SET code_hash = '' WHERE boat_id = ${req.boatId} AND code_hash = ${c.code_hash} RETURNING boat_id`;
      if(!used.length) return no(res, 400, old);
      await save(res, req.boatId, mobile, await companyOf(organizationId));
    }));
  }
  return { ensureSchema, addRoutes };
};
