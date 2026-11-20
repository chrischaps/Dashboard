import { describe, expect, it } from 'vitest';
import { TOKEN_HEADER, runResultPath, type Run, type RunResultAnswer } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { Store } from '../store/store.js';

const plan = { planHash: 'abc', items: Array.from({ length: 2000 }, (_, i) => ({ id: `w${i}` })) };

const sweep = (id: string, result: unknown): Run => ({
  id,
  kind: 'skill',
  args: [],
  status: 'done',
  startedAt: '2026-11-16T05:53:35.699Z',
  endedAt: '2026-11-16T05:55:00.000Z',
  sessionId: null,
  result,
  target: null,
  url: null,
  projectId: null,
  issueN: null,
  skillId: 'global:sweep',
});

describe('GET /api/runs/:id/result (#308)', () => {
  const setup = () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'run.updated', run: sweep('0449270b', plan) });
    store.publish({ kind: 'run.updated', run: sweep('empty', null) });
    const config = loadConfig(['--dev']);
    const app = createApp(config, { store });
    const get = (id: string, token: string | null = config.token) =>
      app.request(`http://127.0.0.1:4317${runResultPath(id)}`, {
        headers: token ? { [TOKEN_HEADER]: token } : {},
      });
    return { get };
  };

  it('answers with the whole result, as stored', async () => {
    const res = await setup().get('0449270b');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ id: '0449270b', result: plan } satisfies RunResultAnswer);
  });

  it('answers null for a run with no result, and 404 for no such run', async () => {
    const { get } = setup();
    expect(await (await get('empty')).json()).toEqual({ id: 'empty', result: null });
    expect((await get('nope')).status).toBe(404);
  });

  it('needs the token: a plan names every worktree and session', async () => {
    const { get } = setup();
    expect((await get('0449270b', null)).status).toBe(403);
    expect((await get('0449270b', 'wrong')).status).toBe(403);
  });
});
