// Text messages through MsgOwl (https://msgowl.com/docs). In the server's
// settings: MSGOWL_ACCESS_KEY from the MsgOwl console and, once MsgOwl has
// approved a sender name, MSGOWL_SENDER_ID. Without a sender name codes go
// through their own one-time code service.
const KEY = process.env.MSGOWL_ACCESS_KEY, SENDER = process.env.MSGOWL_SENDER_ID;

// A Maldives number of seven digits, and a code of six.
async function sendCode(mobile, code){
  const [url, body] = SENDER
    ? ['https://rest.msgowl.com/messages', { recipients: `960${mobile}`, sender_id: SENDER, body: `${code} is your SeaFare code. It works for 10 minutes. Don't give it to anyone.` }]
    : ['https://otp.msgowl.com/send', { phone_number: `960${mobile}`, code }];
  const res = await fetch(url, { method: 'POST', headers: { Authorization: `AccessKey ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if(!res.ok) throw new Error(`MsgOwl answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

module.exports = { ready: () => !!KEY, sendCode };
