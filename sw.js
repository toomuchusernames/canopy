const CACHE_NAME = 'canopy-v22';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './js/config.js',
  './js/data.js',
  './js/storage.js',
  './js/cloud.js',
  './js/billing.js',
  './js/exif.js',
  './js/vegindex.js',
  './js/map.js',
  './js/geomap.js',
  './js/app.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './assets/alder_2026_02_winter.jpg',
  './assets/alder_2026_04_spring.jpg',
  './assets/alder_2026_07_summer.jpg',
  './assets/alder_2026_08_drought.jpg',
  './assets/alder_2026_10_autumn.jpg',
  './assets/thumbs/alder_2026_02_winter.jpg',
  './assets/thumbs/alder_2026_04_spring.jpg',
  './assets/thumbs/alder_2026_07_summer.jpg',
  './assets/thumbs/alder_2026_08_drought.jpg',
  './assets/thumbs/alder_2026_10_autumn.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) {
    event.respondWith(fetch(req).catch(() => caches.match(req)));
    return;
  }
  const isCode = req.mode === 'navigate' || /\.(html|js|css|webmanifest)$/i.test(url.pathname);
  if (isCode) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      });
    })
  );
});
