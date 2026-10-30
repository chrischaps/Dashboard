import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT_HIDDEN_PATH, TOKEN_HEADER, type HideProjectAnswer } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { Store } from '../store/store.js';

const ID = 'someone/upstream';

/** A daemon with one project, a shared file that hides another repo, and a counted registry. */
function setup(localFile?: string) {
  const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
  const shared = join(home, 'signal.config.json');
  writeFileSync(shared, JSON.stringify({ hidden: ['ardour/ardour'] }));
  if (localFile !== undefined) writeFileSync(join(home, 'config.local.json'), localFile);
  const config = loadConfig(['--dev', '--config', shared], { SIGNAL_HOME: home });
  const store = Store.open({ path: ':memory:' });
  store.publish({
    kind: 'project.upserted',
    project: {
      id: ID,
      name: 'Upstream',
      path: 'C:/dev/upstream-clone',
      remote: `https://github.com/${ID}.git`,
      aliases: [],
      hidden: false,
      links: [],
    },
  });
  let reloads = 0;
  const app = createApp(config, { store, registry: { reload: () => reloads++ } });
  const post = (body: unknown, token = config.token) =>
    app.request(`http://127.0.0.1:${config.port}${PROJECT_HIDDEN_PATH}`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const local = () =>
    JSON.parse(readFileSync(join(home, 'config.local.json'), 'utf8')) as { hidden?: string[] };
  return { post, store, local, reloads: () => reloads, home };
}

describe('POST /api/projects/hidden (#154)', () => {
  it('hides a project at once, writes the local file and has the registry re-read it', async () => {
    const { post, store, local, reloads } = setup('{ "roots": ["~/dev"] }');
    const res = await post({ projectId: ID, hidden: true });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as HideProjectAnswer;
    expect(answer).toMatchObject({ projectId: ID, hidden: true, list: ['ardour/ardour', ID] });
    expect(answer.path).toMatch(/config\.local\.json$/);
    expect(store.snapshot().projects[ID]?.hidden).toBe(true);
    expect(local()).toEqual({ roots: ['~/dev'], hidden: ['ardour/ardour', ID] });
    expect(reloads()).toBe(1);
  });

  it('brings it back, taking out an entry that names it by folder', async () => {
    const { post, store, local } = setup(
      JSON.stringify({ hidden: ['ardour/ardour', 'upstream-clone'] }),
    );
    store.publish({
      kind: 'project.upserted',
      project: { ...store.snapshot().projects[ID]!, hidden: true },
    });
    const res = await post({ projectId: ID, hidden: false });
    expect(res.status).toBe(200);
    expect(store.snapshot().projects[ID]?.hidden).toBe(false);
    expect(local().hidden).toEqual(['ardour/ardour']);
  });

  it("leaves a config.local.json that doesn't validate alone, and says what's wrong", async () => {
    const bad = '{ "roots": [1] }';
    const { post, store, home, reloads } = setup(bad);
    const res = await post({ projectId: ID, hidden: true });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain(
      'roots[0] must be a non-empty string',
    );
    expect(readFileSync(join(home, 'config.local.json'), 'utf8')).toBe(bad);
    expect(store.snapshot().projects[ID]?.hidden).toBe(false);
    expect(reloads()).toBe(0);
  });

  it('refuses a bad body, an unknown project, and a missing token', async () => {
    const { post } = setup();
    expect((await post({ projectId: ID })).status).toBe(400);
    expect((await post({ projectId: ID, hidden: 'yes' })).status).toBe(400);
    expect((await post({ projectId: 'no/such', hidden: true })).status).toBe(404);
    expect((await post({ projectId: ID, hidden: true }, 'wrong')).status).toBe(403);
  });
});
