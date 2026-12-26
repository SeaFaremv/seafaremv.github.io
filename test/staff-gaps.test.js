const test = require('node:test'), assert = require('node:assert');
const createStaffGaps = require('../staff-gaps'), { stageOf, nextAt, gapsOf } = createStaffGaps;

const bakku = { id: 'b', name: 'Bakku', job: 'captain' }, salman = { id: 's', name: 'Salman', job: 'crew' }, ali = { id: 'a', name: 'Ali', job: 'crew' };
const none = { add: [], off: [] }, on = (p, standIn = false) => ({ ...p, standIn });
const trip = over => ({ id: 't1', organization_id: 'o', boat_id: 'one', boat_name: 'One', day: '2027-01-01', leaves: '10:00', status: 'open', crew: null, stops: ['Male', 'Maalhos'], aboard: [on(bakku), on(salman)], ...over });
const other = over => trip({ id: 't2', boat_id: 'two', boat_name: 'Two', leaves: '23:59', crew: { add: ['s'], off: [] }, aboard: [on(salman, true)], ...over });

test('a trip needs somebody else when one of its people sails another boat that day', () => {
  assert.deepEqual(gapsOf([trip(), other()]).map(g => [g.trip.id, g.person.id, g.on.id]), [['t1', 's', 't2']]);
  assert.deepEqual(gapsOf([trip(), other({ crew: null, aboard: [] })]), []);
  assert.deepEqual(gapsOf([trip({ status: 'sea' }), other()]), []);
  assert.deepEqual(gapsOf([trip({ crew: { add: [], off: ['s'] }, aboard: [on(bakku), on(ali)] }), other()]), []); // somebody else was put on
  assert.equal(gapsOf([trip({ crew: { add: [], off: ['s'] }, aboard: [on(bakku)] })])[0].lacks, 'No crew assigned');
  assert.equal(gapsOf([trip({ crew: { add: [], off: ['b'] }, aboard: [on(salman)] })])[0].lacks, 'No captain assigned');
  assert.deepEqual(gapsOf([trip({ aboard: [on(salman)] })]), []); // it always goes like this
});
test('at once, 30 minutes before and 15 minutes before', () => {
  const at = time => Date.parse(`2027-01-01T${time}:00+05:00`), t = trip();
  assert.deepEqual(['08:00', '09:29', '09:30', '09:44', '09:45', '09:59', '10:00', '11:00'].map(x => stageOf(t, at(x))), ['now', 'now', '30', '30', '15', '15', null, null]);
  assert.deepEqual([nextAt(t, at('08:00')), nextAt(t, at('09:30')), nextAt(t, at('09:45'))], [at('09:30'), at('09:45'), null]);
  assert.deepEqual([stageOf(trip({ leaves: '' }), at('08:00')), nextAt(trip({ leaves: '' }), at('08:00'))], ['now', null]);
});
test('each is sent once by the timer, and stops when somebody was put on', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2027-01-01T08:00:00+05:00') });
  let trips = [trip(), other()];
  const told = new Map(), settle = async () => { for(let i = 0; i < 40; i++) await Promise.resolve(); };
  const gaps = createStaffGaps({ sql: async () => trips.map(({ aboard, ...x }) => x), onTrip: async () => trips.map(x => x.aboard),
    notify: { leadsOf: async (org, boat, office) => [org, boat, office], send: async (who, m) => { if(!told.has(m.ref)) told.set(m.ref, { who, ...m }); } } });
  await gaps.run();
  assert.deepEqual([...told.values()].map(x => [x.who, x.title, x.body, x.url]), [[['o', 'one', false], 'Assign staff: One', 'Salman (crew) is on Two 23:59 that day. Male to Maalhos, Fri 1 Jan, 10:00. Assign somebody else at least 30 minutes before it leaves.', '/fleet/#go/one/t1']]);
  const wait = async minutes => { for(let i = 0; i < minutes * 12; i++){ t.mock.timers.tick(5000); await settle(); } return [...told.values()].map(x => x.title); };
  assert.equal((await wait(89)).length, 1);
  assert.deepEqual((await wait(2)).slice(1), ['One leaves in 30 minutes: assign staff']);
  assert.deepEqual((await wait(15)).slice(2), ['One leaves in 15 minutes: assign staff']);
  assert.equal((await wait(60)).length, 3);
  // The next day's trip is put right in time.
  trips = [trip({ id: 't3', day: '2027-01-02' }), other({ id: 't4', day: '2027-01-02' })];
  await gaps.run(); assert.equal(told.size, 4);
  trips = [trip({ id: 't3', day: '2027-01-02', crew: { add: [], off: ['s'] }, aboard: [on(bakku), on(ali)] }), trips[1]];
  assert.equal((await wait(24 * 60)).length, 4);
});
