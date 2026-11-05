import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MiddlewareHandler } from 'hono';
import { SIGNAL_PORT, TOKEN_HEADER, TOKEN_PARAM } from '@signal/shared';

// The daemon's security baseline (DESIGN.md §5, #2). Signal can start agents and delete
// worktrees, so only this machine, through this UI, may drive it:
//
//   - main.ts binds 127.0.0.1 only.
//   - guardHostAndOrigin() rejects any request whose Host or Origin names another site,
//     which stops DNS rebinding and cross-site requests from other pages in the browser.
//   - requireToken() demands the per-install token from ~/.signal/token.
//   - refuseForwarded() turns away anything a proxy sent here.
//
// A paired phone uses none of this. It comes in on a listener of its own, under remote/gate.ts's
// rules (#247).

/** Where the remote gate leaves the device it let in (remote/gate.ts). */
export const DEVICE_VAR = 'signalDevice';

/** The hosts the UI may be reached at. Both name the same loopback listener. */
export const ALLOWED_HOSTS: readonly string[] = [
  `127.0.0.1:${SIGNAL_PORT}`,
  `localhost:${SIGNAL_PORT}`,
];

/**
 * 403s a request whose `Host` is not one of `hosts`, or whose `Origin`, when the browser
 * sends one, is not `http://` one of them. A missing Origin is allowed: browsers omit it on
 * same-origin GETs and navigations, and non-browser clients still need the token to act.
 */
export function guardHostAndOrigin(hosts: readonly string[] = ALLOWED_HOSTS): MiddlewareHandler {
  const origins = new Set(hosts.map((h) => `http://${h}`));
  const allowed = new Set(hosts);
  return async (c, next) => {
    // The Node server builds c.req.url from the Host header; app.request() in tests has no
    // Host header, so the URL's host stands in for it.
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    if (!allowed.has(host)) return c.text('Forbidden: unexpected Host', 403);
    const origin = c.req.header('origin');
    if (origin !== undefined && !origins.has(origin)) {
      return c.text('Forbidden: unexpected Origin', 403);
    }
    await next();
  };
}

/**
 * 403s a request a proxy forwarded (#247). `tailscale serve` passes the client's `Host` through
 * untouched, so `Host: 127.0.0.1:4317` proves nothing once a proxy is in front. Serve belongs on
 * the remote listener; pointed at this one by mistake, it gets a refusal and not a way in.
 */
export function refuseForwarded(): MiddlewareHandler {
  const FORWARDED = ['tailscale-headers-info', 'x-forwarded-for', 'x-forwarded-host', 'forwarded'];
  return async (c, next) => {
    if (FORWARDED.some((name) => c.req.header(name) !== undefined))
      return c.text('Forbidden: this listener is for this machine only', 403);
    await next();
  };
}

/**
 * 403s a request that doesn't carry `token`, either in the `X-Signal-Token` header (fetch,
 * every POST) or in the `?token=` query parameter (EventSource, which can't set headers).
 *
 * Mount it on anything that acts or streams state: `app.post('*', requireToken(t))` covers
 * every POST, and `app.get('/events', requireToken(t), handler)` guards the SSE stream.
 */
export function requireToken(token: string): MiddlewareHandler {
  return async (c, next) => {
    // The remote gate already checked this request's device. Only that gate ever sets this.
    if (c.get(DEVICE_VAR)) return next();
    const given = c.req.header(TOKEN_HEADER) ?? c.req.query(TOKEN_PARAM);
    if (given === undefined || !tokensMatch(given, token)) {
      return c.text('Forbidden: missing or wrong token', 403);
    }
    await next();
  };
}

/** requireToken() for every request that isn't a read: POST, PUT, PATCH, DELETE. */
export function requireTokenToAct(token: string): MiddlewareHandler {
  const check = requireToken(token);
  return (c, next) => (SAFE_METHODS.has(c.req.method) ? next() : check(c, next));
}

/** Request headers without credentials, for forwarding to anything that isn't signald. */
export function withoutToken(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([k]) => k !== TOKEN_HEADER && k !== 'cookie'),
  );
}

/** Constant-time comparison, so the token can't be guessed a byte at a time. */
export function tokensMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Methods that only read. Every other method needs the token. */
export const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Reads the install token, generating 32 random bytes into `path` on first run. */
export function loadOrCreateToken(path: string): string {
  try {
    const existing = readFileSync(path, 'utf8').trim();
    if (existing) return existing;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const token = randomBytes(32).toString('base64url');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    // 'wx' fails if another signald won the race to create it; then theirs is the token.
    // 0o600 is honoured on POSIX; on Windows the file inherits the home directory's ACL.
    writeFileSync(path, token + '\n', { mode: 0o600, flag: 'wx' });
    return token;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    return readFileSync(path, 'utf8').trim();
  }
}

/** The URL that opens the UI with the token, printed by main.ts. */
export function launchUrl(origin: string, token: string): string {
  return `${origin}/?${TOKEN_PARAM}=${encodeURIComponent(token)}`;
}
