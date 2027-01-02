// Planned trips of cargo boats: weekly plans, the coming trips, who sails them,
// and changing or cancelling one. The trips themselves are the boat's saved
// list (/api/data/<boat>/trips), which the Trip and Cargo pages work with.
const rules = require('./cargo-rules'), { DAYS_AHEAD } = require('./booking-rules');
const { maldivesDay } = require('./fleet-rules'), { leavesAt } = require('./crew-elsewhere');
const { LEADS, EVERYONE, answer, no, goodId, isLead, createNeeds } = require('./api-tools');

const GONE = 'This trip is not there any more.', BUSY = 'This boat already has a trip at that time.', SEEN = 'Someone else just changed this. Look at it again.', PASSED = 'This time has passed. Choose another day or time.';

module.exports = function createCargo({ sql, auth, allowOf, onTrip, mayAccept, tripCrew, notices, saveDoc }){
  const { requireBoat } = auth, today = () => maldivesDay(Date.now());

  async function ensureSchema(){
    await sql`
      CREATE TABLE IF NOT EXISTS cargo_plans (
        id          TEXT PRIMARY KEY,
        boat_id     TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
        data        JSONB NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS cargo_plans_boat_idx ON cargo_plans (boat_id)`;
    // Trips that had cargo before the start of loading was marked.
    await sql`
      UPDATE app_data d SET updated_at = clock_timestamp(), value = (SELECT jsonb_agg(CASE WHEN x->>'id' = ANY(o.ids) THEN x || jsonb_build_object('loadingAt', to_jsonb(now())) ELSE x END ORDER BY n) FROM jsonb_array_elements(d.value) WITH ORDINALITY AS e(x, n))
      FROM (
        SELECT t.boat_id, array_agg(x->>'id') AS ids FROM app_data t CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t.value) = 'array' THEN t.value ELSE '[]'::jsonb END) AS x
        WHERE t.key = 'trips' AND jsonb_typeof(x) = 'object' AND x->>'loadingAt' IS NULL AND COALESCE(x->>'departed', '') <> 'true' AND COALESCE(x->>'finished', '') <> 'true'
          AND EXISTS (SELECT 1 FROM app_data s CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.value) = 'array' THEN s.value ELSE '[]'::jsonb END) AS y WHERE s.boat_id = t.boat_id AND s.key = 'shipments' AND y->>'tripId' = x->>'id')
        GROUP BY t.boat_id) AS o
      WHERE d.boat_id = o.boat_id AND d.key = 'trips'`;
  }
  const plansOf = async boatId => (await sql`SELECT id, data FROM cargo_plans WHERE boat_id = ${boatId} ORDER BY data->>'leaves', created_at`).map(p => ({ id: p.id, ...p.data }));
  // How many pieces of cargo each trip has.
  async function cargoOn(boatId){
    const rows = await sql`
      SELECT x->>'tripId' AS id, count(*)::int AS n FROM app_data d, jsonb_array_elements(CASE WHEN jsonb_typeof(d.value) = 'array' THEN d.value ELSE '[]'::jsonb END) AS x
      WHERE d.boat_id = ${boatId} AND d.key = 'shipments' AND x->>'tripId' IS NOT NULL GROUP BY 1`;
    return new Map(rows.map(r => [r.id, r.n]));
  }
  // Changes the saved list. `change` answers the new list, or { error }.
  async function editTrips(boatId, change){
    for(let i = 0; i < 6; i++){
      const [row] = await sql`SELECT value, floor(extract(epoch FROM updated_at) * 1000000)::bigint::text AS version FROM app_data WHERE boat_id = ${boatId} AND key = 'trips'`;
      const now = row && Array.isArray(row.value) ? row.value : [], next = change(now);
      if(!Array.isArray(next)) return next;
      if(JSON.stringify(next) === JSON.stringify(now)) return { ok: true };
      if(await saveDoc(boatId, 'trips', next, row ? row.version : null, null) !== null) return { ok: true };
    }
    return { error: SEEN };
  }
  const aheadOf = async boatId => (await sql`SELECT days_ahead FROM boats WHERE id = ${boatId}`)[0].days_ahead;
  async function fill(boatId, remake){
    const [plans, used, ahead] = await Promise.all([plansOf(boatId), cargoOn(boatId), aheadOf(boatId)]);
    return editTrips(boatId, trips => plans.length || trips.some(t => t && t.plan) ? rules.planTrips(trips, plans, used, today(), remake, ahead) : trips);
  }
  // Looking at the trips doesn't fill them in every time.
  const filled = new Map();
  async function keepFilled(boatId){
    const key = `${boatId}:${today()}`;
    if(Date.now() - (filled.get(key) || 0) < 600000) return;
    if(filled.size > 5000) filled.clear();
    filled.set(key, Date.now());
    try{ await fill(boatId); }catch(e){ filled.delete(key); console.error('planned trips not filled', e); }
  }

  const showTrip = (t, more) => ({ id: t.id, day: t.date || '', loading: t.loadingTime || '', loadingDay: t.loadingDate || '', leaves: t.departureTime || '', stops: [t.origin, ...(t.destinations || [])], location: t.location || '', active: !!t.active, taking: rules.takesCargo(t), sea: !!t.departed, plan: t.plan || null, ...more });
  // The people of each of these cargo trips: [{ boatId, id, day, leaves }].
  async function crewsOf(organizationId, trips){
    if(!trips.length) return [];
    const rows = await sql`SELECT boat_id, trip_id, crew FROM cargo_crews WHERE boat_id = ANY(${[...new Set(trips.map(t => t.boatId))]}::text[])`;
    const list = trips.map(t => ({ boat_id: t.boatId, day: t.day, leaves: t.leaves || '', crew: (rows.find(r => r.boat_id === t.boatId && r.trip_id === t.id) || {}).crew || null })), aboard = await onTrip(organizationId, list);
    return list.map((t, i) => ({ people: aboard[i], otherCrew: tripCrew.crewChanged(t) }));
  }

  // A customer sent cargo: owner, managers and those of the trip who may accept
  // it are told.
  async function sent(boatId, trip, shipment){
    const [{ org }] = await sql`SELECT organization_id AS org FROM boats WHERE id = ${boatId}`;
    const [{ people }] = await crewsOf(org, [{ boatId, id: trip.id, day: trip.date || '', leaves: trip.departureTime || '' }]);
    notices.cargoSent(org, boatId, shipment, await mayAccept(people.map(p => p.id)));
  }

  function addRoutes(app){
    const base = '/api/cargo/:boatId';
    app.get(base, requireBoat(...EVERYONE), answer(async (req, res) => {
      const { session: s, boatId } = req, org = s.target.boat_org, lead = isLead(s);
      await keepFilled(boatId);
      const [can, plans, [doc], cargo, sees, me] = await Promise.all([allowOf(s, boatId), lead ? plansOf(boatId) : [], sql`SELECT value FROM app_data WHERE boat_id = ${boatId} AND key = 'trips'`, cargoOn(boatId), tripCrew.cargoSeenBy(s, boatId), tripCrew.personOf(s)]);
      const open = rules.soonest((doc && Array.isArray(doc.value) ? doc.value : []).filter(t => t && !t.finished && (!sees || sees(t.id))));
      const crews = await crewsOf(org, open.map(t => ({ boatId, id: t.id, day: t.date || '', leaves: t.departureTime || '' })));
      // Cancelled a short while ago or still to come: these can go after all.
      const since = new Date(Date.parse(today()) - 7 * 864e5).toISOString().slice(0, 10), off = !lead ? [] : (doc && Array.isArray(doc.value) ? doc.value : []).filter(t => t && t.cancelled && (t.date || String(t.finishedAt || '').slice(0, 10)) >= since)
        .sort((a, b) => `${a.date} ${a.departureTime}` < `${b.date} ${b.departureTime}` ? -1 : 1);
      const offCrews = await crewsOf(org, off.map(t => ({ boatId, id: t.id, day: t.date || '', leaves: t.departureTime || '' })));
      const mine = me.id ? await sql`SELECT id, boat_id, boat_name, day, leaves, stops FROM sailings WHERE organization_id = ${org} AND kind = 'cargo' AND boat_id <> ${boatId} AND status IN ('open', 'sea') AND jsonb_exists(crew->'add', ${me.id}) ORDER BY day, leaves LIMIT 20` : [];
      res.json({ ok:true, today: today(), can, ahead: await aheadOf(boatId), plans: plans.filter(p => !p.to || p.to >= today()),
        trips: open.map((t, i) => showTrip(t, { cargo: cargo.get(t.id) || 0, otherCrew: crews[i].otherCrew, ...(lead && { people: crews[i].people }) })),
        cancelled: lead ? off.map((t, i) => showTrip(t, { cancelled: true, people: offCrews[i].people })) : undefined,
        // Finished trips, for the days behind today.
        past: !lead ? undefined : (doc && Array.isArray(doc.value) ? doc.value : []).filter(t => t && t.finished && !t.cancelled && t.date).sort((a, b) => a.date < b.date ? -1 : 1).slice(-200).map(t => showTrip(t, { done: true, cargo: cargo.get(t.id) || 0 })),
        mine: mine.map(t => ({ id: t.id, boatId: t.boat_id, boatName: t.boat_name, day: t.day, leaves: t.leaves, stops: t.stops })) });
    }));

    /* ---------------- Weekly plans ---------------- */
    const isCargo = async boatId => (await sql`SELECT kind FROM boats WHERE id = ${boatId}`)[0].kind === 'cargo';
    app.put(`${base}/ahead`, requireBoat(...LEADS), answer(async (req, res) => {
      const days = req.body && req.body.days;
      if(!DAYS_AHEAD.includes(days) || !(await isCargo(req.boatId))) return no(res, 400, 'Something went wrong. Try again.');
      await sql`UPDATE boats SET days_ahead = ${days} WHERE id = ${req.boatId}`;
      const done = await fill(req.boatId);
      if(done.error) return no(res, 409, done.error);
      res.json({ ok:true });
    }));
    app.put(`${base}/plans/:planId`, requireBoat(...LEADS), answer(async (req, res) => {
      const { boatId } = req, id = req.params.planId, { data, error } = rules.cleanPlan(req.body);
      if(!goodId(id)) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      if(!(await isCargo(boatId))) return no(res, 400, 'This is not a cargo boat.');
      const others = (await plansOf(boatId)).filter(p => p.id !== id);
      if(others.some(p => p.leaves === data.leaves && p.days.some(d => data.days.includes(d)) && (!p.to || p.to >= data.from) && (!data.to || data.to >= p.from))) return no(res, 400, BUSY);
      const saved = await sql`
        INSERT INTO cargo_plans (id, boat_id, data) VALUES (${id}, ${boatId}, ${JSON.stringify(data)}::jsonb)
        ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data WHERE cargo_plans.boat_id = EXCLUDED.boat_id RETURNING id`;
      if(!saved.length) return no(res, 403, 'You don\u2019t have access to this.');
      const done = await fill(boatId, id);
      if(done.error) return no(res, 409, done.error);
      res.json({ ok:true });
    }));
    app.delete(`${base}/plans/:planId`, requireBoat(...LEADS), answer(async (req, res) => {
      const gone = await sql`DELETE FROM cargo_plans WHERE id = ${req.params.planId} AND boat_id = ${req.boatId} RETURNING id`;
      const done = gone.length ? await fill(req.boatId) : {};
      if(done.error) return no(res, 409, done.error);
      res.json({ ok:true });
    }));

    /* ---------------- One trip ---------------- */
    // Answers it, or says that it is gone.
    async function tripOf(req, res){
      const t = await tripCrew.sailing(req.boatId, req.params.tripId);
      if(t && t.kind === 'cargo' && await tripCrew.mayOpen(req, t)) return t;
      no(res, 404, GONE);
      return null;
    }
    app.get(`${base}/trips/:tripId/crew`, requireBoat(...LEADS), answer(async (req, res) => { const t = await tripOf(req, res); if(t) await tripCrew.show(t, res); }));
    app.put(`${base}/trips/:tripId/crew`, requireBoat(...LEADS), answer(async (req, res) => { const t = await tripOf(req, res); if(t) await tripCrew.change(t, req, res); }));
    // Changes this one trip in the list while it has not left.
    async function editOne(t, res, change){
      const cargo = await cargoOn(t.boat_id);
      let why = '';
      const done = await editTrips(t.boat_id, trips => {
        const now = trips.find(x => x && x.id === t.id);
        why = !now ? GONE : now.finished ? 'This trip has ended.' : now.departed ? 'This trip has already left.' : '';
        return why ? { error: why } : change(trips, now, cargo.get(t.id) || 0);
      });
      if(done.error) no(res, 409, done.error);
      return !done.error;
    }
    app.put(`${base}/trips/:tripId/time`, requireBoat(...LEADS), answer(async (req, res) => {
      const t = await tripOf(req, res);
      if(!t) return;
      const { data, error } = rules.cleanMove(req.body, today());
      if(error) return no(res, 400, error);
      const ok = await editOne(t, res, (trips, now) => trips.some(x => x && x !== now && !x.finished && x.date === data.day && x.departureTime === data.leaves) ? { error: BUSY }
        : trips.map(x => x === now ? { ...x, date: data.day, departureTime: data.leaves, loadingTime: data.loading, loadingDate: data.loadingDay } : x));
      if(!ok) return;
      await fill(t.boat_id);
      if(t.day !== data.day || t.leaves !== data.leaves) notices.changed(t, [], req.session, t.day === data.day ? data.leaves : `${data.leaves} on ${notices.dayWord(data.day)}`);
      res.json({ ok:true });
    }));
    app.post(`${base}/trips/:tripId/cancel`, requireBoat(...LEADS), answer(async (req, res) => {
      const t = await tripOf(req, res);
      if(!t) return;
      if(t.status === 'cancelled') return res.json({ ok:true });
      const ok = await editOne(t, res, (trips, now, cargo) => cargo ? { error: 'This trip has cargo. Take the cargo off first, or change the day.' }
        : rules.nextUp(trips.map(x => x === now ? { ...x, active: false, finished: true, cancelled: true, finishedAt: new Date().toISOString() } : x)));
      if(!ok) return;
      await fill(t.boat_id);
      notices.changed(t, [], req.session);
      res.json({ ok:true });
    }));
    // A cancelled trip goes after all, with the same people, at its own time or
    // at another one.
    app.post(`${base}/trips/:tripId/reschedule`, requireBoat(...LEADS), answer(async (req, res) => {
      const t = await tripOf(req, res), b = req.body || {};
      if(!t) return;
      const { data, error } = b.day ? rules.cleanMove(b, today()) : { data: null };
      if(error) return no(res, 400, error);
      const plans = await plansOf(t.boat_id);
      let on = null;
      const done = await editTrips(t.boat_id, trips => {
        const now = trips.find(x => x && x.id === t.id), to = data || (now && { day: now.date || '', leaves: now.departureTime || '', loading: now.loadingTime || '', loadingDay: now.loadingDate || '' });
        on = null;
        if(!now) return { error: GONE };
        if(!now.finished && (now.date || '') === to.day && (now.departureTime || '') === to.leaves) return trips; // sent again after the answer was lost
        if(!now.cancelled) return { error: 'This trip is not cancelled.' };
        if(to.day && (to.leaves ? leavesAt(to) <= Date.now() : to.day < today())) return { error: PASSED };
        if(to.day && to.leaves && trips.some(x => x && !x.finished && x.date === to.day && x.departureTime === to.leaves)) return { error: BUSY };
        const { finished, cancelled, finishedAt, picked, loadingAt, plan, ...rest } = now;
        on = to;
        // Its weekly plan may be gone by now: then it stands on its own.
        return rules.nextUp(trips.map(x => x === now ? { ...rest, ...(plans.some(p => p.id === plan) ? { plan } : { waits: true }), active: false, date: to.day, departureTime: to.leaves, loadingTime: to.loading, loadingDate: to.loadingDay } : x));
      });
      if(done.error) return no(res, 409, done.error);
      if(on){ await fill(t.boat_id); notices.again({ ...t, day: on.day, leaves: on.leaves }, req.session); }
      res.json({ ok:true, id: t.id });
    }));
    // Cargo from a customer is accepted, by somebody of that trip who may.
    app.post(`${base}/shipments/:id/accept`, auth.requireBoatOrGuest(tripCrew.standsIn, ...EVERYONE), createNeeds(allowOf)('accept'), answer(async (req, res) => {
      const s = req.session, id = String(req.params.id), boatId = req.boatId, sees = await tripCrew.cargoSeenBy(s, boatId);
      const [row] = await sql`SELECT x - 'photo' AS x FROM app_data, jsonb_array_elements(value) AS x WHERE boat_id = ${boatId} AND key = 'shipments' AND x->>'id' = ${id}`;
      if(!row || (sees && !sees(row.x.tripId))) return no(res, 404, 'This cargo is not there any more.');
      const said = x => ({ ok:true, acceptedBy: x.acceptedBy, acceptedRole: x.acceptedRole, acceptedAt: x.acceptedAt });
      if(!row.x.asked) return res.json(said(row.x)); // somebody was faster
      const [doc] = await sql`SELECT value FROM app_data WHERE boat_id = ${boatId} AND key = 'trips'`, trip = ((doc && doc.value) || []).find(t => t && t.id === row.x.tripId);
      if(!rules.takesCargo(trip)) return no(res, 409, 'This trip is not taking cargo any more.');
      const me = s.role === 'staff' ? await tripCrew.personOf(s) : null, by = JSON.stringify({ acceptedBy: (me && me.name) || '', acceptedRole: s.role, acceptedAt: new Date().toISOString() });
      await sql`
        UPDATE app_data SET updated_at = clock_timestamp(), value = (
          SELECT jsonb_agg(CASE WHEN x->>'id' = ${id} AND x->'asked' = 'true'::jsonb THEN (x - 'asked') || ${by}::jsonb ELSE x END ORDER BY n) FROM jsonb_array_elements(value) WITH ORDINALITY AS e(x, n))
        WHERE boat_id = ${boatId} AND key = 'shipments'`;
      const [now] = await sql`SELECT x - 'photo' AS x FROM app_data, jsonb_array_elements(value) AS x WHERE boat_id = ${boatId} AND key = 'shipments' AND x->>'id' = ${id}`;
      res.json(now ? said(now.x) : { ok:true });
    }));
    // Loading starts: this trip takes cargo now, also when it isn't the next one.
    app.post(`${base}/trips/:tripId/use`, requireBoat(...LEADS), answer(async (req, res) => {
      const t = await tripOf(req, res);
      if(t && await editOne(t, res, (trips, now) => !now.loadingAt && rules.tooEarly(now) ? { error: rules.tooEarly(now) } : trips.map(x => x === now ? { ...x, active: true, picked: true, loadingAt: x.loadingAt || new Date().toISOString() } : x && x.active ? { ...x, active: false } : x))){
        const [now] = (await sql`SELECT x FROM app_data, jsonb_array_elements(value) AS x WHERE boat_id = ${t.boat_id} AND key = 'trips' AND x->>'id' = ${t.id}`).map(r => r.x);
        if(now) notices.cargo(t.organization_id, t.boat_id, [{ trip: now, what: 'loading' }], req.session);
        res.json({ ok:true });
      }
    }));
  }

  return { ensureSchema, addRoutes, keepFilled, crewsOf, sent };
};
