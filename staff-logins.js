// A boat's list of people who can sign in as staff (staffUsers in its
// settings), changed inside the database so nothing saved at the same moment
// is lost.
const { PRO_ON } = require('./plans');

module.exports = function createLogins(sql){
  return {
    // Adds this person, or changes what is given.
    put: (boatId, key, change) => sql`
      INSERT INTO app_data AS d (boat_id, key, value, updated_at) VALUES (${boatId}, 'settings', jsonb_build_object('staffUsers', jsonb_build_array(${JSON.stringify(change)}::jsonb)), clock_timestamp())
      ON CONFLICT (boat_id, key) DO UPDATE SET updated_at = clock_timestamp(), value = jsonb_set(d.value, '{staffUsers}', (
        SELECT COALESCE(jsonb_agg(u) FILTER (WHERE COALESCE(NULLIF(u->>'id', ''), NULLIF(u->>'username', ''), u->>'name') IS DISTINCT FROM ${key}::text), '[]'::jsonb)
          || jsonb_build_array(COALESCE((jsonb_agg(u) FILTER (WHERE COALESCE(NULLIF(u->>'id', ''), NULLIF(u->>'username', ''), u->>'name') = ${key}::text))->0, '{}'::jsonb) || ${JSON.stringify(change)}::jsonb)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.value->'staffUsers') = 'array' THEN d.value->'staffUsers' ELSE '[]'::jsonb END) AS u))`,
    drop: (boatId, list, key) => sql`
      UPDATE app_data SET updated_at = clock_timestamp(), value = jsonb_set(value, ${`{${list}}`}::text[], COALESCE((
        SELECT jsonb_agg(u) FROM jsonb_array_elements(value->${list}::text) AS u
        WHERE COALESCE(NULLIF(u->>'id', ''), NULLIF(u->>'username', ''), u->>'name') IS DISTINCT FROM ${key}::text), '[]'::jsonb))
      WHERE boat_id = ${boatId} AND key = 'settings' AND jsonb_typeof(value->${list}::text) = 'array'`,
    // A new PIN for somebody on one of the lists (staffUsers or managerUsers).
    setPin: (boatId, list, key, pin) => sql`
      UPDATE app_data SET updated_at = clock_timestamp(), value = jsonb_set(value, ${`{${list}}`}::text[], (
        SELECT jsonb_agg(CASE WHEN COALESCE(NULLIF(u->>'id', ''), NULLIF(u->>'username', ''), u->>'name') = ${key}::text THEN u || jsonb_build_object('pin', ${pin}::text) ELSE u END)
        FROM jsonb_array_elements(value->${list}::text) AS u))
      WHERE boat_id = ${boatId} AND key = 'settings' AND jsonb_typeof(value->${list}::text) = 'array' AND jsonb_array_length(value->${list}::text) > 0`,
    async all(boatId, name = 'staffUsers'){
      const rows = await sql`SELECT value->${name}::text AS list FROM app_data WHERE boat_id = ${boatId} AND key = 'settings'`;
      return rows.length && Array.isArray(rows[0].list) ? rows[0].list : [];
    },
    // Why nobody more can be added to this boat, or ''.
    async full(boatId){
      if(!PRO_ON) return '';
      const [r] = await sql`SELECT o.plan_limits_enabled AS limited, o.is_pro FROM boats b JOIN organizations o ON o.id = b.organization_id WHERE b.id = ${boatId}`;
      const most = r.is_pro ? 10 : 2;
      return r.limited && (await this.all(boatId)).length >= most ? `Your plan allows up to ${most} staff per boat.` : '';
    },
  };
};
