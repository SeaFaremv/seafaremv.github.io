// Runs the real server against a local Postgres. It wipes that database, so
// it only accepts one on this computer:
//   TEST_DATABASE_URL=postgres://user:pass@127.0.0.1/sftest npm test
const url = process.env.TEST_DATABASE_URL;
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
const local = url && ['127.0.0.1', 'localhost'].includes(new URL(url).hostname);

test('server', { skip: !local && 'set TEST_DATABASE_URL to a local database' }, async t => {
  const { Client } = require('pg');
  const { authenticator } = require('otplib');
  const db = new Client({ connectionString: url });
  await db.connect();
  const q = async (s, v) => (await db.query(s, v)).rows;
  await q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await q(fs.readFileSync(path.join(root, 'neon-schema.sql'), 'utf8'));
  // A boat saved by the previous version of the server.
  await q("INSERT INTO organizations (id,boat_name,owner_name,contact_number,mobile,passkey_hash,totp_secret) VALUES ('oldorg','Old','O','7000001','7000001','x','x')");
  await q("INSERT INTO boats (id,organization_id,name,is_primary) VALUES ('oldboat','oldorg','Old',true)");

  const port = 3900 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, DATABASE_URL: url, PORT: port, ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'secret1', APP_DATA_ENCRYPTION_KEY: 'test-key',
    GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x', GOOGLE_REDIRECT_URI: 'http://127.0.0.1/cb' };
  const start = async () => {
    const child = spawn(process.execPath, ['-r', './test/neon-local.js', 'server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', d => { err += d; });
    for(let i = 0; i < 100; i++){
      try{ await fetch(base + '/api/pro-bank-accounts'); return child; }catch(e){ await new Promise(r => setTimeout(r, 100)); }
    }
    throw new Error('server did not start: ' + err);
  };
  let server = await start();
  t.after(async () => { server.kill(); await db.end(); });

  await t.test('an empty database is set up at the first start', async () => {
    const shape = () => q("SELECT table_name, column_name, data_type, column_default, is_nullable FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2");
    const before = await shape();
    server.kill(); await new Promise(r => server.once('exit', r));
    const rows = await q('SELECT * FROM organizations');
    await q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    server = await start();
    assert.deepEqual(await shape(), before);
    await q("INSERT INTO organizations SELECT * FROM jsonb_populate_recordset(NULL::organizations, $1)", [JSON.stringify(rows)]);
    await q("INSERT INTO boats (id,organization_id,name,is_primary) VALUES ('oldboat','oldorg','Old',true)");
  });

  let phone = 0;
  const call = async (method, p, { token, body, ip } = {}) => {
    const res = await fetch(base + p, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip || 'test', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    });
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  };
  const get = (p, token) => call('GET', p, { token });
  const post = (p, body, token, ip) => call('POST', p, { body: body || {}, token, ip });
  const put = (p, value, token, version) => call('PUT', p, { token, body: { value, version } });
  const signUp = async (extra = {}) => {
    const n = String(7100000 + ++phone);
    const r = await post('/api/signup', { boatName: 'Boat ' + n, ownerName: 'Owner', mobile: n, passkey: 'secret' + n, ...extra });
    assert.equal(r.status, 200, r.error);
    await q('UPDATE organizations SET is_pro = true WHERE id = $1', [r.organizationId]);
    return { ...r, mobile: n, passkey: 'secret' + n, data: `/api/data/${r.boatId}/` };
  };
  const setSettings = async (boat, change, token = boat.token) => {
    const now = await get(boat.data + 'settings', token);
    change(now.value);
    return put(boat.data + 'settings', now.value, token, now.version);
  };
  const crew = async boat => {
    await setSettings(boat, s => { s.staffUsers = [{ id: 's1', name: 'Ali', pin: '1111' }, { id: 's2', name: 'Bee', pin: '2222' }]; s.managerUsers = [{ id: 'm1', name: 'Mona', pin: '5555' }]; });
    boat.staff = (await post('/api/staff-login/' + boat.boatId, { pin: '1111' })).token;
    boat.manager = (await post('/api/manager-login/' + boat.boatId, { pin: '5555' })).token;
    assert.ok(boat.staff && boat.manager);
    return boat;
  };
  const trip = (over = {}) => ({ id: 't1', active: true, origin: 'Male', destinations: ['Hulhumale'], date: '2026-12-26', googleSheetId: null, ...over });
  const cargo = (over = {}) => ({ name: 'Sender', mobile: '7777777', island: 'Hulhumale', receiverName: 'Receiver', receiverMobile: '9999999', ...over });

  await t.test('old accounts and boats read as cargo, starting again is safe', async () => {
    assert.equal((await q("SELECT owner_type FROM organizations WHERE id='oldorg'"))[0].owner_type, 'cargo');
    assert.equal((await q("SELECT kind FROM boats WHERE id='oldboat'"))[0].kind, 'cargo');
    server.kill(); await new Promise(r => server.once('exit', r));
    server = await start();
  });

  const A = await crew(await signUp()), B = await crew(await signUp());
  const admin = (await post('/api/admin/login', { username: 'boss', passkey: 'secret1' })).token;
  assert.ok(admin);

  // [method, path, body, who may use it]
  const O = 'owner', M = 'manager', S = 'staff';
  const boatRoutes = id => [
    ...['settings', 'rates', 'trips', 'shipments'].map(k => ['GET', `/api/data/${id}/${k}`, undefined, [O, M, S]]),
    ['PUT', `/api/data/${id}/shipments`, { value: [] }, [O, M, S]],
    ['PUT', `/api/data/${id}/rates`, { value: [] }, [O, M, S]],
    ['PUT', `/api/data/${id}/trips`, { value: [] }, [O, M]],
    ['GET', `/api/google/status?boatId=${id}`, undefined, [O]],
    ['GET', `/api/google/auth-url?boatId=${id}`, undefined, [O]],
    ['POST', '/api/google/disconnect', { boatId: id }, [O]],
    ['POST', '/api/google/sheets/create', { boatId: id }, [O, M]],
    ['POST', '/api/google/sheets/finalize', { boatId: id, sheetId: 'x' }, [O, M]],
    ['POST', '/api/google/sheets/sync-row', { boatId: id, sheetId: 'x', shipment: { id: 'x' } }, [O, M, S]],
    ['POST', '/api/pro-requests', { boatId: id }, [O]],
    ['GET', `/api/fleet/${id}`, undefined, [O, M, S]],
    ['POST', `/api/fleet/${id}/entries`, { id: 'role-test-1', kind: 'fault', data: { what: 'x' } }, [O, M, S]],
    ['PUT', `/api/fleet/${id}/details`, {}, [O]],
    ['POST', `/api/fleet/${id}/entries/role-test-1/close`, {}, [O, M]],
    ['DELETE', `/api/fleet/${id}/entries/nothing-here`, undefined, [O, M, S]],
  ];
  await t.test('each address answers only the roles allowed to use it', async () => {
    for(const [method, p, body, allowed] of boatRoutes(A.boatId)){
      assert.equal((await call(method, p, { body })).status, 401, `${method} ${p} signed out`);
      assert.equal((await call(method, p, { body, token: 'nonsense' })).status, 401, `${method} ${p} made-up session`);
      assert.equal((await call(method, p, { body, token: admin })).status, 403, `${method} ${p} admin`);
      for(const [role, token] of [[O, A.token], [M, A.manager], [S, A.staff]]){
        const { status } = await call(method, p, { body, token });
        assert.equal(status, allowed.includes(role) ? 200 : 403, `${method} ${p} ${role}`);
      }
      for(const token of [B.token, B.manager, B.staff]) assert.equal((await call(method, p, { body, token })).status, 403, `${method} ${p} other boat`);
    }
    for(const p of ['/api/pro/payment-link', '/api/pro/redotpay-payment-link']){
      assert.equal((await post(p, { boatId: A.boatId })).status, 401);
      for(const token of [A.staff, A.manager, B.token]) assert.equal((await post(p, { boatId: A.boatId }, token)).status, 403);
    }
    for(const [method, p] of [['GET', '/api/org/me'], ['POST', '/api/boat-requests'], ['POST', '/api/boats/first-free']]){
      for(const token of [undefined, A.staff, A.manager, admin]) assert.equal((await call(method, p, { token, body: method === 'POST' ? {} : undefined })).status, 401, p);
    }
    assert.equal((await put(A.data + 'settings', {}, A.staff)).status, 403);
  });
  await t.test('fleet', async t => {
    const C = await crew(await signUp()), D = await signUp();
    const base = `/api/fleet/${C.boatId}`; let n = 0;
    const add = (token, kind, data, extra = {}) => { const id = extra.id || `entry-${kind}-${++n}`; return post(base + '/entries', { id, kind, data, ...extra }, token).then(r => ({ ...r, id })); };
    const ago = h => new Date(Date.now() - h * 3600000).toISOString();
    const see = async (token = C.token) => { const r = await get(base, token); assert.equal(r.status, 200, r.error); return r; };
    const row = async (id, token) => (await see(token)).entries.find(e => e.id === id);

    await t.test('an empty boat has nothing wrong with it', async () => {
      const { boat, entries } = await see();
      assert.deepEqual([boat.attention, boat.stopped, boat.lastFuel, boat.hours, boat.service, boat.status, entries], [[], null, null, null, null, 'free', []]);
    });
    await t.test('owner list has only their boats', async () => {
      assert.deepEqual((await get('/api/fleet', C.token)).boats.map(b => b.id), [C.boatId]);
      for(const token of [undefined, C.manager, C.staff, admin]) assert.equal((await get('/api/fleet', token)).status, 401);
    });
    await t.test('fuel and hours, with a check when they look wrong', async () => {
      await call('PUT', base + '/details', { token: C.token, body: { engines: 1, every: 250, serviceAt: 2500, registration: 'P-1' } });
      assert.equal((await add(C.staff, 'fuel', { litres: 600, total: 9960, hours: [2430] }, { at: ago(48) })).ok, true);
      const odd = await add(C.staff, 'fuel', { litres: 600, total: 99600 });
      assert.deepEqual([odd.status, odd.ok, odd.check], [200, false, 'price']);
      assert.equal((await see()).entries.length, 1);
      const low = await add(C.staff, 'hours', { hours: [2400] });
      assert.deepEqual([low.check, low.last], ['lower', [2430]]);
      assert.equal((await add(C.staff, 'hours', { hours: [2600] })).check, 'high');
      const kept = await add(C.staff, 'hours', { hours: [2400] }, { confirm: true });
      assert.equal((await row(kept.id)).data.check, 'lower');
      assert.equal((await call('DELETE', `${base}/entries/${kept.id}`, { token: C.staff })).status, 200);
      assert.equal((await add(C.manager, 'hours', { hours: [2436] })).ok, true);
      const { boat } = await see();
      assert.deepEqual([boat.hours, boat.service.left, boat.lastFuel.litres], [[2436], 64, 600]);
      assert.equal((await add(C.staff, 'fuel', { litres: 0, total: 5 })).status, 400);
    });
    await t.test('the same entry sent twice, even at once, is saved once', async () => {
      const send = () => add(C.staff, 'fuel', { litres: 100, total: 1660 }, { id: 'sent-twice-1' });
      for(const r of await Promise.all([send(), send(), send()])) assert.equal(r.ok, true);
      assert.equal((await see()).entries.filter(e => e.id === 'sent-twice-1').length, 1);
      const theirs = await post(`/api/fleet/${D.boatId}/entries`, { id: 'sent-twice-1', kind: 'fuel', data: { litres: 1, total: 1 } }, D.token);
      assert.equal(theirs.status, 409);
      assert.equal((await call('PUT', `/api/fleet/${D.boatId}/entries/sent-twice-1`, { token: D.token, body: { data: { litres: 1, total: 1 }, version: 1 } })).status, 404);
    });
    await t.test('two people saving at once both keep theirs', async () => {
      const before = (await see()).entries.length;
      await Promise.all(Array.from({ length: 8 }, (_, i) => add([C.staff, C.manager, C.token][i % 3], 'fault', { what: 'Fault ' + i })));
      assert.equal((await see()).entries.length, before + 8);
      const one = (await see()).entries.find(e => e.data.what === 'Fault 0');
      const change = what => call('PUT', `${base}/entries/${one.id}`, { token: C.token, body: { data: { what }, version: one.version } });
      assert.deepEqual((await Promise.all([change('a'), change('b')])).map(r => r.status).sort(), [200, 409]);
      for(const e of (await see()).entries) if(e.kind === 'fault') await call('DELETE', `${base}/entries/${e.id}`, { token: C.token });
    });
    await t.test('staff see and change only what they should', async () => {
      await add(C.token, 'fuel', { litres: 50, total: 830 });
      const mine = await see(C.staff);
      assert.ok(mine.entries.length && mine.entries.every(e => e.by === 'Ali' && e.mine));
      assert.deepEqual(Object.keys(mine.boat).sort(), ['details', 'hours', 'id', 'name', 'stopped']);
      assert.deepEqual(mine.boat.details, { engines: 1 });
      for(const kind of ['repair', 'paper']) assert.equal((await add(C.staff, kind, { what: 'x', type: 'radio', ends: '2027-01-01' })).status, 403);
      const owners = (await see()).entries.find(e => e.by === 'Owner');
      const edit = (id, token, data) => call('PUT', `${base}/entries/${id}`, { token, body: { data, version: 1, confirm: true } });
      assert.equal((await edit(owners.id, C.staff, { litres: 1, total: 1 })).status, 403);
      const own = await add(C.staff, 'fuel', { litres: 60, total: 996 });
      assert.equal((await edit(own.id, C.staff, { litres: 61, total: 1012 })).status, 200);
      await q("UPDATE fleet_entries SET created_at = now() - interval '25 hours' WHERE id = $1", [own.id]);
      assert.equal((await edit(own.id, C.staff, { litres: 62, total: 1012 })).status, 403);
      assert.equal((await call('DELETE', `${base}/entries/${own.id}`, { token: C.staff })).status, 403);
    });
    await t.test('a stopped boat cannot leave until it is cleared', async () => {
      const leave = async (token, over) => { const now = await get(C.data + 'trips', C.token); return put(C.data + 'trips', [trip(over)], token, now.version); };
      assert.equal((await leave(C.token, {})).status, 200);
      const fault = await add(C.staff, 'fault', { what: 'Steering cable is loose', stops: true });
      for(const token of [C.token, C.manager]){
        const r = await leave(token, { departed: true });
        assert.deepEqual([r.status, r.stopped], [423, 'Steering cable is loose']);
      }
      assert.equal((await leave(C.token, { loadingTime: '10:00' })).status, 200);
      // The person who reported it can't take it back, only add to it.
      assert.equal((await call('DELETE', `${base}/entries/${fault.id}`, { token: C.staff })).status, 403);
      assert.equal((await call('PUT', `${base}/entries/${fault.id}`, { token: C.staff, body: { data: { what: 'x', stops: false }, version: 1 } })).status, 403);
      assert.equal((await see(C.staff)).boat.stopped, 'Steering cable is loose');
      const seen = (await see()).boat;
      assert.deepEqual([seen.stopped, seen.attention[0].code], ['Steering cable is loose', 'stopped']);
      // The repair finishes the fault too.
      const repair = await add(C.manager, 'repair', { what: 'New cable', cost: 3200, stops: true, faultId: fault.id });
      assert.equal((await post(`${base}/entries/${repair.id}/close`, {}, C.manager)).status, 200);
      assert.equal((await see()).boat.stopped, null);
      assert.equal((await leave(C.manager, { departed: true })).status, 200);
      // At sea: a new fault doesn't stop this trip, only the next one.
      await add(C.staff, 'fault', { what: 'Pump', stops: true });
      assert.equal((await leave(C.token, { departed: true, arrivedIsland: 'Hulhumale' })).status, 200);
      const now = await get(C.data + 'trips', C.token);
      assert.equal((await put(C.data + 'trips', [trip({ departed: true, finished: true }), trip({ id: 't2', departed: true })], C.token, now.version)).status, 423);
      const pump = (await see()).entries.find(e => e.data.what === 'Pump');
      assert.equal((await post(`${base}/entries/${pump.id}/close`, {}, C.token)).status, 200);
    });
    await t.test('finishing a service moves the count once', async () => {
      const s = await add(C.token, 'repair', { what: '250 hour service', service: true });
      await Promise.all([1, 2, 3].map(() => post(`${base}/entries/${s.id}/close`, {}, C.token)));
      assert.deepEqual((await see()).boat.service, { at: 2686, on: null, left: 250, days: null });
      await add(C.token, 'hours', { hours: [10], replaced: true });
      assert.equal((await see()).boat.service.left, 250);
    });
    await t.test('papers: photo is stored scrambled and only for owner and manager', async () => {
      const photo = 'data:image/jpeg;base64,/9j/4AAQ';
      const p = await add(C.token, 'paper', { type: 'insurance', ends: '2020-01-01' }, { photo });
      const e = await row(p.id);
      assert.deepEqual([e.hasPhoto, e.photo], [true, undefined]);
      assert.match((await q('SELECT photo FROM fleet_entries WHERE id = $1', [p.id]))[0].photo, /^enc:/);
      const at = `${base}/entries/${p.id}/photo`;
      assert.equal((await get(at, C.manager)).photo, photo);
      for(const [token, status] of [[undefined, 401], [C.staff, 403], [D.token, 403]]) assert.equal((await get(at, token)).status, status);
      assert.equal((await get(`/api/fleet/${D.boatId}/entries/${p.id}/photo`, D.token)).status, 404);
      assert.equal((await call('PUT', `${base}/entries/${p.id}`, { token: C.token, body: { data: { type: 'insurance', ends: '2020-01-02' }, version: 1 } })).status, 200);
      assert.equal((await get(at, C.token)).photo, photo);
      for(const bad of ['data:text/html;base64,AAAA', 'data:image/jpeg;base64,"><script>', 5]) assert.equal((await add(C.token, 'paper', { type: 'radio', ends: '2027-01-01' }, { photo: bad })).status, 400);
      assert.equal((await see()).boat.attention[0].code, 'paper_ended');
      assert.ok(!(await see(C.staff)).entries.some(x => x.kind === 'paper'));
    });
    await t.test('entries go when the boat is deleted', async () => {
      assert.equal((await call('DELETE', '/api/boats/' + C.boatId, { token: C.token, body: { passkey: C.passkey } })).status, 200);
      assert.equal((await q('SELECT count(*)::int AS n FROM fleet_entries WHERE boat_id = $1', [C.boatId]))[0].n, 0);
    });
  });
  await t.test('admin addresses need the admin session', async () => {
    const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    const routes = [...source.matchAll(/^app\.(get|post|put|delete)\('(\/api\/admin\/[^']+)'/gm)].map(m => [m[1].toUpperCase(), m[2].replace(/:\w+/g, 'none')]).filter(r => r[1] !== '/api/admin/login');
    assert.ok(routes.length > 20);
    for(const [method, p] of routes){
      for(const token of [undefined, A.token]) assert.equal((await call(method, p, { token, body: method === 'GET' ? undefined : { username: 'boss', passkey: 'secret1' } })).status, 401, `${method} ${p}`);
    }
    assert.equal((await get('/api/admin/organizations', admin)).status, 200);
    assert.equal((await post('/api/admin/check-password', { passkey: 'wrong' }, admin)).status, 400);
    assert.equal((await post('/api/admin/check-password', { passkey: 'secret1' }, admin)).status, 200);
  });
  await t.test('retired addresses are gone', async () => {
    for(const p of ['/api/owner-pin-login/' + A.boatId, '/api/reset-pin/request', '/api/reset-pin/confirm']) assert.equal((await post(p, { pin: '1234' })).status, 404);
    assert.equal((await get('/api/totp-secret')).status, 404);
  });

  await t.test('roles see and save only their part of the settings', async () => {
    const seen = async token => (await get(A.data + 'settings', token)).value;
    assert.equal((await seen(A.token)).managerUsers.length, 1);
    assert.equal('managerUsers' in (await seen(A.manager)), false);
    assert.equal('staffUsers' in (await seen(A.staff)), false);
    assert.equal(/"pin"/.test(JSON.stringify(await seen(A.token))), false);
    await setSettings(A, s => { s.bankAccountNumber = '7700'; });
    assert.equal((await setSettings(A, s => { s.bankAccountNumber = '1'; s.managerUsers = []; s.tripDefaults = { boatContacts: '7' }; }, A.manager)).status, 200);
    const after = await seen(A.token);
    assert.deepEqual([after.bankAccountNumber, after.managerUsers.length, after.tripDefaults.boatContacts], ['7700', 1, '7']);
    assert.equal((await seen(A.staff)).bankAccountNumber, '7700');
    assert.equal((await get(A.data + 'trips', A.manager)).status, 200, 'manager still signed in');
  });
  await t.test('removed people and changed PINs are signed out, others are not', async () => {
    const bee = (await post('/api/staff-login/' + A.boatId, { pin: '2222' })).token;
    await setSettings(A, s => { s.staffUsers[1].pin = '3333'; });
    assert.equal((await get(A.data + 'trips', bee)).status, 401);
    assert.equal((await get(A.data + 'trips', A.staff)).status, 200);
    const bee2 = (await post('/api/staff-login/' + A.boatId, { pin: '3333' })).token;
    await setSettings(A, s => { s.staffUsers = s.staffUsers.filter(u => u.id !== 's2'); }, A.manager);
    assert.equal((await get(A.data + 'trips', bee2)).status, 401);
    assert.equal((await post('/api/logout', {}, A.staff)).status, 200);
    assert.equal((await get(A.data + 'trips', A.staff)).status, 401);
    A.staff = (await post('/api/staff-login/' + A.boatId, { pin: '1111' })).token;
  });
  await t.test('a shared staff PIN works until named staff exist', async () => {
    const C = await signUp();
    await setSettings(C, s => { s.staffPin = '0000'; });
    assert.equal((await post('/api/staff-login/' + C.boatId, { pin: '0000' })).status, 401);
    const D = await signUp();
    await setSettings(D, s => { s.staffPin = '4321'; });
    const shared = (await post('/api/staff-login/' + D.boatId, { pin: '4321' })).token;
    assert.equal((await get(D.data + 'trips', shared)).status, 200);
    await setSettings(D, s => { s.staffUsers = [{ id: 'x', name: 'X', pin: '1212' }]; });
    assert.equal((await get(D.data + 'trips', shared)).status, 401);
  });
  await t.test('sessions slide for 60 days, then end', async () => {
    const { token } = await post('/api/org-login', { mobile: A.mobile, passkey: A.passkey });
    const hash = require('node:crypto').createHash('sha256').update(token).digest('hex');
    assert.equal((await q('SELECT count(*)::int n FROM sessions WHERE token_hash = $1', [token]))[0].n, 0, 'the token itself is not stored');
    await q("UPDATE sessions SET last_used_at = now() - interval '59 days' WHERE token_hash = $1", [hash]);
    assert.equal((await get('/api/org/me', token)).status, 200);
    assert.ok((await q('SELECT last_used_at > now() - interval \'1 minute\' AS ok FROM sessions WHERE token_hash = $1', [hash]))[0].ok);
    await q("UPDATE sessions SET last_used_at = now() - interval '61 days' WHERE token_hash = $1", [hash]);
    assert.equal((await get('/api/org/me', token)).status, 401);
  });
  await t.test('a new password signs the owner out everywhere', async () => {
    const C = await signUp();
    const { token } = await post('/api/org-reset/totp-verify', { boatName: 'Boat ' + C.mobile, code: authenticator.generate(C.totpSecret) });
    assert.equal((await post('/api/org-reset/confirm', { token, newPasskey: 'another1' })).status, 200);
    assert.equal((await get('/api/org/me', C.token)).status, 401);
    assert.equal((await post('/api/org-login', { mobile: C.mobile, passkey: 'another1' })).status, 200);
  });
  await t.test('wrong PINs lead to a growing wait, only on that phone', async () => {
    const C = await crew(await signUp()), p = '/api/staff-login/' + C.boatId;
    const tries = await Promise.all(Array.from({ length: 12 }, () => post(p, { pin: '9999' }, null, 'thief')));
    assert.equal(tries.filter(r => r.status === 401).length, 5, 'even when sent together');
    const wait = async () => (await post(p, { pin: '1111' }, null, 'thief')).waitSeconds;
    const first = await wait();
    assert.ok(first > 20 && first <= 30, String(first));
    assert.equal((await post(p, { pin: '1111' }, null, 'crew')).status, 200);
    await q("UPDATE sign_in_attempts SET blocked_until = now() - interval '1 second' WHERE key LIKE 'one:%'");
    assert.equal((await post(p, { pin: '9999' }, null, 'thief')).status, 401);
    const second = await wait();
    assert.ok(second > 50 && second <= 60, String(second));
    await q("UPDATE sign_in_attempts SET blocked_until = now() - interval '1 second' WHERE key LIKE 'one:%'");
    assert.equal((await post(p, { pin: '1111' }, null, 'thief')).status, 200);
    assert.equal((await post(p, { pin: '9999' }, null, 'thief')).status, 401, 'a right PIN clears the count');
    for(let i = 0; i < 45; i++) await post(p, { pin: '9999' }, null, 'many' + i);
    assert.equal((await post(p, { pin: '9999' }, null, 'fresh')).status, 429, 'and many phones together are slowed too');
  });

  await t.test('two saves at once: the second is told, nothing is lost', async () => {
    const C = await signUp(), p = C.data + 'trips';
    assert.equal((await get(p, C.token)).version, null);
    const one = await put(p, [trip()], C.token, null);
    assert.equal(one.status, 200);
    assert.equal((await put(p, [], C.token, null)).status, 409);
    assert.equal((await put(p, [trip({ departed: true })], C.token, one.version)).status, 200);
    assert.equal((await put(p, [], C.token, one.version)).status, 409);
    assert.equal((await get(p, C.token)).value[0].departed, true);
    const again = { value: [trip({ id: 't9' })], version: (await get(p, C.token)).version, saveId: 'abc' };
    const saved = await call('PUT', p, { token: C.token, body: again });
    assert.deepEqual(await call('PUT', p, { token: C.token, body: again }), saved, 'a repeated save is not a conflict');
    for(const bad of [null, {}, 'x']) assert.equal((await put(p, bad, C.token)).status, 400);
    for(const bad of [null, [], 'x']) assert.equal((await put(C.data + 'settings', bad, C.token)).status, 400);
  });

  await t.test('customers send and find cargo without signing in', async () => {
    const C = await crew(await signUp()), open = '/api/public/boats/' + C.boatId;
    await setSettings(C, s => { s.bankAccountNumber = '7700112233'; });
    assert.equal((await post(open + '/shipments', cargo())).status, 409, 'no trip');
    await put(C.data + 'trips', [trip()], C.token);
    const page = await get(open);
    assert.equal(page.trip.origin, 'Male');
    assert.equal(/7700112233|Ali|Mona|staffUsers|googleSheet/.test(JSON.stringify(page)), false);
    const sent = await post(open + '/shipments', cargo({ id: 'CF-MINE', status: 'delivered', paid: true, total: 5, items: [{ name: 'x', qty: 1, price: 5 }] }));
    assert.equal(sent.status, 201);
    assert.match(sent.id, /^CF-\d{6}-[A-Z2-9]{6}$/);
    const [saved] = (await get(C.data + 'shipments', C.staff)).value;
    assert.deepEqual([saved.id, saved.status, saved.items, saved.total, saved.paid, saved.tripId], [sent.id, 'pending', [], 0, undefined, 't1']);
    const many = await Promise.all(Array.from({ length: 20 }, (_, i) => post(open + '/shipments', cargo({ mobile: '777000' + i % 10 }), null, 'c' + i)));
    assert.ok(many.every(r => r.status === 201));
    assert.equal((await get(C.data + 'shipments', C.staff)).value.length, 21);
    for(const bad of [{ name: ' ' }, { mobile: '123' }, { receiverMobile: '' }, { island: '' }]) assert.equal((await post(open + '/shipments', cargo(bad))).status, 400);
    const found = await get(`${open}/track?q=${sent.id.toLowerCase()}`);
    assert.equal(found.shipments.length, 1);
    assert.equal(/7777777|9999999/.test(JSON.stringify(found)), false);
    assert.equal((await get(open + '/track?q=7777777')).shipments.length, 1);
    for(const no of ['', '777', 'CF-']) assert.equal((await get(`${open}/track?q=${no}`)).shipments.length, 0);
    await put(C.data + 'trips', [trip({ departed: true })], C.token);
    assert.equal((await post(open + '/shipments', cargo())).tripClosed, true);
    await put(C.data + 'trips', [trip({ finished: true, active: false })], C.token);
    assert.equal((await get(`${open}/track?q=${sent.id}`)).shipments[0].tripEnded, true);
    assert.equal((await get('/api/public/boats/none')).status, 404);
  });
  await t.test('staff save cargo within their limits and keep photos', async () => {
    const C = await crew(await signUp()), p = C.data + 'shipments';
    const box = { id: 'CF-1', name: 'S', status: 'loaded', invoiceId: 'I1', items: [{ name: 'Box', qty: 2, price: 50 }], total: 100, paid: false, photo: 'data:abc' };
    await put(p, [box], C.token);
    const now = await get(p, C.staff);
    assert.equal(now.value[0].photo, 'data:abc');
    assert.equal((await get(p + '?photos=exclude', C.staff)).value[0].photo, undefined);
    assert.equal((await put(p, [{ ...now.value[0], paid: true, total: 1 }], C.staff, now.version)).status, 200);
    await put(p, [], C.staff);
    const [after] = (await get(p, C.token)).value;
    assert.deepEqual([after.paid, after.total, after.photo], [true, 100, 'data:abc']);
    await put(C.data + 'rates', [{ id: 'r', name: 'Box', price: 50 }], C.token);
    await put(C.data + 'rates', [{ id: 'n', name: 'New', price: 5 }, { id: 'r', name: 'Box', price: 1 }], C.staff);
    assert.deepEqual((await get(C.data + 'rates', C.token)).value.map(r => r.price), [5, 50]);
  });
  await t.test('asking for staff access adds one waiting request', async () => {
    const C = await signUp(), p = `/api/public/boats/${C.boatId}/staff-requests`;
    assert.equal((await post(p, { name: 'New', email: 'n@example.com', mobile: '7123456', pin: '1111' })).status, 201);
    assert.equal((await post(p, { name: 'New' })).status, 400);
    const { value } = await get(C.data + 'settings', C.token);
    assert.deepEqual([value.pendingStaff.length, value.pendingStaff[0].mobile, value.pendingStaff[0].pin, !!value.tripDefaults], [1, '7123456', undefined, true]);
  });

  await t.test('what the owner owns is stored at sign-up', async () => {
    const both = await signUp({ ownerType: 'both' });
    const me = await get('/api/org/me', both.token);
    assert.deepEqual([me.organization.ownerType, me.boats[0].kind], ['both', 'cargo']);
    assert.equal(/passkey|totp/i.test(JSON.stringify(me)), false);
    for(const ownerType of ['speedboat', 'x', null]) assert.equal((await post('/api/signup', { boatName: 'S', ownerName: 'O', mobile: '7222222', passkey: '123456', ownerType })).status, 400);
    assert.equal((await post('/api/speedboat-interest', { mobile: '7333333' })).status, 200);
    assert.equal((await post('/api/speedboat-interest', { mobile: '7333333' })).status, 200);
    assert.equal((await post('/api/speedboat-interest', { mobile: '33' })).status, 400);
    assert.equal((await q("SELECT count(*)::int n FROM admin_notifications WHERE type='speedboat_interest'"))[0].n, 1);
  });
  await t.test('Google sign-in can only finish for the owner who started it', async () => {
    assert.equal((await get(`/api/google/oauth-callback?code=x&state=${A.boatId}`)).status, 400);
    const { url: link } = await get('/api/google/auth-url?boatId=' + A.boatId, A.token);
    assert.equal(new URL(link).searchParams.get('state').includes(A.boatId), false);
  });
  await t.test('a suspended boat is closed to everybody', async () => {
    const C = await crew(await signUp());
    await post(`/api/admin/boats/${C.boatId}/suspend`, { note: 'unpaid' }, admin);
    for(const token of [C.token, C.staff]) assert.deepEqual([(await get(C.data + 'trips', token)).status, (await get(C.data + 'trips', token)).note], [403, 'unpaid']);
    assert.equal((await get('/api/public/boats/' + C.boatId)).status, 403);
  });
  await t.test('deleting a boat needs its owner and the account password', async () => {
    const del = (boat, token, passkey) => call('DELETE', '/api/boats/' + boat.boatId, { token, body: { passkey, pin: '1234' } });
    assert.equal((await del(B)).status, 401);
    for(const token of [B.manager, A.token]) assert.equal((await del(B, token, B.passkey)).status, 403);
    assert.equal((await del(B, B.token, 'wrong')).status, 400);
    assert.equal((await del(B, B.token, B.passkey)).status, 200);
    assert.equal((await get(B.data + 'trips', B.staff)).status, 401);
    assert.equal((await get('/api/org/me', B.token)).boats.length, 0);
    assert.equal((await post('/api/boats/first-free', { boatName: 'Again', contactNumber: '7' }, B.token)).status, 200);
  });
  await t.test('new admin credentials end the other admin sessions', async () => {
    const other = (await post('/api/admin/login', { username: 'boss', passkey: 'secret1' })).token;
    assert.equal((await post('/api/admin/settings/credentials', { newUsername: 'boss2', newPassword: 'secret2' }, admin)).status, 200);
    assert.equal((await get('/api/admin/settings', other)).status, 401);
    assert.equal((await get('/api/admin/settings', admin)).status, 200);
  });
});
