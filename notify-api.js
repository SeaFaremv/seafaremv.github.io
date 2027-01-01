// Notifications: a list each person sees in the app, and the same messages
// sent to their phones, also when the app is closed.
//
// `who` is the reader: owner:<organization>, person:<staff list id>,
// customer:<mobile> or ticket:<code> (somebody who booked without signing in).
// Sending never stops or slows what it is about: a message that can't go out
// is written to the log.
const webpush = require('web-push');
const { answer, no } = require('./api-tools');

// Phones say where to send to, so only the push services of the browsers.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com)$/;
const KEEP_DAYS = 60, DEVICES = 10;

function goodDevice(v){
  const k = v && v.keys;
  if(!v || typeof v.endpoint !== 'string' || v.endpoint.length > 1000 || !k || ![k.p256dh, k.auth].every(x => typeof x === 'string' && /^[\w+/=-]{10,200}$/.test(x))) return null;
  try{ const u = new URL(v.endpoint); if(u.protocol !== 'https:' || u.port || !PUSH_HOSTS.test(u.hostname)) return null; }catch(e){ return null; }
  return { endpoint: v.endpoint, keys: { p256dh: k.p256dh, auth: k.auth } };
}

module.exports = function createNotify({ sql, auth, everyone, encryptField, decryptField }){
  let keys = null;
  async function ensureSchema(){
    await sql`
      CREATE TABLE IF NOT EXISTS notices (
        id          BIGSERIAL PRIMARY KEY,
        who         TEXT NOT NULL,
        ref         TEXT,
        title       TEXT NOT NULL,
        body        TEXT NOT NULL,
        url         TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (who, ref)
      )`;
    await sql`CREATE INDEX IF NOT EXISTS notices_who_idx ON notices (who, id)`;
    await sql`
      CREATE TABLE IF NOT EXISTS notices_seen (
        who      TEXT PRIMARY KEY,
        last_id  BIGINT NOT NULL
      )`;
    await sql`
      CREATE TABLE IF NOT EXISTS push_devices (
        endpoint      TEXT NOT NULL,
        who           TEXT NOT NULL,
        token_hash    TEXT,
        subscription  JSONB NOT NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (endpoint, who)
      )`;
    await sql`CREATE INDEX IF NOT EXISTS push_devices_who_idx ON push_devices (who)`;
    // The key pair the push services know this server by: from the settings of
    // the host, or made once and kept here.
    await sql`
      CREATE TABLE IF NOT EXISTS push_keys (
        id           INTEGER PRIMARY KEY CHECK (id = 1),
        public_key   TEXT NOT NULL,
        private_key  TEXT NOT NULL
      )`;
    await loadKeys();
    await sql`DELETE FROM notices WHERE created_at < now() - make_interval(days => ${KEEP_DAYS})`;
    // Before, a notification about money to give back opened the trip, not the booking.
    await sql`
      UPDATE notices n SET url = n.url || '/of-' || b.id FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id
      WHERE n.title IN ('Money to give back', 'Another account for the money back') AND b.refund_to IS NOT NULL AND n.url = '/fleet/#go/' || t.boat_id || '/' || t.id AND (starts_with(n.body, b.name || ' wants ') OR starts_with(n.body, b.name || ', '))`;
  }
  async function loadKeys(){
    const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT } = process.env;
    let k = pub && priv ? { publicKey: pub, privateKey: priv } : null;
    if(!k){
      const made = webpush.generateVAPIDKeys();
      await sql`INSERT INTO push_keys (id, public_key, private_key) VALUES (1, ${made.publicKey}, ${encryptField(made.privateKey, 'push')}) ON CONFLICT (id) DO NOTHING`;
      const [row] = await sql`SELECT public_key, private_key FROM push_keys WHERE id = 1`;
      k = { publicKey: row.public_key, privateKey: decryptField(row.private_key, 'push') };
    }
    try{ webpush.setVapidDetails(VAPID_SUBJECT || 'https://seafaremv.github.io', k.publicKey, k.privateKey); keys = k; }
    catch(e){ console.error('phone notifications are off: the keys don\u2019t work', e.message); }
  }

  /* ---------------- Who ---------------- */
  const ownerOf = organizationId => `owner:${organizationId}`, personOf = id => `person:${id}`;
  const personAt = async (boatId, role, key) => (await sql`SELECT id FROM staff_people WHERE login_boat = ${boatId} AND login_role = ${role} AND login_key = ${key} AND left_at IS NULL`)[0];
  // The reader behind a session, or null.
  async function whoOf(s){
    if(!s) return null;
    if(s.role === 'owner') return ownerOf(s.organizationId);
    if(s.role === 'customer') return `customer:${s.userKey}`;
    if(!['manager', 'staff'].includes(s.role) || !s.userKey) return null;
    let p = await personAt(s.boatId, s.role, s.userKey);
    if(!p && s.organizationId){ await everyone(s.organizationId); p = await personAt(s.boatId, s.role, s.userKey); }
    return p ? personOf(p.id) : null;
  }
  // The owner and the managers of a boat; with `office` also its office staff.
  async function leadsOf(organizationId, boatId, office = true){
    const people = (await everyone(organizationId)).filter(p => !p.leftAt && p.boatId === boatId && (p.signIn === 'manager' || (office && p.job === 'office')));
    return [ownerOf(organizationId), ...people.map(p => personOf(p.id))];
  }

  /* ---------------- Sending ---------------- */
  // `ref` names the event: the same one is told once.
  async function send(who, { title, body = '', url, ref = null }, except = null){
    const list = [...new Set(who)].filter(x => x && x !== except);
    if(!list.length) return;
    const told = await sql`
      INSERT INTO notices (who, ref, title, body, url) SELECT w, ${ref}::text, ${title}::text, ${body}::text, ${url}::text FROM unnest(${list}::text[]) AS w
      ON CONFLICT (who, ref) DO NOTHING RETURNING id, who`;
    if(!told.length || !keys) return;
    // Owners and customers who are signed out get nothing more. Staff who
    // changed boats are signed out too, and that is just what they must hear.
    const devices = await sql`
      SELECT DISTINCT ON (d.endpoint) d.endpoint, d.subscription, d.who FROM push_devices d
      WHERE d.who = ANY(${told.map(x => x.who)}::text[]) AND (d.who LIKE 'person:%' OR d.who LIKE 'ticket:%' OR EXISTS (SELECT 1 FROM sessions s WHERE s.token_hash = d.token_hash))`;
    await Promise.all(devices.map(d => push(d.subscription, { title, body, url, tag: `n${told.find(x => x.who === d.who).id}` }, () => sql`DELETE FROM push_devices WHERE endpoint = ${d.endpoint}`)));
  }
  // One message to one phone. `gone`: what to do when it no longer listens.
  async function push(subscription, payload, gone){
    if(!keys) return;
    try{ await webpush.sendNotification(subscription, JSON.stringify(payload), { TTL: 86400, urgency: 'high', timeout: 15000 }); }
    catch(e){
      if([404, 410].includes(e.statusCode)) await gone();
      else console.error('a notification did not go out', e.statusCode || e.message);
    }
  }
  // Works out who and what on the side; the request it belongs to goes on.
  function tell(work){ Promise.resolve().then(work).catch(e => console.error('notification failed', e)); }

  // Their phones are signed out for good: a new PIN, or off the staff list.
  const forget = who => sql`DELETE FROM push_devices WHERE who = ${who}`;

  const forgetUsers = (boatId, role, userKeys) => sql`DELETE FROM push_devices WHERE who IN (SELECT 'person:' || id FROM staff_people WHERE login_boat = ${boatId} AND login_role = ${role} AND login_key = ANY(${userKeys}::text[]))`;

  /* ---------------- Addresses ---------------- */
  async function keepDevice(who, hash, device){
    // Whoever signed in on this phone before stops getting messages on it.
    const kinds = who.startsWith('customer:') ? ['customer'] : who.startsWith('ticket:') ? [] : ['owner', 'person'];
    await sql.transaction([
      sql`DELETE FROM push_devices WHERE endpoint = ${device.endpoint} AND who <> ${who} AND split_part(who, ':', 1) = ANY(${kinds}::text[])`,
      sql`INSERT INTO push_devices (endpoint, who, token_hash, subscription) VALUES (${device.endpoint}, ${who}, ${hash}, ${JSON.stringify(device)}::jsonb)
          ON CONFLICT (endpoint, who) DO UPDATE SET token_hash = EXCLUDED.token_hash, subscription = EXCLUDED.subscription, created_at = now()`,
      sql`DELETE FROM push_devices WHERE who = ${who} AND endpoint NOT IN (SELECT endpoint FROM push_devices WHERE who = ${who} ORDER BY created_at DESC LIMIT ${DEVICES})`,
    ]);
  }
  function addRoutes(app){
    const reader = work => answer(async (req, res) => {
      const s = await auth.sessionOf(req), who = await whoOf(s);
      if(!who) return s ? res.json({ ok:true, none: true, list: [], unseen: 0 }) : res.status(401).json({ ok:false, signedOut:true, error: 'Sign in again.' });
      if(s.target.org_status === 'suspended') return no(res, 403, 'You don\u2019t have access to this.');
      await work(req, res, who, s);
    });
    app.get('/api/push/key', (req, res) => res.json({ ok:true, key: keys && keys.publicKey }));
    app.get('/api/notices', reader(async (req, res, who) => {
      const [list, [seen]] = await Promise.all([
        sql`SELECT id::int AS id, title, body, url, created_at AS at FROM notices WHERE who = ${who} ORDER BY id DESC LIMIT 40`,
        sql`SELECT last_id::int AS id FROM notices_seen WHERE who = ${who}`,
      ]);
      const last = seen ? seen.id : 0;
      res.json({ ok:true, list: list.map(x => ({ ...x, isNew: x.id > last })), unseen: list.filter(x => x.id > last).length });
    }));
    app.post('/api/notices/seen', reader(async (req, res, who) => {
      const id = Number(req.body && req.body.id);
      if(!Number.isSafeInteger(id) || id < 0) return no(res, 400, 'Something went wrong. Try again.');
      await sql`INSERT INTO notices_seen (who, last_id) SELECT ${who}, COALESCE(max(id), 0) FROM notices WHERE who = ${who} AND id <= ${id} ON CONFLICT (who) DO UPDATE SET last_id = GREATEST(notices_seen.last_id, EXCLUDED.last_id)`;
      res.json({ ok:true });
    }));
    app.post('/api/push/device', reader(async (req, res, who, s) => {
      const device = goodDevice(req.body && req.body.subscription);
      if(!device) return no(res, 400, 'This phone can\u2019t get notifications.');
      await keepDevice(who, s.hash, device);
      res.json({ ok:true });
    }));
    // Knowing the endpoint, a long random address, is enough to switch it off.
    app.post('/api/push/off', auth.limit('push-off', 60, 60), answer(async (req, res) => {
      await sql`DELETE FROM push_devices WHERE endpoint = ${String((req.body && req.body.endpoint) || '')}`;
      res.json({ ok:true });
    }));
    // Somebody who booked without signing in follows that one ticket.
    app.post('/api/public/speed/tickets/:code/push', auth.limit('ticket-push', 60, 60), answer(async (req, res) => {
      const device = goodDevice(req.body && req.body.subscription), code = String(req.params.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if(!device) return no(res, 400, 'This phone can\u2019t get notifications.');
      if(!(await sql`SELECT 1 FROM speed_bookings WHERE code = ${code} AND public UNION ALL SELECT 1 FROM speed_hires WHERE code = ${code} AND public`).length) return no(res, 404, 'We can\u2019t find that ticket. Check the code.');
      await keepDevice(`ticket:${code}`, null, device);
      res.json({ ok:true });
    }));
  }

  return { ensureSchema, addRoutes, tell, send, push, leadsOf, whoOf, personOf, forget, forgetUsers, ready: () => !!keys };
};
