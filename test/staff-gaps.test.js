const test = require('node:test'), assert = require('node:assert');
const createStaffGaps = require('../staff-gaps'), { stageOf, nextAt, gapsOf } = createStaffGaps;

const { spansOf, elsewhereAt } = require('../crew-elsewhere');

const bakku = { id: 'b', name: 'Bakku', job: 'captain' }, salman = { id: 's', name: 'Salman', job: 'crew' }, ali = { id: 'a', name: 'Ali', job: 'crew' };
const two = { boatId: 'two', boatName: 'Two', leaves: '23:59', from: '2027-01-01', to: '2027-01-01' };
const list = (people, gone = []) => Object.assign([...people], { gone: gone.map(p => ({ ...p, on: two })) });
const trip = over => ({ id: 't1', organization_id: 'o', boat_id: 'one', boat_name: 'One', day: '2027-01-01', leaves: '10:00', status: 'open', crew: null, stops: ['Male', 'Maalhos'], ...over });

test('a trip needs somebody else when one of its people is with another boat', () => {
  const gaps = (t, ...x) => gapsOf(t, list(...x)).map(g => g.lacks || g.person.id);
  assert.deepEqual(gaps(trip(), [bakku], [salman]), ['s']);
  assert.deepEqual(gaps(trip(), [salman], [bakku]), ['b']);
  assert.deepEqual(gaps(trip(), [bakku, salman]), []);
  assert.deepEqual(gaps(trip({ crew: { add: ['a'], off: [] } }), [bakku, ali], [salman]), []); // somebody else was put on
  assert.deepEqual(gaps(trip({ crew: { add: [], off: ['s'] } }), [bakku]), ['No crew assigned']);
  assert.deepEqual(gaps(trip({ crew: { add: [], off: ['b'] } }), [salman]), ['No captain assigned']);
  assert.deepEqual(gaps(trip(), [salman]), []); // it always goes like this
});
test('with another boat until they are back where their own boat leaves from', () => {
  const p = { id: 's', boatId: 'one' }, row = (day, leaves, stops, more) => ({ boat_id: 'two', boat_name: 'Two', kind: 'cargo', status: 'open', day, leaves, stops, crew: { add: ['s'], off: [], at: { s: 1000 } }, ...more });
  const out = row('2027-01-01', '23:59', ['Male', 'Feridhoo', 'Maalhos']), back = row('2027-01-04', '23:59', ['Maalhos', "Male'"]), ms = (day, time) => Date.parse(`${day}T${time}:00+05:00`);
  const own = ['01', '02', '03', '04', '05', '06'].flatMap(d => [['10:00', ['Male', 'Maalhos']], ['16:00', ['Maalhos', 'Male']]].map(([leaves, stops]) => ({ boat_id: 'one', day: `2027-01-${d}`, leaves, stops })));
  const missed = (rows, now = 0, who = p, mine = own) => { const spans = spansOf(who, rows, mine, now); return mine.filter(t => elsewhereAt(spans, t)).map(t => `${t.day.slice(8)} ${t.leaves.slice(0, 2)}`).join(', '); };
  const between = '01 10, 01 16, 02 10, 02 16, 03 10, 03 16, 04 10, 04 16';
  assert.equal(missed([out, back]), between); // in Male in the morning: on the next trip from there
  assert.equal(missed([out, { ...back, leaves: '06:00' }]), between); // there at 14:00, and the 16:00 leaves from Maalhos
  assert.equal(missed([out, { ...back, leaves: '01:00' }]), between.slice(0, -14)); // there at 09:00, the same day
  assert.equal(missed([out]), '01 10, 01 16, 02 10'); // one way: from Maalhos again
  assert.equal(missed([out, back], 0, { id: 's', boatId: 'two' }), ''); // this is their own boat now
  // Marked as arrived, or still at sea when it should have been there.
  const sea = { ...back, status: 'sea' };
  assert.equal(missed([out, sea], ms('2027-01-05', '09:20')), between);
  assert.equal(missed([out, sea], ms('2027-01-05', '09:31')), between + ', 05 10, 05 16');
  assert.equal(missed([out, { ...back, status: 'done', ended: '2027-01-05T11:00:00+05:00' }], ms('2027-01-07', '09:31')), between + ', 05 10, 05 16');
  assert.equal(missed([out, { ...back, leaves: '06:00', status: 'done', ended: '2027-01-04T09:00:00+05:00' }]), between.slice(0, -14));
  // The trip that had left before they were put on the other boat stays theirs.
  assert.equal(missed([{ ...out, crew: { add: ['s'], off: [], at: { s: ms('2027-01-01', '12:00') } } }]), '01 16, 02 10');
});
test('at once, 30 minutes before and 15 minutes before', () => {
  const at = time => Date.parse(`2027-01-01T${time}:00+05:00`), t = trip();
  assert.deepEqual(['08:00', '09:29', '09:30', '09:44', '09:45', '09:59', '10:00', '11:00'].map(x => stageOf(t, at(x))), ['now', 'now', '30', '30', '15', '15', null, null]);
  assert.deepEqual([nextAt(t, at('08:00')), nextAt(t, at('09:30')), nextAt(t, at('09:45'))], [at('09:30'), at('09:45'), null]);
  assert.deepEqual([stageOf(trip({ leaves: '' }), at('08:00')), nextAt(trip({ leaves: '' }), at('08:00'))], ['now', null]);
});
test('each is sent once by the timer, and stops when somebody was put on', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2027-01-01T08:00:00+05:00') });
  let trips = [trip()], aboard = list([bakku], [salman]);
  const told = new Map(), settle = async () => { for(let i = 0; i < 40; i++) await Promise.resolve(); };
  const gaps = createStaffGaps({ sql: async () => trips, onTrip: async () => trips.map(() => aboard),
    notify: { leadsOf: async (org, boat, office) => [org, boat, office], send: async (who, m) => { if(!told.has(m.ref)) told.set(m.ref, { who, ...m }); } } });
  await gaps.run();
  assert.deepEqual([...told.values()].map(x => [x.who, x.title, x.body, x.url]), [[['o', 'one', false], 'Assign staff: One', 'Salman (crew) is on Two on Fri 1 Jan. 1 trip needs somebody else: Male to Maalhos, Fri 1 Jan, 10:00.', '/fleet/#go/one/t1']]);
  const wait = async minutes => { for(let i = 0; i < minutes * 12; i++){ t.mock.timers.tick(5000); await settle(); } return [...told.values()].map(x => x.title); };
  assert.equal((await wait(89)).length, 1);
  assert.deepEqual((await wait(2)).slice(1), ['One leaves in 30 minutes: assign staff']);
  assert.deepEqual((await wait(15)).slice(2), ['One leaves in 15 minutes: assign staff']);
  assert.equal((await wait(60)).length, 3);
  told.clear();
  // The next day's trip is put right in time.
  trips = [trip({ id: 't3', day: '2027-01-02' })];
  await gaps.run(); assert.equal(told.size, 1);
  trips = [trip({ id: 't3', day: '2027-01-02', crew: { add: ['a'], off: [] } })]; aboard = list([bakku, ali], [salman]);
  assert.equal((await wait(24 * 60)).length, 1);
});
test('one message for all trips missed, and one for each trip that is about to leave', async () => {
  const away = { ...two, to: '2027-01-04', next: { day: '2027-01-05', leaves: '10:00' } }, days = ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'], told = [];
  const trips = days.flatMap(day => ['10:00', '16:00'].map(leaves => trip({ id: day + leaves, day, leaves })));
  let now = '2026-12-30T08:00:00+05:00';
  const gaps = createStaffGaps({ clock: () => Date.parse(now), sql: async () => trips, onTrip: async () => trips.map(() => Object.assign([], { gone: [bakku, salman].map(p => ({ ...p, on: away })) })),
    notify: { leadsOf: async () => ['o'], send: async (who, m) => { if(!told.some(x => x.ref === m.ref)) told.push(m); } } });
  await gaps.run();
  assert.deepEqual(told.map(x => x.body), ['Bakku (captain)', 'Salman (crew)'].map(who => `${who} is on Two from Fri 1 Jan to Mon 4 Jan, then back on One for Tue 5 Jan, 10:00. 8 trips need somebody else, the first: Male to Maalhos, Fri 1 Jan, 10:00.`));
  now = '2027-01-01T09:35:00+05:00'; await gaps.run(); await gaps.run();
  assert.deepEqual(told.slice(2).map(x => [x.title, x.body]), [['One leaves in 25 minutes: assign staff', 'Bakku (captain) is on Two. Salman (crew) is on Two. Male to Maalhos, Fri 1 Jan, 10:00.']]);
});
