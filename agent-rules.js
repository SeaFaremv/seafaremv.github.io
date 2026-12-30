// What an agent (a guesthouse or a ticket office) earns, owes and may book.
// The company sets it for each agent; agent-api.js keeps it.
const { number, text } = require('./fleet-rules');
const { sameStop } = require('./booking-rules');

const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const PAY = ['first', 'later'], KINDS = ['pct', 'seat'], TYPES = ['guesthouse', 'agency'], REACH = ['all', 'trips', 'tickets'];

// `raw`: { type, boats, pay, limit, limitUsd, commOn, kind, comm, commUsd, seats, business }.
// `boats`: the ids of the speedboats they may sell for, or nothing for the whole
// fleet. `reach`: every ticket (all), any ticket on a trip that stops at one of
// `islands` (trips), or only tickets to or from one of them (tickets). `ofFleet`: the ids of the company's speedboats.
// `locals`: may they sell to locals too, or only to tourists?
// `collect`: guests may pay to the agent's own bank account (null: not said).
function cleanAgent(raw, ofFleet = []){
  const v = raw || {}, pay = v.pay || 'first', kind = v.kind || 'pct', type = v.type || 'guesthouse', commOn = v.commOn === undefined ? type === 'agency' : v.commOn === true, locals = v.locals !== false;
  if(!PAY.includes(pay) || !KINDS.includes(kind) || !TYPES.includes(type)) return { error: 'Something went wrong. Try again.' };
  const most = kind === 'pct' ? [100, 100] : [1000000, 100000];
  const seats = number(v.seats, 200, 0), comm = number(v.comm, most[0], 2), commUsd = number(v.commUsd, most[1], 2), limit = number(v.limit, 10000000, 2), limitUsd = number(v.limitUsd, 1000000, 2);
  if([seats, comm, commUsd, limit, limitUsd].some(Number.isNaN)) return { error: 'Check the numbers.' };
  const boats = v.boats === undefined || v.boats === null ? null : Array.isArray(v.boats) ? [...new Set(v.boats)] : [];
  if(boats && !boats.length) return { error: 'Choose at least one boat.' };
  if(boats && boats.some(id => !ofFleet.includes(id))) return { error: 'This boat is no longer here.' };
  const reach = v.reach || 'all', islands = reach === 'all' ? [] : [...new Set((Array.isArray(v.islands) ? v.islands : []).slice(0, 100).map(x => text(x, 60)).filter(Boolean))];
  if(!REACH.includes(reach)) return { error: 'Something went wrong. Try again.' };
  if(reach !== 'all' && !islands.length) return { error: 'Choose at least one island.' };
  if(commOn && !(locals && comm) && !commUsd) return { error: 'Enter the commission, or switch it off.' };
  if(pay === 'later' && !(locals && limit) && !limitUsd) return { error: 'Enter how much this agent may owe you.' };
  const collect = v.collect === undefined ? null : v.collect === true;
  return { data: { type, boats, reach, islands, locals, collect, commOn, pay, kind, comm: (locals && comm) || 0, commUsd: commUsd || 0, limit: (locals && limit) || 0, limitUsd: limitUsd || 0, seats: seats || 10, business: text(v.business, 80) || '' } };
}
// The agent's share of a booking, never more than the seat costs. `people`: [{ fare, usd }].
function commission(link, people){
  if(!link.commOn) return { mvr: 0, usd: 0 };
  const of = usd => {
    const rate = usd ? link.commUsd : link.comm, mine = people.filter(p => !!p.usd === usd);
    return round(mine.reduce((n, p) => n + (link.kind === 'pct' ? p.fare * rate / 100 : Math.min(rate, p.fare)), 0));
  };
  return { mvr: of(false), usd: of(true) };
}
// Is this still within what the agent may owe? A currency without a limit is paid at once.
const fits = (link, owed, due) => (!due.mvr || owed.mvr + due.mvr <= link.limit + 0.001) && (!due.usd || owed.usd + due.usd <= link.limitUsd + 0.001);

// May they sell the ticket from stop `from` to stop `to` of a trip? Without
// `from`: is there any ticket on this trip they may sell?
function reaches(link, stops, from, to){
  if(link.reach === 'all') return true;
  const has = s => link.islands.some(x => sameStop(x, s));
  return link.reach === 'trips' || from === undefined ? stops.some(has) : [from, to].some(i => stops[i] !== undefined && has(stops[i]));
}
// Is there a price on this trip for the guests they may sell to? Without `from`:
// on any part of it.
const priced = (link, fares, from, to) => link.locals !== false || (from === undefined ? Object.values(fares) : [fares[`${from}-${to}`]]).some(f => f && f.usd);
// An account for bank transfers: { name, number, usd }, digits only.
function cleanBank(raw){
  const v = raw || {}, digits = x => String(x === undefined || x === null ? '' : x).replace(/[\s-]/g, ''), name = text(v.name, 80) || '', num = digits(v.number), usd = digits(v.usd);
  if(!name) return { error: 'Enter the name on the bank account.' };
  if(!num && !usd) return { error: 'Enter the account number.' };
  if([num, usd].some(x => x && !/^\d{7,20}$/.test(x))) return { error: 'Check the account number.' };
  return { data: { name, number: num, usd } };
}
// Which tickets on an account are still open: what was paid goes to the oldest
// ones first. `rows`: newest first, { due, dueUsd }; `owed`: { owed, owedUsd }.
function openTickets(rows, owed){
  const left = { due: owed.owed, dueUsd: owed.owedUsd }, open = [];
  for(const r of rows){
    const part = {};
    for(const k of ['due', 'dueUsd']){ part[k] = round(Math.max(0, Math.min(r[k], left[k]))); left[k] = round(left[k] - part[k]); }
    if(part.due || part.dueUsd) open.push({ ...r, open: part.due, openUsd: part.dueUsd });
  }
  return open;
}

module.exports = { reaches, priced, cleanBank, openTickets, TYPES, cleanAgent, commission, fits, round };
