// The company and its owner, changed one line at a time on "Company and owner".
// The numbers are changed with a code (boat-number-api.js). Every boat has its
// own bank account and links; one that has none, or still the company's, goes
// along when the company's changes.
const access = require('./access');
const crypto = require('crypto');
const { answer, no } = require('./api-tools');

const TAKEN = 'That company name is already taken. Choose a different one.';
const clean = v => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
// A mobile number, or a link. '' when empty, null when it is neither.
function linkOf(v, sites){
  const text = clean(v);
  if(!text) return '';
  const [mobile, more] = access.mobileKeys(text);
  if(/^[+\d\s()-]+$/.test(text)) return !more && /^[79]\d{6}$/.test(mobile || '') ? mobile : null;
  try{
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`), host = url.hostname.toLowerCase();
    if(!/^https?:$/.test(url.protocol) || !host.includes('.') || text.length > 500 || /\s/.test(text)) return null;
    return !sites || sites.some(s => host === s || host.endsWith('.' + s)) ? url.href : null;
  }catch(e){ return null; }
}
const LINKS = {
  trackingLink: v => { const link = linkOf(v); return link === null || /^\d*$/.test(link) && link ? { error: 'Check the tracking link. Copy the whole link.' } : { link }; },
  whatsappLink: v => { const link = linkOf(v, ['whatsapp.com', 'wa.me']); return link === null ? { error: 'Write a WhatsApp number or a WhatsApp group link.' } : { link }; },
  viberLink: v => { const link = linkOf(v, ['viber.com']); return link === null ? { error: 'Write a Viber number or a Viber group link.' } : { link }; },
};

// The name typed to delete a company: capitals, spaces and the kind of quote don't matter.
const sameName = (a, b) => { const plain = v => clean(v).replace(/[\u2018\u2019\u02bc`\u00b4]/g, "'").replace(/[\u201c\u201d]/g, '"').toLowerCase(); return !!plain(a) && plain(a) === plain(b); };
const some = (n, one, more) => n === 1 ? one : more.replace('{n}', n);

