// Planned trips of cargo boats: weekly plans, the coming trips, who sails them,
// and changing or cancelling one. The trips themselves are the boat's saved
// list (/api/data/<boat>/trips), which the Trip and Cargo pages work with.
const rules = require('./cargo-rules');
const { maldivesDay } = require('./fleet-rules');
const { LEADS, EVERYONE, answer, no, goodId, isLead } = require('./api-tools');

const GONE = 'This trip is not there any more.', BUSY = 'This boat already has a trip at that time.', SEEN = 'Someone else just changed this. Look at it again.';

module.exports = function createCargo({ sql, auth, allowOf, onTrip, tripCrew, notices, saveDoc }){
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
  async function fill(boatId, remake){
    const [plans, used] = await Promise.all([plansOf(boatId), cargoOn(boatId)]);
    return editTrips(boatId, trips => plans.length || trips.some(t => t && t.plan) ? rules.planTrips(trips, plans, used, today(), remake) : trips);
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

  const showTrip = (t, more) => ({ id: t.id, day: t.date || '', loading: t.loadingTime || '', leaves: t.departureTime || '', stops: [t.origin, ...(t.destinations || [])], location: t.location || '', active: !!t.active, sea: !!t.departed, plan: t.plan || null, ...more });
  // The people of each of these cargo trips: [{ boatId, id, day, leaves }].
  async function crewsOf(organizationId, trips){
    if(!trips.length) return [];
    const rows = await sql`SELECT boat_id, trip_id, crew FROM cargo_crews WHERE boat_id = ANY(${[...new Set(trips.map(t => t.boatId))]}::text[])`;
    const list = trips.map(t => ({ boat_id: t.boatId, day: t.day, leaves: t.leaves || '', crew: (rows.find(r => r.boat_id === t.boatId && r.trip_id === t.id) || {}).crew || null })), aboard = await onTrip(organizationId, list);
    return list.map((t, i) => ({ people: aboard[i], otherCrew: tripCrew.crewChanged(t) }));
  }

  function addRoutes(app){
    const base = '/api/cargo/:boatId';
    app.get(base, requireBoat(...EVERYONE), answer(async (req, res) => {
      const { session: s, boatId } = req, org = s.target.boat_org, lead = isLead(s);
      await keepFilled(boatId);
      const [can, plans, [doc], cargo, sees, me] = await Promise.all([allowOf(s, boatId), lead ? plansOf(boatId) : [], sql`SELECT value FROM app_data WHERE boat_id = ${boatId} AND key = 'trips'`, cargoOn(boatId), tripCrew.cargoSeenBy(s, boatId), tripCrew.personOf(s)]);
      const open = rules.soonest((doc && Array.isArray(doc.value) ? doc.value : []).filter(t => t && !t.finished && (!sees || sees(t.id))));
      const crews = await crewsOf(org, open.map(t => ({ boatId, id: t.id, day: t.date || '', leaves: t.departureTime || '' })));
      const mine = me.id ? await sql`SELECT id, boat_id, boat_name, day, leaves, stops FROM sailings WHERE organization_id = ${org} AND kind = 'cargo' AND boat_id <> ${boatId} AND status IN ('open', 'sea') AND jsonb_exists(crew->'add', ${me.id}) ORDER BY day, leaves LIMIT 20` : [];
      res.json({ ok:true, today: today(), can, plans: plans.filter(p => !p.to || p.to >= today()),
        trips: open.map((t, i) => showTrip(t, { cargo: cargo.get(t.id) || 0, otherCrew: crews[i].otherCrew, ...(lead && { people: crews[i].people }) })),
        mine: mine.map(t => ({ id: t.id, boatId: t.boat_id, boatName: t.boat_name, day: t.day, leaves: t.leaves, stops: t.stops })) });
    }));

    /* ---------------- Weekly plans ---------------- */
    const isCargo = async boatId => (await sql`SELECT kind FROM boats WHERE id = ${boatId}`)[0].kind === 'cargo';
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
        : trips.map(x => x === now ? { ...x, date: data.day, departureTime: data.leaves, loadingTime: data.loading } : x));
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
    // This trip takes cargo now, though it isn't the next one.
    app.post(`${base}/trips/:tripId/use`, requireBoat(...LEADS), answer(async (req, res) => {
      const t = await tripOf(req, res);
      if(t && await editOne(t, res, (trips, now) => trips.map(x => x === now ? { ...x, active: true, picked: true } : x && x.active ? { ...x, active: false } : x))) res.json({ ok:true });
    }));
  }

  return { ensureSchema, addRoutes, keepFilled, crewsOf };
};
