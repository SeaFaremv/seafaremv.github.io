// Trips that need somebody else, because one of their people was put on another
// boat's trip that day. The owner and the managers of the boat hear it at once,
// 30 minutes before it leaves and again 15 minutes before. The last two also
// when people were taken off a trip and it has no captain or no crew.
//
// There is no list of reminders to keep right: each time, the trips themselves
// say what is missing. One timer waits for the next moment something is due.
const { dayWord } = require('./trip-notices');

const MINUTE = 60000, REMIND = [30, 15], LONGEST = 6 * 60 * MINUTE, PING = 10 * MINUTE, SOON = 1500;
const leavesAt = t => Date.parse(`${t.day}T${t.leaves}:00+05:00`); // NaN when it has no time
// Which message a trip is due at `now`: 'now', '30', '15', or null once it should have left.
function stageOf(t, now){
  const left = leavesAt(t) - now;
  if(!(left <= REMIND[0] * MINUTE)) return 'now'; // also without a time
  return left <= 0 ? null : left <= REMIND[1] * MINUTE ? '15' : '30';
}
// When the next message about it is due, or null.
const nextAt = (t, now) => REMIND.map(m => leavesAt(t) - m * MINUTE).find(at => at > now) || null;
// `trips`: [{ ...trip, aboard }] of one company on one day. Answers what is missing: [{ trip, person, on } or { trip, lacks }].
function gapsOf(trips){
  const deck = p => ['captain', 'crew', 'engineer'].includes(p.job), out = [];
  for(const t of trips.filter(x => x.status === 'open')){
    const people = t.aboard.filter(deck), gone = [];
    for(const p of people.filter(x => !x.standIn)){
      const on = trips.find(x => x.boat_id !== t.boat_id && x.aboard.some(y => y.id === p.id && y.standIn));
      if(on) gone.push({ trip: t, person: p, on });
    }
    const captain = people.some(p => p.job === 'captain'), crew = people.some(p => p.job !== 'captain');
    if(gone.length) out.push(...gone);
    else if(t.crew && t.crew.off.length && !(captain && crew)) out.push({ trip: t, lacks: captain ? 'No crew assigned' : crew ? 'No captain assigned' : 'No captain or crew assigned' });
  }
  return out;
}

function createStaffGaps({ sql, notify, onTrip, clock = Date.now }){
  let timer = null, soon = null, ping = null, running = null, again = false;
  const dayAt = ms => new Date(ms + 5 * 60 * MINUTE).toISOString().slice(0, 10);
  // Every gap from today on, in all companies. Only days on which somebody
  // sails for another boat, or was taken off a trip, are looked at.
  async function find(){
    const rows = await sql`
      WITH days AS (SELECT DISTINCT organization_id, day FROM sailings WHERE status IN ('open', 'sea') AND day >= ${dayAt(clock())} AND crew IS NOT NULL AND jsonb_array_length(crew->'add') + jsonb_array_length(crew->'off') > 0)
      SELECT s.* FROM sailings s JOIN days d ON d.organization_id = s.organization_id AND d.day = s.day WHERE s.status IN ('open', 'sea') ORDER BY s.day, s.leaves`;
    const out = [];
    for(const org of new Set(rows.map(r => r.organization_id))){
      const trips = rows.filter(r => r.organization_id === org), aboard = await onTrip(org, trips);
      trips.forEach((t, i) => { t.aboard = aboard[i]; });
      for(const day of new Set(trips.map(t => t.day))) out.push(...gapsOf(trips.filter(t => t.day === day)));
    }
    return out;
  }
  async function tellOf(g, stage, leads){
    const { trip: t, person: p, on } = g, left = Math.max(1, Math.round((leavesAt(t) - clock()) / MINUTE));
    const time = [dayWord(t.day), t.leaves].filter(Boolean).join(', '), route = `${t.stops[0]} to ${t.stops[t.stops.length - 1]}, ${time}`;
    await notify.send(leads, {
      ref: `gap:${t.boat_id}:${t.id}:${p ? p.id : 'nobody'}:${stage}`, url: `/fleet/#go/${t.boat_id}/${t.id}`,
      title: stage === 'now' ? `Assign staff: ${t.boat_name}` : `${t.boat_name} leaves in ${left} ${left === 1 ? 'minute' : 'minutes'}: assign staff`,
      body: p ? `${p.name} (${p.job === 'captain' ? 'captain' : 'crew'}) is on ${on.boat_name}${on.leaves ? ` ${on.leaves}` : ''} that day. ${route}. Assign somebody else${stage === 'now' && t.leaves ? ' at least 30 minutes before it leaves' : ' now'}.` : `${g.lacks}. ${route}.`,
    });
  }
  async function round(){
    const gaps = await find(), leads = {}, now = clock();
    for(const g of gaps){
      const t = g.trip, stage = stageOf(t, now);
      if(!stage || (stage === 'now' && !g.person)) continue; // they may be busy choosing
      await tellOf(g, stage, leads[t.boat_id] = leads[t.boat_id] || await notify.leadsOf(t.organization_id, t.boat_id, false));
    }
    return gaps.map(g => nextAt(g.trip, now)).filter(Boolean);
  }
  // Looks now, and sets the timer for the next time.
  function run(){
    if(running){ again = true; return running; }
    running = (async () => {
      let due = [], failed = false;
      do{ again = false; try{ due = await round(); failed = false; }catch(e){ failed = true; console.error('staff reminders failed', e); } } while(again);
      const wait = failed ? MINUTE : Math.min(LONGEST, ...due.map(at => at - clock() + 1000));
      wake(Math.max(1000, wait));
      stayAwake(due.length > 0);
    })().finally(() => { running = null; });
    return running;
  }
  function wake(ms){ clearTimeout(timer); timer = setTimeout(run, ms); timer.unref(); }
  // The host puts a quiet server to sleep, timer and all. While a reminder is
  // waiting it calls itself now and then; that doesn't use the database.
  function stayAwake(on){
    const url = process.env.RENDER_EXTERNAL_URL;
    if(!on || !url){ clearInterval(ping); ping = null; return; }
    if(!ping){ ping = setInterval(() => fetch(url + '/api/version').catch(() => {}), PING); ping.unref(); }
  }
  // Anything saved by a boat may change who sails or when: look a moment later.
  // Its own timer, so a busy boat can't put it off and a look under way can't drop it.
  function watch(req, res, next){
    if(req.method !== 'GET' && /^\/api\/(cargo|speed|booking|staff|data|fleet|org)\b/.test(req.path)) res.on('finish', () => { if(res.statusCode < 300 && !soon){ soon = setTimeout(() => { soon = null; run(); }, SOON); soon.unref(); } });
    next();
  }
  return { run, watch };
}
module.exports = Object.assign(createStaffGaps, { stageOf, nextAt, gapsOf });
