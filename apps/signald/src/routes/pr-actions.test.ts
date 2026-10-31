import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MERGE_POLICY,
  TOKEN_HEADER,
  prActionPath,
  type MergePolicy,
  type PrActionResponse,
  type PrVerb,
  type PullRequest,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { run, type RunResult } from '../run.js';
import { Store } from '../store/store.js';
import { ghArgs, headArgs, headMovedIn } from './pr-actions.js';

const ID = 'chrischaps/Dashboard';
const SHA = '1d51c4e8ce2f0518b6d84587ed3aa57ff8017e91';
const SESSION = '84ee74f4-4d22-4f0c-803d-9cd8678a3af0';
const ok = (stdout = ''): RunResult => ({ stdout, stderr: '', exitCode: 0 });
const MOVED: RunResult = {
  stdout: '',
  stderr: 'GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)',
  exitCode: 1,
};

const pr: PullRequest = {
  projectId: ID,
  n: 90,
  title: 'docs: a throwaway line',
  url: `https://github.com/${ID}/pull/90`,
  state: 'open',
  isDraft: false,
  headRef: 'claude/issue-80-af6fa2',
  headSha: SHA,
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'clean',
  checks: null,
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  comments: 0,
  closes: [80],
  issueN: 80,
  presentation: null,
  createdAt: '2026-10-29T10:00:00Z',
  updatedAt: '2026-10-29T11:00:00Z',
  mergedAt: null,
};

