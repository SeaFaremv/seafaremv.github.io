const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../staff-rules');
const { cargoMonth, cargoTrips, cleanCost } = require('../money-api');

test('a payslip', () => {
  const terms = r.cleanTerms({ type: 'both', basic: '10400', rate: 100, local: true }).data, count = { overtime: 4, holiday: 2, absent: 3, unpaid: 0 };
  const p = r.payslip(terms, count, { trips: 5, allowance: 200, advance: 1000 });
  assert.deepEqual([p.basic, p.tripPay, p.overtime, p.absence, p.pension, p.cost, p.net], [10400, 500, 400, 1040, undefined, 10460, 9460]);
  assert.equal(r.payslip(terms, { overtime: 0, holiday: 0, absent: 31, unpaid: 0 }, { trips: 0, allowance: 0, advance: 0 }).net, 0);
  assert.ok(r.cleanTerms({ type: 'monthly' }).error && r.cleanTerms({ type: 'trip' }).error);
});
test('a month is counted by day, and what was entered wins over leave', () => {
  const leave = [{ status: 'approved', kind: 'unpaid', from: '2026-11-29', to: '2026-12-02' }, { status: 'waiting', kind: 'unpaid', from: '2026-12-10', to: '2026-12-12' }];
  const c = r.countMonth('2026-12', [{ day: '2026-12-01', status: 'work', overtime: 2, holiday: 0 }, { day: '2026-12-05', status: 'absent' }, { day: '2026-11-30', status: 'absent' }], leave);
  assert.deepEqual(c, { work: 1, absent: 1, unpaid: 1, overtime: 2, holiday: 0 });
  assert.deepEqual([r.dayStatus(null, leave, '2026-12-02'), r.dayStatus({ status: 'work' }, leave, '2026-12-02'), r.dayStatus(null, leave, '2026-12-11'), r.dayStatus(null, leave, '2026-12-11', 'work'), r.dayStatus(null, leave, '2026-12-02', 'work'), r.dayStatus({ status: 'sick' }, leave, '2026-12-11', 'work')], ['leave', 'work', '', 'work', 'leave', 'sick']);
  assert.deepEqual([{ boatId: 'b', job: 'crew' }, { boatId: null, job: 'crew' }, { boatId: null, job: 'office' }].map(p => r.worksFrom(p, 'd')), ['d', null, 'd']);
});
test('days of leave in a year', () => {
  const set = r.staffRules(null), ask = (kind, from, to) => ({ kind, from, to });
  assert.deepEqual([set.annual, set.sick, set.family, set.overtime, set.holiday], [30, 15, 10, 1.25, 1.5]);
  const leaves = [ask('annual', '2026-12-20', '2027-01-05'), ask('annual', '2026-12-30', '2026-12-31')], days = [{ day: '2026-12-21', status: 'work' }, { day: '2026-12-22', status: 'sick' }];
  const used = year => Object.fromEntries(r.leaveLeft(set, year, days, leaves).map(x => [x.kind, x.used]));
  assert.deepEqual([used(2026), used(2027)], [{ annual: 10, sick: 1, family: 0 }, { annual: 5, sick: 0, family: 0 }]);
  assert.equal(r.leaveOver(set, ask('annual', '2026-06-01', '2026-06-20'), days, leaves), '');
  assert.equal(r.leaveOver(set, ask('annual', '2026-06-01', '2026-06-21'), days, leaves), 'Only 20 days of annual leave are left in 2026.');
  assert.equal(r.leaveOver(set, ask('annual', '2027-12-01', '2028-01-31'), days, leaves), 'Only 25 days of annual leave are left in 2027.');
  assert.equal(r.leaveOver({ ...set, family: 0 }, ask('family', '2026-06-01', '2026-06-01'), [], []), 'No family responsibility leave is left in 2026.');
  assert.equal(r.leaveOver(set, ask('unpaid', '2026-01-01', '2026-12-31'), days, leaves), '');
  assert.ok(r.cleanRules({ ...set, annual: '' }).error && r.cleanRules({ ...set, sick: 400 }).error && r.cleanRules({ ...set, overtime: 0.5 }).error);
  assert.deepEqual(r.cleanRules({ ...set, annual: '0', overtime: '2' }).data, { ...set, annual: 0, overtime: 2 });
  assert.equal(r.payslip({ type: 'monthly', basic: 2080, rate: 0 }, { overtime: 1, holiday: 1, absent: 0, unpaid: 0 }, { trips: 0, allowance: 0, advance: 0 }, { ...set, overtime: 2, holiday: 3 }).overtime, 50);
});
test('what may be saved', () => {
  assert.ok(r.cleanLeave({ kind: 'annual', from: '2026-12-05', to: '2026-12-04' }).error);
  assert.ok(r.cleanLeave({ kind: 'annual', from: '2026-02-30', to: '2026-12-04' }).error);
  assert.deepEqual(r.cleanDay({ status: 'off', overtime: 5 }).data, { status: 'off', overtime: 0, holiday: 0 });
  assert.ok(r.cleanDay({ status: 'work', overtime: 30 }).error);
  assert.ok(r.cleanPerson({ name: 'A', job: 'king' }).error);
  assert.equal(r.daysOfMonth('2028-02').to, '2028-02-29');
  assert.equal(r.month('2026-13'), null);
});
test('what a person may do follows their job until the owner decides', () => {
  assert.equal(r.allowed('captain').sell, true); assert.equal(r.allowed('crew').sell, false); assert.equal(r.allowed(null, null).cargo, true);
  assert.equal(r.allowed('crew', { sell: true }).sell, true); assert.equal(r.allowed('office', { sell: false }).sell, false);
  assert.equal(r.allowed('crew', { cargo: false, pay: true }).pay, false);
  assert.deepEqual(['captain', 'crew', 'engineer', 'office', 'other', null].map(j => r.allowed(j).board), [true, false, false, false, false, false]);
  assert.deepEqual(['captain', 'crew', 'engineer', 'office', 'other', null].map(j => r.allowed(j).sail), [true, false, false, false, false, false]);
  assert.deepEqual([r.allowed('crew', { sail: true }).sail, r.allowed('captain', { sail: false }).sail], [true, false]);
  assert.deepEqual([r.allowed('captain'), r.allowed('captain', { early: true }), r.allowed('captain', { early: true, board: false }), r.allowed('crew', { early: true, board: true })].map(x => x.early), [false, true, false, false]);
  assert.deepEqual([r.allowed('crew', { board: true }).board, r.allowed('captain', { board: false }).board], [true, false]);
  assert.deepEqual(r.cleanAllow({ sell: true }), { sell: true });
  for(const bad of [null, {}, [], { sell: 'yes' }, { boss: true }]) assert.equal(r.cleanAllow(bad), null);
});
test('sign-ins find the person they belong to', () => {
  const people = [{ id: 'a', name: 'Ali', mobile: '7771111', boatId: 'b1' }, { id: 'b', name: 'Old', loginBoat: 'b1', loginRole: 'staff', loginKey: 's9', leftAt: 'x' }];
  const s = (key, name, mobile = '') => ({ boatId: 'b1', role: 'staff', key, name, mobile });
  assert.deepEqual(r.matchSignIns([s('s1', 'Ali H', '7771111'), s('s2', 'Ali'), s('s9', 'Old')], people).map(x => [x.key, x.personId]), [['s1', 'a'], ['s2', null]]);
});
test('cargo money, folded and not', () => {
  const at = '2026-12-03T10:00:00Z', reports = { '2026-12': { revenue: 500, byTrip: { t1: 500 } } };
  const ships = [{ total: 100, paid: true, loadedAt: at, tripId: 't1' }, { total: 70, invoiceId: 'i', loadedAt: at, tripId: 't1' }, { total: 9, paid: true, voided: true, loadedAt: at }, { total: 500, paid: true, foldedIntoReport: true, loadedAt: at, tripId: 't1' }, { total: 30, paid: true, loadedAt: '2026-11-30T20:00:00Z' }];
  assert.deepEqual(cargoMonth(ships, reports, '2026-12'), { paid: 630, unpaid: 70 }); // 1 a.m. on 1 December in the Maldives
  assert.deepEqual(cargoTrips(ships, reports), { t1: 600 });
  assert.ok(cleanCost({ kind: 'food', day: '2026-12-01' }).error);
});
