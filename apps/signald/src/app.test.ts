import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Health } from '@signal/shared';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

// Requests must name the daemon's own Host (#2); app.request() takes it from the URL.
const at = (path: string) => `http://127.0.0.1:4317${path}`;

describe('createApp', () => {
  it('answers /api/health', async () => {
    const app = createApp(loadConfig(['--dev']));
    const res = await app.request(at('/api/health'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Health;
    expect(body).toMatchObject({ ok: true, name: 'signald', mode: 'dev' });
  });

  it('defaults to production mode', () => {
    expect(loadConfig([]).mode).toBe('production');
  });

  it('keeps the store in the Signal home unless told otherwise', () => {
    const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    const env = { SIGNAL_HOME: home };
    expect(loadConfig([], env).dbPath).toBe(join(home, 'signal.db'));
    expect(loadConfig(['--fake'], env).dbPath).toBe(join(home, 'signal-fake.db'));
    expect(loadConfig([], { ...env, SIGNAL_DB: 'x.db' }).dbPath).toBe('x.db');
    expect(
      loadConfig(['--db', 'y.db', '--port', '4400'], { ...env, SIGNAL_DB: 'x.db' }),
    ).toMatchObject({
      dbPath: 'y.db',
      port: 4400,
    });
  });

  it('serves the built UI, with client routes falling back to index.html', async () => {
    const webDist = mkdtempSync(join(tmpdir(), 'signal-web-'));
    writeFileSync(join(webDist, 'index.html'), '<title>Signal</title>');
    writeFileSync(join(webDist, 'app.js'), 'export {};');
    const app = createApp({ ...loadConfig([]), webDist });

    const asset = await app.request(at('/app.js'));
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('export {};');

    const deepLink = await app.request(at('/kitchen'));
    expect(deepLink.status).toBe(200);
    expect(await deepLink.text()).toContain('<title>Signal</title>');
  });
});
