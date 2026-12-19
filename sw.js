const CACHE_NAME = "stellar-atlas-v2";
const THREE_CDN = "https://unpkg.com/three@0.160.0/build/three.module.js";

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./favicon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./audio.js",
  "./camera_rig.js",
  "./cube_sphere_lod.js",
  "./destruction.js",
  "./exotics.js",
  "./generator.js",
  "./main.js",
  "./solar_system.js",
  "./space_destruction.js",
  "./surface_mode.js",
  "./terrain_core.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(PRECACHE_ASSETS);
      // Pre-cache Three.js from CDN for 100% offline launch
      try {
        const res = await fetch(THREE_CDN, { mode: "cors" });
        if (res && (res.ok || res.type === "opaque")) {
          await cache.put(THREE_CDN, res);
        }
      } catch (_) {}
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const isSameOrigin = req.url.startsWith(self.location.origin);
  const isThreeCdn = req.url.startsWith("https://unpkg.com/three@");

  if (!isSameOrigin && !isThreeCdn) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && (res.status === 200 || res.type === "opaque")) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === "navigate") return caches.match("./index.html");
        return new Response("", { status: 503, statusText: "Offline" });
      })
  );
});
