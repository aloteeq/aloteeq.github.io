'use strict';
const $ = (id) => document.getElementById(id);
const enc = new TextEncoder(), dec = new TextDecoder();
const ITER = 600000, CHUNK = 4 * 1024 * 1024, MIN_PIN = 6;
const toAr = (n) => String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
let DEK = null, items = [], urls = [], viewIdx = -1, idleT = null, autoLock = +(localStorage.getItem('al') || 60);

/* ---------- IndexedDB ---------- */
let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open('v34212', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('meta');
      d.createObjectStore('items', { keyPath: 'id' });
      d.createObjectStore('chunks');
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    let out; const r = fn(s); if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const get = (st, k) => tx(st, 'readonly', (s) => s.get(k));
const put = (st, v, k) => tx(st, 'readwrite', (s) => s.put(v, k));
const del = (st, k) => tx(st, 'readwrite', (s) => s.delete(k));
const all = (st) => tx(st, 'readonly', (s) => s.getAll());

/* ---------- crypto ---------- */
async function kek(pin, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(key, data) { const iv = crypto.getRandomValues(new Uint8Array(12)); return { iv, ct: new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data)) }; }
async function open_(key, o) { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: o.iv }, key, o.ct)); }
const importDek = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

/* ---------- lock screen ---------- */
let creating = false;
async function showLock(msg) {
  DEK = null; items = []; urls.forEach((u) => URL.revokeObjectURL(u)); urls = [];
  $('grid').innerHTML = ''; $('view').classList.add('hide'); $('stage').innerHTML = '';
  try { $('dlg').close(); } catch (e) {}
  $('app').classList.add('hide'); $('lock').classList.remove('hide');
  const auth = await get('meta', 'auth');
  creating = !auth;
  $('lt').textContent = creating ? 'إنشاء الخزنة' : '34212';
  $('lp').textContent = creating ? `اختر رقماً سرياً (${toAr(MIN_PIN)} أرقام على الأقل)` : 'اكتب الرقم السري';
  $('p2').classList.toggle('hide', !creating); $('lw').classList.toggle('hide', !creating);
  $('go').textContent = creating ? 'إنشاء' : 'فتح';
  $('lm').textContent = msg || '';
  for (const el of [$('p1'), $('p2')]) { el.value = ''; el.setAttribute('readonly', ''); }
  setTimeout(() => { $('p1').removeAttribute('readonly'); $('p1').focus(); }, 120);
}
['p1', 'p2'].forEach((id) => { const el = $(id); el.addEventListener('focus', () => el.removeAttribute('readonly')); el.addEventListener('keydown', (e) => { if (e.key === 'Enter') unlock(); }); });
$('go').onclick = () => unlock();

let tries = 0, blockedUntil = 0;
async function unlock() {
  const pin = $('p1').value.trim();
  if (Date.now() < blockedUntil) { $('lm').textContent = 'انتظر قليلاً ثم حاول'; return; }
  $('go').disabled = true; $('lm').textContent = '…';
  try {
    if (creating) {
      if (!/^\d+$/.test(pin) || pin.length < MIN_PIN) throw new Error(`اكتب ${toAr(MIN_PIN)} أرقام على الأقل`);
      if (pin !== $('p2').value.trim()) throw new Error('الرقمان غير متطابقين');
      const raw = crypto.getRandomValues(new Uint8Array(32));
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const w = await seal(await kek(pin, salt), raw);
      await put('meta', { salt, iv: w.iv, ct: w.ct }, 'auth');
      DEK = await importDek(raw);
    } else {
      const a = await get('meta', 'auth');
      try { DEK = await importDek(await open_(await kek(pin, a.salt), a)); }
      catch (e) { tries++; if (tries >= 5) { blockedUntil = Date.now() + 30000; tries = 0; } throw new Error('الرقم غير صحيح'); }
    }
    tries = 0;
    try { await navigator.storage?.persist?.(); } catch (e) {}
    $('lock').classList.add('hide'); $('app').classList.remove('hide');
    $('p1').value = ''; $('p2').value = '';
    await loadItems(); bumpIdle();
  } catch (e) {
    $('lm').textContent = e.message; $('p1').value = ''; $('p1').focus();
  }
  $('go').disabled = false;
}

