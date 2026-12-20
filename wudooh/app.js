import { Muxer, ArrayBufferTarget } from './lib/mp4-muxer.mjs';
import { createFile, DataStream, MP4BoxBuffer } from './lib/mp4box/mp4box.all.mjs';

const $ = (id) => document.getElementById(id);
const PRESETS = {
  auto: { br: 0.02, ga: 1.1, co: 1.08, sa: 1.2, sh: 0.8, dn: 2 },
  old:  { br: 0.03, ga: 1.05, co: 1.18, sa: 1.45, sh: 1.0, dn: 4 },
  dark: { br: 0.08, ga: 1.45, co: 1.05, sa: 1.15, sh: 0.6, dn: 3.5 },
  none: { br: 0, ga: 1, co: 1, sa: 1, sh: 0, dn: 0 },
};
const S = { ...PRESETS.auto, zo: 1, fx: 0.5, fy: 0.5, rot: 0, au: true, h: 1080, split: 0.5 };
const fmtAr = (n) => String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
let file = null, video = null, vw = 0, vh = 0, dur = 0, busy = false, outURL = null;

/* ---------- WebGL renderer ---------- */
const VS = `attribute vec2 p;varying vec2 uv;void main(){uv=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}`;
const FS = `precision highp float;varying vec2 uv;uniform sampler2D t;uniform vec2 px;uniform int rot;
uniform float zo,br,ga,co,sa,sh,dn,split;uniform vec2 ctr;
vec2 toSrc(vec2 u){ if(rot==90) return vec2(u.y,1.-u.x); if(rot==270) return vec2(1.-u.y,u.x); if(rot==180) return vec2(1.-u.x,1.-u.y); return u; }
vec3 tap(vec2 s){return texture2D(t,clamp(s,0.,1.)).rgb;}
void main(){
  vec2 u=uv; bool orig = uv.x>split;
  if(!orig && zo>1.001){ vec2 h=vec2(.5/zo); vec2 c=clamp(ctr,h,1.-h); u=c+(uv-.5)/zo; }
  vec2 s=toSrc(u); vec3 c=tap(s);
  if(orig){ gl_FragColor=vec4(c,1.); return; }
  vec2 d=px;
  if(dn>0.){ vec3 acc=vec3(0.); float wsum=0.; float sig=.02+dn*.018;
    for(int i=-2;i<=2;i++)for(int j=-2;j<=2;j++){ vec3 q=tap(s+vec2(float(i),float(j))*d); float w=exp(-dot(q-c,q-c)/(2.*sig*sig))*exp(-float(i*i+j*j)/4.5); acc+=q*w; wsum+=w; }
    c=acc/wsum; }
  if(sh>0.){ vec3 b=(tap(s+vec2(d.x,0.))+tap(s-vec2(d.x,0.))+tap(s+vec2(0.,d.y))+tap(s-vec2(0.,d.y)))*.25; c=c+sh*(c-b); }
  c=(c-.5)*co+.5+br;
  float l=dot(c,vec3(.299,.587,.114)); c=mix(vec3(l),c,sa);
  c=pow(clamp(c,0.,1.),vec3(1./ga));
  gl_FragColor=vec4(c,1.);
}`;
function makeGL(canvas) {
  const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, premultipliedAlpha: false });
  if (!gl) throw new Error('WebGL غير متاح');
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); gl.useProgram(pr);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  const U = {}; for (const n of ['px', 'rot', 'zo', 'br', 'ga', 'co', 'sa', 'sh', 'dn', 'split', 'ctr']) U[n] = gl.getUniformLocation(pr, n);
  return {
    canvas,
    draw(src, split, rot = S.rot, sw = vw, shh = vh) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, src);
      gl.uniform2f(U.px, 1 / sw, 1 / shh); gl.uniform1i(U.rot, rot);
      for (const n of ['zo', 'br', 'ga', 'co', 'sa', 'sh', 'dn']) gl.uniform1f(U[n], S[n]);
      gl.uniform1f(U.split, split); gl.uniform2f(U.ctr, S.fx, S.fy);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
  };
}

