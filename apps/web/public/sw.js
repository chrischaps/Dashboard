/*
 * Signal's service worker, for a paired phone. One worker per origin, so it has two jobs:
 *
 *  - Alerts (#250): show a phone's alerts when Signal isn't open, and say when one has been dealt
 *    with. A push says only how many; what's waiting is read over the tailnet after a tap.
 *  - Out of reach (#249): when the machine can't answer a page load, say so, instead of leaving
 *    the browser's error page or a blank screen.
 *
 * It caches nothing and stores nothing. Every request still goes to the network, so a revoked
 * phone gets the pairing page from the gate, never an old shell, and no private data sits on the
 * phone. Only a navigation that failed, or that Tailscale answered for a Signal that isn't running,
 * gets the page below, which is built here so it needs no fetch from a machine that is gone.
 * Everything else, a 401 included, passes through untouched.
 *
 * Which machine: the label the page's switcher shows (#248), which the page registers this worker
 * with as `?machine=`, or else this origin's first label.
 */

/* global self, fetch, Response, URLSearchParams */

const TAG = 'signal-alerts';
const GONE = new Set([502, 503, 504]);

function machineName() {
  const label = new URLSearchParams(self.location.search).get('machine');
  return label || self.location.hostname.split('.')[0] || self.location.hostname;
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// --- Out of reach (#249) -----------------------------------------------------------------------

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).then(
      (res) => (GONE.has(res.status) ? offline('stopped') : res),
      () => offline('asleep'),
    ),
  );
});

function offline(why) {
  const machine = escapeHtml(machineName());
  const lines =
    why === 'stopped'
      ? [
          `${machine} answered, but Signal isn't running on it.`,
          'Start Signal there to get back in.',
        ]
      : [`${machine} may be asleep, or Tailscale may be off on this phone.`];
  return new Response(page(machine, lines), {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function page(machine, lines) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#03060b">
<meta name="color-scheme" content="dark">
<title>Signal · can't reach ${machine}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100dvh; display: flex; flex-direction: column; justify-content: flex-end;
    padding: 24px 20px calc(28px + env(safe-area-inset-bottom));
    font: 15px/1.6 ui-monospace, 'Cascadia Code', Consolas, 'Roboto Mono', monospace;
    color: #ddebf5;
    background: radial-gradient(ellipse at 45% 30%, #0b1a26 0%, #050a11 55%, #03060b 100%) fixed;
  }
  .mark { font-weight: 600; font-size: 14px; letter-spacing: .32em; color: #cff6ff; margin: 0 0 auto; }
  .pane {
    position: relative; padding: 22px 20px;
    background: linear-gradient(160deg, rgb(92 225 255 / .1), rgb(92 225 255 / .03));
    border: 1px solid rgb(255 159 67 / .5);
  }
  .pane::before, .pane::after {
    content: ''; position: absolute; width: 14px; height: 14px; border: 0 solid #ff9f43;
  }
  .pane::before { left: -1px; top: -1px; border-width: 2px 0 0 2px; }
  .pane::after { right: -1px; bottom: -1px; border-width: 0 2px 2px 0; }
  .where { font-size: 11px; letter-spacing: .12em; text-transform: uppercase; color: #ffb874; margin: 0; }
  h1 { font-size: 26px; font-weight: 300; line-height: 1.25; color: #fff; margin: 8px 0 14px; overflow-wrap: anywhere; }
  p { margin: 0 0 6px; color: #c3d3e0; }
  .quiet { margin-top: 14px; font-size: 13px; color: #7f96ab; }
  .dot { display: inline-block; width: 7px; height: 7px; margin-right: 8px; border-radius: 50%; background: #ff9f43; animation: b 2.4s ease-in-out infinite; }
  @keyframes b { 50% { opacity: .25; } }
  @media (prefers-reduced-motion: reduce) { .dot { animation: none; } }
  button {
    width: 100%; min-height: 52px; margin-top: 18px; font: inherit; font-weight: 600; letter-spacing: .08em;
    text-transform: uppercase; color: #03060b; background: #5ce1ff; border: 0; cursor: pointer;
  }
</style>
</head>
<body>
  <p class="mark">SIGNAL</p>
  <main class="pane">
    <p class="where">out of reach</p>
    <h1>Can't reach ${machine}</h1>
    ${lines.map((l) => `<p>${l}</p>`).join('')}
    <p class="quiet"><span class="dot"></span>Trying again by itself. Signal will open here as soon as it answers.</p>
    <button type="button" onclick="location.reload()">Try again</button>
  </main>
  <script>
    async function look() {
      try {
        const res = await fetch('/manifest.webmanifest', { cache: 'no-store' });
        if (res.ok) location.reload();
      } catch {}
    }
    setInterval(look, 5000);
    addEventListener('online', look);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); });
  </script>
</body>
</html>`;
}

// --- Alerts (#250) -----------------------------------------------------------------------------

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data?.json() ?? {};
  } catch {
    // Something we can't read still has to show something: Chrome insists on it.
  }
  event.waitUntil(
    self.registration.showNotification(`Signal · ${machineName()}`, {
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
