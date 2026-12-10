const CACHE_NAME = 'zipwork-shell-v1';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './main.js',
  './upload.js',
  './publish.js',
  './manifest.webmanifest',
  './icon.svg',
  './locales/en.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith('zipwork-shell-') && key !== CACHE_NAME).map((key) => caches.delete(key)),
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || /\/api\//.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then((response) => {
      if (response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(request, response.clone()));
      return response;
    }).catch(async () => (await caches.match(request)) || caches.match(new URL('./index.html', self.location.href))));
    return;
  }

  event.respondWith(fetch(request).then(async (response) => {
    if (response.ok && response.type === 'basic') {
      await caches.open(CACHE_NAME).then((cache) => cache.put(request, response.clone()));
    }
    return response;
  }).catch(async () => (await caches.match(request)) || Response.error()));
});
