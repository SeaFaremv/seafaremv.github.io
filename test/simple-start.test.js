// What a new company starts with, selling faster, and what was tapped without a
// signal and comes later: on a server and a database of their own, beside the one of api.test.js.
const url = process.env.TEST_DATABASE_URL;
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const rules = require('../booking-rules');
const root = path.join(__dirname, '..');
const local = url && ['127.0.0.1', 'localhost'].includes(new URL(url).hostname);

test('easier to use', { skip: !local && 'set TEST_DATABASE_URL to a local database' }, async t => {
  const { Client } = require('pg');
  const name = new URL(url).pathname.slice(1) + '_simple', own = Object.assign(new URL(url), { pathname: '/' + name }).href;
  const first = new Client({ connectionString: url });
  await first.connect();
  if(!(await first.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rows.length) await first.query(`CREATE DATABASE "${name}"`);
  await first.end();
  const db = new Client({ connectionString: own });
  await db.connect();
  const q = async (s, v) => (await db.query(s, v)).rows;
  await q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const smsFile = path.join(require('os').tmpdir(), `simple-sms-${process.pid}.txt`);
  fs.writeFileSync(smsFile, '');
  const port = 3800 + Math.floor(Math.random() * 90), base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['-r', './test/neon-local.js', 'server.js'], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, DATABASE_URL: own, PORT: port, MSGOWL_ACCESS_KEY: 'x', SMS_FILE: smsFile, ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'secret1', APP_DATA_ENCRYPTION_KEY: 'test-key' } });
  let err = ''; server.stderr.on('data', d => { err += d; });
  t.after(async () => { server.kill(); await db.end(); fs.rmSync(smsFile, { force: true }); });
  for(let i = 0; ; i++){ try{ await fetch(base + '/api/pro-bank-accounts'); break; }catch(e){ if(i > 100) throw new Error('server did not start: ' + err); await new Promise(r => setTimeout(r, 100)); } }
  let ip = 0;
  const call = async (method, p, token, body) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'cf-connecting-ip': `10.0.${++ip >> 8}.${ip & 255}`, ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
  const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]}: ${r.error}`); return r; };
  const code = () => JSON.parse(fs.readFileSync(smsFile, 'utf8').trim().split('\n').pop()).code;

  const up = { boatName: 'Kandu', ownerName: 'Ali', mobile: '7100200', passkey: '123456', ownerType: 'speedboat' };
  await call('POST', '/api/signup', null, up);
  const O = await ok('POST', '/api/signup', null, { ...up, code: code() }), s = `/api/speed/${O.boatId}`;
  await ok('PUT', `${s}/seats`, O.token, { port: { rows: 3, cols: 2 }, star: { rows: 3, cols: 2 }, off: [], passengers: 12 });
  const route = (local, usd) => ({ stops: ['Mal\u00e9', 'Maafushi', 'Gulhi'], fares: { '0-1': { local, usd }, '1-2': { local: 50, usd: 8 }, '0-2': { local: 130, usd: 25 } }, childPct: 50 });
  await ok('PUT', `${s}/routes/route-usual`, O.token, route(100, 20)); await ok('PUT', `${s}/routes/route-dear1`, O.token, route(150, 30));
  await ok('PUT', `${s}/routes/route-cheap`, O.token, route(60, 10)); await ok('PUT', `${s}/routes/route-other`, O.token, { stops: ['Mal\u00e9', 'Gulhi'], fares: { '0-1': { local: 70, usd: 10 } }, childPct: 50 });
  const admin = (await ok('POST', '/api/admin/login', null, { username: 'boss', passkey: 'secret1' })).token;
  await ok('POST', '/api/admin/switches', admin, { customerTickets: true }); await ok('POST', `/api/admin/organizations/${O.organizationId}/sales`, admin, { allow: true });
  await ok('PUT', `/api/data/${O.boatId}/settings`, O.token, await (async () => { const x = await ok('GET', `/api/data/${O.boatId}/settings`, O.token); return { version: x.version, value: { ...x.value, managerUsers: [{ id: 'm1', name: 'Mona', pin: '5555' }], staffUsers: [{ id: 's1', name: 'Bee', pin: '2222' }] } }; })());
  const manager = (await ok('POST', `/api/manager-login/${O.boatId}`, null, { pin: '5555' })).token, staff = (await ok('POST', `/api/staff-login/${O.boatId}`, null, { pin: '2222' })).token;
  const customer = async mobile => { await ok('POST', '/api/customer/start', null, { mobile }); return (await ok('POST', '/api/customer/code', null, { mobile, code: code(), pin: '482913', name: 'Sana' })).token; };
  const at = h => { const x = new Date(Date.now() + (h + 5) * 3600000).toISOString(); return { day: x.slice(0, 10), leaves: x.slice(11, 16) }; };
  let n = 0, seat = 0;
  // Two minutes more, so the minute never falls on a border.
  const trip = async (h, routeId = 'route-usual') => { const id = `trip-number-${++n}`; await ok('POST', `${s}/trips`, O.token, { id, boatId: O.boatId, routeId, ...at(h + n / 30 + .04) }); return id; };
  const putAt = (id, h) => q('UPDATE speed_trips SET day = $2, leaves = $3 WHERE id = $1', [id, at(h).day, at(h).leaves]);
  const open = async id => ok('GET', `${s}/trips/${id}`, O.token);
  const sell = async (id, mobile, seats = ['1'], more = {}) => { const r = await ok('POST', `${s}/trips/${id}/bookings`, O.token, { id: `booking-no-${++seat}`, from: 0, to: 1, name: 'Sana', mobile, method: 'transfer', people: seats.map(x => ({ name: 'Sana', seat: x, ...more })) }); return { code: r.code, id: `booking-no-${seat}` }; };
  const people = async x => (await q('SELECT id, boarded_at FROM speed_passengers WHERE booking_id = $1 ORDER BY 1', [x.id]));
  const ago = mins => new Date(Date.now() - mins * 60000).toISOString(), one = async id => (await q('SELECT * FROM speed_trips WHERE id = $1', [id]))[0];
  const near = (a, b) => assert.ok(Math.abs(new Date(a) - new Date(b)) < 2000, `${a} is not ${b}`);

  await t.test('a new company starts with boats, trips and tickets', async () => {
    const parts = async token => (await ok('GET', `/api/data/${O.boatId}/settings`, token)).value.appParts, off = { agents: false, hire: false, fuel: false };
    assert.deepEqual([await parts(O.token), await parts(staff)], [off, off]);
    const put = (token, body) => call('PUT', '/api/fleet/parts', token, body);
    assert.deepEqual([(await put(manager, { fuel: true })).status, (await put(O.token, {})).status, (await put(O.token, { fuel: 'yes' })).status, (await put(O.token, { other: true })).status], [401, 400, 400, 400]);
    assert.deepEqual((await put(O.token, { fuel: true, agents: true, hire: true })).parts, { agents: true, hire: true, fuel: true });
    assert.deepEqual(await parts(staff), { agents: true, hire: true, fuel: true });
    await q(`UPDATE organizations SET hire = '{"on":true}'::jsonb`);
    assert.equal((await put(O.token, { hire: false })).status, 409);
    await q('UPDATE organizations SET hire = NULL');
    assert.equal((await put(O.token, { hire: false })).parts.hire, false);
    await q('UPDATE organizations SET app_parts = NULL'); // who was here before keeps everything
    assert.deepEqual(await parts(O.token), { agents: true, hire: true, fuel: true });
  });

  await t.test('a passenger who booked before, and the trip back', async () => {
    const there = await trip(20), a = await sell(there, '7711111', ['1', '2'], { visitor: true }), who = (m, token = O.token) => call('GET', `${s}/passenger?mobile=${m}`, token);
    assert.deepEqual([(await who('7711111')).name, (await who('7799999')).name, (await who('12')).name, (await who('7711111', manager)).name, (await who('7711111', staff)).status], ['Sana', '', '', 'Sana', 403]);
    const back = async () => (await ok('GET', `${s}/bookings/${a.id}/back`, O.token)).trips.map(x => x.id);
    assert.deepEqual(await back(), []);
    const mk = async (id, h) => ok('POST', `${s}/trips`, O.token, { id, boatId: O.boatId, routeId: 'route-usual', back: true, ...at(h) });
    await mk('back-early-1', 19); await mk('back-later-1', 30); await mk('back-later-2', 40); await trip(50);
    assert.deepEqual(await back(), ['back-later-1', 'back-later-2']);
    const x = (await ok('GET', `${s}/bookings/${a.id}/back`, O.token)).trips[0];
    assert.deepEqual([x.stops[x.from], x.stops[x.to]], ['Maafushi', 'Mal\u00e9']);
    // Eleven of the twelve seats are taken: there is no room for two.
    await ok('POST', `${s}/trips/back-later-1/bookings`, O.token, { id: 'booking-full-1', from: 1, to: 2, name: 'Full', mobile: '7733333', method: 'transfer', people: Array.from({ length: 11 }, (_, i) => ({ name: 'Full', seat: String(i + 1) })) });
    assert.deepEqual(await back(), ['back-later-2']);
    assert.equal((await call('GET', `${s}/bookings/${a.id}/back`, staff)).status, 403);
  });

  await t.test('boarding and the trip status that come later', async () => {
    const id = await trip(5), a = await sell(id, '7711111', ['1', '2']), b = await sell(id, '7722222', ['3']);
    await q('UPDATE speed_bookings SET paid_at = now() WHERE trip_id = $1', [id]);
    const board = (x, body = {}) => call('POST', `${s}/bookings/${x.id}/board`, O.token, { on: true, ...body }), next = (step, when) => call('POST', `${s}/trips/${id}/next`, O.token, { step, ...(when && { when }) });
    assert.equal((await board(a, { when: ago(1) })).status, 409); // it was not open then either
    await putAt(id, -3); // left three hours ago, but nobody could say so
    assert.deepEqual([(await board(a)).status, (await next(0)).status], [409, 409]);
    const on = ago(185), left = ago(179), came = ago(120);
    assert.equal((await board(a, { when: on })).status, 200);
    for(const p of await people(a)) near(p.boarded_at, on);
    assert.equal((await board(a, { when: ago(184) })).status, 200); // sent twice: the first stays
    near((await people(a))[0].boarded_at, on);
    for(const bad of ['x', 5, ago(-60), ago(5 * 1440)]) assert.equal((await next(0, bad)).status, 409, String(bad));
    assert.equal((await next(0, ago(195))).status, 400); // before its time
    assert.equal((await next(0, left)).status, 200);
    near((await one(id)).left_at, left);
    assert.deepEqual([(await next(0, left)).status, (await one(id)).step, (await next(0)).status], [200, 1, 409]); // once more: nothing happens twice
    for(const step of [1, 2, 3]) assert.equal((await next(step, came)).status, 200, String(step));
    const done = await one(id);
    assert.equal(done.status, 'done'); near(done.done_at, came);
    assert.deepEqual([(await board(b)).status, (await board(b, { when: ago(184) })).status], [409, 200]); // from another phone, after the end
    assert.equal((await people(b))[0].boarded_at !== null, true);
  });

  await t.test('a trip without bookings that the app had closed', async () => {
    const id = await trip(5), next = when => call('POST', `${s}/trips/${id}/next`, O.token, { step: 0, when });
    await putAt(id, -2);
    await ok('GET', s, O.token);
    assert.deepEqual([(await one(id)).status, (await one(id)).missed], ['cancelled', true]);
    assert.equal((await call('POST', `${s}/trips/${id}/next`, O.token, { step: 0 })).status, 409);
    const late = await next(ago(118)); assert.equal(late.status, 200, late.error);
    assert.deepEqual([(await one(id)).status, (await one(id)).step, (await one(id)).missed], ['sea', 1, false]);
    // Cancelled by a person stays cancelled.
    const other = await trip(5);
    await ok('POST', `${s}/trips/${other}/cancel`, O.token, { reason: 'Weather' });
    await putAt(other, -1);
    assert.equal((await call('POST', `${s}/trips/${other}/next`, O.token, { step: 0, when: ago(50) })).status, 409);
  });
  await t.test('nothing went wrong on the server', () => assert.doesNotMatch(err, /Error/));
});
