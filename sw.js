const CACHE_NAME = "offline-cbt-studio-v2";
const CORE = ["./", "./index.html", "./styles.css", "./starter-data.js", "./pdf-parser.js", "./app.js", "./manifest.json"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
const fetchAndCache = req => fetch(req).then(r => {
  if (r.status === 200) { const cp = r.clone(); caches.open(CACHE_NAME).then(c => c.put(req, cp)); }
  return r;
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  // vendor (PDF.js / OCR) = cache-first; app code = network-first so GitHub updates show up
  e.respondWith(req.url.includes("/vendor/")
    ? caches.match(req).then(c => c || fetchAndCache(req))
    : fetchAndCache(req).catch(() => caches.match(req, { ignoreSearch: true })));
});
