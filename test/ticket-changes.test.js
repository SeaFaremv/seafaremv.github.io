// A trip nobody marked as left, and customers who change their plans: on a
// server and a database of their own, beside the one of api.test.js.
const url = process.env.TEST_DATABASE_URL;
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const rules = require('../booking-rules');
const root = path.join(__dirname, '..');
const local = url && ['127.0.0.1', 'localhost'].includes(new URL(url).hostname);

test('the rules of a ticket', () => {
  const now = Date.parse('2026-05-10T05:00:00Z'), trip = h => { const d = new Date(now + (h + 5) * 3600000).toISOString(); return { status: 'open', step: 0, day: d.slice(0, 10), leaves: d.slice(11, 16) }; };
  const may = (b, h) => { const m = rules.ticketMay(b, trip(h), now); return [m.change, m.pct, m.fault]; };
  assert.deepEqual([may({}, 30), may({}, 24), may({}, 23), may({}, 3), may({}, 2), may({}, -1)], [[true, 100, null], [true, 100, null], [true, 50, null], [true, 50, null], [false, 0, null], [false, 0, null]]);
  assert.deepEqual([may({ changes: 1 }, 30), may({ changes: 1, cap: 50 }, 30), may({ boarded: true }, 30)], [[false, 100, null], [false, 50, null], [false, 0, null]]);
  assert.deepEqual([may({ rules: { changes: false } }, 30), may({ rules: { refunds: false } }, 30), may({ rules: { early: 48, late: 6, pctLate: 20 } }, 30), may({ rules: { late: 6 } }, 5)], [[false, 100, null], [true, 0, null], [true, 20, null], [false, 0, null]]);
  // The boat changed it: free and all of the money, whatever happened before.
  assert.deepEqual([may({ moved: true, changes: 1, cap: 0 }, 1), may({ moved: true }, -1)], [[true, 100, 'moved'], [false, 0, null]]);
  assert.deepEqual([may({ cancelled: true, waits: true }, -30 * 24 + 1), may({ cancelled: true, waits: true }, -30 * 24 - 1), may({ cancelled: true, waits: true, asked: true }, 5), may({ cancelled: true }, 5)], [[true, 100, 'cancelled'], [false, 0, null], [false, 0, null], [false, 0, null]]);
  const good = rules.TICKET_RULES;
  assert.deepEqual(rules.cleanTicketRules(good).data, good);
  for(const bad of [{}, { ...good, early: 5 }, { ...good, early: 6, late: 6 }, { ...good, pctEarly: 101 }, { ...good, pctLate: 12.5 }, { ...good, pctEarly: 40 }, { ...good, changes: 'yes' }]) assert.ok(rules.cleanTicketRules(bad).error);
});

