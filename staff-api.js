// Staff addresses: one list of people for all of an owner's boats, their
// days, leave, papers and pay. What may be saved and how a payslip is worked
// out is decided in staff-rules.js.
//
// An owner sees everybody. A manager sees the people of their own boat and
// their pay (only the owner changes it). Everyone else sees their own days and
// leave, and no pay, not even their own.
const crypto = require('crypto');
const access = require('./access');
const rules = require('./staff-rules');
const { maldivesDay, day: dateOf } = require('./fleet-rules');
const { LEADS, EVERYONE, answer, no, goodId, photoOf, createNames } = require('./api-tools');
const { elsewhereAt, leavesAt } = require('./crew-elsewhere');

module.exports = function createStaff({ sql, elsewhere, auth, logins, encryptField, decryptField, hashSecret, verifySecret, tripsDone, placesChanged, leftBoat, atSea, seaWords, keepOn, joinedBoat, fillTrips, notices, forgetPhones }){
  const { requireBoat } = auth;
  const nameOf = createNames(sql);
  const today = () => maldivesDay(Date.now());

  async function ensureSchema(){
    await sql`
      CREATE TABLE IF NOT EXISTS staff_people (
        id               TEXT PRIMARY KEY,
        organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        boat_id          TEXT REFERENCES boats(id) ON DELETE SET NULL,
        name             TEXT NOT NULL,
        mobile           TEXT NOT NULL DEFAULT '',
        job              TEXT NOT NULL,
        login_boat       TEXT,
        login_role       TEXT,
        login_key        TEXT,
        pay              JSONB,
        left_at          TIMESTAMPTZ,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`ALTER TABLE staff_people ADD COLUMN IF NOT EXISTS allow JSONB`;
    // Their line of the sign-in list while they are on no boat.
    await sql`ALTER TABLE staff_people ADD COLUMN IF NOT EXISTS waiting JSONB`;
    await sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS staff_rules JSONB`;
    await sql`CREATE INDEX IF NOT EXISTS staff_people_organization_idx ON staff_people (organization_id)`;
    await sql`ALTER TABLE staff_people ADD COLUMN IF NOT EXISTS boats_before JSONB`;
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS staff_people_login_idx ON staff_people (login_boat, login_role, login_key)`;
    await sql`
      CREATE TABLE IF NOT EXISTS staff_days (
        person_id  TEXT NOT NULL REFERENCES staff_people(id) ON DELETE CASCADE,
        day        TEXT NOT NULL,
        status     TEXT NOT NULL,
        overtime   REAL NOT NULL DEFAULT 0,
        holiday    REAL NOT NULL DEFAULT 0,
        made_by    TEXT NOT NULL,
        PRIMARY KEY (person_id, day)
      )`;
    await sql`
      CREATE TABLE IF NOT EXISTS staff_leave (
        id          TEXT PRIMARY KEY,
        person_id   TEXT NOT NULL REFERENCES staff_people(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL,
        from_day    TEXT NOT NULL,
        to_day      TEXT NOT NULL,
        note        TEXT NOT NULL DEFAULT '',
        status      TEXT NOT NULL,
        decided_by  TEXT,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS staff_leave_person_idx ON staff_leave (person_id)`;
    await sql`
      CREATE TABLE IF NOT EXISTS staff_papers (
        id          TEXT PRIMARY KEY,
        person_id   TEXT NOT NULL REFERENCES staff_people(id) ON DELETE CASCADE,
        type        TEXT NOT NULL,
        name        TEXT NOT NULL DEFAULT '',
        ends        TEXT NOT NULL,
        photo       TEXT,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
    await sql`CREATE INDEX IF NOT EXISTS staff_papers_person_idx ON staff_papers (person_id)`;
    await sql`
      CREATE TABLE IF NOT EXISTS staff_pay (
        person_id  TEXT NOT NULL REFERENCES staff_people(id) ON DELETE CASCADE,
        month      TEXT NOT NULL,
        boat_id    TEXT,
        extra      JSONB NOT NULL,
        slip       JSONB,
        paid_at    TIMESTAMPTZ,
        PRIMARY KEY (person_id, month)
      )`;
  }

  const orgOf = s => s.target.boat_org;
  const isOwner = s => s.role === 'owner';

  // Everyone who can sign in to one of these boats, from the boats' own lists.
  async function signIns(organizationId){
    const rows = await sql`
      SELECT d.boat_id, d.value->'staffUsers' AS staff, d.value->'managerUsers' AS manager
      FROM app_data d JOIN boats b ON b.id = d.boat_id WHERE b.organization_id = ${organizationId} AND d.key = 'settings'`;
    return rows.flatMap(r => Object.keys(access.PEOPLE_KEYS).flatMap(role => (Array.isArray(r[role]) ? r[role] : [])
      .filter(u => access.userKey(u)).map(u => ({ boatId: r.boat_id, role, key: access.userKey(u), name: u.name || u.username || 'Staff', mobile: u.mobile || '' }))));
  }
  const worksFrom = p => rules.worksFrom(p, maldivesDay(new Date(p.createdAt).getTime()));
  const toPerson = p => ({ id: p.id, createdAt: p.created_at, organizationId: p.organization_id, name: p.name, mobile: p.mobile, job: p.job, boatId: p.boat_id, loginBoat: p.login_boat, loginRole: p.login_role, loginKey: p.login_key, pay: p.pay, allow: p.allow, waiting: p.waiting, before: p.boats_before || [], leftAt: p.left_at });
  // The staff list, after adding anyone who has a sign-in but isn't on it.
  async function everyone(organizationId){
    const list = await signIns(organizationId);
    const read = async () => (await sql`SELECT * FROM staff_people WHERE organization_id = ${organizationId} ORDER BY created_at, name`).map(toPerson);
    let people = await read();
    const missing = rules.matchSignIns(list, people);
    for(const s of missing){
      if(s.personId) await sql`UPDATE staff_people SET login_boat = ${s.boatId}, login_role = ${s.role}, login_key = ${s.key}, boat_id = COALESCE(boat_id, ${s.boatId}) WHERE id = ${s.personId} AND login_key IS NULL AND NOT EXISTS (SELECT 1 FROM staff_people WHERE login_boat = ${s.boatId} AND login_role = ${s.role} AND login_key = ${s.key})`;
      else await sql`
        INSERT INTO staff_people (id, organization_id, boat_id, name, mobile, job, login_boat, login_role, login_key)
        VALUES (${`${s.boatId}:${s.role}:${s.key}`}, ${organizationId}, ${s.boatId}, ${s.name}, ${s.mobile}, ${s.role === 'manager' ? 'office' : 'crew'}, ${s.boatId}, ${s.role}, ${s.key})
        ON CONFLICT DO NOTHING`;
    }
    if(missing.length) people = await read();
    const works = new Set(list.map(s => `${s.boatId}|${s.role}|${s.key}`));
    return people.map(p => ({ ...p, signIn: p.loginKey && works.has(`${p.loginBoat}|${p.loginRole}|${p.loginKey}`) ? p.loginRole : null }));
  }
  const sees = (s, boatId, p) => !p.leftAt && (isOwner(s) || p.boatId === boatId);
  // Managers look after their boat's people, but not other managers or themselves.
  const mayChange = (s, boatId, p) => sees(s, boatId, p) && (isOwner(s) || p.loginRole !== 'manager');
  async function find(s, boatId, id, check = mayChange){
    const rows = await sql`SELECT * FROM staff_people WHERE id = ${id} AND organization_id = ${orgOf(s)}`;
    const p = rows[0] && toPerson(rows[0]);
    return p && check(s, boatId, p) ? p : null;
  }
  async function meOf(s, boatId){
    if(!s.userKey) return null;
    return (await everyone(orgOf(s))).find(p => !p.leftAt && p.loginBoat === boatId && p.loginRole === s.role && p.loginKey === s.userKey) || null;
  }
  // What this session may do, also on another boat they are on a trip of. The owner may do all of it, a manager too, but
  // boards passengers only when the owner turned that on.
  const ALL = Object.fromEntries(rules.ALLOW.map(k => [k, true]));
  async function allowOf(s, boatId){
    if(s.role === 'owner') return ALL;
    const [p] = s.userKey ? await sql`SELECT job, allow FROM staff_people WHERE login_boat = ${s.boatId} AND login_role = ${s.role} AND login_key = ${s.userKey} AND left_at IS NULL` : [];
    const me = p || await meOf(s, s.boatId);
    const can = rules.allowed(me && me.job, me && me.allow);
    return s.role === 'manager' ? { ...ALL, board: can.board } : can;
  }
  // Of these people, those who may do this, such as accept cargo from customers.
  const mayAccept = async (ids, what = 'accept') => (await sql`SELECT id, job, allow FROM staff_people WHERE id = ANY(${ids}::text[]) AND left_at IS NULL`).filter(p => rules.allowed(p.job, p.allow)[what]).map(p => p.id);
  // People on any list whose number contains these digits.
  const withMobile = async mobile => {
    // Also managers and staff on a boat's own list who aren't on the staff list yet.
    const like = `%${mobile}%`, orgs = await sql`
      SELECT organization_id FROM staff_people WHERE left_at IS NULL AND regexp_replace(mobile, '\\D', '', 'g') LIKE ${like}
      UNION SELECT b.organization_id FROM app_data d JOIN boats b ON b.id = d.boat_id, LATERAL (SELECT jsonb_path_query(d.value, '$.staffUsers[*]') AS u UNION ALL SELECT jsonb_path_query(d.value, '$.managerUsers[*]')) AS l
      WHERE d.key = 'settings' AND regexp_replace(l.u->>'mobile', '\\D', '', 'g') LIKE ${like}`;
    return (await Promise.all(orgs.map(o => everyone(o.organization_id)))).flat();
  };
  // One number, one account: everybody who signs in to a boat with this
  // number. Customers are in their own table (see customer-api.js).
  async function accounts(mobile){
    if(!mobile) return [];
    const has = v => access.mobileKeys(v).includes(mobile);
    const owners = (await sql`SELECT id, owner_name, mobile, passkey_hash FROM organizations WHERE regexp_replace(mobile, '\\D', '', 'g') LIKE ${`%${mobile}%`}`)
      .filter(o => has(o.mobile)).map(o => ({ kind: 'owner', organizationId: o.id, name: o.owner_name, pin: o.passkey_hash }));
    const people = (await withMobile(mobile)).filter(p => !p.leftAt && (p.loginKey || p.waiting) && has(p.mobile));
    const lists = await Promise.all(people.map(async p => {
      if(!p.loginKey) return { kind: 'staff', organizationId: p.organizationId, personId: p.id, boatId: null, key: p.waiting.id, name: p.name, pin: p.waiting.pin };
      const [d] = await sql`SELECT value->${access.PEOPLE_KEYS[p.loginRole]}::text AS list FROM app_data WHERE boat_id = ${p.loginBoat} AND key = 'settings'`;
      const user = d && Array.isArray(d.list) && d.list.find(u => access.userKey(u) === p.loginKey);
      return { kind: p.loginRole, organizationId: p.organizationId, personId: p.id, boatId: p.loginBoat, key: p.loginKey, name: p.name, pin: user && user.pin };
    }));
    return [...owners, ...lists].filter(x => x.pin);
  }
  // Why this person can't get a sign-in with this number, or ''.
  async function hasOther(mobile, personId){
    const other = (await Promise.all(access.mobileKeys(mobile).map(accounts))).flat().find(x => x.personId !== personId);
    return !other ? '' : other.kind === 'owner' ? 'This number is already a boat owner\u2019s account. Use another number.' : 'This number already signs in to a boat. Use another number, or remove it there first.';
  }
  // A number signs in one person, so it is on an owner's list once.
  const TAKEN = 'Somebody on the staff list already has this mobile number.';
  async function taken(organizationId, mobile, id){
    const keys = access.mobileKeys(mobile);
    return keys.length > 0 && (await everyone(organizationId)).some(p => !p.leftAt && p.id !== id && access.mobileKeys(p.mobile).some(m => keys.includes(m)));
  }
  // Their sign-in goes along to another boat. After a new number they have to
  // get a code first, so the old phone is signed out. Answers why not, or ''.
  async function moveSignIn(p, to, change, newNumber, room){
    if(!p.loginKey && p.waiting){ // back from no boat, with the PIN they had
      const { id } = p.waiting, user = { ...p.waiting, ...change };
      if(newNumber && user.phone || !to){ await sql`UPDATE staff_people SET waiting = ${newNumber && user.phone ? null : JSON.stringify(user)}::jsonb WHERE id = ${p.id}`; return ''; }
      const full = !room && await logins.full(to);
      if(full) return full;
      await sql.transaction([logins.put(to, id, user), sql`UPDATE staff_people SET login_boat = ${to}, login_role = 'staff', login_key = ${id}, waiting = NULL WHERE id = ${p.id}`]);
      await auth.endSharedStaffSessions(to);
      return '';
    }
    const user = p.loginRole === 'staff' && (await logins.all(p.loginBoat)).find(u => access.userKey(u) === p.loginKey);
    if(!user) return '';
    const moved = to !== p.loginBoat, again = newNumber && user.phone, full = moved && !room && await logins.full(to);
    if(full) return full;
    await sql.transaction([
      logins.put(to, p.loginKey, { ...user, id: p.loginKey, ...change, ...(again && { pin: '', phone: false }) }),
      ...(moved ? [logins.drop(p.loginBoat, 'staffUsers', p.loginKey)] : []),
      sql`UPDATE staff_people SET login_boat = ${to} WHERE id = ${p.id}`,
    ]);
    if(moved || again) await auth.endPeopleSessions(p.loginBoat, 'staff', [p.loginKey]);
    return '';
  }
  // On no boat: they are signed out and have to wait. Their PIN is kept for
  // the next boat, unless it was chosen with a number they no longer have.
  async function dropSignIn(p, change, newNumber){
    const user = (await logins.all(p.loginBoat)).find(u => access.userKey(u) === p.loginKey), keep = user && user.pin && !(newNumber && user.phone);
    const waiting = keep ? JSON.stringify({ ...user, ...change, id: p.loginKey }) : null;
    await sql.transaction([logins.drop(p.loginBoat, 'staffUsers', p.loginKey), sql`UPDATE staff_people SET login_boat = NULL, login_role = NULL, login_key = NULL, waiting = ${waiting}::jsonb WHERE id = ${p.id}`, sql`DELETE FROM staff_codes WHERE person_id = ${p.id}`]);
    await auth.endPeopleSessions(p.loginBoat, 'staff', [p.loginKey]);
  }
  // Whom somebody may put on a boat: an owner anyone, a manager only crew who
  // are on no boat.
  const mayTake = (s, p) => !p.leftAt && p.loginRole !== 'manager' && (isOwner(s) || (!p.boatId && CREW.includes(p.job)));
  // Whom a manager may only change places with: crew of the owner's other boats.
  const maySwap = (s, p) => mayTake(s, p) || (!p.leftAt && p.loginRole !== 'manager' && !!p.boatId && CREW.includes(p.job));
  // Answers (person, days) -> the days they are not at work, and why.
  async function awayOf(organizationId, ids, days){
    const first = [...days].sort()[0];
    const parts = await partsOf(organizationId), [entries, leave] = await Promise.all([
      !rules.partOn(parts, 'days') ? [] : sql`SELECT person_id, day, status FROM staff_days WHERE person_id = ANY(${ids}::text[]) AND day = ANY(${days}::text[])`,
      !rules.partOn(parts, 'leave') ? [] : sql`SELECT person_id, from_day AS from, to_day AS to, status FROM staff_leave WHERE person_id = ANY(${ids}::text[]) AND status = 'approved' AND to_day >= ${first}`,
    ]);
    return (id, on) => [...new Set(on)].map(day => ({ day, status: rules.dayStatus(entries.find(d => d.person_id === id && d.day === day), leave.filter(l => l.person_id === id), day) })).filter(d => d.status && d.status !== 'work');
  }
  const JOBS = ['captain', 'engineer', 'crew', 'office', 'other'], byJob = (x, y) => JOBS.indexOf(x.job) - JOBS.indexOf(y.job);
  // For the Fleet cards: { boatId: [days] } -> { boatId: its people }.
  async function crewOf(organizationId, days){
    const people = (await everyone(organizationId)).filter(p => !p.leftAt && days[p.boatId]), now = today(), [away, spans] = await Promise.all([awayOf(organizationId, people.map(p => p.id), Object.values(days).flat()), elsewhere(organizationId, people, now)]);
    const lent = id => { const s = (spans.get(id) || []).find(x => x.until > Date.now()); return s && { boatName: s.boatName, from: s.from, to: s.to }; }; // away with another boat now or next
    return Object.fromEntries(Object.keys(days).map(id => [id, people.filter(p => p.boatId === id).sort(byJob).map(p => ({ id: p.id, name: p.name, job: p.job, away: away(p.id, days[id]), lent: lent(p.id) }))]));
  }
  // The people of each of these trips: those of the boat, without the ones taken
  // off that trip or with another boat then, and with the ones put on it. `gone`
  // on each list has those who are with another boat, and `on`: where.
  // `justBack`: this is their first trip after it.
  async function onTrip(organizationId, trips){
    const people = (await everyone(organizationId)).filter(p => !p.leftAt).sort(byJob), days = trips.map(t => t.day).filter(Boolean).sort();
    const [away, spans] = await Promise.all([awayOf(organizationId, people.map(p => p.id), trips.map(t => t.day)), elsewhere(organizationId, people, days[0])]);
    return trips.map(t => {
      const { add, off } = t.crew || { add: [], off: [] };
      const usual = people.filter(p => p.boatId === t.boat_id && !add.includes(p.id) && !off.includes(p.id) && CREW.includes(p.job)), gone = usual.map(p => ({ id: p.id, name: p.name, job: p.job, on: elsewhereAt(spans.get(p.id), t) })).filter(p => p.on);
      const aboard = people.filter(p => add.includes(p.id) || (p.boatId === t.boat_id && !off.includes(p.id) && !gone.some(x => x.id === p.id)))
        .map(p => ({ id: p.id, name: p.name, job: p.job, standIn: p.boatId !== t.boat_id, away: away(p.id, [t.day]), ...((spans.get(p.id) || []).some(s => p.boatId === t.boat_id && s.next && s.next.day === t.day && s.next.leaves === t.leaves) && { justBack: true }) }));
      return Object.assign(aboard, { gone });
    });
  }
  // Somebody this owner or manager may put on one trip of the boat.
  async function standInFor(s, boatId, id){
    const p = await find(s, boatId, id, () => true);
    return p && !p.leftAt && p.loginRole !== 'manager' && CREW.includes(p.job) && (isOwner(s) || p.boatId === boatId || maySwap(s, p)) ? p : null;
  }
  // `moves`: [person, the boat they go to]. Somebody at sea can't be taken off
  // every boat; to another boat they go once asked and sure. True when answered.
  // Otherwise `req.sea` has who is on which trip, for stayOn.
  async function sailing(req, res, ...moves){
    const all = await atSea(orgOf(req.session)), out = moves.filter(([p]) => all.has(p.id)), ashore = out.find(([, to]) => !to);
    req.sea = out.map(([p]) => [all.get(p.id), p.id]);
    if(ashore){ const [p] = ashore; no(res, 409, `${p.name} is at sea now with ${all.get(p.id).boat_name}. You can change this when that trip has ended.`); return true; }
    if(!out.length || (req.body || {}).sure) return false;
    const boats = await sql`SELECT id, name, kind FROM boats WHERE id = ANY(${out.map(([, to]) => to)}::text[])`;
    res.status(409).json({ ok:false, error: `${out[0][0].name} is at sea now with ${all.get(out[0][0].id).boat_name}. Look at it again.`,
      atSea: out.map(([p, to]) => { const b = boats.find(x => x.id === to) || {}, x = all.get(p.id); return { ...seaWords(p, x), to: b.name || '', otherKind: b.kind !== x.kind }; }) });
    return true;
  }
  const stayOn = async req => { for(const [trip, id] of req.sea || []) await keepOn(trip, id); };
  const CREW = ['captain', 'crew', 'engineer'], CHANGED = 'Someone else just changed this. Look at it again.';
  const NOT_HERE = 'This staff member is no longer on the list.';
  const showLeave = l => ({ id: l.id, personId: l.person_id, kind: l.kind, from: l.from_day, to: l.to_day, note: l.note, status: l.status, by: l.decided_by });

  // The boats a person may be put on.
  async function boatsFor(s, boatId){
    return sql`SELECT id, name, kind FROM boats WHERE organization_id = ${orgOf(s)} AND (${isOwner(s)}::boolean OR id = ${boatId}) ORDER BY created_at`;
  }

  // What the owner set for all staff.
  const rulesOf = async org => rules.staffRules((await sql`SELECT staff_rules FROM organizations WHERE id = ${org}`)[0].staff_rules);
  // The parts of Staff the owner has left on. What is off is not sent; it stays saved.
  const partsOf = async org => rules.staffParts((await sql`SELECT staff_rules FROM organizations WHERE id = ${org}`)[0].staff_rules);
  // The days and the leave (approved, and still waiting) of these people in these years.
  async function leaveBook(ids, first, last = first){
    const from = `${first}-01-01`, to = `${last}-12-31`;
    const [days, leave] = await Promise.all([
      sql`SELECT person_id, day, status FROM staff_days d WHERE person_id = ANY(${ids}::text[]) AND day >= ${from} AND day <= ${to}
            AND (status = 'sick' OR EXISTS (SELECT 1 FROM staff_leave l WHERE l.person_id = d.person_id AND l.from_day <= d.day AND l.to_day >= d.day))`,
      sql`SELECT * FROM staff_leave WHERE person_id = ANY(${ids}::text[]) AND status IN ('approved', 'waiting') AND from_day <= ${to} AND to_day >= ${from} ORDER BY from_day, id`,
    ]);
    return id => ({ days: days.filter(d => d.person_id === id), leave: leave.filter(l => l.person_id === id).map(showLeave) });
  }
  const approved = list => list.filter(l => l.status === 'approved');
  // Why somebody can't have this leave, or ''. Their own request also counts
  // what they already asked for.
  async function noLeave(org, id, ask, withWaiting){
    const book = (await leaveBook([id], ask.from.slice(0, 4), ask.to.slice(0, 4)))(id), others = book.leave.filter(l => l.id !== ask.id);
    return rules.leaveOver(await rulesOf(org), ask, book.days, withWaiting ? others : approved(others));
  }

  // Two captains on annual leave on the same dates: only when the owner or a
  // manager allows it. It is kept with the other rules of the company.
  const captainsTogether = async org => (await sql`SELECT staff_rules->'captainsTogether' = 'true'::jsonb AS yes FROM organizations WHERE id = ${org}`)[0].yes === true;
  const otherCaptains = (org, id, from, to, states) => sql`
    SELECT p.name, l.from_day AS from, l.to_day AS to FROM staff_leave l JOIN staff_people p ON p.id = l.person_id
    WHERE p.organization_id = ${org} AND p.id <> ${id} AND p.job = 'captain' AND p.left_at IS NULL AND l.kind = 'annual' AND l.status = ANY(${states}::text[])
      AND l.from_day <= ${to} AND l.to_day >= ${from} ORDER BY l.from_day LIMIT 50`;
  async function captainOff(org, p, ask, asking){
    if(p.job !== 'captain' || ask.kind !== 'annual' || await captainsTogether(org)) return '';
    const [x] = await otherCaptains(org, p.id, ask.from, ask.to, asking ? ['approved', 'waiting'] : ['approved']), day = d => d.split('-').reverse().join('/');
    if(!x) return '';
    const dates = `from ${day(x.from)} to ${day(x.to)}`;
    return asking ? `Another captain has annual leave or asked for it ${dates}. Choose other dates.`
      : `${x.name} is on annual leave ${dates}. Two captains can\u2019t be on annual leave on the same dates. You can allow it in the staff settings.`;
  }

  function addRoutes(app){
    app.get('/api/staff/:boatId', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, now = today();
      const from = rules.month(String(req.query.from || '').slice(0, 7)) && dateOf(req.query.from) ? req.query.from : now;
      const to = maldivesDay(Date.parse(from) + 6 * 86400000);
      const people = (await everyone(orgOf(s))).filter(p => sees(s, boatId, p)), ids = people.map(p => p.id);
      const parts = await partsOf(orgOf(s)), on = k => rules.partOn(parts, k), begins = p => on('days') ? worksFrom(p) : '';
      const year = now.slice(0, 4), [set, book, boats, days, leave, papers] = await Promise.all([
        rulesOf(orgOf(s)), leaveBook(ids, year), boatsFor(s, boatId),
        !on('days') ? [] : sql`SELECT person_id, day, status, overtime, holiday FROM staff_days WHERE person_id = ANY(${ids}::text[]) AND ((day >= ${from} AND day <= ${to}) OR day = ${now})`,
        !on('leave') ? [] : sql`SELECT * FROM staff_leave WHERE person_id = ANY(${ids}::text[]) AND status <> 'refused' AND (status = 'waiting' OR to_day >= ${from < now ? from : now}) ORDER BY from_day`,
        !on('papers') ? [] : sql`SELECT id, person_id, type, name, ends, photo IS NOT NULL AS has_photo FROM staff_papers WHERE person_id = ANY(${ids}::text[]) ORDER BY ends`,
      ]);
      const leaves = leave.map(showLeave);
      res.json({
        ok:true, today: now, from, boats, leave: leaves, rules: set, captainsTogether: await captainsTogether(orgOf(s)),
        days: days.map(d => ({ personId: d.person_id, day: d.day, status: d.status, overtime: d.overtime, holiday: d.holiday })),
        people: people.map(p => ({
          id: p.id, name: p.name, mobile: p.mobile, job: p.job, boatId: p.boatId, signIn: p.signIn, canEdit: mayChange(s, boatId, p),
          ...(isOwner(s) && { pay: on('pay') ? p.pay : undefined, allow: p.loginRole === 'manager' ? { ...ALL, board: rules.allowed(p.job, p.allow).board } : rules.allowed(p.job, p.allow) }),
          // A manager decides only who boards the passengers, which captain starts boarding early and who accepts customers' cargo.
          ...(!isOwner(s) && mayChange(s, boatId, p) && { allow: { board: rules.allowed(p.job, p.allow).board, ...(p.loginRole !== 'manager' && (({ accept, cargo, early }) => ({ accept, cargo, ...(p.job === 'captain' && { early }) }))(rules.allowed(p.job, p.allow))) } }),
          now: rules.dayStatus(days.find(d => d.person_id === p.id && d.day === now), leaves.filter(l => l.personId === p.id), now, begins(p) ? 'work' : ''), worksFrom: begins(p),
          leaveLeft: !on('leave') ? undefined : rules.leaveLeft(set, year, book(p.id).days, approved(book(p.id).leave)),
          papers: papers.filter(x => x.person_id === p.id).map(x => ({ id: x.id, type: x.type, name: x.name, ends: x.ends, hasPhoto: x.has_photo, due: rules.paperDue(x, now) })),
        })),
      });
    }));

    // One month of one person: their days, their leave and the trips they are on.
    async function monthOf(org, me, m, on){
      const { from, to } = rules.daysOfMonth(m), sails = on('crew') && on('roster') && me.loginRole !== 'manager' && CREW.includes(me.job);
      if(sails && to >= today()) await fillTrips(org, (await sql`SELECT id FROM boats WHERE organization_id = ${org} AND kind = 'cargo'`).map(b => b.id));
      const [days, leave, trips] = await Promise.all([
        !on('days') ? [] : sql`SELECT day, status, overtime, holiday FROM staff_days WHERE person_id = ${me.id} AND day >= ${from} AND day <= ${to} ORDER BY day`,
        !on('leave') ? [] : sql`SELECT * FROM staff_leave WHERE person_id = ${me.id} AND status <> 'refused' AND from_day <= ${to} AND to_day >= ${from} ORDER BY from_day`,
        sails ? sql`SELECT s.*, b.name AS boat FROM sailings s JOIN boats b ON b.id = s.boat_id WHERE s.organization_id = ${org} AND s.day >= ${from} AND s.day <= ${to} AND s.status <> 'cancelled' ORDER BY s.day, s.leaves` : [],
      ]);
      const aboard = trips.length ? await onTrip(org, trips) : [];
      return { month: m, days, leave: leave.map(showLeave), trips: trips.filter((_, i) => aboard[i].some(p => p.id === me.id)).map(t => ({ id: t.id, kind: t.kind, boat: t.boat, day: t.day, leaves: t.leaves, stops: t.stops, status: t.status })) };
    }
    app.get('/api/staff/:boatId/me', requireBoat('manager', 'staff'), answer(async (req, res) => {
      const me = await meOf(req.session, req.boatId), now = today();
      if(!me) return res.json({ ok:true, person: null, today: now });
      const { from } = rules.daysOfMonth(now.slice(0, 7)), to = maldivesDay(Date.parse(now) + 13 * 86400000);
      const parts = await partsOf(orgOf(req.session)), on = k => rules.partOn(parts, k);
      const year = now.slice(0, 4), [set, book, days, leave] = await Promise.all([
        rulesOf(orgOf(req.session)), leaveBook([me.id], year),
        !on('days') ? [] : sql`SELECT day, status, overtime, holiday FROM staff_days WHERE person_id = ${me.id} AND day >= ${from} AND day <= ${to} ORDER BY day`,
        !on('leave') ? [] : sql`SELECT * FROM staff_leave WHERE person_id = ${me.id} ORDER BY from_day DESC LIMIT 20`,
      ]);
      const org = orgOf(req.session), captainsOff = me.job !== 'captain' || !on('leave') ? undefined : await captainsTogether(org) ? [] : (await otherCaptains(org, me.id, now, '9999-12-31', ['approved', 'waiting'])).map(({ from, to }) => ({ from, to }));
      res.json({ ok:true, captainsOff, month: rules.month(req.query.month) ? await monthOf(org, me, req.query.month, on) : undefined, today: now, person: { id: me.id, name: me.name, job: me.job, worksFrom: on('days') ? worksFrom(me) : '' }, leaveLeft: !on('leave') ? undefined : rules.leaveLeft(set, year, book(me.id).days, approved(book(me.id).leave)), days, leave: leave.map(showLeave), slips: [] /* a page opened before pay was hidden reads it */ });
    }));

    app.post('/api/staff/:boatId/people', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, b = req.body || {}, { data, error } = rules.cleanPerson(b);
      if(!goodId(b.id)) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      const place = await placeOf(s, boatId, b.boatId);
      if(place === undefined) return no(res, 400, 'Choose the boat.');
      if(await taken(orgOf(s), data.mobile, b.id)) return no(res, 409, TAKEN);
      await sql`INSERT INTO staff_people (id, organization_id, boat_id, name, mobile, job) VALUES (${b.id}, ${orgOf(s)}, ${place}, ${data.name}, ${data.mobile}, ${data.job}) ON CONFLICT (id) DO NOTHING`;
      if(place) await joinedBoat(place, b.id);
      if(place) notices.assigned(b.id, null, place, s);
      res.json({ ok:true });
    }));
    app.put('/api/staff/:boatId/people/:personId', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, b = req.body || {}, p = await find(s, boatId, req.params.personId);
      if(!p) return no(res, 404, NOT_HERE);
      const { data, error } = rules.cleanPerson(b);
      if(error) return no(res, 400, error);
      const place = await placeOf(s, boatId, b.boatId);
      if(place === undefined) return no(res, 400, 'Choose the boat.');
      if(place !== p.boatId && await sailing(req, res, [p, place])) return;
      const same = (x, y) => access.mobileKeys(x).join() === access.mobileKeys(y).join(), newNumber = !same(p.mobile, data.mobile);
      if(newNumber && await taken(orgOf(s), data.mobile, p.id)) return no(res, 409, TAKEN);
      const other = newNumber && (p.loginKey || p.waiting) && await hasOther(data.mobile, p.id);
      if(other) return no(res, 409, other);
      // Crew see only the boat they are on, so without one they can't sign in.
      const off = !place && CREW.includes(data.job) && p.loginRole === 'staff';
      const full = !off && await moveSignIn(p, place || p.loginBoat, { name: data.name, mobile: data.mobile }, newNumber);
      if(full) return no(res, 409, full);
      if(newNumber) await sql`DELETE FROM staff_codes WHERE person_id = ${p.id}`;
      await sql`UPDATE staff_people SET name = ${data.name}, mobile = ${data.mobile}, job = ${data.job}, boat_id = ${place} WHERE id = ${p.id}`;
      if(place !== p.boatId) await leftBoat(orgOf(s), p.id, p.boatId, place);
      if(place && place !== p.boatId){ await joinedBoat(place, p.id); await stayOn(req); }
      if(off) await dropSignIn(p, { name: data.name, mobile: data.mobile }, newNumber);
      if(newNumber) await forgetPhones(p.id);
      notices.assigned(p.id, p.boatId, place, s);
      res.json({ ok:true });
    }));
    app.put('/api/staff/:boatId/people/:personId/allow', requireBoat(...LEADS), answer(async (req, res) => {
      const p = await find(req.session, req.boatId, req.params.personId), change = rules.cleanAllow(req.body);
      if(!p) return no(res, 404, NOT_HERE);
      if(!change || (p.loginRole === 'manager' && Object.keys(change).some(k => k !== 'board')) || ('early' in change && p.job !== 'captain')) return no(res, 400, 'Something went wrong. Try again.');
      if(!isOwner(req.session) && Object.keys(change).some(k => !['board', 'early', 'accept'].includes(k))) return no(res, 403, 'Only the owner can change this.');
      await sql`UPDATE staff_people SET allow = COALESCE(allow, '{}'::jsonb) || ${JSON.stringify(change)}::jsonb WHERE id = ${p.id}`;
      res.json({ ok:true });
    }));
    const newPin = others => {
      let pin;
      do pin = String(crypto.randomInt(100000, 1000000)); while(others.some(u => u.pin && verifySecret(pin, u.pin)));
      return pin;
    };
    // A new PIN to hand over. It is shown this once and kept only as a hash.
    app.post('/api/staff/:boatId/people/:personId/pin', requireBoat(...LEADS), answer(async (req, res) => {
      const p = await find(req.session, req.boatId, req.params.personId);
      if(!p) return no(res, 404, NOT_HERE);
      if(p.loginRole === 'manager'){ // only the owner gets here (see mayChange)
        const all = await logins.all(p.loginBoat, 'managerUsers'), pin = newPin(all.filter(u => access.userKey(u) !== p.loginKey));
        if(!all.some(u => access.userKey(u) === p.loginKey)) return no(res, 404, NOT_HERE);
        await logins.setPin(p.loginBoat, 'managerUsers', p.loginKey, hashSecret(pin));
        await auth.endPeopleSessions(p.loginBoat, 'manager', [p.loginKey]);
        await forgetPhones(p.id);
        return res.json({ ok:true, pin, boatId: p.loginBoat });
      }
      const here = p.loginKey ? await logins.all(p.loginBoat) : [], user = here.find(u => access.userKey(u) === p.loginKey), boat = p.boatId || (user && p.loginBoat);
      if(!boat) return no(res, 409, 'Choose their boat first.');
      if(!(user && user.pin)){
        const other = await hasOther(p.mobile, p.id), keys = access.mobileKeys(p.mobile);
        if(other) return no(res, 409, other);
        if((await sql`SELECT 1 FROM customers WHERE mobile = ANY(${keys}::text[])`).length) return no(res, 409, 'This number already has a customer account. Send them the staff link: they sign in with their number and choose their PIN.');
      }
      const moved = !user || p.loginBoat !== boat, full = moved && await logins.full(boat), key = user ? p.loginKey : p.id;
      if(full) return no(res, 409, full);
      const others = (await logins.all(boat)).filter(u => u.pin && !u.phone && access.userKey(u) !== key);
      const pin = newPin(others);
      await sql.transaction([
        logins.put(boat, key, { ...user, id: key, name: p.name, mobile: p.mobile, status: 'approved', pin: hashSecret(pin), phone: false }),
        ...(user && moved ? [logins.drop(p.loginBoat, 'staffUsers', key)] : []),
        sql`UPDATE staff_people SET login_boat = ${boat}, login_role = 'staff', login_key = ${key}, waiting = NULL WHERE id = ${p.id}`,
      ]);
      for(const b of new Set([p.loginBoat, boat])) if(b) await auth.endPeopleSessions(b, 'staff', [key]);
      await auth.endSharedStaffSessions(boat);
      await forgetPhones(p.id);
      res.json({ ok:true, pin, boatId: boat });
    }));
    // The duty roster: who is on which trip in a week, for the boats somebody runs.
    app.get('/api/staff/:boatId/roster', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, now = today(), from = dateOf(req.query.from) || now, to = maldivesDay(Date.parse(from) + 6 * 86400000);
      const all = (await everyone(orgOf(s))).filter(p => !p.leftAt).sort(byJob), boats = await boatsFor(s, boatId);
      if(to >= now) await fillTrips(orgOf(s), boats.filter(b => b.kind === 'cargo').map(b => b.id));
      const trips = await sql`SELECT * FROM sailings WHERE organization_id = ${orgOf(s)} AND boat_id = ANY(${boats.map(b => b.id)}::text[]) AND day >= ${from} AND day <= ${to} AND status <> 'cancelled' ORDER BY day, leaves`;
      const aboard = trips.length ? await onTrip(orgOf(s), trips) : [];
      const on = trips.map((t, i) => aboard[i].filter(p => CREW.includes(p.job)).map(p => p.id)), lent = new Set(on.flat()), parts = await partsOf(orgOf(s));
      const people = all.filter(p => sees(s, boatId, p) || lent.has(p.id)), shown = people.map(p => p.id);
      const [days, leave] = await Promise.all([
        !rules.partOn(parts, 'days') ? [] : sql`SELECT person_id, day, status, overtime, holiday FROM staff_days WHERE person_id = ANY(${shown}::text[]) AND day >= ${from} AND day <= ${to}`,
        !rules.partOn(parts, 'leave') ? [] : sql`SELECT person_id, from_day, to_day FROM staff_leave WHERE person_id = ANY(${shown}::text[]) AND status = 'approved' AND to_day >= ${from} AND from_day <= ${to}`,
      ]);
      res.json({
        ok:true, today: now, from, boats,
        people: people.map(p => ({ id: p.id, name: p.name, job: p.loginRole === 'manager' ? 'manager' : p.job, boatId: p.boatId, sails: p.loginRole !== 'manager' && CREW.includes(p.job), canEdit: mayChange(s, boatId, p) })),
        trips: trips.map((t, i) => ({ id: t.id, boatId: t.boat_id, kind: t.kind, day: t.day, leaves: t.leaves, stops: t.stops, status: t.status, on: on[i] })),
        days: days.map(d => ({ personId: d.person_id, day: d.day, status: d.status, overtime: d.overtime, holiday: d.holiday })), leave: leave.map(l => ({ personId: l.person_id, from: l.from_day, to: l.to_day })),
      });
    }));
    // The people of one boat, and who else could be put on it.
    app.get('/api/staff/:boatId/crew', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, now = dateOf(req.query.day) ? req.query.day : today(), people = (await everyone(orgOf(s))).filter(p => p.boatId === boatId ? sees(s, boatId, p) : maySwap(s, p)).sort(byJob);
      const [away, sea] = await Promise.all([awayOf(orgOf(s), people.map(p => p.id), [now]), atSea(orgOf(s))]);
      res.json({
        ok:true, today: now, boats: await sql`SELECT id, name, kind FROM boats WHERE organization_id = ${orgOf(s)} AND (status <> 'suspended' OR id = ${boatId}) ORDER BY created_at`,
        people: people.map(p => ({ id: p.id, name: p.name, job: p.job, boatId: p.boatId, signIn: p.signIn, canEdit: mayChange(s, boatId, p), canMove: p.loginRole !== 'manager', swapOnly: (p.boatId !== boatId && !mayTake(s, p)) || undefined, sea: sea.has(p.id) ? sea.get(p.id).boat_name : undefined, away: away(p.id, [now]) })),
      });
    }));
    // To another boat, or off this one (boatId null). `from` is where the
    // screen showed them, so two people moving somebody at once don't clash.
    app.put('/api/staff/:boatId/people/:personId/boat', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, b = req.body || {}, to = b.boatId || null, from = b.from || null;
      const p = await find(s, boatId, req.params.personId, (x, id, y) => mayChange(x, id, y) || (to === boatId && mayTake(x, y)));
      // Sent again after the answer was lost: a manager no longer sees them.
      if(!p) return (await sql`SELECT 1 FROM staff_people WHERE id = ${req.params.personId} AND organization_id = ${orgOf(s)} AND left_at IS NULL AND boat_id IS NOT DISTINCT FROM ${to}::text`).length && from === boatId ? res.json({ ok:true }) : no(res, 404, NOT_HERE);
      if(p.loginRole === 'manager') return no(res, 409, 'Managers have a sign-in for their own boat, so they can\u2019t be moved here.');
      if(to && !(await sql`SELECT 1 FROM boats WHERE id = ${to} AND organization_id = ${orgOf(s)} AND status <> 'suspended'`).length) return no(res, 400, 'Choose the boat.');
      if(p.boatId !== from && p.boatId !== to) return no(res, 409, CHANGED);
      if(p.boatId !== to && await sailing(req, res, [p, to])) return;
      if(to && (p.loginKey || p.waiting) && p.loginBoat !== to){ const full = await logins.full(to); if(full) return no(res, 409, full); }
      const moved = await sql`UPDATE staff_people SET boat_id = ${to} WHERE id = ${p.id} AND left_at IS NULL AND (boat_id IS NOT DISTINCT FROM ${from}::text OR boat_id IS NOT DISTINCT FROM ${to}::text) RETURNING id`;
      if(!moved.length) return no(res, 409, CHANGED);
      if(from !== to) await leftBoat(orgOf(s), p.id, from, to);
      if(to && p.boatId !== to){ await joinedBoat(to, p.id); await stayOn(req); }
      if(to) await moveSignIn(p, to);
      else if(p.loginKey) await dropSignIn(p);
      notices.assigned(p.id, p.boatId, to, s);
      res.json({ ok:true });
    }));
    // Somebody else (`with`) takes this person's place on the boat. This person
    // goes where the other one was: their boat, or no boat (`from` null). Both
    // move together or not at all.
    app.put('/api/staff/:boatId/people/:personId/swap', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, b = req.body || {}, from = b.from || null, other = String(b.with || '');
      const p = await find(s, boatId, req.params.personId, x => true), q = await find(s, boatId, other, (x, id, y) => maySwap(x, y) || y.boatId === boatId);
      if(!p || !q || p.leftAt || p.id === q.id || from === boatId) return no(res, 404, NOT_HERE);
      if([p, q].some(x => x.loginRole === 'manager')) return no(res, 409, 'Managers have a sign-in for their own boat, so they can\u2019t be moved here.');
      if(!isOwner(s) && ![p, q].every(x => CREW.includes(x.job))) return no(res, 404, NOT_HERE);
      const done = (x, y) => x.boatId === from && y.boatId === boatId;
      if(done(p, q)) return res.json({ ok:true }); // sent again after the answer was lost
      // The same switch may have been saved while these two were being read.
      const already = async () => {
        const rows = await sql`SELECT * FROM staff_people WHERE id IN (${p.id}, ${q.id})`, at = id => toPerson(rows.find(r => r.id === id));
        return done(at(p.id), at(q.id)) ? res.json({ ok:true }) : no(res, 409, CHANGED);
      };
      if(p.boatId !== boatId || q.boatId !== from) return already();
      if(await sailing(req, res, [p, from], [q, boatId])) return;
      if((await sql`SELECT id FROM boats WHERE id = ANY(${[boatId, from].filter(Boolean)}::text[]) AND organization_id = ${orgOf(s)} AND status <> 'suspended'`).length !== (from ? 2 : 1)) return no(res, 400, 'Choose the boat.');
      // Only one of them signs in: that boat gets one more.
      const signs = x => !!(x.loginKey || x.waiting), more = signs(p) === signs(q) ? '' : signs(q) ? boatId : from, full = more && await logins.full(more);
      if(full) return no(res, 409, full);
      const moved = await sql`
        WITH now AS (SELECT id, boat_id FROM staff_people WHERE id IN (${p.id}, ${q.id}) AND left_at IS NULL ORDER BY id FOR UPDATE),
          good AS (SELECT count(*) = 2 AS ok FROM now WHERE (id = ${p.id} AND boat_id = ${boatId}) OR (id = ${q.id} AND boat_id IS NOT DISTINCT FROM ${from}::text))
        UPDATE staff_people x SET boat_id = CASE WHEN x.id = ${p.id} THEN ${from}::text ELSE ${boatId} END FROM good WHERE good.ok AND x.id IN (${p.id}, ${q.id}) RETURNING x.id`;
      if(!moved.length) return already();
      await placesChanged(boatId, from, p.id, q.id);
      await leftBoat(orgOf(s), p.id, boatId, from);
      if(from) await leftBoat(orgOf(s), q.id, from, boatId);
      await joinedBoat(boatId, q.id);
      if(from) await joinedBoat(from, p.id);
      await stayOn(req);
      if(from) await moveSignIn(p, from, null, false, true); else if(p.loginKey) await dropSignIn(p);
      await moveSignIn(q, boatId, null, false, true);
      notices.assigned(p.id, boatId, from, s);
      notices.assigned(q.id, from, boatId, s);
      res.json({ ok:true });
    }));
    // Takes the person off the list and ends their sign-in. Pay already made
    // stays in the records.
    app.delete('/api/staff/:boatId/people/:personId', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, p = await find(s, boatId, req.params.personId);
      if(!p) return res.json({ ok:true });
      if(await sailing(req, res, [p, null])) return;
      if(p.loginKey){
        await logins.drop(p.loginBoat, access.PEOPLE_KEYS[p.loginRole], p.loginKey);
        await auth.endPeopleSessions(p.loginBoat, p.loginRole, [p.loginKey]);
      }
      await sql`UPDATE staff_people SET left_at = now(), waiting = NULL WHERE id = ${p.id}`;
      await forgetPhones(p.id);
      res.json({ ok:true });
    }));
    app.put('/api/staff/:boatId/people/:personId/pay', requireBoat('owner'), answer(async (req, res) => {
      const p = await find(req.session, req.boatId, req.params.personId), { data, error } = rules.cleanTerms(req.body);
      if(!p) return no(res, 404, NOT_HERE);
      if(error) return no(res, 400, error);
      await sql`UPDATE staff_people SET pay = ${JSON.stringify(data)}::jsonb WHERE id = ${p.id}`;
      res.json({ ok:true });
    }));

    app.put('/api/staff/:boatId/people/:personId/days/:day', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, p = await find(s, boatId, req.params.personId), date = dateOf(req.params.day);
      if(!p) return no(res, 404, NOT_HERE);
      if(!date || Number.isNaN(date)) return no(res, 400, 'Something went wrong. Try again.');
      if(req.body && req.body.status === '') await sql`DELETE FROM staff_days WHERE person_id = ${p.id} AND day = ${date}`;
      else{
        const { data, error } = rules.cleanDay(req.body);
        if(error) return no(res, 400, error);
        const by = await nameOf(s, boatId);
        await sql`
          INSERT INTO staff_days (person_id, day, status, overtime, holiday, made_by) VALUES (${p.id}, ${date}, ${data.status}, ${data.overtime}, ${data.holiday}, ${by})
          ON CONFLICT (person_id, day) DO UPDATE SET status = ${data.status}, overtime = ${data.overtime}, holiday = ${data.holiday}, made_by = ${by}`;
      }
      res.json({ ok:true });
    }));

    // The parts of Staff that are on, for the whole company.
    app.get('/api/staff/:boatId/parts', requireBoat('owner'), answer(async (req, res) => { res.json({ ok:true, parts: await partsOf(orgOf(req.session)) }); }));
    app.put('/api/staff/:boatId/parts', requireBoat('owner'), answer(async (req, res) => {
      const { data, error } = rules.cleanParts(req.body);
      if(error) return no(res, 400, error);
      const [o] = await sql`UPDATE organizations SET staff_rules = COALESCE(staff_rules, '{}'::jsonb) || jsonb_build_object('parts', COALESCE(staff_rules->'parts', '{}'::jsonb) || ${JSON.stringify(data)}::jsonb) WHERE id = ${orgOf(req.session)} RETURNING staff_rules`;
      res.json({ ok:true, parts: rules.staffParts(o.staff_rules) });
    }));
    app.put('/api/staff/:boatId/rules', requireBoat('owner'), answer(async (req, res) => {
      const { data, error } = rules.cleanRules(req.body);
      if(error) return no(res, 400, error);
      await sql`UPDATE organizations SET staff_rules = COALESCE(staff_rules, '{}'::jsonb) || ${JSON.stringify(data)}::jsonb WHERE id = ${orgOf(req.session)}`;
      res.json({ ok:true });
    }));
    app.put('/api/staff/:boatId/captains-leave', requireBoat(...LEADS), answer(async (req, res) => {
      const together = req.body && req.body.together;
      if(typeof together !== 'boolean') return no(res, 400, 'Something went wrong. Try again.');
      await sql`UPDATE organizations SET staff_rules = COALESCE(staff_rules, '{}'::jsonb) || ${JSON.stringify({ captainsTogether: together })}::jsonb WHERE id = ${orgOf(req.session)}`;
      res.json({ ok:true });
    }));

    app.post('/api/staff/:boatId/leave', requireBoat(...EVERYONE), answer(async (req, res) => {
      const { session: s, boatId } = req, b = req.body || {}, { data, error } = rules.cleanLeave(b);
      if(!goodId(b.id)) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      // For somebody else: a decision already. For yourself: a request.
      const other = b.personId ? await find(s, boatId, b.personId) : null;
      if(b.personId && (s.role === 'staff' || !other)) return no(res, 403, 'You don\u2019t have access to this.');
      const p = other || await meOf(s, boatId);
      if(!p) return no(res, 400, 'Ask the owner to add you to the staff list first.');
      if(!rules.partOn(await partsOf(orgOf(s)), 'leave')) return no(res, 409, 'Leave is switched off by the boat owner.');
      const over = await noLeave(orgOf(s), p.id, { ...data, id: b.id }, !other) || await captainOff(orgOf(s), p, data, !other);
      if(over) return no(res, 409, over);
      await sql`
        INSERT INTO staff_leave (id, person_id, kind, from_day, to_day, note, status, decided_by)
        VALUES (${b.id}, ${p.id}, ${data.kind}, ${data.from}, ${data.to}, ${data.note}, ${other ? 'approved' : 'waiting'}, ${other ? await nameOf(s, boatId) : null}) ON CONFLICT (id) DO NOTHING`;
      if(!other) notices.leaveAsked(p, boatId, { ...data, id: b.id });
      res.json({ ok:true });
    }));
    const leaveOf = async id => (await sql`SELECT * FROM staff_leave WHERE id = ${id}`)[0];
    app.post('/api/staff/:boatId/leave/:leaveId/decide', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, l = await leaveOf(req.params.leaveId);
      const p = l && await find(s, boatId, l.person_id);
      if(!p) return no(res, 404, 'This request is no longer here.');
      const yes = !!req.body && req.body.approve === true, over = yes && l.status !== 'approved' && (await noLeave(orgOf(s), l.person_id, showLeave(l), false) || await captainOff(orgOf(s), p, showLeave(l), false));
      if(over) return no(res, 409, over);
      await sql`UPDATE staff_leave SET status = ${yes ? 'approved' : 'refused'}, decided_by = ${await nameOf(s, boatId)} WHERE id = ${l.id}`;
      if(l.status !== (yes ? 'approved' : 'refused')) notices.leaveDecided(l.person_id, showLeave(l), yes, s);
      res.json({ ok:true });
    }));
    app.delete('/api/staff/:boatId/leave/:leaveId', requireBoat(...EVERYONE), answer(async (req, res) => {
      const { session: s, boatId } = req, l = await leaveOf(req.params.leaveId);
      if(!l) return res.json({ ok:true });
      const lead = s.role !== 'staff' && await find(s, boatId, l.person_id), me = lead ? null : await meOf(s, boatId);
      if(!lead && !(me && me.id === l.person_id && l.status === 'waiting')) return no(res, 403, 'You don\u2019t have access to this.');
      await sql`DELETE FROM staff_leave WHERE id = ${l.id}`;
      res.json({ ok:true });
    }));

    app.post('/api/staff/:boatId/people/:personId/papers', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, b = req.body || {}, p = await find(s, boatId, req.params.personId), { data, error } = rules.cleanPaper(b), photo = photoOf(b.photo);
      if(!p) return no(res, 404, NOT_HERE);
      if(!goodId(b.id)) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      if(photo === false) return no(res, 400, 'That photo can\u2019t be used. Try another one.');
      const locked = photo && encryptField(photo, orgOf(s)), there = (await sql`SELECT person_id FROM staff_papers WHERE id = ${b.id}`)[0];
      if(there && there.person_id !== p.id) return no(res, 409, 'Something went wrong. Try again.');
      if(there) await sql`UPDATE staff_papers SET type = ${data.type}, name = ${data.name}, ends = ${data.ends}, photo = COALESCE(${locked}::text, photo) WHERE id = ${b.id}`;
      else await sql`INSERT INTO staff_papers (id, person_id, type, name, ends, photo) VALUES (${b.id}, ${p.id}, ${data.type}, ${data.name}, ${data.ends}, ${locked}) ON CONFLICT (id) DO NOTHING`;
      res.json({ ok:true });
    }));
    const paperOf = async (req, id) => {
      const x = (await sql`SELECT person_id, photo FROM staff_papers WHERE id = ${id}`)[0];
      return x && await find(req.session, req.boatId, x.person_id) ? x : null;
    };
    app.delete('/api/staff/:boatId/papers/:paperId', requireBoat(...LEADS), answer(async (req, res) => {
      if(await paperOf(req, req.params.paperId)) await sql`DELETE FROM staff_papers WHERE id = ${req.params.paperId}`;
      res.json({ ok:true });
    }));
    app.get('/api/staff/:boatId/papers/:paperId/photo', requireBoat(...LEADS), answer(async (req, res) => {
      const x = await paperOf(req, req.params.paperId);
      if(!x || !x.photo) return no(res, 404, 'There is no photo.');
      res.json({ ok:true, photo: decryptField(x.photo, orgOf(req.session)) });
    }));

    app.get('/api/staff/:boatId/pay/:month', requireBoat(...LEADS), answer(async (req, res) => {
      const { session: s, boatId } = req, m = rules.month(req.params.month);
      if(!m) return no(res, 400, 'Something went wrong. Try again.');
      // A manager sees the people of their boat and themselves, not another manager.
      const all = await payFor(orgOf(s), m), mine = isOwner(s) ? null : await everyone(orgOf(s));
      const seen = p => sees(s, boatId, p) && (p.loginRole !== 'manager' || (p.loginBoat === boatId && p.loginKey === s.userKey));
      res.json({ ok:true, month: m, people: mine ? all.filter(x => mine.some(p => p.id === x.id && seen(p))) : all });
    }));
    app.put('/api/staff/:boatId/pay/:month/:personId', requireBoat('owner'), answer(async (req, res) => {
      const { session: s, boatId } = req, m = rules.month(req.params.month), b = req.body || {};
      const { data, error } = rules.cleanMonth(b);
      if(!m) return no(res, 400, 'Something went wrong. Try again.');
      if(error) return no(res, 400, error);
      const one = (await payFor(orgOf(s), m)).find(p => p.id === req.params.personId);
      if(!one) return no(res, 404, NOT_HERE);
      if(one.paidAt && b.paid !== false) return no(res, 409, 'This salary is already marked as paid.');
      if(b.paid === true && !one.terms) return no(res, 400, 'Enter the salary first.');
      // What is paid is kept as it was that day, whatever changes later.
      const slip = b.paid === true ? JSON.stringify({ ...rules.payslip(one.terms, one.count, data, await rulesOf(orgOf(s))), count: one.count, trips: data.trips, terms: one.terms, note: data.note }) : null;
      await sql`
        INSERT INTO staff_pay (person_id, month, boat_id, extra, slip, paid_at) VALUES (${one.id}, ${m}, ${one.boatId}, ${JSON.stringify(data)}::jsonb, ${slip}::jsonb, CASE WHEN ${!!slip}::boolean THEN now() END)
        ON CONFLICT (person_id, month) DO UPDATE SET boat_id = ${one.boatId}, extra = ${JSON.stringify(data)}::jsonb, slip = ${slip}::jsonb, paid_at = CASE WHEN ${!!slip}::boolean THEN now() END`;
      res.json({ ok:true });
    }));
  }

  // undefined: not one of the boats this person may choose.
  async function placeOf(s, boatId, wanted){
    if(!isOwner(s)) return boatId;
    if(!wanted) return null; // works for all boats, in the office
    return (await boatsFor(s, boatId)).some(b => b.id === wanted) ? wanted : undefined;
  }

  // Everybody's pay for one month, worked out from their days, leave and trips.
  async function payFor(organizationId, m){
    const { from, to } = rules.daysOfMonth(m);
    const all = await everyone(organizationId), ids = all.map(p => p.id);
    const [set, days, leave, saved, done] = await Promise.all([
      rulesOf(organizationId),
      sql`SELECT person_id, day, status, overtime, holiday FROM staff_days WHERE person_id = ANY(${ids}::text[]) AND day >= ${from} AND day <= ${to}`,
      sql`SELECT * FROM staff_leave WHERE person_id = ANY(${ids}::text[]) AND status = 'approved' AND from_day <= ${to} AND to_day >= ${from}`,
      sql`SELECT * FROM staff_pay WHERE person_id = ANY(${ids}::text[]) AND month = ${m}`,
      tripsDone(organizationId, m),
    ]), spans = await elsewhere(organizationId, all, from);
    const boatThen = (p, t) => { const b = p.before.find(x => leavesAt(t) < x.until); return b ? b.boatId : p.boatId; };
    // Trips of the boat they were on then, without those they were taken off or that went while
    // they were with another boat, and those on another boat.
    const tripsOf = p => done.filter(t => t.crew && t.crew.add.includes(p.id) || (t.boat_id === boatThen(p, t) && !(t.crew && t.crew.off.includes(p.id)) && !(CREW.includes(p.job) && elsewhereAt(spans.get(p.id), t)))).length;
    return all.filter(p => !p.leftAt || saved.some(x => x.person_id === p.id)).map(p => {
      const kept = saved.find(x => x.person_id === p.id), paid = kept && kept.paid_at;
      const count = rules.countMonth(m, days.filter(d => d.person_id === p.id), leave.filter(l => l.person_id === p.id).map(showLeave));
      const extra = kept ? kept.extra : { trips: p.pay && p.pay.type !== 'monthly' ? tripsOf(p) : 0, allowance: 0, advance: 0, note: '' };
      return { id: p.id, name: p.name, job: p.job, boatId: p.boatId, terms: p.pay, count, extra, slip: paid ? kept.slip : p.pay ? rules.payslip(p.pay, count, extra, set) : null, paidAt: paid || null };
    });
  }

  return { ensureSchema, addRoutes, everyone, withMobile, accounts, hasOther, allowOf, mayAccept, crewOf, onTrip, standInFor };
};
