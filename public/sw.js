"use strict";
// Der Pages-Workflow ersetzt den Platzhalter durch die Commit-ID. Jede neue Version lädt alle Dateien gemeinsam neu.
const VERSION = "__VERSION__";
const DEV = VERSION.startsWith("__");
const APP = `app-${VERSION}`, TILES = "tiles";
const MAX_TILES = 600;
const FILES = [
  "./", "app.js", "style.css", "data.json", "manifest.webmanifest",
  "vendor/leaflet.css", "vendor/leaflet.js", "vendor/MarkerCluster.css", "vendor/leaflet.markercluster.js",
  "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png",
];
const ROOT = new URL("./", self.location).href;
const URLS = new Set(FILES.map((f) => new URL(f, ROOT).href));

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(APP)
    .then((c) => c.addAll([...URLS].map((u) => new Request(u, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== APP && k !== TILES).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function appFile(request, url) {
  const cache = await caches.open(APP);
  if (DEV) return fetch(request).catch(async () => (await cache.match(url)) ?? Response.error());
  return (await cache.match(url)) ?? fetch(request);
}

/** Holt eine Kachel (der HTTP-Cache des Browsers bleibt wirksam) und merkt sie sich für unterwegs. */
async function loadTile(request, cache) {
  const res = await fetch(request);
  if (res.ok) {
    try {
      await cache.put(request, res.clone());
      if (Math.random() < 0.05) {
        const keys = await cache.keys();    // älteste zuerst
        await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_TILES)).map((k) => cache.delete(k)));
      }
    } catch (err) {
      console.warn("Kachel nicht gespeichert:", err);    // z. B. Speicher voll
    }
  }
  return res;
}

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.hostname === "tile.openstreetmap.org") {
    const cache = caches.open(TILES);
    const fresh = cache.then((c) => loadTile(request, c));
    e.waitUntil(fresh.catch(() => {}));
    e.respondWith(cache.then((c) => c.match(request)).then((hit) => hit ?? fresh));
    return;
  }
  url.search = url.hash = "";
  const href = url.href === `${ROOT}index.html` ? ROOT : url.href;
  if (URLS.has(href)) e.respondWith(appFile(request, href));
});
