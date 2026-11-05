import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import { DEVICES_PATH, PAIR_PAGE_PATH } from '@signal/shared';
import { DEVICE_VAR, SAFE_METHODS } from '../security.js';
import type { Connection, Devices } from './devices.js';
import { PUBLIC_PATHS } from './manifest.js';
import { pairPage } from './page.js';

// The remote listener's rules (#247). `tailscale serve` sends a phone's requests to a loopback
// port of their own, so everything that arrives on it is remote whatever its headers claim: Serve
// passes a forged `Host: 127.0.0.1:4317` straight through, so no header could tell us (measured
// on Tailscale 1.104.5). The gate decides by the socket, and it opens nothing but the pairing page
// to a client without a paired device: no API, no event stream, not even the UI's own files. The
// one exception is what installing needs, which is public anyway (manifest.ts, #249).

export const DEVICE_COOKIE = 'signal_device';
const YEAR_S = 365 * 24 * 60 * 60;

/** The local port this request's connection came in on. Undefined outside a real socket. */
export function localPortOf(c: Context): number | undefined {
  const env = c.env as { incoming?: { socket?: { localPort?: number } } } | undefined;
  return env?.incoming?.socket?.localPort;
}

export function remoteGate(options: {
  hosts: readonly string[];
  devices: Devices;
}): MiddlewareHandler {
  const { hosts, devices } = options;
  const pair = pairRoutes(devices);
  return async (c, next) => {
    // The exact names this machine answers to, which stops DNS rebinding as on loopback.
    const host = c.req.header('host') ?? '';
    if (!hosts.includes(host)) return c.text('Forbidden: unexpected Host', 403);
    // Funnel would mean the public internet. Serve marks those requests; none is welcome.
    if (c.req.header('tailscale-funnel-request') !== undefined)
      return c.text('Forbidden: Signal is not for the public internet', 403);
    // A browser always sends Origin on a POST. Here the cookie goes along by itself, so a request
    // that acts must prove it came from Signal's own page.
    const origin = c.req.header('origin');
    if (origin !== undefined && origin !== `https://${host}`)
      return c.text('Forbidden: unexpected Origin', 403);
    if (origin === undefined && !SAFE_METHODS.has(c.req.method))
      return c.text('Forbidden: missing Origin', 403);

    if (c.req.path === PAIR_PAGE_PATH) return pair.fetch(c.req.raw, c.env);

    // #249: the manifest and icons, which hold nothing private and which the install flow may
    // fetch without the cookie. Exact paths only (manifest.ts).
    if (!(c.req.method === 'GET' && PUBLIC_PATHS.has(c.req.path))) {
      const device = devices.authenticate(getCookie(c, DEVICE_COOKIE));
      if (!device) {
        return c.req.method === 'GET' && (c.req.header('accept') ?? '').includes('text/html')
          ? notPaired(c, host)
          : c.text('Not paired', 401);
      }
      // A phone can't make or revoke devices, so a stolen one can't dig itself in.
      if (c.req.path === DEVICES_PATH || c.req.path.startsWith(`${DEVICES_PATH}/`))
        return c.text('Forbidden: devices are managed on the machine itself', 403);

      c.set(DEVICE_VAR, device);
      const socket = (c.env as { incoming?: { socket?: Connection } } | undefined)?.incoming
        ?.socket;
      if (socket) devices.track(device.id, socket);
    }
    await next();
    // Nothing private stays in a phone's browser cache, and a revoked phone gets the page that
    // says so, not a cached shell. Vite's hashed bundles are public code, safe to keep.
    if (!c.req.path.startsWith('/assets/')) c.res.headers.set('Cache-Control', 'no-store');
  };
}

function pairRoutes(devices: Devices): Hono {
  const routes = new Hono();
  routes.get(PAIR_PAGE_PATH, (c) => page(c, 200, c.req.header('host') ?? ''));
  routes.post(
    PAIR_PAGE_PATH,
    // Nobody is signed in yet, so keep what this will read small.
    bodyLimit({ maxSize: 1024, onError: (c) => c.text('Too large', 413) }),
    async (c) => {
      const body: unknown = await c.req.json().catch(() => null);
      const code = (body as { code?: unknown } | null)?.code;
      const paired = typeof code === 'string' ? devices.redeem(code) : null;
      if (!paired) return c.text('That code was used or has run out', 403);
      setCookie(c, DEVICE_COOKIE, paired.token, {
        path: '/',
        secure: true,
        httpOnly: true,
        // Lax, not Strict: opening Signal from a notification or a link must find it signed in.
        // A cross-site POST still doesn't carry it, and the Origin check above refuses those.
        sameSite: 'Lax',
        maxAge: YEAR_S,
      });
      c.header('Cache-Control', 'no-store');
      return c.json({ name: paired.device.name });
    },
  );
  return routes;
}

function notPaired(c: Context, host: string): Response {
  return page(c, 401, host);
}

function page(c: Context, status: 200 | 401, host: string): Response {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.html(pairPage(host), status);
}
