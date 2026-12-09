const CACHE_NAME = "web-vm-shell-v2";
const BASE_URL = self.registration.scope;
const SHELL = [
  BASE_URL,
  new URL("manifest.webmanifest", BASE_URL).href,
  new URL("icons/icon.svg", BASE_URL).href,
  new URL("icons/icon-192.png", BASE_URL).href,
  new URL("icons/icon-512.png", BASE_URL).href
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  // Always prefer the current deployment for navigations and app code.
  // Fall back to the shell cache only when the network is unavailable.
  const isAppCode = /\\.(?:js|css|mjs)$/.test(url.pathname);
  if (request.mode === "navigate" || isAppCode) {
    event.respondWith(fetch(request, { cache: "no-cache" }).then(response => {
      if (response.ok && response.type === "basic") {
        void caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone()));
      }
      return response;
    }).catch(async () => (await caches.match(request)) || (request.mode === "navigate" ? await caches.match(BASE_URL) : Response.error())));
    return;
  }

  event.respondWith(caches.match(request).then(cached => {
    if (cached) return cached;
    return fetch(request).then(response => {
      if (response.ok && response.type === "basic") void caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone()));
      return response;
    });
  }));
});