function rotDims() { return (S.rot === 90 || S.rot === 270) ? [vh, vw] : [vw, vh]; }
function outSize() {
  const [w, h] = rotDims(); const k = S.h / Math.min(w, h);
  const ev = (x) => Math.max(2, Math.round(x / 2) * 2);
  return [ev(w * k), ev(h * k)];
}

/* ---------- preview ---------- */
const pv = $('pv'); let pgl = null;
function sizePreview() { const [w, h] = rotDims(); const k = Math.min(1, 900 / Math.max(w, h)); pv.width = Math.round(w * k); pv.height = Math.round(h * k); }
function render() { if (video && pgl && video.readyState >= 2) pgl.draw(video, S.split); }

function syncUI() {
  for (const k of ['br', 'ga', 'co', 'sa', 'sh', 'dn', 'zo']) {
    $(k).value = S[k]; const v = S[k];
    $('v_' + k).textContent = k === 'zo' ? `×${fmtAr(v.toFixed(1))}` : (k === 'br' ? (v > 0 ? '+' : '') + fmtAr(Math.round(v * 100)) : fmtAr(+v.toFixed(2)));
  }
  $('focus').style.display = S.zo > 1.01 ? 'block' : 'none';
  $('focus').style.left = (S.fx * 100) + '%'; $('focus').style.top = (S.fy * 100) + '%';
  $('bar').style.left = (S.split * 100) + '%';
  $('hint').textContent = S.zo > 1.01 ? 'المس الصورة على الشخص الذي تريد التقريب عليه.' : 'اسحب الخط الأبيض للمقارنة بين قبل وبعد.';
  render();
}

$('file').addEventListener('change', async (e) => {
  file = e.target.files[0]; if (!file) return;
  if (video) { URL.revokeObjectURL(video.src); }
  video = document.createElement('video'); video.muted = true; video.playsInline = true; video.preload = 'auto';
  video.src = URL.createObjectURL(file);
  $('info').textContent = 'جارٍ فتح المقطع…';
  const ok = await new Promise((r) => { video.onloadeddata = () => r(true); video.onerror = () => r(false); });
  if (!ok) { $('info').textContent = 'تعذّر فتح هذا المقطع في المتصفح. جرّب مقطعاً بصيغة MP4.'; return; }
  vw = video.videoWidth; vh = video.videoHeight; dur = video.duration;
  $('t').max = Math.max(0, dur - 0.1).toFixed(1); $('t').value = Math.min(1, dur / 3).toFixed(1);
  $('tv').textContent = fmtAr((+$('t').value).toFixed(1)) + ' ث';
  $('info').textContent = `${file.name} · ${fmtAr(vw)}×${fmtAr(vh)} · ${fmtAr(Math.round(dur))} ثانية · ${fmtAr((file.size / 1048576).toFixed(0))} م.ب` + (dur > 300 ? ' — مقطع طويل، يحتاج وقتاً بطول المقطع تقريباً' : '');
  sizePreview(); if (!pgl) pgl = makeGL(pv);
  video.onseeked = render;
  video.currentTime = +$('t').value;
  $('tools').classList.remove('hide'); $('out').classList.add('hide');
  syncUI();
});

