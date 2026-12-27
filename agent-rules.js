// What an agent (a guesthouse or a ticket office) earns, owes and may book.
// The company sets it for each agent; agent-api.js keeps it.
const { number, text } = require('./fleet-rules');

const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const PAY = ['first', 'later'], KINDS = ['pct', 'seat'];

// `raw`: { pay, limit, limitUsd, kind, comm, commUsd, seats, business }
function cleanAgent(raw){
  const v = raw || {}, pay = v.pay || 'first', kind = v.kind || 'pct';
  if(!PAY.includes(pay) || !KINDS.includes(kind)) return { error: 'Something went wrong. Try again.' };
  const most = kind === 'pct' ? [100, 100] : [1000000, 100000];
  const seats = number(v.seats, 200, 0), comm = number(v.comm, most[0], 2), commUsd = number(v.commUsd, most[1], 2), limit = number(v.limit, 10000000, 2), limitUsd = number(v.limitUsd, 1000000, 2);
  if([seats, comm, commUsd, limit, limitUsd].some(Number.isNaN)) return { error: 'Check the numbers.' };
  if(pay === 'later' && !limit && !limitUsd) return { error: 'Enter how much this agent may owe you.' };
  return { data: { pay, kind, comm: comm || 0, commUsd: commUsd || 0, limit: limit || 0, limitUsd: limitUsd || 0, seats: seats || 10, business: text(v.business, 80) || '' } };
}
// The agent's share of a booking, never more than the seat costs. `people`: [{ fare, usd }].
function commission(link, people){
  const of = usd => {
    const rate = usd ? link.commUsd : link.comm, mine = people.filter(p => !!p.usd === usd);
    return round(mine.reduce((n, p) => n + (link.kind === 'pct' ? p.fare * rate / 100 : Math.min(rate, p.fare)), 0));
  };
  return { mvr: of(false), usd: of(true) };
}
// Is this still within what the agent may owe? A currency without a limit is paid at once.
const fits = (link, owed, due) => (!due.mvr || owed.mvr + due.mvr <= link.limit + 0.001) && (!due.usd || owed.usd + due.usd <= link.limitUsd + 0.001);

module.exports = { cleanAgent, commission, fits, round };
