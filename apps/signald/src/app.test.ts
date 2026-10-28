import { mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Health } from '@signal/shared';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

describe('createApp', () => {
  it('answers /api/health', async () => {
    const app = createApp(loadConfig(['--dev']));
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Health;
    expect(body).toMatchObject({ ok: true, name: 'signald', mode: 'dev' });
  });

  it('defaults to production mode', () => {
    expect(loadConfig([]).mode).toBe('production');
  });

  it('keeps the store under ~/.signal unless told otherwise', () => {
    expect(loadConfig([], {}).dbPath).toBe(join(homedir(), '.signal', 'signal.db'));
    expect(loadConfig(['--fake'], {}).dbPath).toBe(join(homedir(), '.signal', 'signal-fake.db'));
    expect(loadConfig([], { SIGNAL_DB: 'x.db' }).dbPath).toBe('x.db');
    expect(loadConfig(['--db', 'y.db', '--port', '4400'], { SIGNAL_DB: 'x.db' })).toMatchObject({
      dbPath: 'y.db',
      port: 4400,
    });
  });

  it('serves the built UI, with client routes falling back to index.html', async () => {
    const webDist = mkdtempSync(join(tmpdir(), 'signal-web-'));
    writeFileSync(join(webDist, 'index.html'), '<title>Signal</title>');
    writeFileSync(join(webDist, 'app.js'), 'export {};');
    const app = createApp({ ...loadConfig([]), webDist });

    const asset = await app.request('/app.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('export {};');

    const deepLink = await app.request('/kitchen');
    expect(deepLink.status).toBe(200);
    expect(await deepLink.text()).toContain('<title>Signal</title>');
  });
});
