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
  type PullCheck,
  type PullDetail,
  type PullRequest,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { PullDetailResult } from '../collectors/github/pull.js';
import { run, type RunResult } from '../run.js';
import { Store } from '../store/store.js';
import { ghArgs, headArgs, headMovedIn, ruleRefusedIn } from './pr-actions.js';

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

const check = (name: string, outcome: PullCheck['outcome']): PullCheck => ({
  name,
  workflow: 'CI',
  outcome,
  startedAt: null,
  completedAt: null,
  url: null,
});

/** The PR as GitHub has it when Merge anyway reads it again (#235): a failing and a running check. */
const fresh = (over: Partial<PullDetail> = {}): PullDetail => ({
  projectId: ID,
  n: 90,
  title: pr.title,
  state: 'open',
  isDraft: false,
  body: '',
  author: 'chrischaps',
  url: pr.url,
  headRef: pr.headRef,
  headSha: SHA,
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'unstable',
  policy: DEFAULT_MERGE_POLICY,
  mergeHint: null,
  closes: [80],
  additions: 1,
  deletions: 0,
  files: [],
  filesTruncated: false,
  diffError: null,
  checks: [check('build', 'success'), check('lint', 'failure'), check('e2e', 'pending')],
  conversation: [],
  createdAt: pr.createdAt,
  updatedAt: pr.updatedAt,
  mergedAt: null,
  fetchedAt: pr.updatedAt,
  ...over,
});

