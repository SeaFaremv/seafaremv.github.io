const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../way-rules');
const { cleanRoute, direction } = require('../booking-rules');

const stops = ['Male', 'Feridhoo', 'Himandhoo', 'Maalhos (Alifu Alifu)'], back = [...stops].reverse(), timed = { stops, mins: [75, 20, 25], stay: 10 };
const way = w.travel([timed], []), at = (day, leaves, run, id = leaves) => w.tripItem({ id, day, leaves, run });
const hire = (from, mins, start, end) => ({ id: 'hire', from, until: from + mins * 60000, start, end, hired: true });
const D = '2027-03-01', nine = at(D, '09:00', timed).from;

test('how long a route takes', () => {
  assert.equal(w.takes(timed), 75 + 20 + 25 + 2 * 10);
  assert.equal(w.takes({ stops }), 180, 'an hour for each part when nothing was entered');
  assert.equal(way.empty('Maalhos (Alifu Alifu)', 'Male'), 120, 'back without stopping');
  assert.equal(way.empty('Male', 'Male'), 0);
  assert.equal(way.empty('Male', 'Gan'), 60);
  assert.equal(w.travel([], [{ from: 'Male', to: 'Maalhos (Alifu Alifu)', mins: 90 }]).hire('Maalhos (Alifu Alifu)', 'Male'), 90);
});
test('a boat that ends on another island has to come back first', () => {
  const out = hire(nine, 120, 'Male', 'Maalhos (Alifu Alifu)'), ten = at(D, '10:00', timed), noon = at(D, '12:00', timed), four = at(D, '16:00', { ...timed, stops: back });
  assert.equal(w.clockOf(w.clash(out, ten, way).ready), '13:00');
  assert.ok(w.clash(noon, out, way), 'the order they are given in does not matter');
  assert.equal(w.clash(out, four, way), null, 'from the island where it is, it can go');
  assert.equal(w.clockOf(w.clash(out, four, way, 400).ready), '17:40');
});
test('two trips of the plan only count when both have times', () => {
  const a = at(D, '09:00', timed), b = at(D, '10:00', timed);
  assert.ok(w.clash(a, b, way));
  assert.equal(w.clash(a, at(D, '10:00', { stops }), way), null);
});
test('the first time a trip can still go', () => {
  const out = hire(nine, 120, 'Male', 'Maalhos (Alifu Alifu)'), ten = at(D, '10:00', timed), four = at(D, '16:00', { ...timed, stops: back });
  assert.equal(w.newTime(ten, [out, four], way, 0), '13:00');
  assert.equal(w.newTime(ten, [out, at(D, '14:00', { ...timed, stops: back })], way, 0), '16:30', 'after the trip it would be in the way of');
  assert.equal(w.newTime(at(D, '22:00', timed), [hire(nine + 12 * 3600000, 120, 'Male', 'Maalhos (Alifu Alifu)')], way, 0), null, 'not on another day');
});
test('the minutes of a route', () => {
  const route = more => cleanRoute({ stops: ['Male', 'Gulhi', 'Maafushi'], fares: { '0-1': { local: 1 }, '1-2': { local: 1 }, '0-2': { local: 1 } }, ...more });
  assert.equal(route({}).data.mins, undefined);
  assert.equal(route({ mins: ['', ''], stay: '5' }).data.mins, undefined);
  const { data } = route({ mins: ['30', '15'], stay: '5' });
  assert.deepEqual([data.mins, data.stay], [[30, 15], 5]);
  assert.deepEqual([direction(data, true).mins, direction(data, true).stay], [[15, 30], 5]);
  for(const bad of [{ mins: ['30', ''] }, { mins: ['30'] }, { mins: ['30', '900'] }, { mins: ['x', '1'] }, { mins: [30, 15], stay: 500 }]) assert.ok(route(bad).error);
});
