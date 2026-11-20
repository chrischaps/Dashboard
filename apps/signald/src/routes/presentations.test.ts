import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findPresentations } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';

const FILE = '2026-11-20 - Ended Means Ended (#305).html';
const PAGE = '<!doctype html><title>Ended Means Ended</title><script>1</script>';

/** A daemon whose presentations folder holds one page, and a secret beside the folder. */
function setup() {
  const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
  const shared = join(home, 'signal.config.json');
  writeFileSync(shared, '{}');
  const root = join(home, 'Presentations');
  mkdirSync(join(root, 'Dashboard'), { recursive: true });
  writeFileSync(join(root, 'Dashboard', FILE), PAGE);
  writeFileSync(join(home, 'secret.html'), 'not a presentation');
  const config = loadConfig(['--dev', '--config', shared], { SIGNAL_HOME: home });
  const app = createApp(config, { presentationsDir: () => root });
  const get = (path: string, headers: Record<string, string> = {}) =>
    app.request(`http://127.0.0.1:${config.port}${path}`, { headers });
  return { get, root, home, config };
}

describe('GET /api/presentations/:project/:file (#318)', () => {
  it('serves the page a PR linked, sandboxed, with no token', async () => {
    const { get } = setup();
    // The URL is the one Issue focus links: the parser's, from PR #313's own line.
    const [found] = findPresentations(
      `**Presentation:** \`~/OneDrive/Documents/Presentations/Dashboard/${FILE}\`.`,
    );
    const res = await get(found!.url);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(PAGE);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toMatch(/^sandbox /);
    expect(csp).toContain('allow-scripts');
    // Without allow-same-origin the page has an opaque origin, so it can't act as Signal.
    expect(csp).not.toContain('allow-same-origin');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('refuses names that leave the folder', async () => {
    const { get, root, home } = setup();
    for (const path of [
      '/api/presentations/Dashboard/..%2F..%2Fsecret.html',
      '/api/presentations/..%2F/secret.html',
      '/api/presentations/Dashboard/..%5C..%5Csecret.html',
      '/api/presentations/C%3A/secret.html',
      '/api/presentations/Dashboard/notes.txt',
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(400);
      expect(await res.text()).not.toContain('not a presentation');
    }
    // A link inside the folder that points out of it is followed and refused.
    try {
      symlinkSync(home, join(root, 'escape'), 'junction');
    } catch {
      return; // No rights to make links here: the segment checks above still stand.
    }
    const res = await get('/api/presentations/escape/secret.html');
    expect(res.status).toBe(400);
  });

  it("says a missing page hasn't synced here, and still sandboxes the answer", async () => {
    const { get } = setup();
    const res = await get('/api/presentations/Flint/2026-11-20%20-%20Not%20Here.html');
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).toContain('2026-11-20 - Not Here.html');
    expect(html).toContain('may not have synced');
    expect(res.headers.get('content-security-policy')).toMatch(/^sandbox /);
  });

  it("is turned away when another site's page asks for it", async () => {
    const { get } = setup();
    const res = await get(`/api/presentations/Dashboard/${encodeURIComponent(FILE)}`, {
      origin: 'https://evil.example',
    });
    expect(res.status).toBe(403);
    // A sandboxed page asking signald for anything comes with Origin: null, refused the same way.
    const fromPage = await get('/api/machine', { origin: 'null' });
    expect(fromPage.status).toBe(403);
  });
});
