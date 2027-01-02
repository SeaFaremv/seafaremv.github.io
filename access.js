// Who may read and save what. Pure functions only -- no database and no
// request handling -- so every rule here can be tested on its own.
// server.js decides who is asking; this file decides what they get.

const PEOPLE_KEYS = { staff: 'staffUsers', manager: 'managerUsers' };

// Staff get a short list of settings, chosen one by one: anything added to
// the settings later stays hidden from them until it is added here.
const STAFF_READS = [
  'isPro', 'proStartedAt', 'proExpiresAt', 'planLimitsEnabled', 'boatCreatedAt', 'staffParts', 'appParts',
  'language', 'darkTheme', 'tripDefaults', 'originLoadingLocations', 'islandCoords', 'routes',
  'bankAccountName', 'bankAccountNumber', // printed on unpaid invoices
];
const MANAGER_HIDDEN = ['managerUsers', 'ownerEmail', 'ownerPhone', 'proRequestScreenshot', 'proRequestPending', 'proRequestedAt'];
const MANAGER_SAVES = ['staffUsers', 'pendingStaff', 'tripDefaults', 'originLoadingLocations', 'islandCoords', 'routes', 'monthlyReports'];

function settingsForRole(settings, role){
  if(!settings || typeof settings !== 'object') return settings;
  if(role === 'owner') return settings;
  if(role === 'manager') return Object.fromEntries(Object.entries(settings).filter(([k]) => !MANAGER_HIDDEN.includes(k)));
  return Object.fromEntries(STAFF_READS.filter(k => settings[k] !== undefined).map(k => [k, settings[k]]));
}

// What actually gets stored when this role saves the settings.
function mergeSettings(stored, incoming, role){
  if(role === 'owner') return incoming;
  const out = { ...(stored || {}) };
  if(role !== 'manager') return out;
  for(const key of MANAGER_SAVES){
    if(incoming[key] !== undefined) out[key] = incoming[key];
  }
  return out;
}

// Staff and managers can add an item that isn't in the price list while
// loading. Items already in the list keep the owner's name and price.
function mergeRates(stored, incoming){
  if(!Array.isArray(stored)) return incoming;
  const nameOf = r => String(r && r.name || '').trim().toLowerCase();
  const known = new Set(stored.map(nameOf));
  const ids = new Set(stored.map(r => r.id));
  const added = (Array.isArray(incoming) ? incoming : []).filter(r => nameOf(r) && !known.has(nameOf(r)) && !ids.has(r.id) && Number(r.price) >= 0);
  return added.concat(stored);
}

const STATUS_ORDER = ['pending', 'loaded', 'in_transit', 'delivered'];
const hasCargo = s => !!((s.items && s.items.length) || s.invoiceId || s.status !== 'pending');
const copy = (from, to, keys) => {
  for(const k of keys){ if(from[k] === undefined) delete to[k]; else to[k] = from[k]; }
};
const itemsTotal = items => (Array.isArray(items) ? items : []).reduce((n, i) => n + (Number(i.qty) || 0) * (Number(i.price) || 0), 0);

// Staff load, deliver and collect. They can't undo a payment or a delivery,
// change cargo that already has an invoice, or delete cargo with items.
function mergeStaffShipments(stored, incoming, mayTakePayment = true){
  const before = Array.isArray(stored) ? stored : [];
  const sent = new Map((Array.isArray(incoming) ? incoming : []).filter(s => s && s.id).map(s => [s.id, s]));
  const out = [];
  for(const old of before){
    const next = sent.get(old.id);
    sent.delete(old.id);
    if(!next){ if(hasCargo(old)) out.push(old); continue; }
    const s = { ...next };
    copy(old, s, ['voided', 'foldedIntoReport', 'createdAt', 'tripId']);
    if(old.invoiceId) copy(old, s, ['items', 'total', 'invoiceId']);
    else s.total = itemsTotal(s.items);
    if(old.paid || !mayTakePayment) copy(old, s, ['paid', 'paymentMethod', 'paidAt']);
    if(STATUS_ORDER.indexOf(s.status) < STATUS_ORDER.indexOf(old.status)){
      copy(old, s, ['status', 'loadedAt', 'inTransitAt', 'deliveredAt', 'deliveredIsland', 'deliveryNote', 'actualReceiverName', 'actualReceiverMobile']);
    }
    out.push(s);
  }
  for(const s of sent.values()){
    const { paid, paymentMethod, paidAt, invoiceId, voided, foldedIntoReport, ...rest } = s;
    out.push({ ...rest, status: 'pending', items: [], total: 0 });
  }
  return out;
}

