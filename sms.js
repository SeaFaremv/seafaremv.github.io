// Text messages through MsgOwl (https://msgowl.com/docs). In the server's
// settings: MSGOWL_ACCESS_KEY from the MsgOwl console and, if wanted,
// MSGOWL_SENDER_ID, an approved sender name.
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
async function senderName(){
  if(SENDER) return SENDER;
  const names = JSON.parse(await ask('https://rest.msgowl.com/sms_headers')), ok = Array.isArray(names) && names.find(n => n.status === 'approved');
  if(!ok) throw Object.assign(new Error('no approved sender name'), { status: 'no sender name' });
  return ok.name;
}
const ways = {
  code: (to, code) => ask('https://otp.msgowl.com/send', { phone_number: to, code }),
  message: async (to, code) => ask('https://rest.msgowl.com/messages', { recipients: to, sender_id: await senderName(), body: `${code} is your seePlan code. It works for 10 minutes. Don't give it to anyone.` }),
};

// A Maldives number of seven digits, and a code of six. When it can't be sent
// the error's `reason` says shortly what MsgOwl answered.
async function sendCode(mobile, code){
  const no = [];
  for(const way of SENDER ? ['message', 'code'] : ['code', 'message']){
    try{ await ways[way](`960${mobile}`, code); return; }
    catch(e){
      no.push([way, e.status || 'no answer', e.message]);
      if(!e.status || e.status >= 500) break; // it may have been sent: not a second one
    }
  }
  throw Object.assign(new Error(no.map(x => `${x[0]}: ${x[2]}`).join(' | ')), { reason: no.map(x => `${x[0]}: ${x[1]}`).join(', ') });
}

module.exports = { ready: () => !!KEY, sendCode };
