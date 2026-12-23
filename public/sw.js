// Shows alerts while the app is closed. It handles nothing else: no caching, so an update of the app is never held back.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let m = {}; try { m = e.data.json(); } catch { /* an unreadable message still has to show something */ }
  e.waitUntil(self.registration.showNotification(m.title ?? 'Calendar', { body: m.body ?? '', tag: m.tag, icon: '/icons/icon-192.png', data: { item: m.item ?? null } }));
});
// a tap opens the app at that item
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const item = e.notification.data?.item;
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window' });
    if (!open) return self.clients.openWindow(item ? `/?item=${item}` : '/');
    await open.focus(); open.postMessage({ item });
  })());
});
