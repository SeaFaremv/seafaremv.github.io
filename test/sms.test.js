const test = require('node:test');
const assert = require('node:assert/strict');

// sms.js with these settings, and MsgOwl answering like this.
async function send(env, answers){
  const asked = [], real = global.fetch;
  Object.assign(process.env, { MSGOWL_ACCESS_KEY: '', MSGOWL_SENDER_ID: '', ...env });
  delete require.cache[require.resolve('../sms')];
  global.fetch = async (url, o) => {
    asked.push({ url: url.split('/').pop(), key: o.headers.Authorization, ...(o.body && JSON.parse(o.body)) });
    const a = answers[asked[asked.length - 1].url];
    if(a === 'lost') throw new TypeError('fetch failed');
    return new Response(typeof a === 'number' ? '{"message":"no"}' : JSON.stringify(a), { status: typeof a === 'number' ? a : 200 });
  };
  const sent = () => asked.filter(x => x.url !== 'sms_headers'); // without looking up the names
  try{ await require('../sms').sendCode('7771234', '123456'); return { asked: sent() }; }
  catch(e){ return { asked: sent(), reason: e.reason, message: e.message }; }
  finally{ global.fetch = real; delete process.env.MSGOWL_ACCESS_KEY; delete process.env.MSGOWL_SENDER_ID; }
}
const names = [{ name: 'WAITING', status: 'pending verification' }, { name: 'BOATS', status: 'approved' }];

test('a code goes out one way, with a key pasted in any shape', async () => {
  const { asked } = await send({ MSGOWL_ACCESS_KEY: ' "AccessKey abc" \n' }, { send: {} });
  assert.deepEqual(asked, [{ url: 'send', key: 'AccessKey abc', phone_number: '9607771234', code: '123456' }]);
});
test('refused by the code service: an ordinary message with the approved name', async () => {
  const { asked, reason } = await send({ MSGOWL_ACCESS_KEY: 'abc' }, { send: 401, sms_headers: names, messages: {} });
  assert.deepEqual([reason, asked.length, asked[1].sender_id, asked[1].recipients], [undefined, 2, 'BOATS', '9607771234']);
  assert.match(asked[1].body, /^123456 /);
  assert.deepEqual((await send({ MSGOWL_ACCESS_KEY: 'abc', MSGOWL_SENDER_ID: 'Wrong' }, { messages: 422, send: {} })).asked.map(x => x.url), ['messages', 'send']);
});
test('the reason is short, and never holds the key or the code', async () => {
  const r = await send({ MSGOWL_ACCESS_KEY: 'abc-key' }, { send: 401, sms_headers: names, messages: 422 });
  assert.equal(r.reason, 'code: 401, message: 422');
  assert.equal(/abc-key|123456/.test(r.reason + r.message), false);
  assert.equal((await send({ MSGOWL_ACCESS_KEY: 'a' }, { send: 401, sms_headers: [names[0]] })).reason, 'code: 401, message: no sender name');
});
test('no answer: it may have gone out, so not a second message', async () => {
  for(const [a, reason] of [['lost', 'code: no answer'], [502, 'code: 502']]){
    const r = await send({ MSGOWL_ACCESS_KEY: 'a' }, { send: a, sms_headers: names, messages: {} });
    assert.deepEqual([r.reason, r.asked.length], [reason, 1]);
  }
});
test('the app\u2019s own name is used as soon as it is approved, whatever the settings say', async () => {
  const own = status => [...names, { name: 'SEEPLAN', status }], old = { MSGOWL_ACCESS_KEY: 'a', MSGOWL_SENDER_ID: 'BOATS' };
  assert.deepEqual((await send(old, { sms_headers: own('approved'), messages: {} })).asked.map(x => x.sender_id), ['SEEPLAN']);
  assert.deepEqual((await send(old, { sms_headers: own('pending verification'), messages: {} })).asked.map(x => x.sender_id), ['BOATS']);
  assert.deepEqual((await send(old, { sms_headers: 401, messages: {} })).asked.map(x => x.sender_id), ['BOATS']);
  assert.deepEqual((await send({ MSGOWL_ACCESS_KEY: 'a' }, { sms_headers: own('approved'), messages: {}, send: {} })).asked.map(x => x.url), ['messages']);
});