function setup(
  answer: (args: string[]) => RunResult = () => ok(),
  policy: MergePolicy = DEFAULT_MERGE_POLICY,
) {
  const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
  const config = loadConfig(['--dev'], { SIGNAL_HOME: home });
  const store = Store.open({ path: ':memory:' });
  store.publishAll([
    {
      kind: 'project.upserted',
      project: {
        id: ID,
        name: 'Signal',
        path: 'C:/dev/Dashboard',
        remote: `https://github.com/${ID}.git`,
        aliases: [],
        hidden: false,
        links: [],
      },
    },
    { kind: 'pr.opened', pr },
    {
      kind: 'issue.updated',
      issue: {
        projectId: ID,
        n: 80,
        title: 'Approve & merge',
        state: 'open',
        labels: [],
        updatedAt: '2026-10-29T10:00:00Z',
        claimedBy: null,
        claimedAt: null,
      },
    },
    { kind: 'claim.taken', projectId: ID, n: 80, by: 'MSI-1', at: '2026-10-29T10:00:00Z' },
    {
      kind: 'session.status',
      session: {
        sessionId: SESSION,
        pid: 1,
        projectId: ID,
        cwd: 'C:/dev/Dashboard/.claude/worktrees/issue-80-af6fa2',
        kind: 'interactive',
        name: '#80 Approve & merge',
        status: 'working',
        issueN: 80,
        rssBytes: 0,
        startedAt: '2026-10-29T10:00:00Z',
        seenAt: '2026-10-29T10:00:00Z',
      },
    },
  ]);
  const calls: { args: string[]; input?: string }[] = [];
  const forgotten: number[] = [];
  const app = createApp(config, {
    store,
    gh: (args, options) => {
      calls.push({ args: [...args], input: options?.input });
      return Promise.resolve(answer(args));
    },
    mergePolicy: () => policy,
    pulls: {
      get: () => Promise.resolve({ ok: false, status: 404, error: 'unused' }),
      since: () => Promise.resolve({ ok: false, status: 404, error: 'unused' }),
      forget: (_projectId, n) => void forgotten.push(n),
    },
  });
  const post = (verb: PrVerb, body?: unknown, n = 90, token = config.token, project = ID) =>
    app.request(`http://127.0.0.1:${config.port}${prActionPath(project, n, verb)}`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { post, calls, forgotten, store };
}

describe('ghArgs: one argument array per verb, never a shell', () => {
  const squash = DEFAULT_MERGE_POLICY;

  it('pins a merge to the head commit, squash by default, keeping the branch', () => {
    expect(ghArgs('merge', ID, 90, { policy: squash, headSha: SHA })).toEqual([
      'pr',
      'merge',
      '90',
      '--repo',
      ID,
      '--squash',
      '--match-head-commit',
      SHA,
    ]);
    expect(
      ghArgs('merge', ID, 90, { policy: { method: 'rebase', deleteBranch: true }, headSha: SHA }),
    ).toEqual([
      'pr',
      'merge',
      '90',
      '--repo',
      ID,
      '--rebase',
      '--match-head-commit',
      SHA,
      '--delete-branch',
    ]);
  });

  it('refuses a merge without a full commit to pin it to', () => {
    for (const headSha of [undefined, SHA.slice(0, 7), `${SHA} --admin`, 'HEAD'])
      expect(() => ghArgs('merge', ID, 90, { policy: squash, headSha })).toThrow();
  });

  it('keeps hostile comment text one literal value', () => {
    const hostile = '--admin && gh repo delete x | more';
    const args = ghArgs('close', ID, 90, { policy: squash, comment: hostile });
    expect(args).toEqual(['pr', 'close', '90', '--repo', ID, `--comment=${hostile}`]);
    // A comment's body never rides the argv at all: it goes in on stdin.
    expect(ghArgs('comment', ID, 90, { policy: squash })).toEqual([
      'pr',
      'comment',
      '90',
      '--repo',
      ID,
      '--body-file',
      '-',
    ]);
    expect(ghArgs('update', ID, 90, { policy: squash })).toEqual([
      'pr',
      'update-branch',
      '90',
      '--repo',
      ID,
    ]);
    expect(ghArgs('ready', ID, 90, { policy: squash })).toEqual([
      'pr',
      'ready',
      '90',
      '--repo',
      ID,
    ]);
  });

  it('reaches a real process as the same literal arguments', async () => {
    const hostile = '--admin && echo pwned | more "quoted" %PATH%';
    const args = ghArgs('close', ID, 90, { policy: squash, comment: hostile });
    const res = await run(process.execPath, [
      '-e',
      'console.log(JSON.stringify(process.argv.slice(1)))',
      ...args,
    ]);
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual(args);
  });

  it("knows GitHub's words for a head that moved", () => {
    expect(headMovedIn(MOVED.stderr)).toBe(true);
    expect(headMovedIn('Pull request is not mergeable: the base branch policy prohibits')).toBe(
      false,
    );
  });
});

describe('POST /api/pull/:owner/:repo/:n/:verb', () => {
  it('needs the token, and a project Signal polls', async () => {
    const { post, calls } = setup();
    expect((await post('merge', { headSha: SHA }, 90, 'wrong')).status).toBe(403);
    expect((await post('merge', { headSha: SHA }, 90, undefined, 'someone/else')).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('merges only with the head PR focus showed', async () => {
    const { post, calls } = setup();
    expect((await post('merge', {})).status).toBe(400);
    expect((await post('merge', { headSha: 'abc' })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it('squash-merges, pinned, and says the claim is still held and by which session', async () => {
    const { post, calls, forgotten } = setup();
    const res = await post('merge', { headSha: SHA });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PrActionResponse;
    expect(calls.map((c) => c.args)).toEqual([
      ['pr', 'merge', '90', '--repo', ID, '--squash', '--match-head-commit', SHA],
    ]);
    expect(body).toMatchObject({ verb: 'merge', ok: true, headMoved: false, noted: false });
    expect(body.claim).toEqual({
      n: 80,
      by: 'MSI-1',
      session: {
        sessionId: SESSION,
        name: '#80 Approve & merge',
        status: 'working',
        kind: 'interactive',
      },
    });
    expect(body.run).toMatchObject({ kind: 'action', status: 'done', projectId: ID, issueN: 80 });
    expect(forgotten).toEqual([90]);
  });

  it('checks the head, posts the approval note through stdin, then merges', async () => {
    const { post, calls } = setup((args) => (args[1] === 'view' ? ok(`${SHA}\n`) : ok()));
    const note = 'Approved in Signal: read the diff and the page.\n--admin';
    const res = await post('merge', { headSha: SHA, body: note });
    const body = (await res.json()) as PrActionResponse;
    expect(body.noted).toBe(true);
    expect(calls).toEqual([
      { args: headArgs(ID, 90), input: undefined },
      { args: ['pr', 'comment', '90', '--repo', ID, '--body-file', '-'], input: note },
      {
        args: ['pr', 'merge', '90', '--repo', ID, '--squash', '--match-head-commit', SHA],
        input: undefined,
      },
    ]);
  });

  it('posts no approval for a head that has moved since the pane read it', async () => {
    const moved = 'b'.repeat(40);
    const { post, calls } = setup((args) => (args[1] === 'view' ? ok(moved) : ok()));
    const res = await post('merge', { headSha: SHA, body: 'lgtm' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as PrActionResponse).noted).toBe(false);
    expect(calls.map((c) => c.args[1])).toEqual(['view']);
  });

  it("doesn't merge when the note couldn't be posted", async () => {
    const { post, calls } = setup((args) =>
      args[1] === 'comment'
        ? { stdout: '', stderr: 'HTTP 502', exitCode: 1 }
        : args[1] === 'view'
          ? ok(SHA)
          : ok(),
    );
    const res = await post('merge', { headSha: SHA, body: 'lgtm' });
    expect(res.status).toBe(502);
    expect(calls.map((c) => c.args[1])).toEqual(['view', 'comment']);
  });

  it('answers 409 when GitHub refuses because the head moved, and drops the cache', async () => {
    const { post, forgotten } = setup((args) => (args[1] === 'merge' ? MOVED : ok()));
    const res = await post('merge', { headSha: SHA });
    expect(res.status).toBe(409);
    const body = (await res.json()) as PrActionResponse;
    expect(body).toMatchObject({ ok: false, headMoved: true, claim: null });
    expect(body.message).toMatch(/pushed after this pane read the PR/);
    expect(body.run.status).toBe('failed');
    expect(forgotten).toEqual([90]);
  });

  it('follows the project policy', async () => {
    const { post, calls } = setup(() => ok(), { method: 'merge', deleteBranch: true });
    await post('merge', { headSha: SHA });
    expect(calls[0]!.args.slice(5)).toEqual([
      '--merge',
      '--match-head-commit',
      SHA,
      '--delete-branch',
    ]);
  });

  it('merges one PR another way than the project when asked (#204)', async () => {
    const { post, calls } = setup(() => ok(), DEFAULT_MERGE_POLICY);
    const res = await post('merge', { headSha: SHA, method: 'merge' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PrActionResponse;
    expect(calls.map((c) => c.args)).toEqual([
      ['pr', 'merge', '90', '--repo', ID, '--merge', '--match-head-commit', SHA],
    ]);
    expect(body.message).toBe('Merged (merge).');
    // The run records the method it merged with, not the project's.
    expect(body.run.args).toContain('--merge');
    expect(body.run.args).not.toContain('--squash');
  });

  it('keeps the project policy for everything but the method', async () => {
    const { post, calls } = setup(() => ok(), { method: 'squash', deleteBranch: true });
    await post('merge', { headSha: SHA, method: 'rebase' });
    expect(calls[0]!.args.slice(5)).toEqual([
      '--rebase',
      '--match-head-commit',
      SHA,
      '--delete-branch',
    ]);
  });

  it('refuses a method that is not one of the three', async () => {
    const { post, calls } = setup();
    for (const method of ['fast-forward', '--admin', 7, null]) {
      const res = await post('merge', { headSha: SHA, method });
      expect(res.status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it('updates, marks ready, closes with a comment, and comments', async () => {
    const { post, calls } = setup();
    expect((await post('update')).status).toBe(200);
    expect((await post('ready')).status).toBe(200);
    expect((await post('close', { comment: 'Superseded by #91.' })).status).toBe(200);
    expect((await post('comment', { body: '' })).status).toBe(400);
    expect((await post('comment', { body: 'Please split this.' })).status).toBe(200);
    expect(calls).toEqual([
      { args: ['pr', 'update-branch', '90', '--repo', ID], input: undefined },
      { args: ['pr', 'ready', '90', '--repo', ID], input: undefined },
      {
        args: ['pr', 'close', '90', '--repo', ID, '--comment=Superseded by #91.'],
        input: undefined,
      },
      {
        args: ['pr', 'comment', '90', '--repo', ID, '--body-file', '-'],
        input: 'Please split this.',
      },
    ]);
  });
});
