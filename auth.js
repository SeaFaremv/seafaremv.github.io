// Sign-in sessions, and the growing wait after wrong PINs.
//
// A session is a long random token the phone keeps and sends with every
// request ("Authorization: Bearer <token>"). Only its hash is stored. It
// belongs to one role: an owner's covers all boats of their organization, a
// manager's or staff member's covers one boat, the admin's covers neither. A
// customer's covers their own bookings.
const crypto = require('crypto');
const { maldivesDay } = require('./fleet-rules');

const SESSION_DAYS = 60; // counted from the last time it was used
const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');

module.exports = function createAuth(sql){
  // Adds what this version needs and changes nothing that already exists.
  async function ensureSchema(){
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS owner_type TEXT NOT NULL DEFAULT 'cargo'`;
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS company_named BOOLEAN NOT NULL DEFAULT false`;
    await sql`ALTER TABLE boats ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'cargo'`;
    // How many days ahead its regular trips are made.
    await sql`ALTER TABLE boats ADD COLUMN IF NOT EXISTS days_ahead INTEGER NOT NULL DEFAULT 30`;
    await sql`ALTER TABLE app_data ADD COLUMN IF NOT EXISTS save_id TEXT`;
    await sql`
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash       TEXT PRIMARY KEY,
        role             TEXT NOT NULL,
        organization_id  TEXT REFERENCES organizations(id) ON DELETE CASCADE,
        boat_id          TEXT REFERENCES boats(id) ON DELETE CASCADE,
        user_key         TEXT,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_used_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    // The days somebody opened the app, for the super admin (admin-usage-api.js).
    await sql`
      CREATE TABLE IF NOT EXISTS app_use (
        day              TEXT NOT NULL,
        who              TEXT NOT NULL,
        role             TEXT NOT NULL,
        user_key         TEXT,
        organization_id  TEXT REFERENCES organizations(id) ON DELETE CASCADE,
        boat_id          TEXT REFERENCES boats(id) ON DELETE CASCADE,
        PRIMARY KEY (day, who)
      )`;
    await sql`DELETE FROM app_use WHERE day < ${maldivesDay(Date.now() - 400 * 86400000)}`;
    await sql`CREATE INDEX IF NOT EXISTS sessions_boat_id_idx ON sessions (boat_id)`;
    await sql`CREATE INDEX IF NOT EXISTS sessions_organization_id_idx ON sessions (organization_id)`;
    await sql`
      CREATE TABLE IF NOT EXISTS sign_in_attempts (
        key            TEXT PRIMARY KEY,
        fails          INTEGER NOT NULL,
        last_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
        blocked_until  TIMESTAMPTZ
      )`;
    await sql`
      CREATE TABLE IF NOT EXISTS speedboat_interest (
        mobile      TEXT PRIMARY KEY,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
  }

  // One line a day for each person. Never in the way of what they came to do.
  async function countUse({ role, organizationId, boatId, userKey }){
    if(role === 'admin') return;
    const who = [role, boatId || organizationId || '', userKey || ''].join(':');
    try{ await sql`INSERT INTO app_use (day, who, role, user_key, organization_id, boat_id) VALUES (${maldivesDay(Date.now())}, ${who}, ${role}, ${userKey}, ${organizationId}, ${boatId}) ON CONFLICT DO NOTHING`; }
    catch(e){ console.error('use not counted', e); }
  }
  async function createSession({ role, organizationId = null, boatId = null, userKey = null }){
    const token = crypto.randomBytes(32).toString('base64url');
    await sql`
      INSERT INTO sessions (token_hash, role, organization_id, boat_id, user_key)
      VALUES (${hashToken(token)}, ${role}, ${organizationId}, ${boatId}, ${userKey})`;
    await countUse({ role, organizationId, boatId, userKey });
    // Tidied here because sign-ins are rare: no timer needed.
    await sql`DELETE FROM sessions WHERE last_used_at < now() - make_interval(days => ${SESSION_DAYS})`;
    await sql`DELETE FROM sign_in_attempts WHERE last_at < now() - interval '7 days'`;
    return token;
  }

  function tokenOf(req){
    const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
    return m ? m[1] : null;
  }

  // The session behind a request, plus the boat it is asking about (if any).
  async function readSession(req, boatId){
    const token = tokenOf(req);
    if(!token) return null;
    const hash = hashToken(token);
    const rows = await sql`
      SELECT s.role, s.organization_id, s.boat_id, s.user_key, s.last_used_at,
             b.organization_id AS boat_org, b.status AS boat_status, b.suspension_note AS boat_note,
             o.status AS org_status, o.suspension_note AS org_note
      FROM sessions s
      LEFT JOIN boats b ON b.id = ${boatId || null}
      LEFT JOIN organizations o ON o.id = COALESCE(b.organization_id, s.organization_id)
      WHERE s.token_hash = ${hash} AND s.last_used_at > now() - make_interval(days => ${SESSION_DAYS})`;
    const s = rows[0];
    if(!s) return null;
    // Once an hour is enough to keep the 60 days sliding, and the first time each day.
    const before = new Date(s.last_used_at).getTime();
    if(Date.now() - before > 3600000 || maldivesDay(before) !== maldivesDay(Date.now())){
      await sql`UPDATE sessions SET last_used_at = now() WHERE token_hash = ${hash}`;
      await countUse({ role: s.role, organizationId: s.organization_id, boatId: s.boat_id, userKey: s.user_key });
    }
    return { hash, role: s.role, organizationId: s.organization_id, boatId: s.boat_id, userKey: s.user_key, target: s };
  }

  const SIGN_IN_AGAIN = 'Refresh this page and sign in again.';
  const signedOut = res => res.status(401).json({ ok:false, signedOut:true, error: SIGN_IN_AGAIN });
  const suspended = (res, what, note) => res.status(403).json({ ok:false, suspended:true, error:`This ${what} has been suspended.`, note: note || null });
  const guard = check => async (req, res, next) => {
    try{ await check(req, res, next); }
    catch(e){ console.error(e); res.status(500).json({ ok:false, error:'Something went wrong. Try again.' }); }
  };

  // For addresses about one boat. The boat is named in the path, the body or
  // the query; whichever it was ends up in req.boatId.
  // `guest` lets in staff of another boat who are on a trip of this one.
  const boatGuard = (roles, guest) => guard(async (req, res, next) => {
    const boatId = req.params.boatId || req.params.id || (req.body && req.body.boatId) || req.query.boatId;
    if(typeof boatId !== 'string' || !boatId) return res.status(400).json({ ok:false, error:'boatId is required.' });
    const s = await readSession(req, boatId);
    if(!s) return signedOut(res);
    const theirs = s.role === 'owner' ? (!!s.organizationId && s.target.boat_org === s.organizationId) : (!!s.boatId && s.boatId === boatId) || (!!guest && s.role === 'staff' && await guest(s, boatId));
    if(!theirs || !roles.includes(s.role)) return res.status(403).json({ ok:false, error:'You don\u2019t have access to this.' });
    if(s.target.org_status === 'suspended') return suspended(res, 'account', s.target.org_note);
    if(s.target.boat_status === 'suspended') return suspended(res, 'boat', s.target.boat_note);
    req.session = s; req.boatId = boatId;
    next();
  });
  const requireBoat = (...roles) => boatGuard(roles), requireBoatOrGuest = (guest, ...roles) => boatGuard(roles, guest);
  const requireOwner = guard(async (req, res, next) => {
    const s = await readSession(req);
    if(!s || s.role !== 'owner') return signedOut(res);
    if(s.target.org_status === 'suspended') return suspended(res, 'account', s.target.org_note);
    req.session = s;
    next();
  });
  const requireAdmin = guard(async (req, res, next) => {
    const s = await readSession(req);
    if(!s || s.role !== 'admin') return signedOut(res);
    req.session = s;
    next();
  });

  async function endSession(req){
    const token = tokenOf(req);
    if(!token) return;
    await sql`DELETE FROM push_devices WHERE token_hash = ${hashToken(token)}`; // no more messages on this phone (notify-api.js)
    await sql`DELETE FROM sessions WHERE token_hash = ${hashToken(token)}`;
  }
  const endOwnerSessions = organizationId => sql`DELETE FROM sessions WHERE role = 'owner' AND organization_id = ${organizationId}`;
  const endPeopleSessions = (boatId, role, userKeys) => sql`DELETE FROM sessions WHERE boat_id = ${boatId} AND role = ${role} AND user_key = ANY(${userKeys}::text[])`;
  const endSharedStaffSessions = boatId => sql`DELETE FROM sessions WHERE boat_id = ${boatId} AND role = 'staff' AND user_key IS NULL`;
  // The mobile number of a signed-in customer, or null.
  async function customerOf(req){ const s = await readSession(req); return s && s.role === 'customer' ? s.userKey : null; }
  const endCustomerSessions = mobile => sql`DELETE FROM sessions WHERE role = 'customer' AND user_key = ${mobile}`;
  const endOtherAdminSessions = keepHash => sql`DELETE FROM sessions WHERE role = 'admin' AND token_hash <> ${keepHash}`;

  // --- Waits ---------------------------------------------------------------
  // Each try is counted before the PIN is looked at, so many tries sent at
  // the same moment can't slip past. A correct PIN takes its count back.
  // Two counts are kept: one for this phone on this account (5 free tries,
  // then 30 seconds, doubling up to an hour), and a much looser one for the
  // account from everywhere (40 tries, then 1 to 15 minutes). Both fade by
  // two an hour.
  async function count(key, free, firstWait, maxWait){
    const rows = await sql`
      INSERT INTO sign_in_attempts AS a (key, fails) VALUES (${key}, 1)
      ON CONFLICT (key) DO UPDATE SET
        fails = GREATEST(0, a.fails - GREATEST(0, floor(extract(epoch FROM now() - a.last_at) / 1800))::int) + 1,
        last_at = now(),
        blocked_until = CASE
          WHEN GREATEST(0, a.fails - GREATEST(0, floor(extract(epoch FROM now() - a.last_at) / 1800))::int) + 1 >= ${free}::int
          THEN now() + make_interval(secs => LEAST(${maxWait}::float8, ${firstWait}::float8 * power(2, LEAST(20, GREATEST(0, a.fails - GREATEST(0, floor(extract(epoch FROM now() - a.last_at) / 1800))::int) + 1 - ${free}::int))))
          ELSE NULL END
      WHERE a.blocked_until IS NULL OR a.blocked_until <= now()
      RETURNING fails`;
    if(rows.length) return 0;
    const wait = await sql`SELECT ceil(extract(epoch FROM blocked_until - now()))::int AS s FROM sign_in_attempts WHERE key = ${key}`;
    return Math.max(1, wait.length ? wait[0].s : 1);
  }
  function ipOf(req){ return req.get('cf-connecting-ip') || req.ip || ''; }

  // Returns null after answering with "wait", or a function to call when the
  // PIN turned out to be right.
  async function startAttempt(req, res, target){
    const all = `all:${target}`, mine = `one:${target}:${hashToken(ipOf(req)).slice(0, 24)}`;
    const wait = await count(mine, 5, 30, 3600) || await count(all, 40, 60, 900);
    if(wait){
      const minutes = Math.ceil(wait / 60);
      res.status(429).json({ ok:false, waitSeconds: wait, error:`Too many wrong tries. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
      return null;
    }
    return async () => {
      await sql`DELETE FROM sign_in_attempts WHERE key = ${mine}`;
      await sql`UPDATE sign_in_attempts SET fails = GREATEST(0, fails - 1), blocked_until = NULL WHERE key = ${all}`;
    };
  }

  // Plain request limit for the addresses customers use without signing in.
  const seen = new Map();
  const limit = (name, max, minutes) => (req, res, next) => {
    const key = `${name}:${ipOf(req)}`, now = Date.now();
    if(seen.size > 5000) for(const [k, v] of seen) if(v.until < now) seen.delete(k);
    let v = seen.get(key);
    if(!v || v.until < now) seen.set(key, v = { n: 0, until: now + minutes * 60000 });
    if(++v.n > max) return res.status(429).json({ ok:false, error:'Too many requests. Try again in a few minutes.' });
    next();
  };

  return {
    ensureSchema, hashToken, createSession, requireBoat, requireBoatOrGuest, requireOwner, requireAdmin, endSession, endOwnerSessions,
    endPeopleSessions, endSharedStaffSessions, endOtherAdminSessions, customerOf, sessionOf: readSession, endCustomerSessions, startAttempt, limit,
  };
};