// Cargo a customer sent waits (`asked`) until somebody of the boat accepts it.
// Only the accept address changes that, so a save of the whole list keeps it,
// and nothing can be loaded before. `closed`: ids of trips that are over.
const ASKING = ['asked', 'acceptedBy', 'acceptedRole', 'acceptedAt'];
function keepAsked(stored, next, mayAccept, closed = new Set()){
  const was = new Map((Array.isArray(stored) ? stored : []).filter(s => s && s.id).map(s => [s.id, s])), sent = new Set(next.map(s => s && s.id));
  const out = next.map(s => {
    if(!s) return s;
    const old = was.get(s.id) || {}, now = { ...s };
    copy(old, now, ASKING);
    if(old.asked) copy({ ...old, status: 'pending', items: [], total: 0 }, now, ['status', 'items', 'total', 'invoiceId', 'loadedAt', 'paid', 'paidAt', 'paymentMethod', 'tripId']);
    return now;
  });
  if(!mayAccept) for(const s of was.values()) if(s.asked && !sent.has(s.id) && !closed.has(s.tripId)) out.push(s);
  return out;
}

// Which signed-in people a settings save has to sign out: anyone removed,
// and anyone whose PIN is now different.
function userKey(user){ return String(user && (user.id || user.username || user.name) || ''); }
function changedUsers(before, after){
  const now = new Map((after || []).map(u => [userKey(u), u && u.pin]));
  return (before || []).filter(u => u && u.pin && now.get(userKey(u)) !== u.pin).map(userKey);
}

// "7777777 / +960 999 9999" -> ['7777777', '9999999']. Anything shorter than
// a full number is dropped, so part of a number never matches anybody.
function mobileKeys(text){
  return String(text || '').split(/[/,;&|]|\band\b/i)
    .map(p => p.replace(/\D/g, ''))
    .map(d => d.length === 10 && d.startsWith('960') ? d.slice(3) : d)
    .filter(d => d.length >= 7);
}
function findShipments(list, q){
  const code = String(q || '').trim().toLowerCase();
  if(!code) return [];
  const all = Array.isArray(list) ? list : [];
  const byCode = all.filter(s => String(s.id || '').toLowerCase() === code);
  if(byCode.length) return byCode;
  const wanted = mobileKeys(code);
  if(!wanted.length) return [];
  return all.filter(s => mobileKeys(s.mobile).concat(mobileKeys(s.receiverMobile)).some(m => wanted.includes(m)));
}
// What a customer sees of their own cargo: no prices, photos or numbers.
function publicShipment(s){
  const out = {};
  if(s.asked) out.asked = true;
  for(const k of ['id', 'name', 'receiverName', 'island', 'deliveredIsland', 'status', 'tripId', 'createdAt', 'loadedAt', 'inTransitAt', 'deliveredAt', 'acceptedAt']){
    if(s[k] !== undefined) out[k] = s[k];
  }
  out.items = (s.items || []).map(i => ({ name: i.name, qty: i.qty }));
  return out;
}
function publicTrip(trips){
  const trip = (Array.isArray(trips) ? trips : []).find(t => t && t.active && !t.finished);
  if(!trip) return null;
  const out = {};
  for(const k of ['id', 'origin', 'destinations', 'date', 'loadingDate', 'loadingTime', 'departureTime', 'location', 'active', 'departed', 'arrivedIsland']){
    if(trip[k] !== undefined) out[k] = trip[k];
  }
  out.taking = !!trip.loadingAt && !trip.departed; // loading started
  return out;
}

module.exports = {
  keepAsked, PEOPLE_KEYS, settingsForRole, mergeSettings, mergeRates, mergeStaffShipments,
  userKey, changedUsers, mobileKeys, findShipments, publicShipment, publicTrip,
};
