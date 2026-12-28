// Offline: the app's own files. Raise VERSION with every change. The models live in "models-v1" (app.js).
const VERSION = "app-1";
const FILES = ["./", "style.css", "app.js", "worker.js", "recorder.js", "manifest.webmanifest", "icons/180.png", "icons/192.png",
  "engine/tinyasr.wasm", "engine/tinyasr-relaxed.wasm"];
self.addEventListener("install", ev => ev.waitUntil(
  caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", ev => ev.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("app-") && k !== VERSION) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", ev => {
  if (ev.request.method !== "GET" || new URL(ev.request.url).origin !== location.origin) return;
  ev.respondWith(caches.open(VERSION).then(c => c.match(ev.request, { ignoreSearch: true })).then(r => r || fetch(ev.request)));
});
