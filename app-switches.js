// What the Super Admin can switch on and off for the whole app: ticketing,
// cargo and new accounts. A closed door is closed here, on the server, for
// every address that leads through it; the pages only say so beforehand.
const { answer, no } = require('./api-tools');

const FRESH = 30000; // another server looks again after this long
// `on`: how it is until somebody changes it. `doors`: the addresses it closes.
const SWITCHES = {
  customerTickets: { on: false, words: 'Customers can book tickets', closed: 'Ticket booking is not open right now.', doors: [
    ['GET', /^\/api\/public\/speed\/trips(\/[^/]+)?\/?$/i], ['POST', /^\/api\/public\/speed\/trips\/[^/]+\/bookings\/?$/i], ['GET', /^\/api\/public\/hire\/boats\/?$/i], ['POST', /^\/api\/public\/hire\/?$/i]] },
  agentTickets: { on: true, words: 'Agents can book tickets', closed: 'Booking by agents is not open right now.', doors: [['GET', /^\/api\/agent\/trips(\/[^/]+)?\/?$/i], ['POST', /^\/api\/agent\/trips\/[^/]+\/bookings\/?$/i], ['GET', /^\/api\/agent\/hire\/boats\/?$/i], ['POST', /^\/api\/agent\/hire\/?$/i]] },
  boatTickets: { on: true, words: 'Boats can sell tickets', closed: 'Ticket sales are switched off by seePlan right now.', doors: [['POST', /^\/api\/speed\/[^/]+\/trips\/[^/]+\/bookings\/?$/i]] },
  slips: { on: true, words: 'Customers can send payment slips', closed: 'Slips can\u2019t be sent right now. Call the boat.', doors: [['POST', /^\/api\/public\/speed\/tickets\/[^/]+\/slip\/?$/i]] },
  cancels: { on: true, words: 'Customers can cancel unpaid bookings', closed: 'Bookings can\u2019t be cancelled here right now. Call the boat.', doors: [['POST', /^\/api\/public\/speed\/tickets\/[^/]+\/cancel\/?$/i]] },
  autoSales: { on: false, words: 'New speedboat companies can sell to customers at once' },
  customerCargo: { on: true, words: 'Customers can send cargo', closed: 'Sending cargo is not open right now.', doors: [['POST', /^\/api\/public\/boats\/[^/]+\/shipments\/?$/i]] },
  cargoAccept: { on: true, words: 'Boats accept customers\u2019 cargo first' },
  startLoading: { on: true, words: 'Boats can start loading', closed: 'Loading is switched off by seePlan right now.', doors: [['POST', /^\/api\/cargo\/[^/]+\/trips\/[^/]+\/use\/?$/i]] },
  tracking: { on: true, words: 'Customers can find their cargo', closed: 'Finding cargo is not open right now. Call the boat.', doors: [['GET', /^\/api\/public\/boats\/[^/]+\/track\/?$/i]] },
  newCompanies: { on: true, words: 'New companies can sign up', closed: 'New companies can\u2019t sign up right now.', doors: [['POST', /^\/api\/signup\/?$/i]] },
  newBoats: { on: true, words: 'Companies can add boats', closed: 'Boats can\u2019t be added right now.', doors: [['POST', /^\/api\/(boat-requests|boats\/first-free)\/?$/i]] },
  newCustomers: { on: true, words: 'New customers can create an account', closed: 'New accounts can\u2019t be created right now.' }, // customer-api.js knows who is new
};
const NUMBERS = {
  mostSeats: { is: 6, of: [1, 2, 4, 6, 8, 10], words: 'Most seats in one booking' },
  closesMins: { is: 30, of: [0, 15, 30, 60, 120, 180], words: 'Customers\u2019 booking closes, minutes before' },
};
const START = Object.fromEntries([...Object.entries(SWITCHES).map(([k, s]) => [k, s.on]), ...Object.entries(NUMBERS).map(([k, n]) => [k, n.is])]);
const good = (k, v) => Object.hasOwn(SWITCHES, k) ? typeof v === 'boolean' : Object.hasOwn(NUMBERS, k) && NUMBERS[k].of.includes(v);
const DOORS = Object.entries(SWITCHES).flatMap(([k, s]) => (s.doors || []).map(([method, path]) => ({ k, method, path })));
// For the list of what was done.
const deedOf = b => Object.entries(b || {}).filter(([k, v]) => good(k, v)).map(([k, v]) => `${(SWITCHES[k] || NUMBERS[k]).words}: ${v === true ? 'on' : v === false ? 'off' : v}`).join(', ') || 'Changed a setting';

function createSwitches({ sql, requireAdmin }){
  let kept = null, at = 0;
  async function ensureSchema(){
    await sql`ALTER TABLE admin_settings ADD COLUMN IF NOT EXISTS switches JSONB NOT NULL DEFAULT '{}'::jsonb`;
  }
  const clean = saved => ({ ...START, ...Object.fromEntries(Object.entries(saved || {}).filter(([k, v]) => good(k, v))) });
  async function all(){
    if(kept && Date.now() - at < FRESH) return kept;
    const [row] = await sql`SELECT switches FROM admin_settings WHERE id = 'admin'`;
    kept = clean(row && row.switches); at = Date.now();
    return kept;
  }
  const refuse = (res, k) => res.status(403).json({ ok:false, switchedOff: k, error: SWITCHES[k].closed });
  // Before all other addresses.
  async function guard(req, res, next){
    const method = req.method === 'HEAD' ? 'GET' : req.method, door = DOORS.find(d => d.method === method && d.path.test(req.path));
    if(!door) return next();
    try{ if((await all())[door.k]) return next(); }
    catch(e){ console.error('switches not read', e); return res.status(500).json({ ok:false, error:'Something went wrong. Try again.' }); }
    refuse(res, door.k);
  }
  function addRoutes(app){
    app.get('/api/admin/switches', requireAdmin, answer(async (req, res) => { at = 0; res.json({ ok:true, switches: await all() }); }));
    app.post('/api/admin/switches', requireAdmin, answer(async (req, res) => {
      const sent = Object.entries(req.body || {});
      if(!sent.length || !sent.every(([k, v]) => good(k, v))) return no(res, 400, 'This setting can\u2019t be changed like that.');
      const json = JSON.stringify(Object.fromEntries(sent));
      const [row] = await sql`
        INSERT INTO admin_settings AS a (id, switches) VALUES ('admin', ${json}::jsonb)
        ON CONFLICT (id) DO UPDATE SET switches = a.switches || ${json}::jsonb, updated_at = now() RETURNING switches`;
      kept = clean(row.switches); at = Date.now();
      res.json({ ok:true, switches: kept });
    }));
  }
  return { ensureSchema, addRoutes, guard, all, refuse };
}
module.exports = Object.assign(createSwitches, { SWITCHES, NUMBERS, START, deedOf });
