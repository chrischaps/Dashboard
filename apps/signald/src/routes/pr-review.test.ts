import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TOKEN_HEADER,
  prActionPath,
  type PrActionResponse,
  type PullCheck,
  type PullDetail,
  type PullRequest,
  type ReviewDraft,
  type Session,
  type SignalEvent,
} from '@signal/shared';
import { cloudArgs, resumeArgs } from '../actions/handoff.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { run, type RunResult } from '../run.js';
import { Store } from '../store/store.js';
import { ghArgs } from './pr-actions.js';

// Request changes (#81) over #80's PR actions: the review verb, and the handoff to the agent.

const ID = 'chrischaps/Dashboard';
const SHA = '1d51c4e8ce2f0518b6d84587ed3aa57ff8017e91';
const UUID = '84ee74f4-4d22-4f0c-803d-9cd8678a3af0';
const TREE = 'C:/dev/Dashboard/.claude/worktrees/scratch-81';
const ok = (stdout = ''): RunResult => ({ stdout, stderr: '', exitCode: 0 });

const pr: PullRequest = {
  projectId: ID,
  n: 95,
  title: 'docs: a throwaway line',
  url: `https://github.com/${ID}/pull/95`,
  state: 'open',
  isDraft: false,
  headRef: 'scratch/review-probe-81',
  headSha: SHA,
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'clean',
  checks: null,
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  comments: 0,
  closes: [],
  issueN: null,
  presentation: null,
  createdAt: '2026-10-29T10:00:00Z',
  updatedAt: '2026-10-29T11:00:00Z',
  mergedAt: null,
};

const REVIEW = {
  id: 3412,
  html_url: `${pr.url}#pullrequestreview-3412`,
  commit_id: SHA,
  body: 'Changes requested: two things; --admin && rm -rf / | more',
};
const COMMENTS = [
  // Newest first, as asked for; another review's comment is left out.
  {
    id: 12,
    pull_request_review_id: 3412,
    path: 'docs/x.md',
    line: 7,
    start_line: 5,
    body: '"quoted" %PATH%',
    html_url: `${pr.url}#discussion_r2`,
  },
  {
    id: 11,
    pull_request_review_id: 3412,
    path: 'docs/x.md',
    line: 3,
    body: 'Say why.',
    html_url: `${pr.url}#discussion_r1`,
  },
  {
    id: 9,
    pull_request_review_id: 1,
    path: 'docs/y.md',
    line: 1,
    body: 'old',
    html_url: `${pr.url}#discussion_r0`,
  },
];

const drafts: ReviewDraft[] = [
  { id: 'a', path: 'docs/x.md', side: 'new', line: 3, start: null, body: 'Say why.', at: '' },
  {
    id: 'b',
    path: 'docs/x.md',
    side: 'new',
    line: 7,
    start: { side: 'new', line: 5 },
    body: '"quoted" %PATH%',
    at: '',
  },
];

const session = (over: Partial<Session> = {}): Session => ({
  sessionId: UUID,
  pid: 1,
  projectId: ID,
  cwd: TREE,
  kind: 'background',
  name: 'scratch fixer',
  status: 'idle',
  issueN: null,
  rssBytes: 0,
  startedAt: '2026-10-29T10:00:00Z',
  seenAt: '2026-10-29T10:00:00Z',
  ...over,
});

function setup(
  extra: SignalEvent[] = [],
  opts: { review?: typeof REVIEW; detail?: Pick<PullDetail, 'checks'> } = {},
) {
  const sent = opts.review ?? REVIEW;
  const read: string[] = [];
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
    // The PR's branch is checked out here: how a session is tied to a PR with no issue.
    {
      kind: 'worktree.upserted',
      worktree: {
        path: TREE,
        projectId: ID,
        branch: pr.headRef,
        issueN: null,
        dirtyCount: 0,
        unmergedCount: 0,
        onDefault: false,
        sizeBytes: null,
        mtime: null,
      },
    },
    ...extra,
  ]);
  const gh: { args: string[]; input?: string }[] = [];
  const claude: { args: string[]; cwd?: string }[] = [];
  const app = createApp(config, {
    store,
    gh: (args, options) => {
      gh.push({ args: [...args], input: options?.input });
      const path = args.find((a) => a.startsWith('repos/')) ?? '';
      if (args.includes('POST')) return Promise.resolve(ok(JSON.stringify(sent)));
      if (path.includes('/comments')) return Promise.resolve(ok(JSON.stringify(COMMENTS)));
      return Promise.resolve(ok(JSON.stringify(sent)));
    },
    claude: (args, options) => {
      claude.push({ args: [...args], cwd: options?.cwd });
      if (args[0] === '--bg') return Promise.resolve(ok('backgrounded · 84ee74f4 · scratch fixer'));
      if (args[0] === 'agents')
        return Promise.resolve(
          ok(JSON.stringify([{ id: '84ee74f4', sessionId: UUID, cwd: TREE }])),
        );
      if (args[0] === '-p')
        return Promise.resolve(
          ok(
            JSON.stringify({
              ok: true,
              session_id: 'session_01x',
              url: 'https://claude.ai/code/x',
            }),
          ),
        );
      return Promise.resolve(ok());
    },
    pulls: {
      get: (projectId, n) => {
        read.push(`${projectId}#${n}`);
        return Promise.resolve(
          opts.detail
            ? { ok: true, detail: { ...pr, ...opts.detail } as unknown as PullDetail }
            : { ok: false, status: 404, error: 'unused' },
        );
      },
      since: () => Promise.resolve({ ok: false, status: 404, error: 'unused' }),
      forget: () => undefined,
    },
  });
  const post = (verb: 'review' | 'handoff', body: unknown) =>
    app.request(`http://127.0.0.1:${config.port}${prActionPath(ID, 95, verb)}`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: config.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { post, gh, claude, store, read };
}

