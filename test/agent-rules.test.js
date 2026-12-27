const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../agent-rules');

test('guesthouses start without commission, agencies with one', () => {
  const g = r.cleanAgent({}).data;
  assert.deepEqual([g.type, g.commOn, g.boats, g.pay, g.seats], ['guesthouse', false, null, 'first', 10]);
  assert.match(r.cleanAgent({ type: 'agency' }).error, /commission/);
  assert.equal(r.cleanAgent({ type: 'agency', comm: 5 }).data.commOn, true);
  assert.equal(r.cleanAgent({ type: 'agency', commOn: false }).data.commOn, false);
});
test('an agent sells for the whole fleet or for boats of the company', () => {
  assert.deepEqual(r.cleanAgent({ boats: ['a', 'a'] }, ['a', 'b']).data.boats, ['a']);
  for(const boats of [[], ['c'], 'a']) assert.ok(r.cleanAgent({ boats }, ['a', 'b']).error);
});
test('commission is off, a percentage or an amount, never more than the price', () => {
  const people = [{ fare: 25, usd: true }, { fare: 100, usd: false }];
  assert.deepEqual(r.commission({ commOn: false, kind: 'pct', comm: 10, commUsd: 10 }, people), { mvr: 0, usd: 0 });
  assert.deepEqual(r.commission({ commOn: true, kind: 'pct', comm: 10, commUsd: 10 }, people), { mvr: 10, usd: 2.5 });
  assert.deepEqual(r.commission({ commOn: true, kind: 'seat', comm: 20, commUsd: 50 }, people), { mvr: 20, usd: 25 });
});
test('a payment closes the oldest tickets first', () => {
  const rows = [{ id: 3, due: 0, dueUsd: 20 }, { id: 2, due: 0, dueUsd: 30 }, { id: 1, due: 50, dueUsd: 40 }];
  assert.deepEqual(r.openTickets(rows, { owed: 0, owedUsd: 35 }).map(x => [x.id, x.openUsd]), [[3, 20], [2, 15]]);
  assert.deepEqual(r.openTickets(rows, { owed: -5, owedUsd: 0 }), []);
});
test('an account needs a name and a number', () => {
  assert.deepEqual(r.cleanBank({ name: 'Sam', number: '7730-0001 1122' }).data, { name: 'Sam', number: '773000011122', usd: '' });
  for(const bad of [{}, { name: 'Sam' }, { number: '77300001112' }, { name: 'Sam', number: '12345' }]) assert.ok(r.cleanBank(bad).error);
});
