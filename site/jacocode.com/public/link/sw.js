// JACO Remote service worker: an offline app shell and Web Push. It never caches account data: the Link API,
// the WebSocket and sign-in always go to the network, and notifications carry only a generic title.
const CACHE = 'jaco-remote-v11';
const SHELL = ['/link/remote.html', '/link/remote.js', '/link/words.mjs', '/link/message-view.mjs', '/link/work-terminal.mjs', '/link/screen-terminal.mjs', '/link/link-app.css', '/link/start-state.mjs', '/link/gauges.mjs', '/link/gauges.css', '/link/gameboard-evidence.mjs', '/link/call.js', '/link/runtime-identity.js', '/link/style.css', '/link/theme.css', '/link/desktop.css', '/brand/jaco-logo.png', '/link/aura-button.mjs', '/link/windows.mjs', '/link/desktop-taskbar.mjs', '/link/local-tools.mjs', '/link/windows.css', '/link/hub.css', '/link/icon.svg', '/link/manifest.webmanifest', '/link/memory-tree.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(async cache => {
    await Promise.all(SHELL.map(async path => {
      const response=await fetch(path,{cache:'reload'});
      if(!response.ok||response.redirected)throw Error('Remote asset unavailable: '+path);
      await cache.put(path,response);
    }));
  }).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('jaco-remote-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith('/link/') ||
      url.pathname.startsWith('/link/v1/') || url.pathname === '/link/ws' || url.pathname === '/link/sw.js') return;
  // Fresh when online, the last good copy when offline.
  event.respondWith(fetch(request).then(response => {
    if (response.ok && !response.redirected && !url.search && SHELL.includes(url.pathname)) { const copy = response.clone(); event.waitUntil(caches.open(CACHE).then(c => c.put(request, copy))); }
    return response;
  }).catch(() => caches.open(CACHE).then(c => c.match(request)).then(hit => hit || (request.mode === 'navigate' && ['/link/remote','/link/remote.html'].includes(url.pathname) ? caches.open(CACHE).then(c=>c.match('/link/remote.html')) : Response.error()))));
});
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* generic fallback below */ }
  const title = typeof data.title === 'string' ? data.title.slice(0, 80) : 'JACO Remote';
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === 'string' ? data.body.slice(0, 120) : 'Open JACO Remote.',
    icon: '/brand/jaco-icon-192.png', badge: '/link/icon.svg', tag: String(data.kind || 'jaco').slice(0, 30), renotify: true,
    data: { url: typeof data.url === 'string' && data.url.startsWith('/link/') ? data.url : '/link/remote.html' },
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/link/remote.html', location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
    const open = windows.find(w => new URL(w.url).pathname === '/link/remote.html');
    if (open) { open.focus(); return open.navigate(target); }
    return self.clients.openWindow(target);
  }));
});
