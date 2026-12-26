// Lets server.js run against an ordinary local Postgres during tests:
//   node -r ./test/neon-local.js server.js
const Module = require('module');
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
// Like the real one, a query runs when it is awaited, or as part of
// sql.transaction([...]).
const neon = () => {
  const sql = (parts, ...values) => {
    const text = typeof parts === 'string' ? parts : parts.reduce((all, p, i) => all + (i ? '$' + i : '') + p, '');
    const run = db => db.query(text, values).then(r => r.rows);
    return { run, then: (ok, no) => run(pool).then(ok, no), catch: no => run(pool).catch(no) };
  };
  sql.transaction = async list => {
    const db = await pool.connect();
    try{
      await db.query('BEGIN');
      const out = [];
      for(const q of list) out.push(await q.run(db));
      await db.query('COMMIT');
      return out;
    }catch(e){ await db.query('ROLLBACK'); throw e; }
    finally{ db.release(); }
  };
  return sql;
};
// Text messages are written to SMS_FILE instead of being sent; a number that
// ends in 0000 fails.
const realFetch = global.fetch;
global.fetch = async (url, o) => {
  if(!/^https:\/\/\w+\.msgowl\.com\//.test(String(url))) return realFetch(url, o);
  if(!o.body || /(phone_number|recipients)":"\d*0000"/.test(o.body)) return new Response('{"message":"no"}', { status: 422 });
  require('fs').appendFileSync(process.env.SMS_FILE, JSON.stringify({ url, key: o.headers.Authorization, ...JSON.parse(o.body) }) + '\n');
  return new Response('{"id":1}', { status: 201 });
};
// Phone notifications are written to PUSH_FILE; a phone with "gone" in its
// address no longer listens.
require('web-push').sendNotification = async (sub, payload) => {
  if(/gone/.test(sub.endpoint)) throw Object.assign(new Error('gone'), { statusCode: 410 });
  if(process.env.PUSH_FILE) require('fs').appendFileSync(process.env.PUSH_FILE, JSON.stringify({ to: sub.endpoint, ...JSON.parse(payload) }) + '\n');
};
const load = Module._load;
Module._load = function(name, ...rest){ return name === '@neondatabase/serverless' ? { neon } : load.call(this, name, ...rest); };
