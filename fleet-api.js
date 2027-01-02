// Fleet addresses: the boat list, and each boat's fuel, engine hours,
// faults, repairs and papers. What counts as right, unusual or due is
// decided in fleet-rules.js.
//
// One row per entry, so two people saving at once both keep theirs. The
// phone chooses the entry's id: if it loses the answer and sends the same
// entry again, it is still saved once.
const rules = require('./fleet-rules');
const { seatList } = require('./booking-rules'), { takesCargo } = require('./cargo-rules');
const { LEADS, EVERYONE, answer, no, madeByKey, isLead, goodId, photoOf, createNames, NOT_ALLOWED } = require('./api-tools');

module.exports = function createFleet({ sql, auth, encryptField, decryptField, speedStatus, speedWaiting, cargoTrips, crewOf, everyone, allowOf }){
  const { requireBoat, requireOwner } = auth;

  // Adds what this version needs and changes nothing that already exists.
  async function ensureSchema(){
    await sql`ALTER TABLE boats ADD COLUMN IF NOT EXISTS fleet JSONB`;
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS setup_done_at TIMESTAMPTZ`;
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS app_parts JSONB`; // what is switched off: { agents: false }
    await sql`
      CREATE TABLE IF NOT EXISTS fleet_entries (
        id           TEXT PRIMARY KEY,
        boat_id      TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
        kind         TEXT NOT NULL,
        at           TIMESTAMPTZ NOT NULL,
        data         JSONB NOT NULL,
        photo        TEXT,
        closed_at    TIMESTAMPTZ,
        made_by      TEXT NOT NULL,
        made_by_key  TEXT NOT NULL,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        version      INTEGER NOT NULL DEFAULT 1
      )`;
    await sql`CREATE INDEX IF NOT EXISTS fleet_entries_boat_idx ON fleet_entries (boat_id, kind, at DESC)`;
  }

  const today = () => rules.maldivesDay(Date.now());
  const nameOf = createNames(sql);

  // The last reading before `at`, leaving one entry out when it is being corrected.
  async function readingBefore(boatId, at, exceptId){
    const rows = await sql`
      SELECT data->'hours' AS hours, at FROM fleet_entries
      WHERE boat_id = ${boatId} AND kind IN ('fuel', 'hours') AND data ? 'hours' AND at <= ${at}::timestamptz AND id <> ${exceptId || ''}
      ORDER BY at DESC, created_at DESC LIMIT 1`;
    return rows.length ? { hours: rows[0].hours, at: new Date(rows[0].at).getTime() } : null;
  }
  const lastReading = async boatId => {
    const r = await readingBefore(boatId, new Date().toISOString());
    return r && r.hours;
  };
  async function usualPrice(boatId, exceptId){
    const rows = await sql`
      SELECT sum((data->>'total')::numeric) / sum((data->>'litres')::numeric) AS price FROM (
        SELECT data FROM fleet_entries WHERE boat_id = ${boatId} AND kind = 'fuel' AND id <> ${exceptId || ''} ORDER BY at DESC LIMIT 5
      ) AS last`;
    return rows[0].price === null ? null : Number(rows[0].price);
  }
  async function unusual(boatId, kind, data, at, exceptId){
    if(data.hours){
      const last = await readingBefore(boatId, new Date(at).toISOString(), exceptId);
      const wrong = rules.checkHours(last, { hours: data.hours, replaced: data.replaced, at });
      if(wrong) return { check: wrong, last: last.hours };
    }
    if(kind === 'fuel'){
      const usual = await usualPrice(boatId, exceptId);
      if(rules.checkFuel(data, usual)) return { check: 'price' };
    }
    return null;
  }

  // The fault or repair keeping this boat in, or null. Used by server.js
  // before it saves a departure.
  async function stoppedBy(boatId){
    const rows = await sql`
      SELECT kind, data->>'what' AS what FROM fleet_entries
      WHERE boat_id = ${boatId} AND kind IN ('fault', 'repair') AND closed_at IS NULL AND data->>'stops' = 'true'
      ORDER BY kind, at LIMIT 1`;
    return rows[0] || null;
  }

  const show = (row, session) => ({
    id: row.id, kind: row.kind, at: row.at, data: row.data, by: row.made_by, closedAt: row.closed_at,
    version: row.version, hasPhoto: row.has_photo, mine: row.made_by_key === madeByKey(session), canEdit: mayChange(session, row),
  });
  // Staff may put right their own entry on the day they made it, but can't
  // take back a "should not sail" fault or touch one that was cleared.
  function mayChange(session, row){
    if(isLead(session)) return true;
    return ['fuel', 'hours', 'fault'].includes(row.kind) && row.made_by_key === madeByKey(session) && !row.closed_at
      && !(row.kind === 'fault' && row.data.stops) && rules.maldivesDay(new Date(row.created_at).getTime()) === today();
  }

  // Everything the list shows for each of these boats.
  async function overview(boats, organizationId, owner = true){
    const ids = boats.map(b => b.id), day = today(), monthStart = `${day.slice(0, 7)}-01T00:00:00+05:00`;
    const speed = boats.filter(b => b.kind === 'speedboat').map(b => b.id);
    await Promise.all(boats.filter(b => b.kind !== 'speedboat').map(b => cargoTrips.keepFilled(b.id)));
    const [asked, docs, open, fuel, hours, month, trips] = await Promise.all([
      // Leave to approve. People without a boat, and managers, ask the owner.
      sql`SELECT COALESCE(p.boat_id, ${ids[0] || null}::text) AS boat_id, count(*)::int AS n FROM staff_leave l JOIN staff_people p ON p.id = l.person_id
          WHERE p.organization_id = ${organizationId} AND p.left_at IS NULL AND l.status = 'waiting' AND (${owner}::boolean OR (p.boat_id IS NOT NULL AND p.login_role IS DISTINCT FROM 'manager')) GROUP BY 1`,
      sql`SELECT boat_id, key, CASE WHEN key = 'settings' THEN value->'pendingStaff' ELSE value END AS value FROM app_data WHERE boat_id = ANY(${ids}::text[]) AND key IN ('trips', 'settings')`,
      sql`SELECT boat_id, kind, data FROM fleet_entries WHERE boat_id = ANY(${ids}::text[]) AND (kind = 'paper' OR (kind IN ('fault', 'repair') AND closed_at IS NULL)) ORDER BY at`,
      sql`SELECT DISTINCT ON (boat_id) boat_id, at, data->'litres' AS litres FROM fleet_entries WHERE boat_id = ANY(${ids}::text[]) AND kind = 'fuel' ORDER BY boat_id, at DESC, created_at DESC`,
      sql`SELECT DISTINCT ON (boat_id) boat_id, at, data->'hours' AS hours FROM fleet_entries WHERE boat_id = ANY(${ids}::text[]) AND kind IN ('fuel', 'hours') AND data ? 'hours' ORDER BY boat_id, at DESC, created_at DESC`,
      sql`SELECT boat_id, sum((data->>'litres')::numeric)::float8 AS litres, sum((data->>'total')::numeric)::float8 AS total FROM fleet_entries WHERE boat_id = ANY(${ids}::text[]) AND kind = 'fuel' AND at >= ${monthStart}::timestamptz GROUP BY boat_id`,
      speed.length ? speedStatus(speed) : {},
    ]);
    const tripsOf = b => b.kind === 'speedboat' ? trips[b.id] || { status: 'free', trip: null, trips: [] } : rules.tripStatus((docs.find(d => d.boat_id === b.id && d.key === 'trips') || {}).value, day);
    const going = Object.fromEntries(boats.map(b => [b.id, tripsOf(b)]));
    // Who sails each cargo trip; speedStatus says it for speedboats.
    const cargo = boats.filter(b => b.kind !== 'speedboat').flatMap(b => going[b.id].trips.map(t => ({ boatId: b.id, id: t.id, day: t.day, leaves: t.leaves, t }))), aboard = await cargoTrips.crewsOf(organizationId, cargo);
    cargo.forEach(({ t }, i) => Object.assign(t, { otherCrew: aboard[i].otherCrew, crew: aboard[i].people.filter(p => ['captain', 'crew', 'engineer'].includes(p.job)).map(p => ({ name: p.name, job: p.job, away: p.away })) }));
    // Who is on each boat, and who of them is away on the days it goes.
    const crews = await crewOf(organizationId, Object.fromEntries(ids.map(id => { const days = going[id].trips.map(t => t.sea || !t.day || t.day < day ? day : t.day); return [id, days.length ? days : [day]]; })));
    return boats.map(b => {
      const mine = rows => rows.filter(r => r.boat_id === b.id);
      const of = kind => mine(open).filter(r => r.kind === kind).map(r => r.data);
      const doc = key => { const d = mine(docs).find(r => r.key === key); return d ? d.value : null; };
      const lastFuel = mine(fuel)[0], reading = mine(hours)[0], sum = mine(month)[0], waiting = doc('settings');
      const now = reading ? reading.hours : null, faults = of('fault'), repairs = of('repair');
      const service = rules.nextService(b.fleet, now, day), stop = rules.stoppedBy(faults, repairs);
      return {
        id: b.id, name: b.name, kind: b.kind, details: b.fleet || {}, ...going[b.id], crew: crews[b.id], seats: seatList(b.seats).length,
        stopped: stop && stop.what, openFaults: faults.length, repairs: repairs.length,
        lastFuel: lastFuel ? { litres: lastFuel.litres, at: lastFuel.at } : null, hours: now, hoursAt: reading ? reading.at : null,
        month: { litres: sum ? sum.litres : 0, total: sum ? sum.total : 0 }, service,
        attention: rules.needsAttention({ faults, repairs, papers: of('paper'), service, waitingStaff: Array.isArray(waiting) ? waiting.length : 0, waitingLeave: (mine(asked)[0] || { n: 0 }).n }, day),
      };
    });
  }

  // The first screen starts with what waits for somebody: the speedboats' tickets
  // and money, and customers' cargo that no boat has accepted yet.
  async function todo(boats, organizationId, boatId){
    const cargo = boats.filter(b => b.kind !== 'speedboat').map(b => b.id);
    const [speed, asked, trips] = await Promise.all([
      boats.some(b => b.kind === 'speedboat') ? speedWaiting(organizationId, boatId) : [],
      cargo.length ? sql`SELECT boat_id, x->>'tripId' AS trip_id FROM app_data, jsonb_array_elements(CASE WHEN jsonb_typeof(value) = 'array' THEN value ELSE '[]'::jsonb END) AS x WHERE boat_id = ANY(${cargo}::text[]) AND key = 'shipments' AND x->'asked' = 'true'::jsonb` : [],
      cargo.length ? sql`SELECT boat_id, value FROM app_data WHERE boat_id = ANY(${cargo}::text[]) AND key = 'trips'` : [],
    ]);
    const open = a => takesCargo(((trips.find(d => d.boat_id === a.boat_id) || {}).value || []).find(t => t && t.id === a.trip_id)), waits = asked.filter(open);
    return [...speed, ...cargo.map(id => ({ code: 'cargo', boatId: id, n: waits.filter(a => a.boat_id === id).length })).filter(x => x.n)];
  }

  function addRoutes(app){
    app.get('/api/fleet', requireOwner, answer(async (req, res) => {
      const boats = await sql`SELECT id, name, kind, fleet, seats FROM boats WHERE organization_id = ${req.session.organizationId} AND status <> 'suspended' ORDER BY created_at`;
      const [all, waits] = await Promise.all([overview(boats, req.session.organizationId), todo(boats, req.session.organizationId, null)]);
      res.json({ ok:true, boats: all, todo: waits });
    }));

    // What the owner has filled in, for Setup. Only whether it is there.
    app.get('/api/fleet/setup', requireOwner, answer(async (req, res) => {
      const org = req.session.organizationId, boats = await sql`SELECT id, name, kind, fleet, seats FROM boats WHERE organization_id = ${org} AND status <> 'suspended' ORDER BY created_at`, ids = boats.map(b => b.id);
      const [[o], docs, papers, plans, times, [routes], agents, staff] = await Promise.all([
        sql`SELECT company_named, contact_number, bank_account_number, setup_done_at, board_mins FROM organizations WHERE id = ${org}`,
        sql`SELECT boat_id, bool_or(key = 'rates' AND jsonb_typeof(value) = 'array' AND value <> '[]'::jsonb) AS prices, bool_or(key = 'settings' AND COALESCE(value->'tripDefaults'->>'trackingLink', '') <> '') AS tracking,
              bool_or(key = 'settings' AND COALESCE(value->>'bankAccountNumber', '') <> '') AS bank FROM app_data WHERE boat_id = ANY(${ids}::text[]) AND key IN ('rates', 'settings') GROUP BY boat_id`,
        sql`SELECT DISTINCT boat_id FROM fleet_entries WHERE boat_id = ANY(${ids}::text[]) AND kind = 'paper'`,
        sql`SELECT DISTINCT boat_id FROM cargo_plans WHERE boat_id = ANY(${ids}::text[])`,
        sql`SELECT DISTINCT boat_id FROM speed_schedules WHERE boat_id = ANY(${ids}::text[]) AND (to_day IS NULL OR to_day >= ${today()})`,
        sql`SELECT count(*)::int AS n FROM speed_routes WHERE organization_id = ${org} AND NOT gone`,
        sql`SELECT COALESCE(a.type, l.type) AS type, COALESCE(NULLIF(a.business, ''), NULLIF(l.business, ''), l.mobile) AS name FROM agent_links l LEFT JOIN agents a ON a.mobile = l.mobile WHERE l.organization_id = ${org} AND l.status <> 'gone' ORDER BY l.created_at`,
        everyone(org),
      ]);
      const has = (rows, id) => rows.some(r => r.boat_id === id), doc = id => docs.find(d => d.boat_id === id) || {};
      res.json({
        ok:true, closed: !!o.setup_done_at, routes: routes.n, boardMins: o.board_mins, agents,
        people: staff.filter(p => !p.leftAt).map(p => ({ id: p.id, name: p.name, boatId: p.boatId, job: p.loginRole === 'manager' ? 'manager' : p.job, signIn: !!p.loginKey })),
        // Boats without an account of their own use the company's.
        company: { named: !!o.company_named, number: !!o.contact_number, bank: !!o.bank_account_number || (boats.length > 0 && boats.every(b => doc(b.id).bank)) },
        boats: boats.map(b => ({
          id: b.id, name: b.name, kind: b.kind, seats: seatList(b.seats).length, details: ['registration', 'length', 'every', 'serviceAt', 'serviceOn'].some(k => b.fleet && b.fleet[k]), papers: has(papers, b.id), times: has(b.kind === 'speedboat' ? times : plans, b.id),
          prices: !!doc(b.id).prices, tracking: !!doc(b.id).tracking,
        })),
      });
    }));

    // The owner is finished with Setup: it is not shown again, on any phone.
    app.post('/api/fleet/setup/done', requireOwner, answer(async (req, res) => {
      await sql`UPDATE organizations SET setup_done_at = COALESCE(setup_done_at, now()) WHERE id = ${req.session.organizationId}`;
      res.json({ ok:true });
    }));

    // What the company uses of the app (fleet/features.js). Off only hides it,
    // so what others still use can't be switched off.
    app.put('/api/fleet/parts', requireOwner, answer(async (req, res) => {
      const org = req.session.organizationId, list = Object.entries(req.body || {}).filter(([k]) => rules.APP_PARTS.includes(k));
      if(!list.length || list.some(([, v]) => typeof v !== 'boolean')) return no(res, 400, 'Something went wrong. Try again.');
      const data = Object.fromEntries(list);
      if(data.agents === false && (await sql`SELECT 1 FROM agent_links WHERE organization_id = ${org} AND status <> 'gone' LIMIT 1`).length) return no(res, 409, 'You have agents who sell your tickets. Remove them first.');
      if(data.hire === false && (await sql`SELECT 1 FROM organizations WHERE id = ${org} AND hire->>'on' = 'true'`).length) return no(res, 409, 'You take private hires now. Switch that off first, in the private hire settings.');
      const [o] = await sql`UPDATE organizations SET app_parts = COALESCE(app_parts, '{}'::jsonb) || ${JSON.stringify(data)}::jsonb WHERE id = ${org} RETURNING app_parts`;
      res.json({ ok:true, parts: rules.appParts(o.app_parts) });
    }));

    app.get('/api/fleet/:boatId', requireBoat(...EVERYONE), answer(async (req, res) => {
      const { session, boatId } = req;
      if(!isLead(session)){
        const [stop, boats, hours, entries, allow] = await Promise.all([
          stoppedBy(boatId), sql`SELECT name, kind, fleet FROM boats WHERE id = ${boatId}`, lastReading(boatId),
          sql`SELECT *, false AS has_photo FROM fleet_entries WHERE boat_id = ${boatId} AND made_by_key = ${madeByKey(session)} ORDER BY at DESC, created_at DESC LIMIT 20`,
          allowOf(session, boatId),
        ]);
        return res.json({ ok:true, boat: { allow, id: boatId, name: boats[0].name, kind: boats[0].kind, stopped: stop && stop.what, hours, details: { engines: (boats[0].fleet && boats[0].fleet.engines) || 1 } }, entries: entries.map(e => show(e, session)) });
      }
      const [boats, entries] = await Promise.all([
        sql`SELECT b.id, b.name, b.kind, b.fleet, b.seats, o.owner_type FROM boats b JOIN organizations o ON o.id = b.organization_id WHERE b.id = ${boatId}`,
        // Open faults, unfinished repairs and papers always; the latest of the rest.
        sql`SELECT * FROM (
              SELECT id, kind, at, data, closed_at, made_by, made_by_key, created_at, version, photo IS NOT NULL AS has_photo,
                     row_number() OVER (PARTITION BY kind ORDER BY at DESC, created_at DESC) AS n
              FROM fleet_entries WHERE boat_id = ${boatId}) AS e
            WHERE n <= 60 OR kind = 'paper' OR (kind IN ('fault', 'repair') AND closed_at IS NULL)
            ORDER BY at DESC, created_at DESC`,
      ]);
      const [[boat], waits] = await Promise.all([overview(boats, session.target.boat_org, session.role === 'owner'), todo(boats, session.target.boat_org, boatId)]);
      res.json({ ok:true, todo: waits, boat: { ...boat, ownerType: boats[0].owner_type }, entries: entries.map(e => show(e, session)) });
    }));

    app.put('/api/fleet/:boatId/details', requireBoat('owner'), answer(async (req, res) => {
      const { data, error } = rules.cleanDetails(req.body);
      if(error) return no(res, 400, error);
      const now = (await sql`SELECT seats FROM boats WHERE id = ${req.boatId}`)[0];
      if(seatList(now.seats).length > (data.passengers || 0)) return no(res, 400, 'The boat has more seats than that. Take seats out first.');
      await sql`UPDATE boats SET fleet = ${JSON.stringify(data)}::jsonb WHERE id = ${req.boatId}`;
      res.json({ ok:true });
    }));

    app.post('/api/fleet/:boatId/entries', requireBoat(...EVERYONE), answer(async (req, res) => {
      const { session, boatId } = req, { id, kind, confirm } = req.body || {};
      if(!goodId(id) || !rules.KINDS.includes(kind)) return no(res, 400, 'Something went wrong. Try again.');
      if(!isLead(session) && !['fuel', 'hours', 'fault'].includes(kind)) return no(res, 403, 'Only the owner or a manager can change this.');
      if(['fuel', 'hours'].includes(kind) && !(await allowOf(session, boatId)).fuel) return no(res, 403, NOT_ALLOWED);
      const { data, error } = rules.cleanEntry(kind, req.body.data);
      if(error) return no(res, 400, error);
      const photo = photoOf(req.body.photo, kind === 'paper');
      if(photo === false) return no(res, 400, 'That photo can\u2019t be used. Try another one.');
      const saved = await sql`SELECT boat_id FROM fleet_entries WHERE id = ${id}`;
      if(saved.length) return saved[0].boat_id === boatId ? res.json({ ok:true }) : no(res, 409, 'Something went wrong. Try again.');
      // When it was made, by the phone's clock; never in the future.
      const made = Date.parse(req.body.at), now = Date.now(), at = made <= now && made > now - 366 * 86400000 ? made : now;
      const odd = await unusual(boatId, kind, data, at);
      if(odd && confirm !== true) return res.json({ ok:false, ...odd });
      if(odd) data.check = odd.check;
      const before = data.replaced ? await readingBefore(boatId, new Date(at).toISOString()) : null;
      const added = await sql`
        INSERT INTO fleet_entries (id, boat_id, kind, at, data, photo, made_by, made_by_key)
        VALUES (${id}, ${boatId}, ${kind}, ${new Date(at).toISOString()}::timestamptz, ${JSON.stringify(data)}::jsonb, ${photo ? encryptField(photo, boatId) : null}, ${await nameOf(session, boatId)}, ${madeByKey(session)})
        ON CONFLICT (id) DO NOTHING RETURNING id`;
      if(added.length && before) await changeDetails(boatId, d => rules.afterNewMeter(d, before.hours, data.hours));
      res.json({ ok:true });
    }));

    app.put('/api/fleet/:boatId/entries/:entryId', requireBoat(...EVERYONE), answer(async (req, res) => {
      const { session, boatId } = req, { confirm, version } = req.body || {};
      const row = await find(boatId, req.params.entryId);
      if(!row) return no(res, 404, 'This entry is no longer here.');
      if(!mayChange(session, row)) return no(res, 403, 'Only the owner or a manager can change this.');
      const { data, error } = rules.cleanEntry(row.kind, req.body.data);
      if(error) return no(res, 400, error);
      const photo = photoOf(req.body.photo, row.kind === 'paper');
      if(photo === false) return no(res, 400, 'That photo can\u2019t be used. Try another one.');
      if(row.kind === 'hours' && row.data.replaced) data.replaced = true; // it already moved the service count
      else delete data.replaced;
      const odd = await unusual(boatId, row.kind, data, new Date(row.at).getTime(), row.id);
      if(odd && confirm !== true) return res.json({ ok:false, ...odd });
      if(odd) data.check = odd.check;
      const keep = req.body.photo === undefined;
      const changed = await sql`
        UPDATE fleet_entries SET data = ${JSON.stringify(data)}::jsonb, version = version + 1,
          photo = CASE WHEN ${keep}::boolean THEN photo ELSE ${photo ? encryptField(photo, boatId) : null}::text END
        WHERE id = ${row.id} AND boat_id = ${boatId} AND version = ${Number(version) || 0}::int RETURNING id`;
      if(!changed.length) return no(res, 409, 'Someone else just changed this. Look at it again.');
      res.json({ ok:true });
    }));

    app.delete('/api/fleet/:boatId/entries/:entryId', requireBoat(...EVERYONE), answer(async (req, res) => {
      const row = await find(req.boatId, req.params.entryId);
      if(!row) return res.json({ ok:true });
      if(!mayChange(req.session, row)) return no(res, 403, 'Only the owner or a manager can change this.');
      await sql`DELETE FROM fleet_entries WHERE id = ${row.id} AND boat_id = ${req.boatId}`;
      res.json({ ok:true });
    }));

    // Clears a fault, or finishes a repair together with the fault it was for.
    app.post('/api/fleet/:boatId/entries/:entryId/close', requireBoat(...LEADS), answer(async (req, res) => {
      const { boatId } = req;
      const closed = await sql`
        UPDATE fleet_entries SET closed_at = now(), version = version + 1
        WHERE id = ${req.params.entryId} AND boat_id = ${boatId} AND kind IN ('fault', 'repair') AND closed_at IS NULL RETURNING kind, data`;
      if(closed.length && closed[0].kind === 'repair'){
        const { faultId, service } = closed[0].data;
        if(faultId) await sql`UPDATE fleet_entries SET closed_at = now(), version = version + 1 WHERE id = ${faultId} AND boat_id = ${boatId} AND kind = 'fault' AND closed_at IS NULL`;
        if(service){ const hours = await lastReading(boatId); await changeDetails(boatId, d => rules.afterService(d, hours)); }
      }
      res.json({ ok:true });
    }));

    app.get('/api/fleet/:boatId/entries/:entryId/photo', requireBoat(...LEADS), answer(async (req, res) => {
      const rows = await sql`SELECT photo FROM fleet_entries WHERE id = ${req.params.entryId} AND boat_id = ${req.boatId}`;
      if(!rows.length || !rows[0].photo) return no(res, 404, 'There is no photo.');
      res.json({ ok:true, photo: decryptField(rows[0].photo, req.boatId) });
    }));
  }

  const find = async (boatId, id) => (await sql`SELECT id, kind, at, data, closed_at, made_by_key, created_at FROM fleet_entries WHERE id = ${id} AND boat_id = ${boatId}`)[0];
  async function changeDetails(boatId, change){
    const rows = await sql`SELECT fleet FROM boats WHERE id = ${boatId}`;
    await sql`UPDATE boats SET fleet = ${JSON.stringify(change(rows[0].fleet))}::jsonb WHERE id = ${boatId}`;
  }
  return { ensureSchema, addRoutes, stoppedBy };
};
