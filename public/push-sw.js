// Shows Glassbox notifications (reply drafts, site alerts) and opens their link when tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Glassbox', message: e.data ? e.data.text() : '' }; }
  e.waitUntil(Promise.all([
    self.registration.showNotification(d.title || 'Glassbox', { body: d.message || '', tag: d.id, icon: '/favicon.svg', data: { click: d.click || 'https://glassboxhoops.com/' } }),
    d.id ? fetch('/api/push/ack?id=' + encodeURIComponent(d.id)).catch(() => {}) : null,   // tells the site it was shown
  ]));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.openWindow(e.notification.data.click));
});
