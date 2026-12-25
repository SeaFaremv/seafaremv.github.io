// Lets server.js run against an ordinary local Postgres during tests:
//   node -r ./test/neon-local.js server.js
const Module = require('module');
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const neon = () => (parts, ...values) =>
  pool.query(parts.reduce((all, p, i) => all + (i ? '$' + i : '') + p, ''), values).then(r => r.rows);
const load = Module._load;
Module._load = function(name, ...rest){ return name === '@neondatabase/serverless' ? { neon } : load.call(this, name, ...rest); };
