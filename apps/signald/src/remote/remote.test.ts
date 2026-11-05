import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { describe, expect, it } from 'vitest';
import { PAIR_CODE_MS, TOKEN_HEADER, type DevicesStatus, type PairAnswer } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { BUILT_IN_CONFIG, validateConfigLayer } from '../registry/config.js';
import { Devices } from './devices.js';
import { DEVICE_COOKIE } from './gate.js';

// A paired phone over the tailnet (#247). `tailscale serve` passes every client header through,
// Host included (measured on 1.104.5), so these tests forge them freely: what must hold is that
// the port a connection came in on decides the rules, and no header can buy its way past them.

const HOST = 'msi.example.ts.net';
const REMOTE = 4318;
const LOOPBACK = `http://127.0.0.1:4317`;
const ORIGIN = `https://${HOST}`;
const FROM_SERVE = { 'tailscale-headers-info': 'x', 'x-forwarded-for': '100.1.2.3' };

function rig(remoteHosts: string[] = [HOST]) {
  const home = mkdtempSync(join(tmpdir(), 'signal-remote-'));
  const config = { ...loadConfig([], { SIGNAL_HOME: home }) };
  let clock = 1_000_000;
  const devices = new Devices(join(home, 'devices.json'), () => clock);
  // The status line routes write to Claude's real settings unless told otherwise.
  const statusline = { settingsPath: join(home, 'settings.json') };
  const app = createApp(config, { devices, remoteHosts, statusline });
  const socket = (port: number) => ({
    incoming: { socket: Object.assign(new EventEmitter(), { localPort: port, destroy() {} }) },
  });
  const remote = (path: string, init: RequestInit & { host?: string } = {}) => {
    const { host = HOST, ...rest } = init;
    return app.request(
      `http://${host}${path}`,
      { ...rest, headers: { host, ...FROM_SERVE, ...rest.headers } },
      socket(REMOTE),
    );
  };
  const loopback = (path: string, init: RequestInit = {}) =>
    app.request(`${LOOPBACK}${path}`, init, socket(4317));
  const redeem = (code: string) =>
    remote('/pair', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
  /** Pairs a device, returning the cookie header it would send from then on. */
  const paired = async (name = 'Pixel') => {
    const res = await redeem(devices.startPairing(name).code);
    expect(res.status).toBe(200);
    const set = res.headers.get('set-cookie')!;
    return { cookie: set.split(';')[0]!, set };
  };
  return {
    app,
    config,
    devices,
    home,
    remote,
    loopback,
    redeem,
    paired,
    tick: (ms: number) => (clock += ms),
  };
}

describe('an unpaired client on the remote listener', () => {
  it.each(['/api/health', '/events', '/', '/index.html', '/assets/app.js'])(
    'gets nothing from %s',
    async (path) => {
      const res = await rig().remote(path);
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('Not paired');
    },
  );

  // #249: Chrome's install flow may fetch these without the cookie, and they hold nothing private.
  it('can read the manifest, named for this machine', async () => {
    const res = await rig().remote('/manifest.webmanifest');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/manifest+json');
    const manifest = (await res.json()) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      name: 'Signal on msi',
      short_name: 'Signal msi',
      display: 'standalone',
      start_url: '/',
    });
  });

  it('gets past the gate for the exact icon paths and no others', async () => {
    const r = rig();
    // Past the gate means anything but its 401: there is no built UI to serve it in a test.
    expect((await r.remote('/icons/signal-192.png')).status).not.toBe(401);
    for (const path of [
      '/icons/',
      '/icons/signal.svg',
      '/icons/../api/health',
      '/icons/%2e%2e/api/health',
      '/manifest.webmanifest/x',
      '/manifest.webmanifest/../api/health',
      '/sw.js',
    ])
      expect((await r.remote(path)).status, path).toBe(401);
  });

  it("can't POST to the open paths", async () => {
    const res = await rig().remote('/manifest.webmanifest', {
      method: 'POST',
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(401);
  });

  it('still has the Host and Funnel rules on the open paths', async () => {
    const r = rig();
    expect((await r.remote('/manifest.webmanifest', { host: 'evil.example' })).status).toBe(403);
    const funnel = await r.remote('/manifest.webmanifest', {
      headers: { 'tailscale-funnel-request': '?1' },
    });
    expect(funnel.status).toBe(403);
  });

  it('gets the page that says how to pair when it navigates', async () => {
    const res = await rig().remote('/', { headers: { accept: 'text/html' } });
    expect(res.status).toBe(401);
    const page = await res.text();
    expect(page).toContain("isn't paired with msi");
    expect(page).not.toContain('<div id="root">');
  });

  it("can't pass as loopback with a forged Host", async () => {
    const r = rig();
    const forged = await r.remote('/api/health', { host: '127.0.0.1:4317' });
    expect(forged.status).toBe(403);
  });

  it("can't use the install token", async () => {
    const r = rig();
    const header = await r.remote('/api/health', { headers: { [TOKEN_HEADER]: r.config.token } });
    expect(header.status).toBe(401);
    const param = await r.remote(`/events?token=${r.config.token}`);
    expect(param.status).toBe(401);
  });

  it("can't use a made-up cookie", async () => {
    const res = await rig().remote('/api/health', {
      headers: { cookie: `${DEVICE_COOKIE}=nope` },
    });
    expect(res.status).toBe(401);
  });

  it('is refused if it came through Funnel', async () => {
    const r = rig();
    const { cookie } = await r.paired();
    const res = await r.remote('/api/health', {
      headers: { cookie, 'tailscale-funnel-request': '?1' },
    });
    expect(res.status).toBe(403);
  });
});

describe('pairing', () => {
  it('spends a code once', async () => {
    const r = rig();
    const { code } = r.devices.startPairing('Pixel');
    expect((await r.redeem(code)).status).toBe(200);
    expect((await r.redeem(code)).status).toBe(403);
    expect(r.devices.list().map((d) => d.name)).toEqual(['Pixel']);
  });

  it('refuses a code once its five minutes are up, and one a newer code replaced', async () => {
    const r = rig();
    const { code } = r.devices.startPairing('old');
    const newer = r.devices.startPairing('new').code;
    expect((await r.redeem(code)).status).toBe(403);
    r.tick(PAIR_CODE_MS);
    expect((await r.redeem(newer)).status).toBe(403);
    expect(r.devices.list()).toEqual([]);
  });

  it('sets a cookie page script can read nothing of, for HTTPS only', async () => {
    const { set } = await rig().paired();
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/Secure/i);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(set).toMatch(/Max-Age=31536000/i);
  });

  it('refuses a pairing POST from another site, and one with no Origin', async () => {
    const r = rig();
    const { code } = r.devices.startPairing('Pixel');
    const body = JSON.stringify({ code });
    const cross = await r.remote('/pair', {
      method: 'POST',
      body,
      headers: { origin: 'https://evil.example' },
    });
    expect(cross.status).toBe(403);
    expect((await r.remote('/pair', { method: 'POST', body })).status).toBe(403);
    expect(r.devices.list()).toEqual([]);
  });

  it('keeps an unauthenticated POST small', async () => {
    const res = await rig().redeem('x'.repeat(5_000));
    expect(res.status).toBe(413);
  });
});

