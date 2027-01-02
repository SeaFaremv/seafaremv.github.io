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
  const db = new Client({ connectionString: url });
  await db.connect();
  const q = async (s, v) => (await db.query(s, v)).rows;
  await q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await q(fs.readFileSync(path.join(root, 'neon-schema.sql'), 'utf8'));
  // A boat saved by the previous version of the server.
  await q("INSERT INTO organizations (id,boat_name,owner_name,contact_number,mobile,passkey_hash,totp_secret) VALUES ('oldorg','Old','O','7000001','7000001','x','x')");
  await q("INSERT INTO boats (id,organization_id,name,is_primary) VALUES ('oldboat','oldorg','Old',true)");

  const smsFile = path.join(require('os').tmpdir(), `seafare-sms-${process.pid}.txt`);
  fs.writeFileSync(smsFile, '');
  const texts = () => fs.readFileSync(smsFile, 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x));
  const pushFile = smsFile + '.push';
  fs.writeFileSync(pushFile, '');
  const pushed = name => fs.readFileSync(pushFile, 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x)).filter(x => x.to.endsWith('/' + name));
  t.after(() => { fs.rmSync(smsFile, { force: true }); fs.rmSync(pushFile, { force: true }); });
  const port = 3900 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, DATABASE_URL: url, PORT: port, RENDER_GIT_COMMIT: 'abcdef1234567890', MSGOWL_ACCESS_KEY: 'owl-key', SMS_FILE: smsFile, ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'secret1', APP_DATA_ENCRYPTION_KEY: 'test-key',
    PUSH_FILE: pushFile, GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x', GOOGLE_REDIRECT_URI: 'http://127.0.0.1/cb' };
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

  await t.test('the server says which version is running', async () => {
    assert.deepEqual(await (await fetch(base + '/api/version')).json(), { ok: true, version: 'abcdef1' });
  });

  let phone = 0, from = 'test'; // another address half way: one may only ask so much in a few minutes
  const call = async (method, p, { token, body, ip } = {}) => {
    const res = await fetch(base + p, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip || (p === '/api/signup' ? `new-${++phone}` : from), ...(token ? { authorization: 'Bearer ' + token } : {}) },
    });
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  };
  const get = (p, token) => call('GET', p, { token });
  const post = (p, body, token, ip) => call('POST', p, { body: body || {}, token, ip });
  const put = (p, value, token, version) => call('PUT', p, { token, body: { value, version } });
  // A company signs up in two steps: the code goes to its number first.
  const newCompany = async body => {
    const first = await post('/api/signup', body);
    return first.next === 'company' ? post('/api/signup', { ...body, code: texts().filter(x => String(x.phone_number || x.recipients).endsWith(String(body.mobile).replace(/\D/g, '').slice(-7))).pop().code }) : first;
  };
  const signUp = async (extra = {}) => {
    const n = String(7100000 + ++phone);
    const r = await newCompany({ boatName: 'Boat ' + n, ownerName: 'Owner', mobile: n, passkey: 'secret' + n, ...extra });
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
  const trip = (over = {}) => ({ id: 't1', active: true, loadingAt: '2026-12-01T00:00:00Z', origin: 'Male', destinations: ['Hulhumale'], date: '2026-12-26', loadingDate: '2026-12-01', googleSheetId: null, ...over });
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
  const flip = body => post('/api/admin/switches', body, admin);
  await t.test('customers can\u2019t book until the super admin switches it on', async () => {
    assert.equal((await get('/api/admin/switches', admin)).switches.customerTickets, false);
    assert.ok((await get('/api/admin/overview', admin)).off.includes('customerTickets'));
    const stops = await get('/api/public/speed/stops');
    assert.deepEqual([stops.status, stops.closed, stops.stops], [200, true, []]);
    for(const [m, p] of [['GET', 'trips?from=a&to=b&day=2030-01-01'], ['GET', 'trips/none?from=0&to=1'], ['POST', 'trips/none/bookings'], ['POST', 'TRIPS/none/Bookings/']]) assert.equal((await call(m, '/api/public/speed/' + p, { body: m === 'POST' ? {} : undefined })).switchedOff, 'customerTickets', p);
    assert.equal((await get('/api/public/speed/tickets/ABCDEFGHJK')).status, 404); // tickets already booked still open
    for(const bad of [{}, { customerTickets: 'yes' }, { other: true }, { mostSeats: 7 }, { constructor: true }, { customerTickets: true, x: 1 }]) assert.equal((await flip(bad)).status, 400, JSON.stringify(bad));
    assert.equal((await flip({ customerTickets: true })).switches.customerTickets, true);
    assert.equal((await get('/api/public/speed/stops')).closed, undefined);
    assert.equal((await get('/api/admin/log', admin)).log[0].what, 'Customers can book tickets: on');
  });

  // [method, path, body, who may use it]
  const O = 'owner', M = 'manager', S = 'staff';
  const boatRoutes = id => [
    ...['settings', 'rates', 'trips', 'shipments'].map(k => ['GET', `/api/data/${id}/${k}`, undefined, [O, M, S]]),
    ['PUT', `/api/data/${id}/shipments`, { value: [] }, [O, M, S]],
    ['PUT', `/api/data/${id}/rates`, { value: [] }, [O, M, S]],
    ['PUT', `/api/data/${id}/trips`, { value: [] }, [O, M]], // and the captain: see 'weekly trips'
    ['GET', `/api/google/status?boatId=${id}`, undefined, [O]],
    ['GET', `/api/google/auth-url?boatId=${id}`, undefined, [O]],
    ['POST', '/api/google/disconnect', { boatId: id }, [O]],
    ['POST', '/api/google/sheets/create', { boatId: id }, [O, M]],
    ['POST', '/api/google/sheets/finalize', { boatId: id, sheetId: 'x' }, [O, M]],
    ['POST', '/api/google/sheets/sync-row', { boatId: id, sheetId: 'x', shipment: { id: 'x' } }, [O, M, S]],
    ['GET', `/api/fleet/${id}`, undefined, [O, M, S]],
    ['POST', `/api/fleet/${id}/entries`, { id: 'role-test-1', kind: 'fault', data: { what: 'x' } }, [O, M, S]],
    ['PUT', `/api/fleet/${id}/details`, {}, [O]],
    ['POST', `/api/fleet/${id}/entries/role-test-1/close`, {}, [O, M]],
    ['DELETE', `/api/fleet/${id}/entries/nothing-here`, undefined, [O, M, S]],
    ['GET', `/api/staff/${id}`, undefined, [O, M]],
    ['GET', `/api/staff/${id}/me`, undefined, [M, S]],
    ['POST', `/api/staff/${id}/people`, { id: 'role-test-p', name: 'X', job: 'crew', boatId: id }, [O, M]],
    ['PUT', `/api/staff/${id}/people/role-test-p`, { name: 'X', job: 'crew', boatId: id }, [O, M]],
    ['PUT', `/api/staff/${id}/people/role-test-p/pay`, { type: 'monthly', basic: 1 }, [O]],
    ['PUT', `/api/staff/${id}/people/role-test-p/days/2026-12-01`, { status: 'work' }, [O, M]],
    ['POST', `/api/staff/${id}/people/role-test-p/papers`, { id: 'role-test-paper', type: 'id', ends: '2030-01-01' }, [O, M]],
    ['DELETE', `/api/staff/${id}/papers/role-test-paper`, undefined, [O, M]],
    ['GET', `/api/staff/${id}/pay/2026-12`, undefined, [O, M]],
    ['PUT', `/api/staff/${id}/rules`, { annual: 30, sick: 15, family: 10, overtime: 1.25, holiday: 1.5 }, [O]],
    ['PUT', `/api/staff/${id}/captains-leave`, { together: false }, [O, M]],
    ['PUT', `/api/staff/${id}/pay/2026-12/role-test-p`, { trips: 0 }, [O]],
    ['DELETE', `/api/staff/${id}/people/role-test-p`, undefined, [O, M]],
    ['GET', `/api/speed/${id}`, undefined, [O, M, S]],
    ['GET', `/api/speed/${id}/find?q=nobody`, undefined, [O, M]],
    ['PUT', `/api/speed/${id}/sales`, { holdHours: 2 }, [O]],
    ['DELETE', `/api/speed/${id}/routes/nothing-here`, undefined, [O]],
    ['DELETE', `/api/speed/${id}/schedules/nothing-here`, undefined, [O, M]],
    ['DELETE', `/api/speed/${id}/parcels/nothing-here`, undefined, [O, M]],
    ['GET', `/api/cargo/${id}`, undefined, [O, M, S]],
    ['PUT', `/api/cargo/${id}/plans/role-test-${id.slice(0, 6)}`, { origin: 'Male', destinations: ['Dhigurah'], days: [1], leaves: '08:00', from: '2020-01-01', to: '2020-02-01' }, [O, M]],
    ['DELETE', `/api/cargo/${id}/plans/nothing-here`, undefined, [O, M]],
    ['GET', `/api/money/${id}/2026-12`, undefined, [O]],
    ['PUT', `/api/money/${id}/costs/role-test-${id.slice(0, 6)}`, { kind: 'food', amount: 1, day: '2020-01-01' }, [O]],
    ['DELETE', `/api/money/${id}/costs/role-test-${id.slice(0, 6)}`, undefined, [O]],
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
      assert.deepEqual(Object.keys(mine.boat).sort(), ['allow', 'details', 'hours', 'id', 'kind', 'name', 'stopped']);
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
      // Nor before its departure time, whoever asks.
      const far = { date: '2099-01-02', departureTime: '10:00' };
      for(const token of [C.token, C.manager]) assert.match((await leave(token, { ...far, departed: true })).error, /^The boat can leave on 02\/01\/2099 at 10:00\./);
      assert.match((await leave(C.token, { ...far, departed: true, finished: true })).error, /^The boat can leave/);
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
  await t.test('the staff of a boat: on its card, moved and taken off', async t => {
    const M = await signUp(), two = 'crew-two-' + M.boatId, out = await signUp(), day = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);
    await q("INSERT INTO boats (id,organization_id,name) VALUES ($1,$2,'Second')", [two, M.organizationId]);
    const users = async boat => (await q("SELECT value->'staffUsers' AS u FROM app_data WHERE boat_id = $1 AND key = 'settings'", [boat]))[0]?.u || [];
    const base = b => `/api/staff/${b}`, move = (id, from, to, token = M.token, at = M.boatId) => call('PUT', `${base(at)}/people/${id}/boat`, { token, body: { from, boatId: to } });
    for(const [id, job] of [['crew-cap-1', 'captain'], ['crew-man-1', 'crew']]) assert.equal((await post(base(M.boatId) + '/people', { id, name: id, mobile: id === 'crew-cap-1' ? '7803333' : '', job, boatId: M.boatId }, M.token)).status, 200);
    assert.equal((await post('/api/staff-signin/start', { mobile: '7803333' })).next, 'code');
    const { token } = await post('/api/staff-signin/code', { mobile: '7803333', code: texts().pop().code, pin: '482913' });
    assert.ok(token);
    const cards = async () => Object.fromEntries((await get('/api/fleet', M.token)).boats.map(b => [b.id, b.crew]));
    await t.test('the card shows who is on the boat and who is away', async () => {
      await call('PUT', `${base(M.boatId)}/people/crew-man-1/days/${day}`, { token: M.token, body: { status: 'sick' } });
      const c = await cards();
      assert.deepEqual(c[M.boatId].map(p => [p.name, p.job, p.away.map(a => a.status).join()]), [['crew-cap-1', 'captain', ''], ['crew-man-1', 'crew', 'sick']]);
      assert.deepEqual(c[two], []);
      assert.deepEqual(Object.keys(c[M.boatId][0]), ['id', 'name', 'job', 'away']);
    });
    await t.test('moving takes the sign-in along, once', async () => {
      const both = await Promise.all([move('crew-cap-1', M.boatId, two), move('crew-cap-1', M.boatId, two)]);
      assert.deepEqual(both.map(x => x.status), [200, 200]);
      assert.deepEqual([(await users(M.boatId)).length, (await users(two)).length], [0, 1]);
      assert.equal((await get(base(M.boatId) + '/me', token)).status, 401);
      assert.equal((await move('crew-cap-1', M.boatId, null)).status, 409); // an old screen
      const r = await post('/api/staff-signin/pin', { mobile: '7803333', pin: '482913' });
      assert.equal(r.boatId, two);
      assert.deepEqual((await cards())[two].map(p => p.id), ['crew-cap-1']);
    });
    await t.test('taken off: still on the list, no way in until there is a boat', async () => {
      assert.equal((await move('crew-cap-1', two, null)).status, 200);
      assert.equal((await move('crew-cap-1', two, null)).status, 200);
      assert.equal((await users(two)).length, 0);
      const n = texts().length, asked = await post('/api/staff-signin/start', { mobile: '7803333' });
      assert.deepEqual([asked.status, asked.waiting, asked.hasPin], [409, true, true]);
      for(const [way, more] of [['start', { newCode: true }], ['pin', { pin: '482913' }], ['code', { code: '123456', pin: '715246' }]]) assert.equal((await post('/api/staff-signin/' + way, { mobile: '7803333', ...more })).waiting, true);
      assert.equal(texts().length, n);
      // Still one account: their tickets open with the same PIN.
      assert.equal((await post('/api/customer/start', { mobile: '7803333' })).next, 'pin');
      assert.doesNotMatch(JSON.stringify([await get(base(M.boatId), M.token), await get(base(M.boatId) + '/crew', M.token)]), /waiting"|scrypt|"pin"/);
      const p = (await get(base(M.boatId), M.token)).people.find(x => x.id === 'crew-cap-1');
      assert.deepEqual([p.boatId, p.signIn], [null, null]);
    });
    await t.test('a manager moves their own crew and takes in those without a boat', async () => {
      const s = await get(`/api/data/${M.boatId}/settings`, M.token);
      await put(`/api/data/${M.boatId}/settings`, { ...s.value, managerUsers: [{ id: 'm9', name: 'Mona', pin: '5555' }] }, M.token, s.version);
      const boss = (await post(`/api/manager-login/${M.boatId}`, { pin: '5555' })).token;
      assert.ok(boss);
      const seen = await get(base(M.boatId) + '/crew', boss);
      assert.deepEqual(seen.people.map(p => p.id).filter(x => /^crew/.test(x)).sort(), ['crew-cap-1', 'crew-man-1']);
      assert.equal(seen.boats.length, 2);
      assert.equal((await move('crew-cap-1', null, two, boss)).status, 404); // not onto somebody else's boat
      assert.equal((await move('crew-cap-1', null, M.boatId, boss)).status, 200);
      assert.equal((await move('crew-man-1', M.boatId, two, boss)).status, 200);
      assert.equal((await move('crew-man-1', two, M.boatId, boss)).status, 404); // and not back from it
      const mona = seen.people.find(p => p.name === 'Mona');
      assert.equal(mona.canMove, false);
      assert.equal((await move(mona.id, M.boatId, two)).status, 409);
    });
    await t.test('two people change places in one step', async () => {
      const add = (id, job, boatId, mobile = '') => post(base(M.boatId) + '/people', { id, name: id, mobile, job, boatId }, M.token);
      for(const x of [['swap-cap-a', 'captain', M.boatId, '7803401'], ['swap-cap-b', 'captain', two], ['swap-cap-c', 'captain', null], ['swap-off-d', 'office', two]]) assert.equal((await add(...x)).status, 200, x[0]);
      await post('/api/staff-signin/start', { mobile: '7803401' });
      const a = (await post('/api/staff-signin/code', { mobile: '7803401', code: texts().pop().code, pin: '482913' })).token;
      const swap = (id, other, from, token = M.token, at = M.boatId) => call('PUT', `${base(at)}/people/${id}/swap`, { token, body: { with: other, from } });
      const where = async () => Object.fromEntries((await q("SELECT id, boat_id FROM staff_people WHERE id LIKE 'swap-cap-%'")).map(r => [r.id.slice(-1), r.boat_id === two ? 2 : r.boat_id ? 1 : 0]));
      // With the captain of the other boat: the two switch, also when sent twice at once.
      assert.deepEqual((await Promise.all([swap('swap-cap-a', 'swap-cap-b', two), swap('swap-cap-a', 'swap-cap-b', two)])).map(r => r.status), [200, 200]);
      assert.deepEqual(await where(), { a: 2, b: 1, c: 0 });
      assert.equal((await get(base(M.boatId) + '/me', a)).status, 401);
      assert.equal((await post('/api/staff-signin/pin', { mobile: '7803401', pin: '482913' })).boatId, two);
      assert.deepEqual([(await users(two)).some(u => u.id === 'swap-cap-a'), (await users(M.boatId)).some(u => u.id === 'swap-cap-a')], [true, false]);
      // With somebody on no boat: the old one comes off and can't sign in.
      assert.equal((await swap('swap-cap-a', 'swap-cap-c', null, M.token, two)).status, 200);
      assert.deepEqual(await where(), { a: 0, b: 1, c: 2 });
      assert.equal((await users(two)).some(u => u.id === 'swap-cap-a'), false);
      // Old screens, strangers and nonsense change nothing.
      assert.equal((await swap('swap-cap-b', 'swap-cap-a', two)).status, 409);
      assert.equal((await swap('swap-cap-b', 'swap-cap-b', M.boatId)).status, 404);
      assert.equal((await swap('swap-cap-b', 'swap-cap-c', two, out.token, out.boatId)).status, 404);
      const both = await Promise.all([swap('swap-cap-b', 'swap-cap-c', two), swap('swap-cap-b', 'swap-cap-a', null)]), at = await where();
      assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
      assert.equal(Object.values(at).filter(x => x === 1).length, 1, JSON.stringify(at));
      // A manager switches with the owner's other boat, but can't just take people from it.
      const boss = (await post(`/api/manager-login/${M.boatId}`, { pin: '5555' })).token;
      await q("UPDATE staff_people SET boat_id = CASE id WHEN 'swap-cap-a' THEN $1 WHEN 'swap-cap-b' THEN $2 END WHERE id LIKE 'swap-cap-%'", [M.boatId, two]);
      const list = (await get(base(M.boatId) + '/crew?day=' + day, boss)).people;
      assert.deepEqual([list.find(p => p.id === 'swap-cap-b').swapOnly, list.find(p => p.id === 'swap-cap-c').swapOnly, list.some(p => p.id === 'swap-off-d')], [true, undefined, false]);
      assert.equal((await move('swap-cap-b', two, M.boatId, boss)).status, 404);
      assert.equal((await swap('swap-cap-a', 'swap-off-d', two, boss)).status, 404);
      assert.equal((await swap('swap-cap-a', 'swap-cap-b', two, boss)).status, 200);
      assert.deepEqual(await where(), { a: 2, b: 1, c: 0 });
      const mona = (await get(base(M.boatId) + '/crew', M.token)).people.find(p => p.name === 'Mona');
      assert.equal((await swap(mona.id, 'swap-cap-a', two)).status, 409);
      await q("DELETE FROM staff_people WHERE id LIKE 'swap-%'");
    });
    await t.test('nobody else can, and only between the owner\u2019s boats', async () => {
      assert.equal((await move('crew-man-1', two, out.boatId)).status, 400);
      assert.equal((await move('crew-man-1', two, out.boatId, out.token, out.boatId)).status, 404);
      const r = await post('/api/staff-signin/start', { mobile: '7803333' });
      assert.equal(r.next, 'pin'); // back on a boat with the PIN they had
      const me = await post('/api/staff-signin/pin', { mobile: '7803333', pin: '482913' });
      assert.equal(me.boatId, M.boatId);
      assert.equal((await get(base(M.boatId) + '/crew', me.token)).status, 403);
      assert.equal((await move('crew-man-1', two, M.boatId, me.token)).status, 403);
    });
    await t.test('waiting for a boat: the PIN stays, but not with another number', async () => {
      const look = mobile => post('/api/staff-signin/start', { mobile, look: true }), edit = (mobile, boatId) => call('PUT', `${base(M.boatId)}/people/crew-cap-1`, { token: M.token, body: { name: 'Cap', mobile, job: 'captain', boatId } });
      const row = async () => (await q("SELECT waiting, login_key FROM staff_people WHERE id = 'crew-cap-1'"))[0];
      // Off and on again in their own page, with a new name.
      assert.equal((await edit('7803333', null)).status, 200);
      assert.equal((await row()).waiting.name, 'Cap');
      assert.equal((await edit('7803333', two)).status, 200);
      assert.deepEqual([(await row()).waiting, (await users(two)).filter(u => u.id === 'crew-cap-1').map(u => u.name)], [null, ['Cap']]);
      assert.equal((await look('7803333')).next, 'pin');
      assert.equal((await post('/api/staff-signin/pin', { mobile: '7803333', pin: '482913' })).boatId, two);
      // Put on a boat twice at once.
      await move('crew-cap-1', two, null);
      assert.deepEqual((await Promise.all([move('crew-cap-1', null, two), move('crew-cap-1', null, two)])).map(x => x.status), [200, 200]);
      assert.equal((await users(two)).filter(u => u.id === 'crew-cap-1').length, 1);
      assert.equal((await look('7803333')).next, 'pin');
      // A new number while they wait: that one gets a code, and asking alone sends none.
      await move('crew-cap-1', two, null);
      assert.equal((await edit('7803334', null)).status, 200);
      assert.equal((await row()).waiting, null);
      assert.deepEqual([(await look('7803334')).waiting, (await look('7803334')).hasPin], [true, false]);
      await move('crew-cap-1', null, two);
      const n = texts().length;
      assert.equal((await look('7803334')).next, 'mobile');
      assert.equal(texts().length, n);
      assert.equal((await post('/api/staff-signin/start', { mobile: '7803334' })).next, 'code');
    });
  });

  await t.test('people of a boat sign in as customers with the PIN they have', async t => {
    const at = '/api/customer/', E = await signUp(), last = () => texts().pop().code, count = () => texts().length;
    const ready = mobile => q("UPDATE customer_codes SET sent_at = now() - interval '61 seconds' WHERE mobile = $1", [mobile]);
    const tickets = async r => (await get(at + 'tickets', r.token)).status;
    await t.test('an owner confirms the number once, then number and password', async () => {
      await q('DELETE FROM confirmed_pins WHERE mobile = $1', [E.mobile]); // signed up before a code was asked for
      await q("DELETE FROM customer_codes WHERE mobile = $1", [E.mobile]);
      const me = { mobile: E.mobile, pin: E.passkey }, n = count();
      assert.equal((await post(at + 'pin', { ...me, pin: 'wrong-one' })).status, 401);
      assert.equal(count(), n);
      const ask = await post(at + 'pin', me);
      assert.deepEqual([ask.next, ask.token, count() - n], ['confirm', undefined, 1]);
      const code = last(), bad = code === '111112' ? '111113' : '111112';
      assert.equal((await post(at + 'pin', { ...me, code: bad })).status, 400);
      assert.equal((await post(at + 'pin', { ...me, pin: 'wrong-one', code })).status, 401);
      const inside = await post(at + 'pin', { ...me, code });
      assert.deepEqual([inside.status, inside.name, await tickets(inside)], [200, 'Owner', 200]);
      const again = await post(at + 'pin', me);
      assert.deepEqual([!!again.token, count() - n], [true, 1]);
      // It opens tickets, not the boat; and the owner's own sign-in is as before.
      assert.ok([401, 403].includes((await get('/api/org/me', again.token)).status));
      assert.equal((await post('/api/org-login', { mobile: E.mobile, passkey: E.passkey })).status, 200);
    });
    await t.test('the first time a code and a PIN of their own, then that PIN', async () => {
      const F = await signUp(), who = { mobile: F.mobile }, n = (await ready(F.mobile), count()), first = await post(at + 'start', who);
      assert.deepEqual([first.next, first.boat, first.isNew, count() - n], ['code', true, false, 1]);
      const code = last();
      assert.equal((await post(at + 'code', { ...who, code: code === '111112' ? '111113' : '111112', pin: '482913' })).status, 400);
      const inside = await post(at + 'code', { ...who, code, pin: '482913' });
      assert.deepEqual([inside.name, await tickets(inside)], ['Owner', 200]);
      const again = await post(at + 'start', who);
      assert.deepEqual([again.next, again.boat, count() - n], ['pin', false, 1]);
      assert.ok((await post(at + 'pin', { ...who, pin: '482913' })).token);
      assert.ok([401, 403].includes((await get('/api/org/me', inside.token)).status));
      // The boat's own sign-in did not change, and this PIN does not open it.
      assert.equal((await post('/api/org-login', { ...who, passkey: F.passkey })).status, 200);
      assert.equal((await post('/api/org-login', { ...who, passkey: '482913' })).status, 401);
      // A manager gets a code too; so does anybody who forgot the PIN.
      await setSettings(F, s => { s.managerUsers = [{ id: 'mira-9', name: 'Mira', mobile: '7806633', pin: '5555' }]; });
      await get(`/api/staff/${F.boatId}`, F.token);
      assert.equal((await post(at + 'start', { mobile: '7806633' })).next, 'code');
      await ready(F.mobile);
      assert.equal((await post(at + 'start', { ...who, newCode: true })).next, 'code');
      // A customer may choose an easy PIN. Staff may not (see below).
      assert.equal((await post(at + 'code', { ...who, code: last(), pin: '12345' })).status, 400);
      assert.ok((await post(at + 'code', { ...who, code: last(), pin: '123456' })).token);
      assert.ok((await post(at + 'pin', { ...who, pin: '123456' })).token);
      assert.equal((await post(at + 'pin', { ...who, pin: '482913' })).status, 401);
    });
    await t.test('staff who registered with a code need no other one, until the PIN changes', async () => {
      const mobile = '7806611', base = `/api/staff/${E.boatId}/people`, me = { mobile, pin: '582913' };
      assert.equal((await post(base, { id: 'both-sides-1', name: 'Zed', mobile, job: 'crew', boatId: E.boatId }, E.token)).status, 200);
      assert.equal((await post(at + 'pin', me)).status, 409); // on the list, but no PIN yet
      await post('/api/staff-signin/start', { mobile });
      assert.ok((await post('/api/staff-signin/code', { ...me, code: last() })).token);
      const n = count(), r = await post(at + 'pin', me);
      assert.equal((await post(at + 'start', { mobile })).next, 'pin');
      assert.deepEqual([r.name, await tickets(r), count() - n], ['Zed', 200, 0]);
      const { pin } = await post(`${base}/both-sides-1/pin`, {}, E.token); // the owner knows this one
      assert.equal((await post(at + 'pin', me)).status, 401);
      assert.equal((await post(at + 'pin', { mobile, pin })).next, 'confirm');
      await q("UPDATE staff_people SET left_at = now() WHERE id = 'both-sides-1'");
      assert.equal((await post(at + 'pin', { mobile, pin })).status, 409);
    });
    await t.test('a manager too, and nobody gets in by typing a customer\u2019s number', async () => {
      const mobile = '7806622';
      await post(at + 'start', { mobile });
      assert.equal((await post(at + 'code', { mobile, code: last(), pin: '482913', name: 'Sana' })).status, 200);
      await setSettings(E, s => { s.managerUsers = [{ id: 'mona-9', name: 'Mona', mobile, pin: '5555', phone: true }]; });
      await get(`/api/staff/${E.boatId}`, E.token);
      await ready(mobile);
      const r = await post(at + 'pin', { mobile, pin: '5555' });
      assert.deepEqual([r.next, r.token], ['confirm', undefined]);
      assert.equal((await post(at + 'pin', { mobile, pin: '482913' })).name, ''); // nobody asked, and no ticket yet
      assert.equal((await post(at + 'pin', { mobile, pin: '5555', code: last() })).name, 'Mona');
      assert.ok((await post(at + 'pin', { mobile, pin: '5555' })).token);
      assert.ok((await post(at + 'pin', { mobile, pin: '482913' })).token); // the PIN they chose goes on working
    });
    await t.test('one number makes one account', async () => {
      const F = await signUp(), G = await signUp(), rows = async m => (await q('SELECT 1 FROM customers WHERE mobile = $1', [m])).length;
      const customer = async (mobile, pin = '482913') => { await post(at + 'start', { mobile }); assert.equal((await post(at + 'code', { mobile, code: last(), pin, name: 'Sana' })).status, 200); };
      const up = (mobile, passkey) => newCompany({ boatName: 'One ' + mobile + passkey, ownerName: 'Ann', mobile, passkey });
      const add = (o, id, mobile) => post(`/api/staff/${o.boatId}/people`, { id, name: 'Kay', mobile, job: 'crew', boatId: o.boatId }, o.token);
      const register = async (mobile, boatId) => { const s = await post('/api/staff-signin/start', { mobile, boatId }); return s.status === 200 ? post('/api/staff-signin/code', { mobile, boatId, code: last(), pin: '715246' }) : s; };
      // An owner can't sign up again as an owner or staff.
      const n = count();
      for(const m of [F.mobile, '+960 ' + F.mobile.slice(0, 3) + ' ' + F.mobile.slice(3)]) assert.equal((await up(m, 'secret1')).status, 409, m);
      assert.equal((await add(F, 'one-own-1', F.mobile)).status, 200); // on the list is fine, a sign-in is not
      assert.equal((await register(F.mobile, F.boatId)).status, 409);
      assert.equal((await post(`/api/staff/${F.boatId}/people/one-own-1/pin`, {}, F.token)).status, 409);
      assert.equal(count(), n);
      // Staff of one boat: not at another owner's, not as owner or manager there.
      await add(F, 'one-kay-1', '7806701'); await add(G, 'one-kay-2', '7806701');
      assert.equal((await register('7806701', F.boatId)).status, 200);
      assert.equal((await register('7806701', G.boatId)).status, 409);
      assert.equal((await post(`/api/staff/${G.boatId}/people/one-kay-2/pin`, {}, G.token)).status, 409);
      assert.equal((await up('7806701', 'secret1')).status, 409);
      const boss = (o, mobile) => setSettings(o, s => { s.managerUsers = [{ id: 'one-boss', name: 'Bo', mobile, pin: '6666' }]; });
      assert.equal((await boss(G, '780 6701')).status, 400);
      assert.equal((await boss(G, '7806702')).status, 200);
      assert.equal((await setSettings(G, s => { s.note = 'x'; })).status, 200); // saving again is no new account
      assert.equal((await boss(F, '7806702')).status, 400);
      assert.equal((await up('7806702', 'secret1')).status, 409);
      // Once off the first list, the number is free.
      await q("UPDATE staff_people SET left_at = now() WHERE id = 'one-kay-1'");
      assert.equal((await register('7806701', G.boatId)).status, 200);
      // A customer who starts working on a boat keeps one account, with the new PIN.
      await customer('7806703'); await add(F, 'one-may-1', '7806703');
      assert.equal((await post(`/api/staff/${F.boatId}/people/one-may-1/pin`, {}, F.token)).status, 409);
      assert.equal((await register('7806703', F.boatId)).status, 200);
      assert.equal(await rows('7806703'), 0);
      assert.equal((await post(at + 'pin', { mobile: '7806703', pin: '482913' })).status, 401);
      assert.ok((await post(at + 'pin', { mobile: '7806703', pin: '715246' })).token);
      // A customer who signs up a boat proves it with the PIN they have.
      await customer('7806704');
      await q("UPDATE customer_codes SET sent_at = now() - interval '2 minutes' WHERE mobile = '7806704'");
      const no = await up('7806704', '999991');
      assert.deepEqual([no.status, /same PIN/.test(no.error), await rows('7806704')], [409, true, 1]);
      assert.equal((await up('7806704', '482913')).status, 200);
      assert.equal(await rows('7806704'), 1);
      assert.equal((await post(at + 'start', { mobile: '7806704' })).next, 'pin');
      assert.ok((await post(at + 'pin', { mobile: '7806704', pin: '482913' })).token);
      // A person whose number is changed to one that signs in already.
      assert.equal((await call('PUT', `/api/staff/${G.boatId}/people/one-kay-2`, { token: G.token, body: { name: 'Kay', mobile: '7806703', job: 'crew', boatId: G.boatId } })).status, 409);
    });
  });
  await t.test('staff sign in with their own mobile number', async t => {
    const E = await signUp(), at = '/api/staff-signin/';
    const second = 'second-' + E.boatId;
    await q("INSERT INTO boats (id,organization_id,name) VALUES ($1,$2,'Second')", [second, E.organizationId]);
    const base = `/api/staff/${E.boatId}`, me = { mobile: '780 1111', boatId: E.boatId };
    const add = (id, over) => post(base + '/people', { id, name: 'Zed', mobile: '7801111', job: 'crew', boatId: E.boatId, ...over }, E.token);
    const later = id => q("UPDATE staff_codes SET sent_at = now() - interval '61 seconds' WHERE person_id = $1", [id]);
    const users = async boat => (await q("SELECT value->'staffUsers' AS u FROM app_data WHERE boat_id = $1 AND key = 'settings'", [boat]))[0]?.u || [];
    let token;
    await t.test('the first time a code goes to the number, and works once', async () => {
      assert.equal((await post(at + 'start', me)).status, 404);
      assert.equal((await add('phone-zed-1')).status, 200);
      assert.equal((await add('phone-zed-2')).status, 409);
      const n = texts().length, both = await Promise.all([post(at + 'start', me), post(at + 'start', me)]);
      assert.deepEqual([both.map(x => x.next), texts().length - n], [['code', 'code'], 1]);
      const sent = texts().pop();
      assert.deepEqual([sent.url, sent.key, sent.phone_number], ['https://otp.msgowl.com/send', 'AccessKey owl-key', '9607801111']);
      assert.equal(JSON.stringify(both).includes(sent.code), false);
      assert.equal(JSON.stringify(await q('SELECT * FROM staff_codes')).includes(sent.code), false);
      const wrong = sent.code === '111112' ? '111113' : '111112';
      assert.equal((await post(at + 'pin', { ...me, pin: '482913' })).status, 409);
      assert.equal((await post(at + 'code', { ...me, code: wrong, pin: '482913' })).status, 400);
      assert.equal((await post(at + 'code', { ...me, code: sent.code, pin: '123456' })).status, 400);
      const tries = await Promise.all([1, 2].map(() => post(at + 'code', { ...me, code: sent.code, pin: '482913' })));
      assert.deepEqual(tries.map(x => x.status).sort(), [200, 400]);
      const r = tries.find(x => x.status === 200); token = r.token;
      assert.deepEqual([r.name, r.boatId], ['Zed', E.boatId]);
      const mine = await get(base + '/me', token);
      assert.deepEqual([mine.person.id, mine.person.job], ['phone-zed-1', 'crew']);
      assert.equal((await get(base, token)).status, 403);
      assert.equal((await get(base, E.token)).people.filter(p => p.name === 'Zed').length, 1);
    });
    await t.test('after that number and PIN, never the PIN alone', async () => {
      const n = texts().length;
      assert.equal((await post(at + 'start', me)).next, 'pin');
      assert.equal(texts().length, n);
      assert.equal((await post(at + 'pin', { ...me, pin: '000001' })).status, 401);
      assert.equal((await post(at + 'pin', { mobile: '+960 7801111', pin: '482913' })).boatId, E.boatId); // without the link
      assert.equal((await post('/api/staff-login/' + E.boatId, { pin: '482913' })).status, 401);
      assert.equal(JSON.stringify(await users(E.boatId)).includes('482913'), false);
      assert.equal(/"pin"/.test(JSON.stringify((await get(E.data + 'settings', E.token)).value.staffUsers)), false);
      await setSettings(E, s => { s.bankAccountName = 'x'; }); // an owner's save keeps it working
      assert.equal((await post(at + 'pin', { ...me, pin: '482913' })).status, 200);
      assert.equal((await get(base + '/me', token)).status, 200);
    });
    await t.test('five tries a code, and a new PIN signs other phones out', async () => {
      await later('phone-zed-1');
      assert.equal((await post(at + 'start', { ...me, newCode: true })).next, 'code');
      const { code } = texts().pop(), wrong = code === '111112' ? '111113' : '111112';
      const all = await Promise.all([1, 2, 3, 4, 5].map(() => post(at + 'code', { ...me, code: wrong, pin: '593024' })));
      assert.ok(all.every(x => x.status === 400));
      assert.equal((await post(at + 'code', { ...me, code, pin: '593024' })).status, 400);
      await later('phone-zed-1');
      await post(at + 'start', { ...me, newCode: true });
      const r = await post(at + 'code', { ...me, code: texts().pop().code, pin: '593024' });
      assert.equal(r.status, 200);
      assert.equal((await get(base + '/me', token)).status, 401);
      token = r.token;
      // A minute between two codes, and after five in an hour an hour's rest.
      const ask = () => post(at + 'start', { ...me, newCode: true }), n = texts().length;
      assert.equal((await ask()).early, undefined); // the last code is used up, so there is nothing to wait for
      const soon = await ask();
      assert.ok(soon.early && soon.waitSeconds > 50 && soon.waitSeconds <= 60);
      await later('phone-zed-1'); assert.equal((await ask()).waitSeconds, 60);
      await later('phone-zed-1');
      const stop = await ask();
      assert.deepEqual([stop.status, stop.error, texts().length - n], [429, 'You asked for too many codes. Try again after 1 hour.', 2]);
      await q("UPDATE staff_codes SET sent_at = now() - interval '61 minutes', first_at = now() - interval '70 minutes' WHERE person_id = 'phone-zed-1'");
      assert.equal((await ask()).next, 'code');
      await q("DELETE FROM staff_codes WHERE person_id = 'phone-zed-1'");
    });
    await t.test('on another boat they come in there, also with the old link', async () => {
      const edit = over => call('PUT', base + '/people/phone-zed-1', { token: E.token, body: { name: 'Zed', mobile: '7801111', job: 'captain', boatId: second, ...over } });
      assert.equal((await edit()).status, 200);
      assert.equal((await get(base + '/me', token)).status, 401);
      assert.deepEqual([(await users(E.boatId)).length, (await users(second)).length], [0, 1]);
      const r = await post(at + 'pin', { ...me, pin: '593024' });
      assert.deepEqual([r.status, r.boatId], [200, second]);
      assert.equal((await get(`/api/staff/${second}/me`, r.token)).person.job, 'captain');
      assert.equal((await get(base + '/me', r.token)).status, 403);
      // Another number: the old phone is out, the new one gets a code.
      assert.equal((await edit({ mobile: '7802222' })).status, 200);
      assert.equal((await get(`/api/staff/${second}/me`, r.token)).status, 401);
      assert.equal((await post(at + 'start', me)).status, 404);
      assert.equal((await post(at + 'pin', { mobile: '7802222', pin: '593024' })).status, 409);
      await post(at + 'start', { mobile: '7802222' });
      assert.equal(texts().pop().phone_number, '9607802222');
      const now = await post(at + 'code', { mobile: '7802222', code: texts().pop().code, pin: '604135' });
      assert.equal(now.boatId, second);
      // Off the list: out, and no way back in.
      assert.equal((await call('DELETE', base + '/people/phone-zed-1', { token: E.token })).status, 200);
      assert.equal((await get(`/api/staff/${second}/me`, now.token)).status, 401);
      assert.equal((await post(at + 'pin', { mobile: '7802222', pin: '604135' })).status, 404);
    });
    await t.test('people who had a PIN from the owner keep it, or change to their number', async () => {
      await setSettings(E, s => { s.staffUsers = [{ id: 'old1', name: 'Old', mobile: '7803399', pin: '4321' }]; s.managerUsers = [{ id: 'boss1', name: 'Mo', mobile: '7804444', pin: '5555' }]; });
      assert.equal((await post('/api/staff-login/' + E.boatId, { pin: '4321' })).status, 200);
      assert.equal((await post(at + 'start', { mobile: '7804444', boatId: E.boatId })).status, 404);
      assert.equal((await post(at + 'start', { mobile: '7803399', boatId: E.boatId })).next, 'code');
      assert.equal((await post(at + 'code', { mobile: '7803399', boatId: E.boatId, code: texts().pop().code, pin: '715246' })).status, 200);
      assert.deepEqual((await users(E.boatId)).map(u => [u.id, u.name, u.phone]), [['old1', 'Old', true]]);
    });
    await t.test('a message that fails can be asked for again; without Pro nobody is refused, a stopped account is', async () => {
      await add('phone-fail', { name: 'Fail', mobile: '7800000' });
      const f = { mobile: '7800000', boatId: E.boatId };
      assert.deepEqual([(await post(at + 'start', f)).status, (await post(at + 'start', f)).status], [502, 502]);
      assert.equal((await post(at + 'start', f)).reason, 'code: 422, message: 422');
      await call('PUT', base + '/people/phone-fail', { token: E.token, body: { name: 'Fail', mobile: '7805555', job: 'crew', boatId: E.boatId } });
      await setSettings(E, s => { s.staffUsers.push({ id: 'old2', name: 'Two', pin: '8765' }); });
      await q('UPDATE organizations SET is_pro = false, plan_limits_enabled = true WHERE id = $1', [E.organizationId]);
      const g = { mobile: '7805555', boatId: E.boatId };
      await post(at + 'start', g);
      assert.equal((await post(at + 'code', { ...g, code: texts().pop().code, pin: '715246' })).status, 200);
      await q("UPDATE organizations SET status = 'suspended' WHERE id = $1", [E.organizationId]);
      assert.equal((await post(at + 'start', g)).status, 403);
    });
  });
  await t.test('staff', async t => {
    const month = new Date(Date.now() + 5 * 36e5).toISOString().slice(0, 7); // the pages show this month
    const C = await crew(await signUp()), base = `/api/staff/${C.boatId}`;
    assert.equal((await call('PUT', base + '/parts', { token: C.token, body: { pay: true }, ip: 'parts' })).status, 200); // off for a new company
    const list = async (token = C.token, more = '') => get(base + more, token);
    const byName = async (name, token) => (await list(token)).people.find(p => p.name === name);
    await t.test('people with a sign-in are on the list by themselves, once', async () => {
      await Promise.all([list(), list(), list()]);
      const { people } = await list();
      assert.deepEqual(people.map(p => [p.name, p.signIn, p.job]).sort(), [['Ali', 'staff', 'crew'], ['Bee', 'staff', 'crew'], ['Mona', 'manager', 'office']]);
    });
    await t.test('somebody added first gets the sign-in made later', async () => {
      await call('POST', base + '/people', { token: C.token, body: { id: 'person-cy', name: 'Cy', mobile: '7770009', job: 'captain', boatId: C.boatId } });
      await setSettings(C, s => { s.staffUsers.push({ id: 's3', name: 'Cy H', mobile: '777 0009', pin: '3333' }); });
      const cy = (await list()).people.filter(p => /Cy/.test(p.name));
      assert.deepEqual([cy.length, cy[0].id, cy[0].signIn, cy[0].job], [1, 'person-cy', 'staff', 'captain']);
      C.cy = (await post('/api/staff-login/' + C.boatId, { pin: '3333' })).token;
    });
    await t.test('only the owner sees pay; a manager changes staff but not managers', async () => {
      const ali = await byName('Ali'), mona = await byName('Mona');
      assert.equal((await call('PUT', `${base}/people/${ali.id}/pay`, { token: C.token, body: { type: 'monthly', basic: 9000, local: true } })).status, 200);
      assert.equal((await byName('Ali')).pay.basic, 9000);
      assert.equal(/9000|"pay"/.test(JSON.stringify(await list(C.manager))), false);
      assert.equal((await call('PUT', `${base}/people/${mona.id}/days/${month}-01`, { token: C.manager, body: { status: 'work' } })).status, 404);
      assert.equal((await call('PUT', `${base}/people/${ali.id}/days/${month}-01`, { token: C.manager, body: { status: 'absent' } })).status, 200);
      assert.equal((await call('PUT', `${base}/people/${ali.id}`, { token: A.token, body: { name: 'Z', job: 'crew' } })).status, 403);
      assert.equal((await call('PUT', `/api/staff/${A.boatId}/people/${ali.id}`, { token: A.token, body: { name: 'Z', job: 'crew' } })).status, 404);
    });
    await t.test('leave: asked by one, decided by another', async () => {
      const ask = { id: 'leave-ali-1', kind: 'annual', from: `${month}-10`, to: `${month}-12` }, ali = await byName('Ali');
      assert.equal((await post(base + '/leave', ask, C.staff)).status, 200);
      assert.equal((await post(base + '/leave', { ...ask, id: 'leave-bee-1', personId: ali.id }, C.cy)).status, 403);
      assert.equal((await post(`${base}/leave/leave-ali-1/decide`, { approve: true }, C.staff)).status, 403);
      assert.equal((await list(C.manager)).leave.find(l => l.id === 'leave-ali-1').status, 'waiting');
      assert.equal((await post(`${base}/leave/leave-ali-1/decide`, { approve: true }, C.manager)).status, 200);
      assert.equal((await call('DELETE', `${base}/leave/leave-ali-1`, { token: C.staff })).status, 403);
      const mine = await get(base + '/me', C.staff);
      assert.deepEqual([mine.person.name, mine.leave[0].status, mine.days[0].status], ['Ali', 'approved', 'absent']);
      await post(base + '/leave', { ...ask, id: 'leave-mona-1' }, C.manager);
      assert.equal((await post(`${base}/leave/leave-mona-1/decide`, { approve: true }, C.manager)).status, 404); // not their own
    });
    await t.test('a paid salary stays as it was; the owner and the manager see it, staff do not', async () => {
      const ali = await byName('Ali'), pay = `${base}/pay/${month}`;
      const of = async () => (await get(pay, C.token)).people.find(p => p.id === ali.id);
      assert.deepEqual([(await of()).slip.absence, (await of()).slip.net], [300, 9000 - 300]); // ticked as Maldivian before; no pension is taken off now
      assert.equal((await get(base + '/me', C.staff)).slips.length, 0);
      await call('PUT', `${pay}/${ali.id}`, { token: C.token, body: { advance: 1000, paid: true } });
      assert.equal((await call('PUT', `${pay}/${ali.id}`, { token: C.token, body: { advance: 0 } })).status, 409);
      await call('PUT', `${base}/people/${ali.id}/pay`, { token: C.token, body: { type: 'monthly', basic: 1 } });
      assert.equal((await of()).slip.net, 7700);
      for(const token of [C.staff, C.cy]){
        assert.doesNotMatch(JSON.stringify(await get(base + '/me', token)), /:7700\b|basic|"net"/);
        assert.equal((await get(pay, token)).status, 403);
      }
      const seen = (await get(pay, C.manager)).people, all = (await get(base, C.manager)).people;
      assert.equal(seen.find(p => p.id === ali.id).slip.net, 7700);
      assert.ok(seen.every(p => all.some(x => x.id === p.id)));
      assert.equal((await call('PUT', `${pay}/${ali.id}`, { token: C.manager, body: { paid: false } })).status, 403);
      const m = await get(`/api/money/${C.boatId}/${month}`, C.token);
      assert.deepEqual([m.total.pay, m.total.profit], [8700, -8700]);
    });
    await t.test('crew papers: photo scrambled, warning before they end', async () => {
      const cy = await byName('Cy'), photo = 'data:image/png;base64,iVBORw0KGgo=', soon = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
      assert.equal((await post(`${base}/people/${cy.id}/papers`, { id: 'paper-cy-1', type: 'licence', ends: soon, photo }, C.manager)).status, 200);
      assert.equal((await q("SELECT photo FROM staff_papers WHERE id = 'paper-cy-1'"))[0].photo.includes('iVBOR'), false);
      assert.equal((await get(`${base}/papers/paper-cy-1/photo`, C.token)).photo, photo);
      assert.equal((await get(`${base}/papers/paper-cy-1/photo`, C.staff)).status, 403);
      assert.equal((await get(`/api/staff/${A.boatId}/papers/paper-cy-1/photo`, A.token)).status, 404);
      assert.deepEqual((await byName('Cy')).papers.map(p => [p.type, p.due, p.hasPhoto]), [['licence', true, true]]);
    });
    await t.test('removing somebody ends their sign-in for good', async () => {
      const cy = await byName('Cy');
      assert.equal((await call('DELETE', `${base}/people/${cy.id}`, { token: C.token })).status, 200);
      assert.equal((await get(C.data + 'trips', C.cy)).status, 401);
      assert.equal((await post('/api/staff-login/' + C.boatId, { pin: '3333' })).status, 401);
      assert.equal(await byName('Cy'), undefined);
      assert.deepEqual((await get(C.data + 'settings', C.token)).value.staffUsers.map(u => u.name), ['Ali', 'Bee']);
      assert.equal((await get(C.data + 'trips', C.staff)).status, 200);
    });
  });

  await t.test('booking', async t => {
    // Today's trips leave about now, whenever the tests run: an hour later they would be closed.
    const [H1, H2] = [10, 5].map((n, i) => { const x = new Date(Date.now() + 5 * 3600000), late = x.getUTCHours() * 60 + x.getUTCMinutes(), m = Math.max(i, late - n); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; });
    const day = n => new Date(Date.now() + 5 * 3600000 + n * 864e5).toISOString().slice(0, 10), today = day(0), tomorrow = day(1);
    const S1 = await crew(await signUp({ ownerType: 'speedboat', bankAccountName: 'Kandu', bankAccountNumber: '7730000111' })), base = `/api/speed/${S1.boatId}`, pub = '/api/public/speed';
    const send = (method, p, body, token = S1.token) => call(method, base + p, { token, body });
    const seats = { port: { rows: 2, cols: 2 }, star: { rows: 2, cols: 1 }, off: [] };
    const route = { stops: ['Malé', 'Maafushi', 'Gulhi'], fares: { '0-1': { local: 100, usd: 20 }, '1-2': { local: 50, usd: 8 }, '0-2': { local: 130, usd: 25 } }, childPct: 50 };
    let n = 0;
    const booking = (people, more = {}) => ({ id: `booking-${++n}-xx`, from: 0, to: 2, name: 'Ali', mobile: '7771234', people: people.map(s => ({ name: 'P' + s, seat: String(s) })), ...more });
    const trips = async (d = tomorrow, token) => (await send('GET', `?day=${d}`, undefined, token)).trips;
    const open = async id => send('GET', `/trips/${id}`);
    let T1, T2;
    // S1.staff (Ali) works in the ticket office; Bee is crew.
    const bee = (await post('/api/staff-login/' + S1.boatId, { pin: '2222' })).token;
    const setJob = async (name, job) => {
      const p = (await get(`/api/staff/${S1.boatId}`, S1.token)).people.find(x => x.name === name);
      assert.equal((await call('PUT', `/api/staff/${S1.boatId}/people/${p.id}`, { token: S1.token, body: { name, mobile: p.mobile, job, boatId: p.boatId } })).status, 200);
    };
    await setJob('Ali', 'office');
    await t.test('seats: only the owner, never more than registered', async () => {
      assert.equal((await send('PUT', '/seats', seats)).status, 400);
      await call('PUT', `/api/fleet/${S1.boatId}/details`, { token: S1.token, body: { passengers: 6 } });
      for(const token of [S1.manager, S1.staff]) assert.equal((await send('PUT', '/seats', seats, token)).status, 403);
      assert.equal((await send('PUT', '/seats', seats)).seats, 6);
      assert.equal((await send('PUT', '/seats', { ...seats, star: { rows: 3, cols: 1 } })).status, 400);
      assert.equal((await call('PUT', `/api/fleet/${S1.boatId}/details`, { token: S1.token, body: { passengers: 5 } })).status, 400);
      assert.equal((await call('PUT', `/api/speed/${A.boatId}/seats`, { token: A.token, body: seats })).status, 400); // a cargo boat
    });
    await t.test('a schedule makes trips, once, on its days', async () => {
      assert.equal((await send('PUT', '/routes/route-one', route, S1.manager)).status, 403);
      assert.equal((await send('PUT', '/routes/route-one', route)).status, 200);
      const plan = { boatId: S1.boatId, routeId: 'route-one', days: [0, 1, 2, 3, 4, 5, 6], leaves: H1, from: today };
      assert.equal((await send('PUT', '/schedules/plan-one-x', plan, S1.staff)).status, 403);
      assert.equal((await send('PUT', '/schedules/plan-one-x', plan, S1.manager)).status, 200);
      assert.equal((await send('PUT', '/schedules/plan-two-x', plan)).status, 400); // same boat, same time
      assert.equal((await send('PUT', '/schedules/plan-two-x', { ...plan, leaves: H2, back: true })).status, 200);
      const list = await trips();
      assert.deepEqual(list.map(x => [x.leaves, x.stops[0], x.left]), [[H1, 'Malé', 6], [H2, 'Gulhi', 6]]);
      [T1, T2] = list;
      assert.equal((await q('SELECT count(*)::int n FROM speed_trips'))[0].n, 62);
    });
    await t.test('the same seat is never sold twice, even at the same moment', async () => {
      const all = await Promise.all(Array.from({ length: 8 }, () => send('POST', `/trips/${T1.id}/bookings`, booking([1, 2], { method: 'cash' }))));
      assert.deepEqual(all.map(r => r.status).sort(), [200, 409, 409, 409, 409, 409, 409, 409]);
      assert.equal((await q("SELECT count(*)::int n FROM speed_passengers p JOIN speed_bookings b ON b.id = p.booking_id WHERE b.trip_id = $1", [T1.id]))[0].n, 2);
      // Groups that want each other's seats in another order.
      const mixed = await Promise.all([[3, 4], [4, 3], [4, 5], [5, 3]].map(s => send('POST', `/trips/${T1.id}/bookings`, booking(s))));
      assert.ok(mixed.every(r => [200, 409].includes(r.status)) && mixed.some(r => r.status === 200));
      assert.equal((await q('SELECT count(*)::int n FROM (SELECT seat, leg FROM speed_seats WHERE trip_id = $1 GROUP BY seat, leg HAVING count(*) > 1) x', [T1.id]))[0].n, 0);
    });
    await t.test('only the owner, managers, captains and the ticket office book for customers', async () => {
      const sell = token => send('POST', `/trips/${T2.id}/bookings`, booking([6], { method: 'cash' }), token);
      const id = (await open(T1.id)).bookings[0].id;
      assert.equal((await sell(bee)).status, 403);
      for(const [method, p, body] of [['POST', 'pay', { method: 'cash' }], ['GET', 'slip'], ['POST', 'cancel', {}], ['POST', 'move', { tripId: T1.id, seats: ['5'] }]]) assert.equal((await send(method, `/bookings/${id}/${p}`, body, bee)).status, 403, p);
      assert.deepEqual([(await send('GET', '', undefined, bee)).canSell, (await send('GET', `/trips/${T2.id}`, undefined, bee)).canSell, (await send('GET', '', undefined, S1.staff)).canSell], [false, false, true]);
      const cancel = async (r, token) => { assert.equal(r.status, 200); const b = (await open(T2.id)).bookings.find(x => x.code === r.code); await send('POST', `/bookings/${b.id}/cancel`, { refund: b.total }); await send('POST', `/bookings/${b.id}/refunded`); };
      for(const token of [S1.token, S1.manager, S1.staff]) await cancel(await sell(token));
      await setJob('Bee', 'captain');
      await cancel(await sell(bee));
      await setJob('Bee', 'crew');
      assert.equal((await sell(bee)).status, 403);
    });
    await t.test('the owner turns things on and off for one person', async () => {
      const who = (await get(`/api/staff/${S1.boatId}`, S1.token)).people.find(x => x.name === 'Bee'), path = `/api/staff/${S1.boatId}/people/${who.id}`;
      assert.deepEqual(who.allow, { sell: false, board: false, early: false, sail: false, cargo: true, accept: false, pay: true, fuel: true, hire: false });
      const allow = (body, token = S1.token) => call('PUT', path + '/allow', { token, body });
      for(const token of [S1.manager, S1.staff, bee]) assert.equal((await allow({ sell: true }, token)).status, 403);
      // A manager decides who boards and who accepts customers' cargo.
      const boards = async token => (await get(`/api/staff/${S1.boatId}`, token)).people.find(x => x.id === who.id).allow;
      assert.deepEqual(await boards(S1.manager), { board: false, accept: false, cargo: true });
      assert.equal((await allow({ board: true }, S1.manager)).status, 200);
      assert.deepEqual([await boards(S1.manager), (await boards(S1.token)).board], [{ board: true, accept: false, cargo: true }, true]);
      assert.equal((await allow({ board: false, sell: true }, S1.manager)).status, 403);
      for(const token of [S1.staff, bee]) assert.equal((await allow({ board: true }, token)).status, 403);
      assert.equal((await allow({ board: false }, S1.manager)).status, 200);
      for(const bad of [{}, { sell: 'x' }, { owner: true }]) assert.equal((await allow(bad)).status, 400);
      const other = await signUp({}); assert.equal((await call('PUT', `/api/staff/${other.boatId}/people/${who.id}/allow`, { token: other.token, body: { sell: true } })).status, 404);
      const sell = () => send('POST', `/trips/${T2.id}/bookings`, booking([6], { method: 'cash' }), bee);
      assert.equal((await allow({ sell: true })).status, 200);
      const sold = await sell(); assert.equal(sold.status, 200);
      assert.equal((await allow({ sell: false })).status, 200);
      assert.equal((await sell()).status, 403);
      const b = (await open(T2.id)).bookings.find(x => x.code === sold.code), parcel = { id: 'parcel-allow-1', from: 0, to: 2, sender: 'A', senderMobile: '7771111', receiver: 'B', receiverMobile: '7772222', what: 'Fish', price: 40 };
      // Parcels are off until the owner turns them on for the boat.
      assert.deepEqual([(await open(T2.id)).takesParcels, (await get(base, S1.token)).boats[0].parcels, (await send('POST', `/trips/${T2.id}/parcels`, parcel, bee)).status], [false, false, 400]);
      for(const on of [undefined, 'yes', 1]) assert.equal((await send('PUT', '/parcels', { on })).status, 400);
      for(const token of [S1.manager, S1.staff, bee]) assert.equal((await send('PUT', '/parcels', { on: true }, token)).status, 403);
      assert.notEqual((await call('PUT', base + '/parcels', { token: other.token, body: { on: true } })).status, 200);
      assert.equal((await send('PUT', '/parcels', { on: true })).status, 200);
      assert.deepEqual([(await open(T2.id)).takesParcels, (await get(base, S1.token)).boats[0].parcels], [true, true]);
      assert.equal((await send('POST', `/trips/${T2.id}/parcels`, parcel, bee)).status, 200);
      // Off again: nothing new, but a parcel already on board stays and can be delivered.
      await send('PUT', '/parcels', { on: false });
      assert.equal((await send('POST', `/trips/${T2.id}/parcels`, { ...parcel, id: 'parcel-allow-3' }, bee)).status, 400);
      assert.equal((await open(T2.id)).parcels.length, 1);
      assert.equal((await send('POST', '/parcels/parcel-allow-1', { status: 'waiting' }, bee)).status, 200);
      await send('PUT', '/parcels', { on: true });
      await allow({ pay: false });
      assert.equal((await send('POST', '/parcels/parcel-allow-1', { method: 'cash' }, bee)).status, 403);
      assert.equal((await send('POST', '/parcels/parcel-allow-1', { status: 'loaded' }, bee)).status, 200);
      assert.equal((await send('POST', `/trips/${T2.id}/parcels`, { ...parcel, id: 'parcel-allow-2', method: 'cash' }, bee)).status, 403);
      await allow({ board: false, sail: false, cargo: false, fuel: false });
      const seen = await send('GET', `/trips/${T2.id}`, undefined, bee);
      assert.deepEqual([seen.bookings, seen.parcels, seen.can.board], [[], [], false]);
      for(const [m, p, body] of [['POST', `/trips/${T2.id}/next`, { step: 0 }], ['POST', `/trips/${T2.id}/scan`, { code: b.code }], ['POST', `/bookings/${b.id}/board`, {}], ['GET', '/find?q=Ali'], ['POST', '/parcels/parcel-allow-1', { status: 'arrived' }], ['POST', `/trips/${T2.id}/parcels`, { ...parcel, id: 'parcel-allow-3' }]]) assert.equal((await send(m, p, body, bee)).status, 403, p);
      const entry = (kind, data) => post(`/api/fleet/${S1.boatId}/entries`, { id: 'allow-' + kind + '-1', kind, data }, bee);
      assert.equal((await entry('fuel', { litres: 10, total: 166 })).status, 403);
      assert.equal((await entry('fault', { what: 'Pump' })).status, 200);
      assert.equal((await get(`/api/fleet/${S1.boatId}`, bee)).boat.allow.fuel, false);
      assert.equal((await get(`/api/data/${S1.boatId}/shipments`, bee)).value.length, 0);
      assert.equal((await call('PUT', `/api/data/${S1.boatId}/shipments`, { token: bee, body: { value: [] } })).status, 403);
      await allow({ board: true, sail: true, cargo: true, pay: true, fuel: true });
      await call('DELETE', base + '/parcels/parcel-allow-1', { token: S1.token });
      await send('POST', `/bookings/${b.id}/cancel`, { refund: b.total }); await send('POST', `/bookings/${b.id}/refunded`);
      await call('POST', `/api/fleet/${S1.boatId}/entries/allow-fault-1/close`, { token: S1.token, body: {} });
    });
    await t.test('payment for cargo stays as it was for somebody who may not take it', async () => {
      const F = await crew(await signUp({})), data = `/api/data/${F.boatId}/shipments`, one = { id: 'CF-PAY', name: 'A', status: 'loaded', items: [{ name: 'x', qty: 1, price: 5 }], total: 5, invoiceId: 'INV-1', paid: false };
      const save = async (token, value) => call('PUT', data, { token, body: { value, version: (await get(data, F.token)).version } });
      assert.equal((await save(F.token, [one])).status, 200);
      const who = (await get(`/api/staff/${F.boatId}`, F.token)).people.find(x => x.name === 'Ali');
      await call('PUT', `/api/staff/${F.boatId}/people/${who.id}/allow`, { token: F.token, body: { pay: false } });
      const paid = { ...one, status: 'in_transit', paid: true, paymentMethod: 'cash' };
      assert.equal((await save(F.staff, [paid])).status, 200);
      let [now] = (await get(data, F.token)).value; assert.deepEqual([now.paid, now.status], [false, 'in_transit']);
      await call('PUT', `/api/staff/${F.boatId}/people/${who.id}/allow`, { token: F.token, body: { pay: true } });
      await save(F.staff, [paid]); [now] = (await get(data, F.token)).value; assert.equal(now.paid, true);
    });
    await t.test('the owner sets the days of leave; asking for more is refused', async () => {
      const F = await crew(await signUp({})), base = `/api/staff/${F.boatId}`, ali = async () => (await get(base, F.token)).people.find(x => x.name === 'Ali');
      const year = (await get(base, F.token)).today.slice(0, 4), left = x => x.leaveLeft.map(k => k.days - k.used), p = await ali();
      const ask = (id, from, to, kind = 'annual', token = F.staff, more) => post(base + '/leave', { id, kind, from: `${year}-${from}`, to: `${year}-${to}`, ...more }, token);
      assert.deepEqual(left(p), [30, 15, 10]);
      assert.deepEqual(left(await get(base + '/me', F.staff)), [30, 15, 10]);
      const set = { annual: 10, sick: 15, family: 3, overtime: 1.25, holiday: 1.5 };
      assert.equal((await call('PUT', base + '/rules', { token: F.token, body: { ...set, annual: '' } })).status, 400);
      assert.equal((await call('PUT', base + '/rules', { token: F.token, body: set })).status, 200);
      assert.deepEqual((await get(base, F.token)).rules, set);
      const one = 'lv-one-' + F.boatId, two = 'lv-two-' + F.boatId;
      assert.equal((await ask(one, '03-01', '03-08')).status, 200);
      assert.equal((await ask(one, '03-01', '03-08')).status, 200); // sent twice
      assert.deepEqual(left(await ali()), [10, 15, 3]); // only asked for
      const over = await ask(two, '04-01', '04-03'); assert.deepEqual([over.status, over.error], [409, `Only 2 days of annual leave are left in ${year}.`]);
      assert.equal((await ask(two, '04-01', '04-04', 'family')).status, 409);
      const card = async token => (await get(`/api/fleet/${F.boatId}`, token)).boat.attention.find(a => a.code === 'leave');
      assert.equal((await card(F.manager)).count, 1);
      // Given by the owner in the meantime: the request no longer fits.
      assert.equal((await ask(two, '05-01', '05-05', 'annual', F.token, { personId: p.id })).status, 200);
      assert.equal((await post(`${base}/leave/${one}/decide`, { approve: true }, F.manager)).status, 409);
      await call('DELETE', `${base}/leave/${two}`, { token: F.token });
      assert.equal((await post(`${base}/leave/${one}/decide`, { approve: true }, F.manager)).status, 200);
      assert.deepEqual(left(await ali()), [2, 15, 3]);
      assert.equal(await card(F.token), undefined);
      // A manager's own request is for the owner.
      assert.equal((await ask('lv-mgr-' + F.boatId, '06-01', '06-02', 'family', F.manager)).status, 200);
      assert.deepEqual([await card(F.manager), (await card(F.token)).count], [undefined, 1]);
    });
    await t.test('two captains ask for annual leave on the same dates only when it is allowed', async () => {
      const F = await crew(await signUp({})), base = `/api/staff/${F.boatId}`, year = Number((await get(base, F.token)).today.slice(0, 4)) + 1, id = x => `cap-${x}-${F.boatId}`;
      const people = (await get(base, F.token)).people, [ali, bee] = ['Ali', 'Bee'].map(n => people.find(p => p.name === n));
      const job = (p, j) => call('PUT', `${base}/people/${p.id}`, { token: F.token, body: { name: p.name, mobile: p.mobile, job: j, boatId: F.boatId } });
      for(const p of [ali, bee]) assert.equal((await job(p, 'captain')).status, 200);
      const ask = (x, from, to, token, more) => post(base + '/leave', { id: id(x), kind: 'annual', from: `${year}-${from}`, to: `${year}-${to}`, ...more }, token);
      F.cy = (await post('/api/staff-login/' + F.boatId, { pin: '2222' })).token; assert.ok(F.cy);
      const allow = (together, token = F.manager) => call('PUT', base + '/captains-leave', { token, body: { together } });
      assert.equal((await get(base, F.token)).captainsTogether, false);
      assert.equal((await ask('a', '03-01', '03-05', F.staff)).status, 200);
      // Bee sees the days that are taken, without a name, and can't ask for one of them.
      assert.deepEqual((await get(base + '/me', F.cy)).captainsOff, [{ from: `${year}-03-01`, to: `${year}-03-05` }]);
      assert.deepEqual((await get(base + '/me', F.staff)).captainsOff, []);
      const no = await ask('b', '03-05', '03-08', F.cy);
      assert.deepEqual([no.status, no.error], [409, `Another captain has annual leave or asked for it from 01/03/${year} to 05/03/${year}. Choose other dates.`]);
      assert.equal((await ask('b2', '03-06', '03-08', F.cy)).status, 200); // the day after
      assert.equal((await ask('b3', '03-02', '03-03', F.cy, { kind: 'family' })).status, 200); // only annual leave
      assert.equal((await ask('a', '03-01', '03-05', F.staff)).status, 200); // sent twice
      // The owner is told who, and can't give the same days either.
      assert.equal((await post(`${base}/leave/${id('a')}/decide`, { approve: true }, F.token)).status, 200);
      const given = await ask('b4', '03-04', '03-04', F.token, { personId: bee.id });
      assert.equal(given.status, 409); assert.match(given.error, /^Ali is on annual leave from .* You can allow it in the staff settings\.$/);
      // A manager allows it; the days of leave the owner sets keep it.
      assert.equal((await allow('yes')).status, 400);
      assert.equal((await allow(true, F.staff)).status, 403);
      assert.equal((await allow(true)).status, 200);
      assert.equal((await call('PUT', base + '/rules', { token: F.token, body: { annual: 20, sick: 15, family: 10, overtime: 1.25, holiday: 1.5 } })).status, 200);
      const now = await get(base, F.token); assert.deepEqual([now.captainsTogether, now.rules.annual], [true, 20]);
      assert.deepEqual((await get(base + '/me', F.cy)).captainsOff, []);
      assert.equal((await ask('b', '03-05', '03-08', F.cy)).status, 200);
      // Not allowed again: what overlaps can't be approved, a refused one frees the days.
      assert.equal((await allow(false)).status, 200);
      assert.equal((await get(base, F.token)).rules.annual, 20);
      assert.equal((await post(`${base}/leave/${id('b')}/decide`, { approve: true }, F.token)).status, 409);
      await call('DELETE', `${base}/leave/${id('a')}`, { token: F.token });
      assert.equal((await post(`${base}/leave/${id('b')}/decide`, { approve: true }, F.token)).status, 200);
      // Crew are not captains.
      assert.equal((await job(ali, 'crew')).status, 200);
      assert.equal((await ask('c', '03-05', '03-06', F.staff)).status, 200);
      assert.equal((await get(base + '/me', F.staff)).captainsOff, undefined);
    });
    await t.test('my work shows a month: days, leave asked for or given, and only the trips somebody is on', async () => {
      const F = await crew(await signUp({ ownerType: 'speedboat' })), base = `/api/staff/${F.boatId}`, own = (m, p, body) => call(m, `/api/speed/${F.boatId}${p}`, { token: F.token, body });
      const { today, people } = await get(base, F.token), ali = people.find(p => p.name === 'Ali'), month = today.slice(0, 7), me = (token, m = month) => get(`${base}/me?month=${m}`, token);
      await own('PUT', '/seats', { port: { rows: 2, cols: 2 }, star: { rows: 2, cols: 2 }, off: [], passengers: 8 });
      await own('PUT', '/routes/month-route-' + F.boatId, { stops: ['Male', 'Gulhi'], fares: { '0-1': { local: 100, usd: 20 } }, childPct: 50, parcel: 0 });
      for(const [id, leaves] of [['month-b', '23:59'], ['month-a', '23:58']]) assert.equal((await own('POST', '/trips', { id: `${id}-${F.boatId}`, boatId: F.boatId, routeId: 'month-route-' + F.boatId, day: today, leaves })).status, 200);
      assert.equal((await get(base + '/me', F.staff)).month, undefined);
      assert.equal((await me(F.staff, '2026-13')).month, undefined);
      const m = (await me(F.staff)).month;
      assert.deepEqual([m.month, m.trips.map(x => [x.day, x.leaves, x.stops, x.kind, x.status])], [month, ['23:58', '23:59'].map(x => [today, x, ['Male', 'Gulhi'], 'speedboat', 'open'])]);
      assert.ok(m.trips.every(x => x.boat && !('on' in x) && !('crew' in x)));
      // Taken off one trip: only the other is left, for them alone.
      await q(`UPDATE speed_trips SET crew = jsonb_build_object('add', '[]'::jsonb, 'off', jsonb_build_array($1::text)) WHERE id = $2`, [ali.id, 'month-a-' + F.boatId]);
      const cy = (await post('/api/staff-login/' + F.boatId, { pin: '2222' })).token;
      assert.deepEqual([(await me(F.staff)).month.trips.length, (await me(cy)).month.trips.length], [1, 2]);
      assert.deepEqual((await me(F.manager)).month.trips, []); // managers don't sail
      assert.equal((await own('POST', `/trips/month-b-${F.boatId}/cancel`)).status, 200);
      assert.deepEqual((await me(F.staff)).month.trips, []);
      // Their own days and leave, also over the end of the month; refused leave is not on it.
      const year = Number(month.slice(0, 4)) + 1, day = d => `${year}-${d}`, ask = (x, from, to, token = F.staff) => post(base + '/leave', { id: `mon-${x}-${F.boatId}`, kind: 'family', from: day(from), to: day(to) }, token);
      await ask('a', '01-30', '02-02'); await ask('b', '02-10', '02-10'); await ask('c', '02-12', '02-12', cy);
      await post(`${base}/leave/mon-b-${F.boatId}/decide`, { approve: false }, F.token);
      await call('PUT', `${base}/people/${ali.id}/days/${day('02-05')}`, { token: F.token, body: { status: 'off' } });
      for(const x of ['01', '02']) assert.deepEqual((await me(F.staff, `${year}-${x}`)).month.leave.map(l => [l.from, l.to, l.status]), [[day('01-30'), day('02-02'), 'waiting']]);
      assert.deepEqual((await me(F.staff, `${year}-02`)).month.days.map(d => [d.day, d.status]), [[day('02-05'), 'off']]);
      assert.deepEqual((await me(F.staff, `${year}-03`)).month.leave, []);
    });
    await t.test('people on a boat are at work unless something else was entered', async () => {
      const F = await crew(await signUp({})), base = `/api/staff/${F.boatId}`, ali = async () => (await get(base, F.token)).people.find(x => x.name === 'Ali');
      const p = await ali(), day = (await get(base, F.token)).today, put = status => call('PUT', `${base}/people/${p.id}/days/${day}`, { token: F.token, body: { status } });
      assert.deepEqual([p.now, p.worksFrom], ['work', day]);
      await put('sick'); assert.equal((await ali()).now, 'sick');
      await put(''); assert.equal((await ali()).now, 'work');
      assert.equal((await get(base + '/me', F.staff)).person.worksFrom, day);
      await call('PUT', `${base}/people/${p.id}`, { token: F.token, body: { name: 'Ali', job: 'crew', boatId: '' } });
      assert.deepEqual([(await ali()).now, (await ali()).worksFrom], ['', null]); // on no boat
    });
    await t.test('the owner gives a manager a new PIN', async () => {
      const F = await crew(await signUp({})), people = async () => (await get(`/api/staff/${F.boatId}`, F.token)).people;
      const boss = (await people()).find(x => x.signIn === 'manager'), path = `/api/staff/${F.boatId}/people/${boss.id}/pin`;
      assert.equal((await post(path, {}, F.manager)).status, 404); // not their own
      assert.equal((await post(path, {}, F.staff)).status, 403);
      const before = (await get(`/api/data/${F.boatId}/settings`, F.token)).value.managerUsers.length, { pin } = await post(path, {}, F.token);
      assert.match(pin, /^\d{6}$/);
      assert.equal((await get(`/api/fleet/${F.boatId}`, F.manager)).status, 401); // the old phone is out
      const again = await post('/api/manager-login/' + F.boatId, { pin });
      assert.equal(again.name, boss.name);
      assert.equal((await get(`/api/data/${F.boatId}/settings`, F.token)).value.managerUsers.length, before);
      assert.equal((await people()).filter(x => x.name === boss.name).length, 1);
    });
    await t.test('a new PIN, only the boat they are on, and none without a boat', async () => {
      const F = await crew(await signUp({})), list = async () => (await get(`/api/staff/${F.boatId}`, F.token)).people, path = id => `/api/staff/${F.boatId}/people/${id}`;
      const who = (await list()).find(x => x.name === 'Ali');
      assert.equal((await post(path(who.id) + '/pin', {}, F.staff)).status, 403);
      const { pin } = await post(path(who.id) + '/pin', {}, F.token);
      assert.match(pin, /^\d{6}$/);
      assert.equal((await get(`/api/fleet/${F.boatId}`, F.staff)).status, 401); // the old phone is out
      assert.equal((await post('/api/staff-login/' + F.boatId, { pin: '1111' })).status, 401);
      const again = await post('/api/staff-login/' + F.boatId, { pin }); assert.equal(again.name, 'Ali');
      for(const p of [`/api/fleet/${S1.boatId}`, `/api/speed/${S1.boatId}`, `/api/data/${S1.boatId}/trips`, `/api/staff/${S1.boatId}/me`]) assert.equal((await get(p, again.token)).status, 403, p);
      // Somebody new, without a mobile number.
      assert.equal((await post(`/api/staff/${F.boatId}/people`, { id: 'person-pin-1', name: 'Zed', job: 'crew', boatId: F.boatId }, F.token)).status, 200);
      const zed = await post(path('person-pin-1') + '/pin', {}, F.token);
      assert.equal((await post('/api/staff-login/' + F.boatId, { pin: zed.pin })).name, 'Zed');
      assert.equal((await list()).filter(x => x.name === 'Zed').length, 1);
      assert.equal((await post(path('person-pin-1') + '/pin', {}, F.manager)).status, 200);
      assert.equal((await call('PUT', path(who.id), { token: F.token, body: { name: 'Ali', job: 'crew', boatId: '' } })).status, 200);
      assert.equal((await get(`/api/fleet/${F.boatId}`, again.token)).status, 401);
      assert.equal((await list()).find(x => x.id === who.id).signIn, null);
      assert.equal((await post(path(who.id) + '/pin', {}, F.token)).status, 409);
    });
    await t.test('one seat can be sold for different legs', async () => {
      const a = await send('POST', `/trips/${T2.id}/bookings`, booking([1], { from: 0, to: 1 })), b = await send('POST', `/trips/${T2.id}/bookings`, booking([1], { from: 1, to: 2 }));
      assert.deepEqual([a.status, b.status], [200, 200]);
      assert.equal((await send('POST', `/trips/${T2.id}/bookings`, booking([1], { from: 0, to: 2 }))).taken, true);
    });
    await t.test('the same request sent twice sells once', async () => {
      const b = booking([2]), both = await Promise.all([send('POST', `/trips/${T2.id}/bookings`, b), send('POST', `/trips/${T2.id}/bookings`, b)]);
      assert.deepEqual([both[0].status, both[1].status, both[0].code === both[1].code], [200, 200, true]);
      // Copies that arrive while the first is being saved never hear that their own seat is taken.
      const T8 = (await trips(day(8)))[0];
      for(let i = 1; i <= 4; i++){
        const one = booking([i]), all = await Promise.all([0, 1, 2, 3, 4, 5].map(async n => { await new Promise(r => setTimeout(r, n * 2)); return send('POST', `/trips/${T8.id}/bookings`, one); }));
        assert.deepEqual([...new Set(all.map(x => `${x.status} ${x.code}`))], [`200 ${all[0].code}`]);
        await send('POST', `/bookings/${one.id}/cancel`, {});
      }
    });
    await t.test('new seats wait until the trip has no old tickets', async () => {
      assert.equal((await send('PUT', '/seats', { ...seats, off: ['p-0-0'] })).seats, 5);
      const [one, two] = [await open(T1.id), (await trips(day(2)))[0]];
      assert.deepEqual([one.trip.seats, one.trip.oldSeats, two.seats], [6, true, 5]);
      await send('PUT', '/seats', seats);
    });
    await t.test('a trip shows its people to the owner and managers only', async () => {
      const x = (await trips(day(9)))[0];
      const own = await get(`${base}/trips/${x.id}`, S1.token), staffSees = await get(`${base}/trips/${x.id}`, bee);
      assert.ok(own.people.length > 0 && own.people.every(p => p.id && p.job && Array.isArray(p.away)));
      assert.equal(staffSees.status, 200);
      assert.equal('people' in staffSees, false);
    });
    await t.test('child and infant tickets, at the owner\u2019s ages and prices', async () => {
      const little = { child: { local: 70, usd: 12 }, infant: { local: '', usd: '' } }, priced = { ...route, childPct: undefined, ages: { infant: 3, child: 10 }, fares: Object.fromEntries(Object.entries(route.fares).map(([k, f]) => [k, { ...f, ...little }])) };
      assert.equal((await send('PUT', '/routes/route-one', priced, S1.manager)).status, 403);
      assert.equal((await send('PUT', '/routes/route-one', { ...priced, ages: { infant: 5, child: 4 } })).status, 400);
      const T = (await trips(day(12)))[0], before = (await q("SELECT data, ahead, back FROM speed_routes WHERE id = 'route-one'"))[0];
      // A route from before has no infants.
      const infants = () => booking([3, 4], { people: [{ name: 'Mum', seat: '3' }, { name: 'Baby', seat: '4', infant: true }] });
      assert.equal((await send('POST', `/trips/${T.id}/bookings`, infants())).status, 400);
      assert.equal((await send('PUT', '/routes/route-one', priced)).status, 200);
      const sold = await send('POST', `/trips/${T.id}/bookings`, { ...infants(), people: [...infants().people, { name: 'Kid', seat: '5', child: true }, { name: 'Tot', seat: '6', child: true, visitor: true }] });
      assert.equal(sold.status, 200, sold.message);
      const seen = await open(T.id), b = seen.bookings.find(x => x.people.length === 4);
      assert.deepEqual([seen.trip.ages, b.total, b.totalUsd, b.people.map(p => [p.fare, p.child, p.infant])], [{ infant: 3, child: 10 }, 200, 12, [[130, false, false], [0, false, true], [70, true, false], [12, true, false]]]);
      const sells = to => q('UPDATE organizations SET sells = $2 WHERE id = $1', [S1.organizationId, to]), was = (await q('SELECT sells FROM organizations WHERE id = $1', [S1.organizationId]))[0].sells;
      await sells('yes');
      assert.deepEqual((await get(`${pub}/trips/${T.id}?from=0&to=2`)).trip.ages, { infant: 3, child: 10 });
      const alone = { ...booking([1]), people: [{ name: 'Baby', seat: '1', infant: true }] };
      assert.equal((await post(`${pub}/trips/${T.id}/bookings`, alone)).status, 400);
      await sells(was);
      // An old page can't wipe the prices; sold tickets keep theirs.
      assert.equal((await send('PUT', '/routes/route-one', route)).status, 409);
      await send('PUT', '/routes/route-one', { ...priced, fares: { ...priced.fares, '0-2': { ...priced.fares['0-2'], infant: { local: 15 } } } });
      assert.equal((await open(T.id)).bookings.find(x => x.id === b.id).total, 200);
      // As it was, for the tests below.
      await q("UPDATE speed_routes SET data = $1, ahead = $2, back = $3 WHERE id = 'route-one'", [before.data, before.ahead, before.back]);
      await q("UPDATE speed_trips SET run = CASE WHEN back THEN $2::jsonb ELSE $1::jsonb END WHERE route_id = 'route-one'", [before.ahead, before.back]);
    });
    await t.test('the fleet card names who sails each trip', async () => {
      const boat = (await get('/api/fleet', S1.token)).boats.find(b => b.id === S1.boatId);
      assert.ok(boat.trips.length > 0);
      for(const x of boat.trips){
        const people = (await get(`${base}/trips/${x.id}`, S1.token)).people.filter(p => ['captain', 'crew', 'engineer'].includes(p.job));
        assert.deepEqual(x.crew, people.map(p => ({ name: p.name, job: p.job, away: p.away })));
      }
      assert.ok(boat.trips.some(x => x.crew.length > 0));
    });
    await t.test('somebody else sails one trip only', async () => {
      const staff = `/api/staff/${S1.boatId}`, [t1, t2] = [(await trips(day(9)))[0], (await trips(day(8)))[0]];
      const second = 'one-trip-boat', org = (await q('SELECT organization_id FROM boats WHERE id = $1', [S1.boatId]))[0].organization_id;
      await q("INSERT INTO boats (id, organization_id, name, kind, status) VALUES ($1, $2, 'Second One', 'speedboat', 'active')", [second, org]);
      const add = async (id, job, boatId, mobile = '') => assert.equal((await post(staff + '/people', { id, name: id, mobile, job, boatId }, S1.token)).status, 200, id);
      await add('only-cap-a', 'captain', S1.boatId, '7803501'); await add('only-cap-b', 'captain', second, '7803502'); await add('only-cap-c', 'captain', null); await add('only-off-d', 'office', second);
      const signIn = async mobile => { await post('/api/staff-signin/start', { mobile }); return (await post('/api/staff-signin/code', { mobile, code: texts().pop().code, pin: '482914' })).token; };
      const a = await signIn('7803501'), bToken = await signIn('7803502'), at2 = `/api/speed/${second}`;
      const put = (trip, body, token = S1.token) => call('PUT', `${base}/trips/${trip.id}/crew`, { token, body });
      const caps = async trip => (await get(`${base}/trips/${trip.id}`, S1.token)).people.filter(p => p.id.startsWith('only-cap')).map(p => p.id.slice(-1)).sort().join('');
      assert.equal((await get(`${at2}/trips/${t1.id}`, bToken)).status, 404);
      // The stand-in sails this trip; the other trip and the boats stay as they were.
      assert.deepEqual((await Promise.all([1, 2].map(() => put(t1, { out: 'only-cap-a', in: 'only-cap-b' })))).map(r => r.status), [200, 200]);
      assert.deepEqual([await caps(t1), await caps(t2)], ['b', 'a']);
      const kept = Object.fromEntries((await q("SELECT id, boat_id FROM staff_people WHERE id LIKE 'only-cap-%'")).map(r => [r.id, r.boat_id]));
      assert.deepEqual([kept['only-cap-a'], kept['only-cap-b'], kept['only-cap-c']], [S1.boatId, second, null]);
      const shown = await get(`${base}/trips/${t1.id}`, S1.token);
      assert.equal(shown.people.find(p => p.id === 'only-cap-b').standIn, true);
      assert.deepEqual([shown.crew.some(p => p.name === 'only-cap-b'), shown.crew.some(p => p.name === 'only-cap-a')], [true, false]);
      const picks = await get(`${base}/trips/${t1.id}/crew`, S1.token);
      assert.deepEqual([picks.on.includes('only-cap-b'), picks.off], [true, ['only-cap-a']]);
      // The stand-in opens that trip from their own boat, and no other.
      assert.equal((await get(`${at2}/trips/${t1.id}`, bToken)).status, 200);
      assert.equal((await get(`${at2}/trips/${t2.id}`, bToken)).status, 404);
      // It is their next trip, so their list opens on its day; on another day it is among their other trips.
      const opens = await get(at2, bToken);
      assert.deepEqual([opens.day, opens.trips.map(x => x.id), opens.mine], [day(9), [t1.id], []]);
      assert.deepEqual((await get(`${at2}?day=${day(8)}`, bToken)).mine.map(x => x.id), [t1.id]);
      // The one taken off no longer sees it, only the other trips of the boat.
      assert.equal((await get(`${base}/trips/${t1.id}`, a)).status, 404);
      assert.equal((await get(`${base}/trips/${t2.id}`, a)).status, 200);
      assert.equal((await get(`${base}?day=${day(9)}`, a)).trips.some(x => x.id === t1.id), false);
      assert.ok((await get(`${base}?day=${day(8)}`, a)).trips.some(x => x.id === t2.id));
      assert.ok((await get(base, a)).mine.length > 0);
      assert.equal((await call('POST', `${base}/trips/${t1.id}/next`, { token: a, body: { step: 0 } })).status, 404);
      // Office staff and the other crew still see it.
      assert.equal((await get(`${base}/trips/${t1.id}`, bee)).status, 200);
      assert.deepEqual((await get(`${at2}?day=${day(9)}`, bToken)).trips.map(x => x.id), [t1.id]);
      assert.equal((await put(t1, { out: 'only-cap-b' }, a)).status, 403);
      // May board there as at home, and not when it is turned off.
      const mayBoard = async () => (await get(`${at2}/trips/${t1.id}`, bToken)).can.board, setBoard = on => call('PUT', `${staff}/people/only-cap-b/allow`, { token: S1.token, body: { board: on } });
      assert.equal(await mayBoard(), true);
      await setBoard(false); assert.equal(await mayBoard(), false);
      await setBoard(true); assert.equal(await mayBoard(), true);
      // Two different changes at once: one wins.
      assert.deepEqual((await Promise.all([put(t1, { out: 'only-cap-b', in: 'only-cap-c' }), put(t1, { out: 'only-cap-b', in: 'only-cap-a' })])).map(r => r.status).sort(), [200, 409]);
      assert.equal((await caps(t1)).length, 1);
      // Back to the usual captain, then nobody.
      await q('UPDATE speed_trips SET crew = NULL WHERE id = $1', [t1.id]);
      await put(t1, { out: 'only-cap-a', in: 'only-cap-c' }); await put(t1, { out: 'only-cap-c', in: 'only-cap-a' });
      assert.deepEqual((await q('SELECT crew FROM speed_trips WHERE id = $1', [t1.id]))[0].crew, { add: [], off: [] });
      assert.deepEqual([(await get(`${base}/trips/${t1.id}`, a)).status, (await get(`${at2}/trips/${t1.id}`, bToken)).status], [200, 404]);
      await put(t1, { out: 'only-cap-a', in: null });
      assert.equal(await caps(t1), '');
      await put(t1, { out: null, in: 'only-cap-c' });
      assert.equal(await caps(t1), 'c');
      // A switch for all trips leaves the one trip with its stand-in.
      assert.equal((await call('PUT', `${staff}/people/only-cap-a/swap`, { token: S1.token, body: { with: 'only-cap-b', from: second } })).status, 200);
      assert.deepEqual([await caps(t1), await caps(t2)], ['c', 'b']);
      // The same change on the next trip back, and on no trip after that.
      {
        const crewOf = trip => get(`${base}/trips/${trip.id}/crew`, S1.token), x = t2, back = (await crewOf(x)).back, raw = async id => (await q('SELECT crew FROM speed_trips WHERE id = $1', [id]))[0].crew;
        const all = (await q("SELECT id, day, leaves, run FROM speed_trips WHERE boat_id = $1 AND status = 'open' ORDER BY day, leaves", [S1.boatId])), me = all.find(y => y.id === x.id), end = l => l[l.length - 1];
        const ways = all.filter(y => y.day + y.leaves > me.day + me.leaves && y.run.stops[0] === end(me.run.stops) && end(y.run.stops) === me.run.stops[0]);
        assert.ok(ways.length > 1);
        assert.deepEqual([back.id, back.on.includes('only-cap-b')], [ways[0].id, true]);
        const later = ways[1];
        assert.equal((await put(x, { out: 'only-cap-b', in: 'only-cap-c', back: later.id })).status, 409); // not the next one back
        assert.equal(await caps(x), 'b');
        assert.deepEqual((await Promise.all([1, 2].map(() => put(x, { out: 'only-cap-b', in: 'only-cap-c', back: back.id })))).map(r => r.status), [200, 200]);
        assert.deepEqual([await caps(x), await caps(back), await caps(later)], ['c', 'c', 'b']);
        // This trip only: the trip back keeps its own.
        await put(x, { out: 'only-cap-c', in: 'only-cap-a' });
        assert.deepEqual([await caps(x), await caps(back)], ['a', 'c']);
        // Another captain is there by now: a new one takes that place too.
        await put(x, { out: 'only-cap-a', in: 'only-cap-b', back: back.id });
        assert.deepEqual([await caps(x), await caps(back), await raw(x.id), await raw(back.id)], ['b', 'b', { add: [], off: [] }, { add: [], off: [] }]);
        // Taken off both, then put back on both.
        await put(x, { out: 'only-cap-b', in: null, back: back.id });
        assert.deepEqual([await caps(x), await caps(back), await caps(later)], ['', '', 'b']);
        await put(x, { out: null, in: 'only-cap-b', back: back.id });
        assert.deepEqual([await caps(x), await caps(back)], ['b', 'b']);
        // Two different changes at once: both trips follow the same one.
        const two = await Promise.all(['only-cap-a', 'only-cap-c'].map(who => put(x, { out: 'only-cap-b', in: who, back: back.id })));
        assert.deepEqual(two.map(r => r.status).sort(), [200, 409]);
        assert.equal(await caps(x), await caps(back));
        await q('UPDATE speed_trips SET crew = NULL WHERE id = ANY($1)', [[x.id, back.id]]);
      }
      // Taken off their boat: off its trips, and off the ones they were only helping on.
      const place = (id, from, to) => call('PUT', `${staff}/people/${id}/boat`, { token: S1.token, body: { from, boatId: to } });
      await put(t2, { out: null, in: 'only-cap-a' });
      assert.equal(await caps(t2), 'ab');
      assert.equal((await place('only-cap-b', S1.boatId, null)).status, 200);
      assert.equal(await caps(t2), 'a');
      assert.equal((await place('only-cap-a', second, null)).status, 200);
      assert.equal(await caps(t2), '');
      // Back on a boat: on its trips again.
      await place('only-cap-b', null, S1.boatId); await place('only-cap-a', null, second);
      assert.deepEqual([await caps(t1), await caps(t2)], ['c', 'b']);
      // Nonsense and other jobs.
      assert.equal((await put(t1, { out: 'only-cap-c', in: 'only-off-d' })).status, 404);
      assert.equal((await put(t1, { out: 'only-cap-c', in: 'nobody-here' })).status, 404);
      assert.equal((await put(t1, {})).status, 400);
      // Pay by the trip counts who really sailed.
      const month = t1.day.slice(0, 7);
      await q("UPDATE staff_people SET pay = '{\"type\":\"trip\",\"rate\":100}'::jsonb WHERE id LIKE 'only-cap-%'");
      const before = await q('SELECT id, status, crew FROM speed_trips WHERE id = $1', [t1.id]);
      const paid = async () => Object.fromEntries((await get(`${staff}/pay/${month}`, S1.token)).people.filter(p => p.id.startsWith('only-cap')).map(p => [p.id.slice(-1), p.extra.trips]));
      const was = await paid();
      await q("UPDATE speed_trips SET status = 'done' WHERE id = $1", [t1.id]);
      const is = await paid();
      assert.deepEqual([is.a - was.a, is.b - was.b, is.c - was.c], [0, 0, 1]);
      assert.equal((await put(t1, { out: 'only-cap-c' })).status, 409);
      await q('UPDATE speed_trips SET status = $2, crew = NULL WHERE id = $1', [t1.id, before[0].status]);
      await q("DELETE FROM staff_people WHERE id LIKE 'only-%'"); await q('DELETE FROM boats WHERE id = $1', [second]);
    });
    await t.test('a customer signs up, pays with a slip, and gets the ticket when the boat approves', async () => {
      const T9 = (await trips(day(9)))[0], at = '/api/customer/', mobile = '7905555', body = booking([1, 2], { mobile: '+960 790 5555' });
      const { code, status } = await send('POST', `/trips/${T9.id}/bookings`, body);
      assert.equal(status, 200);
      const look = token => get(`${pub}/tickets/${code}`, token), photo = 'data:image/png;base64,AAAA', slip = token => post(`${pub}/tickets/${code}/slip`, { photo }, token);
      let seen = await look();
      assert.deepEqual([seen.signIn, seen.bank, seen.ticket.total, seen.ticket.people.map(p => p.name), seen.ticket.byBoat], [true, {}, 260, ['', ''], true]);
      assert.equal((await slip()).status, 401);
      assert.equal((await post(`${pub}/tickets/${code}/cancel`, {})).status, 401);
      // Sign up: a code, a name and a PIN.
      assert.equal((await post(at + 'pin', { mobile, pin: '482913' })).status, 409);
      const n = texts().length, start = await post(at + 'start', { mobile });
      assert.deepEqual([start.next, start.isNew, texts().length - n], ['code', true, 1]);
      assert.equal((await post(at + 'start', { mobile })).early, true);
      const sms = texts().pop().code, wrong = sms === '111112' ? '111113' : '111112';
      assert.equal((await post(at + 'code', { mobile, code: wrong, pin: '482913', name: 'Sana' })).status, 400);
      // The code has a page of its own first. Looking at it doesn't use it up.
      assert.equal((await post(at + 'check', { mobile, code: wrong })).status, 400);
      for(let i = 0; i < 2; i++){ const r = await post(at + 'check', { mobile, code: sms }); assert.deepEqual([r.status, r.next, r.isNew, r.token], [200, 'newpin', true, undefined]); }
      // No name is asked: it is the one on their ticket.
      const me = await post(at + 'code', { mobile, code: sms, pin: '482913' }), [onTicket] = await q('SELECT name FROM speed_bookings WHERE code = $1', [code]);
      assert.deepEqual([me.status, me.name], [200, onTicket.name]);
      assert.equal((await post(at + 'code', { mobile, code: sms, pin: '482913', name: 'Sana' })).status, 400); // once
      assert.equal(JSON.stringify(await q('SELECT * FROM customers')).includes('482913'), false);
      // Nothing of the boat opens with it.
      for(const p of [base, `/api/fleet/${S1.boatId}`, `/api/data/${S1.boatId}/settings`, `/api/staff/${S1.boatId}`, '/api/org/me', '/api/admin/organizations']) assert.ok([401, 403].includes((await get(p, me.token)).status), p);
      seen = await look(me.token);
      assert.deepEqual([seen.signIn, seen.bank.number, seen.ticket.people.length], [false, '7730000111', 2]);
      assert.equal((await slip(me.token)).status, 200);
      const id = body.id;
      assert.equal((await send('POST', `/bookings/${id}/refuse`, {}, bee)).status, 403);
      assert.equal((await send('POST', `/bookings/${id}/refuse`, {})).status, 200);
      assert.equal((await send('POST', `/bookings/${id}/refuse`, {})).status, 409);
      seen = await look(me.token); assert.deepEqual([seen.ticket.slipRefused, seen.ticket.hasSlip, seen.ticket.status], [true, false, 'booked']);
      assert.equal((await slip(me.token)).status, 200);
      assert.equal((await look(me.token)).ticket.paid, false);
      assert.equal((await send('POST', `/bookings/${id}/pay`, { method: 'transfer' })).status, 200);
      seen = await look(); assert.deepEqual([seen.signIn, seen.ticket.paid, seen.ticket.slipRefused, seen.ticket.people.length], [false, true, false, 2]);
      // Their list, and the next sign-in without a code.
      const mine = await get(at + 'tickets', me.token);
      assert.deepEqual(mine.tickets.map(x => [x.code, x.seats, x.paid]), [[code, 2, true]]);
      for(const token of [undefined, S1.token]) assert.equal((await get(at + 'tickets', token)).status, 401);
      assert.equal((await post(at + 'start', { mobile })).next, 'pin');
      assert.equal((await post(at + 'pin', { mobile, pin: '111119' })).status, 401);
      const again = await post(at + 'pin', { mobile, pin: '482913' }); assert.equal(again.status, 200);
      await call('POST', '/api/logout', { token: again.token, body: {} });
      assert.equal((await get(at + 'tickets', again.token)).status, 401);
      assert.equal((await get(at + 'tickets', me.token)).status, 200);
      // A number from abroad gets no code, so the link alone is enough.
      const far = await send('POST', `/trips/${T9.id}/bookings`, booking([3], { mobile: '+44 7700 900123' })), open2 = await get(`${pub}/tickets/${far.code}`);
      assert.deepEqual([open2.signIn, open2.bank.number], [false, '7730000111']);
    });
    await t.test('the public can buy only when allowed', async () => {
      const find = () => get(`${pub}/trips?from=male&to=MAAFUSHI&day=${day(3)}`);
      assert.equal((await find()).trips.length, 0);
      await setSettings(S1, s => { s.bankAccountNumberUsd = '7730000222'; });
      assert.equal(JSON.stringify(await q('SELECT value FROM app_data WHERE boat_id = $1', [S1.boatId])).includes('7730000222'), false);
      // The picture of a booking says where to pay: only for people who sell.
      const one = (await trips(day(3)))[0].id, seller = await send('GET', `/trips/${one}`), other = await send('GET', `/trips/${one}`, undefined, bee);
      assert.deepEqual([seller.bank, typeof seller.contact], [{ name: 'Kandu', number: '7730000111', usd: '7730000222' }, 'string']);
      assert.deepEqual([other.status, other.bank], [200, undefined]);
      // Where the boat leaves from, and its tracking link.
      const place = (places, token) => send('PUT', '/places', { places }, token);
      assert.equal((await place([{ stop: 'Male', place: 'Jetty 6' }], S1.staff)).status, 403);
      assert.equal((await place('x')).status, 400);
      assert.equal((await place([{ stop: 'Male', place: 'x'.repeat(121) }])).status, 400);
      assert.equal((await place([{ stop: 'Male', place: ' Jetty  6 ' }, { stop: 'Maafushi', place: 'Harbour' }])).status, 200);
      assert.equal((await place([{ stop: 'Maafushi', place: '' }])).status, 200); // the others stay
      await setSettings(S1, s => { s.tripDefaults = { ...s.tripDefaults, trackingLink: 'm.followme.mv/public/1' }; });
      const told = await send('GET', `/trips/${one}`);
      assert.deepEqual([told.places[told.trip.stops.findIndex(s => /^Mal/.test(s))], told.places[told.trip.stops.indexOf('Maafushi')], told.tracking], ['Jetty 6', '', 'https://m.followme.mv/public/1']);
      await setSettings(S1, s => { s.tripDefaults.trackingLink = 'javascript:alert(1)'; });
      assert.equal((await send('GET', `/trips/${one}`)).tracking, '');
      const T3 = (await trips(day(3)))[0];
      assert.equal((await post(`${pub}/trips/${T3.id}/bookings`, booking([1]))).status, 404);
      assert.equal((await post(`/api/admin/organizations/${S1.organizationId}/sales`, { allow: true }, S1.token)).status, 401);
      assert.equal((await post(`/api/admin/organizations/${S1.organizationId}/sales`, { allow: true }, admin)).status, 200);
      const found = (await find()).trips;
      assert.deepEqual([found.length, found[0].left, found[0].fare.usd], [1, 6, 20]);
      assert.deepEqual((await get(`${pub}/stops`)).stops, ['Gulhi', 'Maafushi', 'Malé']);
      // A day without this trip names the nearest days that have it.
      assert.deepEqual((await find()).next, []);
      const far = await get(`${pub}/trips?from=Male&to=Gulhi&day=${day(200)}`);
      assert.equal(far.trips.length, 0);
      assert.ok(far.next.length > 0 && far.next.length <= 4 && far.next.every(d => d >= day(0) && d < day(200)), JSON.stringify(far.next));
      assert.deepEqual(far.next, [...far.next].sort());
      assert.ok((await get(`${pub}/trips?from=Male&to=Gulhi&day=${far.next[0]}`)).trips.length > 0);
      const none = await get(`${pub}/trips?from=Male&to=Addu&day=${day(3)}`);
      assert.deepEqual([none.trips, none.next], [[], []]);
      // Reserved seats: nobody can book them, on all trips or on chosen ones.
      {
        const keep = (seats, trips, token) => send('PUT', '/reserved', { seats, trips }, token), page = () => send('GET', '/reserved');
        const [k1, k2] = ['p-0-0', 'p-0-1'], seen = async () => (await get(`${pub}/trips/${T3.id}?from=0&to=2`)).trip.taken.sort(), left = async () => (await find()).trips[0].left;
        for(const token of [S1.staff, bee]){ assert.equal((await keep([k1], null, token)).status, 403); assert.equal((await send('GET', '/reserved', undefined, token)).status, 403); }
        for(const [seats, trips] of [['x', null], [[k1], undefined], [[k1], []], [[k1], [5]]]) assert.equal((await keep(seats, trips)).status, 400);
        assert.equal((await keep(['p-9-9'], null)).status, 409);
        assert.equal((await keep([k1], ['nothing'])).status, 409);
        assert.equal((await keep([k1, k2], null, S1.manager)).status, 200);
        const p = await page(), numbers = (await open(T3.id)).trip.held;
        assert.deepEqual([p.boat.reserved, p.trips.every(x => x.reserved.length === 2 && !x.own), numbers.length], [[k1, k2], true, 2]);
        assert.deepEqual([await seen(), await left()], [[...numbers].sort(), 4]);
        assert.equal((await post(`${pub}/trips/${T3.id}/bookings`, booking([Number(numbers[0])]))).status, 409);
        for(const token of [S1.token, S1.manager, S1.staff]) assert.equal((await send('POST', `/trips/${T3.id}/bookings`, booking([Number(numbers[1])], { method: 'cash' }), token)).status, 409);
        // One trip of its own: the others keep what the boat has.
        assert.equal((await keep([k1], [T3.id])).status, 200);
        const q2 = await page();
        assert.deepEqual([q2.trips.filter(x => x.own).map(x => [x.id, x.reserved]), await seen(), await left()], [[[T3.id, [k1]]], [numbers[0]], 5]);
        // Its schedule is saved again: the trip is made anew and keeps them.
        const plan = (await send('GET', '')).schedules.find(x => x.id === T3.scheduleId);
        assert.equal((await send('PUT', `/schedules/${plan.id}`, plan)).status, 200);
        assert.deepEqual(await seen(), [numbers[0]]);
        // None at all on this trip, while the boat still has two.
        assert.equal((await keep([], [T3.id])).status, 200);
        assert.deepEqual([await seen(), await left()], [[], 6]);
        // For all trips again, and then off.
        assert.equal((await keep([k2], null)).status, 200);
        assert.deepEqual(await seen(), [numbers[1]]);
        assert.equal((await keep([], null)).status, 200);
        assert.deepEqual([await seen(), await left()], [[], 6]);
      }
      // Bought: kept for two hours, told where to pay, nothing private shown.
      const r = await post(`${pub}/trips/${T3.id}/bookings`, { ...booking([1, 2], { from: 0, to: 1 }), method: 'cash', people: [{ name: 'V', seat: '1', visitor: true, idNo: 'X99' }, { name: 'K', seat: '2', child: true }] });
      const ticket = await get(`${pub}/tickets/${r.code.toLowerCase()}`);
      assert.deepEqual([ticket.ticket.total, ticket.ticket.totalUsd, ticket.ticket.paid, ticket.ticket.status, ticket.bank.number, ticket.bank.usd], [50, 20, false, 'held', '7730000111', '7730000222']);
      assert.equal(/X99|7771234|organization/.test(JSON.stringify(ticket)), false);
      assert.equal((await q("SELECT id_no FROM speed_passengers WHERE name = 'V'"))[0].id_no.includes('X99'), false);
      assert.equal((await open(T3.id)).bookings[0].people[0].idNo, 'X99');
      assert.deepEqual((await get(`${pub}/trips/${T3.id}?from=0&to=2`)).trip.taken.sort(), ['1', '2']);
      // Not paid in time: the seats go back on sale and a late slip is refused.
      await q("UPDATE speed_bookings SET keep_until = now() - interval '1 minute' WHERE code = $1", [r.code]);
      assert.equal((await post(`${pub}/tickets/${r.code}/slip`, { photo: 'data:image/png;base64,iVBORw0KGgo=' })).status, 409);
      const again = await post(`${pub}/trips/${T3.id}/bookings`, booking([1], { from: 0, to: 1 }));
      assert.equal(again.status, 200);
      assert.equal((await get(`${pub}/tickets/${r.code}`)).ticket.ended, 'late');
      // A slip keeps the seat; a passenger can't cancel after that.
      assert.equal((await post(`${pub}/tickets/${again.code}/slip`, { photo: 'data:image/png;base64,iVBORw0KGgo=' })).status, 200);
      assert.equal((await post(`${pub}/tickets/${again.code}/cancel`)).status, 409);
      const slip = (await send('GET', '')).slips.find(x => x.code === again.code);
      assert.equal((await send('GET', `/bookings/${slip.id}/slip`, undefined, S1.staff)).photo, 'data:image/png;base64,iVBORw0KGgo=');
      assert.equal((await send('POST', `/bookings/${slip.id}/pay`, { method: 'transfer' }, S1.staff)).status, 200);
      assert.equal((await get(`${pub}/tickets/${again.code}`)).ticket.paid, true);
      // Staff can't give a paid ticket back; the owner can, up to its price.
      assert.equal((await send('POST', `/bookings/${slip.id}/cancel`, { refund: 100 }, S1.staff)).status, 403);
      assert.equal((await send('POST', `/bookings/${slip.id}/cancel`, { refund: 101 })).status, 400);
      assert.equal((await send('POST', `/bookings/${slip.id}/cancel`, { refund: 60 })).status, 200);
      assert.deepEqual((await send('GET', '')).refunds.map(x => x.refund), [60]);
      await send('POST', `/bookings/${slip.id}/refunded`);
      assert.equal((await send('GET', '')).refunds.length, 0);
      // Given back: under its own heading, for the owner and the managers.
      // On the day of the trip it was for, and on no other day.
      const dayOf = new Map((await q('SELECT b.id, t.day FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id')).map(x => [x.id, x.day])), mine = dayOf.get(slip.id);
      const given = (await send('GET', `?day=${mine}`)).refunded, elsewhere = (await send('GET', `?day=${day(200)}`)).refunded;
      assert.deepEqual([given.last[0].id, given.last[0].refund, given.last.every(x => dayOf.get(x.id) === mine), elsewhere.last], [slip.id, 60, true, []]);
      const all = (await send('GET', '/refunded')).bookings;
      assert.deepEqual([all.length, all[0].id, all.every(x => x.refund + x.refundUsd > 0), all.filter(x => dayOf.get(x.id) === mine).length], [given.n, slip.id, true, given.last.length]);
      assert.equal((await send('GET', '', undefined, S1.staff)).refunded, undefined);
      assert.equal((await call('GET', `/api/speed/${S1.boatId}/refunded`, { token: S1.staff })).status, 403);
      for(let i = 0; i < 3; i++) assert.equal((await post(`${pub}/trips/${T3.id}/bookings`, booking([1 + i], { mobile: '9990000' }))).status, 200);
      assert.equal((await post(`${pub}/trips/${T3.id}/bookings`, booking([5], { mobile: '9990000' }))).status, 429);
    });
    let now;
    await t.test('boarding, leaving and arriving', async () => {
      await send('POST', '/trips', { id: 'trip-now-xx', boatId: S1.boatId, routeId: 'route-one', day: today, leaves: '23:59' }, S1.manager);
      now = await open('trip-now-xx');
      const paid = await send('POST', '/trips/trip-now-xx/bookings', booking([1], { method: 'cash', from: 0, to: 1 }), S1.staff), later = await send('POST', '/trips/trip-now-xx/bookings', booking([2]), S1.staff);
      const scan = async (code, trip = 'trip-now-xx', token = bee) => send('POST', `/trips/${trip}/scan`, { code }, token);
      // Booked by the boat: may board and pay later, until a manager or the owner turns it off.
      assert.deepEqual([(await scan(later.code)).state, now.trip.boardUnpaid, (await get(base, S1.token)).boardUnpaid], ['valid', true, true]);
      for(const bad of [{}, { unpaid: 'no' }]) assert.equal((await send('PUT', '/boarding', bad)).status, 400);
      for(const token of [S1.staff, bee]) assert.equal((await send('PUT', '/boarding', { unpaid: false }, token)).status, 403);
      assert.equal((await send('PUT', '/boarding', { unpaid: false }, S1.manager)).status, 200);
      const one = await scan('SEAFARE:' + paid.code), two = await scan(later.code);
      assert.deepEqual([one.state, two.state, (await scan(paid.code, T1.id)).state, (await scan('NOPE')).state], ['valid', 'unpaid', 'wrong', 'unknown']);
      assert.equal((await send('POST', `/bookings/${two.booking.id}/board`, {}, S1.token)).unpaid, true);
      // Not before the time the owner chose, whoever it is. 30 minutes at first.
      const clock = ms => new Date(ms + 5 * 3600000).toISOString().slice(11, 16), leaves = at => q("UPDATE speed_trips SET leaves = $1 WHERE id = 'trip-now-xx'", [at]);
      assert.deepEqual([now.trip.boards, (await get(base, S1.token)).boardMins], [{ day: today, time: '23:29' }, 30]);
      for(const bad of [{ boardMins: 7 }, { boardMins: '30' }, {}, { boardMins: 60, holdHours: 2 }]) assert.equal((await send('PUT', '/sales', bad)).status, 400);
      assert.equal((await send('PUT', '/sales', { boardMins: 60 }, S1.manager)).status, 403);
      assert.equal((await send('PUT', '/sales', { boardMins: 60 })).status, 200);
      assert.deepEqual([(await open('trip-now-xx')).trip.boards.time, (await get(base, S1.token)).holdHours, (await get('/api/public/speed/tickets/' + paid.code)).trip.boards.time], ['22:59', 2, '22:59']);
      if(clock(Date.now()) < '22:50') for(const token of [S1.token, bee]){
        const early = await send('POST', `/bookings/${one.booking.id}/board`, {}, token);
        assert.deepEqual([early.status, early.error], [409, 'Boarding starts at 22:59.']);
      }
      await leaves(clock(Date.now()));
      // Nobody but a captain, until the owner turns it on. That goes for managers too.
      for(const token of [S1.staff, S1.manager]) assert.equal((await send('POST', `/bookings/${one.booking.id}/board`, {}, token)).status, 403);
      const boss = (await get(`/api/staff/${S1.boatId}`, S1.token)).people.find(x => x.signIn === 'manager'), bossMay = body => call('PUT', `/api/staff/${S1.boatId}/people/${boss.id}/allow`, { token: S1.token, body });
      assert.deepEqual([boss.allow.board, boss.allow.sell], [false, true]);
      assert.equal((await bossMay({ sell: false })).status, 400);
      assert.equal((await call('PUT', `/api/staff/${S1.boatId}/people/${boss.id}/allow`, { token: S1.manager, body: { board: true } })).status, 404); // not for themselves
      assert.equal((await bossMay({ board: true })).status, 200);
      for(const on of [true, false]) assert.equal((await send('POST', `/bookings/${one.booking.id}/board`, { on }, S1.manager)).status, 200);
      assert.equal((await bossMay({ board: false })).status, 200);
      assert.equal((await send('POST', `/bookings/${one.booking.id}/board`, {}, S1.manager)).status, 403);
      assert.equal((await send('POST', `/bookings/${one.booking.id}/board`, {}, bee)).status, 200);
      assert.equal((await scan(paid.code)).state, 'used');
      await leaves('23:59'); await send('PUT', '/sales', { boardMins: 30 });
      // A stopped boat stays in.
      await post(`/api/fleet/${S1.boatId}/entries`, { id: 'fault-speed-1', kind: 'fault', data: { what: 'Leak', stops: true } }, S1.staff);
      assert.equal((await send('POST', '/trips/trip-now-xx/next', { step: 0 }, S1.staff)).status, 403); // the captain does this, not the crew
      assert.equal((await send('POST', '/trips/trip-now-xx/next', { step: 0 }, bee)).stopped, 'Leak');
      await post(`/api/fleet/${S1.boatId}/entries/fault-speed-1/close`, {}, S1.token);
      // Not before its departure time, whoever it is. The owner or a manager can change the day and time.
      const nextWeek = new Date(Date.parse(today) + 9 * 864e5).toISOString().slice(0, 10), time = (body, token = S1.manager) => send('PUT', '/trips/trip-now-xx/time', body, token);
      assert.equal((await time({ day: '2020-01-01', leaves: '10:00' })).status, 400);
      assert.equal((await time({ day: nextWeek, leaves: '00:01' }, bee)).status, 403);
      assert.equal((await time({ day: nextWeek, leaves: '00:01' })).status, 200);
      assert.deepEqual([(await open('trip-now-xx')).trip.day, (await open('trip-now-xx')).trip.leaves], [nextWeek, '00:01']);
      for(const token of [S1.token, S1.manager, bee]){ const r = await send('POST', '/trips/trip-now-xx/next', { step: 0 }, token); assert.deepEqual([r.status, /^The boat can leave on .* at 00:01\./.test(r.error)], [400, true]); }
      // An hour after its time a trip is closed. This one has tickets, so it isn't cancelled: it needs a new time.
      const ago = n => { const x = new Date(Date.now() + 5 * 3600000 - n * 60000).toISOString(); return { day: x.slice(0, 10), leaves: x.slice(11, 16) }; }, setAt = x => q("UPDATE speed_trips SET day = $1, leaves = $2 WHERE id = 'trip-now-xx'", [x.day, x.leaves]);
      await setAt(ago(61)); now = await open('trip-now-xx');
      assert.deepEqual([now.trip.status, now.trip.late, now.trip.missed], ['open', true, false]);
      for(const [m, p, body, token] of [['POST', '/next', { step: 0 }, bee], ['POST', '/bookings', { id: 'too-late-sale', from: 0, to: 2, name: 'Late', mobile: '7000009', people: [{ name: 'Late', seat: '8' }] }, S1.token], ['PUT', '/crew', { out: 'nobody' }, S1.token]]) assert.equal((await send(m, '/trips/trip-now-xx' + p, body, token)).status, 409, m + p);
      assert.equal((await get('/api/fleet', S1.token)).boats[0].speed?.trips?.some(x => x.id === 'trip-now-xx') || false, false);
      if(ago(61).day === today) assert.equal((await time(ago(61))).status, 400);
      await setAt(ago(59)); assert.equal((await open('trip-now-xx')).trip.late, false);
      const twice = await Promise.all([1, 2].map(() => send('POST', '/trips/trip-now-xx/next', { step: 0 }, bee)));
      assert.deepEqual(twice.map(r => r.status).sort(), [200, 409]);
      await q("UPDATE speed_trips SET day = $1 WHERE id = 'trip-now-xx'", [today]); // just after midnight 59 minutes ago was yesterday
      assert.equal((await get('/api/fleet', S1.token)).boats[0].status, 'sea');
      // Once it has left nothing is sold or added any more, also not from the next stop.
      const parcel = { id: 'parcel-late-1', what: 'Box', price: 10, from: 0, to: 1, sender: 'A', senderMobile: '7771111', receiver: 'B', receiverMobile: '7772222' };
      for(const [m, p, body] of [['POST', '/bookings', booking([3])], ['POST', '/bookings', booking([1], { from: 1, to: 2, method: 'cash' })], ['POST', '/parcels', parcel], ['PUT', '/time', { leaves: '23:30' }], ['POST', '/cancel', {}]]){
        const r = await send(m, '/trips/trip-now-xx' + p, body);
        assert.deepEqual([p, r.status, r.error], [p, 409, 'This trip has already left.']);
      }
      // Who is on it stays with it: no other boat, no earlier trip, and nobody joins. A later trip is fine.
      const crewAt = id => `${base}/trips/${id}/crew`, set = (id, body) => call('PUT', crewAt(id), { token: S1.token, body }), staffAt = `/api/staff/${S1.boatId}`;
      const seen = await get(crewAt('trip-now-xx'), S1.token), all = (await get(`${staffAt}/crew`, S1.token)).people, sailor = all.find(p => seen.on.includes(p.id) && p.sea);
      assert.ok(sailor);
      assert.equal((await set('trip-now-xx', { out: sailor.id })).status, 409);
      assert.match((await call('PUT', `${staffAt}/people/${sailor.id}/boat`, { token: S1.token, body: { from: S1.boatId, boatId: null } })).error, /at sea now/);
      assert.equal((await call('DELETE', `${staffAt}/people/${sailor.id}`, { token: S1.token })).status, 409);
      assert.equal((await post(`${staffAt}/people`, { id: 'late-joiner-1', name: 'Late Joiner', mobile: '', job: 'crew', boatId: S1.boatId }, S1.token)).status, 200);
      assert.ok(!(await get(crewAt('trip-now-xx'), S1.token)).on.includes('late-joiner-1'));
      const early = Date.now() + 5 * 3600000 > Date.parse(today + 'T00:03:00Z') && await send('POST', '/trips', { id: 'trip-early-x', boatId: S1.boatId, routeId: 'route-one', day: today, leaves: '23:58' }, S1.token);
      if(early && early.status === 200){
        await q(`UPDATE speed_trips SET crew = jsonb_build_object('add', '[]'::jsonb, 'off', jsonb_build_array($1::text)) WHERE id = 'trip-early-x'`, [sailor.id]);
        // Asked first, with the trip they are on; then put on it.
        const asked = await set('trip-early-x', { in: sailor.id });
        assert.deepEqual([asked.status, asked.atSea.length, asked.atSea[0].name, asked.atSea[0].day, 'to' in asked.atSea[0]], [409, 1, sailor.name, today, false]);
        assert.ok(asked.atSea[0].stops.length > 1 && !(await get(crewAt('trip-early-x'), S1.token)).on.includes(sailor.id));
        assert.equal((await set('trip-early-x', { in: sailor.id, sure: true })).status, 200);
        for(const id of ['trip-early-x', 'trip-now-xx']) assert.ok((await get(crewAt(id), S1.token)).on.includes(sailor.id), id);
        await q(`UPDATE speed_trips SET crew = NULL WHERE id = 'trip-early-x'`); await send('POST', '/trips/trip-early-x/cancel', {});
      }
      // The duty roster: every boat's trips of a week, with who is on each.
      const duty = await get(`${staffAt}/roster?from=${today}`, S1.token), on = id => duty.trips.find(x => x.id === id);
      assert.deepEqual([duty.trips.every(x => x.day >= today && x.day <= day(6)), on('trip-now-xx').status, on('trip-now-xx').on.includes(sailor.id), on('trip-now-xx').on.includes('late-joiner-1')], [true, 'sea', true, false]);
      assert.ok(duty.people.some(x => x.id === sailor.id && x.boatId === S1.boatId) && duty.trips.some(x => x.day === day(4) && x.on.includes(sailor.id)));
      assert.ok(!JSON.stringify(duty).includes('"pay"'));
      assert.equal((await get(`${staffAt}/roster?from=${today}`, S1.staff)).status, 403);
      assert.deepEqual([...new Set((await get(`${staffAt}/roster?from=${today}`, S1.manager)).trips.map(x => x.boatId))], [S1.boatId]);
      const next = (await trips(day(4)))[0].id;
      assert.equal((await set(next, { out: sailor.id })).status, 200);
      assert.equal((await get(crewAt(next), S1.token)).sea[sailor.id].boatName, 'boatName' in sailor ? sailor.boatName : sailor.sea);
      assert.equal((await set(next, { in: sailor.id })).atSea[0].id, sailor.id);
      assert.equal((await set(next, { in: sailor.id, sure: true })).status, 200);
      assert.ok((await get(crewAt('trip-now-xx'), S1.token)).on.includes(sailor.id));
      await q('UPDATE speed_trips SET crew = NULL WHERE id = $1', [next]);
      // To another boat: the same question. This trip stays theirs, the next ones don't.
      const org = (await q('SELECT organization_id FROM boats WHERE id = $1', [S1.boatId]))[0].organization_id, was = (await q('SELECT crew FROM speed_trips WHERE id = $1', ['trip-now-xx']))[0].crew;
      await q(`INSERT INTO boats (id, organization_id, name, kind) VALUES ('BSEA1', $1, 'Sea Two', 'cargo')`, [org]);
      const go = body => call('PUT', `${staffAt}/people/${sailor.id}/boat`, { token: S1.token, body: { from: S1.boatId, boatId: 'BSEA1', ...body } }), warned = await go({});
      assert.deepEqual([warned.status, warned.atSea[0].to, warned.atSea[0].otherKind], [409, 'Sea Two', true]);
      assert.equal((await go({ sure: true })).status, 200);
      assert.deepEqual([(await get(crewAt('trip-now-xx'), S1.token)).on.includes(sailor.id), (await get(crewAt(next), S1.token)).on.includes(sailor.id)], [true, false]);
      assert.equal((await go({ from: 'BSEA1', boatId: S1.boatId, sure: true })).status, 200);
      assert.ok((await get(crewAt('trip-now-xx'), S1.token)).on.includes(sailor.id));
      await q('UPDATE speed_trips SET crew = $1 WHERE id = $2', [was, 'trip-now-xx']);
      await q(`UPDATE staff_people SET boats_before = NULL WHERE id = $1`, [sailor.id]);
      await q(`DELETE FROM boats WHERE id = 'BSEA1'`);
      assert.equal((await call('DELETE', `${staffAt}/people/late-joiner-1`, { token: S1.token })).status, 200);
      // Passengers of the next island board while the boat is not marked as arrived there: asked first, and a yes moves the trip on.
      const late = (await q("SELECT id, from_stop, to_stop FROM speed_bookings WHERE trip_id = 'trip-now-xx' AND status <> 'cancelled' AND paid_at IS NOT NULL LIMIT 1"))[0];
      await q('UPDATE speed_bookings SET from_stop = 1, to_stop = 2 WHERE id = $1', [late.id]); await q('UPDATE speed_passengers SET boarded_at = NULL WHERE booking_id = $1', [late.id]);
      const aboard = (body, token = S1.token) => send('POST', `/bookings/${late.id}/board`, body, token), at = async step => q("UPDATE speed_trips SET step = $1 WHERE id = 'trip-now-xx'", [step]);
      const isOn = async () => { const [x] = await q("SELECT t.step, (SELECT count(*)::int FROM speed_passengers WHERE booking_id = $1 AND boarded_at IS NOT NULL) > 0 AS on FROM speed_trips t WHERE t.id = 'trip-now-xx'", [late.id]); return [x.step, x.on]; };
      const asked = await aboard({ asks: true }), names = (await open('trip-now-xx')).trip.stops;
      assert.deepEqual([asked.status, asked.island.stop, asked.island.place, asked.island.now, asked.island.sailing], [409, 1, names[1], names[1], true]);
      assert.deepEqual(await isOn(), [1, false]);
      assert.equal((await aboard({ asks: true, at: 2 })).status, 409); // a yes to another island
      const both = await Promise.all([1, 2].map(() => aboard({ asks: true, at: 1 }))); // two phones at once
      assert.deepEqual(both.map(r => r.status), [200, 200]);
      assert.deepEqual(await isOn(), [2, true]);
      assert.equal((await aboard({ on: false, asks: true })).status, 200);
      assert.equal((await aboard({ asks: true })).status, 200); // there already: nothing to ask
      await at(1); await aboard({ on: false });
      assert.equal((await aboard({})).status, 200); // a page from before, which can't ask
      assert.deepEqual(await isOn(), [1, true]);
      // Still at the island before: a boat that may not sail does not go on.
      await at(0); await aboard({ on: false });
      const still = await aboard({ asks: true });
      assert.deepEqual([still.status, still.island.now, still.island.sailing], [409, names[0], false]);
      await post(`/api/fleet/${S1.boatId}/entries`, { id: 'fault-island-1', kind: 'fault', data: { what: 'Leak', stops: true } }, S1.token);
      assert.equal((await aboard({ asks: true, at: 1 })).status, 423);
      assert.deepEqual(await isOn(), [0, false]);
      await q("DELETE FROM fleet_entries WHERE id = 'fault-island-1'");
      await at(1); await q('UPDATE speed_bookings SET from_stop = $2, to_stop = $3 WHERE id = $1', [late.id, late.from_stop, late.to_stop]);
      for(const step of [1, 2, 3]) assert.equal((await send('POST', '/trips/trip-now-xx/next', { step })).status, 200);
      assert.equal((await open('trip-now-xx')).trip.status, 'done');
      assert.equal((await send('POST', `/trips/${T1.id}/next`, { step: 0 })).status, 400); // tomorrow
    });
    await t.test('new seats go with an unpaid booking of the same name and number, when asked', async () => {
      const T = (await trips(day(14)))[0], path = `/trips/${T.id}/bookings`, who = { name: 'Bassam', mobile: '7808080' };
      const make = (seats, more) => send('POST', path, booking(seats, { ...who, ...more })), of = async code => (await open(T.id)).bookings.filter(b => b.code === code)[0];
      const first = await make([1, 2]);
      const asked = await make([3], { name: ' bassam ', mobile: '+960 780 8080', ask: true });
      assert.deepEqual([asked.status, asked.same], [409, { code: first.code, name: 'Bassam', seats: ['1', '2'], total: 260, totalUsd: 0 }]);
      assert.equal((await open(T.id)).bookings.length, 1);
      // Another name, number, way, or paid at once: no question.
      for(const [seat, more] of [[3, { name: 'Bakku' }], [4, { mobile: '7808081' }], [5, { from: 0, to: 1 }], [6, { method: 'cash' }]]){
        const r = await make([seat], { ask: true, ...more }); assert.equal(r.status, 200, JSON.stringify(more));
        const b = await of(r.code); await send('POST', `/bookings/${b.id}/cancel`, { refund: b.paidAt ? b.total : 0 });
      }
      // Added: one booking, one total. The same request sent again adds nothing.
      const more = booking([3], { ...who, join: first.code }), added = await Promise.all([send('POST', path, more), send('POST', path, more)]);
      assert.deepEqual(added.map(r => [r.status, r.code]), [[200, first.code], [200, first.code]]);
      let b = await of(first.code);
      assert.deepEqual([b.total, b.people.map(p => p.seat), b.status], [390, ['1', '2', '3'], 'booked']);
      // A seat that is gone, or a booking of somebody else, changes nothing.
      const gone = await make([3], { join: first.code }); assert.deepEqual([gone.status, gone.taken], [409, true]);
      assert.equal((await make([4], { name: 'Hass', join: first.code })).status, 409);
      assert.equal((await of(first.code)).total, 390);
      // Kept apart, it is a booking of its own; the next question is about the latest one.
      const apart = await make([4]); assert.notEqual(apart.code, first.code);
      assert.equal((await make([5], { ask: true })).same.code, apart.code);
      // Paid, or with a slip that was sent: closed for more.
      await send('POST', `/bookings/${(await of(apart.code)).id}/pay`, { method: 'cash' });
      await q("UPDATE speed_bookings SET slip = 'x' WHERE code = $1", [first.code]);
      assert.equal((await make([5], { join: apart.code })).status, 409);
      const own = await make([5], { ask: true }); assert.equal(own.status, 200); assert.ok(![first.code, apart.code].includes(own.code));
    });
    await t.test('a customer is asked only about bookings made on their phone or under their sign-in', async () => {
      const T = (await trips(day(15)))[0], path = `${pub}/trips/${T.id}/bookings`, make = (seats, more) => post(path, booking(seats, { name: 'Hass', mobile: '7809090', ...more }));
      const first = await make([1]); assert.equal(first.status, 200);
      for(const more of [{ ask: true }, { ask: true, codes: ['AAAAAA'] }]){ const r = await make([2], more); assert.deepEqual([r.status, r.same], [200, undefined]); await post(`${pub}/tickets/${r.code}/cancel`, {}); }
      assert.equal((await make([2], { join: first.code })).status, 409);
      const asked = await make([2], { ask: true, codes: [first.code] }); assert.deepEqual([asked.status, asked.same.code], [409, first.code]);
      const added = await make([2], { join: first.code, codes: [first.code] }); assert.deepEqual([added.status, added.code], [200, first.code]);
      const { ticket } = await get(`${pub}/tickets/${first.code}`); assert.deepEqual([ticket.total, ticket.people.length, ticket.status, !!ticket.keepUntil], [260, 2, 'held', true]);
      await post(`${pub}/tickets/${first.code}/cancel`, {});
    });
    await t.test('moving to other seats or another trip', async () => {
      const paid = await send('POST', `/trips/${T1.id}/bookings`, booking([6], { method: 'cash' })), id = (await open(T1.id)).bookings.find(b => b.code === paid.code).id;
      const other = (await trips(day(4)))[0], back = (await trips(day(4)))[1];
      assert.equal((await send('POST', `/bookings/${id}/move`, { tripId: T1.id, seats: ['1'] })).taken, true);
      assert.equal((await send('POST', `/bookings/${id}/move`, { tripId: back.id, seats: ['1'] })).status, 400);
      assert.equal((await send('POST', `/bookings/${id}/move`, { tripId: other.id, seats: ['3'] })).status, 200);
      assert.deepEqual((await q('SELECT trip_id, seat FROM speed_seats WHERE booking_id = $1', [id])).map(x => [x.trip_id, x.seat]), [[other.id, '3'], [other.id, '3']]);
      assert.equal((await get(`${pub}/tickets/${paid.code}`)).trip.day, day(4));
    });
    await t.test('islands with the same name are told apart by their atoll', async () => {
      const rules = require('../booking-rules'), page = require('fs').readFileSync(require('path').join(__dirname, '..', 'app', 'app.js'), 'utf8');
      const atolls = Function(`${page.match(/const MALDIVES_ATOLLS = \{[\s\S]*?\n\};/)[0]} return MALDIVES_ATOLLS;`)(), all = {};
      for(const [atoll, names] of Object.entries(atolls)) for(const n of names) if(!atolls[n]) (all[n] = all[n] || []).push(atoll);
      assert.deepEqual(rules.TWINS, Object.fromEntries(Object.entries(all).filter(([, x]) => x.length > 1)));
      const way = stops => ({ stops, fares: { '0-1': { local: 100 } } }), put = (stops, id = 'route-twin') => send('PUT', `/routes/${id}`, way(stops));
      const none = await put(['Male', 'Maalhos']);
      assert.equal(none.status, 400); assert.match(none.error, /Maalhos \(Baa\)/);
      assert.equal((await put(['Male', 'Maalhos (Nowhere)'])).status, 400);
      // A route and its trips from before atolls: the owner fills it in, and they all get it.
      const old = JSON.stringify({ ...way(['Male', 'Maalhos']), childPct: 100, parcel: 0 }), org = (await q('SELECT organization_id FROM boats WHERE id = $1', [S1.boatId]))[0].organization_id;
      await q('INSERT INTO speed_routes (id, organization_id, data, ahead, back) VALUES ($1, $2, $3, $3, $4)', ['route-twin', org, old, JSON.stringify({ ...way(['Maalhos', 'Male']), childPct: 100, parcel: 0 })]);
      const added = await send('POST', '/trips', { id: 'trip-twin-1', boatId: S1.boatId, routeId: 'route-twin', back: false, day: day(9), leaves: '05:10' });
      assert.equal(added.status, 200, JSON.stringify(added));
      assert.equal((await put(['Male', 'Maalhos'])).status, 200); // only the prices, from an older page
      assert.equal((await put(['Male', 'Goidhoo (Baa)'])).status, 200); // another island, and back again
      assert.equal((await put(['Male', 'b. maalhos(baa)'])).status, 200);
      assert.deepEqual((await q("SELECT run FROM speed_trips WHERE route_id = 'route-twin'")).map(x => x.run.stops[1]), ['Maalhos (Baa)']);
      const find = async to => (await get(`${pub}/trips?from=Male&to=${encodeURIComponent(to)}&day=${day(9)}`)).trips.length;
      assert.deepEqual([await find('Maalhos (Baa)'), await find('Maalhos (Alifu Alifu)'), await find('Maalhos')], [1, 0, 0]);
      assert.ok(rules.sameStop('Maalhos', 'Maalhos (Baa)') && !rules.sameStop('Maalhos (Alifu Alifu)', 'Maalhos (Baa)') && !rules.sameStop('Male', 'Maalhos'));
      await send('DELETE', '/routes/route-twin');
    });
    await t.test('a changed price or time leaves sold tickets alone', async () => {
      const before = (await open(T1.id)).bookings[0].total;
      await send('PUT', '/routes/route-one', { ...route, fares: { ...route.fares, '0-2': { local: 500, usd: 50 } } });
      const after = await open(T1.id);
      assert.deepEqual([after.bookings[0].total, after.trip.fares['0-2'].local], [before, 500]);
      const other = await send('PUT', '/routes/route-one', { ...route, stops: ['Malé', 'Gulhi', 'Maafushi'] });
      assert.ok(other.status === 200 && other.kept > 0);
      assert.deepEqual((await open(T1.id)).trip.stops, after.trip.stops, 'the islands of a booked trip stay');
      assert.equal((await send('PUT', '/routes/route-one', { ...route, fares: { ...route.fares, '0-2': { local: 500, usd: 50 } } })).status, 200);
      await send('PUT', '/schedules/plan-one-x', { boatId: S1.boatId, routeId: 'route-one', days: [0, 1, 2, 3, 4, 5, 6], leaves: '15:00', from: today });
      assert.equal((await trips()).find(x => x.id === T1.id).leaves, H1);
      assert.ok((await trips(day(6))).some(x => x.leaves === '15:00'));
    });
    await t.test('a cancelled trip stays cancelled and says what to give back', async () => {
      assert.equal((await send('POST', `/trips/${T1.id}/cancel`, {}, S1.staff)).status, 403);
      assert.equal((await send('POST', `/trips/${T1.id}/cancel`)).status, 200);
      const x = await open(T1.id), lost = x.bookings.filter(b => b.paidAt);
      assert.ok(lost.length && lost.every(b => b.status === 'cancelled' && b.refund === b.total));
      assert.equal(x.taken.length, 0);
      assert.equal((await send('POST', `/trips/${T1.id}/bookings`, booking([5]))).status, 409);
      assert.equal((await trips()).find(y => y.id === T1.id).status, 'cancelled');
    });
    await t.test('a trip nobody marked as leaving is cancelled an hour after its time', async () => {
      const at = n => { const x = new Date(Date.now() + 5 * 3600000 - n * 60000).toISOString(); return [x.slice(0, 10), x.slice(11, 16)]; }, set = (id, n) => q('UPDATE speed_trips SET day = $1, leaves = $2 WHERE id = $3', [...at(n), id]);
      const state = async id => { const x = (await open(id)).trip; return [x.status, x.missed]; };
      for(const [id, h] of [['trip-miss-1', '04:11'], ['trip-miss-2', '04:12']]) assert.equal((await send('POST', '/trips', { id, boatId: S1.boatId, routeId: 'route-one', day: day(6), leaves: h })).status, 200);
      await set('trip-miss-1', 59); await set('trip-miss-2', 61);
      assert.deepEqual([await state('trip-miss-1'), await state('trip-miss-2')], [['open', false], ['cancelled', true]]);
      assert.equal((await send('POST', '/trips/trip-miss-2/next', { step: 0 })).status, 409);
      // On again at a new time: a new trip, not marked.
      const r = await send('POST', '/trips/trip-miss-2/reschedule', { day: day(6), leaves: '04:13' }); assert.equal(r.status, 200); assert.deepEqual(await state(r.id), ['open', false]);
      // Not to be added for a time that long ago.
      if(at(61)[0] === today) assert.equal((await send('POST', '/trips', { id: 'trip-miss-3', boatId: S1.boatId, routeId: 'route-one', day: today, leaves: at(61)[1] })).status, 400);
      for(const id of ['trip-miss-1', r.id]) assert.equal((await send('POST', `/trips/${id}/cancel`)).status, 200);
      assert.deepEqual(await state('trip-miss-1'), ['cancelled', false]);
    });
    await t.test('a cancelled trip goes after all, with the same people', async () => {
      const again = (id, body, token) => send('POST', `/trips/${id}/reschedule`, body || {}, token), was = await open(T1.id), later = new Date(Date.parse(was.trip.day) + 864e5).toISOString().slice(0, 10);
      assert.equal((await again(T1.id, {}, S1.staff)).status, 403);
      assert.equal((await again(T2.id, { day: later, leaves: '03:33' })).status, 409);
      assert.equal((await again(T1.id, { day: '2020-01-01', leaves: '10:00' })).status, 400);
      const crew = JSON.stringify({ add: [], off: ['somebody'], at: {} }); await q('UPDATE speed_trips SET crew = $1 WHERE id = $2', [crew, T1.id]);
      // At another time: a new trip, and the cancelled one stays as it was.
      const moved = await Promise.all([1, 2].map(() => again(T1.id, { day: later, leaves: '03:33' })));
      assert.deepEqual(moved.map(r => r.status), [200, 200]); assert.equal(moved[0].id, moved[1].id); assert.notEqual(moved[0].id, T1.id);
      const n = await open(moved[0].id);
      assert.deepEqual([n.trip.status, n.trip.day, n.trip.leaves, n.trip.stops, n.bookings.length, (await open(T1.id)).trip.status], ['open', later, '03:33', was.trip.stops, 0, 'cancelled']);
      assert.deepEqual((await q('SELECT crew FROM speed_trips WHERE id = $1', [n.trip.id]))[0].crew.off, ['somebody']);
      assert.equal((await send('POST', `/trips/${n.trip.id}/cancel`)).status, 200);
      // At its own: the same trip. Its bookings stay cancelled and its seats are free.
      const r = await again(T1.id); assert.deepEqual([r.status, r.id, (await again(T1.id)).status], [200, T1.id, 200]);
      const x = await open(T1.id);
      assert.deepEqual([x.trip.status, x.taken.length], ['open', 0]); assert.ok(x.bookings.every(b => b.status === 'cancelled') && x.bookings.length === was.bookings.length);
      await new Promise(r => setTimeout(r, 300)); assert.ok((await get('/api/notices', S1.manager)).list.some(y => /trip is on again/.test(y.title)));
      await send('POST', `/trips/${T1.id}/cancel`);
      // Another trip has its time by now, or the time has passed.
      await q("INSERT INTO speed_trips (id, organization_id, boat_id, route_id, back, run, day, leaves) SELECT 'again-other', organization_id, boat_id, route_id, back, run, day, leaves FROM speed_trips WHERE id = $1", [T1.id]);
      assert.match((await again(T1.id)).error, /already has a trip/);
      await q("DELETE FROM speed_trips WHERE id = 'again-other'");
      await q("UPDATE speed_trips SET day = '2020-01-01' WHERE id = $1", [T1.id]); assert.equal((await again(T1.id)).status, 400);
      await q('UPDATE speed_trips SET day = $1, crew = NULL WHERE id = $2', [was.trip.day, T1.id]);
    });
    await t.test('parcels', async () => {
      const parcel = { id: 'parcel-one-x', from: 0, to: 1, sender: 'A', senderMobile: '7770001', receiver: 'B', receiverMobile: '7770002', what: 'Papers', price: 40 };
      assert.equal((await send('POST', `/trips/${T2.id}/parcels`, { ...parcel, what: '' }, S1.staff)).status, 400);
      const { code } = await send('POST', `/trips/${T2.id}/parcels`, parcel, S1.staff);
      assert.equal((await send('POST', '/parcels/parcel-one-x', { status: 'arrived' }, S1.staff)).status, 200);
      assert.equal((await send('POST', '/parcels/parcel-one-x', { status: 'loaded' }, S1.staff)).status, 403);
      const seen = await get(`${pub}/tickets/${code}`);
      assert.deepEqual([seen.parcel.status, /7770001|7770002/.test(JSON.stringify(seen))], ['arrived', false]);
      await send('POST', '/parcels/parcel-one-x', { method: 'cash' }, S1.staff);
    });
    await t.test('people of one boat see only that boat, and nobody else sees either', async () => {
      const id = (await post('/api/boat-requests', { requestedBoatName: 'Second fast', kind: 'speedboat' }, S1.token)).boatId;
      await call('PUT', `/api/fleet/${id}/details`, { token: S1.token, body: { passengers: 6 } });
      await call('PUT', `/api/speed/${id}/seats`, { token: S1.token, body: seats });
      await send('POST', '/trips', { id: 'trip-second-x', boatId: id, routeId: 'route-one', day: tomorrow, leaves: '09:00' });
      const sale = await send('POST', '/trips/trip-second-x/bookings', booking([1], { method: 'cash' }));
      assert.equal((await trips()).some(x => x.id === 'trip-second-x'), true);
      assert.equal((await trips(tomorrow, S1.staff)).some(x => x.id === 'trip-second-x'), false);
      assert.equal((await send('GET', '/trips/trip-second-x', undefined, S1.manager)).status, 404);
      assert.equal((await send('POST', '/trips', { id: 'trip-other-xx', boatId: id, routeId: 'route-one', day: tomorrow, leaves: '10:00' }, S1.manager)).status, 400);
      const X = await signUp({ ownerType: 'speedboat' }), path = `/api/speed/${X.boatId}`;
      assert.equal((await get(`${path}/trips/trip-second-x`, X.token)).status, 404);
      assert.equal((await post(`${path}/bookings/${(await open('trip-second-x')).bookings[0].id}/cancel`, {}, X.token)).status, 404);
      assert.equal((await post(`${path}/trips/trip-second-x/scan`, { code: sale.code }, X.token)).status, 404);
      assert.equal((await get(`${path}/find?q=${sale.code}`, X.token)).bookings.length, 0);
      assert.equal((await send('GET', `/find?q=${sale.code}`)).bookings.length, 1);
      assert.equal((await call('PUT', `${path}/routes/route-one`, { token: X.token, body: route })).status, 409);
    });
    await t.test('tourists pay in USD, kept apart from the MVR', async () => {
      const month = async () => (await get(`/api/money/${S1.boatId}/${today.slice(0, 7)}`, S1.token)).total;
      const trip = (await trips(day(8)))[0], before = await month();
      const { code } = await send('POST', `/trips/${trip.id}/bookings`, booking([1, 2], { method: 'cash', people: [{ name: 'L', seat: '1' }, { name: 'T', seat: '2', visitor: true }] }));
      const b = (await open(trip.id)).bookings.find(x => x.code === code), after = await month();
      assert.deepEqual([b.totalUsd, b.people.map(p => p.usd)], [50, [false, true]]);
      assert.deepEqual([after.tickets - before.tickets, after.usd - before.usd, after.profit - before.profit], [b.total, 50, b.total]);
      assert.equal((await send('POST', `/bookings/${b.id}/cancel`, { refund: 0, refundUsd: 51 })).status, 400);
      assert.equal((await send('POST', `/bookings/${b.id}/cancel`, { refund: 0, refundUsd: 30 })).status, 200);
      assert.deepEqual((await send('GET', '')).refunds.filter(x => x.code === code).map(x => [x.refund, x.refundUsd]), [[0, 30]]);
      assert.equal((await month()).usd - before.usd, 20);
      await send('POST', `/bookings/${b.id}/refunded`);
      assert.equal((await send('GET', '')).refunds.some(x => x.code === code), false);
    });
    await t.test('money adds up', async () => {
      await post(`/api/fleet/${S1.boatId}/entries`, { id: 'fuel-speed-1', kind: 'fuel', data: { litres: 10, total: 166 } }, S1.token);
      await call('PUT', `/api/money/${S1.boatId}/costs/cost-one-x`, { token: S1.token, body: { kind: 'harbour', amount: 25, day: today, costBoat: S1.boatId, tripId: 'trip-now-xx' } });
      assert.equal((await call('PUT', `/api/money/${S1.boatId}/costs/cost-two-x`, { token: S1.token, body: { kind: 'harbour', amount: 25, day: today, costBoat: A.boatId } })).status, 400);
      const m = await get(`/api/money/${S1.boatId}/${today.slice(0, 7)}`, S1.token);
      const [sum] = await q("SELECT sum(total - refund)::float8 n FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.organization_id = $1 AND paid_at IS NOT NULL", [S1.organizationId]);
      assert.deepEqual([m.total.tickets, m.total.parcels, m.total.fuel, m.total.other], [sum.n, 40, 166, 25]);
      assert.equal(m.total.profit, Math.round((sum.n + 40 - 191) * 100) / 100);
      const trip = m.trips.find(x => x.id === 'trip-now-xx');
      assert.deepEqual([trip.income, trip.costs, trip.left], [100, 25, 75]);
    });
  });

  await t.test('everybody is told what concerns them, in the app and on their phone', async () => {
    const F = await crew(await signUp({ ownerType: 'speedboat' })), base = `/api/speed/${F.boatId}`, staff = `/api/staff/${F.boatId}/people`, day = n => new Date(Date.now() + 5 * 3600000 + n * 86400000).toISOString().slice(0, 10);
    const ok = async (...x) => { const r = await call(...x); assert.equal(r.status, 200, `${x[1]} ${r.error}`); return r; }, own = (method, p, body) => ok(method, base + p, { token: F.token, body });
    const settle = () => new Promise(r => setTimeout(r, 250));
    const list = async token => { await settle(); return (await get('/api/notices', token)).list.map(x => x.title); };
    const phoneOf = (name, more = {}) => ({ subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + name, keys: { p256dh: 'BPublicKeyOfThisPhone', auth: 'secretOfPhone' }, ...more } });
    const connect = (name, token) => post('/api/push/device', phoneOf(name), token);
    // The key is made once and stays; the private half never leaves.
    const { key } = await get('/api/push/key');
    assert.match(key, /^[\w-]{87}$/);
    const [kept] = await q('SELECT * FROM push_keys');
    assert.equal(kept.public_key, key); assert.match(kept.private_key, /^enc:/);
    // Only for people signed in, and only to real push services.
    assert.deepEqual([(await get('/api/notices')).status, (await connect('x')).status, (await get('/api/notices', admin)).none], [401, 401, true]);
    for(const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com:8443/x', 'https://notfcm.googleapis.com.evil.example/', 7]) assert.equal((await post('/api/push/device', phoneOf('', { endpoint }), F.token)).status, 400, endpoint);
    assert.equal((await post('/api/push/device', phoneOf('nokeys', { keys: {} }), F.token)).status, 400);
    // The people: a captain with a number, office staff, a manager, the crew.
    await ok('POST', staff, { token: F.token, body: { id: 'tell-captain', name: 'Cap', mobile: '7604411', job: 'captain', boatId: F.boatId } });
    await post('/api/staff-signin/start', { mobile: '7604411' });
    const capIn = async () => (await post('/api/staff-signin/pin', { mobile: '7604411', pin: '482915' })).token;
    let cap = (await post('/api/staff-signin/code', { mobile: '7604411', code: texts().pop().code, pin: '482915' })).token;
    assert.deepEqual(await list(cap), [`You are assigned to ${(await q('SELECT name FROM boats WHERE id = $1', [F.boatId]))[0].name}`]);
    const bee = (await post('/api/staff-login/' + F.boatId, { pin: '2222' })).token, all = (await get(`/api/staff/${F.boatId}`, F.token)).people, office = all.find(x => x.name === 'Bee');
    await ok('PUT', `${staff}/${office.id}`, { token: F.token, body: { name: 'Bee', job: 'office', boatId: F.boatId } });
    for(const [name, token] of [['owner', F.token], ['manager', F.manager], ['office', bee], ['cap', cap], ['crew', F.staff], ['owner-gone', F.token]]) assert.equal((await connect(name, token)).status, 200);
    // A trip today, added by the owner: the crew hears about it.
    await own('PUT', '/seats', { port: { rows: 2, cols: 2 }, star: { rows: 2, cols: 2 }, off: [], passengers: 8 });
    await own('PUT', '/routes/tell-route', { stops: ['Male', 'Maafushi', 'Gulhi'], fares: { '0-1': { local: 100, usd: 20 }, '1-2': { local: 50, usd: 8 }, '0-2': { local: 130, usd: 25 } }, childPct: 50 });
    await setSettings(F, x => { x.bankAccountName = 'K'; x.bankAccountNumber = '7730000111'; });
    const tripIs = (id, d, leaves) => own('POST', '/trips', { id, boatId: F.boatId, routeId: 'tell-route', day: d, leaves });
    await tripIs('tell-trip-1', day(0), '23:59');
    assert.deepEqual([(await list(cap))[0], (await list(F.staff))[0], (await list(F.token)).length], ['New trip: Male to Gulhi', 'New trip: Male to Gulhi', 0]);
    // The customer: seats booked, slip refused, ticket issued.
    let n = 0;
    const booking = (seats, more = {}) => ({ id: `tell-book-${++n}`, from: 0, to: 2, name: 'Sana', mobile: '7604422', people: seats.map(x => ({ name: 'P' + x, seat: String(x) })), ...more });
    const one = booking([1, 2]), { code } = await own('POST', '/trips/tell-trip-1/bookings', one);
    await own('POST', '/trips/tell-trip-1/bookings', one); // sent again: told once
    await post('/api/customer/start', { mobile: '7604422' });
    const sana = (await post('/api/customer/code', { mobile: '7604422', code: texts().pop().code, pin: '482916', name: 'Sana' })).token;
    assert.equal((await connect('sana', sana)).status, 200);
    assert.deepEqual(await list(sana), ['Seats booked for you']);
    const slip = () => ok('POST', `/api/public/speed/tickets/${code}/slip`, { token: sana, body: { photo: 'data:image/png;base64,AAAA' } });
    await slip();
    for(const token of [F.token, F.manager, bee]) assert.equal((await list(token))[0], 'Payment slip to check');
    assert.equal((await list(F.staff))[0], 'New trip: Male to Gulhi'); // not the crew
    await own('POST', `/bookings/${one.id}/refuse`); await settle(); await slip();
    await own('POST', `/bookings/${one.id}/pay`, { method: 'transfer' }); await own('POST', `/bookings/${one.id}/pay`, { method: 'transfer' });
    assert.deepEqual(await list(sana), ['Ticket issued', 'Payment slip not accepted', 'Seats booked for you']);
    const last = pushed('sana').pop();
    assert.deepEqual([last.title, last.url, /2 seats/.test(last.body)], ['Ticket issued', `/customer/#t/${code}`, true]);
    assert.equal(pushed('sana').length, 2); // the phone was connected after the first
    // Read, and what comes later is new.
    let mine = await get('/api/notices', sana);
    assert.equal(mine.unseen, 3);
    await ok('POST', '/api/notices/seen', { token: sana, body: { id: mine.list[1].id } });
    mine = await get('/api/notices', sana); assert.deepEqual([mine.unseen, mine.list.map(x => x.isNew)], [1, [true, false, false]]);
    await ok('POST', '/api/notices/seen', { token: sana, body: { id: 9e9 } });
    assert.equal((await get('/api/notices', sana)).unseen, 0);
    // Boarding is completed with the last passenger, once.
    const two = booking([3], { mobile: '7604433', method: 'cash' }); await own('POST', '/trips/tell-trip-1/bookings', two);
    await q("UPDATE speed_trips SET leaves = $1 WHERE id = 'tell-trip-1'", [new Date(Date.now() + 5 * 3600000).toISOString().slice(11, 16)]);
    const board = (id, on = true) => own('POST', `/bookings/${id}/board`, { on }), leads = [F.token, F.manager, bee], name = (await q('SELECT name FROM boats WHERE id = $1', [F.boatId]))[0].name;
    await board(one.id);
    assert.equal((await list(F.token)).some(x => /boarding completed/.test(x)), false);
    await board(two.id); await settle(); await board(two.id, false); await board(two.id);
    for(const token of leads) assert.equal((await list(token)).filter(x => x === `${name}: boarding completed`).length, 1);
    assert.match(pushed('owner').pop().body, /^All 3 passengers are on board at Male\./);
    // Departed and arrived.
    for(const step of [0, 1]) { await own('POST', '/trips/tell-trip-1/next', { step }); await settle(); }
    for(const token of leads) assert.deepEqual((await list(token)).slice(0, 2), [`${name} arrived at Maafushi`, `${name} departed from Male`]);
    for(const who of ['owner', 'manager', 'office']) assert.match(pushed(who).find(x => /departed/.test(x.title)).body, /3 of 3 passengers on board\.$/, who);
    assert.equal(pushed('crew').some(x => /departed|boarding/.test(x.title)), false);
    assert.equal((await q("SELECT count(*)::int n FROM push_devices WHERE endpoint LIKE '%owner-gone'"))[0].n, 0); // a phone that is gone is dropped
    // For one trip only.
    await tripIs('tell-trip-2', day(3), '10:00');
    const late = booking([1], { method: 'cash' }); await own('POST', '/trips/tell-trip-2/bookings', late);
    await own('PUT', '/trips/tell-trip-2/crew', { out: 'tell-captain' });
    assert.equal((await list(cap))[0], 'You are off a trip');
    await own('PUT', '/trips/tell-trip-2/crew', { in: 'tell-captain', sure: true });
    assert.equal((await list(cap))[0], 'You are assigned to a trip');
    // Another time, then cancelled: customers, crew, and those who did not do it.
    const before = (await list(F.token)).length;
    await own('PUT', '/trips/tell-trip-2/time', { leaves: '11:30' }); await settle();
    await own('PUT', '/trips/tell-trip-2/time', { leaves: '11:30' }); await settle(); // no change: nothing to tell
    assert.deepEqual([(await list(sana)).slice(0, 2), (await list(cap))[0], (await list(F.manager))[0]], [['Your trip leaves at another time', 'Ticket issued'], `${name}: trip now leaves at 11:30`, `${name}: trip now leaves at 11:30`]);
    await own('POST', '/trips/tell-trip-2/cancel', { reason: 'Bad weather.' });
    assert.deepEqual([(await list(sana))[0], (await list(cap))[0], (await list(F.token)).length], ['Your paid trip is cancelled', `${name}: trip cancelled`, before]);
    assert.match(pushed('sana').pop().body, /^Your paid trip to .+ from .+ on .+ at 11:30 is cancelled due to bad weather\. Do you want to reschedule or take a refund\?/);
    await q("UPDATE speed_trips SET status = 'done', done_at = now() WHERE id = 'tell-trip-1'");
    // Moved to another boat: signed out there, and the phone still says so.
    const other = (await post('/api/boat-requests', { requestedBoatName: 'Second ' + F.boatId, kind: 'speedboat' }, F.token)).boatId;
    const move = (from, boatId) => ok('PUT', `${staff}/tell-captain/boat`, { token: F.token, body: { from, boatId } });
    await move(F.boatId, other); await settle();
    assert.equal((await get('/api/notices', cap)).status, 401);
    assert.equal(pushed('cap').pop().title, 'You are assigned to Second ' + F.boatId);
    cap = await capIn(); assert.equal((await list(cap))[0], 'You are assigned to Second ' + F.boatId);
    await ok('PUT', `/api/staff/${other}/people/tell-captain/boat`, { token: F.token, body: { from: other, boatId: null } }); await settle();
    assert.equal(pushed('cap').pop().title, 'You are off Second ' + F.boatId);
    await ok('PUT', `/api/staff/${F.boatId}/people/tell-captain/boat`, { token: F.token, body: { from: null, boatId: F.boatId } });
    // Leave: asked by them, decided by the owner. Office staff don\u2019t see it.
    cap = await capIn();
    await ok('POST', `/api/staff/${F.boatId}/leave`, { token: cap, body: { id: 'tell-leave-1', kind: 'annual', from: day(20), to: day(22) } });
    assert.deepEqual([(await list(F.token))[0], (await list(F.manager))[0]], ['Cap asks for leave', 'Cap asks for leave']);
    assert.equal((await list(bee)).includes('Cap asks for leave'), false);
    await ok('POST', `/api/staff/${F.boatId}/leave/tell-leave-1/decide`, { token: F.manager, body: { approve: true } });
    assert.equal((await list(cap))[0], 'Your leave is approved');
    // Another person on the same phone: the one before gets nothing more there.
    await connect('cap', F.token);
    assert.equal((await q("SELECT string_agg(who, ',') w FROM push_devices WHERE endpoint LIKE '%/cap'"))[0].w, `owner:${F.organizationId}`);
    // Signed out, switched off, or a new PIN: no more messages.
    const phones = async who => (await q('SELECT count(*)::int n FROM push_devices WHERE who = $1', [who]))[0].n;
    await post('/api/logout', {}, sana); assert.equal(await phones('customer:7604422'), 0);
    await connect('cap', cap); await post(`${staff}/tell-captain/pin`, {}, F.token); assert.equal(await phones('person:tell-captain'), 0);
    await post('/api/push/off', phoneOf('manager').subscription); assert.equal(pushed('manager').length > 0 && (await q("SELECT count(*)::int n FROM push_devices WHERE endpoint LIKE '%/manager'"))[0].n, 0);
    // Booked without signing in: that ticket is followed.
    await tripIs('tell-trip-3', day(4), '10:00'); await q("UPDATE organizations SET sells = 'yes' WHERE id = $1", [F.organizationId]);
    const open = booking([2], { mobile: '7604444' }), bought = await post('/api/public/speed/trips/tell-trip-3/bookings', open); assert.equal(bought.status, 200, bought.error);
    assert.equal((await list(F.token))[0], 'New booking');
    assert.equal((await post(`/api/public/speed/tickets/${bought.code}/push`, phoneOf('visitor'))).status, 200);
    assert.equal((await post(`/api/public/speed/tickets/${code}/push`, phoneOf('visitor'))).status, 404); // the boat booked that one
    await own('POST', `/bookings/${open.id}/pay`, { method: 'cash' }); await settle();
    assert.deepEqual(pushed('visitor').map(x => x.title), ['Ticket issued']);
  });
  await t.test('a cargo boat that departs, arrives and finishes', async () => {
    const F = await crew(await signUp()), save = async value => { const now = await get(F.data + 'trips', F.token); assert.equal((await put(F.data + 'trips', value, F.token, now.version)).status, 200); await new Promise(r => setTimeout(r, 250)); };
    const titles = async token => (await get('/api/notices', token)).list.map(x => x.title), [{ name }] = await q('SELECT name FROM boats WHERE id = $1', [F.boatId]);
    await save([trip()]); await save([trip({ departed: true })]); await save([trip({ departed: true })]);
    await save([trip({ departed: true, arrivedIsland: 'Hulhumale' })]); await save([trip({ departed: true, arrivedIsland: 'Hulhumale', finished: true })]);
    for(const token of [F.token, F.manager]) assert.deepEqual((await titles(token)).filter(x => !/New trip/.test(x)), [`${name} finished its trip`, `${name} arrived at Hulhumale`, `${name} departed from Male`]);
    assert.deepEqual(await titles(F.staff), [`New trip on ${name}`]);
  });

  await t.test('a trip whose crew was put on another boat needs somebody else', async () => {
    const G = await signUp(), wait = () => new Promise(r => setTimeout(r, 2200)), at = new Date(Date.now() + 5 * 3600000 + 25 * 60000).toISOString(), date = at.slice(0, 10), org = (await q('SELECT organization_id AS id FROM boats WHERE id = $1', [G.boatId]))[0].id;
    await q("INSERT INTO boats (id,organization_id,name,is_primary) VALUES ('gap-two',$1,'Second',false)", [org]);
    for(const [id, job] of [['gap-captain-1', 'captain'], ['gap-sailor-1', 'crew']]) assert.equal((await post(`/api/staff/${G.boatId}/people`, { id, name: id, job, boatId: G.boatId }, G.token)).status, 200);
    const save = async (boat, id) => assert.equal((await put(`/api/data/${boat}/trips`, [trip({ id, date, departureTime: at.slice(11, 16) })], G.token)).status, 200);
    await save(G.boatId, 'gap-trip'); await save('gap-two', 'gap-other'); await wait();
    const asks = async () => (await get('/api/notices', G.token)).list.filter(x => /assign staff/i.test(x.title));
    assert.equal((await asks()).length, 0);
    assert.equal((await call('PUT', '/api/cargo/gap-two/trips/gap-other/crew', { token: G.token, body: { in: 'gap-sailor-1' } })).status, 200); await wait();
    const [ask, ...rest] = await asks();
    assert.match(ask.title, /leaves in 2\d minutes: assign staff$/); assert.match(ask.body, /^gap-sailor-1 \(crew\) is on Second/); assert.equal(ask.url, `/fleet/#go/${G.boatId}/gap-trip`);
    assert.equal(rest.length, 0);
    // Meanwhile off their own boat's trip, wherever it shows; put back on by name, or when they leave the other one.
    const sails = async (boat, trip) => (await get(`/api/cargo/${boat}`, G.token)).trips.find(x => x.id === trip).people.map(p => p.id).filter(x => /^gap/.test(x)).sort();
    const put1 = (boat, trip, body) => call('PUT', `/api/cargo/${boat}/trips/${trip}/crew`, { token: G.token, body });
    assert.deepEqual([await sails(G.boatId, 'gap-trip'), await sails('gap-two', 'gap-other')], [['gap-captain-1'], ['gap-sailor-1']]);
    const { crew: card } = (await get('/api/fleet', G.token)).boats.find(b => b.id === G.boatId);
    // Whoever is on another island than where a trip starts.
    const later = async (from, to) => { const v = (await get('/api/data/gap-two/trips', G.token)); assert.equal((await put('/api/data/gap-two/trips', [...v.value.filter(x => x.id === 'gap-other'), trip({ id: 'gap-later', active: false, origin: from, destinations: [to], date: new Date(Date.parse(date) + 864e5).toISOString().slice(0, 10), departureTime: '08:00' })], G.token, v.version)).status, 200); return get('/api/cargo/gap-two/trips/gap-later/crew', G.token); };
    let there = await later('Male', 'Hulhumale'); assert.deepEqual([there.where, there.from], [{ 'gap-captain-1': 'Hulhumale', 'gap-sailor-1': 'Hulhumale' }, 'Male']);
    there = await later('Hulhumale', 'Male'); assert.deepEqual(there.where, {});
    assert.deepEqual(card.find(p => p.name === 'gap-sailor-1').lent, { boatName: 'Second', from: date, to: date });
    const shown = await get(`/api/cargo/${G.boatId}/trips/gap-trip/crew`, G.token);
    assert.deepEqual([shown.on.includes('gap-sailor-1'), shown.off, shown.goes['gap-sailor-1'].map(x => x.boatName)], [false, ['gap-sailor-1'], ['Second']]);
    assert.equal((await put1(G.boatId, 'gap-trip', { in: 'gap-sailor-1' })).status, 200);
    assert.deepEqual([await sails(G.boatId, 'gap-trip'), await sails('gap-two', 'gap-other')], [['gap-captain-1', 'gap-sailor-1'], ['gap-sailor-1']]);
    assert.equal((await put1(G.boatId, 'gap-trip', { out: 'gap-sailor-1' })).status, 200);
    assert.equal((await put1('gap-two', 'gap-other', { out: 'gap-sailor-1' })).status, 200);
    assert.equal((await put1(G.boatId, 'gap-trip', { in: 'gap-sailor-1' })).status, 200);
    assert.deepEqual([await sails(G.boatId, 'gap-trip'), await sails('gap-two', 'gap-other')], [['gap-captain-1', 'gap-sailor-1'], []]);
  });

  await t.test('staff follow the boat they are put on, and one trip elsewhere before that', async () => {
    const G = await signUp(), T0 = Date.now() + 5 * 3600000, day = n => new Date(T0 + n * 864e5).toISOString().slice(0, 10), org = (await q('SELECT organization_id AS id FROM boats WHERE id = $1', [G.boatId]))[0].id, A = G.boatId, B = 'follow-b', C = 'follow-c', id = 'follow-sailor';
    for(const [x, name] of [[B, 'Follow B'], [C, 'Follow C']]) await q("INSERT INTO boats (id,organization_id,name,is_primary) VALUES ($1,$2,$3,false)", [x, org, name]);
    assert.equal((await post(`/api/staff/${A}/people`, { id, name: 'Sam', job: 'crew', boatId: A }, G.token)).status, 200);
    const way = (tripId, n, from, to, more) => trip({ id: tripId, active: false, date: day(n), departureTime: '08:00', origin: from, destinations: [to], ...more });
    const save = async (boat, list) => { const x = await get(`/api/data/${boat}/trips`, G.token); assert.equal((await put(`/api/data/${boat}/trips`, list, G.token, x.version)).status, 200); };
    await save(A, [way('fa1', 1, 'Male', 'Feridhoo'), way('fa2', 6, 'Male', 'Feridhoo')]);
    await save(B, [way('fb1', 1, 'Male', 'Maalhos (Baa)'), way('fb2', 3, 'Male', 'Maalhos (Baa)'), way('fb3', 6, 'Male', 'Maalhos (Baa)')]);
    await save(C, [way('fc1', 3, 'Male', 'Himandhoo'), way('fc2', 4, 'Himandhoo', 'Male')]);
    const on = async () => { const out = []; for(const boat of [A, B, C]) for(const x of (await get('/api/cargo/' + boat, G.token)).trips) if(x.people.some(p => p.id === id)) out.push(x.id); return out.sort(); };
    const crewOf = (boat, tripId, body) => call('PUT', `/api/cargo/${boat}/trips/${tripId}/crew`, { token: G.token, body });
    const move = async (from, to) => assert.equal((await call('PUT', `/api/staff/${A}/people/${id}/boat`, { token: G.token, body: { from, boatId: to } })).status, 200);
    assert.deepEqual(await on(), ['fa1', 'fa2']);
    // To another boat: all of its trips, and none of the old boat's.
    await move(A, B); assert.deepEqual(await on(), ['fb1', 'fb2', 'fb3']);
    // One trip with a third boat, and back with it: then the own boat again.
    assert.equal((await crewOf(C, 'fc1', { in: id, back: 'fc2' })).status, 200); assert.deepEqual(await on(), ['fb1', 'fb3', 'fc1', 'fc2']);
    // Moved in the meantime: that one trip stays, then the new boat's.
    await move(B, A); assert.deepEqual(await on(), ['fa1', 'fa2', 'fc1', 'fc2']);
    for(const x of ['fc1', 'fc2']) assert.equal((await crewOf(C, x, { out: id })).status, 200);
    // Taken off one trip, then to another boat and back: on all trips again.
    assert.equal((await crewOf(A, 'fa1', { out: id })).status, 200); assert.deepEqual(await on(), ['fa2']);
    await move(A, B); await move(B, A); assert.deepEqual(await on(), ['fa1', 'fa2']);
    // Paid by the trip: the ones made with the boat they were on then.
    assert.equal((await call('PUT', `/api/staff/${A}/people/${id}/pay`, { token: G.token, body: { type: 'trip', rate: 100, local: true } })).status, 200);
    const old = (n, tripId) => way(tripId, -1, 'Male', 'Feridhoo', { departed: true, finished: true, departureTime: n });
    await save(A, [old('00:00', 'fd1'), old('00:01', 'fd2')]);
    const trips = async () => (await get(`/api/staff/${A}/pay/${day(-1).slice(0, 7)}`, G.token)).people.find(p => p.id === id).extra.trips;
    assert.equal(await trips(), 2);
    await move(A, B); assert.equal(await trips(), 2);
    await move(B, null); assert.equal(await trips(), 2);
  });

  await t.test('weekly trips of a cargo boat', async t => {
    const C = await crew(await signUp()), base = `/api/cargo/${C.boatId}`, today = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10), day = n => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10), dow = n => new Date(day(n)).getUTCDay();
    const see = async (token = C.token) => { const r = await get(base, token); assert.equal(r.status, 200, r.error); return r; }, docs = async (token = C.token) => (await get(C.data + 'trips', token)).value || [];
    const send = (method, p, body, token = C.token) => call(method, base + p, { token, body: body || {} });
    const plan = (id, over = {}, token) => send('PUT', '/plans/' + id, { origin: 'Male', destinations: ['Feridhoo', 'Maalhos (Baa)'], days: [dow(2)], loading: '08:00', leaves: '16:00', location: 'T-Jetty', from: today, ...over }, token);
    const crewOn = async id => (await see()).trips.find(x => x.id === id).people.filter(p => p.job === 'crew').map(p => p.name).sort();
    const person = async name => (await get(`/api/staff/${C.boatId}/crew`, C.token)).people.find(p => p.name === name).id;
    const bee = (await post('/api/staff-login/' + C.boatId, { pin: '2222' })).token;
    const D = await signUp({ boatName: 'Else' });

    await t.test('a plan makes the trips of the next 30 days, once', async () => {
      for(const bad of [{ origin: '' }, { destinations: [] }, { destinations: ['Male'] }, { days: [] }, { leaves: '' }, { loading: '17:00' }, { loading: 'x' }, { from: '' }]) assert.equal((await plan('plan-bad-one', bad)).status, 400, JSON.stringify(bad));
      assert.equal((await plan('plan-out-one')).status, 200);
      assert.equal((await plan('plan-back-on', { origin: 'Maalhos (Baa)', destinations: ['Male'], days: [dow(3)], loading: '', leaves: '10:00' }, C.manager)).status, 200);
      const { trips, plans } = await see();
      assert.equal(plans.length, 2);
      assert.deepEqual(trips.map(x => x.day), [2, 3, 9, 10, 16, 17, 23, 24, 30].map(day));
      assert.deepEqual([trips[0].stops, trips[0].loading, trips[0].leaves, trips[0].location, trips[0].cargo], [['Male', 'Feridhoo', 'Maalhos (Baa)'], '08:00', '16:00', 'T-Jetty', 0]);
      assert.deepEqual(trips.map(x => x.active), trips.map((_, i) => i === 0));
      assert.equal((await plan('plan-out-one')).status, 200);
      assert.equal((await docs()).length, 9);
      assert.equal((await send('PUT', '/ahead', { days: 14 })).status, 200);
      assert.deepEqual([(await see()).ahead, (await docs()).length], [14, 4]);
      assert.equal((await send('PUT', '/ahead', { days: 15 })).status, 400);
      assert.equal((await send('PUT', '/ahead', { days: 30 }, C.manager)).status, 200);
      assert.equal((await docs()).length, 9);
      assert.match((await plan('plan-same-time', { days: [dow(2), dow(4)] })).error, /already has a trip/);
      assert.equal((await call('PUT', `/api/cargo/${D.boatId}/plans/plan-out-one`, { token: D.token, body: { origin: 'A', destinations: ['B'], days: [1], leaves: '08:00', from: today } })).status, 403);
      assert.equal((await get('/api/public/boats/' + C.boatId)).trip.date, day(2));
      const card = (await get('/api/fleet', C.token)).boats[0];
      assert.deepEqual([card.status, card.trips.length, card.trips[0].crew.map(p => p.name).sort(), card.trips[0].otherCrew], ['free', 3, ['Ali', 'Bee'], false]);
    });
    await t.test('one trip moves or is cancelled, and stays so', async () => {
      let { trips } = await see();
      assert.equal((await send('PUT', `/trips/${trips[1].id}/time`, { day: day(-1), leaves: '09:00' })).status, 400);
      assert.equal((await send('PUT', `/trips/${trips[1].id}/time`, { day: day(4), leaves: '09:00' }, C.manager)).status, 200);
      assert.equal((await send('POST', `/trips/${trips[0].id}/cancel`)).status, 200);
      assert.equal((await send('POST', `/trips/${trips[0].id}/cancel`)).status, 200, 'sent twice');
      assert.equal((await plan('plan-new-one', { days: [dow(1)], loading: '', leaves: '07:00' })).status, 200);
      const now = (await see()).trips;
      assert.deepEqual(now.slice(0, 3).map(x => [x.day, x.leaves, x.active]), [[day(1), '07:00', true], [day(4), '09:00', false], [day(8), '07:00', false]]);
      assert.equal((await send('DELETE', '/plans/plan-new-one')).status, 200);
      trips = (await see()).trips;
      assert.deepEqual([trips.length, trips[0].day, trips[0].active], [8, day(4), true]);
    });
    await t.test('a cancelled trip goes after all', async () => {
      const first = (await see()).trips.find(x => x.plan && !x.sea && x.day > day(4)), again = (body, token) => send('POST', `/trips/${first.id}/reschedule`, body, token), was = (await docs()).length;
      assert.equal((await again({}, C.token)).status, 200); // not cancelled: nothing to do
      assert.equal((await send('POST', `/trips/${first.id}/cancel`)).status, 200);
      const off = (await see()).cancelled.find(x => x.id === first.id); assert.deepEqual([off.day, off.people.map(p => p.id)], [first.day, first.people.map(p => p.id)]);
      const s = await see(C.staff); assert.deepEqual([s.cancelled, s.past], [undefined, undefined]);
      assert.equal((await again({}, C.staff)).status, 403);
      assert.equal((await again({})).status, 200); assert.equal((await again({})).status, 200);
      const now = await see(), x = now.trips.find(y => y.id === first.id);
      assert.deepEqual([x.day, x.leaves, x.loading, x.plan, x.active, x.people.map(p => p.id)], [first.day, first.leaves, first.loading, first.plan, first.active, first.people.map(p => p.id)]);
      assert.ok(!now.cancelled.some(y => y.id === first.id)); assert.equal((await docs()).length, was);
      // On another day, and back.
      await send('POST', `/trips/${first.id}/cancel`);
      assert.equal((await again({ day: day(-1), leaves: '10:00' })).status, 400);
      assert.equal((await again({ day: day(5), leaves: '03:33' })).status, 200);
      const moved = (await see()).trips.find(y => y.id === first.id); assert.deepEqual([moved.day, moved.leaves], [day(5), '03:33']);
      assert.equal((await send('PUT', `/trips/${first.id}/time`, { day: first.day, leaves: first.leaves, loading: first.loading })).status, 200);
    });
    await t.test('a trip with cargo is not cancelled, and stays when the plan goes', async () => {
      const [first] = (await see()).trips, open = '/api/public/boats/' + C.boatId, now = await get(C.data + 'shipments', C.token), mine = cargo({ id: 'CF-EARLY', tripId: first.id, status: 'pending' });
      // No cargo before somebody marked that loading started, from nobody.
      assert.deepEqual([first.taking, (await get(open)).trip.taking], [false, false]);
      assert.equal((await post(open + '/shipments', cargo({ island: 'Male' }))).status, 409);
      for(const token of [C.token, C.manager, C.staff]) assert.match((await put(C.data + 'shipments', [...(now.value || []), mine], token, now.version)).error, /Loading has not started/);
      assert.equal((await send('POST', `/trips/${first.id}/use`, {}, C.staff)).status, 403);
      // Not before the loading time, from nobody and in no way, until the owner or a manager changes it.
      const time = (body, token) => send('PUT', `/trips/${first.id}/time`, { day: first.day, leaves: first.leaves, loading: '00:01', ...body }, token);
      assert.equal((await time({})).status, 200);
      const early = await send('POST', `/trips/${first.id}/use`, {}, C.manager), saved = await get(C.data + 'trips', C.token);
      assert.equal(early.status, 409); assert.match(early.error, /^Loading can start on .* at 00:01/);
      for(const token of [C.token, C.manager]) assert.match((await put(C.data + 'trips', saved.value.map(x => x.id === first.id ? { ...x, loadingAt: 'now' } : x), token, saved.version)).error, /^Loading can start on/);
      for(const bad of [{ loadingDay: day(30) }, { loadingDay: 'x' }, { loadingDay: today, loading: '' }]) assert.equal((await time(bad)).status, 400);
      assert.equal((await time({ loadingDay: today }, C.staff)).status, 403);
      assert.equal((await time({ loadingDay: today, loading: '00:00' }, C.manager)).status, 200);
      assert.deepEqual([(await see()).trips[0].loadingDay, (await get(open)).trip.loadingDate], [today, today]);
      assert.equal((await send('POST', `/trips/${first.id}/use`, {}, C.manager)).status, 200);
      assert.deepEqual([(await see()).trips[0].taking, (await get(open)).trip.taking], [true, true]);
      await new Promise(r => setTimeout(r, 300)); assert.ok((await get('/api/notices', C.token)).list.some(x => /started loading/.test(x.title)));
      const sent = await post(open + '/shipments', cargo({ island: 'Male' }));
      assert.equal(sent.status, 201);
      assert.equal((await see()).trips[0].cargo, 1);
      assert.match((await send('POST', `/trips/${first.id}/cancel`)).error, /has cargo/);
      assert.equal((await send('DELETE', '/plans/plan-back-on')).status, 200);
      const { trips } = await see();
      assert.deepEqual([trips[0].id, trips[0].active, trips.length], [first.id, true, 5]);
    });
    await t.test('crew of one trip, and of the trip back', async () => {
      await plan('plan-back-on', { origin: 'Maalhos (Baa)', destinations: ['Male'], days: [dow(3)], loading: '', leaves: '10:00' });
      const trips = (await see()).trips, out = trips.find(x => x.day === day(9)), back = trips.find(x => x.day === day(10)), later = trips.find(x => x.day === day(16)), ali = await person('Ali');
      const info = await get(`${base}/trips/${out.id}/crew`, C.token);
      assert.deepEqual([info.on.length, info.back.id], [3, back.id]); // with the manager
      assert.equal((await send('PUT', `/trips/${out.id}/crew`, { out: ali, back: back.id }, C.manager)).status, 200);
      for(const [x, names] of [[out, ['Bee']], [back, ['Bee']], [later, ['Ali', 'Bee']]]) assert.deepEqual(await crewOn(x.id), names);
      const mine = await see(C.staff);
      assert.ok(!mine.trips.some(x => [out.id, back.id].includes(x.id)) && mine.trips.some(x => x.id === later.id) && !mine.trips[0].people);
      assert.ok(!(await docs(C.staff)).some(x => x.id === out.id));
      assert.ok((await docs(bee)).some(x => x.id === out.id));
      assert.equal((await send('PUT', `/trips/${out.id}/crew`, { in: ali })).status, 200);
      assert.deepEqual(await crewOn(out.id), ['Ali', 'Bee']);
      for(const token of [C.staff]) assert.equal((await send('PUT', `/trips/${out.id}/crew`, { out: ali }, token)).status, 403);
      assert.equal((await send('PUT', `/trips/${back.id}/crew`, { in: ali })).status, 200);
      const told = (await get('/api/notices', C.staff)).list.map(x => x.title);
      assert.ok(told.includes('You are off a trip') && told.includes('You are assigned to a trip'), told.join());
    });
    await t.test('somebody of another cargo boat works on the one trip they are put on', async () => {
      const id = 'boat-second-cg';
      await q("INSERT INTO boats (id, organization_id, name, kind) VALUES ($1, $2, 'Second', 'cargo')", [id, C.organizationId]);
      const S = { boatId: id, data: `/api/data/${id}/`, token: C.token };
      await setSettings(S, s => { s.staffUsers = [{ id: 's1', name: 'Zed', pin: '7777' }]; });
      const zed = (await post('/api/staff-login/' + id, { pin: '7777' })).token, trips = (await see()).trips, on = trips.find(x => x.day === day(16)), zedId = (await get(`/api/staff/${id}/crew`, C.token)).people.find(p => p.name === 'Zed').id;
      assert.equal((await get(C.data + 'trips', zed)).status, 403);
      assert.equal((await send('PUT', `/trips/${on.id}/crew`, { in: zedId })).status, 200);
      assert.deepEqual((await get('/api/cargo/' + id, zed)).mine.map(x => [x.id, x.boatId]), [[on.id, C.boatId]]);
      assert.deepEqual((await docs(zed)).map(x => x.id), [on.id]);
      assert.deepEqual((await get(C.data + 'shipments', zed)).value, []);
      const before = (await get(C.data + 'shipments', C.token)).value, early = await get(C.data + 'shipments', zed);
      assert.match((await put(C.data + 'shipments', [cargo({ id: 'CF-ZED', tripId: on.id })], zed, early.version)).error, /Loading has not started/);
      // They may mark it once allowed to. The trip being loaded stays the one customers send to.
      let list = await get(C.data + 'trips', zed);
      const start = () => put(C.data + 'trips', list.value.map(x => ({ ...x, loadingAt: 'now' })), zed, list.version);
      assert.equal((await start()).status, 403);
      assert.equal((await call('PUT', `/api/staff/${id}/people/${zedId}/allow`, { token: C.token, body: { sail: true } })).status, 200);
      assert.match((await start()).error, /^Loading can start on/);
      assert.equal((await send('PUT', `/trips/${on.id}/time`, { day: on.day, leaves: on.leaves, loading: '00:00', loadingDay: today })).status, 200);
      list = await get(C.data + 'trips', zed);
      assert.equal((await start()).status, 200);
      const state = (await see()).trips; assert.deepEqual([state.find(x => x.id === on.id).taking, state.filter(x => x.active).map(x => x.id)], [true, [state[0].id]]);
      const now = await get(C.data + 'shipments', zed);
      assert.equal((await put(C.data + 'shipments', [cargo({ id: 'CF-ZED', tripId: on.id })], zed, now.version)).status, 200);
      const after = (await get(C.data + 'shipments', C.token)).value;
      assert.deepEqual(after.filter(x => x.id !== 'CF-ZED'), before);
      assert.equal(after.length, before.length + 1);
      for(const p of [C.data + 'settings']) assert.equal((await put(p, {}, zed)).status, 403);
      for(const p of [`/api/fleet/${C.boatId}`, base, `/api/staff/${C.boatId}/me`]) assert.equal((await get(p, zed)).status, 403, p);
      assert.equal((await send('PUT', `/trips/${on.id}/crew`, { out: zedId })).status, 200);
      assert.equal((await get(C.data + 'trips', zed)).status, 403);
    });
    await t.test('crew move the trip on, and nothing else; then the next one is up', async () => {
      const list = await docs(C.staff), save = async (change, token = C.staff) => { const now = await get(C.data + 'trips', token); change(now.value.find(x => x.id === list[0].id), now.value); return (await put(C.data + 'trips', now.value, token, now.version)).status; };
      const first = list.find(x => x.active);
      assert.equal(first.id, list[0].id);
      // Only the captain does this, until the owner turns it on for somebody else.
      const me = (await get(`/api/staff/${C.boatId}/crew`, C.token)).people.find(p => p.name === 'Ali');
      assert.equal(await save(x => { x.departed = true; }), 403);
      assert.equal((await call('PUT', `/api/staff/${C.boatId}/people/${me.id}/allow`, { token: C.token, body: { sail: true } })).status, 200);
      assert.equal(await save(x => { x.date = day(1); }), 403);
      assert.equal(await save((x, all) => { all.pop(); }), 403);
      assert.equal(await save(x => { x.finished = true; }), 403);
      assert.equal(await save(x => { x.departed = true; }), 400); // its day has not come
      assert.equal((await send('PUT', `/trips/${first.id}/time`, { day: today, leaves: '00:00', loading: '' })).status, 200);
      assert.equal(await save(x => { x.departed = true; }), 200);
      assert.equal(await save(x => { x.arrivedIsland = 'Nowhere'; }), 403);
      assert.equal(await save(x => { x.arrivedIsland = 'Male'; x.arrivedAt = new Date().toISOString(); }), 200);
      assert.equal(await save(x => { x.finished = true; x.finishedAt = new Date().toISOString(); }), 200);
      const { trips } = await see();
      assert.deepEqual([trips[0].active, trips[0].day, trips.some(x => x.id === first.id)], [true, day(9), false]);
      assert.equal((await q("SELECT count(*)::int AS n FROM sailings WHERE boat_id = $1 AND status = 'done'", [C.boatId]))[0].n, 1);
      const people = (await get(`/api/staff/${C.boatId}/crew`, C.token)).people, ali = people.find(p => p.name === 'Ali');
      assert.equal((await call('PUT', `/api/staff/${C.boatId}/people/${ali.id}/allow`, { token: C.token, body: { sail: false } })).status, 200);
      assert.equal((await put(C.data + 'trips', await docs(C.staff), C.staff)).status, 403);
    });
    await t.test('days that have passed go away unless they have cargo', async () => {
      const { planTrips } = require('../cargo-rules'), plans = [{ id: 'p', origin: 'A', destinations: ['B'], days: [0, 1, 2, 3, 4, 5, 6], leaves: '08:00', loading: '', location: '', from: '2026-01-01', to: null }];
      const one = planTrips([], plans, new Set(), '2026-01-01'), two = planTrips(one, plans, new Set([one[1].id]), '2026-01-04');
      assert.equal(one.length, 31);
      assert.deepEqual([two.length, two[0].id, two[0].active], [32, one[1].id, true]);
      assert.deepEqual(planTrips(two, plans, new Set([one[1].id]), '2026-01-04'), two);
      // Only a week ahead: later ones go, but not with cargo on or moved there by hand.
      const far = two.map(x => x.date === '2026-01-06' ? { ...x, date: '2026-01-25' } : x), week = planTrips(far, plans, new Set([two.find(x => x.date === '2026-01-20').id]), '2026-01-04', undefined, 7).map(x => x.date);
      assert.ok(week.includes('2026-01-11') && week.includes('2026-01-20') && week.includes('2026-01-25') && !week.includes('2026-01-12'));
      assert.equal(planTrips([], plans, new Set(), '2026-01-01', undefined, 60).length, 61);
    });
  });

  await t.test('what the super admin switches off is closed for everyone', async () => {
    const S = await signUp({ ownerType: 'speedboat' }), C = await signUp({}), pub = '/api/public/';
    const shut = async (key, method, p, body, token) => {
      await flip({ [key]: false });
      const no = await call(method, p, { body, token });
      await flip({ [key]: true });
      const yes = await call(method, p, { body, token });
      assert.deepEqual([no.status, no.switchedOff, yes.switchedOff], [403, key, undefined], `${key} ${p}`);
      return yes;
    };
    await shut('boatTickets', 'POST', `/api/speed/${S.boatId}/trips/none/bookings`, {}, S.token);
    await shut('slips', 'POST', pub + 'speed/tickets/ABCDEFGHJK/slip', {});
    await shut('cancels', 'POST', pub + 'speed/tickets/ABCDEFGHJK/cancel', {});
    await shut('tracking', 'GET', `${pub}boats/${C.boatId}/track?q=7771234`);
    await shut('newBoats', 'POST', '/api/boat-requests', {}, S.token);
    await shut('newCompanies', 'POST', '/api/signup', {});
    await shut('customerCargo', 'POST', `${pub}boats/${C.boatId}/shipments`, {});
    await shut('newCustomers', 'POST', '/api/customer/start', { mobile: '7654098' });
    assert.equal((await get('/api/public/boats/' + C.boatId)).sends, true);

    // Loading: neither with the button nor in the saved list; one already loading goes on.
    const list = `/api/data/${C.boatId}/trips`, trip = { id: 'sw-1', origin: 'Male', destinations: ['Gan'], date: '2099-01-01', loadingDate: '2026-01-01', loadingTime: '08:00', departureTime: '10:00', active: true, finished: false, departed: false };
    const save = value => call('PUT', list, { token: C.token, body: { value } });
    await flip({ startLoading: false });
    assert.equal((await save([trip])).status, 200);
    assert.equal((await save([{ ...trip, loadingAt: new Date().toISOString() }])).switchedOff, 'startLoading');
    assert.equal((await post(`/api/cargo/${C.boatId}/trips/sw-1/use`, {}, C.token)).switchedOff, 'startLoading');
    await flip({ startLoading: true });
    assert.equal((await post(`/api/cargo/${C.boatId}/trips/sw-1/use`, {}, C.token)).status, 200);
    await flip({ startLoading: false });
    assert.equal((await save((await get(list, C.token)).value.map(x => ({ ...x, location: 'T-Jetty' })))).status, 200);
    await flip({ startLoading: true });

    // Without accepting, the cargo of a customer is ready to load.
    const cargo = { name: 'Ali', mobile: '7771234', island: 'Gan', receiverName: 'Mona', receiverMobile: '7775678' };
    await flip({ cargoAccept: false });
    const plain = await post(`${pub}boats/${C.boatId}/shipments`, cargo);
    await flip({ cargoAccept: true });
    const asked = await post(`${pub}boats/${C.boatId}/shipments`, cargo);
    const all = (await get(`/api/data/${C.boatId}/shipments`, C.token)).value, of = id => all.find(x => x.id === id).asked;
    assert.deepEqual([of(plain.id), of(asked.id)], [undefined, true]);

    // A new speedboat company sells at once, or waits.
    const sells = async id => (await q('SELECT sells FROM organizations WHERE id = $1', [id]))[0].sells;
    await flip({ autoSales: true });
    const quick = await signUp({ ownerType: 'speedboat' });
    await flip({ autoSales: false });
    assert.deepEqual([await sells(quick.organizationId), await sells(S.organizationId)], ['yes', 'waiting']);
  });
  await t.test('admin addresses need the admin session', async () => {
    const source = ['server.js', 'admin-api.js', 'admin-usage-api.js', 'app-switches.js'].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
    const routes = [...source.matchAll(/^ *app\.(get|post|put|delete)\('(\/api\/admin\/[^']+)'/gm)].map(m => [m[1].toUpperCase(), m[2].replace(/:\w+/g, 'none')]).filter(r => r[1] !== '/api/admin/login');
    assert.ok(routes.length > 31);
    assert.ok(routes.some(r => r[1] === '/api/admin/overview'));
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
    // A code by text message, and the new password with it.
    const reset = (what, more) => post('/api/org-reset/' + what, { mobile: C.mobile, ...more }), n = texts().length;
    assert.equal((await post('/api/org-reset/start', { mobile: '7999998' })).status, 404); // nobody's
    assert.equal(texts().length, n);
    await q("UPDATE customer_codes SET sent_at = now() - interval '2 minutes' WHERE mobile = $1", [C.mobile]); // the one from signing up
    const sent = await reset('start');
    assert.deepEqual([sent.status, sent.next, sent.waitSeconds, texts().length], [200, 'reset', 60, n + 1]);
    assert.equal((await reset('start')).early, true);
    const { code } = texts().pop(), wrong = code === '111112' ? '111113' : '111112';
    assert.equal((await reset('confirm', { code, newPasskey: 'short' })).status, 400);
    assert.equal((await reset('confirm', { newPasskey: 'another1' })).status, 400);
    assert.equal((await reset('confirm', { code: wrong, newPasskey: 'another1' })).status, 400);
    // The code is looked at first, and stays good for the password after it.
    assert.equal((await reset('check', { code: wrong })).status, 400);
    assert.equal((await reset('check', {})).status, 400);
    const tries = async () => (await q('SELECT tries FROM customer_codes WHERE mobile = $1', [C.mobile]))[0].tries, before = await tries();
    for(let i = 0; i < 6; i++) assert.equal((await reset('check', { code })).status, 200);
    assert.equal(await tries(), before);
    assert.equal((await get('/api/org/me', C.token)).status, 200);
    const saved = await reset('confirm', { code, newPasskey: 'another1' });
    assert.deepEqual([saved.status, saved.mobile], [200, C.mobile]);
    assert.equal((await reset('check', { code })).status, 400);
    assert.equal((await reset('confirm', { code, newPasskey: 'another2' })).status, 400); // once
    assert.equal((await post('/api/org-login', { mobile: C.mobile, passkey: C.passkey })).status, 401);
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
    // Cargo from a customer waits until somebody who may accepts it.
    const accept = (id, token) => post(`/api/cargo/${C.boatId}/shipments/${id}/accept`, {}, token), all = async () => (await get(C.data + 'shipments', C.token)).value, one = async id => (await all()).find(x => x.id === id);
    const change = async (token, edit) => { const now = await get(C.data + 'shipments', token); return put(C.data + 'shipments', edit(now.value), token, now.version); };
    assert.deepEqual([saved.asked, found.shipments[0].asked], [true, true]);
    for(const token of [C.staff, C.token]) assert.equal((await change(token, v => v.map(x => ({ ...x, asked: false, acceptedBy: 'Me', acceptedRole: 'owner', status: 'loaded', items: [{ name: 'x', qty: 1, price: 5 }], total: 5 })))).status, 200);
    assert.deepEqual(await one(sent.id).then(x => [x.asked, x.acceptedBy, x.status, x.items, x.total]), [true, undefined, 'pending', [], 0], 'not loaded before it is accepted');
    await change(C.staff, () => []); assert.equal((await all()).length, 21, 'and not taken away');
    assert.equal((await accept(sent.id, null)).status, 401);
    assert.equal((await accept(sent.id, C.staff)).status, 403);
    const ali = (await get(`/api/staff/${C.boatId}/crew`, C.token)).people.find(p => p.name === 'Ali');
    const let_ = (body, token) => call('PUT', `/api/staff/${C.boatId}/people/${ali.id}/allow`, { token, body });
    assert.equal((await let_({ accept: true }, C.staff)).status, 403);
    assert.equal((await let_({ cargo: false }, C.manager)).status, 403);
    assert.equal((await let_({ accept: true }, C.manager)).status, 200, 'a manager gives this');
    assert.equal((await accept('CF-NONE', C.staff)).status, 404);
    const codes = many.map(r => r.id);
    for(const [id, token, who] of [[sent.id, C.staff, ['staff', 'Ali']], [codes[0], C.manager, ['manager', '']], [codes[1], C.token, ['owner', '']]]){
      assert.equal((await accept(id, token)).status, 200);
      const x = await one(id); assert.deepEqual([x.asked, x.acceptedRole, x.acceptedBy], [undefined, ...who]);
    }
    assert.equal((await accept(sent.id, C.token)).acceptedBy, 'Ali', 'the first one counts');
    assert.equal((await get(`${open}/track?q=${sent.id}`)).shipments[0].asked, undefined);
    await change(C.staff, v => v.map(x => x.id === sent.id ? { ...x, status: 'loaded', items: [{ name: 'x', qty: 1, price: 5 }], total: 5 } : x));
    assert.deepEqual(await one(sent.id).then(x => [x.status, x.acceptedBy]), ['loaded', 'Ali']);
    await new Promise(r => setTimeout(r, 300)); assert.ok((await get('/api/notices', C.token)).list.some(x => x.title === 'Cargo to accept'));
    await put(C.data + 'trips', [trip({ departed: true })], C.token);
    assert.equal((await accept(codes[2], C.token)).status, 409);
    assert.equal((await post(open + '/shipments', cargo())).tripClosed, true);
    // The office can't add more either, but what is on board can still be changed.
    const late = await change(C.token, v => [...v, { ...v[0], id: 'CF-LATE-1', tripId: 't1' }]);
    assert.deepEqual([late.status, late.error], [400, 'This trip has already left.']);
    assert.equal((await change(C.token, v => v)).status, 200);
    await put(C.data + 'trips', [trip({ finished: true, active: false })], C.token);
    assert.equal((await get(`${open}/track?q=${sent.id}`)).shipments[0].tripEnded, true);
    assert.equal((await get('/api/public/boats/none')).status, 404);
  });
  await t.test('staff save cargo within their limits and keep photos', async () => {
    const C = await crew(await signUp()), p = C.data + 'shipments';
    const box = { id: 'CF-1', name: 'S', status: 'loaded', invoiceId: 'I1', items: [{ name: 'Box', qty: 2, price: 50 }], total: 100, paid: false, photo: 'data:image/png;base64,AAAA' };
    await put(p, [box], C.token);
    const now = await get(p, C.staff);
    assert.equal(now.value[0].photo, 'data:image/png;base64,AAAA');
    assert.equal((await get(p + '?photos=exclude', C.staff)).value[0].photo, undefined);
    assert.equal((await put(p, [{ ...now.value[0], paid: true, total: 1 }], C.staff, now.version)).status, 200);
    await put(p, [], C.staff);
    const [after] = (await get(p, C.token)).value;
    assert.deepEqual([after.paid, after.total, after.photo], [true, 100, 'data:image/png;base64,AAAA']);
    await put(C.data + 'rates', [{ id: 'r', name: 'Box', price: 50 }], C.token);
    await put(C.data + 'rates', [{ id: 'n', name: 'New', price: 5 }, { id: 'r', name: 'Box', price: 1 }], C.staff);
    assert.deepEqual((await get(C.data + 'rates', C.token)).value.map(r => r.price), [5, 50]);
  });
  await t.test('asking for staff access adds one waiting request', async () => {
    const C = await signUp(), p = `/api/public/boats/${C.boatId}/staff-requests`;
    assert.equal((await post(p, { name: 'New', mobile: '7123456', pin: '1111' })).status, 201);
    assert.equal((await post(p, { name: 'New' })).status, 400);
    const { value } = await get(C.data + 'settings', C.token);
    assert.deepEqual([value.pendingStaff.length, value.pendingStaff[0].mobile, value.pendingStaff[0].pin, !!value.tripDefaults], [1, '7123456', undefined, true]);
  });

  await t.test('a company signs up with a code sent to its number', async () => {
    const body = { companyName: 'Code Company', ownerName: 'Ann', mobile: '7345001', passkey: 'secret77', gmail: 'x@example.com' }, up = more => post('/api/signup', { ...body, ...more }), n = texts().length;
    const first = await up();
    assert.deepEqual([first.status, first.next, first.waitSeconds, first.token, texts().length], [200, 'company', 60, undefined, n + 1]);
    const { code } = texts().pop(), wrong = code === '111112' ? '111113' : '111112';
    assert.equal((await up()).early, true); // not a second message at once
    assert.equal(texts().length, n + 1);
    assert.equal((await up({ code: wrong })).status, 400);
    assert.equal((await up({ code, mobile: '7345002' })).status, 400); // only for its own number
    assert.equal((await q(`SELECT 1 FROM organizations WHERE mobile LIKE '734500%'`)).length, 0);
    const made = await up({ code });
    assert.ok(made.token);
    assert.deepEqual((await q(`SELECT gmail FROM organizations WHERE id = $1`, [made.organizationId]))[0].gmail, null);
    // Buying a ticket in the same minute: that code is used up, so a new one goes out.
    const ask = () => post('/api/customer/start', { mobile: body.mobile }, null, 'buyer'), m = texts().length, next = await ask();
    assert.deepEqual([next.next, next.early, next.waitSeconds, texts().length], ['code', undefined, 60, m + 1]);
    assert.deepEqual([(await ask()).early, texts().length], [true, m + 1]); // this one is not used yet
    assert.ok((await post('/api/customer/code', { mobile: body.mobile, code: texts().pop().code, pin: '482913' })).token);
    // Used codes count too: five an hour.
    await q("UPDATE customer_codes SET sends = 5 WHERE mobile = $1", [body.mobile]);
    assert.deepEqual([(await post('/api/customer/start', { mobile: body.mobile, newCode: true }, null, 'buyer')).status, texts().length], [429, m + 1]);
    await q('DELETE FROM customers WHERE mobile = $1', [body.mobile]);
    // Their number is known now: no code when they sign in to buy a ticket.
    assert.ok((await post('/api/customer/pin', { mobile: body.mobile, pin: body.passkey })).token);
    assert.equal((await post('/api/org-login', { mobile: body.mobile, passkey: body.passkey })).status, 200);
  });
  await t.test('what the owner owns is stored at sign-up', async () => {
    const both = await signUp({ ownerType: 'both' });
    const me = await get('/api/org/me', both.token);
    assert.deepEqual([me.organization.ownerType, me.boats[0].kind], ['both', 'cargo']);
    const fast = await signUp({ ownerType: 'speedboat' }), first = await signUp({ ownerType: 'both', boatKind: 'speedboat' });
    assert.equal((await get('/api/org/me', fast.token)).boats[0].kind, 'speedboat');
    assert.equal((await get('/api/org/me', first.token)).boats[0].kind, 'speedboat');
    const sells = async x => (await q('SELECT owner_type, sells FROM organizations WHERE id = $1', [x.organizationId]))[0];
    assert.deepEqual([(await sells(both)).sells, (await sells(fast)).sells], ['no', 'waiting']);
    // A boat of the other kind makes them the owner of both.
    await post('/api/boat-requests', { requestedBoatName: 'Second', kind: 'cargo' }, fast.token);
    assert.equal((await sells(fast)).owner_type, 'both');
    await post('/api/boat-requests', { requestedBoatName: 'Quick', kind: 'speedboat' }, both.token);
    assert.equal((await sells(both)).sells, 'waiting');
    assert.equal(/passkey|totp/i.test(JSON.stringify(me)), false);
    for(const ownerType of ['x', null]) assert.equal((await post('/api/signup', { boatName: 'S', ownerName: 'O', mobile: '7222222', passkey: '123456', ownerType })).status, 400);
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
  await t.test('a company signs up first and its boats are added under it', async () => {
    const up = extra => newCompany({ ownerName: 'Ann', passkey: '123456', ownerType: 'both', ...extra });
    assert.equal((await up({ mobile: '7411111' })).status, 400);
    assert.equal((await up({ mobile: '7411111', companyName: '   ' })).status, 400);
    assert.equal((await up({ mobile: '7411111', companyName: 'x'.repeat(81) })).status, 400);
    const C = await up({ mobile: '7411111', companyName: '  Atoll   Lines ', trackingLink: 'https://example.com/t' });
    assert.deepEqual([C.status, C.boatId, C.boatKind], [200, null, null]);
    assert.equal((await up({ mobile: '7411112', companyName: 'atoll lines' })).status, 409);
    let me = await get('/api/org/me', C.token);
    assert.deepEqual([me.organization.companyName, me.organization.companyNamed, me.boats.length], ['Atoll Lines', true, 0]);
    const first = await post('/api/boats/first-free', { boatName: 'Speedy', contactNumber: '7000123', kind: 'speedboat' }, C.token);
    assert.equal(first.status, 200);
    assert.equal((await post('/api/boats/first-free', { boatName: 'Two', contactNumber: '7' }, C.token)).status, 400);
    const { value } = await get(`/api/data/${first.boatId}/settings`, C.token);
    assert.deepEqual(value.tripDefaults, { boatContacts: '7411111', trackingLink: 'https://example.com/t', viberLink: '', whatsappLink: '' });
    me = await get('/api/org/me', C.token);
    assert.deepEqual([me.boats[0].name, me.boats[0].is_primary, me.boats[0].kind], ['Speedy', true, 'speedboat']);
    // An account from before: named after its boat until the owner names it.
    const D = await signUp(), name = (body, token) => call('PUT', '/api/org/company', { token, body });
    assert.equal((await get('/api/org/me', D.token)).organization.companyNamed, false);
    assert.equal((await name({ name: 'X' })).status, 401);
    assert.equal((await name({ name: ' ' }, D.token)).status, 400);
    assert.equal((await name({ name: 'ATOLL LINES' }, D.token)).status, 409);
    assert.equal((await name({ name: 'Reef Lines' }, D.token)).status, 200);
    me = await get('/api/org/me', D.token);
    assert.deepEqual([me.organization.companyName, me.organization.companyNamed, me.boats[0].name], ['Reef Lines', true, 'Boat ' + D.mobile]);
  });
  await t.test('a boat has the company number or its own, confirmed with a code', async () => {
    const A1 = await signUp(), B1 = await signUp(), at = b => `/api/boats/${b.boatId}/number`;
    const start = (b, mobile, token = b.token) => post(at(b) + '/start', { mobile }, token), code = (b, mobile, c) => post(at(b) + '/code', { mobile, code: c }, b.token);
    const again = b => q("UPDATE number_codes SET sent_at = sent_at - interval '61 seconds' WHERE id = 'boat:' || $1", [b.boatId]);
    const contacts = async b => (await get(b.data + 'settings', b.token)).value.tripDefaults;
    await call('PUT', B1.data + 'settings', { token: B1.token, body: { value: { ...(await get(B1.data + 'settings', B1.token)).value, tripDefaults: { boatContacts: B1.mobile, viberLink: 'v' } }, version: (await get(B1.data + 'settings', B1.token)).version } });
    assert.equal((await start(A1, '7511111', B1.token)).status, 403);
    assert.equal((await start(A1, '7511111', null)).status, 401);
    for(const bad of ['', '123', '3301234', '7511111 / 7511112', null]) assert.equal((await start(A1, bad)).status, 400);
    const n = texts().length, first = await start(A1, '+960 751 1111');
    assert.deepEqual([first.next, first.waitSeconds], ['code', 60]);
    const sent = texts().pop();
    assert.deepEqual([texts().length, sent.phone_number], [n + 1, '9607511111']);
    assert.equal((await start(A1, '7511111')).early, true);
    assert.equal((await start(A1, '7511112')).status, 429); // another number doesn't skip the wait
    assert.equal(texts().length, n + 1);
    assert.equal((await contacts(A1)).boatContacts, A1.mobile); // nothing yet
    assert.equal((await code(A1, '7511112', sent.code)).status, 400);
    assert.equal((await code(A1, '7511111', sent.code === '111111' ? '222222' : '111111')).status, 400);
    const ok = await code(A1, '7511111', sent.code);
    assert.deepEqual([ok.done, ok.own, (await contacts(A1)).boatContacts], [true, '7511111', '7511111']);
    assert.equal((await code(A1, '7511111', sent.code)).status, 400); // once
    // Any boat of the same company can use it, without a new code.
    await q('UPDATE organizations SET is_pro = true WHERE id = $1', [A1.organizationId]);
    const second = { ...A1, boatId: (await post('/api/boat-requests', { requestedBoatName: 'Second', kind: 'cargo' }, A1.token)).boatId };
    assert.deepEqual((await get('/api/org/me', A1.token)).boats.map(b => b.mobile), ['7511111', null]);
    assert.equal((await start(second, '7511111')).done, true);
    assert.equal(texts().length, n + 1);
    // No other company can: not for a boat, not to sign up.
    for(const taken of ['7511111', A1.mobile]) assert.equal((await start(B1, taken)).status, 409);
    const up = x => newCompany({ companyName: 'New ' + Math.random(), ownerName: 'X', passkey: '918273', ...x });
    for(const x of [{ mobile: '7511111' }, { mobile: '+9607511111' }, { mobile: '7511119', contactNumber: '7511111' }]) assert.equal((await up(x)).status, 409);
    // Back to the company's: the other boat keeps it, so it stays taken.
    assert.equal((await start(A1, A1.mobile)).own, null);
    assert.equal((await contacts(A1)).boatContacts, A1.mobile);
    assert.equal((await start(B1, '7511111')).status, 409);
    await start(second, A1.mobile);
    assert.equal((await start(B1, '7511111')).next, 'code');
    // Taken by someone else while the code was on its way.
    const late = texts().pop().code;
    await q('UPDATE boats SET mobile = $1 WHERE id = $2', ['7511111', A1.boatId]);
    assert.equal((await code(B1, '7511111', late)).status, 409);
    await q('UPDATE boats SET mobile = NULL WHERE id = $1', [A1.boatId]);
    assert.equal((await code(B1, '7511111', late)).done, true);
    assert.deepEqual(await contacts(B1), { boatContacts: '7511111', viberLink: 'v' }); // the rest is kept
    // Five codes an hour.
    for(let i = 0; i < 4; i++){ await again(B1); assert.equal((await start(B1, '752222' + i)).next, 'code'); }
    await again(B1);
    assert.equal((await start(B1, '7522229')).status, 429);
  });
  await t.test('the whole app works without Pro', async () => {
    const F = await signUp();
    await q('UPDATE organizations SET is_pro = false, plan_limits_enabled = true WHERE id = $1', [F.organizationId]);
    await setSettings(F, s => { s.staffUsers = [1, 2, 3, 4, 5].map(i => ({ id: 'f' + i, name: 'S' + i, pin: '432' + i })); s.managerUsers = [{ id: 'm1', name: 'M', pin: '5551' }]; s.darkTheme = true; });
    const more = await post('/api/boat-requests', { requestedBoatName: 'Free second', kind: 'cargo' }, F.token);
    assert.deepEqual([more.status, more.autoApproved], [200, true]);
    assert.equal((await get(`/api/data/${more.boatId}/trips`, F.token)).status, 200);
    assert.equal((await get('/api/public/boats/' + F.boatId)).darkTheme, true);
    // Nobody can pay for what is free.
    for(const path of ['/api/pro/payment-link', '/api/pro/redotpay-payment-link', '/api/pro-requests']) assert.equal((await post(path, { boatId: F.boatId }, F.token)).status, 410);
  });
  await t.test('the owner changes everything about the company', async () => {
    const A1 = await signUp(), B1 = await signUp(), put = (body, token = A1.token) => call('PUT', '/api/org/details', { token, body });
    const settings = async b => (await get(`/api/data/${b.boatId}/settings`, b.token)).value;
    await q('UPDATE organizations SET is_pro = true WHERE id = $1', [A1.organizationId]);
    const second = { ...A1, boatId: (await post('/api/boat-requests', { requestedBoatName: 'Second', kind: 'cargo' }, A1.token)).boatId };
    for(const token of [null]) assert.equal((await put({ ownerName: 'X' }, token)).status, 401);
    for(const bad of [{}, { ownerName: ' ' }, { companyName: '' }, { companyName: 'Boat ' + B1.mobile }, { gmail: 'x' }, { bankAccountName: 'A' }, { bankAccountName: '', bankAccountNumber: '7730000111' }, { bankAccountName: 'A', bankAccountNumber: 'abc12' },
      { viberLink: 'javascript:alert(1)' }, { viberLink: 'https://example.com/x' }, { whatsappLink: '3301234' }, { whatsappLink: 'https://notwhatsapp.com/x' }, { trackingLink: 'hello' }, { trackingLink: '7711111' }]) assert.ok((await put(bad)).status >= 400, JSON.stringify(bad));
    const r = await put({ ownerName: ' Ann  Ali ', companyName: 'Coral ' + A1.mobile, gmail: 'ann@example.com' });
    assert.deepEqual([r.status, r.organization.ownerName, r.organization.companyName, r.organization.gmail], [200, 'Ann Ali', 'Coral ' + A1.mobile, 'ann@example.com']);
    // The company's account and links go to boats without their own.
    await put({ bankAccountName: 'Coral', bankAccountNumber: '7730 000 111', whatsappLink: '+960 771 1111', viberLink: 'invite.viber.com/?g=1', trackingLink: 'https://m.followme.mv/1' });
    let v = await settings(A1);
    assert.deepEqual([v.bankAccountName, v.bankAccountNumber, v.tripDefaults.whatsappLink, v.tripDefaults.viberLink, v.tripDefaults.trackingLink || ''], ['Coral', '7730000111', '7711111', 'https://invite.viber.com/?g=1', '']);
    assert.equal(v.tripDefaults.boatContacts, A1.mobile);
    const sv = await get(`/api/data/${second.boatId}/settings`, A1.token);
    await call('PUT', `/api/data/${second.boatId}/settings`, { token: A1.token, body: { value: { ...sv.value, bankAccountNumber: '7730000999' }, version: sv.version } });
    await put({ bankAccountName: 'Coral', bankAccountNumber: '7730000222', whatsappLink: '' });
    assert.deepEqual([(await settings(A1)).bankAccountNumber, (await settings(second)).bankAccountNumber, (await settings(second)).tripDefaults.whatsappLink], ['7730000222', '7730000999', '']);
    assert.equal((await get('/api/org/me', B1.token)).organization.bankAccountNumber || '', '');

    // The number customers see: a code, and the boats that show it go along.
    const at = (kind, step, body, token = A1.token) => post(`/api/org/number/${kind}/${step}`, body, token);
    assert.equal((await at('company', 'start', { mobile: '7533331' }, null)).status, 401);
    assert.equal((await at('company', 'start', { mobile: B1.mobile })).status, 409);
    await q('UPDATE boats SET mobile = $1 WHERE id = $2', ['7533330', second.boatId]);
    await at('company', 'start', { mobile: '7533331' });
    assert.equal((await at('company', 'code', { mobile: '7533331', code: texts().pop().code })).number, '7533331');
    assert.deepEqual([(await settings(A1)).tripDefaults.boatContacts, (await settings(second)).tripDefaults.boatContacts], ['7533331', A1.mobile]);

    // The number they sign in with: password and a code, never one in use.
    const mine = (mobile, passkey = A1.passkey) => at('owner', 'start', { mobile, passkey });
    assert.equal((await mine('7533332', 'wrong')).status, 400);
    assert.equal((await mine(B1.mobile)).status, 409);
    const C1 = await signUp(), cs = await get(C1.data + 'settings', C1.token);
    assert.equal((await call('PUT', C1.data + 'settings', { token: C1.token, body: { version: cs.version, value: { ...cs.value, staffUsers: [{ id: 'own-1', name: 'Moosa', mobile: '7544441', pin: '4321', status: 'approved' }] } } })).status, 200);
    assert.equal((await mine('7544441')).status, 409);
    assert.equal((await mine('7533330')).next, 'code'); // even one a boat confirmed
    await q("UPDATE number_codes SET sent_at = sent_at - interval '61 seconds'");
    assert.equal((await mine('7533332')).next, 'code');
    assert.equal((await get('/api/org/me', A1.token)).organization.mobile, A1.mobile);
    assert.equal((await at('owner', 'code', { mobile: '7533332', code: texts().pop().code })).done, true);
    const me = (await get('/api/org/me', A1.token)).organization;
    assert.deepEqual([me.mobile, me.contactNumber], ['7533332', '7533331']);
    assert.equal((await post('/api/org-login', { mobile: '7533332', passkey: A1.passkey })).status, 200);
    assert.equal((await post('/api/org-login', { mobile: A1.mobile, passkey: A1.passkey })).status, 401);
    // Once the code is typed, a number somebody else took meanwhile is refused.
    await q("UPDATE number_codes SET sent_at = sent_at - interval '61 seconds'");
    await mine('7533334');
    const late = texts().pop().code;
    await q('UPDATE organizations SET mobile = $1 WHERE id = $2', ['7533334', B1.organizationId]);
    assert.equal((await at('owner', 'code', { mobile: '7533334', code: late })).status, 409);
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
  await t.test('an owner deletes the company: name and PIN typed, nothing left open', async () => {
    const X = await signUp({ ownerType: 'speedboat', companyName: 'Ali\u2019s  Boats & Co' }), other = await signUp({ ownerType: 'speedboat' }), at = `/api/speed/${X.boatId}`; await crew(X);
    const del = (body, token = X.token) => call('DELETE', '/api/org', { token, body }), name = "ali's boats & co", leaving = async () => (await get('/api/org/leaving', X.token));
    const soon = new Date(Date.now() + 53 * 36e5).toISOString(), own = async (m, path, body) => { const r = await call(m, at + path, { token: X.token, body }); assert.equal(r.status, 200, r.error); return r; };
    for(const token of [undefined, X.manager, X.staff]) assert.ok([401, 403].includes((await del({ name, passkey: X.passkey }, token || '')).status));
    assert.ok([401, 403].includes((await get('/api/org/leaving', X.staff)).status));
    for(const bad of [{}, { name: '', passkey: X.passkey }, { name: 'Ali', passkey: X.passkey }, { name, passkey: 'wrong' }, { name }, { name: [name], passkey: X.passkey }, { name, passkey: { a: 1 } }]) assert.equal((await del(bad)).status, 400);
    await own('PUT', '/seats', { port: { rows: 3, cols: 2 }, star: { rows: 3, cols: 2 }, off: [], passengers: 12 });
    await own('PUT', '/routes/gone-route', { stops: ['Male', 'Maafushi'], fares: { '0-1': { local: 100, usd: 20 } }, childPct: 100, parcel: 0 });
    await own('POST', '/trips', { id: 'gone-trip', boatId: X.boatId, routeId: 'gone-route', day: soon.slice(0, 10), leaves: soon.slice(11, 16) });
    await own('POST', '/trips/gone-trip/bookings', { id: 'gone-booking', from: 0, to: 1, name: 'Ann', mobile: '7001133', method: 'cash', people: [{ seat: '1', name: 'Ann' }] });
    // A paid booking on a trip to come, then the money to give back, then a boat at sea.
    let r = await del({ name, passkey: X.passkey });
    assert.deepEqual([r.status, r.first.length], [409, 1]); assert.match(r.first[0], /^1 booking /);
    await q("UPDATE speed_bookings SET status = 'cancelled', refund = 100 WHERE id = 'gone-booking'");
    assert.match((await leaving()).first.join(), /^1 customer still waits/);
    await q("UPDATE speed_bookings SET refunded_at = now() WHERE id = 'gone-booking'");
    await q("UPDATE speed_trips SET status = 'sea' WHERE id = 'gone-trip'");
    assert.match((await leaving()).first.join(), /^1 boat is at sea/);
    await q("UPDATE speed_trips SET status = 'done' WHERE id = 'gone-trip'");
    await q(`INSERT INTO app_data (boat_id, key, value) VALUES ($1, 'trips', '[{"id":"t1","departed":true}]'::jsonb) ON CONFLICT (boat_id, key) DO UPDATE SET value = EXCLUDED.value`, [X.boatId]);
    assert.equal((await del({ name, passkey: X.passkey })).status, 409);
    await q(`UPDATE app_data SET value = '[{"id":"t1","departed":true,"finished":true}]'::jsonb WHERE boat_id = $1 AND key = 'trips'`, [X.boatId]);
    r = await leaving(); assert.deepEqual([r.boats, r.first], [1, []]); assert.ok(r.staff >= 2);
    await q("INSERT INTO notices (who, title, body, url) VALUES ($1, 'x', 'x', 'x')", ['owner:' + X.organizationId]);
    assert.equal((await del({ name, passkey: X.passkey })).status, 200);
    for(const token of [X.token, X.manager, X.staff]) assert.equal((await get(X.data + 'trips', token)).status, 401);
    const left = async (sqlText, v) => +(Object.values((await q(sqlText, [v]))[0])[0]);
    for(const [text, v] of [['SELECT count(*) FROM organizations WHERE id = $1', X.organizationId], ['SELECT count(*) FROM boats WHERE id = $1', X.boatId], ['SELECT count(*) FROM app_data WHERE boat_id = $1', X.boatId], ['SELECT count(*) FROM staff_people WHERE organization_id = $1', X.organizationId], ['SELECT count(*) FROM speed_bookings WHERE id = $1', 'gone-booking'], ['SELECT count(*) FROM notices WHERE who = $1', 'owner:' + X.organizationId], ['SELECT count(*) FROM blocked_numbers WHERE mobile = $1', X.mobile]]) assert.equal(await left(text, v), 0, text);
    assert.equal(await left("SELECT count(*) FROM deleted_accounts WHERE mobile = $1 AND reason = 'deleted_by_owner'", X.mobile), 1);
    assert.equal((await get('/api/org/me', other.token)).boats.length, 1);
    // The same number and name can sign up again.
    assert.equal((await newCompany({ boatName: 'Again', companyName: 'Ali\u2019s Boats & Co', ownerName: 'Owner', mobile: X.mobile, passkey: X.passkey, ownerType: 'speedboat' })).status, 200);
  });
  await t.test('safety headers, own pages only, and plain answers to nonsense', async () => {
    const ask = (p, o = {}) => fetch(base + p, { ...o, headers: { 'cf-connecting-ip': 'test', ...(o.headers || {}) } });
    const own = await ask('/api/version', { headers: { origin: 'https://seeplan.viyafaari.app' } }), other = await ask('/api/version', { headers: { origin: 'https://evil.example' } });
    assert.equal(own.headers.get('access-control-allow-origin'), 'https://seeplan.viyafaari.app');
    assert.equal(other.headers.get('access-control-allow-origin'), null);
    assert.equal((await ask('/api/version')).headers.get('access-control-allow-origin'), null);
    assert.equal(own.headers.get('x-powered-by'), null);
    assert.deepEqual(['x-content-type-options', 'x-frame-options', 'referrer-policy'].map(h => own.headers.get(h)), ['nosniff', 'DENY', 'no-referrer']);
    assert.match(own.headers.get('strict-transport-security'), /max-age=31536000/);
    const pre = await ask('/api/org-login', { method: 'OPTIONS', headers: { origin: 'https://seeplan.viyafaari.app', 'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization,content-type' } });
    assert.deepEqual([pre.status, pre.headers.get('access-control-allow-headers')], [204, 'Authorization,Content-Type']);
    const json = { 'content-type': 'application/json' };
    const bad = await ask('/api/org-login', { method: 'POST', headers: json, body: '{bad' }), gone = await ask('/api/nothing');
    for(const [r, status] of [[bad, 400], [gone, 404]]){ assert.equal(r.status, status); assert.doesNotMatch(await r.text(), /<|at |\.js/); }
    assert.equal((await ask('/api/org-login', { method: 'POST', headers: json, body: JSON.stringify({ mobile: 'x'.repeat(300000) }) })).status, 413);
    // Something big is read only for somebody who is really signed in.
    const big = JSON.stringify({ value: [], pad: 'x'.repeat(300000) }), put = token => ask(`/api/data/${A.boatId}/shipments`, { method: 'PUT', headers: { ...json, authorization: `Bearer ${token}` }, body: big });
    assert.equal((await put('x'.repeat(43))).status, 401);
    assert.notEqual((await put(A.token)).status, 413);
    assert.notEqual((await put(A.token)).status, 401);
    for(const p of ['/api/signup/send-code', '/api/signup/send-email-code', '/api/admin/boat-requests/seed']) assert.equal((await post(p, {}, admin)).status, 404, p);
  });
  await t.test('records can\u2019t carry markup in their codes', async () => {
    const C = await crew(await signUp()), { version } = await get(C.data + 'shipments', C.staff);
    const one = extra => [{ id: 'CF-x1', name: 'A', mobile: '7711111', island: 'Thoddoo', status: 'pending', items: [], total: 0, ...extra }];
    for(const extra of [{ id: '"><script>' }, { status: '<b>' }, { photo: 'x" onerror="a' }]) assert.equal((await put(C.data + 'shipments', one(extra), C.staff, version)).status, 400);
    assert.equal((await put(C.data + 'shipments', one({ name: '<b>A</b>' }), C.staff, version)).status, 200);
  });
  await t.test('an owner can switch on an authenticator app, asked for on new phones', async () => {
    const { authenticator } = require('otplib');
    const C = await signUp(), at = '/api/org/authenticator';
    const login = more => post('/api/org-login', { mobile: C.mobile, passkey: C.passkey, ...more });
    // Codes count once, so the tests move the last one back.
    const again = () => q('UPDATE organizations SET authenticator_step = 0 WHERE id = $1', [C.organizationId]);
    const freshSms = () => q("UPDATE customer_codes SET sent_at = now() - interval '2 minutes', first_at = now() - interval '2 hours' WHERE mobile = $1", [C.mobile]);
    assert.equal(C.totpSecret, undefined);
    assert.equal((await post('/api/org-reset/totp-verify', {})).status, 404);
    assert.equal((await get(`/api/admin/organizations/${C.organizationId}/authenticator`, admin)).status, 404);
    assert.equal((await get(at)).status, 401);
    assert.equal((await get(at, C.token)).on, false);
    const key = await post(at + '/start', {}, C.token), code = () => authenticator.generate(key.secret), wrong = () => code() === '111112' ? '111113' : '111112';
    assert.match(key.link, /^otpauth:\/\/totp\/seePlan/);
    assert.ok((await login()).token); // not on before its first code
    assert.equal((await post(at + '/on', { code: wrong() }, C.token)).status, 400);
    const on = await post(at + '/on', { code: code(), keep: true }, C.token);
    assert.match(on.device, /^[0-9a-f]{64}$/);
    assert.equal((await post(at + '/start', {}, C.token)).status, 409);
    assert.match((await q('SELECT totp_secret FROM organizations WHERE id = $1', [C.organizationId]))[0].totp_secret, /^enc:/);
    assert.equal((await q('SELECT 1 FROM known_devices WHERE token_hash = $1', [on.device])).length, 0); // only its hash
    // This phone goes on; another one is asked, and the same code works once.
    assert.ok((await login({ device: on.device })).token);
    const ask = await login({ device: 'f'.repeat(64) });
    assert.deepEqual([ask.next, ask.token, ask.organization], ['authenticator', undefined, undefined]);
    assert.equal((await login({ code: code() })).status, 400);
    await again();
    assert.equal((await login({ passkey: 'not-this', code: code() })).status, 401);
    assert.equal((await login({ code: wrong() })).status, 400);
    const short = await login({ code: code(), keep: false });
    assert.deepEqual([!!short.token, short.device], [true, undefined]);
    await again();
    const kept = await login({ code: code(), keep: true });
    assert.ok((await login({ device: kept.device })).token);
    const D = await signUp();
    assert.equal((await q("SELECT count(*)::int AS n FROM known_devices WHERE organization_id = $1", [D.organizationId]))[0].n, 0);
    // Without the app at hand: a text message.
    await freshSms();
    assert.equal((await login({ sendSms: true })).next, 'sms');
    const smsCode = texts().pop().code;
    assert.equal((await login({ smsCode: smsCode === '111112' ? '111113' : '111112' })).status, 400);
    assert.ok((await login({ smsCode })).token);
    // Off again needs a code as well. A new password forgets the phones.
    assert.equal((await post(at + '/off', {}, C.token)).next, 'authenticator');
    assert.equal((await get(at, C.token)).on, true);
    await freshSms();
    await post('/api/org-reset/start', { mobile: C.mobile });
    assert.equal((await post('/api/org-reset/confirm', { mobile: C.mobile, code: texts().pop().code, newPasskey: 'another1' })).status, 200);
    assert.equal((await login({ passkey: 'another1', device: kept.device })).next, 'authenticator');
    await again();
    const { token } = await login({ passkey: 'another1', code: code() });
    await again();
    assert.equal((await post(at + '/off', { code: code() }, token)).off, true);
    assert.ok((await login({ passkey: 'another1' })).token);
    // Guessing stops.
    const G = await signUp(), k = await post(at + '/start', {}, G.token);
    await post(at + '/on', { code: authenticator.generate(k.secret) }, G.token);
    let last; for(let i = 0; i < 7; i++) last = await post('/api/org-login', { mobile: G.mobile, passkey: G.passkey, code: '000000' });
    assert.equal(last.status, 429);
  });
  await t.test('a blocked number doesn\u2019t say whose it was, and only the owner can remove the old account', async () => {
    const C = await signUp();
    await post(`/api/admin/organizations/${C.organizationId}/suspend`, { note: 'unpaid' }, admin);
    const no = await post('/api/signup', { companyName: 'Someone new', ownerName: 'N', mobile: C.mobile, passkey: 'secret1' });
    assert.deepEqual([no.status, no.blocked, no.boatName, no.ownerName], [409, true, undefined, undefined]);
    await q("INSERT INTO pro_payments (id, organization_id, purpose, swipe_payment_id, amount, currency, status) VALUES ('pp-t', $1, 'due_clearance', 'swipe-t', 500, 'MVR', 'COMPLETED')", [C.organizationId]);
    const resolve = passkey => post('/api/blocked-numbers/resolve', { reference: 'swipe-t', choice: 'new', passkey });
    for(const pin of [undefined, 'wrong1']) assert.equal((await resolve(pin)).wrongPin, true);
    assert.equal((await q('SELECT 1 FROM organizations WHERE id = $1', [C.organizationId])).length, 1);
    assert.equal((await resolve(C.passkey)).status, 200);
    assert.equal((await q('SELECT 1 FROM organizations WHERE id = $1', [C.organizationId])).length, 0);
  });
  await t.test('sign-in and sign-up stop answering one place that keeps trying', async () => {
    let last; for(let i = 0; i < 61; i++) last = await post('/api/signup', {}, undefined, 'flood');
    assert.equal(last.status, 429);
    assert.equal((await post('/api/signup', {}, undefined, 'calm')).status, 400);
  });
  await t.test('the super admin sees the whole app', async () => {
    const day = n => new Date(Date.now() + 5 * 3600000 + n * 86400000).toISOString().slice(0, 10), today = day(0);
    const F = await signUp({ ownerType: 'speedboat', companyName: 'Whale Express', boatName: 'Whale 1' }), K = await signUp({ companyName: 'Dolphin Supply', boatName: 'Dolphin 1' });
    const own = async (method, p, body) => { const x = await call(method, `/api/speed/${F.boatId}${p}`, { token: F.token, body }); assert.equal(x.status, 200, `${method} ${p}: ${x.error}`); return x; };
    await own('PUT', '/seats', { port: { rows: 2, cols: 2 }, star: { rows: 2, cols: 2 }, off: [], passengers: 8 });
    await own('PUT', '/routes/admin-route', { stops: ['Male', 'Maafushi'], fares: { '0-1': { local: 150, usd: 20 } }, childPct: 50, parcel: 40 });
    await own('POST', '/trips', { id: 'admin-trip-1', boatId: F.boatId, routeId: 'admin-route', day: today, leaves: '23:59' });
    const { code } = await own('POST', '/trips/admin-trip-1/bookings', { id: 'admin-book-1', from: 0, to: 1, name: 'Zaina Moosa', mobile: '7655001', method: 'cash', people: [{ name: 'Zaina Moosa', seat: '1', idNo: 'A998877' }] });
    assert.equal((await call('POST', `/api/staff/${F.boatId}/people`, { token: F.token, body: { id: 'admin-staff-1', name: 'Zubair', mobile: '7655002', job: 'captain', boatId: F.boatId } })).status, 200);
    assert.equal((await call('PUT', `/api/staff/${F.boatId}/people/admin-staff-1/pay`, { token: F.token, body: { type: 'monthly', basic: 43219 } })).status, 200);
    const cargoTrip = await get(K.data + 'trips', K.token);
    assert.equal((await put(K.data + 'trips', [trip({ id: 'admin-cargo', date: today, departureTime: '10:00' })], K.token, cargoTrip.version)).status, 200);

    // Waiting to be allowed, and why its trip can't be found.
    const before = await get('/api/admin/overview', admin);
    assert.ok(before.waiting.some(x => x.id === F.organizationId) && !before.waiting.some(x => x.id === K.organizationId));
    const trips = async d => (await get(`/api/admin/trips${d ? `?day=${d}` : ''}`, admin)).trips;
    const mine = (await trips()).find(x => x.id === 'admin-trip-1');
    assert.deepEqual([mine.company, mine.seats, mine.sold, mine.hidden], ['Whale Express', 8, 1, 'Ticket sales are not allowed yet']);
    assert.deepEqual((await trips(today)).filter(x => x.id === 'admin-cargo').map(x => [x.kind, x.company, x.stops, x.status]), [['cargo', 'Dolphin Supply', ['Male', 'Hulhumale'], 'open']]);
    assert.equal((await trips(day(1))).some(x => x.id === 'admin-trip-1'), false);
    assert.equal((await get('/api/admin/trips?day=nonsense', admin)).status, 400);

    // Allowed: the owner is told once, the trip can be found.
    const told = async () => (await get('/api/notices', F.token)).list.filter(x => /buy your tickets/.test(x.title)).length;
    const wait = async (n, more = 40) => { while(await told() < n && more--) await new Promise(r => setTimeout(r, 50)); return told(); };
    const sales = (id, allow) => post(`/api/admin/organizations/${id}/sales`, { allow }, admin);
    assert.equal((await sales(F.organizationId, true)).status, 200);
    assert.equal(await wait(1), 1);
    await sales(F.organizationId, true); await new Promise(r => setTimeout(r, 200));
    assert.equal(await told(), 1);
    assert.equal((await sales('org-none', true)).status, 404);
    assert.equal((await trips()).find(x => x.id === 'admin-trip-1').hidden, '');
    const after = await get('/api/admin/overview', admin);
    assert.equal(after.waiting.some(x => x.id === F.organizationId), false);
    assert.equal(after.trips.hidden, before.trips.hidden - 1);

    // Tickets by code, number and name; people of every kind.
    for(const find of [code, code.toLowerCase(), '7655001', '765 5001', 'zaina']) assert.deepEqual((await get(`/api/admin/tickets?q=${encodeURIComponent(find)}`, admin)).tickets.map(x => [x.code, x.company, x.paid, x.total]), [[code, 'Whale Express', true, 150]], find);
    for(const find of ['%', "' OR 1=1 --", 'nobody at all']) assert.deepEqual((await get(`/api/admin/tickets?q=${encodeURIComponent(find)}`, admin)).tickets, [], find);
    assert.deepEqual((await get('/api/admin/people?q=zubair', admin)).staff.map(x => [x.name, x.company, x.boat]), [['Zubair', 'Whale Express', 'Whale 1']]);
    assert.deepEqual((await get(`/api/admin/people?q=${F.mobile}`, admin)).owners.map(x => x.company), ['Whale Express']);
    const { more } = await get(`/api/admin/organizations/${F.organizationId}/more`, admin);
    assert.deepEqual([more.staff.length, more.routes, more.sold.tickets, more.sold.mvr, more.sold.coming, more.trips.length], [1, 1, 1, 150, 1, 1]);
    assert.equal((await get('/api/admin/organizations/org-none/more', admin)).status, 404);
    // No pay, ID numbers, PINs or secrets on any of these.
    const all = JSON.stringify([more, after, await trips(), await get('/api/admin/people?q=zubair', admin), await get('/api/admin/tickets?q=zaina', admin), await get('/api/admin/organizations', admin)]);
    assert.doesNotMatch(all, /43219|A998877|scrypt|passkey|totp|"pin/i);

    // Messages: only to those they are for.
    const heard = async token => (await get('/api/notices', token)).list.some(x => x.title === 'Rough sea');
    assert.equal((await post('/api/admin/message', { to: 'company', organizationId: F.organizationId, title: 'Rough sea', body: 'Stay in.' }, admin)).sent, 1);
    for(let i = 0; i < 40 && !(await heard(F.token)); i++) await new Promise(r => setTimeout(r, 50));
    assert.deepEqual([await heard(F.token), await heard(K.token)], [true, false]);
    for(const bad of [{ to: 'owners', title: ' ' }, { to: 'constructor', title: 'x' }, { title: 'x' }]) assert.equal((await post('/api/admin/message', bad, admin)).status, 400);
    assert.equal((await post('/api/admin/message', { to: 'company', organizationId: 'org-none', title: 'x' }, admin)).status, 404);

    // Suspended: shown as such, its numbers are listed as blocked, and all is written down.
    assert.equal((await post(`/api/admin/organizations/${F.organizationId}/suspend`, { note: 'unpaid' }, admin)).status, 200);
    assert.equal((await trips()).find(x => x.id === 'admin-trip-1').hidden, 'The company is suspended');
    const blocked = await get('/api/admin/blocked-numbers', admin);
    assert.ok(blocked.groups.some(g => g.boatName === 'Whale Express' && g.numbers.some(n => n.mobile === F.mobile)));
    assert.equal((await call('DELETE', `/api/admin/organizations/${F.organizationId}`, { token: admin })).status, 200);
    const other = (await post('/api/admin/login', { username: 'boss', passkey: 'secret1' })).token;
    const { log, devices } = await get('/api/admin/log', admin);
    assert.ok(devices > 1);
    assert.deepEqual(log.slice(0, 4).map(x => [x.what, x.about]), [['Signed in', ''], ['Deleted the company', 'Whale Express'], ['Suspended the company', 'Whale Express'], ['Sent a message: Rough sea', '']]);
    await post('/api/admin/login', { username: 'boss', passkey: 'wrong' });
    assert.equal((await get('/api/admin/log', admin)).log.length, log.length, 'what was refused is not in it');
    assert.equal((await post('/api/admin/sign-out-others', {}, admin)).status, 200);
    assert.deepEqual([(await get('/api/admin/log', other)).status, (await get('/api/admin/log', admin)).devices], [401, 1]);
  });
  await t.test('the super admin sees what each boat did in the app', async () => {
    const today = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10), month = today.slice(0, 7), at = new Date().toISOString();
    const F = await crew(await signUp({ ownerType: 'speedboat', companyName: 'Manta Express', boatName: 'Manta 1' })), K = await crew(await signUp({ companyName: 'Tuna Supply', boatName: 'Tuna 1' }));
    const lines = async () => { const x = await get('/api/admin/usage-lines', admin); return x.points.at(-1); }, was = await lines();
    const own = async (method, p, body) => { const x = await call(method, `/api/speed/${F.boatId}${p}`, { token: F.token, body }); assert.equal(x.status, 200, `${method} ${p}: ${x.error}`); return x; };
    await own('PUT', '/seats', { port: { rows: 2, cols: 2 }, star: { rows: 2, cols: 2 }, off: [], passengers: 8 });
    await own('PUT', '/routes/usage-route', { stops: ['Male', 'Maafushi'], fares: { '0-1': { local: 150, usd: 20 } }, childPct: 50, parcel: 40 });
    await own('POST', '/trips', { id: 'usage-trip-1', boatId: F.boatId, routeId: 'usage-route', day: today, leaves: '23:59' });
    const book = (id, seats, method) => own('POST', '/trips/usage-trip-1/bookings', { id, from: 0, to: 1, name: 'Zaina', mobile: '7655001', method, people: seats.map(seat => ({ name: 'Z' + seat, seat })) });
    await book('usage-book-1', ['1', '2'], 'cash'); await book('usage-book-2', ['3']); await book('usage-book-3', ['4']);
    await own('POST', '/bookings/usage-book-3/cancel', {});
    await q("UPDATE speed_trips SET status = 'done' WHERE id = 'usage-trip-1'");
    for(const [i, status, paid] of [[1, 'collected', true], [2, 'collected', false], [3, 'waiting', false]]){
      await q("INSERT INTO speed_parcels (id, code, trip_id, data, price, status, made_by, paid_at) VALUES ($1, $1, 'usage-trip-1', '{\"from\":0,\"to\":1}', 40, 'waiting', 'x', CASE WHEN $2 THEN now() END)", ['usage-parcel-' + i, paid]);
      if(status === 'collected') await own('POST', `/parcels/usage-parcel-${i}`, { status });
    }

    // A supply boat: two delivered here, one on the way, and older ones already folded into the month.
    const save = async (key, value) => { const x = await get(K.data + key, K.token); assert.equal((await put(K.data + key, value, K.token, x.version)).status, 200, key); };
    const pack = (id, more) => ({ id, name: 'Hidden Sender', mobile: '7000009', island: 'Feridhoo', status: 'delivered', items: [], total: 100, createdAt: at, deliveredAt: at, ...more });
    const packs = [pack('U1', { paid: true, invoiceId: 'i1' }), pack('U2', { invoiceId: 'i2', total: 50 }), pack('U3', { status: 'loaded', deliveredAt: null }), pack('U4', { paid: true, foldedIntoReport: true, total: 999 })];
    await save('shipments', packs);
    await save('trips', [trip({ id: 'u1', date: today, finished: true, departed: true }), trip({ id: 'u2', date: '2026-01-05' }), trip({ id: 'u3', date: today, cancelled: true }), trip({ id: 'u4', date: today, finished: true })]);
    await setSettings(K, s => { s.monthlyReports = { [month]: { revenue: 700, shipmentCount: 7, byIsland: { Maalhos: { count: 7, revenue: 700 } } } }; });

    const of = async id => get(`/api/admin/boats/${id}/usage`, admin), f = await of(F.boatId), k = await of(K.boatId);
    const pick = (x, ...keys) => keys.map(y => x[y]);
    assert.deepEqual(pick(f.total, 'done', 'bookings', 'seats', 'lost', 'mvr', 'pkgPaid', 'pkgPaidMvr', 'pkgDue', 'pkgDueMvr'), [1, 2, 3, 1, 300, 1, 40, 1, 40]);
    assert.deepEqual(pick(k.total, 'done', 'cancelled', 'unmarked', 'pkgPaid', 'pkgPaidMvr', 'pkgDue', 'pkgDueMvr'), [1, 2, 1, 8, 800, 1, 50], 'closed without leaving is not done');
    assert.deepEqual([k.months.map(x => x.month), k.months[0].done, k.places[0]], [[month, '2026-01'], 1, { place: 'Maalhos', count: 7 }]);
    assert.deepEqual([f.places, f.trips.map(x => x.id)], [[{ place: 'Male \u2192 Maafushi', count: 3 }], ['usage-trip-1']]);
    assert.deepEqual(k.people.map(p => [p.name, p.role, p.days]).sort(), [['Ali', 'staff', 1], ['Mona', 'manager', 1], ['Owner', 'owner', 1]]);
    assert.equal((await get('/api/admin/boats/none/usage', admin)).status, 404);

    // All boats of a month, or since the start.
    const month1 = await get('/api/admin/usage', admin), all = await get('/api/admin/usage?month=all', admin), old = await get('/api/admin/usage?month=2026-01', admin);
    const row = (x, id) => x.boats.find(b => b.id === id);
    assert.deepEqual([row(month1, K.boatId).pkgPaid, row(month1, K.boatId).unmarked, row(all, K.boatId).unmarked, row(old, K.boatId).unmarked, row(old, F.boatId).bookings], [8, 0, 1, 1, 0]);
    assert.ok(month1.people.owners >= 2 && month1.people.staff >= 4 && month1.joined.companies >= 2);
    assert.equal(all.total.pkgPaidMvr, all.boats.reduce((n, b) => n + b.pkgPaidMvr, 0));
    assert.equal((await get('/api/admin/usage?month=2026-13', admin)).status, 400);
    assert.doesNotMatch(JSON.stringify([f, k, month1]), /Hidden Sender|7000009/);

    // The graph: today's point, which keeps a package after the boat's list forgot it, and not one that was undone.
    const now = await lines(), more = x => pick(x, 'people', 'trips', 'bookings', 'packages').map((n, i) => n - pick(was, 'people', 'trips', 'bookings', 'packages')[i]);
    assert.deepEqual([now.at, more(now)], [today, [0, 2, 2, 5]]);
    await save('shipments', [{ ...packs[1], status: 'loaded', deliveredAt: null }]);
    assert.equal((await lines()).packages, now.packages - 1);
    const range = p => get(`/api/admin/usage-lines?${p}`, admin), all2 = await range('all=1'), year = await range(`from=2026-01-01&to=${today}`), one = await range(`from=${today}&to=${today}`);
    assert.deepEqual([(await range('')).points.length, all2.to, one.points.length, one.byMonth, year.byMonth, year.points[0].at, year.points.at(-1).at], [30, today, 1, false, true, '2026-01', month]);
    assert.ok(all2.points.at(-1).people >= 7 && year.points.at(-1).packages >= 8);
    for(const p of ['from=2026-02-30&to=2026-03-01', 'from=x', `from=${today}&to=2026-01-01`, 'from=2099-01-01&to=2099-01-02']) assert.equal((await range(p)).status, 400, p);

    // Setup: what is there and what is missing, for the owner only.
    const F1 = await get('/api/fleet/setup', F.token), K1 = await get('/api/fleet/setup', K.token);
    assert.deepEqual([F1.routes, F1.boats.map(b => [b.name, b.seats, b.details, b.times, b.papers])], [1, [['Manta 1', 8, false, false, false]]]);
    assert.deepEqual([K1.routes, K1.boats.length, K1.boats[0].times, K1.boats[0].seats], [0, 1, false, 0]);
    assert.deepEqual([F1.agents, (await call('PUT', `/api/agents/${F.boatId}/7806811`, { token: F.token, body: { type: 'agency', business: 'Sun Tours', boats: null, reach: 'all', islands: [], commOn: false, pay: 'first', kind: 'pct', comm: '', commUsd: '', limit: '', limitUsd: '', seats: 10 } })).status], [[], 200]);
    assert.deepEqual([(await get('/api/fleet/setup', F.token)).agents, (await get('/api/fleet/setup', K.token)).agents], [[{ type: 'agency', name: 'Sun Tours' }], []]);
    const at2 = `/api/staff/${F.boatId}/people`;
    assert.equal((await call('POST', at2, { token: F.token, body: { id: 'setup-captain', name: 'Cap', job: 'captain', boatId: F.boatId } })).status, 200);
    await own('PUT', '/schedules/setup-times', { boatId: F.boatId, routeId: 'usage-route', back: false, days: [0, 1, 2, 3, 4, 5, 6], leaves: '10:00', from: today });
    const F3 = await get('/api/fleet/setup', F.token), F2 = F3.boats[0], jobs = x => x.people.map(p => `${p.name} ${p.job}`).sort();
    assert.deepEqual([F2.times, jobs(F1), jobs(F3)], [true, ['Ali crew', 'Bee crew', 'Mona manager'], ['Ali crew', 'Bee crew', 'Cap captain', 'Mona manager']]);
    assert.ok([401, 403].includes((await call('POST', '/api/fleet/setup/done', { token: K.manager })).status));
    await call('POST', '/api/fleet/setup/done', { token: F.token });
    assert.deepEqual([F1.closed, (await get('/api/fleet/setup', F.token)).closed, (await get('/api/fleet/setup', K.token)).closed], [false, true, false]);
    assert.ok([401, 403].includes((await get('/api/fleet/setup', K.manager || K.staff)).status));
  });
  await t.test('booked by the boat: on board first, paid later; booked in the app: paid first', async () => {
    const boat = await signUp({ ownerType: 'speedboat' }), at = `/api/speed/${boat.boatId}`, pub = '/api/public/speed'; await crew(boat);
    const own = (m, path, body, token = boat.token) => call(m, at + path, { token, body }), at5 = h => new Date(Date.now() + (5 + h) * 36e5).toISOString();
    await q("UPDATE organizations SET sells = 'yes' WHERE id = (SELECT organization_id FROM boats WHERE id = $1)", [boat.boatId]);
    await own('PUT', '/seats', { port: { rows: 5, cols: 2 }, star: { rows: 5, cols: 2 }, off: [], passengers: 20 });
    await own('PUT', '/routes/later-route', { stops: ['Male', 'Maafushi'], fares: { '0-1': { local: 100, usd: 20 } }, childPct: 100, parcel: 0 });
    assert.equal((await own('POST', '/trips', { id: 'later-trip-1', boatId: boat.boatId, routeId: 'later-route', day: at5(3).slice(0, 10), leaves: at5(3).slice(11, 16) })).status, 200);
    let n = 0;
    const body = (seat, name, more) => ({ id: `later-book-${++n}`, from: 0, to: 1, name, mobile: '7009911', people: [{ seat: String(seat), name }], ...more });
    const sell = async (...a) => { const r = await own('POST', '/trips/later-trip-1/bookings', body(...a)); assert.equal(r.status, 200, r.error); return r.code; };
    const buy = async (...a) => { const r = await post(`${pub}/trips/later-trip-1/bookings`, body(...a)); assert.equal(r.status, 200, r.error); return r.code; };
    const scan = async code => { const [a, b] = [await own('POST', '/scan', { code }), await own('POST', '/trips/later-trip-1/scan', { code })]; assert.equal(a.state, b.state); return a; };
    const boat1 = await sell(1, 'Ann'), app = await buy(2, 'Ben'), ticket = async code => (await get(`${pub}/tickets/${code}`)).ticket;
    assert.equal((await own('POST', '/trips/later-trip-1/boarding', { start: true })).status, 200);
    let a = await scan(boat1), b = await scan(app);
    assert.deepEqual([a.state, a.booking.paidAt, a.booking.payFirst, b.state, b.booking.payFirst], ['valid', null, false, 'unpaid', true]);
    const board = (id, on = true) => own('POST', `/bookings/${id}/board`, { on });
    assert.deepEqual([(await board(b.booking.id)).status, (await board(a.booking.id)).status, (await scan(boat1)).state, (await scan(boat1)).booking.paidAt], [402, 200, 'used', null]);
    // On board and not paid: it can't be cancelled any more, only paid.
    assert.equal((await own('POST', `/bookings/${a.booking.id}/cancel`, {})).status, 409);
    // Turned off: nobody new, and who is on board can still come off.
    assert.equal((await own('PUT', '/boarding', { unpaid: false })).status, 200);
    assert.deepEqual([(await board(a.booking.id, false)).status, (await board(a.booking.id)).status, (await scan(boat1)).state], [200, 402, 'unpaid']);
    assert.equal((await own('PUT', '/boarding', { unpaid: true })).status, 200);
    // Staff add a seat to what a customer booked: still paid first. A customer adds one to what the boat booked: from then on too.
    assert.equal(await sell(3, 'Ben', { join: app }), app);
    assert.equal((await scan(app)).state, 'unpaid');
    const mixed = await sell(4, 'Cam');
    assert.equal((await scan(mixed)).state, 'valid');
    assert.equal(await buy(5, 'Cam', { join: mixed, codes: [mixed] }), mixed);
    assert.equal((await scan(mixed)).state, 'unpaid');
    assert.equal((await ticket(app)).boards, false);
    assert.deepEqual([(await ticket(boat1)).boards, (await ticket(boat1)).name], [true, '']); // not signed in: the code, no name
    // Paid: on board like everybody.
    assert.equal((await own('POST', `/bookings/${b.booking.id}/pay`, { method: 'cash' })).status, 200);
    assert.equal((await board(b.booking.id)).status, 200);
    // The trip ends. Whoever sold a ticket hears who has not paid; the rest goes to the owner and the managers.
    const byStaff = async (seat, name, mobile, token) => { const r = await own('POST', '/trips/later-trip-1/bookings', body(seat, name, { mobile }), token); assert.equal(r.status, 200, r.error); return r.code; };
    const ali = (await get(`/api/staff/${boat.boatId}`, boat.token)).people.find(x => x.name === 'Ali');
    assert.equal((await call('PUT', `/api/staff/${boat.boatId}/people/${ali.id}/allow`, { token: boat.token, body: { sell: true } })).status, 200);
    const eve = await byStaff(6, 'Eve', '7009922', boat.staff);
    await byStaff(7, 'Fay', '7009933', boat.manager);
    await q("UPDATE speed_bookings SET keep_until = NULL WHERE code = $1", [mixed]);
    const notices = async (token, title) => { await new Promise(r => setTimeout(r, 300)); return (await get('/api/notices', token)).list.filter(x => title.test(x.title)); };
    assert.deepEqual([(await own('GET', '/owed')).bookings.length, (await own('GET', '')).owed.n], [0, 0]); // not before it has ended
    await q("UPDATE speed_trips SET day = $1, leaves = $2 WHERE id = 'later-trip-1'", [at5(0).slice(0, 10), at5(0).slice(11, 16)]);
    for(const step of [0, 1]) assert.equal((await own('POST', '/trips/later-trip-1/next', { step })).status, 200);
    const names = async token => (await own('GET', '/owed', undefined, token)).bookings.map(x => x.name).sort();
    assert.deepEqual([await names(boat.token), await names(boat.manager), await names(boat.staff)], [['Ann', 'Cam', 'Eve', 'Fay'], ['Ann', 'Cam', 'Eve', 'Fay'], ['Eve']]);
    assert.deepEqual([(await own('GET', '/trips/later-trip-1')).trip.owing, (await own('GET', '?day=' + at5(0).slice(0, 10))).trips.find(x => x.id === 'later-trip-1').owing], Array(2).fill({ people: 5, total: 500, totalUsd: 0 }));
    assert.deepEqual((await own('GET', '', undefined, boat.staff)).owed, { n: 1, total: 100, totalUsd: 0 });
    for(const [token, title, who] of [[boat.staff, 'Trip finished, MVR 100 not paid', /^Eve, MVR 100\. Male to/], [boat.manager, 'Trip finished, MVR 100 not paid', /^Fay/], [boat.token, 'Trip finished, MVR 300 not paid', /^Ann, MVR 100\. Cam, MVR 200\./]]){
      const [x, ...more] = await notices(token, /^Trip finished/);
      assert.deepEqual([x.title, more.length, x.url], [title, 0, `/fleet/#go/${boat.boatId}/owed`]); assert.match(x.body, who);
    }
    // Asked for the money, once an hour; the seller also when they work on another boat now.
    const one = (await own('GET', '/owed', undefined, boat.staff)).bookings[0], told = async code => (await q("SELECT title, who FROM notices WHERE url = $1 ORDER BY id DESC", [`/customer/#t/${code}`]));
    assert.deepEqual([one.code, one.inApp, one.remindedAt, one.trip.boatName !== ''], [eve, false, null, true]);
    assert.equal((await own('POST', `/bookings/${a.booking.id}/remind`, {}, boat.staff)).status, 409); // not theirs
    assert.equal((await own('POST', `/bookings/${one.id}/remind`, {}, boat.staff)).status, 200);
    assert.equal((await own('POST', `/bookings/${one.id}/remind`, {})).status, 429);
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual((await told(eve))[0], { title: 'Please pay for your trip', who: 'customer:7009922' });
    // Paid: off the list, and no ticket is announced for a trip that is over.
    assert.equal((await own('POST', `/bookings/${one.id}/pay`, { method: 'cash' }, boat.staff)).status, 200);
    await new Promise(r => setTimeout(r, 300));
    assert.equal((await told(eve))[0].title, 'Payment received');
    assert.deepEqual([await names(boat.staff), (await own('POST', `/bookings/${one.id}/remind`, {})).status], [[], 409]);
  });
  await t.test('a ticket scanned from anywhere, and boarding before its time', async () => {
    const boat = await signUp({ ownerType: 'speedboat' }), other = await signUp({ ownerType: 'speedboat' }), at = `/api/speed/${boat.boatId}`; await crew(boat);
    const own = (m, path, body, token = boat.token) => call(m, at + path, { token, body: body || {} }), at5 = h => new Date(Date.now() + (5 + h) * 36e5).toISOString(), wait = () => new Promise(r => setTimeout(r, 300));
    const bee = (await post('/api/staff-login/' + boat.boatId, { pin: '2222' })).token, ali = (await get(`/api/staff/${boat.boatId}`, boat.token)).people.find(x => x.name === 'Ali');
    assert.equal((await call('PUT', `/api/staff/${boat.boatId}/people/${ali.id}/allow`, { token: boat.token, body: { board: true } })).status, 200);
    await own('PUT', '/seats', { port: { rows: 5, cols: 2 }, star: { rows: 5, cols: 2 }, off: [], passengers: 20 });
    await own('PUT', '/routes/early-route', { stops: ['Male', 'Maafushi'], fares: { '0-1': { local: 100, usd: 20 } }, childPct: 100, parcel: 0 });
    for(const [id, h] of [['early-trip-1', 3], ['early-trip-2', 30]]) assert.equal((await own('POST', '/trips', { id, boatId: boat.boatId, routeId: 'early-route', day: at5(h).slice(0, 10), leaves: at5(h).slice(11, 16) })).status, 200);
    const sell = async (trip, seat, method) => { const r = await own('POST', `/trips/${trip}/bookings`, { id: `early-b-${trip}-${seat}`, from: 0, to: 1, name: 'Ann', mobile: '7001122', method, people: [{ seat: String(seat), name: 'Ann' }] }); assert.equal(r.status, 200, r.error); return r.code; };
    const paid = await sell('early-trip-1', 1, 'cash'), open = await sell('early-trip-1', 2), later = await sell('early-trip-2', 1, 'cash'), scan = (code, token = boat.token, base = at) => post(base + '/scan', { code }, token);
    // What the code is, for whoever may see it.
    let r = await scan('SEAFARE:' + paid, boat.staff);
    assert.deepEqual([r.state, r.trip.id, r.trip.boardOpen, r.trip.boardEarly, r.trip.boards.time, r.can.board], ['valid', 'early-trip-1', false, true, at5(2.5).slice(11, 16), true]);
    assert.deepEqual([(await scan(open)).state, (await scan('NOPE')).state, (await scan(paid, other.token, `/api/speed/${other.boatId}`)).state, (await scan(paid)).booking.name], ['valid', 'unknown', 'unknown', 'Ann']);
    assert.equal((await scan(paid, null)).status, 401);
    const id = r.booking.id, board = token => own('POST', `/bookings/${id}/board`, {}, token), ask = (token, trip = 'early-trip-1') => own('POST', `/trips/${trip}/boarding/ask`, {}, token), start = (token, yes = true, trip = 'early-trip-1') => own('POST', `/trips/${trip}/boarding`, { start: yes }, token);
    const told = async (token, title) => { await wait(); return (await get('/api/notices', token)).list.filter(x => x.title === title); };
    assert.equal((await board(boat.staff)).status, 409);
    // Asked twice, told once; not by somebody who boards nobody, and only the owner or a manager starts it.
    await call('PUT', `/api/staff/${boat.boatId}/people/${(await get(`/api/staff/${boat.boatId}`, boat.token)).people.find(x => x.name === 'Bee').id}/allow`, { token: boat.token, body: { board: false } });
    assert.deepEqual([(await ask(bee)).status, (await start(boat.staff)).status, (await ask(boat.staff, 'early-trip-2')).status, (await start(boat.token, true, 'early-trip-2')).status, (await start(boat.token, 'yes')).status], [403, 403, 409, 409, 400]);
    assert.deepEqual((await Promise.all([ask(boat.staff), ask(boat.staff)])).map(x => x.status), [200, 200]);
    for(const token of [boat.token, boat.manager]){ const [n, ...more] = await told(token, 'Start boarding now?'); assert.equal(more.length, 0); assert.match(n.body, /^Ali asks to start boarding\./); assert.equal(n.url, `/fleet/#go/${boat.boatId}/early-trip-1/board`); }
    assert.equal((await scan(paid)).trip.boardAsk.name, 'Ali');
    // Not yet: whoever asked hears it and may ask again.
    assert.equal((await start(boat.manager, false)).status, 200);
    assert.equal((await told(boat.staff, 'Boarding does not start yet')).length, 1);
    assert.equal((await scan(paid)).trip.boardAsk, undefined);
    await ask(boat.staff);
    // Yes: from that minute, with the name of who approved it.
    assert.deepEqual((await Promise.all([start(boat.manager), start(boat.manager)])).map(x => x.status), [200, 200]);
    r = await scan(paid, boat.staff);
    assert.deepEqual([r.trip.boardOpen, r.trip.boardBy, r.trip.boardAsk], [true, 'Mona', undefined]);
    assert.ok([at5(0), at5(-1 / 60)].some(x => x.slice(11, 16) === r.trip.boards.time), r.trip.boards.time);
    const [yes, ...twice] = await told(boat.staff, 'Boarding can start now');
    assert.equal(twice.length, 0); assert.match(yes.body, /^Mona approved it\./); assert.equal(yes.url, `/fleet/#go/${boat.boatId}/early-trip-1/scan`);
    assert.equal((await told(bee, 'Boarding can start now')).length, 0);
    assert.equal((await start(boat.token)).by, 'Mona');
    // The main screen: every boat that is boarding, for whoever boards.
    const now = async token => { const r = await get(at + '/boarding', token); assert.equal(r.status, 200); return r; };
    let on = await now(boat.token);
    assert.deepEqual([on.trips.map(x => [x.id, x.sold, x.boarded]), (await now(boat.staff)).trips.length, (await now(bee)).off, (await now(bee)).trips.length], [[['early-trip-1', 2, 0]], 1, true, 0]);
    // Who gets on at a later island is counted too.
    await q("UPDATE speed_bookings SET from_stop = 1 WHERE trip_id = 'early-trip-1'");
    assert.equal((await now(boat.token)).trips[0].sold, 2);
    await q("UPDATE speed_bookings SET from_stop = 0 WHERE trip_id = 'early-trip-1'");
    assert.equal((await get(at + '/boarding', other.token)).status, 403);
    assert.deepEqual((await get(`/api/speed/${other.boatId}/boarding`, other.token)).trips, []);
    assert.equal((await get('/api/public/speed/tickets/' + paid)).trip.boards.time, r.trip.boards.time); // the passenger sees it too
    assert.equal((await board(boat.staff)).status, 200);
    assert.equal((await scan(paid)).state, 'used');
    // At sea: everybody of the boat sees it, also who boards nobody.
    await q("UPDATE speed_trips SET status = 'sea', step = 1 WHERE id = 'early-trip-1'");
    for(const token of [boat.token, boat.manager, boat.staff, bee]){ const { sea } = await now(token); assert.deepEqual(sea.map(x => [x.id, x.kind, x.at, x.next]), [['early-trip-1', 'speedboat', undefined, sea[0].stops[1]]]); }
    await q("UPDATE speed_trips SET step = 2 WHERE id = 'early-trip-1'");
    assert.equal((await now(bee)).sea[0].at, (await now(bee)).sea[0].stops[1]);
    assert.deepEqual((await get(`/api/speed/${other.boatId}/boarding`, other.token)).sea, []);
    await q("UPDATE speed_trips SET status = 'open', step = 0 WHERE id = 'early-trip-1'");
    // Another departure time: boarding goes by the usual minutes again.
    assert.equal((await own('PUT', '/trips/early-trip-1/time', { leaves: at5(4).slice(11, 16), day: at5(4).slice(0, 10) })).status, 200);
    assert.deepEqual([(await scan(open)).trip.boardOpen, (await scan(open)).trip.boardBy, (await scan(open)).trip.boards.time], [false, undefined, at5(3.5).slice(11, 16)]);
    // A captain changes the boarding time only when the owner or a manager lets them.
    const lets = (body, token = boat.token, who = ali.id) => call('PUT', `/api/staff/${boat.boatId}/people/${who}/allow`, { token, body }).then(x => x.status), seen = async token => (await get(`/api/staff/${boat.boatId}`, token)).people.find(x => x.id === ali.id).allow.early;
    assert.deepEqual([await lets({ early: true }), await seen(boat.manager)], [400, undefined]); // not a captain
    await q("UPDATE staff_people SET job = 'captain' WHERE id = $1", [ali.id]);
    assert.deepEqual([await seen(boat.token), await seen(boat.manager), (await start(boat.staff)).status, (await scan(open, boat.staff)).can.early], [false, false, 403, false]);
    assert.deepEqual([await lets({ early: true }, boat.staff), await lets({ early: true }, boat.manager), await seen(boat.token)], [403, 200, true]);
    assert.equal(await lets({ board: false }), 200); assert.equal((await start(boat.staff)).status, 403); await lets({ board: true });
    assert.equal(await lets({ board: true }, boat.token, (await get(`/api/staff/${boat.boatId}`, boat.token)).people.find(x => x.name === 'Bee').id), 200);
    // Another crew member asks: the captain is asked too, and the owner and the manager hear who started it.
    await ask(bee);
    assert.equal((await told(boat.staff, 'Start boarding now?')).length, 1);
    assert.equal((await start(boat.staff)).status, 200);
    assert.deepEqual([(await scan(open)).trip.boardOpen, (await scan(open)).trip.boardBy], [true, 'Ali']);
    assert.match((await told(bee, 'Boarding can start now'))[0].body, /^Ali approved it\./);
    for(const token of [boat.token, boat.manager]) assert.equal((await get('/api/notices', token)).list.filter(x => /boarding started early$/.test(x.title)).length, 1);
    // Somebody taken off the trip can't look into its tickets.
    await q('UPDATE speed_trips SET crew = $1 WHERE id = $2', [JSON.stringify({ add: [], off: [ali.id], at: {} }), 'early-trip-2']);
    r = await scan(later, boat.staff); assert.deepEqual([r.state, r.booking], ['wrong', undefined]);
    assert.equal((await start(boat.staff, true, 'early-trip-2')).status, 404);
  });
  await t.test('the trips open on the day of the next trip when today has none left', async () => {
    const boat = await signUp({ ownerType: 'speedboat' }), at = `/api/speed/${boat.boatId}`, now = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10), plus = n => new Date(Date.parse(now) + n * 864e5).toISOString().slice(0, 10);
    await crew(boat);
    const send = (method, path, body) => call(method, at + path, { token: boat.token, body }), seen = async (more = '', token = boat.token) => { const x = await get(at + more, token); return [x.day, x.skipped, x.trips.length]; };
    await send('PUT', '/seats', { port: { rows: 5, cols: 2 }, star: { rows: 5, cols: 2 }, off: [], passengers: 20 });
    await send('PUT', '/routes/next-route', { stops: ['Male', 'Maafushi'], fares: { '0-1': { local: 100, usd: 20 } }, childPct: 100, parcel: 0 });
    assert.deepEqual(await seen(), [now, undefined, 0]); // no trip at all
    for(const [id, n] of [['next-trip-1', 1], ['next-trip-2', 3], ['next-trip-0', 2]]) assert.equal((await send('POST', '/trips', { id, boatId: boat.boatId, routeId: 'next-route', day: plus(n), leaves: '10:00' })).status, 200);
    assert.deepEqual(await seen(), [plus(1), 'none', 1]);
    // Cancelled trips of tomorrow are passed over as well.
    await q("UPDATE speed_trips SET status = 'cancelled' WHERE id = 'next-trip-1'");
    assert.deepEqual([await seen(), await seen('', boat.staff)], [[plus(2), 'none', 1], [plus(2), 'none', 1]]);
    const today = status => q("UPDATE speed_trips SET day = $1, leaves = '23:59', status = $2 WHERE id = 'next-trip-1'", [now, status]);
    await today('cancelled'); assert.deepEqual([await seen(), await seen('?day=' + now)], [[plus(2), 'cancelled', 1], [now, undefined, 1]]);
    await today('done'); assert.deepEqual(await seen(), [plus(2), 'over', 1]);
    for(const status of ['open', 'sea']){ await today(status); assert.deepEqual(await seen(), [now, undefined, 1]); }
  });
  await t.test('guests pay to the account of an agent who may collect', async () => {
    const boat = await signUp({ ownerType: 'speedboat' }), at = `/api/speed/${boat.boatId}`, A = '7654311', far = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), trip = 'collect-trip';
    await crew(boat);
    const send = (path, body) => call('PUT', at + path, { token: boat.token, body });
    await send('/seats', { port: { rows: 5, cols: 2 }, star: { rows: 5, cols: 2 }, off: [], passengers: 20 });
    await send('/routes/collect-route', { stops: ['Male', 'Maafushi'], fares: { '0-1': { local: 100, usd: 20 } }, childPct: 100, parcel: 0 });
    assert.equal((await post(at + '/trips', { id: trip, boatId: boat.boatId, routeId: 'collect-route', day: far, leaves: '10:00' }, boat.token)).status, 200);
    const signIn = async m => { await post('/api/customer/start', { mobile: m }); const c = texts().filter(x => String(x.phone_number || x.recipients).endsWith(m)).pop().code; return (await post('/api/customer/code', { mobile: m, code: c, name: 'Sam', pin: '482913' })).token; };
    const a = await signIn(A), other = await signIn('7654312'), photo = 'data:image/png;base64,AAAA', bank = { name: 'Sam Ali', number: '7730000111222', usd: '7730000333444' };
    for(const [token, business] of [[a, 'Sunny'], [other, 'Moon']]) assert.equal((await call('PUT', '/api/agent/me', { token, body: { business, bank } })).status, 200);
    const terms = body => call('PUT', `/api/agents/${boat.boatId}/${A}`, { token: boat.token, body: { commOn: true, kind: 'pct', comm: 10, commUsd: 10, seats: 6, ...body } });
    const link = async () => (await get(`/api/agents/${boat.boatId}/${A}`, boat.token)), may = async () => (await get(`/api/agent/trips/${trip}?from=0&to=1`, a)).trip.terms.collect;
    const book = (id, seats, more) => post(`/api/agent/trips/${trip}/bookings`, { id: 'collect-' + id, from: 0, to: 1, name: 'John', mobile: '+44 7700 900123', people: seats.map(n => ({ seat: String(n), name: 'G', visitor: true })), collect: true, ...more }, a);
    const ticket = (code, token) => get('/api/public/speed/tickets/' + code, token), slip = (code, token) => post(`/api/public/speed/tickets/${code}/slip`, { photo }, token), got = (code, token = a) => post(`/api/agent/bookings/${code}/got`, {}, token);

    // Off until the owner or a manager turns it on, and kept when nothing is said about it.
    assert.equal((await terms({})).status, 200);
    assert.deepEqual([(await link()).agent.collect, await may(), (await book('0', [1])).status], [false, false, 409]);
    assert.equal((await terms({ collect: true })).status, 200);
    assert.equal((await terms({})).status, 200);
    assert.deepEqual([(await link()).agent.collect, await may()], [true, true]);

    // Paying first: the guest's money alone gives no ticket.
    const one = (await book('1', [1, 2])).code, g = await ticket(one);
    assert.deepEqual([g.ticket.totalUsd, g.bank, g.ticket.people[0].fare, g.agent.collect, g.agent.commissionUsd, g.agent.price], [40, bank, 20, true, undefined, undefined]);
    assert.deepEqual([(await ticket(one, a)).ticket.totalUsd, (await ticket(one, a)).bank.usd === bank.usd], [36, false]);
    assert.equal((await slip(one)).status, 200);
    assert.equal((await ticket(one)).ticket.hasSlip, true);
    assert.deepEqual([(await ticket(one, a)).agent.guestSlip, (await ticket(one, a)).ticket.hasSlip, (await get(at, boat.token)).slips.length], [true, false, 0]);
    assert.equal((await get(`/api/agent/bookings/${one}/slip`, a)).photo, photo);
    for(const token of [other, boat.token, undefined]) assert.notEqual((await get(`/api/agent/bookings/${one}/slip`, token)).status, 200);
    for(const token of [other, boat.token, null]) assert.notEqual((await got(one, token)).status, 200);
    // Not right: another one is asked for.
    assert.notEqual((await post(`/api/agent/bookings/${one}/refuse`, {}, other)).status, 200);
    assert.equal((await post(`/api/agent/bookings/${one}/refuse`, {}, a)).status, 200);
    assert.deepEqual([(await ticket(one)).ticket.slipRefused, (await ticket(one)).ticket.hasSlip, !!(await ticket(one)).ticket.keepUntil], [true, false, true]);
    assert.equal((await slip(one)).status, 200);
    assert.equal((await post(`/api/public/speed/tickets/${one}/cancel`, {}, a)).status, 409); // the guest has sent money
    assert.equal((await post(`/api/public/speed/tickets/${one}/cancel`, { guest: true })).status, 401);
    const first = await got(one);
    assert.deepEqual([first.status, first.issued, (await got(one)).issued], [200, false, false]);
    const wait = await ticket(one);
    assert.deepEqual([wait.ticket.paid, wait.agent.guestPaid, !!wait.ticket.keepUntil, (await link()).sums.owedUsd], [false, true, true, 0]);
    assert.equal((await slip(one)).status, 409); // paid already
    assert.equal((await slip(one, a)).status, 200); // the agent pays the boat
    const due = (await get(at, boat.token)).slips[0];
    assert.equal(due.totalUsd, 36);
    assert.equal((await post(`${at}/bookings/${due.id}/pay`, { method: 'transfer' }, boat.token)).status, 200);
    assert.equal((await ticket(one)).ticket.paid, true);

    // Paying later: the ticket comes when the agent has the money, up to the limit.
    assert.equal((await terms({ pay: 'later', limitUsd: 40 })).status, 200);
    const two = (await book('2', [3, 4])).code, three = (await book('3', [5])).code;
    assert.deepEqual([(await ticket(two)).ticket.paid, (await link()).sums.owedUsd], [false, 0]);
    const both = await Promise.all([got(two), got(two), got(three)]);
    assert.deepEqual(both.map(x => x.status), [200, 200, 200]);
    const paid = [(await ticket(two)).ticket.paid, (await ticket(three)).ticket.paid];
    assert.equal(paid.filter(Boolean).length, 1, 'only one of them fits the limit');
    assert.equal((await link()).sums.owedUsd, paid[0] ? 36 : 18);
    const late = paid[0] ? three : two;
    assert.deepEqual([(await ticket(late, a)).agent.guestPaid, (await ticket(late, a)).agent.onAccount, !!(await ticket(late)).ticket.keepUntil], [true, false, true]);
    assert.equal((await post(`/api/public/speed/tickets/${late}/cancel`, { guest: true }, a)).status, 200);
    assert.equal((await got(late)).status, 200); // said before: nothing changes
    assert.equal((await ticket(late)).ticket.status, 'cancelled');
    // Without the link it is as before: on the account at once.
    const four = await book('4', [7], { collect: false, mobile: '' }), owed = (await link()).sums.owedUsd;
    assert.equal(four.status, four.status === 200 ? 200 : 409);
    // Not paid in time, then too late to say so.
    const five = (await book('5', [8])).code;
    await q("UPDATE speed_bookings SET keep_until = now() - interval '1 minute' WHERE code = $1", [five]);
    assert.equal((await got(five)).status, 409);
    assert.equal((await slip(five)).status, 409);
    assert.equal((await link()).sums.owedUsd, owed);
    // Switched off again: no new ones, and those already made go on.
    const six = (await book('6', [9])).code;
    assert.equal((await terms({ collect: false })).status, 200);
    assert.deepEqual([(await book('7', [10])).status, (await slip(six)).status, await may()], [409, 200, false]);
    // The slip is kept unreadable.
    assert.equal(JSON.stringify(await q('SELECT guest_slip FROM speed_bookings WHERE code = $1', [six])).includes('base64'), false);
  });
  await t.test('agents sell seats for the companies that added them', async () => {
    from = 'test-2';
    const boat = await signUp({ ownerType: 'speedboat' }), other = await signUp({ ownerType: 'speedboat' }), at = `/api/speed/${boat.boatId}`, list = `/api/agents/${boat.boatId}`;
    await crew(boat);
    const far = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), code = m => texts().filter(x => String(x.phone_number || x.recipients).endsWith(m)).pop().code;
    const ready = async (b, id) => {
      const p = `/api/speed/${b.boatId}`, send = (path, body) => call('PUT', p + path, { token: b.token, body });
      assert.equal((await send('/seats', { port: { rows: 5, cols: 2 }, star: { rows: 5, cols: 2 }, off: [], passengers: 20 })).status, 200);
      assert.equal((await send(`/routes/${id}-route`, { stops: ['Male', 'Maafushi'], fares: { '0-1': { local: 100, usd: 20 } }, childPct: 100, parcel: 0 })).status, 200);
      assert.equal((await post(p + '/trips', { id: `${id}-trip`, boatId: b.boatId, routeId: `${id}-route`, day: far, leaves: '10:00' }, b.token)).status, 200);
      return `${id}-trip`;
    };
    const trip = await ready(boat, 'agent-one'), foreign = await ready(other, 'agent-two');
    const signIn = async m => { await post('/api/customer/start', { mobile: m }); return (await post('/api/customer/code', { mobile: m, code: code(m), name: 'Sam', pin: '482913' })).token; };
    const A = '7654301', a = await signIn(A), guest = await signIn('7654302');
    const people = (seats, visitor = true) => seats.map(seat => ({ seat: String(seat), name: 'Guest ' + seat, visitor }));
    const book = (id, seats, more, token = a, on = trip) => post(`/api/agent/trips/${on}/bookings`, { id, from: 0, to: 1, name: 'John', mobile: '+44 7700 900123', people: people(seats), ...more }, token);

    // Signing up, and nothing to sell before a company adds them.
    assert.equal((await get('/api/agent/me')).status, 401);
    assert.equal((await get('/api/agent/me', a)).agent, null);
    assert.equal((await get('/api/agent/bookings', a)).status, 403);
    assert.equal((await call('PUT', '/api/agent/me', { token: a, body: { business: ' ' } })).status, 400);
    assert.equal((await call('PUT', '/api/agent/me', { token: a, body: { business: 'Sunny Guesthouse' } })).status, 400); // no bank account
    assert.equal((await call('PUT', '/api/agent/me', { token: a, body: { business: 'Sunny Guesthouse', bank: { name: 'Sam', number: '12' } } })).status, 400);
    assert.equal((await call('PUT', '/api/agent/me', { token: a, body: { business: 'Sunny Guesthouse', type: 'guesthouse', bank: { name: 'Sam Ali', number: '7730 0001 11222', usd: '7730000333444' } } })).status, 200);
    assert.deepEqual((await get('/api/agent/me', a)).agent.bank, { name: 'Sam Ali', number: '7730000111222', usd: '7730000333444' });
    assert.deepEqual((await get('/api/agent/stops', a)).stops, []);
    assert.equal((await book('agent-b-000', [1])).status, 404);

    // The owner or a manager adds them; staff can't, nor another company.
    assert.deepEqual((await get(`${list}/who/${A}`, boat.token)).agent, { name: 'Sunny Guesthouse', business: 'Sunny Guesthouse', type: 'guesthouse' });
    assert.equal((await get(`${list}/who/7654399`, boat.token)).agent, null);
    const terms = (body, token = boat.token, m = A) => call('PUT', `${list}/${m}`, { token, body });
    assert.equal((await terms({}, boat.staff)).status, 403);
    assert.equal((await terms({}, other.token)).status, 403);
    assert.equal((await terms({ pay: 'later' })).status, 400);
    assert.equal((await terms({ commOn: true })).status, 400);
    assert.equal((await terms({ comm: '-1' })).status, 400);
    assert.equal((await terms({ boats: [] })).status, 400);
    assert.equal((await terms({ boats: [other.boatId] })).status, 400);
    assert.equal((await terms({ comm: '200' })).status, 400);
    assert.equal((await terms({}, boat.token, '7654398')).status, 400); // no name for somebody new
    assert.equal((await terms({ business: 'Later Inn' }, boat.token, '7654398')).status, 200);
    assert.equal((await terms({ commOn: true, kind: 'pct', comm: 10, commUsd: 10, seats: 3 }, boat.manager)).status, 200);
    assert.deepEqual((await get('/api/agent/stops', a)).stops, ['Maafushi', 'Male']);
    const found = await get(`/api/agent/trips?from=Male&to=Maafushi&day=${far}`, a);
    assert.deepEqual(found.trips.map(x => x.id), [trip]);
    assert.equal((await get(`/api/agent/trips/${foreign}?from=0&to=1`, a)).status, 404);
    assert.equal((await get(`/api/agent/trips/${trip}?from=0&to=1`, a)).trip.terms.commUsd, 10);
    assert.equal((await book('agent-b-001', [1], {}, a, foreign)).status, 404);

    // Paying first: the seats are kept, the agent pays the price without their share.
    const one = await book('agent-b-001', [1, 2]);
    assert.equal(one.status, 200, one.error);
    assert.equal((await book('agent-b-001', [1, 2])).code, one.code);
    assert.equal((await book('agent-b-002', [2])).taken, true);
    assert.equal((await book('agent-b-002', [3, 4])).status, 409); // three seats at most without paying
    const ticket = (token, c = one.code) => get('/api/public/speed/tickets/' + c, token), slip = { photo: 'data:image/png;base64,AAAA' };
    const mine = await ticket(a), seen = await ticket();
    assert.deepEqual([mine.ticket.totalUsd, mine.agent.priceUsd, mine.agent.commissionUsd, mine.agent.mine], [36, 40, 4, true]);
    assert.deepEqual([seen.ticket.totalUsd, seen.agent.mine, seen.agent.commissionUsd, seen.bank, seen.ticket.people[0].fare], [0, false, undefined, {}, 0]);
    for(const token of [undefined, guest]){
      assert.equal((await post(`/api/public/speed/tickets/${one.code}/slip`, slip, token)).status, 401);
      assert.equal((await post(`/api/public/speed/tickets/${one.code}/cancel`, {}, token)).status, 401);
    }
    assert.equal((await post(`/api/public/speed/tickets/${one.code}/slip`, slip, a)).status, 200);
    const page = await get(at, boat.token), due = page.slips.find(x => x.code === one.code);
    assert.deepEqual([due.totalUsd, due.agentName], [36, 'Sunny Guesthouse']);
    assert.equal((await post(`${at}/bookings/${due.id}/pay`, { method: 'transfer' }, boat.token)).status, 200);
    assert.equal((await ticket(a)).ticket.paid, true);
    let account = await get(`${list}/${A}`, boat.token);
    assert.deepEqual([account.sums.seats, account.sums.earnedUsd, account.sums.owedUsd], [2, 4, 0]);
    // A paid one is given back without the share.
    assert.equal((await post(`${at}/bookings/${due.id}/cancel`, { refundUsd: 40 }, boat.token)).status, 400);
    assert.equal((await post(`${at}/bookings/${due.id}/cancel`, { refundUsd: 36 }, boat.token)).status, 200);

    // The company owes them that now, and sends it with a slip of exactly that much.
    const photo = 'data:image/png;base64,AAAA', payout = (body, token = boat.token) => post(`${list}/${A}/payouts`, body, token);
    account = await get(`${list}/${A}`, boat.token);
    assert.deepEqual([account.sums.owedUsd, account.bank.usd], [-36, '7730000333444']);
    assert.equal((await get(at, boat.token)).refunds.some(x => x.id === due.id), false);
    assert.equal((await payout({ id: 'agent-out-1', usd: true, amount: 36, photo }, boat.staff)).status, 403);
    assert.equal((await payout({ id: 'agent-out-1', usd: true, amount: 36 })).status, 400);
    assert.equal((await payout({ id: 'agent-out-1', usd: true, amount: 40, photo })).status, 409);
    assert.equal((await payout({ id: 'agent-out-1', usd: false, amount: 36, photo })).status, 409);
    const outs = await Promise.all(['agent-out-1', 'agent-out-2'].map(id => payout({ id, usd: true, amount: 36, photo })));
    assert.deepEqual(outs.map(x => x.status).sort(), [200, 409]); // two people at once pay it once
    account = await get(`${list}/${A}`, boat.token);
    assert.deepEqual([account.sums.owedUsd, account.payments[0].amountUsd, account.payments[0].hasSlip], [0, -36, true]);
    const slipAt = `/api/agent/companies/${boat.organizationId}/payments/${account.payments[0].id}/slip`;
    assert.equal((await get(slipAt, a)).photo, photo);
    assert.equal((await get(slipAt, guest)).status, 403);

    // Only for certain boats, or without commission.
    await terms({ boats: [boat.boatId], commOn: false, comm: 10, commUsd: 10, seats: 3 });
    assert.deepEqual((await get(`/api/agent/trips?from=Male&to=Maafushi&day=${far}`, a)).trips.map(x => x.id), [trip]);
    assert.equal((await get(`/api/agent/trips/${trip}?from=0&to=1`, a)).trip.terms.commOn, false);
    const plain = await book('agent-b-020', [15]);
    assert.deepEqual([(await ticket(a, plain.code)).ticket.totalUsd, (await ticket(a, plain.code)).agent.commissionUsd], [20, 0]);
    assert.equal((await post(`/api/public/speed/tickets/${plain.code}/cancel`, {}, a)).status, 200);

    // Tourists only: no ticket for a local, and the app is told whose prices to show.
    const who = async () => [(await get(`/api/agent/trips?from=Male&to=Maafushi&day=${far}`, a)).trips[0].who, (await get(`/api/agent/trips/${trip}?from=0&to=1`, a)).trip.who];
    assert.deepEqual(await who(), ['both', 'both']);
    await terms({ locals: false, seats: 3 });
    assert.deepEqual([await who(), (await get(`${list}/${A}`, boat.token)).agent.locals], [['tourists', 'tourists'], false]);
    const local = await book('agent-b-021', [16], { people: people([16], false) });
    assert.deepEqual([local.status, /tourists only/.test(local.error)], [400, true]);
    const fine = await book('agent-b-022', [16]);
    assert.equal(fine.status, 200, fine.error);
    assert.equal((await post(`/api/public/speed/tickets/${fine.code}/cancel`, {}, a)).status, 200);
    assert.equal((await get(`/api/public/speed/trips/${trip}?from=0&to=1`)).trip?.who, undefined); // customers see both
    await terms({ seats: 3 });

    // Only tickets to or from some islands, or trips that stop there.
    const long = 'agent-long-trip', p3 = `/api/speed/${boat.boatId}`, fares = Object.fromEntries(['0-1', '1-2', '0-2'].map(k => [k, { local: 100, usd: 20 }]));
    assert.equal((await call('PUT', p3 + '/routes/agent-long-route', { token: boat.token, body: { stops: ['Male', 'Maafushi', 'Gulhi'], fares, childPct: 100, parcel: 0 } })).status, 200);
    assert.equal((await post(p3 + '/trips', { id: long, boatId: boat.boatId, routeId: 'agent-long-route', day: far, leaves: '18:00' }, boat.token)).status, 200);
    const seen3 = async (from, to) => (await get(`/api/agent/trips?from=${from}&to=${to}&day=${far}`, a)).trips.map(x => x.id).sort();
    const reach = async (r, islands) => assert.equal((await terms({ seats: 3, reach: r, islands })).status, 200);
    assert.equal((await terms({ reach: 'tickets' })).status, 400);
    assert.deepEqual((await get(`${list}/${A}`, boat.token)).islands, ['Gulhi', 'Maafushi', 'Male']);
    await reach('tickets', ['Gulhi']);
    assert.deepEqual([await seen3('Male', 'Gulhi'), await seen3('Maafushi', 'Gulhi'), await seen3('Male', 'Maafushi')], [[long], [long], []]);
    assert.deepEqual((await get(`/api/agent/trips?from=Male&to=Maafushi&day=${far}`, a)).next, []);
    assert.equal((await get(`/api/agent/trips/${long}?from=0&to=1`, a)).status, 404);
    assert.equal((await book('agent-b-030', [1], {}, a, long)).status, 404); // Male to Maafushi
    assert.equal((await book('agent-b-030', [1], { to: 2 }, a, long)).status, 200);
    await reach('trips', ['Gulhi']);
    assert.deepEqual(await seen3('Male', 'Maafushi'), [long]);
    assert.equal((await book('agent-b-031', [2], {}, a, trip)).status, 404); // does not go to Gulhi
    assert.equal((await book('agent-b-031', [2], {}, a, long)).status, 200);
    await reach('all');
    assert.equal((await seen3('Male', 'Maafushi')).length, 2);
    assert.equal((await post(`${at}/trips/${long}/cancel`, {}, boat.token)).status, 200);

    // Paying later: the ticket at once, up to the limit, also with two phones together.
    assert.equal((await terms({ commOn: true, pay: 'later', limitUsd: 40, kind: 'seat', commUsd: 5, seats: 3 })).status, 200);
    const both = await Promise.all([book('agent-b-003', [3, 4]), book('agent-b-004', [5, 6])]);
    assert.deepEqual(both.map(x => x.status).sort(), [200, 409]);
    const sold = both.find(x => x.status === 200);
    assert.equal((await ticket(undefined, sold.code)).ticket.paid, true);
    const over = await book('agent-b-005', [7]);
    assert.deepEqual([over.status, over.over], [409, true]);
    assert.equal((await book('agent-b-006', [7], { people: people([7], false) })).over, true); // no MVR limit
    assert.equal((await book('agent-b-005', [7], { payNow: true })).status, 200);
    account = await get(`${list}/${A}`, boat.token);
    assert.equal(account.sums.owedUsd, 30);
    assert.deepEqual(account.open.map(x => [x.code, x.seats, x.openUsd]), [[sold.code, 2, 30]]);
    assert.deepEqual((await get(list, boat.token)).agents.find(x => x.mobile === A).open, { tickets: 1, guests: 2 });
    // The agent sends a slip for all of it; it counts once the company has looked.
    const settle = body => post(`/api/agent/companies/${boat.organizationId}/payments`, { usd: true, amount: 30, photo, ...body }, a);
    assert.equal((await settle({ id: 'agent-set-1', amount: 20 })).status, 409);
    assert.equal((await settle({ id: 'agent-set-1' })).status, 200);
    assert.equal((await settle({ id: 'agent-set-2' })).status, 409); // one at a time
    assert.equal((await get(list, boat.token)).agents.find(x => x.mobile === A).toCheck, true);
    const check = (id, ok, token = boat.token) => post(`${list}/${A}/payments/${id}/check`, { ok }, token);
    assert.equal((await check('agent-set-1', true, boat.staff)).status, 403);
    assert.equal((await check('agent-set-1', false)).status, 200);
    assert.equal((await check('agent-set-1', true)).status, 409);
    assert.equal((await get(`${list}/${A}`, boat.token)).sums.owedUsd, 30);
    assert.equal((await settle({ id: 'agent-set-3' })).status, 200);
    assert.equal((await check('agent-set-3', true)).status, 200);
    assert.equal((await get(`${list}/${A}`, boat.token)).sums.owedUsd, 0);
    await call('DELETE', `${list}/${A}/payments/agent-set-3`, { token: boat.token });
    const month = async () => get(`/api/money/${boat.boatId}/${new Date(Date.now() + 5 * 36e5).toISOString().slice(0, 7)}`, boat.token);
    let m = await month();
    assert.deepEqual([m.total.usd, m.total.unpaidUsd], [0, 30]);
    // Settling the account opens it again.
    const pay = (body, token = boat.token) => post(`${list}/${A}/payments`, body, token);
    assert.equal((await pay({ id: 'agent-pay-1', amountUsd: 30, method: 'cash' }, boat.staff)).status, 403);
    assert.equal((await pay({ id: 'agent-pay-1', method: 'cash' })).status, 400);
    assert.equal((await pay({ id: 'agent-pay-1', amountUsd: 30, method: 'cash' })).status, 200);
    assert.equal((await pay({ id: 'agent-pay-1', amountUsd: 30, method: 'cash' })).status, 200);
    m = await month();
    assert.deepEqual([m.total.usd, m.total.unpaidUsd], [30, 0]);
    const again = await book('agent-b-007', [8]);
    assert.equal(again.status, 200, again.error);
    const own = await get('/api/agent/me', a);
    assert.deepEqual([own.companies.length, own.companies[0].owedUsd, own.companies[0].unpaid], [1, 15, 1]);
    // What is cancelled goes off the account, and nobody has to give money back.
    const last = (await get('/api/agent/bookings', a)).bookings.find(x => x.code === again.code);
    assert.equal((await post(`/api/public/speed/tickets/${again.code}/cancel`, {}, a)).status, 409);
    assert.equal((await post(`${at}/bookings/${last.id}/cancel`, { refundUsd: 15 }, boat.token)).status, 200);
    assert.equal((await get(`${list}/${A}`, boat.token)).sums.owedUsd, 0);
    assert.equal((await get(at, boat.token)).refunds.some(x => x.code === again.code), false);

    // Another agent sees nothing of this, and a paused one can't sell.
    await call('PUT', '/api/agent/me', { token: guest, body: { business: 'Other', bank: { name: 'Sam Ali', number: '7730 0001 11222', usd: '7730000333444' } } });
    assert.deepEqual([(await get('/api/agent/bookings', guest)).bookings, (await get(`/api/agent/companies/${boat.organizationId}`, guest)).status], [[], 404]);
    assert.equal((await get(`/api/agent/companies/${boat.organizationId}`, a)).payments[0].by, undefined);
    assert.equal((await post(`${list}/${A}/status`, { status: 'paused' }, boat.token)).status, 200);
    assert.equal((await book('agent-b-008', [9])).status, 404);
    await post(`${list}/${A}/status`, { status: 'active' }, boat.token);
    // The Super Admin can close it for everybody.
    const boss = (await post('/api/admin/login', { username: 'boss', passkey: 'secret1' })).token;
    await post('/api/admin/switches', { agentTickets: false }, boss);
    assert.equal((await book('agent-b-008', [9])).status, 403);
    await post('/api/admin/switches', { agentTickets: true }, boss);
    // A cancelled trip takes everything on it off the account.
    assert.equal((await book('agent-b-008', [9])).status, 200);
    assert.equal((await post(`${at}/trips/${trip}/cancel`, {}, boat.token)).status, 200);
    assert.equal((await get(`${list}/${A}`, boat.token)).sums.owedUsd, -30); // paid 30 for seats that no longer sail

    // The first screen says what waits for the owner.
    {
    const todo = async (token = boat.token, one = '') => (await call('GET', `/api/fleet${one}`, { token, ip: 'todo' })).todo, of = (list, code) => list.find(x => x.code === code);
    const before = await todo(), n = code => (of(before, code) || { n: 0 }).n;
    const [row] = await q(`SELECT t.id, t.boat_id FROM speed_trips t WHERE t.organization_id = $1 ORDER BY t.day DESC LIMIT 1`, [boat.organizationId]);
    const put = (id, more) => q(`INSERT INTO speed_bookings (id, trip_id, code, from_stop, to_stop, name, mobile, status, method, public, total, total_usd, made_by, created_at${more.map(x => `, ${x[0]}`).join('')}) VALUES ($1, $2, $3, 0, 1, 'Todo', '7009911', 'booked', 'transfer', false, 100, 0, 'x', now()${more.map(x => `, ${x[1]}`).join('')})`, [id, row.id, id.slice(-10).toUpperCase()]);
    await put('todo-pay-aa', [['slip', `'x'`]]);
    let now = await todo();
    assert.equal(of(now, 'pay').n, n('pay') + 1);
    if(!n('pay')) assert.deepEqual([of(now, 'pay').tripId, of(now, 'pay').id, of(now, 'pay').boatId], [row.id, 'todo-pay-aa', row.boat_id]);
    await q(`UPDATE speed_bookings SET paid_at = now(), status = 'cancelled', refund = 100, ended = 'trip' WHERE id = 'todo-pay-aa'`);
    now = await todo();
    assert.deepEqual([(of(now, 'pay') || { n: 0 }).n, (of(now, 'refund') || { n: 0 }).n], [n('pay'), n('refund')]); // the customer still chooses
    await q(`UPDATE speed_bookings SET refund_to = 'x' WHERE id = 'todo-pay-aa'`);
    assert.equal(of(await todo(), 'refund').n, n('refund') + 1);
    await q(`DELETE FROM speed_bookings WHERE id = 'todo-pay-aa'`);
    assert.deepEqual(await todo(), before);
    // Only the owner and managers, and only of this boat and company.
    assert.equal(await todo(boat.staff, `/${boat.boatId}`), undefined);
    assert.ok(Array.isArray(await todo(boat.token, `/${boat.boatId}`)));
    }
  });

  await t.test('new admin credentials end the other admin sessions', async () => {
    const other = (await post('/api/admin/login', { username: 'boss', passkey: 'secret1' })).token;
    const change = body => post('/api/admin/settings/credentials', { newUsername: 'boss2', newPassword: 'secret-two', ...body }, admin);
    for(const passkey of [undefined, 'wrong']) assert.equal((await change({ passkey })).status, 400);
    assert.equal((await get('/api/admin/settings', other)).status, 200, 'nothing changed');
    assert.equal((await change({ passkey: 'secret1' })).status, 200);
    assert.equal((await get('/api/admin/settings', other)).status, 401);
    assert.equal((await get('/api/admin/settings', admin)).status, 200);
  });
});
