// Service worker: chỉ lưu đệm mã nguồn của app để chạy ngoại tuyến.
// Không bao giờ lưu dữ liệu của bạn hay bất cứ thứ gì từ Google, Anthropic.
const C = 'shd-v1';
const SHELL = ['./', './index.html', './app.js', './config.js', './quotes.json', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './apple-touch-icon.png',
  './fonts/be-vietnam-pro-latin-400-normal.woff2', './fonts/be-vietnam-pro-latin-500-normal.woff2', './fonts/be-vietnam-pro-latin-700-normal.woff2',
  './fonts/be-vietnam-pro-vietnamese-400-normal.woff2', './fonts/be-vietnam-pro-vietnamese-500-normal.woff2', './fonts/be-vietnam-pro-vietnamese-700-normal.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const key = u.pathname.endsWith('/') ? new Request(u.origin + u.pathname) : e.request;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const cp = r.clone(); caches.open(C).then(c => c.put(key, cp)); }
    return r;
  }).catch(() => caches.match(key, { ignoreSearch: true }).then(r => r || caches.match('./index.html'))));
});
