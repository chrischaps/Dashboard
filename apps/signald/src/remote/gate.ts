import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import {
  DEVICES_PATH,
  PAIR_PAGE_PATH,
  PEER_PATH,
  SETUP_PATH,
  type Machine,
  type PeerAnswer,
  type PeerCounts,
} from '@signal/shared';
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
  /** Which Signal this is, and the other machines' pages, the only ones that may ask `/peer`. */
  machine: Machine;
  /** This machine's numbers, for a device paired with it. */
  counts: () => PeerCounts;
}): MiddlewareHandler {
  const { hosts, devices, machine, counts } = options;
  const pair = pairRoutes(devices, machine);
  const peerOrigins = new Set(machine.peers.map((p) => `https://${p.host}`));
  return async (c, next) => {
    // The exact names this machine answers to, which stops DNS rebinding as on loopback.
    const host = c.req.header('host') ?? '';
    if (!hosts.includes(host)) return c.text('Forbidden: unexpected Host', 403);
    // Funnel would mean the public internet. Serve marks those requests; none is welcome.
    if (c.req.header('tailscale-funnel-request') !== undefined)
      return c.text('Forbidden: Signal is not for the public internet', 403);
    if (c.req.path === PEER_PATH && c.req.method === 'GET')
      return peerAnswer(c, host, machine.label, peerOrigins, devices, counts);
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
          ? page(c, 401, machine)
          : c.text('Not paired', 401);
      }
      // A phone can't make or revoke devices, so a stolen one can't dig itself in.
      if (c.req.path === DEVICES_PATH || c.req.path.startsWith(`${DEVICES_PATH}/`))
        return c.text('Forbidden: devices are managed on the machine itself', 403);

      // Nor choose which of this machine's folders Signal reads. It may see which they are: the
      // launch form asks, and every project's path is in the snapshot already.
      if (c.req.path === SETUP_PATH && !SAFE_METHODS.has(c.req.method))
        return c.text('Forbidden: Signal is set up on the machine itself', 403);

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

/**
 * How this machine stands, for the switcher on another machine's page (#248). The phone's browser
 * asks, not the other Signal, so this machine's token goes only to this machine: the cookie has no
 * Domain, and tailnet names under one `*.ts.net` are the same site, so the browser sends it here
 * and nowhere else. Only that token buys the numbers; anyone else on the tailnet learns what the
 * pairing page already says. A page that isn't a named peer can't read the answer at all.
 */
function peerAnswer(
  c: Context,
  host: string,
  label: string,
  peerOrigins: ReadonlySet<string>,
  devices: Devices,
  counts: () => PeerCounts,
): Response {
  c.header('Cache-Control', 'no-store');
  c.header('Vary', 'Origin');
  const origin = c.req.header('origin');
  if (origin !== undefined && origin !== `https://${host}`) {
    if (!peerOrigins.has(origin)) return c.text('Forbidden: unexpected Origin', 403);
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Access-Control-Allow-Credentials', 'true');
  }
  // A look from another machine's page isn't this machine being used, so "seen" doesn't move.
  const answer: PeerAnswer = devices.recognises(getCookie(c, DEVICE_COOKIE))
    ? { label, paired: true, ...counts() }
    : { label, paired: false };
  return c.json(answer);
}

function pairRoutes(devices: Devices, machine: Machine): Hono {
  const routes = new Hono();
  routes.get(PAIR_PAGE_PATH, (c) => page(c, 200, machine));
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

function page(c: Context, status: 200 | 401, machine: Machine): Response {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.html(pairPage(machine), status);
}
