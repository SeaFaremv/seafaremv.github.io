// Staff rules: what may be saved about a person, a day, leave or pay, and how
// a payslip is worked out. Pure functions only.
const { text, number, day, daysBetween, PAPER_WARN_DAYS } = require('./fleet-rules');
const { mobileKeys } = require('./access');

// What the owner can turn on or off for each person. What is not decided for
// them follows their job: seats are sold by the captain and the ticket office,
// and the captain puts passengers on board and marks when the trip leaves and
// arrives. Cargo a customer sends is accepted by the captain too.
// A captain who boards passengers may also be let start boarding before its
// time ('early'), as the owner and the managers do. Prices and answers for
// private hires ('hire') are theirs too, unless the owner lets somebody do it.
const ALLOW = ['sell', 'board', 'early', 'sail', 'cargo', 'accept', 'pay', 'fuel', 'hire'];
function allowed(job, chosen){
  const captain = job === 'captain', usual = { sell: captain || job === 'office', board: captain, early: false, sail: captain, accept: captain, hire: false };
  const all = Object.fromEntries(ALLOW.map(k => [k, k in usual ? usual[k] : true]));
  for(const k of ALLOW) if(chosen && typeof chosen[k] === 'boolean') all[k] = chosen[k];
  if(!captain || !all.board) all.early = false;
  if(!all.cargo) all.pay = all.accept = false; // both need the cargo
  return all;
}
// One or more switches to save, or null.
function cleanAllow(raw){
  const keys = raw && typeof raw === 'object' ? Object.keys(raw) : [];
  return keys.length && keys.every(k => ALLOW.includes(k) && typeof raw[k] === 'boolean') ? Object.fromEntries(keys.map(k => [k, raw[k]])) : null;
}
const JOBS = ['captain', 'crew', 'engineer', 'office', 'other'];
const DAYS = ['work', 'off', 'sick', 'absent'];
const LEAVE = ['annual', 'sick', 'family', 'unpaid', 'other'];
const PAPERS = ['id', 'licence', 'medical', 'training', 'other'];
const PAY_TYPES = ['monthly', 'trip', 'both'];
// 208 hours and 30 days make a month.
const PAY = { hours: 208, days: 30 };
// What the owner sets for all staff: the days of leave each person has in a
// year ('sick' is medical leave), and how many times an extra hour is paid.
const LIMITED = { annual: 'annual leave', sick: 'medical leave', family: 'family responsibility leave' };
const STAFF_RULES = { annual: 30, sick: 15, family: 10, overtime: 1.25, holiday: 1.5 };
const staffRules = saved => Object.fromEntries(Object.entries(STAFF_RULES).map(([k, usual]) => [k, saved && saved[k] !== undefined ? saved[k] : usual]));

