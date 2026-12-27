// The page's scripts share one space for names: the same name in two files
// silently replaces the first one.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');

test('no two page scripts use the same name', () => {
  const root = path.join(__dirname, '..'), seen = new Map(), twice = [];
  const files = [...new Set([...fs.readFileSync(path.join(root, 'index.html'), 'utf8').matchAll(/<script[^>]+src="\/((?:app|fleet)\/[\w.-]+\.js)/g)].map(m => m[1]))];
  assert.ok(files.includes('fleet/agents.js') && files.includes('app/app.js'));
  for(const f of files) for(const [, name] of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/^(?:async )?(?:function|const|let|var) +([\w$]+)/gm)){
    if(seen.has(name)) twice.push(`${name}: ${seen.get(name)}, ${f}`); else seen.set(name, f);
  }
  assert.deepEqual(twice, []);
});
