// Private hire: the whole boat for one customer. On a server and a database of
// their own, beside the one of api.test.js.
const url = process.env.TEST_DATABASE_URL;
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
const local = url && ['127.0.0.1', 'localhost'].includes(new URL(url).hostname);

test('private hire', { skip: !local && 'set TEST_DATABASE_URL to a local database' }, async t => {
  const { Client } = require('pg');
  const name = new URL(url).pathname.slice(1) + '_hire', own = Object.assign(new URL(url), { pathname: '/' + name }).href;
  const first = new Client({ connectionString: url });
  await first.connect();
  if(!(await first.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rows.length) await first.query(`CREATE DATABASE "${name}"`);
  await first.end();
  const db = new Client({ connectionString: own });
  await db.connect();
  const q = async (s, v) => (await db.query(s, v)).rows;
  await q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const smsFile = path.join(require('os').tmpdir(), `hire-sms-${process.pid}.txt`);
  fs.writeFileSync(smsFile, '');
  const port = 3400 + Math.floor(Math.random() * 90), base = `http://127.0.0.1:${port}`;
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
  const T = '/api/public/speed/tickets/', see = (x, token) => ok('GET', T + x.code, token), row = async x => (await q('SELECT * FROM speed_bookings WHERE id = $1', [x.id]))[0];
  const seatsOf = async x => (await q('SELECT trip_id, seat FROM speed_seats WHERE booking_id = $1 ORDER BY 1, 2', [x.id])).map(r => `${r.trip_id}:${r.seat}`);
  const told = async who => (await q('SELECT title, body FROM notices WHERE who = $1 ORDER BY id DESC', [who]));
  const soon = async f => { for(let i = 0; i < 40; i++){ if(await f()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail('not told'); };
  const photo = 'data:image/png;base64,iVBORw0KGgo=', bank = { name: 'Sana Ali', number: '7730000999', usd: '7730000888' };
  const Sana = await customer('7711111'), Riza = await customer('7722222');

  const island = 'Maafushi', home = 'Mal\u00e9', day = d => at(d * 24).day;
  let k = 0;
  const wants = (d, more = {}) => ({ id: `hire-number-${++k}`, boatId: O.boatId, from: home, to: island, day: day(d), leaves: '09:00', guests: 5, who: 'local', back: false, wait: 0, name: 'Sana', mobile: '7711111', ...more });
  const ask = (x, token) => call('POST', '/api/public/hire', token, x), list = async () => (await ok('GET', `${s}/hires`, O.token));
  const answer = (id, body, token = O.token) => call('POST', `${s}/hires/${id}/answer`, token, body);
  const bookingOf = async id => (await q('SELECT * FROM speed_bookings WHERE id = $1', [id]))[0], tripOf = async id => (await q('SELECT * FROM speed_trips WHERE id = $1', [id]))[0];
  const free = async (x, token, path = '/api/public/hire/boats') => ok('GET', `${path}?${new URLSearchParams({ ...x, back: x.back ? 1 : 0 })}`, token);
  const rate = { boatId: O.boatId, from: home, to: island, local: 3000, localBack: 5000, usd: 300, usdBack: 450, wait: 3, hour: 400, hourUsd: 40, mins: 60 };

  await t.test('off until the boat switches it on, and only the owner and managers set prices', async () => {
    assert.equal((await ok('GET', '/api/public/hire')).open, false);
    assert.equal((await ask(wants(5))).status, 409);
    assert.equal((await call('POST', `${s}/hires`, O.token, { ...wants(5), price: 100 })).status, 409, 'not switched on');
    assert.equal((await call('PUT', `${s}/hire-settings`, staff, { on: true, deposit: 50, free: 48 })).status, 403);
    assert.equal((await call('PUT', `${s}/hire-rates/rate-one-1`, staff, rate)).status, 403);
    assert.equal((await call('GET', `${s}/hires`, staff)).status, 403);
    await ok('PUT', `${s}/hire-settings`, manager, { on: true, deposit: 50, free: 48 });
    await ok('PUT', `${s}/hire-rates/rate-one-1`, manager, rate);
    assert.equal((await call('PUT', `${s}/hire-rates/rate-two-2`, O.token, { ...rate, from: island, to: home })).status, 400, 'there already, the other way');
    const r = await ok('GET', '/api/public/hire');
    assert.deepEqual([r.open, r.stops], [true, [island, home]]);
  });
  await t.test('the price is the boat\u2019s, whatever the phone sends', async () => {
    const x = wants(5, { back: true, wait: 5 }), [b] = (await free(x)).boats;
    assert.deepEqual([b.price, b.usd, b.seats, b.terms], [5800, false, 12, { deposit: 50, free: 48 }]);
    assert.deepEqual((await free({ ...x, who: 'both' })).boats.map(y => [y.price, y.usd]), [[530, true]]);
    assert.equal((await free({ ...x, guests: 13 })).boats.length, 0, 'too small');
    const r = await ask({ ...x, price: 1, usd: true, status: 'open' });
    assert.equal(r.status, 200, r.error);
    const [row] = await q('SELECT * FROM speed_hires WHERE id = $1', [x.id]);
    assert.deepEqual([Number(row.price), row.usd, row.status], [5800, false, 'asked']);
    assert.equal((await ask(x)).code, r.code, 'the same request sent twice');
    await soon(async () => (await told(`owner:${O.organizationId}`)).some(n => /private hire to answer/.test(n.title)));
    const p = await ok('GET', T + r.code);
    assert.deepEqual([p.hire.status, p.hire.price, p.hire.stops], ['asked', 5800, [home, island, home]]);
    assert.equal((await ok('GET', s, O.token)).hires.n, 1);
    // Accepted: a trip with one booking that has every seat.
    assert.equal((await answer(x.id, { yes: true }, staff)).status, 403);
    await ok('POST', `${s}/hires/${x.id}/answer`, O.token, { yes: true });
    const trip = await open(x.id), book = trip.bookings[0];
    assert.deepEqual([trip.trip.stops, trip.trip.left, trip.trip.sold, book.total, book.hire.deposit, book.hire.now, book.status, trip.taken.length], [[home, island, home], 0, 5, 5800, 2900, 2900, 'held', 24]);
    const page = await ok('GET', T + r.code);
    assert.deepEqual([page.ticket.total, page.hire.price, page.may.cancel], [2900, 5800, true]);
    // Nobody else sees it, and the boat can't be hired or sold twice.
    assert.equal((await call('GET', `/api/public/speed/trips/${x.id}?from=0&to=1`)).status, 404);
    assert.equal((await ok('GET', `/api/public/speed/trips?day=${x.day}&from=${home}&to=${island}`)).trips.length, 0);
    assert.equal((await call('POST', `${s}/trips/${x.id}/bookings`, O.token, { id: 'sell-on-hire1', from: 0, to: 1, name: 'A', mobile: '7733333', people: [{ seat: '9', name: 'A' }] })).status, 409);
    assert.equal((await free(x)).boats.length, 0);
    assert.equal((await call('POST', `${s}/hires`, O.token, { ...wants(5, { leaves: '12:00' }), price: 100 })).status, 409);
    assert.equal((await call('POST', `${s}/trips`, O.token, { id: 'trip-in-hire1', boatId: O.boatId, routeId: 'route-other', day: x.day, leaves: '11:00' })).status, 400);
    // The deposit, then the rest. Only then they board.
    await ok('POST', `${T}${r.code}/slip`, null, { photo });
    await ok('POST', `${s}/bookings/${x.id}/pay`, O.token, { method: 'transfer' });
    const got = (await open(x.id)).bookings[0];
    assert.deepEqual([got.status, got.paidAt, got.hire.got, got.hire.now, got.hasSlip, got.hire.hasDepositSlip], ['booked', null, true, 2900, false, true]);
    assert.ok((await ok('GET', `${s}/bookings/${x.id}/slip?deposit=1`, O.token)).photo);
    assert.equal((await call('POST', `${s}/bookings/${x.id}/board`, O.token, { on: true })).status, 402);
    await ok('POST', `${s}/bookings/${x.id}/pay`, O.token, { method: 'cash' });
    assert.ok((await open(x.id)).bookings[0].paidAt);
    const m = await ok('GET', `/api/money/${O.boatId}/${new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 7)}`, O.token);
    assert.equal(m.total.tickets, 5800, 'counted once');
    // More than 48 hours before: all of it back, to their account.
    const may = (await ok('GET', T + r.code)).may;
    assert.deepEqual([may.pct, may.refund, may.change], [100, 5800, false]);
    assert.equal((await call('POST', `${T}${r.code}/refund`, null, { pct: 100, ...bank })).status, 401);
    await ok('POST', `${T}${r.code}/refund`, Sana, { pct: 100, ...bank });
    const off = await bookingOf(x.id);
    assert.deepEqual([off.status, Number(off.refund), (await tripOf(x.id)).status], ['cancelled', 5800, 'cancelled']);
    assert.equal((await free(x)).boats.length, 1, 'free again');
    assert.equal((await call('POST', `${s}/trips/${x.id}/reschedule`, O.token, { day: day(6) })).status, 409, 'the customer cancelled it');
  });
  await t.test('within 48 hours the deposit stays; the rest goes back', async () => {
    const x = wants(1, at(40)), r = await ask(x);
    await ok('POST', `${s}/hires/${x.id}/answer`, O.token, { yes: true });
    await ok('POST', `${s}/bookings/${x.id}/pay`, O.token, { method: 'cash' });
    const may = (await ok('GET', T + r.code)).may;
    assert.deepEqual([may.pct, may.refund, may.cancel], [0, 0, true]);
    assert.equal((await call('POST', `${T}${r.code}/cancel`, Sana, {})).status, 409, 'they have to know that the deposit stays');
    assert.equal((await call('POST', `${T}${r.code}/cancel`, null, { lose: true })).status, 401);
    await ok('POST', `${T}${r.code}/cancel`, Sana, { lose: true });
    assert.deepEqual([(await bookingOf(x.id)).status, Number((await bookingOf(x.id)).refund), (await tripOf(x.id)).status], ['cancelled', 0, 'cancelled']);
    const y = wants(1, at(38)), r2 = await ask(y);
    await ok('POST', `${s}/hires/${y.id}/answer`, O.token, { yes: true });
    await ok('POST', `${s}/bookings/${y.id}/pay`, O.token, { method: 'cash', all: true });
    assert.equal((await ok('GET', T + r2.code)).may.refund, 1500);
    assert.equal((await call('POST', `${T}${r2.code}/cancel`, Sana, { lose: true })).status, 409, 'some of it goes back: not by this way');
    await ok('POST', `${T}${r2.code}/refund`, Sana, { pct: 0, ...bank });
    assert.equal(Number((await bookingOf(y.id)).refund), 1500);
  });
  await t.test('a route without a price: the boat sends it and the customer says yes or no', async () => {
    const x = wants(7, { to: 'Thulusdhoo' }), [b] = (await free(x)).boats;
    assert.equal(b.price, null);
    const r = await ask(x);
    assert.equal((await answer(x.id, { yes: true })).status, 400);
    assert.equal((await call('POST', `${T}${r.code}/hire`, null, { yes: true, price: null })).status, 409, 'no price yet');
    assert.equal((await ok('POST', `${s}/hires/${x.id}/answer`, O.token, { yes: true, price: 7000 })).sent, true);
    assert.equal((await free(wants(7))).boats.length, 0, 'kept for them while they think');
    assert.equal((await call('POST', `${T}${r.code}/hire`, null, { yes: true, price: 100 })).status, 409);
    await ok('POST', `${T}${r.code}/hire`, null, { yes: true, price: 7000 });
    assert.equal(Number((await bookingOf(x.id)).total), 7000);
    // Not paid in 24 hours: the boat is free and the customer hears of it.
    await q("UPDATE speed_bookings SET keep_until = now() - interval '1 minute' WHERE id = $1", [x.id]);
    const late = await ok('GET', T + r.code);
    assert.deepEqual([late.ticket.status, late.trip.status], ['cancelled', 'cancelled']);
    await ok('GET', `${s}/hires`, O.token);
    await soon(async () => (await told(`ticket:${r.code}`)).some(n => n.title === 'Your hire has ended'));
    assert.equal((await free(wants(7))).boats.length, 1);
    // They call: on again, at another time.
    await ok('POST', `${s}/trips/${x.id}/reschedule`, O.token, { day: day(8), leaves: '10:00' });
    const on = await bookingOf(x.id);
    assert.deepEqual([on.status, !!on.keep_until, (await q('SELECT count(*)::int AS n FROM speed_seats WHERE booking_id = $1', [x.id]))[0].n], ['held', true, 12]);
    await ok('POST', `${T}${r.code}/cancel`, null, {});
    const z = wants(7, { to: 'Thulusdhoo' }), r3 = await ask(z);
    await ok('POST', `${s}/hires/${z.id}/answer`, O.token, { yes: true, price: 500, usd: true });
    await ok('POST', `${T}${r3.code}/hire`, null, { yes: false });
    assert.equal((await ok('GET', T + r3.code)).hire.status, 'dropped');
  });
  await t.test('refused, and nobody answers in 24 hours', async () => {
    const x = wants(9), r = await ask(x), y = wants(9), r2 = await ask(y);
    await ok('POST', `${s}/hires/${x.id}/answer`, O.token, { yes: false, reason: 'Engine service' });
    assert.deepEqual([(await ok('GET', T + r.code)).hire.status, (await ok('GET', T + r.code)).hire.reason], ['refused', 'Engine service']);
    await q("UPDATE speed_hires SET answer_by = now() - interval '1 minute' WHERE id = $1", [y.id]);
    assert.equal((await ok('GET', T + r2.code)).hire.status, 'ended');
    await soon(async () => (await told(`ticket:${r2.code}`)).some(n => n.title === 'No answer from the boat'));
    assert.equal((await answer(y.id, { yes: true })).status, 409);
    const many = [wants(10), wants(11), wants(12), wants(13)];
    for(const m of many.slice(0, 3)) assert.equal((await ask(m)).status, 200);
    assert.equal((await ask(many[3])).status, 429);
    await q("UPDATE speed_hires SET status = 'dropped' WHERE status = 'asked'");
  });
  await t.test('a scheduled trip in the way: asked first; one with tickets never goes', async () => {
    const at15 = { day: day(15), leaves: '09:30' };
    await ok('POST', `${s}/trips`, O.token, { id: 'trip-empty-15', boatId: O.boatId, routeId: 'route-other', ...at15 });
    const x = wants(15), r = await ask(x), first = await answer(x.id, { yes: true });
    assert.deepEqual([first.status, first.trips.map(y => y.id)], [409, ['trip-empty-15']]);
    await ok('POST', `${s}/hires/${x.id}/answer`, O.token, { yes: true, force: true });
    assert.deepEqual([(await tripOf('trip-empty-15')).status, (await tripOf('trip-empty-15')).cancel_reason], ['cancelled', 'Private hire']);
    await ok('POST', `${s}/trips`, O.token, { id: 'trip-sold-16', boatId: O.boatId, routeId: 'route-other', day: day(16), leaves: '09:30' });
    await sell('trip-sold-16', '7733333');
    assert.equal((await free(wants(16))).boats.length, 0);
    assert.equal((await call('POST', `${s}/hires`, O.token, { ...wants(16), price: 900, force: true })).status, 409);
    assert.equal((await tripOf('trip-sold-16')).status, 'open');
    assert.equal((await q("SELECT count(*)::int AS n FROM speed_hires WHERE status = 'new'"))[0].n, 0, 'nothing is left behind');
    // A schedule doesn't put a trip where the boat is hired.
    await ok('PUT', `${s}/schedules/daily-number1`, O.token, { boatId: O.boatId, routeId: 'route-other', back: false, days: [0, 1, 2, 3, 4, 5, 6], leaves: '09:30', from: day(14), to: day(17) });
    assert.deepEqual((await q("SELECT day FROM speed_trips WHERE schedule_id = 'daily-number1' ORDER BY day")).map(y => y.day), [14, 16, 17].map(day));
    await ok('DELETE', `${s}/schedules/daily-number1`, O.token);
    // Two requests for one time, accepted at the same moment: one boat, one hire.
    await q("UPDATE speed_bookings SET keep_until = now() - interval '1 minute' WHERE id = $1", [x.id]);
    const two = [wants(18), wants(18, { mobile: '7722222' })];
    for(const y of two) await ask(y);
    assert.deepEqual((await Promise.all(two.map(y => answer(y.id, { yes: true })))).map(y => y.status).sort(), [200, 409]);
    await q("UPDATE speed_hires SET status = 'dropped' WHERE status = 'asked'");
    assert.equal(r.status, 200);
  });
  await t.test('what happens with trips at that time is the boat\u2019s choice', async () => {
    const set = more => ok('PUT', `${s}/hire-settings`, O.token, { on: true, deposit: 50, free: 48, ...more });
    const add = (id, d, leaves = '09:30') => ok('POST', `${s}/trips`, O.token, { id, boatId: O.boatId, routeId: 'route-other', day: day(d), leaves });
    assert.equal((await call('PUT', `${s}/hire-settings`, staff, { on: true, deposit: 50, free: 48 })).status, 403);
    const mine = async id => (await ok('GET', `${s}/hires`, O.token)).hires.find(h => h.id === id);
    // Empty trip: keep it, or go on without asking.
    await add('trip-empty-40', 40); await set({ empty: 'keep' });
    assert.equal((await free(wants(40))).boats.length, 0);
    assert.match((await call('POST', `${s}/hires`, O.token, { ...wants(40), price: 900, force: true })).error, /that trip stays/);
    await set({ empty: 'go' });
    const a = wants(40); await ask(a);
    assert.equal((await answer(a.id, { yes: true })).status, 200);
    assert.equal((await tripOf('trip-empty-40')).status, 'cancelled');
    // Not paid: the trip is on sale again. Not when the boat doesn't want that.
    const late = x => q("UPDATE speed_bookings SET keep_until = now() - interval '1 minute' WHERE id = $1", [x.id]);
    await set({ empty: 'go', back: false }); await late(a); await mine(a.id);
    assert.equal((await tripOf('trip-empty-40')).status, 'cancelled');
    await set({ empty: 'go' }); await mine(a.id);
    assert.deepEqual([(await tripOf('trip-empty-40')).status, (await tripOf('trip-empty-40')).cancel_reason], ['open', null]);
    // The boat cancels the hire itself: the boat may not go at all, so the trip stays cancelled.
    await add('trip-empty-41', 41);
    const b = wants(41); await ask(b); await answer(b.id, { yes: true });
    await ok('POST', `${s}/trips/${b.id}/cancel`, O.token, { reason: 'Engine problem' }); await mine(b.id);
    assert.equal((await tripOf('trip-empty-41')).status, 'cancelled');
    // A trip with bookings: they may ask, but the boat has to solve it first.
    await add('trip-sold-42', 42); await sell('trip-sold-42', '7733333');
    assert.equal((await free(wants(42))).boats.length, 0);
    await set({ booked: 'ask' });
    assert.equal((await free(wants(42))).boats[0].busy, true);
    const c = wants(42); await ask(c);
    assert.equal((await mine(c.id)).clash.id, 'trip-sold-42');
    assert.match((await answer(c.id, { yes: true, force: true })).error, /with bookings/);
    assert.equal((await tripOf('trip-sold-42')).status, 'open');
    await ok('POST', `${s}/trips/trip-sold-42/cancel`, O.token, {});
    assert.equal((await mine(c.id)).clash, undefined);
    assert.equal((await answer(c.id, { yes: true })).status, 200);
    // Another hire at that time.
    const d = wants(42, { mobile: '7722222' });
    assert.equal((await free(d)).boats.length, 0);
    await set({ hired: 'ask' });
    assert.equal((await free(d)).boats[0].busy, true); await ask(d);
    assert.match((await answer(d.id, { yes: true })).error, /hired at that time/);
    await answer(d.id, { yes: false });
    // Free time around a hire: nothing else close to it.
    const near = { boatId: O.boatId, routeId: 'route-other', day: day(42), leaves: '07:30' };
    await set({ gap: 180 });
    assert.equal((await call('POST', `${s}/trips`, O.token, { id: 'trip-near-42', ...near })).status, 400);
    await ok('PUT', `${s}/schedules/daily-number2`, O.token, { boatId: O.boatId, routeId: 'route-other', back: false, days: [0, 1, 2, 3, 4, 5, 6], leaves: '07:30', from: day(41), to: day(43) });
    assert.ok(!(await q("SELECT day FROM speed_trips WHERE schedule_id = 'daily-number2'")).some(y => y.day === day(42)));
    await ok('DELETE', `${s}/schedules/daily-number2`, O.token);
    await set({});
    await ok('POST', `${s}/trips`, O.token, { id: 'trip-near-42', ...near, anyway: true });
  });
  await t.test('the boat is on another island: it has to come back before the next trip', async () => {
    const far = { stops: ['Mal\u00e9', 'Feridhoo', 'Himandhoo'], fares: { '0-1': { local: 100 }, '1-2': { local: 50 }, '0-2': { local: 130 } }, childPct: 50 };
    await ok('PUT', `${s}/routes/route-far-1`, O.token, { ...far, mins: ['60', '30'], stay: '10' });
    await ok('PUT', `${s}/routes/route-far-1`, O.token, far); // a page opened before there were times
    assert.deepEqual((await q("SELECT data->'mins' AS m FROM speed_routes WHERE id = 'route-far-1'"))[0].m, [60, 30]);
    const add = (id, d, leaves, back = false, more) => call('POST', `${s}/trips`, O.token, { id, boatId: O.boatId, routeId: 'route-far-1', back, day: day(d), leaves, ...more });
    const time = async id => { const x = await tripOf(id); return [x.status, x.leaves]; }, hired = (d, more) => call('POST', `${s}/hires`, O.token, { ...wants(d, { from: home, to: 'Himandhoo' }), price: 900, ...more });
    assert.equal((await add('trip-far-44', 44, '10:45')).status, 200);
    assert.equal((await add('trip-far-44b', 44, '16:00', true)).status, 200);
    // 09:00 there at 10:30, back at 12:00: no overlap with 10:45, but not in time.
    const first = await hired(44);
    assert.deepEqual([first.status, first.trips.map(x => [x.id, x.could])], [409, [['trip-far-44', '12:00']]]);
    assert.deepEqual(await time('trip-far-44'), ['open', '10:45'], 'nothing changes before the answer');
    const second = await hired(44, { force: 'move' });
    assert.equal(second.status, 200);
    assert.deepEqual([await time('trip-far-44'), await time('trip-far-44b')], [['open', '12:00'], ['open', '16:00']]);
    // Somebody adds or moves a trip while the boat can't be there.
    const late = await add('trip-far-44c', 44, '11:00');
    assert.deepEqual([late.status, late.tight.ready.leaves, late.tight.first.hired], [409, '12:00', true]);
    assert.equal((await add('trip-far-44c', 44, '10:00', false, { anyway: true })).status, 400, 'never while it is away on the hire');
    const tight = async () => (await ok('GET', s, O.token)).tight;
    const mine = async id => (await tight()).find(x => x.trip.id === id);
    await q("UPDATE speed_trips SET day = $1, leaves = '10:45' WHERE id = 'trip-far-44'", [day(27)]);
    await q("UPDATE speed_trips SET day = $1 WHERE id = $2", [day(27), second.id]); await q("UPDATE speed_trips SET day = $1 WHERE id = 'trip-far-44b'", [day(27)]);
    const x = await mine('trip-far-44');
    assert.deepEqual([x.could, x.first.hired, x.first.until, x.ready.leaves, x.trip.booked], ['12:00', true, '10:30', '12:00', false]);
    assert.equal(await mine('trip-far-44b'), undefined, 'it starts where the boat is');
    assert.equal((await ok('GET', s, staff)).tight.length, 0, 'only the owner and managers');
    assert.equal((await call('POST', `${s}/fits`, staff, { key: x.key })).status, 403);
    await ok('PUT', `${s}/trips/trip-far-44/time`, O.token, { day: day(27), leaves: x.could });
    assert.equal(await mine('trip-far-44'), undefined);
    // They know better: it stays, and is not asked again.
    assert.equal((await call('PUT', `${s}/trips/trip-far-44/time`, O.token, { day: day(27), leaves: '11:00' })).status, 409);
    await ok('PUT', `${s}/trips/trip-far-44/time`, O.token, { day: day(27), leaves: '11:00', anyway: true });
    assert.equal(await mine('trip-far-44'), undefined);
    // Two daily trips too close: said once, with the other days counted.
    const daily = (id, leaves, back) => ok('PUT', `${s}/schedules/${id}`, O.token, { boatId: O.boatId, routeId: 'route-far-1', back, days: [0, 1, 2, 3, 4, 5, 6], leaves, from: day(22), to: day(25) });
    await daily('daily-far-1', '20:00', false); await daily('daily-far-2', '21:00', true);
    const two = (await tight()).filter(y => y.then.leaves === '21:00');
    assert.deepEqual([two.length, two[0].more, two[0].could], [1, 3, '21:45']);
    await ok('POST', `${s}/fits`, O.token, { key: two[0].key });
    assert.equal((await tight()).filter(y => y.then.leaves === '21:00').length, 0);
    for(const id of ['daily-far-1', 'daily-far-2']) await ok('DELETE', `${s}/schedules/${id}`, O.token);
    // The plan leaves out what the boat can't do on the day of a hire.
    assert.equal((await hired(23)).status, 200);
    await ok('PUT', `${s}/schedules/daily-far-3`, O.token, { boatId: O.boatId, routeId: 'route-far-1', back: false, days: [0, 1, 2, 3, 4, 5, 6], leaves: '11:00', from: day(22), to: day(24) });
    assert.deepEqual((await q("SELECT day FROM speed_trips WHERE schedule_id = 'daily-far-3' ORDER BY day")).map(y => y.day), [22, 24].map(day));
    await ok('DELETE', `${s}/schedules/daily-far-3`, O.token);
    // A price the customer says yes to later moves the trip then.
    await add('trip-far-46', 46, '10:45');
    const y = wants(46, { to: 'Himandhoo' }); await ask(y);
    assert.equal((await answer(y.id, { yes: true, price: 950, usd: false })).trips[0].could, '12:00');
    await ok('POST', `${s}/hires/${y.id}/answer`, O.token, { yes: true, price: 950, usd: false, force: 'move' });
    assert.deepEqual(await time('trip-far-46'), ['open', '10:45']);
    await ok('POST', `/api/public/speed/tickets/${(await q('SELECT code FROM speed_hires WHERE id = $1', [y.id]))[0].code}/hire`, Sana, { yes: true, price: 950 });
    assert.deepEqual(await time('trip-far-46'), ['open', '12:00']);
  });
  await t.test('the islands of a route change: booked trips keep theirs', async () => {
    const F = (a, b) => ({ [`${a}-${b}`]: { local: 100 + a * 10 + b } }), put = (stops, more) => call('PUT', `${s}/routes/route-isle1`, O.token, { stops, fares: { ...F(0, 1), ...(stops.length > 2 && { ...F(0, 2), ...F(1, 2) }) }, childPct: 50, ...more });
    await put(['Mal\u00e9', 'Feridhoo', 'Himandhoo'], { mins: [60, 30], stay: 5 });
    await ok('PUT', `${s}/schedules/daily-isle-1`, O.token, { boatId: O.boatId, routeId: 'route-isle1', back: true, days: [0, 1, 2, 3, 4, 5, 6], leaves: '05:15', from: day(3), to: day(6) });
    const trips = async () => q("SELECT id, day, run FROM speed_trips WHERE schedule_id = 'daily-isle-1' ORDER BY day"), before = await trips();
    await sell(before[0].id, '7744444');
    const r = await put(['Mal\u00e9', 'Himandhoo', 'Feridhoo'], { mins: [70, 30], stay: 5 });
    assert.deepEqual([r.status, r.kept], [200, 1]);
    const after = await trips();
    assert.deepEqual(after.map(x => x.id), before.map(x => x.id), 'the same trips');
    assert.deepEqual(after[0].run, before[0].run, 'a booked trip stays as it was sold');
    assert.deepEqual([after[1].run.stops, after[1].run.mins], [['Feridhoo', 'Himandhoo', 'Mal\u00e9'], [30, 70]]);
    // A new price afterwards leaves the trip with the old islands alone too.
    await put(['Mal\u00e9', 'Himandhoo', 'Feridhoo'], { mins: [80, 30], stay: 5 });
    const last = await trips();
    assert.deepEqual([last[0].run, last[1].run.mins], [before[0].run, [30, 80]]);
    // One island less, and the same again while somebody books: never a ticket for other islands.
    assert.equal((await put(['Mal\u00e9', 'Feridhoo'])).status, 200);
    assert.deepEqual((await trips())[2].run.stops, ['Feridhoo', 'Mal\u00e9']);
    await Promise.all([put(['Mal\u00e9', 'Himandhoo', 'Feridhoo']), call('POST', `${s}/trips/${before[2].id}/bookings`, O.token, { id: 'booking-isle-1', from: 0, to: 1, name: 'Sana', mobile: '7744444', method: 'transfer', people: [{ name: 'Sana', seat: '1' }] })]);
    const [b] = await q("SELECT b.total::int AS total, t.run FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE b.id = 'booking-isle-1'");
    if(b) assert.equal(b.total, b.run.fares['0-1'].local);
    assert.equal((await call('PUT', `${s}/routes/route-isle1`, manager, { stops: ['Mal\u00e9', 'Gulhi'], fares: F(0, 1) })).status, 403);
    await ok('DELETE', `${s}/schedules/daily-isle-1`, O.token);
  });
  await t.test('how many days ahead the trips of a boat are made', async () => {
    await ok('PUT', `${s}/schedules/daily-ahead-1`, O.token, { boatId: O.boatId, routeId: 'route-isle1', days: [0, 1, 2, 3, 4, 5, 6], leaves: '05:20', from: day(0), to: null });
    const days = async () => (await q("SELECT id, day FROM speed_trips WHERE schedule_id = 'daily-ahead-1' ORDER BY day")), last = async () => (await days()).pop().day;
    assert.equal(await last(), day(30));
    await ok('PUT', `${s}/ahead`, O.token, { days: 60 });
    assert.equal(await last(), day(60));
    const list = await days(), at = n => list.find(x => x.day === day(n));
    await sell(at(20).id, '7755555');
    await ok('PUT', `${s}/ahead`, manager, { days: 14 });
    assert.deepEqual((await days()).slice(-2).map(x => x.day), [day(14), day(20)], 'a booked trip stays');
    assert.equal((await ok('GET', s, O.token)).boats.find(b => b.id === O.boatId).ahead, 14);
    assert.equal((await call('PUT', `${s}/ahead`, O.token, { days: 400 })).status, 400);
    await ok('PUT', `${s}/ahead`, O.token, { days: 30 });
    await ok('DELETE', `${s}/schedules/daily-ahead-1`, O.token);
  });
  await t.test('somebody calls: the boat writes it down, sets the price and sends the link', async () => {
    const x = wants(20, { mobile: '7722222', name: 'Riza', guests: 12, back: true, wait: 2, price: 650, usd: true });
    await ok('POST', `${s}/hires`, manager, x);
    const b = (await open(x.id)).bookings[0];
    assert.deepEqual([b.totalUsd, b.total, b.hire.deposit, b.by, b.isPublic], [650, 0, 325, 'Mona', false]);
    await soon(async () => (await told('customer:7722222')).some(n => n.title === 'The boat accepted your hire'));
    assert.equal((await ok('GET', T + b.code)).signIn, true);
    assert.equal((await call('POST', `${T}${b.code}/slip`, null, { photo })).status, 401);
    await ok('POST', `${T}${b.code}/slip`, Riza, { photo });
    await ok('POST', `${s}/bookings/${x.id}/pay`, O.token, { method: 'transfer' });
    assert.ok((await ok('GET', '/api/customer/tickets', Riza)).tickets.some(y => y.code === b.code && y.hire && y.to === island));
    // They ask for a new date; the boat gives it. That is not the boat's change.
    await ok('POST', `${T}${b.code}/newdate`, Riza, { day: day(21), leaves: '10:00' });
    assert.equal((await open(x.id)).want.day, day(21));
    await ok('PUT', `${s}/trips/${x.id}/time`, O.token, { day: day(21), leaves: '10:00' });
    assert.equal((await ok('GET', T + b.code, Riza)).may.fault, null);
    // The boat moves it: all of it back if that doesn't suit.
    await ok('PUT', `${s}/trips/${x.id}/time`, O.token, { day: day(1), leaves: '23:30' });
    assert.deepEqual((({ fault, refundUsd }) => [fault, refundUsd])((await ok('GET', T + b.code, Riza)).may), ['moved', 325]);
    // The boat cancels: everything back, or a new date with what is paid.
    await ok('POST', `${s}/trips/${x.id}/cancel`, O.token, { reason: 'Engine problem' });
    assert.equal(Number((await bookingOf(x.id)).refund_usd), 325);
    await ok('POST', `${T}${b.code}/newdate`, Riza, { day: day(22), leaves: '08:00' });
    await ok('POST', `${s}/trips/${x.id}/reschedule`, O.token, { day: day(22), leaves: '08:00' });
    const on = await bookingOf(x.id);
    assert.deepEqual([on.status, Number(on.refund_usd), !!on.got_at, (await tripOf(x.id)).status], ['booked', 0, true, 'open']);
    // Who the owner allows may answer too.
    const [p] = await q("SELECT id FROM staff_people WHERE left_at IS NULL AND login_role = 'staff'");
    await ok('GET', `/api/staff/${O.boatId}`, O.token);
    const [me] = p ? [p] : await q("SELECT id FROM staff_people WHERE left_at IS NULL AND login_role = 'staff'");
    await ok('PUT', `/api/staff/${O.boatId}/people/${me.id}/allow`, O.token, { hire: true });
    assert.equal((await ok('GET', `${s}/hires`, staff)).lead, false);
    assert.equal((await call('PUT', `${s}/hire-settings`, staff, { on: false, deposit: 50, free: 48 })).status, 403);
  });
  await t.test('an agent: the boat\u2019s price, their share, and on their account', async () => {
    const agent = await customer('7744444');
    await ok('PUT', '/api/agent/me', agent, { business: 'Coral Stay', type: 'guesthouse', bank: { name: 'Coral', number: '7730000111222' } });
    const link = { type: 'guesthouse', boats: null, reach: 'all', locals: false, commOn: true, kind: 'pct', comm: 0, commUsd: 10, pay: 'first', seats: 10 };
    const give = async more => { const r = await call('PUT', `/api/agents/${O.boatId}/7744444`, O.token, { ...link, ...more }); assert.ok(r.status < 300, r.error); };
    await give({});
    const x = wants(24, { who: 'local', guests: 11, name: 'Guest Bob', mobile: '' }), [b] = (await free(x, agent, '/api/agent/hire/boats')).boats;
    assert.deepEqual([b.price, b.usd, b.commission], [300, true, 30], 'tourists only');
    const r = await ok('POST', '/api/agent/hire', agent, { ...x, price: 1 });
    await ok('POST', `${s}/hires/${x.id}/answer`, O.token, { yes: true });
    const mine = await ok('GET', T + r.code, agent), guest = await ok('GET', T + r.code);
    assert.deepEqual([mine.ticket.totalUsd, mine.hire.price, guest.ticket.totalUsd, guest.hire.price], [135, 300, 0, 0]);
    assert.equal((await call('POST', `${T}${r.code}/refund`, null, { pct: 100 })).status, 401);
    await ok('POST', `${s}/bookings/${x.id}/pay`, O.token, { method: 'transfer' });
    await ok('POST', `${T}${r.code}/refund`, agent, { pct: 100 });
    assert.deepEqual((await q('SELECT usd::float8 AS usd FROM agent_lines WHERE mobile = $1', ['7744444'])).map(y => y.usd), [-135], 'the company owes it');
    await give({ pay: 'later', limit: 0, limitUsd: 1000 });
    const y = wants(25, { who: 'tourist', name: 'Guest Eve', mobile: '' });
    const r2 = await ok('POST', '/api/agent/hire', agent, y);
    assert.ok((await ok('GET', '/api/agent/bookings', agent)).hires.some(h => h.code === r2.code));
    await ok('POST', `${s}/hires/${y.id}/answer`, O.token, { yes: true });
    const later = await bookingOf(y.id);
    assert.deepEqual([later.on_account, !!later.paid_at, Number(later.deposit)], [true, true, 0]);
    await ok('GET', `/api/agents/${O.boatId}`, O.token);
  });
  await t.test('nothing went wrong on the server', () => assert.equal(err, ''));
});