for (const k of ['br', 'ga', 'co', 'sa', 'sh', 'dn', 'zo']) {
  $(k).addEventListener('input', () => { S[k] = +$(k).value; document.querySelectorAll('[data-p]').forEach((b) => b.classList.remove('on')); syncUI(); });
}
$('t').addEventListener('input', () => { $('tv').textContent = fmtAr((+$('t').value).toFixed(1)) + ' ث'; if (video) video.currentTime = +$('t').value; });
document.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => {
  Object.assign(S, PRESETS[b.dataset.p]);
  document.querySelectorAll('[data-p]').forEach((x) => x.classList.toggle('on', x === b)); syncUI();
}));
document.querySelector('[data-p="auto"]').classList.add('on');
document.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => {
  S.rot = +b.dataset.r; document.querySelectorAll('[data-r]').forEach((x) => x.classList.toggle('on', x === b)); S.fx = S.fy = 0.5; sizePreview(); syncUI();
}));
document.querySelectorAll('[data-h]').forEach((b) => b.addEventListener('click', () => {
  S.h = +b.dataset.h; document.querySelectorAll('[data-h]').forEach((x) => x.classList.toggle('on', x === b));
}));
$('au').addEventListener('change', () => { S.au = $('au').checked; });

const stage = $('stage'); let down = null, moved = false;
stage.addEventListener('pointerdown', (e) => { down = { x: e.clientX }; moved = false; stage.setPointerCapture(e.pointerId); });
stage.addEventListener('pointermove', (e) => {
  if (!down) return; if (Math.abs(e.clientX - down.x) > 8) moved = true;
  if (moved) { const r = pv.getBoundingClientRect(); S.split = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); $('bar').style.left = (S.split * 100) + '%'; render(); }
});
stage.addEventListener('pointerup', (e) => {
  if (down && !moved && S.zo > 1.01) {
    const r = pv.getBoundingClientRect();
    S.fx = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); S.fy = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)); syncUI();
  }
  down = null;
});

/* ---------- full processing ---------- */
async function demux(f) {
  const mp4 = createFile();
  let track = null; const samples = [];
  const ready = new Promise((res, rej) => {
    mp4.onError = (e) => rej(new Error(String(e)));
    mp4.onReady = (info) => {
      track = info.videoTracks[0]; if (!track) { rej(new Error('no video track')); return; }
      mp4.setExtractionOptions(track.id, null, { nbSamples: 500 }); mp4.start(); res();
    };
  });
  mp4.onSamples = (id, u, arr) => { for (const x of arr) samples.push(x); };
  const CH = 4 << 20;
  for (let off = 0; off < f.size; off += CH) {
    const ab = await f.slice(off, off + CH).arrayBuffer();
    mp4.appendBuffer(MP4BoxBuffer.fromArrayBuffer(ab, off));
  }
  mp4.flush();
  await Promise.race([ready, new Promise((_, r) => setTimeout(() => r(new Error('demux timeout')), 3000))]);
  const trak = mp4.getTrackById(track.id); let description;
  for (const e of trak.mdia.minf.stbl.stsd.entries) {
    const box = e.avcC || e.hvcC || e.vpcC || e.av1C;
    if (box) { const ds = new DataStream(undefined, 0, DataStream.BIG_ENDIAN); box.write(ds); description = new Uint8Array(ds.buffer, 8); break; }
  }
  const m = track.matrix || [65536, 0, 0, 0, 65536, 0];
  let ang = Math.round(Math.atan2(m[1], m[0]) * 180 / Math.PI); ang = ((ang % 360) + 360) % 360;
  ang = [0, 90, 180, 270].reduce((a, b) => Math.abs(b - ang) < Math.abs(a - ang) ? b : a, 0);
  return { track, samples, description, ang };
}
async function processDecoded(D, ogl, venc, onP) {
  const cfg = { codec: D.track.codec, codedWidth: D.track.video.width, codedHeight: D.track.video.height, description: D.description };
  if (!(await VideoDecoder.isConfigSupported(cfg)).supported) throw new Error('decoder unsupported');
  const rot = (D.ang + S.rot) % 360; const cw = D.track.video.width, chh = D.track.video.height;
  const q = []; let derr = null;
  const dec = new VideoDecoder({ output: (f) => q.push(f), error: (e) => { derr = e; } });
  dec.configure(cfg);
  const total = D.samples.length; let i = 0, n = 0, flushing = null; const tEnd = dur * 1e6;
  while (true) {
    if (derr) throw derr;
    while (i < total && dec.decodeQueueSize < 8 && q.length < 4) {
      const s = D.samples[i++];
      dec.decode(new EncodedVideoChunk({ type: s.is_sync ? 'key' : 'delta', timestamp: Math.round(s.cts * 1e6 / s.timescale), duration: Math.round(s.duration * 1e6 / s.timescale), data: s.data }));
      s.data = null;
    }
    if (i >= total && !flushing) flushing = dec.flush();
    if (q.length) {
      const f = q.shift();
      ogl.draw(f, 2, rot, cw, chh);
      const vf = new VideoFrame(ogl.canvas, { timestamp: f.timestamp, duration: f.duration || 33333 });
      venc.encode(vf, { keyFrame: n % 60 === 0 }); vf.close(); f.close(); n++; window.__enc = n;
      onP(Math.min(1, f.timestamp / tEnd));
      while (venc.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 4));
      continue;
    }
    if (flushing) { await flushing; if (!q.length) break; continue; }
    await new Promise((r) => setTimeout(r, 4));
  }
  dec.close();
  if (n === 0) throw new Error('no frames');
}

