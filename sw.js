// Offline cache for the launcher itself (disk images live in OPFS, not here).
const CACHE = "retro98-v29";
const FILES = [
  "./", "index.html", "app.js", "fsworker.js", "manifest.json",
  "lib/libv86.js", "lib/v86.wasm", "lib/pako_inflate.min.js", "isomaker.js", "hand.png",
  "bios/seabios.bin", "bios/vgabios.bin",
  "icon-180.png", "icon-192.png", "icon-512.png",
];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// network first (so updates arrive), fall back to cache when offline
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(
    // "no-cache" revalidates with the server, so a new version shows up on the next launch
    fetch(e.request, { cache: "no-cache" }).then((r) => {
      if (r.ok && new URL(e.request.url).origin === location.origin) {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
