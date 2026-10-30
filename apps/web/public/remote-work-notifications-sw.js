// No page caching, activity tracking or authenticated requests in this worker.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data;
  if (!data || typeof data.href !== 'string' || typeof data.scope !== 'string') return;
  const url = new URL(data.href, self.location.origin);
  if (url.origin !== self.location.origin || url.pathname !== '/dashboard/remote-work') return;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // The app verifies the current company/user before routing an existing tab.
    const app = clients.find(client => new URL(client.url).pathname.startsWith('/dashboard'));
    if (app) { await app.focus(); app.postMessage({ type: 'REMOTE_WORK_REMINDER', scope: data.scope, href: `${url.pathname}${url.search}${url.hash}` }); }
    else await self.clients.openWindow(url.href);
  })());
});