/* ---------- auto lock ---------- */
function bumpIdle() { clearTimeout(idleT); if (DEK) idleT = setTimeout(() => showLock('قُفلت الخزنة تلقائياً'), autoLock * 1000); }
['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'].forEach((e) => window.addEventListener(e, bumpIdle, { passive: true }));
let picking = false;
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && DEK && !picking) showLock(); });
window.addEventListener('blur', () => { /* keep: switching windows locks via visibility on minimize */ });

/* ---------- items ---------- */
async function loadItems() {
  const raw = await all('items');
  items = [];
  for (const r of raw) {
    try { const m = JSON.parse(dec.decode(await open_(DEK, r.meta))); items.push({ id: r.id, ...m, thumb: r.thumb }); } catch (e) {}
  }
  items.sort((a, b) => b.added - a.added);
  render();
}
async function render() {
  urls.forEach((u) => URL.revokeObjectURL(u)); urls = [];
  const g = $('grid'); g.innerHTML = '';
  if (!items.length) { g.innerHTML = '<div id="empty">الخزنة فارغة<br>اضغط «إضافة صور ومقاطع» أو اسحب الملفات إلى هنا</div>'; }
  for (const [i, it] of items.entries()) {
    const d = document.createElement('div'); d.className = 'it';
    d.innerHTML = `<img alt=""><div class="nm"></div>${it.type.startsWith('video') ? '<div class="badge">▶ مقطع</div>' : ''}`;
    d.querySelector('.nm').textContent = it.name;
    d.onclick = () => openView(i);
    g.appendChild(d);
    if (it.thumb) open_(DEK, it.thumb).then((b) => { const u = URL.createObjectURL(new Blob([b], { type: 'image/jpeg' })); urls.push(u); d.querySelector('img').src = u; }).catch(() => {});
  }
  let usage = '';
  try { const e = await navigator.storage.estimate(); usage = ` · المساحة المستخدمة ${toAr((e.usage / 1048576).toFixed(0))} م.ب`; } catch (e) {}
  $('info').textContent = `${toAr(items.length)} ملف${usage} · تُقفل تلقائياً عند التصغير أو بعد ${autoLock === 60 ? 'دقيقة' : autoLock > 60 ? toAr(autoLock / 60) + ' دقائق' : toAr(autoLock) + ' ثانية'} بدون استخدام`;
}

async function makeThumb(file) {
  const W = 360;
  const draw = (src, w, h) => { const c = document.createElement('canvas'); const k = Math.min(1, W / Math.min(w, h)); c.width = Math.round(w * k); c.height = Math.round(h * k); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.75)); };
  try {
    if (file.type.startsWith('image')) { const bm = await createImageBitmap(file); const b = await draw(bm, bm.width, bm.height); bm.close?.(); return b; }
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; const u = URL.createObjectURL(file); v.src = u;
    await new Promise((r, j) => { v.onloadeddata = r; v.onerror = j; setTimeout(j, 8000); });
    v.currentTime = Math.min(1, (v.duration || 2) / 2);
    await new Promise((r) => { v.onseeked = r; setTimeout(r, 3000); });
    const b = await draw(v, v.videoWidth, v.videoHeight); URL.revokeObjectURL(u); return b;
  } catch (e) { return null; }
}

function busy(t) { $('busy').classList.toggle('hide', !t); $('busy').textContent = t || ''; }
async function addFiles(list) {
  const files = [...list].filter((f) => f.type.startsWith('image') || f.type.startsWith('video'));
  if (!files.length || !DEK) return;
  for (const [n, f] of files.entries()) {
    const id = crypto.randomUUID();
    const chunks = Math.max(1, Math.ceil(f.size / CHUNK));
    for (let c = 0; c < chunks; c++) {
      busy(`جارٍ التشفير والحفظ… ${toAr(n + 1)} من ${toAr(files.length)} (${toAr(Math.round((c / chunks) * 100))}٪)`);
      const buf = new Uint8Array(await f.slice(c * CHUNK, (c + 1) * CHUNK).arrayBuffer());
      await put('chunks', await seal(DEK, buf), `${id}:${c}`);
      bumpIdle();
    }
    const tb = await makeThumb(f);
    const thumb = tb ? await seal(DEK, new Uint8Array(await tb.arrayBuffer())) : null;
    const meta = await seal(DEK, enc.encode(JSON.stringify({ name: f.name, type: f.type, size: f.size, chunks, added: Date.now() + n })));
    await put('items', { id, meta, thumb });
  }
  busy('');
  await loadItems();
  alert('تم الحفظ في الخزنة ✓\nالملفات الأصلية ما زالت في مكانها على الجهاز. احذفها بنفسك إذا أردت ألا تبقى ظاهرة.');
}
$('add').onclick = () => { picking = true; setTimeout(() => { picking = false; }, 120000); $('fi').click(); };
$('fi').onchange = (e) => { picking = false; addFiles(e.target.files); e.target.value = ''; };
$('fi').addEventListener('cancel', () => { picking = false; });
let dragN = 0;
window.addEventListener('dragenter', (e) => { if (!DEK) return; e.preventDefault(); dragN++; $('drop').classList.remove('hide'); });
window.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('drop').classList.add('hide'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; $('drop').classList.add('hide'); if (DEK) addFiles(e.dataTransfer.files); });

