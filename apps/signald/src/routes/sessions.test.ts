import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TOKEN_HEADER,
  sessionActionPath,
  type Session,
  type SessionActionResponse,
  type SessionVerb,
} from '@signal/shared';
import type { Claude } from '../actions/claude.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { RunResult } from '../run.js';
import { Store } from '../store/store.js';
import { claudeArgs, openers, outcome, terminalTitle } from './sessions.js';

const BG = '84ee74f4-4d22-4f0c-803d-9cd8678a3af0';
const DESK = '924f6ad7-1111-4222-8333-944455556666';

const session = (over: Partial<Session> & Pick<Session, 'sessionId' | 'kind'>): Session => ({
  pid: 41664,
  projectId: 'chrischaps/dashboard',
  cwd: 'C:\\dev\\Dashboard\\.claude\\worktrees\\probe',
  name: '#23 probe',
  status: 'idle',
  issueN: 23,
  rssBytes: 0,
  startedAt: '2026-10-28T12:00:00.000Z',
  seenAt: '2026-10-28T12:00:00.000Z',
  ...over,
});

const ok = (stdout = ''): RunResult => ({ stdout, stderr: '', exitCode: 0 });

function setup(answers: Record<string, RunResult> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
  const config = loadConfig(['--dev'], { SIGNAL_HOME: home });
  const store = Store.open({ path: ':memory:' });
  store.publish({
    kind: 'session.status',
    session: session({ sessionId: BG, kind: 'background' }),
  });
  store.publish({
    kind: 'session.status',
    session: session({ sessionId: DESK, kind: 'interactive', name: 'Signal (desktop)' }),
  });
  const calls: string[][] = [];
  const claude: Claude = (args) => {
    calls.push([...args]);
    return Promise.resolve(answers[args[0]!] ?? ok());
  };
  const app = createApp(config, { store, claude });
  const post = (id: string, verb: SessionVerb, body?: unknown, token = config.token) =>
    app.request(`http://127.0.0.1:${config.port}${sessionActionPath(id, verb)}`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const done = () => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  };
  return { store, calls, post, done };
}

afterEach(() => vi.restoreAllMocks());

describe('POST /api/sessions/:id/*', () => {
  it('needs the token for every verb', async () => {
    const t = setup();
    for (const verb of ['attach', 'desktop', 'stop', 'remove'] as const)
      expect((await t.post(BG, verb, undefined, 'wrong')).status).toBe(403);
    expect(t.calls).toEqual([]);
    t.done();
  });

  it('stops by the 8-hex id and records an action run', async () => {
    const t = setup({ stop: ok('stopped 84ee74f4\n  worktree retained at C:\\wt\\probe') });
    const res = await t.post(BG, 'stop');
    expect(res.status).toBe(200);
    const body = (await res.json()) as SessionActionResponse;
    expect(t.calls).toEqual([['stop', '84ee74f4']]);
    expect(body).toMatchObject({ ok: true, verb: 'stop', worktree: 'C:\\wt\\probe' });
    expect(body.run).toMatchObject({
      kind: 'action',
      status: 'done',
      args: ['stop', '84ee74f4'],
      sessionId: BG,
      projectId: 'chrischaps/dashboard',
      issueN: 23,
    });
    expect(t.store.snapshot().runs[body.run.id]?.status).toBe('done');
    t.done();
  });

  it('refuses interactive sessions, unknown ones and ids that are not uuids', async () => {
    const t = setup();
    const desk = await t.post(DESK, 'stop');
    expect(desk.status).toBe(409);
    expect(((await desk.json()) as { error: string }).error).toMatch(/Claude app/);
    expect((await t.post('00000000-0000-4000-8000-000000000000', 'stop')).status).toBe(404);
    expect((await t.post('84ee74f4 && calc', 'remove')).status).toBe(400);
    expect(t.calls).toEqual([]);
    t.done();
  });

  it('attaches in a Windows Terminal tab, never as a background child', async () => {
    const t = setup();
    const terminal = vi.spyOn(openers, 'terminal').mockResolvedValue(ok());
    const body = (await (await t.post(BG, 'attach')).json()) as SessionActionResponse;
    expect(terminal).toHaveBeenCalledWith('#23 probe', '84ee74f4');
    expect(t.calls).toEqual([]);
    expect(body.run.args).toEqual(['attach', '84ee74f4']);
    t.done();
  });

  it('opens in desktop: stop first, then the deep link; no link if stop fails', async () => {
    const t = setup();
    const desktop = vi.spyOn(openers, 'desktop').mockResolvedValue(ok());
    expect((await t.post(BG, 'desktop')).status).toBe(200);
    expect(t.calls).toEqual([['stop', '84ee74f4']]);
    expect(desktop).toHaveBeenCalledWith(BG);

    const f = setup({ stop: { stdout: '', stderr: 'no such session', exitCode: 1 } });
    desktop.mockClear();
    const res = await f.post(BG, 'desktop');
    expect(res.status).toBe(502);
    expect(((await res.json()) as SessionActionResponse).message).toBe('no such session');
    expect(desktop).not.toHaveBeenCalled();
    t.done();
    f.done();
  });

  it('reports a kept rm, and passes back only the discard value claude printed', async () => {
    const kept =
      'kept 84ee74f4 — its worktree is still at "C:\\wt\\probe-c"\n' +
      '1 unpushed commit on "worktree-probe-c": bc480e0 probe\n' +
      'or discard: claude rm 84ee74f4 --discard-unpushed bc480e0aa@8e036fa6-aaaa\n';
    const t = setup({ rm: { stdout: kept, stderr: '', exitCode: 1 } });
    const first = (await (await t.post(BG, 'remove')).json()) as SessionActionResponse;
    expect(first).toMatchObject({
      ok: false,
      kept: true,
      discard: 'bc480e0aa@8e036fa6-aaaa',
      worktree: 'C:\\wt\\probe-c',
    });
    expect(first.run.status).toBe('failed');

    expect((await t.post(BG, 'remove', { discard: 'deadbeef@x' })).status).toBe(400);
    await t.post(BG, 'remove', { discard: 'bc480e0aa@8e036fa6-aaaa' });
    expect(t.calls.at(-1)).toEqual([
      'rm',
      '84ee74f4',
      '--discard-unpushed',
      'bc480e0aa@8e036fa6-aaaa',
    ]);
    t.done();
  });
});

describe('the pieces', () => {
  it('maps verbs to claude argv', () => {
    expect(claudeArgs('remove', 'abcd1234')).toEqual(['rm', 'abcd1234']);
    expect(claudeArgs('desktop', 'abcd1234')).toEqual(['stop', 'abcd1234']);
  });

  it("keeps Windows Terminal's `;` out of the tab title", () => {
    expect(terminalTitle({ name: 'x; new-tab cmd /c calc', sessionId: BG })).toBe(
      'x new-tab cmd /c calc',
    );
    expect(terminalTitle({ name: '', sessionId: BG })).toBe('84ee74f4');
  });

  it('reads a removed worktree', () => {
    // As Claude Code 2.1.312 printed it for a real --worktree probe: curly quotes.
    const r = outcome('remove', ok('removed 3e0fc856\n  worktree: “C:\\wt\\s23-probe”'), 5);
    expect(r).toMatchObject({ ok: true, kept: false, worktree: 'C:\\wt\\s23-probe', ms: 5 });
    expect(outcome('remove', ok('removed x\n  worktree: "C:\\wt\\b"'), 1).worktree).toBe(
      'C:\\wt\\b',
    );
  });
});