describe('a paired device', () => {
  it('reads and acts without the install token, its own or anyone else', async () => {
    const r = rig();
    const { cookie } = await r.paired();
    expect((await r.remote('/api/health', { headers: { cookie } })).status).toBe(200);
    // A route that needs requireToken for a read.
    expect((await r.remote('/api/statusline', { headers: { cookie } })).status).toBe(200);
    const acted = await r.remote('/api/statusline/unwire', {
      method: 'POST',
      headers: { cookie, origin: ORIGIN },
    });
    expect(acted.status).not.toBe(403);
  });

  it("still needs Signal's own Origin to act, since the cookie travels by itself", async () => {
    const r = rig();
    const { cookie } = await r.paired();
    const init = { method: 'POST' };
    const none = await r.remote('/api/statusline/unwire', { ...init, headers: { cookie } });
    const other = await r.remote('/api/statusline/unwire', {
      ...init,
      headers: { cookie, origin: 'https://evil.example' },
    });
    expect([none.status, other.status]).toEqual([403, 403]);
  });

  it("can't make, list or revoke devices", async () => {
    const r = rig();
    const { cookie } = await r.paired();
    const id = r.devices.list()[0]!.id;
    const headers = { cookie, origin: ORIGIN, 'content-type': 'application/json' };
    const answers = await Promise.all([
      r.remote('/api/devices', { headers }),
      r.remote('/api/devices/pair', {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'x' }),
      }),
      r.remote(`/api/devices/${id}/revoke`, { method: 'POST', headers }),
    ]);
    expect(answers.map((a) => a.status)).toEqual([403, 403, 403]);
    expect(r.devices.list()).toHaveLength(1);
  });

  it('is locked out on its next request once revoked', async () => {
    const r = rig();
    const { cookie } = await r.paired();
    const id = r.devices.list()[0]!.id;
    const res = await r.loopback(`/api/devices/${id}/revoke`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: r.config.token },
    });
    expect(res.status).toBe(200);
    expect((await r.remote('/api/health', { headers: { cookie } })).status).toBe(401);
  });

  it('has what it holds open cut when revoked, and only its own', () => {
    const r = rig();
    const connection = () => {
      const c = new EventEmitter() as EventEmitter & { destroyed: boolean; destroy(): void };
      c.destroyed = false;
      c.destroy = () => {
        c.destroyed = true;
        c.emit('close');
      };
      return c;
    };
    const mine = r.devices.redeem(r.devices.startPairing('mine').code)!.device;
    const other = r.devices.redeem(r.devices.startPairing('other').code)!.device;
    const [stream, closed, others] = [connection(), connection(), connection()];
    r.devices.track(mine.id, stream);
    r.devices.track(mine.id, closed);
    r.devices.track(other.id, others);
    closed.emit('close');

    r.devices.revoke(mine.id);
    expect(stream.destroyed).toBe(true);
    expect(closed.destroyed).toBe(false);
    expect(others.destroyed).toBe(false);
  });

  it('keeps nothing private in the browser cache', async () => {
    const r = rig();
    const { cookie } = await r.paired();
    const res = await r.remote('/api/health', { headers: { cookie } });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('survives a restart, with only a hash on disk', async () => {
    const r = rig();
    const { cookie } = await r.paired();
    const token = cookie.split('=')[1]!;
    expect(readFileSync(join(r.home, 'devices.json'), 'utf8')).not.toContain(token);
    const again = new Devices(join(r.home, 'devices.json'));
    expect(again.authenticate(token)?.name).toBe('Pixel');
    expect(again.authenticate('nope')).toBeNull();
  });

  it("isn't known to the loopback listener: the cookie gives it nothing there", async () => {
    const r = rig();
    const { cookie } = await r.paired();
    const res = await r.loopback('/api/statusline', { headers: { cookie } });
    expect(res.status).toBe(403);
  });
});

