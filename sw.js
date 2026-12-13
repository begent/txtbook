// 앱 껍데기만 담아 두어 비행기 모드에서도 열린다. 책은 IndexedDB 에 있다.
const CACHE = 'txtbook-v3';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icon.svg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
// 네트워크 먼저, 안 되면 담아 둔 것
self.addEventListener('fetch', e => {
  // 다른 앱의 「공유 → 책장」: 받은 파일을 상자에 넣고 책꽂이로 — 앱이 열리면 꽂는다
  if (e.request.method === 'POST' && new URL(e.request.url).pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      const fd = await e.request.formData();
      const box = await caches.open('txtbook-inbox');
      let i = 0;
      for (const f of fd.getAll('books')) if (f && f.size) await box.put(`./inbox/${Date.now()}-${i++}`, new Response(f, { headers: { 'x-name': encodeURIComponent(f.name || 'book.txt') } }));
      return Response.redirect('./?inbox=1', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request)));
});
