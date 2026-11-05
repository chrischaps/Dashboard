// Signal's service worker (#250). One job: show a phone's alerts when Signal isn't open, and say
// when one has been dealt with. It caches nothing and answers no fetches, so the rest of the app
// behaves as if it weren't here. A push says only how many; which machine comes from this
// worker's own origin, and what's waiting is read over the tailnet after a tap.

/* global self, fetch */

const TAG = 'signal-alerts';
const machine = () => self.location.hostname.split('.')[0];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data?.json() ?? {};
  } catch {
    // Something we can't read still has to show something: Chrome insists on it.
  }
  event.waitUntil(
    self.registration.showNotification(`Signal · ${machine()}`, {
      body: payload.body ?? 'Something needs you.',
      // One per machine: a new count replaces the last, so a burst doesn't stack up.
      tag: TAG,
      renotify: true,
      icon: '/alert-icon.png',
      badge: '/alert-badge.png',
      data: { seq: payload.seq },
    }),
  );
});

/** Tells this machine the phone has seen up to this send. Off the tailnet this just fails. */
const dismissed = (notification) => {
  const through = notification.data?.seq;
  if (typeof through !== 'number') return Promise.resolve();
  return fetch('/api/alerts/dismiss', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ through }),
  }).catch(() => {});
};

self.addEventListener('notificationclose', (event) => {
  event.waitUntil(dismissed(event.notification));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      await dismissed(event.notification);
      const target = '/alerts?from=alert';
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows[0];
      try {
        // A window this worker doesn't control yet can't be steered, and refuses by throwing.
        await open.focus();
        await open.navigate(target);
      } catch {
        await self.clients.openWindow(target);
      }
    })(),
  );
});

// The browser replaced the subscription by itself. Carry the new one over, or alerts go quiet.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const options = event.oldSubscription?.options;
      if (!options) return;
      const next =
        event.newSubscription ?? (await self.registration.pushManager.subscribe(options));
      await fetch('/api/alerts/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(next.toJSON()),
      });
    })().catch(() => {}),
  );
});
