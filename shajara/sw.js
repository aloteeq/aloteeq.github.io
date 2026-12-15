const C='shajara-v1';
const CORE=['./','index.html','osd.js','manifest.json','tree.dzi','icon-192.png','icon-512.png','f/HacenTunisia.ttf','f/CairoPlayM.ttf'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(CORE)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return;
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request).then(res=>{
    if(res.ok&&(e.request.url.includes('/shajara/'))){const cl=res.clone();caches.open(C).then(c=>c.put(e.request,cl))}
    return res})));
});
