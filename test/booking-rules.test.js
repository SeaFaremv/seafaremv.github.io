const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../booking-rules');

const seats = { port: { rows: 3, cols: 2 }, star: { rows: 2, cols: 2 }, off: ['p-0-1'] };
const route = { stops: ['Malé', 'Maafushi', 'Gulhi'], fares: { '0-1': { local: 100, usd: 20 }, '1-2': { local: 50, usd: 8 }, '0-2': { local: 130, usd: 25 } }, childPct: 50, parcel: 40 };

test('seats are numbered from the front, left to right, without the removed ones', () => {
  assert.deepEqual(r.seatList(seats).map(s => s.n + s.key), ['1p-0-0', '2s-0-0', '3s-0-1', '4p-1-0', '5p-1-1', '6s-1-0', '7s-1-1', '8p-2-0', '9p-2-1']);
  assert.deepEqual(r.seatList(null), []);
});
test('a layout must fit the boat', () => {
  assert.equal(r.cleanSeats(seats, 9).error, undefined);
  assert.ok(r.cleanSeats(seats, 8).error);
  assert.ok(r.cleanSeats(seats, 0).error);
  assert.ok(r.cleanSeats({ port: { rows: 16, cols: 1 }, star: { rows: 1, cols: 0 } }, 90).error);
  assert.ok(r.cleanSeats({ port: { rows: 1, cols: 0 }, star: { rows: 1, cols: 0 } }, 90).error);
  assert.deepEqual(r.cleanSeats({ ...seats, off: ['p-0-1', 'p-9-9', 'x', 4, 'p-0-1'] }, 20).data.off, ['p-0-1']);
});
test('routes need a price for every pair, and turn round with the same prices', () => {
  assert.ok(r.cleanRoute({ stops: ['A'] }).error);
  assert.ok(r.cleanRoute({ stops: ['Male', 'Malé'], fares: { '0-1': { local: 1 } } }).error);
  assert.ok(r.cleanRoute({ ...route, fares: { '0-1': { local: 1 } } }).error);
  assert.equal(r.cleanRoute({ stops: ['A', 'B'], fares: { '0-1': { local: 10 } } }).data.fares['0-1'].usd, null);
  const back = r.direction(route, true);
  assert.deepEqual([back.stops[0], back.fares['0-1'].local, back.fares['1-2'].local, back.fares['0-2'].local], ['Gulhi', 50, 100, 130]);
});
test('a booking has a name, a number and a free seat for everyone', () => {
  const free = new Set(['1', '2']), ok = { from: 0, to: 2, name: 'Ali', mobile: '7771234', people: [{ name: 'Ali', seat: '1' }, { name: 'Kid', seat: '2', visitor: true, child: true }] };
  const { total, totalUsd } = r.cleanBooking(ok, route, free, true).data;
  assert.deepEqual([total, totalUsd], [130, 12.5]); // MVR and USD, never added together
  // An old MVR visitor price is never read as dollars.
  const old = { ...route, fares: { ...route.fares, '0-2': { local: 130, visitor: 250 } } };
  assert.match(r.cleanBooking(ok, old, free, true).error, /tourist price/);
  for(const bad of [{ from: 2, to: 0 }, { from: 0, to: 3 }, { mobile: '12' }, { name: '' }, { people: [] }, { people: [{ name: 'A', seat: '1' }, { name: 'B', seat: '1' }] }, { people: [{ name: '', seat: '1' }] }]) assert.ok(r.cleanBooking({ ...ok, ...bad }, route, free, true).error, JSON.stringify(bad));
  assert.equal(r.cleanBooking({ ...ok, people: [{ name: 'A', seat: '7' }] }, route, free, true).taken, true);
  assert.match(r.cleanBooking(ok, route, free, true, ok.people.length - 1).error, /too many/);
  assert.equal(r.cleanBooking({ ...ok, mobile: '+44 7700 900123' }, route, free, true).error, undefined);
});
test('children and infants have their own prices, and the owner sets the ages', () => {
  const f = (local, usd, child, infant) => ({ local, usd, child, infant });
  const given = { stops: ['A', 'B'], ages: { infant: '2', child: '12' }, fares: { '0-1': f('100', '20', { local: '60', usd: '' }, { local: '', usd: '5' }) } }, { data } = r.cleanRoute(given);
  assert.deepEqual([data.ages, data.fares['0-1']], [{ infant: 2, child: 12 }, { local: 100, usd: 20, child: { local: 60, usd: null }, infant: { local: null, usd: 5 } }]);
  const back = r.direction(data, true), price = p => r.fare(back, 0, 1, p);
  assert.deepEqual(back.ages, data.ages);
  assert.deepEqual([price({}), price({ child: true }), price({ infant: true }), price({ visitor: true, child: true }), price({ visitor: true, infant: true })], [100, 60, 0, 20, 5]);
  const zero = r.cleanRoute({ ...given, fares: { '0-1': f(100, '', { local: 0, usd: 9 }, {}) } }).data;
  assert.equal(r.fare(zero, 0, 1, { child: true }), 0); // zero is a price, empty is not
  assert.equal(zero.fares['0-1'].child.usd, null); // no tourist tickets at all
  // Turned off: not sold, but the age and prices are kept.
  const some = off => r.cleanRoute({ ...given, off }).data, no = some(['child', 'infant', 'x']);
  assert.deepEqual([no.off, no.ages, no.fares['0-1'].child, r.direction(no, true).off], [['child', 'infant'], data.ages, data.fares['0-1'].child, ['child', 'infant']]);
  assert.deepEqual(r.cleanRoute({ ...given, off: ['infant'], ages: { infant: '', child: 1 } }).data.ages, { infant: 2, child: 1 });
  assert.ok(r.cleanRoute({ ...given, off: ['infant'], ages: { infant: 2, child: '' } }).error);
  for(const ages of [{}, null, { infant: 2, child: 2 }, { infant: 0, child: 12 }, { infant: 2, child: 19 }, { infant: 1.5, child: 12 }, { infant: 'x', child: 12 }]) assert.match(r.cleanRoute({ ...given, ages }).error || '', /ages/, JSON.stringify(ages));
  assert.ok(r.cleanRoute({ ...given, fares: { '0-1': f(100, 20, { local: '-5' }, {}) } }).error);
  const free = new Set(['1', '2']), sell = (people, isPublic, run = data) => r.cleanBooking({ from: 0, to: 1, name: 'Ali', mobile: '7771234', people: people.map((p, i) => ({ name: 'P', seat: String(i + 1), ...p })) }, run, free, isPublic);
  assert.deepEqual([sell([{}, { infant: true, child: true }], true).data.total, sell([{}, { infant: true, child: true }], true).data.people[1].child], [100, false]);
  assert.match(sell([{ infant: true }], true).error, /adult/);
  assert.equal(sell([{ infant: true }], false).data.total, 0); // the ticket office may
  assert.match(sell([{ infant: true }], true, route).error, /infant/);
  assert.match(sell([{}, { infant: true }], false, some(['infant'])).error, /infant/);
  assert.match(sell([{}, { child: true }], false, some(['child'])).error, /child/);
  assert.equal(sell([{}, { child: true }], false, some(['infant'])).data.total, 160);
});
test('when a seat can still be sold', () => {
  const t = { day: '2027-01-10', leaves: '14:00', stops: route.stops, status: 'open', step: 0 }, at = r.leavesAt(t);
  assert.equal(new Date(at).toISOString(), '2027-01-10T09:00:00.000Z');
  assert.equal(r.selling(t, 0, true, at - 31 * 60000), true);
  assert.equal(r.selling(t, 0, true, at - 29 * 60000), false);
  assert.deepEqual([r.selling(t, 0, true, at - 29 * 60000, 15 * 60000), r.selling(t, 0, true, at - 31 * 60000, 3600000), r.selling(t, 0, true, at - 1, 0)], [true, false, true]);
  assert.deepEqual([r.selling(t, 0, false, at + 3599999), r.selling(t, 0, false, at + 3600000)], [true, false]); // it may be late, for an hour
  assert.deepEqual([r.overdue(t, at + 3599999), r.overdue(t, at + 3600000), r.overdue({ ...t, status: 'sea', step: 1 }, at + 9e6), r.overdue({ ...t, status: 'cancelled' }, at + 9e6)], [false, true, false, false]);
  const sea = { ...t, status: 'sea', step: 1 };
  assert.deepEqual([r.selling(sea, 0, false, at), r.selling(sea, 1, false, at), r.selling(sea, 1, true, at)], [false, false, false]);
  assert.deepEqual([r.nextStep(t).leaving, r.nextStep(sea).status, r.nextStep({ ...sea, step: 3 }).status], [true, 'sea', 'done']);
  assert.equal(r.holdUntil(t, 24, at - 3600000), new Date(at).toISOString());
});
test('what a scanned ticket is', () => {
  const b = { status: 'booked', tripId: 't', paidAt: 'x', people: [{}] };
  assert.deepEqual([r.ticketState(null, 't'), r.ticketState({ ...b, status: 'cancelled' }, 't'), r.ticketState(b, 'u'), r.ticketState({ ...b, paidAt: null }, 't'), r.ticketState(b, 't'), r.ticketState({ ...b, people: [{ boardedAt: 'x' }] }, 't')],
    ['unknown', 'cancelled', 'wrong', 'unpaid', 'valid', 'used']);
});