const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const month = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : null;
function daysOfMonth(m){
  const [y, n] = m.split('-').map(Number), last = new Date(Date.UTC(y, n, 0)).getUTCDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, '0')}` };
}

function cleanPerson(raw){
  const v = raw || {}, name = text(v.name, 80), mobile = text(v.mobile, 40);
  if(!name) return { error: 'Enter the name.' };
  if(!JOBS.includes(v.job)) return { error: 'Choose the job.' };
  if(mobile && !mobileKeys(mobile).length) return { error: 'Check the mobile number.' };
  return { data: { name, mobile, job: v.job } };
}
function cleanTerms(raw){
  const v = raw || {}, basic = number(v.basic, 10000000, 2), rate = number(v.rate, 1000000, 2);
  if(!PAY_TYPES.includes(v.type) || Number.isNaN(basic) || Number.isNaN(rate)) return { error: 'Check the numbers.' };
  if(v.type !== 'trip' && !basic) return { error: 'Enter the monthly salary.' };
  if(v.type !== 'monthly' && !rate) return { error: 'Enter the pay for each trip.' };
  return { data: { type: v.type, basic: v.type === 'trip' ? 0 : basic, rate: v.type === 'monthly' ? 0 : rate } };
}
function cleanRules(raw){
  const v = raw || {}, data = {};
  for(const k of Object.keys(STAFF_RULES)){
    const leave = k in LIMITED, n = number(v[k], leave ? 365 : 10, leave ? 0 : 2);
    if(n === null || Number.isNaN(n)) return { error: leave ? 'Enter the days of leave, from 0 to 365.' : 'Enter how many times an extra hour is paid.' };
    if(!leave && n < 1) return { error: 'An extra hour is paid at least 1 time.' };
    data[k] = n;
  }
  return { data };
}
function cleanDay(raw){
  const v = raw || {}, overtime = number(v.overtime, 24, 1) || 0, holiday = number(v.holiday, 24, 1) || 0;
  if(!DAYS.includes(v.status)) return { error: 'Choose what this day was.' };
  if(Number.isNaN(number(v.overtime, 24, 1)) || Number.isNaN(number(v.holiday, 24, 1))) return { error: 'Check the hours.' };
  return { data: { status: v.status, overtime: v.status === 'work' ? overtime : 0, holiday: v.status === 'work' ? holiday : 0 } };
}
function cleanLeave(raw){
  const v = raw || {}, from = day(v.from), to = day(v.to);
  if(!LEAVE.includes(v.kind)) return { error: 'Choose the kind of leave.' };
  if(!from || !to || Number.isNaN(from) || Number.isNaN(to)) return { error: 'Enter the first and last day.' };
  if(to < from) return { error: 'The last day is before the first day.' };
  if(daysBetween(from, to) > 365) return { error: 'Enter the first and last day.' };
  return { data: { kind: v.kind, from, to, note: text(v.note, 200) } };
}
function cleanPaper(raw){
  const v = raw || {}, ends = day(v.ends);
  if(!PAPERS.includes(v.type)) return { error: 'Choose the kind of paper.' };
  if(v.type === 'other' && !text(v.name, 80)) return { error: 'Enter the name of the paper.' };
  if(!ends || Number.isNaN(ends)) return { error: 'Enter the date it ends.' };
  return { data: { type: v.type, name: v.type === 'other' ? text(v.name, 80) : '', ends } };
}
function cleanMonth(raw){
  const v = raw || {}, trips = number(v.trips, 1000, 0), allowance = number(v.allowance, 10000000, 2), advance = number(v.advance, 10000000, 2);
  if([trips, allowance, advance].some(Number.isNaN)) return { error: 'Check the numbers.' };
  return { data: { trips: trips || 0, allowance: allowance || 0, advance: advance || 0, note: text(v.note, 200) } };
}

// Somebody on a boat is at work every day from when they were added, unless
// something else was entered or they are on leave. Captains and crew without a
// boat are not; other people without one work for all boats.
const CREW = ['captain', 'crew', 'engineer'];
const worksFrom = (p, added) => p.boatId || !CREW.includes(p.job) ? added : null;
// What one person is on one day: their own entry first, then leave, then `usual`.
function dayStatus(entry, leave, date, usual = ''){
  if(entry) return entry.status;
  return leave.some(l => l.status === 'approved' && l.from <= date && l.to >= date) ? 'leave' : usual;
}
// Hours and missed days in one month. A day counts once: what was entered for
// it wins over leave.
function countMonth(m, entries, leave){
  const { from, to } = daysOfMonth(m), out = { work: 0, absent: 0, unpaid: 0, overtime: 0, holiday: 0 };
  const entered = new Map(entries.filter(e => e.day >= from && e.day <= to).map(e => [e.day, e]));
  for(const e of entered.values()){
    if(e.status === 'work') out.work++;
    if(e.status === 'absent') out.absent++;
    out.overtime += e.overtime || 0; out.holiday += e.holiday || 0;
  }
  for(let n = 1; n <= Number(to.slice(8)); n++){
    const date = `${m}-${String(n).padStart(2, '0')}`;
    if(!entered.has(date) && leave.some(l => l.status === 'approved' && l.kind === 'unpaid' && l.from <= date && l.to >= date)) out.unpaid++;
  }
  return out;
}
// How many days of each kind of leave are used in one year. A day counts once,
// Fridays too. What was entered for a day wins, and a day entered as sick is
// medical leave.
function leaveUsed(year, entries, leaves){
  const out = {}, seen = new Set(), add = (kind, date) => { if(!seen.has(date)){ seen.add(date); out[kind] = (out[kind] || 0) + 1; } };
  for(const e of entries) if(e.day.startsWith(`${year}-`)) add(e.status, e.day);
  for(const l of leaves){
    const last = l.to < `${year}-12-31` ? l.to : `${year}-12-31`;
    for(let ms = Date.parse(l.from > `${year}-01-01` ? l.from : `${year}-01-01`); ms <= Date.parse(last); ms += 86400000) add(l.kind, new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}
const leaveLeft = (set, year, entries, leaves) => { const used = leaveUsed(year, entries, leaves); return Object.keys(LIMITED).map(kind => ({ kind, days: set[kind], used: used[kind] || 0 })); };
// Why this leave can't be added to `leaves`, or ''.
function leaveOver(set, ask, entries, leaves){
  if(!(ask.kind in LIMITED)) return '';
  for(let year = Number(ask.from.slice(0, 4)); year <= Number(ask.to.slice(0, 4)); year++){
    const before = leaveUsed(year, entries, leaves)[ask.kind] || 0, after = leaveUsed(year, entries, [...leaves, ask])[ask.kind] || 0, left = Math.max(0, set[ask.kind] - before);
    if(after > before && after > set[ask.kind]) return left ? `Only ${left} ${left === 1 ? 'day' : 'days'} of ${LIMITED[ask.kind]} ${left === 1 ? 'is' : 'are'} left in ${year}.` : `No ${LIMITED[ask.kind]} is left in ${year}.`;
  }
  return '';
}
function payslip(terms, count, extra, set = STAFF_RULES){
  const t = terms || { type: 'monthly', basic: 0, rate: 0 }, hour = t.basic / PAY.hours;
  const basic = t.basic, tripPay = round(t.rate * extra.trips);
  const overtime = round(hour * (count.overtime * set.overtime + count.holiday * set.holiday));
  const absence = round(Math.min(basic, basic / PAY.days * (count.absent + count.unpaid)));
  const cost = round(basic + tripPay + overtime + extra.allowance - absence);
  return { basic, tripPay, overtime, allowance: extra.allowance, absence, advance: extra.advance, cost, net: round(cost - extra.advance), times: [set.overtime, set.holiday] };
}

const paperDays = (ends, today) => daysBetween(today, ends);
const paperDue = (p, today) => paperDays(p.ends, today) <= PAPER_WARN_DAYS;

// Which sign-ins on the boats' lists are not on the staff list yet, and which
// of the people already there each one belongs to. `people` includes those who
// left, so removing somebody is not undone.
function matchSignIns(signIns, people){
  const free = people.filter(p => !p.loginKey && !p.leftAt), out = [];
  const known = new Set(people.filter(p => p.loginKey).map(p => `${p.loginBoat}|${p.loginRole}|${p.loginKey}`));
  for(const s of signIns){
    if(known.has(`${s.boatId}|${s.role}|${s.key}`)) continue;
    const mobiles = mobileKeys(s.mobile), name = String(s.name || '').trim().toLowerCase();
    const i = free.findIndex(p => (!p.boatId || p.boatId === s.boatId) && (mobiles.length && p.mobile ? mobileKeys(p.mobile).some(m => mobiles.includes(m)) : p.name.trim().toLowerCase() === name));
    out.push({ ...s, personId: i < 0 ? null : free.splice(i, 1)[0].id });
  }
  return out;
}

// The parts of Staff an owner can switch off, and Staff as a whole (`all`).
// Everything is on until somebody switches it off.
const STAFF_PARTS = ['crew', 'roster', 'days', 'leave', 'pay', 'papers'];
const staffParts = stored => { const p = (stored && stored.parts) || {}; return Object.fromEntries(['all', ...STAFF_PARTS].map(k => [k, p[k] !== false])); };
const partOn = (parts, k) => parts.all && parts[k];
function cleanParts(raw){
  const list = Object.entries(raw && typeof raw === 'object' ? raw : {}).filter(([k]) => k === 'all' || STAFF_PARTS.includes(k));
  return !list.length || list.some(([, v]) => typeof v !== 'boolean') ? { error: 'Something went wrong. Try again.' } : { data: Object.fromEntries(list) };
}

module.exports = {
  staffParts, partOn, cleanParts,
  ALLOW, allowed, cleanAllow, JOBS, month, daysOfMonth, cleanPerson, cleanTerms, cleanDay, cleanLeave, cleanPaper, cleanMonth,
  staffRules, cleanRules, leaveLeft, leaveOver, dayStatus, worksFrom, countMonth, payslip, paperDue, matchSignIns,
};
