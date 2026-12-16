// يعمل التطبيق حتى بدون إنترنت: الصفحة من الشبكة أولًا، والنسخة المحفوظة عند الانقطاع
const CACHE = 'shawahid-v6';
const FILES = ['./', './manifest.json', './f/jspdf.umd.min.js', './f/HacenTunisia.ttf', './f/CairoPlayM.ttf', './f/moe_w.png', './f/hittin_w.png', './icon-192.png', './f/firebase-app-compat.js', './f/firebase-auth-compat.js', './f/firebase-firestore-compat.js', './f/qrcode.js'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('shawahid-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(fetch(req).then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res; })
    .catch(() => caches.match(req).then(r => r || caches.match('./'))));
});