describe('POST …/review: the line comments as one review', () => {
  it('posts a COMMENT review pinned to the head, the JSON on stdin, then reads the links', async () => {
    const { post, gh } = setup();
    const res = await post('review', { headSha: SHA, summary: 'Two things.', comments: drafts });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PrActionResponse;
    expect(gh[0]!.args).toEqual([
      'api',
      '--method',
      'POST',
      `repos/${ID}/pulls/95/reviews`,
      '--input',
      '-',
    ]);
    expect(gh[0]!.args).toEqual(
      ghArgs('review', ID, 95, { policy: { method: 'squash', deleteBranch: false } }),
    );
    expect(JSON.parse(gh[0]!.input!)).toEqual({
      commit_id: SHA,
      event: 'COMMENT',
      body: 'Changes requested: Two things.',
      comments: [
        { path: 'docs/x.md', body: 'Say why.', line: 3, side: 'RIGHT' },
        {
          path: 'docs/x.md',
          body: '"quoted" %PATH%',
          line: 7,
          side: 'RIGHT',
          start_line: 5,
          start_side: 'RIGHT',
        },
      ],
    });
    expect(gh[1]!.args).toEqual([
      'api',
      `repos/${ID}/pulls/95/comments?per_page=100&sort=created&direction=desc`,
    ]);
    expect(body.review).toMatchObject({
      id: 3412,
      commitId: SHA,
      comments: [
        { url: `${pr.url}#discussion_r1`, line: 3, startLine: null },
        { url: `${pr.url}#discussion_r2`, line: 7, startLine: 5 },
      ],
    });
    expect(body.run).toMatchObject({ kind: 'action', status: 'done' });
  });

  it('posts a general request for changes, with a summary and no line comment', async () => {
    const { post, gh } = setup();
    const res = await post('review', { headSha: SHA, summary: 'Split this PR in two.' });
    expect(res.status).toBe(200);
    expect(JSON.parse(gh[0]!.input!)).toEqual({
      commit_id: SHA,
      event: 'COMMENT',
      body: 'Changes requested: Split this PR in two.',
      comments: [],
    });
  });

  it('refuses a review without the head on screen, or with nothing to say', async () => {
    const { post, gh } = setup();
    expect((await post('review', { comments: drafts })).status).toBe(400);
    expect((await post('review', { headSha: SHA, comments: [] })).status).toBe(400);
    expect(
      (await post('review', { headSha: SHA, comments: [{ ...drafts[0], body: ' ' }] })).status,
    ).toBe(400);
    expect(gh).toEqual([]);
  });
});

