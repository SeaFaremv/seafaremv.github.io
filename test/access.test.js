const test = require('node:test');
const assert = require('node:assert/strict');
const a = require('../access');

const settings = {
  isPro: true, language: 'dv', bankAccountName: 'Boat', bankAccountNumber: '7701', tripDefaults: { boatContacts: '7777777' },
  staffUsers: [{ id: 's1', name: 'Ali' }], managerUsers: [{ id: 'm1', name: 'Mona' }], pendingStaff: [{ id: 'p1' }],
  ownerEmail: 'o@example.com', ownerPhone: '7000000', monthlyReports: { '2026-12': { revenue: 9 } }, somethingNew: 1,
};
const load = (over = {}) => ({ id: 'CF-1', name: 'S', mobile: '7777777', island: 'Male', status: 'loaded', invoiceId: 'INV-1', paid: false, items: [{ name: 'Box', qty: 2, price: 50 }], total: 100, ...over });

test('staff only receive the settings their screens need', () => {
  const s = a.settingsForRole(settings, 'staff');
  assert.equal(s.bankAccountNumber, '7701');
  for(const k of ['staffUsers', 'managerUsers', 'pendingStaff', 'ownerEmail', 'ownerPhone', 'monthlyReports', 'somethingNew']) assert.equal(k in s, false, k);
});
test('managers see staff but not managers or owner contacts', () => {
  const s = a.settingsForRole(settings, 'manager');
  assert.equal(s.staffUsers.length, 1);
  for(const k of ['managerUsers', 'ownerEmail', 'ownerPhone']) assert.equal(k in s, false, k);
});
test('a manager save changes staff and nothing that belongs to the owner', () => {
  const out = a.mergeSettings(settings, { staffUsers: [], managerUsers: [{ id: 'x' }], bankAccountNumber: '1', language: 'en' }, 'manager');
  assert.deepEqual(out.staffUsers, []);
  assert.equal(out.managerUsers[0].id, 'm1');
  assert.equal(out.bankAccountNumber, '7701');
  assert.equal(out.language, 'dv');
  assert.equal(out.monthlyReports['2026-12'].revenue, 9);
});
test('a staff save of the settings changes nothing', () => {
  assert.deepEqual(a.mergeSettings(settings, { language: 'en', staffUsers: [] }, 'staff'), settings);
});
test('new items join the price list, existing prices stay', () => {
  const out = a.mergeRates([{ id: 'r1', name: 'Box', price: 50 }], [{ id: 'n', name: 'Crate', price: 5 }, { id: 'r1', name: 'Box', price: 1 }, { id: 'n2', name: ' box ', price: 1 }]);
  assert.deepEqual(out, [{ id: 'n', name: 'Crate', price: 5 }, { id: 'r1', name: 'Box', price: 50 }]);
  assert.deepEqual(a.mergeRates([{ id: 'r1', name: 'Box', price: 50 }], []), [{ id: 'r1', name: 'Box', price: 50 }]);
});
test('staff load, deliver and collect', () => {
  const [s] = a.mergeStaffShipments([load({ status: 'pending', invoiceId: undefined, items: [], total: 0 })], [load({ total: 1 })]);
  assert.equal(s.status, 'loaded');
  assert.equal(s.total, 100);
  const [d] = a.mergeStaffShipments([load()], [load({ status: 'delivered', deliveredAt: 'x', paid: true, paymentMethod: 'cash' })]);
  assert.equal(d.status, 'delivered');
  assert.equal(d.paymentMethod, 'cash');
});
test('staff cannot undo, reprice or remove cargo', () => {
  const old = load({ status: 'delivered', deliveredAt: 'd', paid: true, paymentMethod: 'cash', paidAt: 'p' });
  const [s] = a.mergeStaffShipments([old], [load({ status: 'loaded', paid: false, voided: true, items: [{ name: 'Box', qty: 1, price: 1 }], total: 1 })]);
  assert.deepEqual(s, old);
  assert.deepEqual(a.mergeStaffShipments([old], []), [old]);
  assert.deepEqual(a.mergeStaffShipments([{ id: 'e', status: 'pending', items: [] }], []), []);
});
test('cargo added by staff always starts as not loaded and unpaid', () => {
  const [s] = a.mergeStaffShipments([], [load({ paid: true })]);
  assert.equal(s.status, 'pending');
  assert.deepEqual([s.items, s.total, s.paid, s.invoiceId], [[], 0, undefined, undefined]);
});
test('removed people and changed PINs are listed, everybody else is not', () => {
  const before = [{ id: 'a', pin: '1' }, { id: 'b', pin: '2' }, { id: 'c', pin: '3' }, { username: 'old', pin: '4' }];
  assert.deepEqual(a.changedUsers(before, [{ id: 'a', pin: '1' }, { id: 'b', pin: '9' }, { username: 'old', pin: '4' }]), ['b', 'c']);
});
test('only a full code or full number finds cargo', () => {
  const list = [load(), load({ id: 'CF-2', mobile: '9111111 / 9222222', receiverMobile: '+960 7333333' })];
  const ids = q => a.findShipments(list, q).map(s => s.id);
  assert.deepEqual(ids('cf-1'), ['CF-1']);
  assert.deepEqual(ids('9222222'), ['CF-2']);
  assert.deepEqual(ids('960 733 3333'), ['CF-2']);
  for(const q of ['', 'cf', 'CF-', '777', '922222', '7']) assert.deepEqual(ids(q), [], q);
});
test('customers never receive prices, numbers or photos', () => {
  const out = a.publicShipment(load({ photo: 'data:', receiverMobile: '9' }));
  for(const k of ['mobile', 'receiverMobile', 'photo', 'total', 'paid', 'invoiceId']) assert.equal(k in out, false, k);
  assert.deepEqual(out.items, [{ name: 'Box', qty: 2 }]);
});
test('customers see the trip in use only', () => {
  assert.equal(a.publicTrip([{ id: '1', active: true, finished: true }, { id: '2' }]), null);
  assert.deepEqual(a.publicTrip([{ id: '3', active: true, origin: 'Male', googleSheetId: 'x' }]), { id: '3', active: true, origin: 'Male', taking: false });
});
