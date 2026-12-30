// 서비스 워커: 화면 파일을 "항상 최신 먼저" 가져오고, 인터넷이 없을 때만 저장해 둔 것을 쓴다. (데이터는 건드리지 않음)
const CACHE = 'msds-shell-v2';
const SHELL = ['./', './index.html', './style.css', './app.js', './settings-view.js', './charts.js', './boot.js', './manifest.webmanifest', './icons/icon.svg',
  './js/api.js', './js/backup.js', './js/db.js', './js/docparse.js', './js/gemini.js', './js/library.js', './js/pdftext.js', './js/prep.js', './js/util.js', './js/zip.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const CDN_OK = ['cdn.jsdelivr.net'];
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  if (!same && !CDN_OK.includes(url.hostname)) return;   // 구글 AI 서버 등은 건드리지 않는다
  e.respondWith((async () => {
    try {
      const res = await fetch(req, same ? { cache: 'no-cache' } : undefined);
      if (res && res.ok) { const c = await caches.open(CACHE); c.put(req, res.clone()).catch(() => {}); }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') { const idx = await caches.match('./index.html'); if (idx) return idx; }
      throw err;
    }
  })());
});
