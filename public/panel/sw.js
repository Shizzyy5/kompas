// Офлайн-режим панели: статика берётся из сети, при обрыве — из кэша. API не кэшируется здесь
// (пакет данных хранит само приложение в localStorage).
const CACHE = 'kompas-panel-v7';
const ASSETS = ['/panel/', '/panel/panel.css', '/panel/panel.js', '/shared/route.js', '/shared/i18n.js', '/panel/manifest.webmanifest', '/fonts/onest.css',
  '/fonts/onest-cyrillic.woff2', '/fonts/onest-cyrillic-ext.woff2', '/fonts/onest-latin.woff2', '/fonts/onest-latin-ext.woff2'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  const key = u.pathname === '/panel/index.html' || u.pathname === '/panel' ? '/panel/' : u.pathname;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
    return r;
  }).catch(() => caches.match(key).then((r) => r || Response.error())));
});
