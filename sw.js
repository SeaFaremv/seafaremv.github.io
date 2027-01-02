// Notifications on the phone, also when the app is closed, and the app itself
// for a boat without a signal. Served from the site's root, because a service
// worker only works for the pages below it.
//
// A message is { title, body, url, tag } (see notify-api.js on the server).

self.addEventListener('push', event => {
  let data = {};
  try{ data = event.data ? event.data.json() : {}; }catch(e){ /* not ours: the words below */ }
  event.waitUntil(Promise.all([
    self.registration.showNotification(data.title || 'seePlan', {
      body: data.body || 'You have a new notification.',
      icon: '/icon-192.png', badge: '/icon-192.png', tag: data.tag || 'seafare',
      data: { url: data.url || '/' },
    }),
    // An open page looks at its list again.
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => list.forEach(c => c.postMessage({ seafare: 'notice' }))),
  ]));
});

// Tapping it opens what it is about, in the app that is already open if it is
// the same side (/fleet/, /customer/ or /admin/).
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin), side = u => new URL(u).pathname.split('/')[1];
  if(url.origin !== self.location.origin) return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async list => {
    const page = list.find(c => side(c.url) === side(url.href));
    if(!page) return self.clients.openWindow(url.href);
    await page.focus();
    page.postMessage({ seafare: 'open', url: url.pathname + url.hash });
  }));
});

/* ---------------- Opening the app without a signal ----------------
   The page of the boat side says which files it is made of (fleet/no-signal.js).
   They are kept together, one version at a time, and only used when the site
   doesn't answer: with a signal the newest page always comes first. */
const KEPT = 'seeplan-app-', PAGE = '/?side=fleet';
self.addEventListener('message', event => {
  const x = event.data || {};
  if(x.seafare !== 'keep' || !/^\d+$/.test(x.version) || !Array.isArray(x.files)) return;
  event.waitUntil((async () => {
    const name = KEPT + x.version;
    if(await (await caches.open(name)).match(PAGE)) return;
    const page = await fetch(PAGE, { cache: 'reload' });
    if(!page.ok || !(await page.clone().text()).includes(`start.js?v=${x.version}"`)) return; // a newer one is out
    const box = await caches.open(name);
    await box.addAll(x.files.filter(f => typeof f === 'string' && /^\/(app|fleet|lib)\//.test(f)));
    await box.put(PAGE, page); // last: without it nothing of this version is used
    for(const old of await caches.keys()) if(old.startsWith(KEPT) && old !== name) await caches.delete(old);
  })().catch(e => console.error('app not kept', e)));
});
async function keptPage(){
  for(const name of (await caches.keys()).filter(n => n.startsWith(KEPT)).reverse()){ const page = await (await caches.open(name)).match(PAGE); if(page) return page; }
}
self.addEventListener('fetch', event => {
  const req = event.request, url = new URL(req.url);
  if(req.method !== 'GET' || url.origin !== self.location.origin) return;
  const side = url.searchParams.get('side');
  if(req.mode === 'navigate' && (url.pathname.startsWith('/fleet/') || (url.pathname === '/' && (!side || side === 'fleet')))){
    event.respondWith((async () => {
      const there = fetch(req), wait = new Promise(r => setTimeout(r, 6000));
      const first = await Promise.race([there.catch(() => null), wait]);
      return first || (await keptPage()) || there;
    })());
  } else if(req.mode !== 'navigate' && /^\/(app|fleet|lib)\//.test(url.pathname)){
    event.respondWith(fetch(req).catch(async e => (await caches.match(req)) || Promise.reject(e)));
  }
});
