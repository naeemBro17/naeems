/* Fix 174: phone notifications. Loaded into the app's own service worker
   (workbox.importScripts in vite.config.ts), so it works while the shop is
   closed. It only shows what the shop's server sent and opens the shop when
   the message is tapped. */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title !== '' ? data.title : "NAEEM'S";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      // The next step of the same parcel replaces the one before it.
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      renotify: typeof data.tag === 'string',
      data: { url: typeof data.url === 'string' ? data.url : '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const wanted = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
  // Only ever this shop's own pages.
  const url = wanted.origin === self.location.origin ? wanted.href : self.location.origin + '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      // Never pulls a page away from someone in the middle of a checkout or the admin.
      const free = windows.find((w) => !/^\/(checkout|admin)(\/|$)/.test(new URL(w.url).pathname));
      if (free) {
        const moved = await free.navigate(url).catch(() => null);
        if (moved) return moved.focus().catch(() => undefined);
        // Not ours to move yet: open a new one below.
      }
      return self.clients.openWindow(url);
    })
  );
});
