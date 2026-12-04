// Minimal service worker -- its only job is receiving Web Push messages
// (sent by send_alerts.py after each daily scan, see supabase/schema.sql's
// alert_rules/push_subscriptions tables) and turning them into an actual
// OS notification, even while the app itself isn't open in a tab.
//
// send_alerts.py sends a JSON payload: { title, body, url }. `url` is
// relative to this app's own scope (e.g. "?tab=lots") so notificationclick
// below can resolve it against location.origin without hardcoding the
// GitHub Pages base path.
self.addEventListener('push', (event) => {
  let payload = { title: 'Auction Tracker', body: 'New matching lots.' };
  try { if (event.data) payload = { ...payload, ...event.data.json() }; } catch { /* keep default */ }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      data: { url: payload.url || './' },
    })
  );
});

// Focuses an already-open app tab instead of always opening a new one, if
// one happens to be open at this scope.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || './', self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url === targetUrl && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