module.exports = function createCompany({ sql, auth, encryptField, decryptField, account, verifySecret, notifyAdmin }){
  const ensureSchema = () => sql`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS whatsapp_link TEXT`;
  async function boatsOf(organizationId){
    const rows = await sql`SELECT b.id, d.value->>'bankAccountNumber' AS number, d.value->'tripDefaults' AS links FROM boats b LEFT JOIN app_data d ON d.boat_id = b.id AND d.key = 'settings' WHERE b.organization_id = ${organizationId}`;
    return rows.map(b => ({ id: b.id, number: decryptField(b.number, b.id) || '', links: b.links || {} }));
  }
  // Only the parts named, so what somebody else saves meanwhile is kept.
  const patchBoat = (id, set, links) => sql`
    INSERT INTO app_data AS d (boat_id, key, value, updated_at) VALUES (${id}, 'settings', ${JSON.stringify({ ...set, tripDefaults: links })}::jsonb, clock_timestamp())
    ON CONFLICT (boat_id, key) DO UPDATE SET updated_at = clock_timestamp(), value = d.value || ${JSON.stringify(set)}::jsonb || jsonb_build_object('tripDefaults',
      CASE WHEN jsonb_typeof(d.value->'tripDefaults') = 'object' THEN d.value->'tripDefaults' ELSE '{}'::jsonb END || ${JSON.stringify(links)}::jsonb)`;

  /* ---------------- Deleting the company ---------------- */
  // What goes with it, and what has to be settled first: nobody should lose a
  // seat or their money because the company is gone.
  async function leaving(org){
    const [n] = await sql`SELECT
      (SELECT count(*) FROM boats WHERE organization_id = ${org})::int AS boats,
      (SELECT count(*) FROM staff_people WHERE organization_id = ${org})::int AS staff,
      (SELECT count(*) FROM speed_trips WHERE organization_id = ${org} AND status = 'sea')::int
        + (SELECT count(*) FROM boats b JOIN app_data d ON d.boat_id = b.id AND d.key = 'trips', jsonb_array_elements(CASE WHEN jsonb_typeof(d.value) = 'array' THEN d.value ELSE '[]'::jsonb END) x
           WHERE b.organization_id = ${org} AND x->>'departed' = 'true' AND COALESCE(x->>'finished', '') <> 'true')::int AS sea,
      (SELECT count(*) FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.organization_id = ${org} AND t.status = 'open' AND b.status <> 'cancelled' AND (b.paid_at IS NOT NULL OR b.got_at IS NOT NULL OR b.slip IS NOT NULL OR b.keep_until IS NULL OR b.keep_until > now()))::int AS bookings,
      (SELECT count(*) FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id WHERE t.organization_id = ${org} AND b.status = 'cancelled' AND b.refund + b.refund_usd > 0 AND b.refunded_at IS NULL)::int AS refunds`;
    const first = [
      n.sea && some(n.sea, '1 boat is at sea. Finish its trip first.', '{n} boats are at sea. Finish their trips first.'),
      n.bookings && some(n.bookings, '1 booking is on a trip that has not left. Cancel the booking or the trip first.', '{n} bookings are on trips that have not left. Cancel those bookings or trips first.'),
      n.refunds && some(n.refunds, '1 customer still waits for a refund.', '{n} customers still wait for a refund.'),
    ].filter(Boolean);
    return { boats: n.boats, staff: n.staff, first };
  }

  function addRoutes(app){
    app.get('/api/org/leaving', auth.requireOwner, answer(async (req, res) => res.json({ ok:true, ...await leaving(req.session.organizationId) })));
    // The owner closes the company: everything under it goes. Their numbers stay
    // free, so they can sign up again.
    app.delete('/api/org', auth.limit('org-delete', 30, 60), auth.requireOwner, answer(async (req, res) => {
      const { organizationId: org } = req.session, b = req.body || {}, [o] = await sql`SELECT boat_name, owner_name, mobile, passkey_hash FROM organizations WHERE id = ${org}`;
      if(!sameName(b.name, o.boat_name)) return no(res, 400, 'That is not the name of your company.');
      const right = await auth.startAttempt(req, res, `delete:${org}`);
      if(!right) return;
      if(!verifySecret(typeof b.passkey === 'string' ? b.passkey : '', o.passkey_hash)) return no(res, 400, 'Incorrect PIN or password.');
      await right();
      const { first } = await leaving(org);
      if(first.length) return res.status(409).json({ ok:false, error: first.join(' '), first });
      const who = [`owner:${org}`, ...(await sql`SELECT id FROM staff_people WHERE organization_id = ${org}`).map(p => `person:${p.id}`)];
      await sql.transaction([
        sql`DELETE FROM notices WHERE who = ANY(${who}::text[])`, sql`DELETE FROM notices_seen WHERE who = ANY(${who}::text[])`, sql`DELETE FROM push_devices WHERE who = ANY(${who}::text[])`,
        sql`DELETE FROM app_data WHERE boat_id IN (SELECT id FROM boats WHERE organization_id = ${org})`,
        sql`INSERT INTO deleted_accounts (id, mobile, boat_name, owner_name, reason) VALUES (${'del-' + crypto.randomUUID()}, ${o.mobile}, ${o.boat_name}, ${o.owner_name}, 'deleted_by_owner')`,
        sql`DELETE FROM organizations WHERE id = ${org}`, // the rest goes with it
      ]);
      await notifyAdmin('company_deleted', `${o.boat_name} was deleted by its owner, ${o.owner_name} (${o.mobile}).`);
      res.json({ ok:true });
    }));
    app.put('/api/org/details', auth.limit('org-details', 120, 60), auth.requireOwner, answer(async (req, res) => {
      const { organizationId: org } = req.session, b = req.body || {}, has = k => typeof b[k] === 'string', work = [];
      if(has('companyName')){
        const name = clean(b.companyName);
        if(!name) return no(res, 400, 'Enter the name of your company.');
        if(name.length > 80) return no(res, 400, 'That name is too long.');
        if((await sql`SELECT 1 FROM organizations WHERE lower(boat_name) = lower(${name}) AND id <> ${org}`).length) return no(res, 409, TAKEN);
        work.push(sql`UPDATE organizations SET boat_name = ${name}, company_named = true WHERE id = ${org}`);
      }
      if(has('ownerName')){
        const name = clean(b.ownerName);
        if(!name) return no(res, 400, 'Enter the owner\u2019s name.');
        if(name.length > 80) return no(res, 400, 'That name is too long.');
        work.push(sql`UPDATE organizations SET owner_name = ${name} WHERE id = ${org}`);
      }
      if(has('gmail')){
        const mail = b.gmail.trim();
        if(mail && (mail.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail))) return no(res, 400, 'Check the email address.');
        work.push(sql`UPDATE organizations SET gmail = ${mail || null} WHERE id = ${org}`);
      }
      const [old] = await sql`SELECT bank_account_number, tracking_link, viber_link, whatsapp_link FROM organizations WHERE id = ${org}`;
      const boats = await boatsOf(org), patches = new Map(boats.map(x => [x.id, { set: {}, links: {} }]));
      if(has('bankAccountName') || has('bankAccountNumber')){
        const name = clean(b.bankAccountName), number = clean(b.bankAccountNumber).replace(/[\s-]/g, '');
        if(!name !== !number) return no(res, 400, 'Enter both the name and the number of the account.');
        if(name.length > 100 || number && !/^\d{5,20}$/.test(number)) return no(res, 400, 'Check the account number.');
        const was = decryptField(old.bank_account_number, org) || '';
        work.push(sql`UPDATE organizations SET bank_account_name = ${name ? encryptField(name, org) : null}, bank_account_number = ${number ? encryptField(number, org) : null} WHERE id = ${org}`);
        for(const x of boats) if(!x.number || x.number === was) Object.assign(patches.get(x.id).set, { bankAccountName: name && encryptField(name, x.id), bankAccountNumber: number && encryptField(number, x.id) });
      }
      for(const [key, was] of [['trackingLink', old.tracking_link], ['viberLink', old.viber_link], ['whatsappLink', old.whatsapp_link]]){
        if(!has(key)) continue;
        const { link, error } = LINKS[key](b[key]);
        if(error) return no(res, 400, error);
        work.push(key === 'trackingLink' ? sql`UPDATE organizations SET tracking_link = ${link || null} WHERE id = ${org}`
          : key === 'viberLink' ? sql`UPDATE organizations SET viber_link = ${link || null} WHERE id = ${org}` : sql`UPDATE organizations SET whatsapp_link = ${link || null} WHERE id = ${org}`);
        // A tracking link follows one boat, so it isn't given to several.
        for(const x of boats) if(x.links[key] ? x.links[key] === was : key !== 'trackingLink' || boats.length === 1) patches.get(x.id).links[key] = link;
      }
      for(const [id, p] of patches) if(Object.keys({ ...p.set, ...p.links }).length) work.push(patchBoat(id, p.set, p.links));
      if(!work.length) return no(res, 400, 'Nothing to save.');
      try{ await sql.transaction(work); }
      catch(e){ if(e.code === '23505') return no(res, 409, TAKEN); throw e; }
      res.json(await account((await sql`SELECT * FROM organizations WHERE id = ${org}`)[0]));
    }));
  }
  return { ensureSchema, addRoutes };
};
