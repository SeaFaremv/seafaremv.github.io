// The authenticator app of an owner: off until switched on in Settings. While
// it is on, signing in on a new phone needs its code after the password; a
// phone marked "Keep me logged in" is asked only once. An owner without the app
// at hand can get a code by text message instead.
const crypto = require('crypto');
const { authenticator } = require('otplib');
const access = require('./access');
const { answer, no } = require('./api-tools');

const DEVICE_DAYS = 60, STEP_SECONDS = 30;
authenticator.options = { window: 1 }; // a phone's clock can be a little off

module.exports = function createAuthenticator({ sql, auth, customers, encryptField, decryptField }){
  async function ensureSchema(){
    await sql`ALTER TABLE organizations ALTER COLUMN totp_secret DROP NOT NULL`;
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS authenticator_on BOOLEAN NOT NULL DEFAULT false`;
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS authenticator_step BIGINT NOT NULL DEFAULT 0`;
    await sql`
      CREATE TABLE IF NOT EXISTS known_devices (
        token_hash       TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        last_used_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
  }
  // A code counts once: the step it belongs to must be later than the last one.
  async function rightCode(org, code){
    const secret = decryptField(org.totp_secret, org.id);
    if(!secret || typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
    const away = authenticator.checkDelta(code, secret);
    if(away === null) return false;
    const step = Math.floor(Date.now() / 1000 / STEP_SECONDS) + away;
    return (await sql`UPDATE organizations SET authenticator_step = ${step} WHERE id = ${org.id} AND authenticator_step < ${step} RETURNING id`).length > 0;
  }
  // True once a code from the app, or from a text message, is right. Otherwise
  // the request is answered.
  async function proven(req, res, org){
    const { code, smsCode, sendSms } = req.body || {}, mobile = access.mobileKeys(org.mobile)[0];
    if(sendSms === true){ await customers.sendCode(res, mobile, 'sms'); return false; }
    if(smsCode) return customers.checkCode(res, mobile, smsCode);
    if(!code){ res.json({ ok:true, next: 'authenticator' }); return false; }
    const right = await auth.startAttempt(req, res, `authenticator:${org.id}`);
    if(!right) return false;
    if(!(await rightCode(org, code))){ no(res, 400, 'That code is not right. Wait for the next one in the app and try again.'); return false; }
    await right();
    return true;
  }
  async function keepDevice(id){
    const device = crypto.randomBytes(32).toString('hex');
    await sql`INSERT INTO known_devices (token_hash, organization_id) VALUES (${auth.hashToken(device)}, ${id})`;
    await sql`DELETE FROM known_devices WHERE last_used_at < now() - make_interval(days => ${DEVICE_DAYS})`;
    return device;
  }
  const forgetDevices = id => sql`DELETE FROM known_devices WHERE organization_id = ${id}`;

  // After the right password. Null when the request is answered already.
  async function secondStep(req, res, org){
    if(!org.authenticator_on) return {};
    const { device, keep } = req.body;
    if(typeof device === 'string' && /^[0-9a-f]{64}$/.test(device)
      && (await sql`UPDATE known_devices SET last_used_at = now() WHERE token_hash = ${auth.hashToken(device)} AND organization_id = ${org.id} AND last_used_at > now() - make_interval(days => ${DEVICE_DAYS}) RETURNING token_hash`).length) return {};
    if(!(await proven(req, res, org))) return null;
    return keep === true ? { device: await keepDevice(org.id) } : {};
  }

  function addRoutes(app){
    const at = '/api/org/authenticator', limit = auth.limit('authenticator', 60, 60);
    const orgOf = async req => (await sql`SELECT id, mobile, totp_secret, authenticator_on FROM organizations WHERE id = ${req.session.organizationId}`)[0];
    app.get(at, auth.requireOwner, answer(async (req, res) => { res.json({ ok:true, on: (await orgOf(req)).authenticator_on }); }));
    // A new key. It counts only after a code made with it comes back.
    app.post(`${at}/start`, auth.requireOwner, limit, answer(async (req, res) => {
      const secret = authenticator.generateSecret(), org = await orgOf(req);
      const set = await sql`UPDATE organizations SET totp_secret = ${encryptField(secret, org.id)}, authenticator_step = 0 WHERE id = ${org.id} AND NOT authenticator_on RETURNING id`;
      if(!set.length) return no(res, 409, 'The authenticator app is on already.');
      res.json({ ok:true, secret, link: authenticator.keyuri(org.mobile, 'seePlan', secret) });
    }));
    app.post(`${at}/on`, auth.requireOwner, limit, answer(async (req, res) => {
      const org = await orgOf(req);
      if(org.authenticator_on) return no(res, 409, 'The authenticator app is on already.');
      const right = await auth.startAttempt(req, res, `authenticator:${org.id}`);
      if(!right) return;
      if(!(await rightCode(org, req.body.code))) return no(res, 400, 'That code is not right. Wait for the next one in the app and try again.');
      await right();
      await forgetDevices(org.id);
      await sql`UPDATE organizations SET authenticator_on = true WHERE id = ${org.id}`;
      res.json({ ok:true, device: req.body.keep === true ? await keepDevice(org.id) : null });
    }));
    app.post(`${at}/off`, auth.requireOwner, limit, answer(async (req, res) => {
      const org = await orgOf(req);
      if(org.authenticator_on && !(await proven(req, res, org))) return;
      await sql`UPDATE organizations SET authenticator_on = false, totp_secret = NULL WHERE id = ${org.id}`;
      await forgetDevices(org.id);
      res.json({ ok:true, off: true });
    }));
  }
  return { ensureSchema, addRoutes, secondStep, forgetDevices };
};