async function fileBlob(it) {
  const parts = [];
  for (let c = 0; c < it.chunks; c++) parts.push(await open_(DEK, await get('chunks', `${it.id}:${c}`)));
  return new Blob(parts, { type: it.type });
}
let curUrl = null;
async function openView(i) {
  if (i < 0 || i >= items.length) return;
  viewIdx = i; const it = items[i];
  busy('جارٍ الفتح…');
  try {
    const b = await fileBlob(it);
    if (curUrl) URL.revokeObjectURL(curUrl); curUrl = URL.createObjectURL(b);
    const st = $('stage'); st.innerHTML = '';
    const el = document.createElement(it.type.startsWith('video') ? 'video' : 'img');
    el.src = curUrl; if (el.tagName === 'VIDEO') { el.controls = true; el.autoplay = true; }
    st.appendChild(el);
    $('vn').textContent = it.name; $('view').classList.remove('hide');
  } catch (e) { alert('تعذّر فتح الملف'); }
  busy('');
}
function closeView() { $('view').classList.add('hide'); $('stage').innerHTML = ''; if (curUrl) URL.revokeObjectURL(curUrl); curUrl = null; }
$('vx').onclick = closeView;
$('vp').onclick = () => openView(viewIdx - 1);
$('vnx').onclick = () => openView(viewIdx + 1);
$('vs').onclick = async () => {
  const it = items[viewIdx]; const a = document.createElement('a'); a.href = curUrl; a.download = it.name; a.click();
};
$('vd').onclick = async () => {
  const it = items[viewIdx];
  if (!confirm(`حذف «${it.name}» من الخزنة نهائياً؟\nلا يمكن استرجاعه بعد الحذف.`)) return;
  for (let c = 0; c < it.chunks; c++) await del('chunks', `${it.id}:${c}`);
  await del('items', it.id);
  closeView(); await loadItems();
};
window.addEventListener('keydown', (e) => {
  if ($('view').classList.contains('hide')) return;
  if (e.key === 'Escape') closeView();
  if (e.key === 'ArrowLeft') openView(viewIdx + 1);
  if (e.key === 'ArrowRight') openView(viewIdx - 1);
});

/* ---------- settings ---------- */
$('lk').onclick = () => showLock();
$('set').onclick = () => { $('al').value = String(autoLock); ['o1', 'n1', 'n2'].forEach((i) => { $(i).value = ''; }); $('dm').textContent = ''; $('dlg').showModal(); };
$('dc').onclick = () => $('dlg').close();
$('ds').onclick = async () => {
  autoLock = +$('al').value; localStorage.setItem('al', String(autoLock)); bumpIdle();
  const o = $('o1').value.trim(), n1 = $('n1').value.trim();
  if (o || n1) {
    $('dm').textContent = '…';
    try {
      const a = await get('meta', 'auth');
      let raw; try { raw = await open_(await kek(o, a.salt), a); } catch (e) { throw new Error('الرقم الحالي غير صحيح'); }
      if (!/^\d+$/.test(n1) || n1.length < MIN_PIN) throw new Error(`الرقم الجديد ${toAr(MIN_PIN)} أرقام على الأقل`);
      if (n1 !== $('n2').value.trim()) throw new Error('الرقمان غير متطابقين');
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const w = await seal(await kek(n1, salt), raw);
      await put('meta', { salt, iv: w.iv, ct: w.ct }, 'auth');
      $('dm').style.color = '#6fbf9f'; $('dm').textContent = 'تم تغيير الرقم السري ✓';
      setTimeout(() => { $('dm').style.color = ''; }, 3000);
      return;
    } catch (e) { $('dm').textContent = e.message; return; }
  }
  $('dlg').close(); render();
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
showLock();
