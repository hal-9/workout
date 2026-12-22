/// <reference lib="webworker" />
// Custom Service Worker (injectManifest): Precache wie zuvor via generateSW,
// plus Push-Handler. /api bleibt NetworkOnly und fällt nie auf den SPA-Shell zurück.
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkOnly } from 'workbox-strategies';

// Versionsmarke: Plan-v2-Client. Neuer SW-Inhalt erzwingt das Update; alte
// Clients ohne X-Plan-Schema blockiert der Server bei v2-Plänen (409).
self.SW_VERSION = 'plan-v2-1';

self.skipWaiting();
clientsClaim();

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), { denylist: [/^\/api/] }));
registerRoute(({ url }) => url.origin === self.location.origin && url.pathname.startsWith('/api/'), new NetworkOnly());

// Muskel-Modell: erst beim ersten Ansehen laden, danach dauerhaft offline.
registerRoute(({ url }) => url.origin === self.location.origin && url.pathname.endsWith('.glb'), new CacheFirst({ cacheName: 'models-v1' }));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data?.json() ?? {};
  } catch {
    /* kein JSON-Payload */
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'LiLief', {
      body: data.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) {
          if ('navigate' in client) client.navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