async function pickVideoCodec(w, h, fps) {
  const br = S.h >= 1080 ? 9e6 : 5e6;
  for (const codec of ['avc1.640032', 'avc1.4D4032', 'avc1.42E032', 'avc1.42001f']) {
    const cfg = { codec, width: w, height: h, bitrate: br, framerate: fps };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (e) {}
  }
  throw new Error('هذا الجهاز لا يدعم إنشاء الفيديو');
}
async function pickAudio(sr, ch) {
  for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
    const cfg = { codec, sampleRate: sr, numberOfChannels: ch, bitrate: 160000 };
    try { if ((await AudioEncoder.isConfigSupported(cfg)).supported) return [cfg, mux]; } catch (e) {}
  }
  return [null, null];
}

$('go').addEventListener('click', async () => {
  if (!file || busy) return;
  if (!('VideoEncoder' in window) || !('requestVideoFrameCallback' in HTMLVideoElement.prototype)) {
    $('prog').classList.remove('hide'); $('pt').textContent = 'هذا المتصفح لا يدعم التحسين. افتح الرابط في متصفح Chrome.'; return;
  }
  busy = true; $('go').disabled = true; $('prog').classList.remove('hide'); $('out').classList.add('hide'); $('pb').value = 0;
  $('pt').textContent = 'جارٍ التحضير…';
  try {
    const [W, H] = outSize();
    const vcfg = await pickVideoCodec(W, H, 30);
    let audioBuf = null, acfg = null, amux = null;
    if (S.au) {
      try {
        const ac = new (window.AudioContext || window.webkitAudioContext)();
        audioBuf = await ac.decodeAudioData(await file.arrayBuffer()); ac.close();
        [acfg, amux] = await pickAudio(audioBuf.sampleRate, Math.min(2, audioBuf.numberOfChannels));
        if (!acfg) audioBuf = null;
      } catch (e) { audioBuf = null; }
    }
    const muxer = new Muxer({
      target: new ArrayBufferTarget(), fastStart: 'in-memory', firstTimestampBehavior: 'offset',
      video: { codec: 'avc', width: W, height: H },
      ...(audioBuf ? { audio: { codec: amux, sampleRate: audioBuf.sampleRate, numberOfChannels: acfg.numberOfChannels } } : {}),
    });
    let err = null;
    const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { err = e; } });
    venc.configure(vcfg);
    const oc = document.createElement('canvas'); oc.width = W; oc.height = H; const ogl = makeGL(oc);

    const start = Date.now();
    const onP = (p) => { $('pb').value = p; const el = (Date.now() - start) / 1000, left = p > 0.03 ? el / p - el : 0;
      $('pt').textContent = `جارٍ التحسين… ${fmtAr(Math.round(p * 100))}٪` + (left > 5 ? ` · بقي تقريباً ${fmtAr(Math.max(1, Math.round(left / 60)))} دقيقة` : ''); };
    let usedDecoder = false;
    if ('VideoDecoder' in window) {
      try { const D = await demux(file); await processDecoded(D, ogl, venc, onP); usedDecoder = true; }
      catch (e) { console.warn('decoder path failed, fallback', e); if (venc.state !== 'configured' || window.__enc > 0) throw e; }
    }
    window.__path = usedDecoder ? 'decoder' : 'realtime';
    if (!usedDecoder) {
    video.pause();
    await new Promise((r) => { video.onseeked = () => r(); video.currentTime = 0; });
    video.onseeked = render;
    let n = 0, lastT = -1;
    await new Promise((resolve, reject) => {
      const onFrame = async (now, meta) => {
        if (err) { reject(err); return; }
        const t = meta.mediaTime;
        if (t > lastT) {
          lastT = t;
          ogl.draw(video, 2);
          const vf = new VideoFrame(oc, { timestamp: Math.round(t * 1e6), duration: Math.round(1e6 / 30) });
          venc.encode(vf, { keyFrame: n % 60 === 0 }); vf.close(); n++;
          const p = Math.min(1, t / dur); $('pb').value = p;
          const el = (Date.now() - start) / 1000, left = p > 0.03 ? el / p - el : 0;
          $('pt').textContent = `جارٍ التحسين… ${fmtAr(Math.round(p * 100))}٪` + (left > 5 ? ` · بقي تقريباً ${fmtAr(Math.max(1, Math.round(left / 60)))} دقيقة` : '');
        }
        if (venc.encodeQueueSize > 6) { video.pause(); while (venc.encodeQueueSize > 2) await new Promise((r) => setTimeout(r, 15)); if (!video.ended) video.play(); }
        if (!video.ended) video.requestVideoFrameCallback(onFrame);
      };
      video.onended = () => resolve();
      video.requestVideoFrameCallback(onFrame);
      video.play().catch(reject);
    });
    }
    await venc.flush(); venc.close();
    if (err) throw err;

    if (audioBuf) {
      $('pt').textContent = 'جارٍ إضافة الصوت…';
      const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => { err = e; } });
      aenc.configure(acfg);
      const ch = acfg.numberOfChannels, sr = audioBuf.sampleRate, total = audioBuf.length, step = 1024;
      const chans = []; for (let c = 0; c < ch; c++) chans.push(audioBuf.getChannelData(c));
      for (let i = 0; i < total; i += step) {
        const len = Math.min(step, total - i); const data = new Float32Array(len * ch);
        for (let c = 0; c < ch; c++) data.set(chans[c].subarray(i, i + len), c * len);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: len, numberOfChannels: ch, timestamp: Math.round(i / sr * 1e6), data });
        aenc.encode(ad); ad.close();
        if (aenc.encodeQueueSize > 50) await new Promise((r) => setTimeout(r, 5));
      }
      await aenc.flush(); aenc.close();
      if (err) throw err;
    }
    muxer.finalize();
    const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
    if (outURL) URL.revokeObjectURL(outURL);
    outURL = URL.createObjectURL(blob);
    $('vout').src = outURL; $('dl').href = outURL;
    const nm = file.name.replace(/\.[^.]+$/, '') + ' - محسّن.mp4'; $('dl').download = nm;
    $('share').onclick = async () => {
      const f = new File([blob], nm, { type: 'video/mp4' });
      if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: nm }).catch(() => {});
      else $('dl').click();
    };
    $('pb').value = 1; $('pt').textContent = 'تم التحسين ✓';
    $('out').classList.remove('hide');
    window.__done = true;
  } catch (e) {
    $('pt').textContent = 'تعذّر إكمال التحسين: ' + (e && e.message ? e.message : e);
    window.__err = String(e);
  }
  video.currentTime = +$('t').value;
  busy = false; $('go').disabled = false;
});