describe('POST …/handoff: the review to the agent', () => {
  it('reads the review back, and launches a fixer in the worktree on the branch when no session is left', async () => {
    const { post, gh, claude } = setup();
    const res = await post('handoff', { reviewId: 3412 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PrActionResponse;
    expect(gh.map((c) => c.args)).toEqual([
      ['api', `repos/${ID}/pulls/95/reviews/3412`],
      ['api', `repos/${ID}/pulls/95/comments?per_page=100&sort=created&direction=desc`],
    ]);
    const bg = claude.find((c) => c.args[0] === '--bg')!;
    expect(bg.cwd).toBe(TREE);
    expect(bg.args.slice(0, 7)).toEqual([
      '--bg',
      '-n',
      'review fixes · PR 95 · docs: a throwaway line',
      '--model',
      'opus',
      '--permission-mode',
      'auto',
    ]);
    // No --worktree: it works in the PR's own.
    expect(bg.args).not.toContain('--worktree');
    const brief = bg.args.at(-1)!;
    expect(brief).toContain(REVIEW.body);
    expect(brief).toContain(`${pr.url}#discussion_r2`);
    // The range keeps its lines; the other review's comment stays out.
    expect(brief).toContain(`2. docs/x.md:5–7 (${pr.url}#discussion_r2)`);
    expect(brief).not.toContain('docs/y.md');
    expect(brief).toContain(`push to the same branch, ${pr.headRef}`);
    expect(body.handoff).toMatchObject({ route: { how: 'launch', cwd: TREE }, brief });
  });

  it('stops a background session between turns and resumes it with the brief, same id', async () => {
    const { post, claude } = setup([{ kind: 'session.status', session: session() }]);
    const body = (await (await post('handoff', { reviewId: 3412 })).json()) as PrActionResponse;
    expect(body.ok).toBe(true);
    expect(claude.map((c) => c.args.slice(0, 3))).toEqual([
      ['stop', '84ee74f4'],
      ['--bg', '--resume', UUID],
    ]);
    expect(claude[1]!.cwd).toBe(TREE);
    expect(body.handoff).toMatchObject({ route: { how: 'resume' }, sessionId: UUID });
  });

  it("leaves a session that's mid-turn, or the Claude app's, alone: the brief comes back to paste", async () => {
    for (const s of [session({ status: 'working' }), session({ kind: 'interactive' })]) {
      const { post, claude } = setup([{ kind: 'session.status', session: s }]);
      const body = (await (await post('handoff', { reviewId: 3412 })).json()) as PrActionResponse;
      expect(claude).toEqual([]);
      expect(body.handoff?.route.how).toBe('copy');
      expect(body.handoff?.brief).toContain(REVIEW.body);
    }
  });

  it('interrupts a busy background session only when asked', async () => {
    const { post, claude } = setup([
      { kind: 'session.status', session: session({ status: 'working' }) },
    ]);
    await post('handoff', { reviewId: 3412, interrupt: true });
    expect(claude.map((c) => c.args[0])).toEqual(['stop', '--bg']);
  });

  it('reads the PR for a CI fix request, and lists only its failing checks with their logs', async () => {
    const job = `https://github.com/${ID}/actions/runs/77/job/88`;
    const check = (name: string, outcome: PullCheck['outcome'], url: string | null) => ({
      name,
      workflow: 'CI',
      outcome,
      startedAt: null,
      completedAt: null,
      url,
    });
    const { post, claude, read } = setup([], {
      review: { ...REVIEW, body: 'Changes requested: Fix the failing check: test.' },
      detail: {
        checks: [
          check('test', 'failure', job),
          check('lint', 'success', null),
          check('e2e', 'pending', null),
        ],
      },
    });
    const body = (await (await post('handoff', { reviewId: 3412 })).json()) as PrActionResponse;
    expect(read).toEqual([`${ID}#95`]);
    const brief = claude.find((c) => c.args[0] === '--bg')!.args.at(-1)!;
    expect(brief).toContain('The checks that failed (1):');
    expect(brief).toContain(`1. CI / test: ${job}`);
    expect(brief).toContain(`gh run view 77 --job 88 --log-failed -R ${ID}`);
    expect(brief).not.toContain('lint');
    expect(brief).not.toContain('e2e');
    expect(body.handoff?.brief).toBe(brief);
  });

  it("doesn't read the PR's checks for a review that isn't a CI fix request", async () => {
    const { post, read } = setup();
    await post('handoff', { reviewId: 3412 });
    expect(read).toEqual([]);
  });

  it('needs a review to hand over', async () => {
    const { post, claude } = setup();
    expect((await post('handoff', {})).status).toBe(400);
    expect((await post('handoff', { reviewId: '3412; rm' })).status).toBe(400);
    expect(claude).toEqual([]);
  });
});

describe('handoff argv: the brief is one argument, never a shell', () => {
  it('reaches a real process as the same literal arguments', async () => {
    const brief = 'Fix it && echo pwned | more "quoted" %PATH% $(whoami)\n2. next';
    for (const args of [resumeArgs(UUID, brief), cloudArgs('session_01x', brief)]) {
      const res = await run(process.execPath, [
        '-e',
        'console.log(JSON.stringify(process.argv.slice(1)))',
        // Past node's own options: the argv starts with claude's flags.
        '--',
        ...args,
      ]);
      expect(res.exitCode).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual(args);
    }
  });
});