test('changing plans', { skip: !local && 'set TEST_DATABASE_URL to a local database' }, async t => {
  const { Client } = require('pg');
  const name = new URL(url).pathname.slice(1) + '_changes', own = Object.assign(new URL(url), { pathname: '/' + name }).href;
  const first = new Client({ connectionString: url });
  await first.connect();
  if(!(await first.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rows.length) await first.query(`CREATE DATABASE "${name}"`);
  await first.end();
  const db = new Client({ connectionString: own });
  await db.connect();
  const q = async (s, v) => (await db.query(s, v)).rows;
  await q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const smsFile = path.join(require('os').tmpdir(), `changes-sms-${process.pid}.txt`);
  fs.writeFileSync(smsFile, '');
  const port = 3700 + Math.floor(Math.random() * 90), base = `http://127.0.0.1:${port}`;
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

  await t.test('the owner sets the rules; a ticket keeps those it was bought with', async () => {
    assert.deepEqual((await ok('GET', s, O.token)).ticketRules, rules.TICKET_RULES);
    const id = await trip(30), x = await sell(id, '7711111'), strict = { ...rules.TICKET_RULES, refunds: false, changes: false };
    assert.equal((await call('PUT', `${s}/rules`, manager, strict)).status, 403);
    assert.equal((await call('PUT', `${s}/rules`, O.token, { ...strict, early: 3 })).status, 400);
    await ok('PUT', `${s}/rules`, O.token, strict);
    const y = await sell(id, '7711111', ['2']);
    assert.deepEqual([(await see(x, Sana)).may, (await see(y, Sana)).may.change, (await see(y, Sana)).may.pct, (await see(y)).rules.refunds], [{ change: true, pct: 100, fault: null, refund: 100, refundUsd: 0, signIn: false }, false, 0, false]);
    assert.equal((await ok('GET', `/api/public/speed/trips/${id}?from=0&to=1`)).trip.rules.refunds, false);
    await ok('PUT', `${s}/rules`, O.token, rules.TICKET_RULES);
  });

  await t.test('only the person of the ticket changes it', async () => {
    const x = await sell(await trip(31), '7711111');
    assert.equal((await see(x)).may.signIn, true);
    for(const token of [null, Riza, staff]) for(const [m, p, body] of [['GET', '/trips'], ['POST', '/move', {}], ['POST', '/refund', { ...bank, pct: 100 }], ['GET', '/refundslip'], ['POST', '/change/slip', { photo }], ['POST', '/change/drop', {}]]) assert.equal((await call(m, T + x.code + p, token, body)).status, 401, p);
    assert.equal((await row(x)).status, 'booked');
    // A number from abroad gets no text message: the link is enough, and the boat is warned.
    const f = await sell(await trip(32), '+4915112345678', ['1'], { visitor: true }), tripId = (await row(f)).trip_id;
    await ok('POST', T + f.code + '/refund', null, { ...bank, pct: 100 });
    const b = (await open(tripId)).bookings[0];
    assert.deepEqual([b.refundUsd, b.abroad, b.refundTo], [20, true, { name: 'Sana Ali', number: '', usd: '7730000888' }]);
    assert.equal((await call('GET', `${s}/trips/${tripId}`, staff)).bookings?.[0]?.refundTo, undefined);
  });

  await t.test('another trip: the same way, once, with seats of their own', async () => {
    const from = await trip(40), to = await trip(50), other = await trip(51, 'route-other'), cheap = await trip(52, 'route-cheap'), x = await sell(from, '7711111', ['1', '2']), taken = await sell(to, '7722222', ['5']);
    const list = await ok('GET', `${T}${x.code}/trips?day=${at(50).day}`, Sana), ids = [];
    for(const d of list.days) ids.push(...(await ok('GET', `${T}${x.code}/trips?day=${d}`, Sana)).trips.map(y => y.id));
    assert.deepEqual([ids.includes(from), ids.includes(to), ids.includes(other), ids.includes(cheap)], [false, true, false, true]);
    assert.ok((await ok('GET', `${T}${x.code}/trips/${to}`, Sana)).trip.taken.includes('5'));
    const go = (tripId, seats) => call('POST', `${T}${x.code}/move`, Sana, { tripId, seats });
    assert.deepEqual([(await go(to, ['5', '6'])).taken, (await go(to, ['6'])).status, (await go(to, ['6', '6'])).status, (await go(to, ['6', '99'])).status, (await go(from, ['6', '7'])).status, (await go(other, ['6', '7'])).status], [true, 400, 400, 400, 409, 409]);
    assert.deepEqual(await seatsOf(x), [`${from}:1`, `${from}:2`]);
    const twice = await Promise.all([go(to, ['6', '7']), go(to, ['8', '9'])]);
    assert.deepEqual(twice.map(r => r.status).sort(), [200, 409]);
    const now = await row(x);
    assert.deepEqual([now.trip_id, now.status, Number(now.total), now.changes, (await seatsOf(x)).length, (await seatsOf(taken)).length], [to, 'booked', 200, 1, 2, 1]);
    assert.deepEqual((await open(from)).trip.sold, 0);
    assert.equal((await go(cheap, ['1', '2'])).status, 409); // one time
    assert.equal((await see(x, Sana)).may.pct, 100);
    await soon(async () => (await told('customer:7711111')).some(y => /another trip now/.test(y.title)));
    // A cheaper trip gives nothing back.
    const y = await sell(from, '7711111');
    await ok('POST', `${T}${y.code}/move`, Sana, { tripId: cheap, seats: ['1'] });
    assert.deepEqual([Number((await row(y)).total), (await ok('GET', `${s}/trips/${cheap}`, O.token)).bookings[0].people[0].fare], [100, 100]);
  });

  await t.test('later than a day before, half; going to a later trip doesn\u2019t bring the rest back', async () => {
    const x = await sell(await trip(10), '7711111'), to = await trip(60);
    assert.deepEqual([(await see(x, Sana)).may.pct, (await see(x, Sana)).may.refund], [50, 50]);
    await ok('POST', `${T}${x.code}/move`, Sana, { tripId: to, seats: ['3'] });
    assert.equal((await see(x, Sana)).may.pct, 50);
    assert.equal((await call('POST', `${T}${x.code}/refund`, Sana, { ...bank, pct: 100 })).status, 409); // not what they saw
    const late = await sell(await trip(2), '7711111');
    assert.deepEqual([(await see(late, Sana)).may.change, (await see(late, Sana)).may.pct], [false, 0]);
    for(const p of ['/trips', '/refund', '/move']) assert.equal((await call(p === '/trips' ? 'GET' : 'POST', T + late.code + p, Sana, p === '/trips' ? undefined : { ...bank, pct: 0 })).status, 409);
  });

  await t.test('a trip that costs more waits for the difference', async () => {
    const from = await trip(41), dear = await trip(53, 'route-dear1'), x = await sell(from, '7711111', ['1', '2']), P = T + x.code;
    assert.deepEqual((await ok('GET', `${P}/trips/${dear}`, Sana)).extra, 100);
    const ask = seats => call('POST', `${P}/move`, Sana, { tripId: dear, seats });
    assert.equal((await ask(['1', '2'])).pay, true);
    assert.deepEqual(await seatsOf(x), [`${from}:1`, `${from}:2`, `${dear}:1`, `${dear}:2`]);
    assert.equal((await call('POST', `${s}/trips/${dear}/bookings`, O.token, { id: 'taken-seat-1', from: 0, to: 1, name: 'Z', mobile: '7000001', people: [{ name: 'Z', seat: '1' }] })).status, 409);
    assert.equal((await ask(['2', '3'])).pay, true); // chosen again, one of the same seats
    assert.deepEqual(await seatsOf(x), [`${from}:1`, `${from}:2`, `${dear}:2`, `${dear}:3`]);
    // Not paid in time: the new seats go back, the old ticket stays.
    await q("UPDATE speed_changes SET keep_until = now() - interval '1 minute'");
    assert.equal((await see(x, Sana)).change, undefined);
    assert.deepEqual([await seatsOf(x), (await row(x)).trip_id], [[`${from}:1`, `${from}:2`], from]);
    assert.equal((await ask(['1', '2'])).pay, true);
    await ok('POST', `${P}/change/slip`, Sana, { photo });
    const home = await ok('GET', s, O.token);
    assert.deepEqual(home.changes.map(y => [y.id, y.total]), [[x.id, 100]]);
    for(const [p, body] of [['/refund', { ...bank, pct: 100 }], ['/change/drop', {}], ['/move', { tripId: dear, seats: ['5', '6'] }]]) assert.equal((await call('POST', P + p, Sana, body)).status, 409);
    assert.equal((await ok('GET', `${s}/bookings/${x.id}/changeslip`, O.token)).photo, photo);
    await ok('POST', `${s}/bookings/${x.id}/change`, O.token, { ok: false });
    assert.deepEqual([(await see(x, Sana)).change.refused, (await seatsOf(x)).length], [true, 4]);
    await ok('POST', `${P}/change/slip`, Sana, { photo });
    const both = await Promise.all([1, 2].map(() => call('POST', `${s}/bookings/${x.id}/change`, manager, { ok: true })));
    assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
    const now = await row(x);
    assert.deepEqual([now.trip_id, Number(now.total), now.changes, await seatsOf(x)], [dear, 300, 1, [`${dear}:1`, `${dear}:2`]]);
  });

  await t.test('the money back: to their account, with the slip of the transfer', async () => {
    const id = await trip(42), x = await sell(id, '7711111'), P = T + x.code;
    for(const bad of [{ ...bank, name: '' }, { ...bank, number: '12' }]) assert.equal((await call('POST', `${P}/refund`, Sana, { ...bad, pct: 100 })).status, 400);
    assert.equal((await row(x)).status, 'booked');
    await ok('POST', `${P}/refund`, Sana, { ...bank, pct: 100 });
    assert.ok(!(await row(x)).refund_to.includes('7730000999'));
    let b = (await open(id)).bookings[0];
    assert.deepEqual([b.status, b.ended, b.refund, b.refundTo.number, (await seatsOf(x)).length], ['cancelled', 'passenger', 100, '7730000999', 0]);
    await ok('POST', `${P}/refund`, Sana, { ...bank, number: '7730000777' }); // put right
    assert.equal((await see(x, Sana)).back.to.number, '7730000777');
    assert.equal((await see(x)).back.to, undefined);
    assert.equal((await call('GET', `${P}/trips`, Sana)).status, 409); // they gave it back themselves
    assert.equal((await call('POST', `${s}/bookings/${x.id}/refunded`, staff, {})).status, 403);
    assert.equal((await call('POST', `${s}/bookings/${x.id}/refunded`, manager, { photo: 'x' })).status, 400);
    await ok('POST', `${s}/bookings/${x.id}/refunded`, manager, { photo });
    const t1 = await see(x, Sana);
    assert.deepEqual([t1.ticket.refunded, t1.back.slip, (await ok('GET', `${P}/refundslip`, Sana)).photo], [true, true, photo]);
    assert.equal((await call('POST', `${P}/refund`, Sana, bank)).status, 409);
    await soon(async () => (await told('customer:7711111')).some(y => /money is given back/.test(y.title)));
  });

  await t.test('the boat gives another time: keep it, another trip or all of the money', async () => {
    const id = await trip(4), to = await trip(54, 'route-dear1'), x = await sell(id, '7711111'), y = await sell(id, '7722222', ['2']);
    await ok('PUT', `${s}/trips/${id}/time`, O.token, at(2));
    const seen = await see(x, Sana);
    assert.deepEqual([seen.may.fault, seen.may.pct, seen.may.change, !!seen.movedFrom], ['moved', 100, true, true]);
    assert.equal((await ok('GET', `${T}${x.code}/trips/${to}`, Sana)).extra, 0); // free, also when it costs more
    await ok('POST', `${T}${x.code}/move`, Sana, { tripId: to, seats: ['4'] });
    assert.deepEqual([Number((await row(x)).total), (await row(x)).changes, (await see(x, Sana)).may.change], [100, 0, true]);
    await ok('POST', `${T}${y.code}/refund`, Riza, { ...bank, pct: 100 });
    assert.equal(Number((await row(y)).refund), 100);
  });

  await t.test('a cancelled trip: another one within 30 days, or the money', async () => {
    const id = await trip(43), to = await trip(55, 'route-dear1'), x = await sell(id, '7711111', ['1', '2']), y = await sell(id, '7722222', ['3']), z = await sell(id, '7733333', ['4'], {});
    await q('UPDATE speed_bookings SET paid_at = NULL, method = NULL WHERE id = $1', [z.id]);
    await ok('POST', `${s}/trips/${id}/cancel`, O.token, {});
    assert.deepEqual([(await see(x, Sana)).may.fault, Number((await row(z)).refund), (await ok('GET', '/api/customer/tickets', Sana)).tickets.find(b => b.code === x.code).choose], ['cancelled', 0, true]);
    await ok('POST', `${T}${x.code}/move`, Sana, { tripId: to, seats: ['1', '2'] });
    const now = await row(x);
    assert.deepEqual([now.status, now.trip_id, Number(now.refund), now.ended, Number(now.total), await seatsOf(x)], ['booked', to, 0, null, 200, [`${to}:1`, `${to}:2`]]);
    assert.equal((await call('POST', `${s}/bookings/${x.id}/refunded`, O.token, {})).status, 409);
    await ok('POST', `${T}${y.code}/refund`, Riza, bank);
    assert.equal((await call('POST', `${T}${y.code}/move`, Riza, { tripId: to, seats: ['7'] })).status, 409);
    assert.equal((await ok('GET', s, O.token)).refunds.find(r => r.id === y.id).asked, true);
  });

  await t.test('not paid yet: when the boat cancels or moves the trip', async () => {
    const mine = { 7711111: Sana, 7722222: Riza }, book = async (id, mobile, seat, mvr = {}) => { const r = await sell(id, mobile, [seat], mvr); await q('UPDATE speed_bookings SET paid_at = NULL, method = NULL WHERE id = $1', [r.id]); return r; };
    const set = async more => ok('PUT', `${s}/rules`, O.token, { ...(await ok('GET', s, O.token)).ticketRules, ...more }), may = async (x, who) => { const m = (await see(x, who)).may; return [m.fault, m.change, m.pct, m.refund, m.unpaid]; };
    // Cancelled: another trip at the old price, and nothing to give back.
    const id = await trip(42.1), to = await trip(56, 'route-dear1'), x = await book(id, '7711111', '1'), y = await book(id, '7722222', '2');
    await q("UPDATE speed_bookings SET public = true, status = 'held', keep_until = now() + interval '1 hour' WHERE id = $1", [y.id]); // booked in the app
    assert.deepEqual(await may(x, Sana), [null, false, 0, 0, true]);
    await ok('POST', `${s}/trips/${id}/cancel`, O.token, { reason: 'Bad weather' });
    assert.deepEqual([await may(x, Sana), (await ok('GET', '/api/customer/tickets', Sana)).tickets.find(b => b.code === x.code).choose, (await open(id)).bookings.every(b => b.canChoose)], [['cancelled', true, 0, 0, true], true, true]);
    await soon(async () => (await told('customer:7711111')).some(n => n.title === 'Your trip is cancelled' && /due to bad weather\. You have nothing to pay\. Do you want to go on another trip\? Open it to choose\.$/.test(n.body)));
    assert.equal((await call('POST', `${T}${x.code}/refund`, Sana, bank)).status, 409);
    for(const [b, who, seat] of [[x, Sana, '11'], [y, Riza, '12']]){ const list = await ok('GET', `${T}${b.code}/trips/${to}`, who); assert.deepEqual([list.unpaid, list.extra], [true, 0]); await ok('POST', `${T}${b.code}/move`, who, { tripId: to, seats: [seat] }); }
    const a = await row(x), b = await row(y);
    assert.deepEqual([a.status, a.keep_until, a.paid_at, Number(a.total), a.trip_id, await seatsOf(x)], ['booked', null, null, 100, to, [`${to}:11`]]); // kept like a booking of the boat
    assert.deepEqual([b.status, b.keep_until > new Date(), b.paid_at, b.trip_id], ['held', true, null, to]); // paid in time, like one of the app
    await soon(async () => (await told('customer:7711111')).some(n => n.title === 'Your booking is for another trip now' && /MVR 100\. Open it to pay\.$/.test(n.body)));
    // Another time: it goes along, with time to pay. Another trip, or cancel it.
    await q("UPDATE speed_bookings SET keep_until = now() + interval '2 minutes' WHERE id = $1", [y.id]);
    await ok('PUT', `${s}/trips/${to}/time`, O.token, at(57));
    assert.deepEqual([await may(x, Sana), (await see(x, Sana)).movedFrom !== undefined, (await row(y)).keep_until > new Date(Date.now() + 36e5)], [['moved', true, 0, 0, true], true, true]);
    await soon(async () => (await told('customer:7711111')).some(n => /Your booking goes along\. If it doesn\u2019t suit you, open it to choose another trip or cancel\.$/.test(n.body)));
    await ok('POST', `${T}${y.code}/slip`, Riza, { photo }); // a slip is looked at first
    assert.deepEqual([(await may(y, Riza))[1], (await call('POST', `${T}${y.code}/move`, Riza, { tripId: id, seats: ['1'] })).status], [false, 409]);
    // Switched off, for bookings there are already too.
    await set({ unpaidMoved: false });
    assert.deepEqual((await may(x, Sana)).slice(0, 2), [null, false]);
    assert.equal((await call('GET', `${T}${x.code}/trips`, Sana)).status, 409);
    await ok('POST', `${T}${x.code}/cancel`, Sana, {});
    assert.deepEqual((await may(x, Sana)).slice(0, 2), [null, false]); // their own cancelling is the end
    await set({ unpaidCancel: false });
    const id2 = await trip(42.3), z = await book(id2, '7711111', '1');
    await ok('POST', `${s}/trips/${id2}/cancel`, O.token, {});
    assert.deepEqual([(await may(z, Sana)).slice(0, 2), (await open(id2)).bookings[0].canChoose], [[null, false], undefined]);
    await soon(async () => (await told('customer:7711111')).some(n => /You have nothing to pay\.$/.test(n.body)));
    await set({ unpaidMoved: true, unpaidCancel: true });
    assert.equal((await may(z, Sana))[1], true);
    assert.equal((await call('PUT', `${s}/rules`, O.token, { ...rules.TICKET_RULES, unpaidCancel: 'no' })).status, 400);
  });

  await t.test('a group goes on over several trips', async () => {
    const id = await trip(44), a = await trip(57), c = await trip(58, 'route-dear1'), x = await sell(id, '7711111', ['1', '2', '3']), P = T + x.code;
    await ok('POST', `${s}/trips/${id}/cancel`, O.token, {});
    const all = await ok('GET', `${P}/trips?list=1`, Sana);
    assert.deepEqual([all.split, all.trips.length > (await ok('GET', `${P}/trips`, Sana)).trips.length, all.trips.every(y => y.left > 0)], [true, true, true]);
    const y = await ok('GET', `${P}/trips/${a}`, Sana), ids = y.people.map(p => p.id), go = (tripId, seats, people) => call('POST', `${P}/move`, Sana, { tripId, seats, people });
    assert.deepEqual([y.waits, y.free, y.people.map(p => p.paid), y.trip.left > 3], [true, true, [100, 100, 100], true]);
    for(const [n, people] of [[409, []], [409, ['nobody']], [409, [ids[0], ids[0]]], [400, [ids[0], ids[1]]]]) assert.equal((await go(a, ['4'], people)).status, n);
    // Two phones at once: the same person goes only once.
    const twice = await Promise.all([go(a, ['4'], [ids[0]]), go(a, ['5'], [ids[0]])]), won = twice.find(r => r.status === 200);
    assert.deepEqual([twice.map(r => r.status).sort(), won.rest], [[200, 409], 2]);
    const one = (await q('SELECT * FROM speed_bookings WHERE code = $1', [won.code]))[0], left = await row(x);
    assert.deepEqual([one.status, one.trip_id, Number(one.total), Number(one.refund), !!one.paid_at, one.mobile, one.split_of, (await seatsOf(one)).length], ['booked', a, 100, 0, true, '7711111', x.id, 1]);
    assert.deepEqual([left.status, left.trip_id, Number(left.total), Number(left.refund), (await see(x, Sana)).ticket.people.length, (await see(x, Sana)).may.change], ['cancelled', id, 200, 200, 2, true]);
    // The next one goes on a trip that costs more, for free; the last one takes the money.
    const two = await go(c, ['1'], [ids[1]]);
    assert.deepEqual([two.rest, Number((await q('SELECT total FROM speed_bookings WHERE code = $1', [two.code]))[0].total)], [1, 100]);
    assert.deepEqual((await see(x, Sana)).parts.map(p => p.code).sort(), [won.code, two.code].sort());
    assert.deepEqual([(await see(won, Sana)).parts.length, (await see(won)).parts, (await see(won, Sana)).ticket.paid], [2, undefined, true]);
    await ok('POST', `${P}/refund`, Sana, bank);
    assert.equal(Number((await row(x)).refund), 100);
    // The notification opens this booking, not the trip.
    await soon(async () => (await q("SELECT url FROM notices WHERE title = 'Money to give back'")).some(n => n.url === `/fleet/#go/${O.boatId}/${id}/of-${x.id}`));
  });

  await t.test('part of a group changes; the others keep their seats', async () => {
    const id = await trip(45), dear = await trip(59, 'route-dear1'), same = await trip(59.5), x = await sell(id, '7711111', ['1', '2', '3']), P = T + x.code;
    await q('UPDATE speed_bookings SET slip = NULL WHERE id = $1', [x.id]);
    const y = await ok('GET', `${P}/trips/${dear}`, Sana), ids = y.people.map(p => p.id);
    assert.deepEqual([y.waits, y.people.map(p => p.fare - p.paid)], [false, [50, 50, 50]]);
    const r = await ok('POST', `${P}/move`, Sana, { tripId: dear, seats: ['7'], people: [ids[2]] });
    assert.deepEqual([r.pay, r.rest], [true, 2]);
    const part = (await q('SELECT * FROM speed_bookings WHERE code = $1', [r.code]))[0];
    assert.deepEqual([part.trip_id, Number(part.total), await seatsOf(part), await seatsOf(x), (await see(r, Sana)).change.extra], [id, 100, [`${id}:3`, `${dear}:7`], [`${id}:1`, `${id}:2`], 50]);
    await ok('POST', `${T}${r.code}/change/drop`, Sana, {});
    assert.deepEqual(await seatsOf(part), [`${id}:3`]);
    await ok('POST', `${P}/move`, Sana, { tripId: same, seats: ['8'], people: [ids[0]] });
    assert.deepEqual([await seatsOf(x), Number((await row(x)).total), (await row(x)).changes, (await see(x, Sana)).may.change], [[`${id}:2`], 100, 0, true]);
    // The slip goes along with everybody.
    const v = await sell(await trip(45.5), '7711111', ['1', '2'], {});
    await q('UPDATE speed_bookings SET paid_at = NULL, method = NULL WHERE id = $1', [v.id]);
    await ok('POST', `${T}${v.code}/slip`, Sana, { photo });
    await ok('POST', `${s}/bookings/${v.id}/pay`, O.token, { method: 'transfer' });
    const first = (await ok('GET', `${T}${v.code}/trips/${same}`, Sana)).people[0].id, v2 = await ok('POST', `${T}${v.code}/move`, Sana, { tripId: same, seats: ['9'], people: [first] });
    for(const bid of [v.id, (await q('SELECT id FROM speed_bookings WHERE code = $1', [v2.code]))[0].id]) assert.equal((await ok('GET', `${s}/bookings/${bid}/slip`, O.token)).photo, photo);
    // A slip nobody looked at can't be shared out.
    const z = await sell(await trip(46), '7711111', ['1', '2']);
    await q('UPDATE speed_bookings SET paid_at = NULL, slip = $2 WHERE id = $1', [z.id, 'x']);
    await ok('POST', `${s}/trips/${(await row(z)).trip_id}/cancel`, O.token, {});
    const w = await ok('GET', `${T}${z.code}/trips/${same}`, Sana);
    assert.deepEqual([w.split, w.people], [false, undefined]);
  });

  await t.test('nobody marked it as left: asked, reminded, and decided after a day', async () => {
    const id = await trip(6), x = await sell(id, '7711111'), to = await trip(56), late = async () => (await ok('GET', s, manager)).late.map(y => y.id);
    await putAt(id, -2);
    assert.ok((await late()).includes(id));
    assert.equal((await see(x, Sana)).late, true);
    const asked = async () => (await told(`owner:${O.organizationId}`)).filter(y => /what happened to this trip/.test(y.title)).length;
    await soon(async () => (await asked()) === 1);
    await late(); await late(); assert.equal(await asked(), 1);
    const since = h => q(`UPDATE speed_trips SET late_asked = now() - interval '${h} hours' WHERE id = $1`, [id]);
    await since(9); await late(); await soon(async () => (await asked()) === 2);
    await since(21); await late(); await soon(async () => (await asked()) === 3);
    await since(23.9); await late(); assert.equal((await open(id)).trip.status, 'open');
    await since(24.1); await late();
    const gone = (await open(id)).trip;
    assert.deepEqual([gone.status, gone.missed, Number((await row(x)).refund), (await see(x, Sana)).may.change], ['cancelled', true, 100, true]);
    await ok('POST', `${T}${x.code}/move`, Sana, { tripId: to, seats: ['1'] });
  });

  await t.test('it did leave, or it goes at a new time', async () => {
    const id = await trip(6.5), x = await sell(id, '7711111'), go = token => call('POST', `${s}/trips/${id}/sailed`, token, {});
    assert.equal((await go(O.token)).status, 409); // its time is not over
    await putAt(id, -3);
    assert.equal((await go(staff)).status, 403);
    assert.deepEqual([(await go(manager)).status, (await go(manager)).status, (await open(id)).trip.status, (await row(x)).status, (await see(x, Sana)).may.pct], [200, 200, 'done', 'booked', 0]);
    // With passengers on board it counts as left, not as cancelled.
    const two = await trip(7), y = await sell(two, '7722222');
    await q('UPDATE speed_passengers SET boarded_at = now() WHERE booking_id = $1', [y.id]);
    await putAt(two, -3); await open(two);
    await q("UPDATE speed_trips SET late_asked = now() - interval '25 hours' WHERE id = $1", [two]);
    assert.deepEqual([(await open(two)).trip.status, (await row(y)).status], ['done', 'booked']);
    // A new time: the ticket goes along, and they board again.
    const three = await trip(7.5), z = await sell(three, '7722222');
    await q('UPDATE speed_passengers SET boarded_at = now() WHERE booking_id = $1', [z.id]);
    await putAt(three, -3); await open(three);
    await ok('PUT', `${s}/trips/${three}/time`, O.token, at(20));
    assert.deepEqual([(await see(z, Riza)).may.fault, (await see(z, Riza)).may.pct, (await q('SELECT late_asked, late_told FROM speed_trips WHERE id = $1', [three]))[0].late_asked], ['moved', 100, null]);
  });
  await t.test('an agent\u2019s ticket: only the agent, and the money goes on their account', async () => {
    const A = '7744444', agent = await customer(A), id = await trip(44), to = await trip(57), dear = await trip(58, 'route-dear1');
    await ok('PUT', '/api/agent/me', agent, { business: 'Sunny', bank: { name: 'Sam', number: '7730000111222', usd: '7730000333444' } });
    await ok('PUT', `/api/agents/${O.boatId}/${A}`, O.token, { commOn: true, kind: 'pct', comm: 10, commUsd: 10, seats: 6, pay: 'later', limit: 100000, limitUsd: 10000 });
    const book = async (n, more) => { const r = await ok('POST', `/api/agent/trips/${id}/bookings`, agent, { id: `agent-sold-${n}`, from: 0, to: 1, name: 'John', mobile: '+44 7700 900123', people: [{ seat: String(n), name: 'John', visitor: true }], ...more }); return { id: `agent-sold-${n}`, code: r.code }; };
    const x = await book(1), P = T + x.code;
    if(!(await row(x)).paid_at) await q('UPDATE speed_bookings SET paid_at = now(), on_account = true, keep_until = NULL WHERE id = $1', [x.id]);
    for(const token of [undefined, Sana]) assert.equal((await call('POST', P + '/refund', token, { ...bank, pct: 100 })).status, 401);
    assert.equal((await see(x, Sana)).may, undefined);
    assert.equal((await call('POST', P + '/move', agent, { tripId: dear, seats: ['1'] })).status, 409);
    await ok('POST', P + '/move', agent, { tripId: to, seats: ['1'] });
    const seen = await see(x, agent);
    assert.deepEqual([seen.may.pct, seen.may.refundUsd], [100, 18]);
    await ok('POST', P + '/refund', agent, { pct: 100 });
    const b = await row(x);
    assert.deepEqual([b.status, Number(b.refund_usd), b.refund_to], ['cancelled', 18, null]);
    assert.deepEqual([Number((await ok('GET', `/api/agents/${O.boatId}/${A}`, O.token)).sums.owedUsd), (await ok('GET', s, O.token)).refunds.some(r => r.id === x.id)], [0, false]);
  });
  await t.test('the owner switches off parts of Staff', async () => {
    const st = `/api/staff/${O.boatId}`, all = { all: true, crew: true, roster: true, days: true, leave: true, pay: true, papers: true };
    assert.equal((await ok('GET', st + '/parts', O.token)).parts.pay, false); // a new company starts without salaries
    await ok('PUT', st + '/parts', O.token, { pay: true });
    const parts = async token => (await ok('GET', `/api/data/${O.boatId}/settings`, token)).value.staffParts;
    assert.deepEqual([await parts(O.token), await parts(staff), (await ok('GET', st + '/parts', O.token)).parts], [all, all, all]);
    assert.deepEqual([(await call('PUT', st + '/parts', manager, { pay: false })).status, (await call('PUT', st + '/parts', O.token, {})).status, (await call('PUT', st + '/parts', O.token, { pay: 'no' })).status, (await call('PUT', st + '/parts', O.token, { other: false })).status], [403, 400, 400, 400]);
    const person = (await ok('GET', st, O.token)).people.find(p => p.name === 'Bee'), day = at(48).day;
    await ok('PUT', `${st}/people/${person.id}/days/${at(0).day}`, O.token, { status: 'sick', overtime: 0, holiday: 0 });
    await ok('POST', `${st}/leave`, O.token, { id: 'leave-number-1', personId: person.id, kind: 'annual', from: day, to: day });
    await ok('POST', `${st}/people/${person.id}/papers`, O.token, { id: 'paper-number-1', type: 'id', ends: at(9000).day });
    const see2 = async () => { const d = await ok('GET', st, O.token), p = d.people.find(x => x.id === person.id); return [p.now, d.leave.length, p.papers.length, !!p.leaveLeft]; };
    assert.deepEqual(await see2(), ['sick', 1, 1, true]);
    assert.deepEqual((await ok('PUT', st + '/parts', O.token, { days: false, leave: false })).parts, { ...all, days: false, leave: false });
    assert.deepEqual(await see2(), ['', 0, 1, false]);
    assert.equal((await call('POST', `${st}/leave`, staff, { id: 'leave-number-2', kind: 'annual', from: day, to: day })).status, 409);
    const me = await ok('GET', `${st}/me?month=${at(0).day.slice(0, 7)}`, staff);
    assert.deepEqual([me.leave, me.days, me.leaveLeft, me.person.worksFrom], [[], [], undefined, '']);
    // The leave days of the company are kept beside it, and the other way round.
    await ok('PUT', st + '/parts', O.token, { days: true, leave: true, all: false });
    assert.deepEqual([await see2(), await parts(staff)], [['', 0, 0, false], { ...all, all: false }]);
    // Trips go on without staff, and those who sign in still can.
    const id = await trip(20), x = await sell(id, '7711111');
    assert.deepEqual([(await see(x, Sana)).ticket.paid, (await call('GET', s, staff)).status], [true, 200]);
    await ok('PUT', st + '/parts', O.token, { all: true });
    assert.deepEqual(await see2(), ['sick', 1, 1, true]);
  });
  await t.test('a refund charge: when the customer cancels, never when the boat does', async () => {
    for(const bad of [{ charge: -1 }, { charge: 1.234 }, { chargeUsd: 'x' }]) assert.equal((await call('PUT', `${s}/rules`, O.token, { ...rules.TICKET_RULES, ...bad })).status, 400);
    const before = await sell(await trip(46.5), '7711111');
    await ok('PUT', `${s}/rules`, O.token, { ...rules.TICKET_RULES, charge: 20, chargeUsd: 5 });
    const id = await trip(47), x = await sell(id, '7711111', ['1', '2']), y = await sell(id, '7722222', ['3']), late = await sell(await trip(11), '7711111'), usd = await sell(id, '+4915112345678', ['6'], { visitor: true });
    assert.deepEqual([(await see(before, Sana)).may.refund, (await see(x, Sana)).may.refund, (await see(late, Sana)).may.refund, (await see(usd)).may.refundUsd], [100, 160, 30, 15]); // the rules they booked with; twice; half less the charge
    assert.deepEqual((await open(id)).bookings.find(b => b.id === x.id).ruleBack, { mvr: 160, usd: 0 });
    await ok('POST', `${T}${x.code}/refund`, Sana, { ...bank, pct: 100 });
    assert.equal(Number((await row(x)).refund), 160);
    // The boat cancels: all of it, also for a trip that never went.
    await ok('POST', `${s}/trips/${id}/cancel`, O.token, {});
    assert.deepEqual([(await see(y, Riza)).may.refund, (await see(usd)).may.refundUsd, Number((await row(x)).refund)], [100, 20, 160]);
    const gone = await trip(6), z = await sell(gone, '7711111');
    await putAt(gone, -2); await ok('GET', s, manager);
    await q("UPDATE speed_trips SET late_asked = now() - interval '25 hours' WHERE id = $1", [gone]); await ok('GET', s, manager);
    assert.deepEqual([(await open(gone)).trip.missed, (await see(z, Sana)).may.refund], [true, 100]);
    // Another time: all of it too.
    const moved = await trip(48), w = await sell(moved, '7711111');
    await ok('PUT', `${s}/trips/${moved}/time`, O.token, at(49));
    assert.equal((await see(w, Sana)).may.refund, 100);
    await ok('PUT', `${s}/rules`, O.token, rules.TICKET_RULES);
  });

  await t.test('nothing went wrong on the server', () => assert.equal(err, ''));
});
