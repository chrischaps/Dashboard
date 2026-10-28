import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { TOKEN_HEADER } from '@signal/shared';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import {
  guardHostAndOrigin,
  launchUrl,
  loadOrCreateToken,
  requireToken,
  requireTokenToAct,
  withoutToken,
} from './security.js';

const TOKEN = 'test-token-0123456789';
const BASE = 'http://127.0.0.1:4317';

/** The middleware exactly as createApp() mounts it, plus one POST and one SSE-style route. */
function guarded() {
  const app = new Hono();
  app.use('*', guardHostAndOrigin());
  app.use('*', requireTokenToAct(TOKEN));
  app.get('/api/health', (c) => c.text('ok'));
  app.post('/actions/noop', (c) => c.text('done'));
  app.get('/events', requireToken(TOKEN), (c) => c.text('stream'));
  return app;
}

describe('Host and Origin', () => {
  it('lets the UI in on 127.0.0.1:4317 and localhost:4317', async () => {
    const app = guarded();
    for (const host of ['127.0.0.1:4317', 'localhost:4317']) {
      const res = await app.request(`http://${host}/api/health`, {
        headers: { origin: `http://${host}` },
      });
      expect(res.status).toBe(200);
    }
  });

  it('allows a same-origin GET that sends no Origin', async () => {
    expect((await guarded().request(`${BASE}/api/health`)).status).toBe(200);
  });

  it('403s a wrong Origin, even with the right token', async () => {
    for (const origin of ['http://evil.example', 'http://127.0.0.1:5173', 'null']) {
      const res = await guarded().request(`${BASE}/actions/noop`, {
        method: 'POST',
        headers: { origin, [TOKEN_HEADER]: TOKEN },
      });
      expect(res.status, origin).toBe(403);
    }
  });

  it('403s a foreign Host, which is what DNS rebinding looks like', async () => {
    const res = await guarded().request(`${BASE}/api/health`, {
      headers: { host: 'rebind.attacker.example:4317' },
    });
    expect(res.status).toBe(403);
    expect((await guarded().request('http://localhost/api/health')).status).toBe(403);
  });
});

describe('the token', () => {
  const post = (headers: Record<string, string>) =>
    guarded().request(`${BASE}/actions/noop`, {
      method: 'POST',
      headers: { origin: BASE, ...headers },
    });

  it('403s a POST with no token', async () => {
    expect((await post({})).status).toBe(403);
  });

  it('403s a POST with a wrong token, including one of the right length', async () => {
    expect((await post({ [TOKEN_HEADER]: 'nope' })).status).toBe(403);
    expect((await post({ [TOKEN_HEADER]: TOKEN.replace('0', 'X') })).status).toBe(403);
  });

  it('200s a POST with the right Origin and token', async () => {
    const res = await post({ [TOKEN_HEADER]: TOKEN });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('done');
  });

  it('guards SSE with ?token=, since EventSource cannot set headers', async () => {
    const app = guarded();
    expect((await app.request(`${BASE}/events`)).status).toBe(403);
    expect((await app.request(`${BASE}/events?token=wrong`)).status).toBe(403);
    expect((await app.request(`${BASE}/events?token=${TOKEN}`)).status).toBe(200);
  });

  it('never forwards the token header to the Vite proxy', () => {
    expect(withoutToken({ accept: '*/*', [TOKEN_HEADER]: TOKEN })).toEqual({ accept: '*/*' });
  });
});

describe('createApp()', () => {
  const config = loadConfig(['--dev']);

  it('answers a correct request', async () => {
    expect((await createApp(config).request(`${BASE}/api/health`)).status).toBe(200);
  });

  it('403s a cross-site page and a POST without the token', async () => {
    const app = createApp(config);
    const crossSite = await app.request(`${BASE}/api/health`, {
      headers: { origin: 'https://evil.example' },
    });
    expect(crossSite.status).toBe(403);
    expect((await app.request(`${BASE}/api/anything`, { method: 'POST' })).status).toBe(403);
  });
});

describe('the install token file', () => {
  it('is created once, random, and read back on later runs', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'signal-home-')), 'nested', 'token');
    const first = loadOrCreateToken(path);
    expect(existsSync(path)).toBe(true);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes, base64url
    expect(readFileSync(path, 'utf8').trim()).toBe(first);
    expect(loadOrCreateToken(path)).toBe(first);
    expect(loadOrCreateToken(join(path, '..', 'other'))).not.toBe(first);
  });

  it('rides in the launch URL', () => {
    expect(launchUrl(BASE, 'a+b/c')).toBe(`${BASE}/?token=a%2Bb%2Fc`);
  });
});
