/* sw.js — офлайн-кэш приложения. При обновлении сайта поменяйте VERSION. */
const VERSION = "komanda-ai-v1.22.1";
const SHELL = ["./", "index.html", "style.css", "core.js", "files.js", "pyrunner.js", "siterunner.js", "pyworker.js", "app.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png"];
const PY_CACHE = "pyodide-v314.0.8";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => k !== VERSION && k !== PY_CACHE).map((k) => caches.delete(k))
  )).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;                       // запросы к ИИ (POST) — всегда в сеть
  if (url.hostname === "cdn.jsdelivr.net" && url.pathname.startsWith("/pyodide/")) {
    // Python: сначала кэш (файлы версии не меняются)
    e.respondWith(caches.open(PY_CACHE).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) await c.put(e.request, res.clone());
      return res;
    }));
    return;
  }
  if (url.origin === self.location.origin) {
    // Приложение: сеть, при отсутствии сети — кэш (так обновления приходят сразу).
    // cache: "no-cache" — сверяемся с сервером, а не берём файл из кэша браузера (GitHub Pages держит его 10 мин).
    e.respondWith(fetch(e.request.url, { cache: "no-cache", credentials: "same-origin" }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match("index.html"))));
  }
});
