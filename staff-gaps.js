// Trips that need somebody else, because one of their people is with another
// boat then (crew-elsewhere.js). The owner and the managers of the boat hear it at once,
// 30 minutes before it leaves and again 15 minutes before. The last two also
// when people were taken off a trip and it has no captain or no crew.
//
// There is no list of reminders to keep right: each time, the trips themselves
// say what is missing. One timer waits for the next moment something is due.
const { dayWord } = require('./trip-notices'), { leavesAt } = require('./crew-elsewhere');

const MINUTE = 60000, REMIND = [30, 15], LONGEST = 6 * 60 * MINUTE, PING = 10 * MINUTE, SOON = 1500;
// Which message a trip is due at `now`: 'now', '30', '15', or null once it should have left.
function stageOf(t, now){
  const left = leavesAt(t) - now;
  if(!(left <= REMIND[0] * MINUTE)) return 'now'; // also without a time
  return left <= 0 ? null : left <= REMIND[1] * MINUTE ? '15' : '30';
}
// When the next message about it is due, or null.
const nextAt = (t, now) => REMIND.map(m => leavesAt(t) - m * MINUTE).find(at => at > now) || null;
// What trip `t` with these people lacks: [{ trip, person }] for each one who is
// with another boat and has nobody in their place, or [{ trip, lacks }].
function gapsOf(t, aboard){
  const captain = aboard.some(p => p.job === 'captain'), crew = aboard.filter(p => ['crew', 'engineer'].includes(p.job)), added = (t.crew || {}).add || [];
  const gone = [...aboard.gone.filter(p => p.job === 'captain' && !captain), ...aboard.gone.filter(p => p.job !== 'captain').slice(crew.filter(p => added.includes(p.id)).length)];
  if(gone.length) return gone.map(person => ({ trip: t, person }));
  return t.crew && t.crew.off.length && !(captain && crew.length) ? [{ trip: t, lacks: captain ? 'No crew assigned' : crew.length ? 'No captain assigned' : 'No captain or crew assigned' }] : [];
}

function createStaffGaps({ sql, notify, onTrip, clock = Date.now }){
  let timer = null, soon = null, ping = null, running = null, again = false;
  const dayAt = ms => new Date(ms + 5 * 60 * MINUTE).toISOString().slice(0, 10);
  // Every gap from today on, in all companies where somebody was put on a trip
  // or taken off one. `watched`: trips that count on somebody who comes back
  // just before; they are looked at again when it is time to remind.
  async function find(){
    const today = dayAt(clock()), out = [], watched = [];
    const rows = await sql`
      WITH changed AS (SELECT DISTINCT organization_id FROM sailings WHERE organization_id NOT IN (SELECT id FROM organizations WHERE staff_rules->'parts'->>'all' = 'false' OR staff_rules->'parts'->>'crew' = 'false') AND status <> 'cancelled' AND day >= ${dayAt(clock() - 31 * 1440 * MINUTE)} AND crew IS NOT NULL AND jsonb_array_length(crew->'add') + jsonb_array_length(crew->'off') > 0)
      SELECT * FROM sailings WHERE organization_id IN (SELECT organization_id FROM changed) AND status = 'open' AND day >= ${today} ORDER BY day, leaves`;
    for(const org of new Set(rows.map(r => r.organization_id))){
      const trips = rows.filter(r => r.organization_id === org), aboard = await onTrip(org, trips);
      trips.forEach((t, i) => { out.push(...gapsOf(t, aboard[i])); if(aboard[i].some(p => p.justBack)) watched.push(t); });
    }
    return { gaps: out, watched };
  }
  const when = t => [dayWord(t.day), t.leaves].filter(Boolean).join(', ');
  const whoIs = p => `${p.name} (${p.job === 'captain' ? 'captain' : 'crew'}) is on ${p.on.boatName}`;
  const urlOf = t => `/fleet/#go/${t.boat_id}/${t.id}`;
  // One message for all trips somebody misses while with another boat. `some`
  // is in order of time; it opens the first.
  const lentNews = some => {
    const { trip: t, person: p } = some[0], n = some.length;
    return {
      ref: `gap:${t.boat_id}:${p.id}:${p.on.boatId}:${p.on.from}:${p.on.to}`, url: urlOf(t), title: `Assign staff: ${t.boat_name}`,
      body: `${whoIs(p)} ${p.on.to > p.on.from ? `from ${dayWord(p.on.from)} to ${dayWord(p.on.to)}` : `on ${dayWord(p.on.from)}`}${p.on.next ? `, then back on ${t.boat_name} for ${when(p.on.next)}` : ''}. ${n === 1 ? '1 trip needs' : `${n} trips need`} somebody else${n === 1 ? '' : ', the first'}: ${t.stops[0]} to ${t.stops[t.stops.length - 1]}, ${when(t)}.`,
    };
  };
  // One message about a trip that is about to leave, whoever is missing.
  const soonNews = (some, stage) => {
    const { trip: t } = some[0], left = Math.max(1, Math.round((leavesAt(t) - clock()) / MINUTE));
    return {
      ref: `gap:${t.boat_id}:${t.id}:${stage}`, url: urlOf(t), title: `${t.boat_name} leaves in ${left} ${left === 1 ? 'minute' : 'minutes'}: assign staff`,
      body: `${some.map(g => g.person ? whoIs(g.person) : g.lacks).join('. ')}. ${t.stops[0]} to ${t.stops[t.stops.length - 1]}, ${when(t)}.`,
    };
  };
  let tidied = false;
  async function round(){
    // Until now there was a message for every trip; one for all takes their place.
    if(!tidied){ await sql`DELETE FROM notices WHERE ref LIKE 'gap:%:now'`; tidied = true; }
    const { gaps, watched } = await find(), leads = {}, now = clock(), groups = new Map();
    for(const g of gaps){
      const { trip: t, person: p } = g, stage = stageOf(t, now);
      if(!stage || (stage === 'now' && !p)) continue; // they may be busy choosing
      const key = stage === 'now' ? `${t.boat_id}|${p.id}|${p.on.boatId}|${p.on.from}` : `${t.boat_id}|${t.id}`;
      if(!groups.has(key)) groups.set(key, { stage, some: [] });
      groups.get(key).some.push(g);
    }
    for(const { stage, some } of groups.values()){
      const t = some[0].trip;
      leads[t.boat_id] = leads[t.boat_id] || await notify.leadsOf(t.organization_id, t.boat_id, false);
      await notify.send(leads[t.boat_id], stage === 'now' ? lentNews(some) : soonNews(some, stage));
    }
    return [...gaps.map(g => g.trip), ...watched].map(t => nextAt(t, now)).filter(Boolean);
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
