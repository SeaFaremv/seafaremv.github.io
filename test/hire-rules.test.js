const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../hire-rules');

const rate = r.cleanRate({ from: 'Male', to: 'Maafushi', local: '3000', localBack: '5000', usd: '300', usdBack: '450', wait: '3', hour: '400', hourUsd: '40', mins: '45' }).data;
const now = Date.parse('2027-03-01T08:00:00+05:00');
const ask = more => ({ from: 'Male', to: 'Maafushi', day: '2027-03-10', leaves: '09:00', guests: 12, who: 'local', back: false, wait: 0, ...more });

test('the price of a hire comes from the rates of the boat', () => {
  assert.deepEqual(r.priceOf(rate, ask()), { price: 3000, usd: false });
  assert.deepEqual(r.priceOf(rate, ask({ who: 'tourist' })), { price: 300, usd: true });
  assert.deepEqual(r.priceOf(rate, ask({ who: 'both' })), { price: 300, usd: true }, 'locals and tourists together pay as tourists');
  assert.deepEqual(r.priceOf(rate, ask({ back: true, wait: 3 })), { price: 5000, usd: false });
  assert.deepEqual(r.priceOf(rate, ask({ back: true, wait: 5 })), { price: 5800, usd: false }, 'two hours more');
  assert.equal(r.priceOf({ ...rate, hour: null }, ask({ back: true, wait: 5 })), null, 'no price for an hour more: the boat says it');
  assert.equal(r.priceOf({ ...rate, usd: null }, ask({ who: 'tourist' })), null);
  assert.equal(r.priceOf(null, ask()), null);
});
test('a rate counts both ways unless the owner says no', () => {
  assert.equal(r.rateFor([rate], 'Maafushi', 'Male'), rate);
  assert.equal(r.rateFor([{ ...rate, both: false }], 'Maafushi', 'Male'), null);
  assert.equal(r.rateFor([rate], 'Male', 'Thulusdhoo'), null);
});
test('a rate needs two islands and a price', () => {
  assert.match(r.cleanRate({ from: 'Male', to: 'Male', local: 10 }).error, /different/);
  assert.match(r.cleanRate({ from: 'Male', to: 'Maafushi' }).error, /at least one price/);
  assert.match(r.cleanRate({ from: 'Male', to: 'Maafushi', local: '-5' }).error, /numbers/);
  assert.match(r.cleanRate({ from: 'Male', to: 'Maalhos', local: 10 }).error, /more than one Maalhos/);
});
test('what a customer may ask for', () => {
  assert.deepEqual(r.cleanAsk(ask(), now).data, ask());
  assert.equal(r.cleanAsk(ask({ back: true, wait: '4' }), now).data.wait, 4);
  for(const bad of [{ day: '2027-02-28' }, { day: '2029-01-01' }, { leaves: '25:00' }, { guests: 0 }, { guests: 999 }, { who: 'x' }, { to: '' }, { back: true, wait: 90 }]) assert.ok(r.cleanAsk(ask(bad), now).error, JSON.stringify(bad));
  assert.equal(r.cleanWho({ name: 'Ali', mobile: '+960 777 1234' }).data.mobile, '7771234');
  assert.ok(r.cleanWho({ name: 'Ali', mobile: '12' }).error);
  assert.ok(r.cleanWho({ name: '', mobile: '7771234' }).error);
});
test('how long the boat is away', () => {
  const [a, b] = r.spanOf(ask({ back: true, wait: 3 }), 45);
  assert.equal(b - a, (90 + 180) * 60000);
  assert.deepEqual(r.stopsOf(ask({ back: true })), ['Male', 'Maafushi', 'Male']);
  assert.equal(r.answerBy(ask({ day: '2027-03-01', leaves: '15:00' }), now), new Date('2027-03-01T15:00:00+05:00').toISOString(), 'never after it leaves');
});
test('the deposit first, then the rest, and what goes back', () => {
  const trip = { day: '2027-03-10', leaves: '09:00' }, early = now, late = Date.parse('2027-03-09T09:00:00+05:00');
  const b = { total: 5000, commission: 500, deposit: r.depositOf(4500, 50), total_usd: 0, commission_usd: 0, deposit_usd: 0 };
  assert.deepEqual(r.dueNow(b), { mvr: 2250, usd: 0 });
  const got = { ...b, got_at: 'x' }, all = { ...got, paid_at: 'x' };
  assert.deepEqual(r.dueNow(got), { mvr: 2250, usd: 0 });
  assert.deepEqual(r.dueNow(all), { mvr: 0, usd: 0 });
  assert.deepEqual(r.backNow(got, trip, 50, 48, early), { early: true, mvr: 2250, usd: 0 });
  assert.deepEqual(r.backNow(got, trip, 50, 48, late), { early: false, mvr: 0, usd: 0 }, 'the deposit stays');
  assert.deepEqual(r.backNow(all, trip, 50, 48, late), { early: false, mvr: 2250, usd: 0 }, 'the rest goes back');
  const whole = { ...b, deposit: r.depositOf(4500, 100), paid_at: 'x' };
  assert.deepEqual(r.dueNow({ ...whole, paid_at: null }), { mvr: 4500, usd: 0 });
  assert.deepEqual(r.backNow(whole, trip, 100, 48, late), { early: false, mvr: 0, usd: 0 });
});
test('the share of an agent', () => {
  assert.deepEqual(r.shareOf({ commOn: true, kind: 'pct', comm: 10, commUsd: 5 }, 300, true, 8), { mvr: 0, usd: 15 });
  assert.deepEqual(r.shareOf({ commOn: true, kind: 'seat', comm: 20, commUsd: 2 }, 3000, false, 8), { mvr: 160, usd: 0 });
  assert.deepEqual(r.shareOf({ commOn: false, kind: 'pct', comm: 10, commUsd: 5 }, 300, true, 8), { mvr: 0, usd: 0 });
});
test('the settings', () => {
  assert.deepEqual(r.settings(null), { on: false, deposit: 50, free: 48, booked: 'hide', empty: 'ask', hired: 'hide', gap: 0, back: true });
  assert.ok(r.cleanSettings({ on: true, deposit: 10, free: 48 }).error);
  assert.deepEqual(r.cleanSettings({ on: true, deposit: 30, free: 72 }).data, { on: true, deposit: 30, free: 72, booked: 'hide', empty: 'ask', hired: 'hide', gap: 0, back: true });
  assert.equal(r.cleanSettings({ on: true, deposit: 30, free: 72, empty: 'go', gap: 60, back: false }).data.empty, 'go');
  for(const bad of [{ empty: 'x' }, { booked: 'go' }, { hired: 'go' }, { gap: 45 }, { back: 'no' }]) assert.ok(r.cleanSettings({ on: true, deposit: 30, free: 72, ...bad }).error);
});
