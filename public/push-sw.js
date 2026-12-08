/* BookIt! Web Push handler (TimeTrack parity).
 * Imported into the Workbox-generated service worker via workbox.importScripts
 * (vite.config.ts). Shows server-sent notifications even when no BookIt! tab
 * is open, and focuses/opens the app when tapped.
 */

function pathFor(data) {
  const p = data && typeof data.path === 'string' ? data.path : '';
  const root = p.split('?')[0];
  if (p && (root === '/' || root === '/my-bookings' || root === '/dashboard' || root.startsWith('/r/')))
    return p;
  const type = data && data.type;
  if (
    type === 'booking_reminder' ||
    type === 'booking_approved' ||
    type === 'booking_cancelled' ||
    type === 'booking_pending' ||
    type === 'booking_confirmed' ||
    type === 'booking_series_confirmed'
  )
    return '/my-bookings';
  if (type === 'booking_new' || type === 'booking_cancelled_by_customer' || type === 'review_created')
    return '/dashboard';
  return '/';
}

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (_) {
    payload = { title: 'BookIt!', body: event.data ? event.data.text() : '' };
  }
  const title = typeof payload.title === 'string' ? payload.title.slice(0, 120) : 'BookIt!';
  const body = typeof payload.body === 'string' ? payload.body.slice(0, 400) : '';
  const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icon-512.png',
      badge: '/icon-512.png',
      tag: data.bookingId ? `bookit-${data.type}-${data.bookingId}` : undefined,
      data: { url: pathFor(data) },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if ('focus' in w) {
          if ('navigate' in w) w.navigate(url).catch(() => undefined);
          return w.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});