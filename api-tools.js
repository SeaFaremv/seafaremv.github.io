// Small things the fleet, staff, booking and money addresses share.
const access = require('./access');

const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const PHOTO_MAX = 3000000;
const LEADS = ['owner', 'manager'], EVERYONE = ['owner', 'manager', 'staff'];

const answer = work => async (req, res, next) => {
  try{ await work(req, res, next); }
  catch(e){ console.error(e); res.status(500).json({ ok:false, error:'Something went wrong. Try again.' }); }
};
const no = (res, status, error) => res.status(status).json({ ok:false, error });
const madeByKey = s => `${s.role}:${s.userKey || ''}`;
const isLead = s => LEADS.includes(s.role);
// The phone chooses the id of what it adds, so sending it twice saves it once.
const goodId = id => typeof id === 'string' && /^[\w-]{8,64}$/.test(id);
// null: no photo. false: something that isn't a usable photo.
function photoOf(v, allowed = true){
  if(v === undefined || v === null) return null;
  return allowed && typeof v === 'string' && v.length <= PHOTO_MAX && PHOTO.test(v) ? v : false;
}

// For staff, one of these has to be turned on by the owner. `req.can` then
// says what else this person may do.
const NOT_ALLOWED = 'The owner has not turned this on for you.';
const createNeeds = allowOf => (...keys) => answer(async (req, res, next) => {
  req.can = await allowOf(req.session, req.boatId);
  if(!keys.length || keys.some(k => req.can[k])) next();
  else no(res, 403, NOT_ALLOWED);
});

// The name to show beside an entry, as the boat knows this person now.
const createNames = sql => async function nameOf(s, boatId){
  if(s.role === 'owner'){
    const rows = await sql`SELECT owner_name FROM organizations WHERE id = ${s.organizationId}`;
    return (rows[0] && rows[0].owner_name) || 'Owner';
  }
  const rows = await sql`SELECT value->${access.PEOPLE_KEYS[s.role]}::text AS people FROM app_data WHERE boat_id = ${boatId} AND key = 'settings'`;
  const people = rows[0] && Array.isArray(rows[0].people) ? rows[0].people : [];
  const me = people.find(p => access.userKey(p) === s.userKey);
  return (me && me.name) || (s.role === 'manager' ? 'Manager' : 'Staff');
};

module.exports = { LEADS, EVERYONE, answer, no, madeByKey, isLead, goodId, photoOf, createNames, createNeeds, NOT_ALLOWED };
