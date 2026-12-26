// Text messages through MsgOwl (https://msgowl.com/docs). In the server's
// settings: MSGOWL_ACCESS_KEY from the MsgOwl console and, if wanted,
// MSGOWL_SENDER_ID, an approved sender name to use until "seePlan" is one.
//
// MsgOwl has two ways to send: its one-time code service, and ordinary
// messages, which need an approved sender name. A key can be allowed one and
// not the other, so when the first says no the second is tried.
const KEY = (process.env.MSGOWL_ACCESS_KEY || '').trim().replace(/^["']|["']$/g, '').replace(/^AccessKey\s+/i, '').trim();
const SENDER = (process.env.MSGOWL_SENDER_ID || '').trim();

async function ask(url, body){
  const res = await fetch(url, { method: body ? 'POST' : 'GET', headers: { Authorization: `AccessKey ${KEY}`, 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(12000) });
  const words = await res.text();
  if(!res.ok) throw Object.assign(new Error(`${res.status} ${words.slice(0, 200)}`), { status: res.status });
  return words;
}
// The name a message comes from. The app's own as soon as MsgOwl has approved
// it, which is looked up again every ten minutes; until then the one from the
// settings, or any other approved one.
const OWN = 'seePlan', LOOK_AGAIN = 10 * 60000;
let own = null, looked = 0, others = [];
async function lookUp(){
  if(own || Date.now() - looked < LOOK_AGAIN) return own;
  const names = JSON.parse(await ask('https://rest.msgowl.com/sms_headers'));
  looked = Date.now();
  others = (Array.isArray(names) ? names : []).filter(n => n && n.status === 'approved').map(n => String(n.name));
  own = others.find(n => n.toLowerCase() === OWN.toLowerCase()) || null;
  return own;
}
async function senderName(){
  try{ if(await lookUp()) return own; }catch(e){ if(!SENDER) throw e; looked = Date.now(); }
  if(SENDER || others[0]) return SENDER || others[0];
  throw Object.assign(new Error('no approved sender name'), { status: 'no sender name' });
}
const ways = {
  code: (to, code) => ask('https://otp.msgowl.com/send', { phone_number: to, code }),
  message: async (to, code) => ask('https://rest.msgowl.com/messages', { recipients: to, sender_id: await senderName(), body: `${code} is your seePlan code. It works for 10 minutes. Don't give it to anyone.` }),
};

// How the last one went, for the super admin. Forgotten when the server restarts.
let latest = null;

// A Maldives number of seven digits, and a code of six. When it can't be sent
// the error's `reason` says shortly what MsgOwl answered.
async function sendCode(mobile, code){
  const no = [];
  const keep = (ok, why) => { latest = { ok, at: new Date().toISOString(), why: why || '' }; };
  const named = SENDER || await lookUp().catch(() => null);
  for(const way of named ? ['message', 'code'] : ['code', 'message']){
    try{ await ways[way](`960${mobile}`, code); keep(true); return; }
    catch(e){
      no.push([way, e.status || 'no answer', e.message]);
      if(!e.status || e.status >= 500) break; // it may have been sent: not a second one
    }
  }
  const reason = no.map(x => `${x[0]}: ${x[1]}`).join(', ');
  keep(false, reason);
  throw Object.assign(new Error(no.map(x => `${x[0]}: ${x[2]}`).join(' | ')), { reason });
}

module.exports = { ready: () => !!KEY, last: () => latest, sendCode };