describe('the loopback listener', () => {
  it('refuses anything a proxy forwarded, even with the right Host and token', async () => {
    const r = rig();
    const res = await r.loopback('/api/health', {
      headers: { ...FROM_SERVE, [TOKEN_HEADER]: r.config.token },
    });
    expect(res.status).toBe(403);
  });

  it('manages devices with the install token, and not without', async () => {
    const r = rig();
    const headers = { [TOKEN_HEADER]: r.config.token, 'content-type': 'application/json' };
    expect((await r.loopback('/api/devices')).status).toBe(403);
    const status = await r.loopback('/api/devices', { headers });
    expect((await status.json()) as DevicesStatus).toMatchObject({
      hosts: [HOST],
      remotePort: r.config.remotePort,
      devices: [],
    });
    const pair = async (name: string) =>
      r.loopback('/api/devices/pair', {
        method: 'POST',
        headers,
        body: JSON.stringify({ name }),
      });
    expect((await pair('')).status).toBe(400);
    const answer = (await (await pair('Pixel')).json()) as PairAnswer;
    expect(answer.url.startsWith(`https://${HOST}/pair#`)).toBe(true);
    expect(answer.url.split('#')[1]).toHaveLength(43);
  });

  it("can't make a code on a machine with no tailnet name", async () => {
    const r = rig([]);
    const res = await r.loopback('/api/devices/pair', {
      method: 'POST',
      headers: { [TOKEN_HEADER]: r.config.token, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Pixel' }),
    });
    expect(res.status).toBe(409);
  });

  it('applies the loopback rules on the remote port when no tailnet name is set', async () => {
    const r = rig([]);
    const res = await r.remote('/api/health');
    expect(res.status).toBe(403);
  });
});

describe('real sockets', () => {
  it('tells the listeners apart by port, whatever Host says', async () => {
    const r = rig();
    // A free port for the remote listener, known before the app that compares against it.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const remotePort = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));

    const app = createApp({ ...r.config, remotePort }, { devices: r.devices, remoteHosts: [HOST] });
    const live = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: remotePort });
    await new Promise((resolve) => live.once('listening', resolve));
    const get = (host: string) =>
      new Promise<number>((resolve, reject) => {
        request({ host: '127.0.0.1', port: remotePort, path: '/api/health', headers: { host } })
          .on('response', (res) => {
            res.resume();
            resolve(res.statusCode!);
          })
          .on('error', reject)
          .end();
      });
    try {
      expect(await get(HOST)).toBe(401);
      // On the loopback rules this Host would be let straight in, with a 200.
      expect(await get(`127.0.0.1:${r.config.port}`)).toBe(403);
    } finally {
      live.close();
    }
  });
});

describe('config', () => {
  it('takes bare lowercase names only', () => {
    expect(validateConfigLayer({ remoteHosts: ['msi.example.ts.net'] }).ok).toBe(true);
    for (const bad of ['localhost', 'MSI.example.ts.net', 'msi.ts.net:443', '<x>.ts.net']) {
      expect(validateConfigLayer({ remoteHosts: [bad] }).ok).toBe(false);
    }
  });

  it('keeps the phone port next to the main one, and has no tailnet names built in', () => {
    const env = { SIGNAL_HOME: mkdtempSync(join(tmpdir(), 'signal-remote-')) };
    expect(loadConfig([], env).remotePort).toBe(4318);
    expect(loadConfig(['--port', '4400'], env).remotePort).toBe(4401);
    expect(loadConfig(['--port', '4400', '--remote-port', '4500'], env).remotePort).toBe(4500);
    expect(BUILT_IN_CONFIG.remoteHosts).toEqual([]);
  });
});