function setup(
  answer: (args: string[]) => RunResult = () => ok(),
  policy: MergePolicy = DEFAULT_MERGE_POLICY,
  read: () => PullDetailResult = () => ({ ok: false, status: 404, error: 'unused' }),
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
  const reads: number[] = [];
  const app = createApp(config, {
    store,
    gh: (args, options) => {
      calls.push({ args: [...args], input: options?.input });
      return Promise.resolve(answer(args));
    },
    mergePolicy: () => policy,
    pulls: {
      get: () => {
        reads.push(forgotten.length);
        return Promise.resolve(read());
      },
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
  return { post, calls, forgotten, reads, store };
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

  describe('skipChecks: Merge anyway (#235)', () => {
    const MERGE = ['pr', 'merge', '90', '--repo', ID, '--squash', '--match-head-commit', SHA];
    const COMMENT = ['pr', 'comment', '90', '--repo', ID, '--body-file', '-'];
    const reading =
      (over: Partial<PullDetail> = {}) =>
      (): PullDetailResult => ({
        ok: true,
        detail: fresh(over),
      });
    const skip = { headSha: SHA, skipChecks: true };

    it('reads the PR afresh, merges pinned, then names what it skipped', async () => {
      const { post, calls, forgotten, reads, store } = setup(() => ok(), undefined, reading());
      const res = await post('merge', skip);
      expect(res.status).toBe(200);
      const body = (await res.json()) as PrActionResponse;
      // The read comes after the cache was dropped, so it can't be what the pane already saw.
      expect(reads).toEqual([1]);
      expect(forgotten.length).toBeGreaterThan(1);
      expect(calls).toEqual([
        { args: MERGE, input: undefined },
        { args: COMMENT, input: 'Merged with checks skipped: lint, e2e.' },
      ]);
      expect(body).toMatchObject({
        ok: true,
        noted: true,
        skippedChecks: ['lint', 'e2e'],
        message: 'Merged (squash). Checks skipped: lint, e2e.',
      });
      // The run keeps the names, which is what the Stream reads.
      expect(body.run.status).toBe('done');
      expect(body.run.result).toMatchObject({ skippedChecks: ['lint', 'e2e'] });
      expect(store.snapshot().stream[0]?.summary).toBe(
        'action #80 · checks skipped: lint, e2e · done',
      );
    });

    it('puts the approval note in the same comment, and never on the argv', async () => {
      const { post, calls } = setup(() => ok(), undefined, reading());
      const note = 'Known flake on main.\n--admin';
      await post('merge', { ...skip, body: note });
      expect(calls.map((c) => c.args)).toEqual([MERGE, COMMENT]);
      expect(calls[1]!.input).toBe(`${note}\n\nMerged with checks skipped: lint, e2e.`);
    });

    it.each([
      ['conflicts', { mergeable: 'conflicting' }, /Conflicts with main/],
      ['a dirty merge state', { mergeState: 'dirty' }, /Conflicts with main/],
      ['a draft', { isDraft: true }, /A draft/],
      ['a branch behind its base', { mergeState: 'behind' }, /Behind main/],
      ['an unworked-out merge', { mergeable: 'unknown' }, /still working out/],
      ['a merged PR', { state: 'merged' }, /Already merged/],
      ['a closed PR', { state: 'closed' }, /Closed without merging/],
    ] as [string, Partial<PullDetail>, RegExp][])(
      'refuses %s, posting and merging nothing',
      async (_what, over, says) => {
        const { post, calls } = setup(() => ok(), undefined, reading(over));
        const res = await post('merge', { ...skip, body: 'lgtm' });
        expect(res.status).toBe(409);
        const body = (await res.json()) as PrActionResponse;
        expect(body).toMatchObject({ ok: false, headMoved: false, noted: false });
        expect(body.message).toMatch(says);
        expect(body.message).toMatch(/Nothing was merged/);
        expect(body.skippedChecks).toBeUndefined();
        expect(body.run.status).toBe('failed');
        expect(calls).toEqual([]);
      },
    );

    it('refuses a rule block with green checks: nothing here to skip', async () => {
      const { post, calls } = setup(
        () => ok(),
        undefined,
        reading({ mergeState: 'blocked', checks: [check('build', 'success')] }),
      );
      const res = await post('merge', skip);
      expect(res.status).toBe(409);
      expect(((await res.json()) as PrActionResponse).message).toMatch(/GitHub blocks it/);
      expect(calls).toEqual([]);
    });

    it('refuses a head that moved since the pane, before gh is asked', async () => {
      const { post, calls } = setup(() => ok(), undefined, reading({ headSha: 'b'.repeat(40) }));
      const res = await post('merge', skip);
      expect(res.status).toBe(409);
      const body = (await res.json()) as PrActionResponse;
      expect(body).toMatchObject({ ok: false, headMoved: true });
      expect(body.message).toMatch(/pushed after this pane read the PR/);
      expect(calls).toEqual([]);
    });

    it("merges nothing when it can't read the PR again", async () => {
      const { post, calls } = setup(
        () => ok(),
        undefined,
        () => ({
          ok: false,
          status: 502,
          error: 'HTTP 502',
        }),
      );
      const res = await post('merge', skip);
      expect(res.status).toBe(502);
      expect(((await res.json()) as PrActionResponse).message).toMatch(/nothing was merged/);
      expect(calls).toEqual([]);
    });

    it('still needs the token and the head', async () => {
      const { post, calls, reads } = setup(() => ok(), undefined, reading());
      expect((await post('merge', skip, 90, 'wrong')).status).toBe(403);
      expect((await post('merge', { skipChecks: true })).status).toBe(400);
      expect((await post('merge', { headSha: SHA, skipChecks: 'yes' })).status).toBe(400);
      expect(calls).toEqual([]);
      expect(reads).toEqual([]);
    });

    it("shows GitHub's refusal, says what it would take, and leaves no comment", async () => {
      const refusal =
        'X Pull request #90 is not mergeable: the base branch policy prohibits the merge.';
      const { post, calls } = setup(
        (args) => (args[1] === 'merge' ? { stdout: '', stderr: refusal, exitCode: 1 } : ok()),
        undefined,
        reading({ mergeState: 'blocked' }),
      );
      const res = await post('merge', { ...skip, body: 'lgtm' });
      expect(res.status).toBe(502);
      const body = (await res.json()) as PrActionResponse;
      expect(body.message).toContain(refusal);
      expect(body.message).toMatch(/Nothing was merged/);
      expect(body.message).toMatch(/repo admin override/);
      expect(body).toMatchObject({ ok: false, headMoved: false, noted: false });
      expect(body.skippedChecks).toBeUndefined();
      // One call: "Merged with checks skipped" must never go up for a merge that didn't happen.
      expect(calls.map((c) => c.args)).toEqual([MERGE]);
      expect(MERGE).not.toContain('--admin');
    });

    it('names a head that moved at the last moment as that, not as a rule', async () => {
      const { post, calls } = setup(
        (args) => (args[1] === 'merge' ? MOVED : ok()),
        undefined,
        reading(),
      );
      const res = await post('merge', skip);
      expect(res.status).toBe(409);
      const body = (await res.json()) as PrActionResponse;
      expect(body.headMoved).toBe(true);
      expect(body.message).not.toMatch(/admin override/);
      expect(calls.map((c) => c.args)).toEqual([MERGE]);
    });

    it("stays merged, and says so, when the comment can't be posted", async () => {
      const { post } = setup(
        (args) => (args[1] === 'comment' ? { stdout: '', stderr: 'HTTP 502', exitCode: 1 } : ok()),
        undefined,
        reading(),
      );
      const res = await post('merge', skip);
      expect(res.status).toBe(200);
      const body = (await res.json()) as PrActionResponse;
      expect(body).toMatchObject({ ok: true, noted: false, skippedChecks: ['lint', 'e2e'] });
      expect(body.message).toMatch(/Merged \(squash\)/);
      expect(body.message).toMatch(/didn't post: HTTP 502/);
    });

    it('is an ordinary merge when the checks passed in the meantime', async () => {
      const { post, calls } = setup(
        (args) => (args[1] === 'view' ? ok(SHA) : ok()),
        undefined,
        reading({ mergeState: 'clean', checks: [check('lint', 'success')] }),
      );
      const res = await post('merge', { ...skip, body: 'lgtm' });
      expect(res.status).toBe(200);
      const body = (await res.json()) as PrActionResponse;
      expect(body.skippedChecks).toBeUndefined();
      expect(body.message).toBe('Merged (squash).');
      expect(calls.map((c) => c.input)).toEqual([undefined, 'lgtm', undefined]);
    });

    it("doesn't read the PR again for a merge that isn't skipping", async () => {
      const { post, reads } = setup(() => ok(), undefined, reading());
      await post('merge', { headSha: SHA, skipChecks: false });
      expect(reads).toEqual([]);
    });

    it("knows GitHub's words for a rule", () => {
      for (const said of [
        'Pull request #9 is not mergeable: the base branch policy prohibits the merge.',
        'GraphQL: Required status check "lint" is failing. (mergePullRequest)',
        'Repository rule violations found for refs/heads/main.',
        'At least 1 approving review is required by reviewers with write access.',
        'protected branch hook declined',
      ])
        expect(ruleRefusedIn(said)).toBe(true);
      expect(ruleRefusedIn('HTTP 502: bad gateway')).toBe(false);
      expect(ruleRefusedIn(MOVED.stderr)).toBe(false);
    });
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
