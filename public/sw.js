/* K'BIO ONE — service worker minimal pour le mode terrain hors ligne.
 * - ressources statiques versionnées (/_next/static) : cache d'abord ;
 * - page /field : réseau d'abord, copie en cache, repli sur la copie hors ligne ;
 * - aucune donnée métier n'est mise en cache en dehors de la page /field de l'utilisateur connecté
 *   (cache vidé à la connexion/déconnexion). Les brouillons restent dans IndexedDB. */
const CACHE = "kbio-field-v1";
const STATIC = (p) => p.startsWith("/_next/static/") || p === "/icon.svg" || p === "/manifest.webmanifest";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener("message", (e) => {
  const port = e.ports[0];
  if (e.data?.type === "precache" && Array.isArray(e.data.urls)) {
    e.waitUntil((async () => {
      const c = await caches.open(CACHE);
      let ok = true;
      for (const u of e.data.urls) {
        try {
          const url = new URL(u, self.location.origin);
          if (url.origin !== self.location.origin || !(STATIC(url.pathname) || url.pathname === "/field")) continue;
          const r = await fetch(url, { credentials: "same-origin" });
          if (r.ok && !r.redirected) await c.put(url.pathname === "/field" ? "/field" : url.href, r);
        } catch { ok = false; }
      }
      port?.postMessage({ ok });
    })());
  } else if (e.data?.type === "clear") {
    e.waitUntil(caches.delete(CACHE).then(() => port?.postMessage({ ok: true })));
  }
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (STATIC(url.pathname)) {
    e.respondWith(caches.open(CACHE).then(async (c) => (await c.match(req)) || fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; })));
    return;
  }
  if (req.mode === "navigate" && url.pathname === "/field") {
    e.respondWith(fetch(req).then((r) => {
      if (r.ok && !r.redirected) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put("/field", copy)); }
      else if (r.redirected) caches.delete(CACHE);
      return r;
    }).catch(async () => (await caches.match("/field")) || Response.error()));
  }
});
