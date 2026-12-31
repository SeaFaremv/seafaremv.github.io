const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { originAllowed, sameSecret, goodRecord, isPicture } = require('../security');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('only the app\u2019s own pages may call the server from a browser', () => {
  const live = { RENDER: 'true', APP_URL: 'https://app.example.com/' };
  for(const o of ['https://seeplan.viyafaari.app', 'https://seafaremv.github.io', 'https://app.example.com']) assert.equal(originAllowed(o, live), true, o);
  for(const o of ['https://evil.example', 'http://seeplan.viyafaari.app', 'https://seeplan.viyafaari.app.evil.example', 'null', 'http://127.0.0.1:8099']) assert.equal(originAllowed(o, live), false, o);
  assert.equal(originAllowed('http://127.0.0.1:8099', {}), true); // while testing
});
test('secrets are compared whole, and an empty one never fits', () => {
  assert.equal(sameSecret('abc', 'abc'), true);
  for(const [a, b] of [['abc', 'abd'], ['', ''], [undefined, undefined], ['abc', undefined], [['abc'], 'abc']]) assert.equal(sameSecret(a, b), false);
});
test('codes and photos of a record can\u2019t carry markup; names and notes can', () => {
  const s = { id: 'CF-1', status: 'loaded', tripId: 't1', name: 'O\'Neil <3', note: '"fragile"', total: 5, photo: 'data:image/jpeg;base64,AAAA', items: [{ name: 'Box 25"', qty: 2, price: '3.5' }] };
  assert.equal(goodRecord(s), true);
  assert.equal(goodRecord({ ...s, photo: null, items: undefined }), true);
  for(const bad of [{ id: '"><img src=x>' }, { status: 'x" onclick="' }, { items: [{ qty: '<b>' }] }, { photo: 'x" onerror="alert(1)' }, { id: { a: 1 } }]) assert.equal(goodRecord({ ...s, ...bad }), false, JSON.stringify(bad));
  assert.equal(isPicture('data:image/svg+xml;base64,AAAA'), false);
});
test('the page runs only scripts of this site, and none written inside it', () => {
  const page = read('index.html');
  assert.match(page, /http-equiv="Content-Security-Policy" content="[^"]*script-src 'self';/);
  const tags = page.match(/<script[^>]*>/g);
  for(const tag of tags){
    const [, file] = /^<script src="\/([^"?]+)\?v=\d+">$/.exec(tag) || assert.fail(tag);
    assert.ok(fs.existsSync(path.join(__dirname, '..', file)), file);
  }
  assert.equal(new Set(page.match(/\?v=(\d+)">/g).filter(v => v !== '?v=2">')).size, 1); // all of one version
  for(const f of ['app/app.js', ...fs.readdirSync(path.join(__dirname, '..', 'fleet')).filter(x => x.endsWith('.js')).map(x => 'fleet/' + x)]){
    for(const [, url] of read(f).matchAll(/loadScriptOnce\('([^']+)'/g)) assert.ok(url.startsWith('/lib/') && fs.existsSync(path.join(__dirname, '..', url)), url);
  }
});
test('server files are left out of the website, and the example has no secrets', () => {
  const left = read('_config.yml').match(/^ {2}- .+$/gm).map(x => x.slice(4).replace(/"/g, ''));
  const out = f => left.some(p => p === f || (p.startsWith('*') && f.endsWith(p.slice(1))));
  for(const f of fs.readdirSync(path.join(__dirname, '..')).filter(x => /\.(js|sql|md|example)$|^package|^docs$|^test$/.test(x) && x !== 'sw.js')) assert.ok(out(f), f);
  for(const line of read('env.example').split('\n').filter(x => /^[A-Z_]*(SECRET|PRIVATE|PASSWORD|KEY|TOKEN)[A-Z_]*=/.test(x) && !/VERSION/.test(x))) assert.match(line, /=$/);
});

test('every file the page loads is on the website', () => {
  const left = read('_config.yml').match(/^ {2}- .+$/gm).map(x => x.slice(4).replace(/"/g, '')).map(x => new RegExp(`(^|/)${x.replace(/\./g, '\\.').replace(/\*/g, '.*')}(/|$)`));
  const used = [...read('index.html').matchAll(/(?:src|href)="\/([\w./-]+\.(?:js|css))/g)].map(x => x[1]);
  assert.ok(used.length > 25);
  for(const file of used) assert.ok(fs.existsSync(path.join(__dirname, '..', file)) && !left.some(x => x.test(file)), `${file} is left out of the website`);
});
