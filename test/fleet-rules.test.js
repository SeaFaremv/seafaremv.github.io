const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../fleet-rules');
const HOUR = 3600000;

test('entries keep only their own fields', () => {
  assert.deepEqual(r.cleanEntry('fuel', { litres: '600', total: '9960', hours: ['2436'], place: ' Male ', role: 'owner' }).data, { litres: 600, total: 9960, hours: [2436], place: 'Male' });
  assert.deepEqual(r.cleanEntry('fuel', { litres: 10, total: 100, hours: [''] }).data, { litres: 10, total: 100 });
  assert.deepEqual(r.cleanEntry('fault', { what: 'Leak', stops: 'yes' }).data, { what: 'Leak', stops: false });
  assert.deepEqual(r.cleanEntry('paper', { type: 'insurance', ends: '2027-01-03', name: 'x' }).data, { type: 'insurance', ends: '2027-01-03' });
  for(const [kind, bad] of [['fuel', { litres: 0, total: 5 }], ['fuel', { litres: 5, total: -1 }], ['fuel', { litres: 5, total: 5, hours: [1, ''] }], ['fuel', { litres: 'x', total: 5 }],
    ['hours', {}], ['hours', { hours: [1, 2, 3, 4, 5] }], ['fault', { what: ' ' }], ['repair', { what: 'x', cost: 'abc' }],
    ['paper', { type: 'other', ends: '2027-01-01' }], ['paper', { type: 'radio', ends: '2027-02-31' }], ['paper', { type: 'radio' }], ['money', {}], ['fuel', null]]){
    assert.ok(r.cleanEntry(kind, bad).error, `${kind} ${JSON.stringify(bad)}`);
  }
});
test('boat details', () => {
  assert.equal(r.cleanDetails({}).data.engines, 1);
  assert.ok(r.cleanDetails({ engines: 5 }).error);
  assert.ok(r.cleanDetails({ engines: 0 }).error);
  assert.ok(r.cleanDetails({ serviceOn: 'soon' }).error);
});
test('engine hours that look wrong', () => {
  const last = { hours: [100, 200], at: 0 };
  assert.equal(r.checkHours(last, { hours: [99, 205], at: 10 * HOUR }), 'lower');
  assert.equal(r.checkHours(last, { hours: [105, 230], at: 10 * HOUR }), 'high');
  assert.equal(r.checkHours(last, { hours: [110, 210], at: 10 * HOUR }), null);
  assert.equal(r.checkHours(last, { hours: [5, 210], at: 10 * HOUR, replaced: true }), null);
  assert.equal(r.checkHours(null, { hours: [5], at: 0 }), null);
});
test('fuel price more than a quarter away from the usual', () => {
  assert.equal(r.checkFuel({ litres: 100, total: 1660 }, 16.6), null);
  assert.equal(r.checkFuel({ litres: 100, total: 2100 }, 16.6), 'price');
  assert.equal(r.checkFuel({ litres: 1000, total: 1660 }, 16.6), 'price');
  assert.equal(r.checkFuel({ litres: 100, total: 9999 }, null), null);
});
test('next service', () => {
  assert.equal(r.nextService({}, [5], '2026-12-25'), null);
  assert.deepEqual(r.nextService({ serviceAt: 2500 }, [2400, 2436], '2026-12-25'), { at: 2500, on: null, left: 64, days: null });
  assert.equal(r.nextService({ serviceAt: 2500 }, null, '2026-12-25').left, null);
  assert.equal(r.nextService({ serviceOn: '2027-01-01' }, null, '2026-12-25').days, 7);
  assert.equal(r.afterService({ every: 250, serviceAt: 2500 }, [2490]).serviceAt, 2740);
  assert.equal(r.afterService({ serviceAt: 2500 }, [2490]).serviceAt, null);
  assert.equal(r.afterNewMeter({ serviceAt: 2500 }, [2436], [0]).serviceAt, 64);
});
test('needs attention, worst first', () => {
  const list = r.needsAttention({
    faults: [{ what: 'Light', stops: false }, { what: 'Steering', stops: true }], waitingStaff: 2,
    papers: [{ type: 'insurance', ends: '2027-01-03' }, { type: 'radio', ends: '2026-12-24' }, { type: 'safety', ends: '2027-06-01' }],
    service: { left: 12, days: null },
  }, '2026-12-25');
  assert.deepEqual(list.map(x => x.code), ['stopped', 'paper_ended', 'paper_soon', 'service_hours', 'fault', 'staff']);
  assert.equal(list[2].days, 9);
  assert.deepEqual(r.needsAttention({}, '2026-12-25'), []);
  assert.equal(r.needsAttention({ service: { left: 0, days: null } }, '2026-12-25')[0].code, 'service_due');
  assert.deepEqual(r.needsAttention({ papers: [{ type: 'radio', ends: '2027-01-24' }] }, '2026-12-25').map(x => x.days), [30]);
  assert.deepEqual(r.needsAttention({ papers: [{ type: 'radio', ends: '2027-01-25' }] }, '2026-12-25'), []);
});
test('leaving', () => {
  assert.equal(r.departing([{ id: 'a' }], [{ id: 'a', departed: true }]), true);
  assert.equal(r.departing([{ id: 'a', departed: true }], [{ id: 'a', departed: true, arrivedIsland: 'X' }]), false);
  assert.equal(r.departing(null, [{ id: 'a', departed: true }]), true);
  assert.equal(r.departing([], [{ id: 'a' }]), false);
});
test('Maldives day', () => {
  assert.equal(r.maldivesDay(Date.parse('2026-12-25T18:59:00Z')), '2026-12-25');
  assert.equal(r.maldivesDay(Date.parse('2026-12-25T19:00:00Z')), '2026-12-26');
});
