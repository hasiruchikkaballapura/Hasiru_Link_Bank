/* Hasiru Link Bank: opens the page without internet, and sends waiting links when the internet returns (Android).
   Raise CACHE when any page file changes. */
importScripts('outbox.js');
const CACHE = 'hasiru-link-bank-1.2';
const FILES = ['./', 'outbox.js', 'manifest.json', 'icons/icon-192.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil((async () => {
  // Caches are shared by every form on this address: remove only our own old ones.
  for (const k of await caches.keys()) if (k.startsWith('hasiru-link-bank-') && k !== CACHE && k !== 'hasiru-link-bank-fonts') await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.host)) {
    e.respondWith(caches.open('hasiru-link-bank-fonts').then(async c => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const r = await fetch(e.request);
      c.put(e.request, r.clone());
      return r;
    }));
  } else if (u.origin === location.origin) {
    // Newest page when the internet is good; the saved copy when it is slow or missing.
    e.respondWith((async () => {
      const c = await caches.open(CACHE), key = e.request.mode === 'navigate' ? './' : e.request;
      const net = fetch(e.request).then(r => { if (r.ok) c.put(key, r.clone()); return r; });
      net.catch(() => {});
      const saved = await c.match(key);
      if (!saved) return net;
      return Promise.race([net.catch(() => saved), new Promise(r => setTimeout(r, 2500, saved))]);
    })());
  }
});

self.addEventListener('sync', e => {
  if (e.tag !== 'send-links') return;
  e.waitUntil((async () => {
    const url = await Outbox.get('exec');
    if (!url) return;
    const res = await Outbox.flush(async b => (await fetch(url, { method: 'POST', body: JSON.stringify(b) })).json());
    for (const c of await self.clients.matchAll()) c.postMessage('sent');
    if (res === 'offline') throw new Error('try again later');
  })());
});
