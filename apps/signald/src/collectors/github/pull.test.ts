import { describe, expect, it } from 'vitest';
import { emptySnapshot, pullKey, type PullDetail, type Snapshot } from '@signal/shared';
import { createApp } from '../../app.js';
import { loadConfig } from '../../config.js';
import type { RunResult } from '../../run.js';
import { PULL_QUERY, pullDetails } from './pull.js';

const T0 = new Date('2026-10-29T12:00:00Z');
const ID = 'chrischaps/Dashboard';
const SHA = '1d51c4e8ce2f0518b6d84587ed3aa57ff8017e91';
const PUSHED = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function snapshot(
  over: { headSha?: string; updatedAt?: string; checks?: 'success' } = {},
): Snapshot {
  const s = emptySnapshot();
  s.projects[ID] = {
    id: ID,
    name: 'Dashboard',
    path: 'C:/dev/Dashboard',
    remote: `https://github.com/${ID}.git`,
    aliases: [],
    hidden: false,
    links: [],
  };
  s.pulls[pullKey(ID, 82)] = {
    projectId: ID,
    n: 82,
    title: 'PR collector',
    url: `https://github.com/${ID}/pull/82`,
    state: 'open',
    isDraft: false,
    headRef: 'claude/issue-77-6d7c41',
    headSha: over.headSha ?? SHA,
    baseRef: 'main',
    mergeable: 'mergeable',
    mergeState: 'clean',
    checks: over.checks ?? null,
    additions: 10,
    deletions: 1,
    changedFiles: 3,
    comments: 1,
    closes: [77],
    issueN: 77,
    presentation: null,
    createdAt: '2026-10-29T10:00:00Z',
    updatedAt: over.updatedAt ?? '2026-10-29T11:00:00Z',
    mergedAt: null,
  };
  return s;
}

const node = (headRefOid = SHA) => ({
  number: 82,
  title: 'PR collector',
  state: 'OPEN',
  body: 'Closes #77',
  url: `https://github.com/${ID}/pull/82`,
  isDraft: false,
  createdAt: '2026-10-29T10:00:00Z',
  updatedAt: '2026-10-29T11:00:00Z',
  mergedAt: null,
  headRefName: 'claude/issue-77-6d7c41',
  headRefOid,
  baseRefName: 'main',
  additions: 10,
  deletions: 1,
  author: { login: 'chrischaps' },
  closingIssuesReferences: {
    nodes: [
      { number: 77, repository: { nameWithOwner: 'chrischaps/Dashboard' } },
      { number: 5, repository: { nameWithOwner: 'someone/else' } },
    ],
  },
  files: {
    totalCount: 3,
    nodes: [
      { path: 'pnpm-lock.yaml', additions: 4, deletions: 0, changeType: 'MODIFIED' },
      { path: 'src/a.ts', additions: 2, deletions: 1, changeType: 'MODIFIED' },
      { path: 'logo.png', additions: 0, deletions: 0, changeType: 'ADDED' },
    ],
  },
  commits: {
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            contexts: {
              nodes: [
                {
                  __typename: 'CheckRun',
                  name: 'check',
                  status: 'COMPLETED',
                  conclusion: 'SUCCESS',
                  startedAt: '2026-10-29T10:01:00Z',
                  completedAt: '2026-10-29T10:03:00Z',
                  detailsUrl: 'https://github.com/x/actions/runs/1/job/2',
                  checkSuite: { workflowRun: { workflow: { name: 'CI' } } },
                },
                {
                  __typename: 'CheckRun',
                  name: 'e2e',
                  status: 'COMPLETED',
                  conclusion: 'TIMED_OUT',
                  startedAt: null,
                  completedAt: null,
                  detailsUrl: null,
                  checkSuite: null,
                },
                {
                  __typename: 'StatusContext',
                  context: 'deploy',
                  state: 'PENDING',
                  targetUrl: null,
                  createdAt: '2026-10-29T10:00:00Z',
                },
              ],
            },
          },
        },
      },
    ],
  },
  comments: {
    nodes: [
      {
        author: { login: 'chrischaps' },
        body: 'later',
        createdAt: '2026-10-29T11:30:00Z',
        url: 'c1',
      },
    ],
  },
  reviews: {
    nodes: [
      {
        author: { login: 'chrischaps' },
        state: 'COMMENTED',
        body: '',
        submittedAt: '2026-10-29T11:00:00Z',
        url: 'r1',
        comments: {
          nodes: [
            {
              author: { login: 'chrischaps' },
              path: 'src/a.ts',
              line: 2,
              originalLine: 2,
              body: 'why?',
              createdAt: '2026-10-29T11:00:00Z',
              url: 'l1',
            },
          ],
        },
      },
    ],
  },
});

const DIFF = [
  'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml',
  'index 1..2 100644',
  '--- a/pnpm-lock.yaml',
  '+++ b/pnpm-lock.yaml',
  '@@ -1,1 +1,5 @@',
  ' lockfileVersion: 9',
  '+a',
  '+b',
  '+c',
  '+d',
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1..2 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,3 @@',
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 3;',
  '+const c = 4;',
  'diff --git a/logo.png b/logo.png',
  'new file mode 100644',
  'Binary files /dev/null and b/logo.png differ',
  '',
].join('\n');

const graphql = (body: unknown): RunResult => ({
  stdout: `HTTP/2.0 200 OK\nX-Ratelimit-Remaining: 4000\n\n${JSON.stringify(body)}`,
  stderr: '',
  exitCode: 0,
});

/** A fake `gh`: GraphQL answers in turn from `replies`; the diff call gets `diff`. */
function fakeGh(replies: RunResult[], diff: RunResult = { stdout: DIFF, stderr: '', exitCode: 0 }) {
  const calls: string[][] = [];
  let g = 0;
  return {
    calls,
    diffCalls: () => calls.filter((c) => c.includes('-H')),
    gh: async (args: string[]) => {
      calls.push(args);
      if (args[1] === 'graphql') return replies[Math.min(g++, replies.length - 1)]!;
      return diff;
    },
  };
}

describe('pullDetails', () => {
  it('fetches the body, checks, files with their hunks, and the conversation', async () => {
    const { gh, calls } = fakeGh([graphql({ data: { repository: { pullRequest: node() } } })]);
    const got = await pullDetails({ snapshot: () => snapshot(), gh, now: () => T0 }).get(ID, 82);
    expect(got.ok).toBe(true);
    const d = (got as { detail: PullDetail }).detail;
    expect(d.headSha).toBe(SHA);
    expect(d.closes).toEqual([77]);
    expect(d.files.map((f) => [f.path, f.collapse])).toEqual([
      ['pnpm-lock.yaml', 'lockfile'],
      ['src/a.ts', null],
      ['logo.png', 'binary'],
    ]);
    expect(d.files[1]!.patch).toBe(
      '@@ -1,2 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;',
    );
    expect(d.checks.map((c) => [c.name, c.workflow, c.outcome])).toEqual([
      ['check', 'CI', 'success'],
      ['e2e', null, 'failure'],
      ['deploy', null, 'pending'],
    ]);
    // A review with nothing to say is left out; its line comment stays. Newest last.
    expect(d.conversation.map((c) => [c.kind, c.body, c.path ?? null])).toEqual([
      ['line', 'why?', 'src/a.ts'],
      ['comment', 'later', null],
    ]);
    // The diff of an open PR is pinned to its head commit, and no shell is involved.
    expect(calls).toContainEqual([
      'api',
      '-H',
      'Accept: application/vnd.github.diff',
      `repos/${ID}/compare/main...${SHA}`,
    ]);
  });

  it('forgetting a PR reads GitHub anew, past the cache and any request already out', async () => {
    const reply = graphql({ data: { repository: { pullRequest: node() } } });
    const { gh, calls } = fakeGh([reply, reply, reply]);
    const details = pullDetails({ snapshot: () => snapshot(), gh, now: () => T0 });
    const asked = () => calls.filter((c) => c.includes('graphql')).length;
    await details.get(ID, 82);
    await details.get(ID, 82);
    expect(asked()).toBe(1);

    details.forget(ID, 82);
    const first = details.get(ID, 82);
    // Merge anyway (#235) must not act on an answer that left before it asked.
    details.forget(ID, 82);
    const second = details.get(ID, 82);
    await Promise.all([first, second]);
    expect(asked()).toBe(3);
  });

  it('reads the commits for a git subtree sync, in the same query (#204)', async () => {
    expect(PULL_QUERY).toContain('history: commits(last: 100) { nodes { commit { message } } }');
    const sync = {
      ...node(),
      history: {
        nodes: [
          {
            commit: {
              message:
                "Squashed 'engine/' changes from 3f1a2b4..9c8d7e6\n\ngit-subtree-dir: engine\ngit-subtree-split: 9c8d7e6a1b2c3d4e5f60718293a4b5c6d7e8f901",
            },
          },
          { commit: { message: "Merge commit '9c8d7e6' into engine-sync" } },
        ],
      },
    };
    const { gh } = fakeGh([graphql({ data: { repository: { pullRequest: sync } } })]);
    const got = await pullDetails({ snapshot: () => snapshot(), gh, now: () => T0 }).get(ID, 82);
    expect((got as { detail: PullDetail }).detail.mergeHint).toMatchObject({
      method: 'merge',
      source: 'subtree',
      dirs: ['engine'],
    });

    // An ordinary PR, and one whose answer has no history at all, merge the project's way.
    const plain = fakeGh([graphql({ data: { repository: { pullRequest: node() } } })]);
    const got2 = await pullDetails({ snapshot: () => snapshot(), gh: plain.gh, now: () => T0 }).get(
      ID,
      82,
    );
    expect((got2 as { detail: PullDetail }).detail.mergeHint).toBeNull();
  });

  it('keeps a diff by head commit, and fetches a new one when a push moves the head', async () => {
    let state = snapshot();
    const { gh, diffCalls } = fakeGh([
      graphql({ data: { repository: { pullRequest: node() } } }),
      graphql({ data: { repository: { pullRequest: node() } } }),
      graphql({ data: { repository: { pullRequest: node(PUSHED) } } }),
    ]);
    const pulls = pullDetails({ snapshot: () => state, gh, now: () => T0 });
    await pulls.get(ID, 82);
    await pulls.get(ID, 82); // cached outright
    expect(diffCalls()).toHaveLength(1);

    state = snapshot({ checks: 'success' }); // CI finished: re-ask GitHub, but keep the diff
    await pulls.get(ID, 82);
    expect(diffCalls()).toHaveLength(1);

    state = snapshot({ headSha: PUSHED, updatedAt: '2026-10-29T12:00:00Z' });
    const pushed = await pulls.get(ID, 82);
    expect(diffCalls()).toHaveLength(2);
    expect(diffCalls()[1]!.at(-1)).toBe(`repos/${ID}/compare/main...${PUSHED}`);
    expect(pushed.ok && pushed.detail.headSha).toBe(PUSHED);
  });

  it('fetches the diff again when GitHub says the head moved since the snapshot', async () => {
    const { gh, diffCalls } = fakeGh([
      graphql({ data: { repository: { pullRequest: node(PUSHED) } } }),
    ]);
    const got = await pullDetails({ snapshot: () => snapshot(), gh, now: () => T0 }).get(ID, 82);
    expect(diffCalls().map((c) => c.at(-1))).toEqual([
      `repos/${ID}/compare/main...${SHA}`,
      `repos/${ID}/compare/main...${PUSHED}`,
    ]);
    expect(got.ok && got.detail.headSha).toBe(PUSHED);
  });

  it("still answers when GitHub won't send the diff, and says why", async () => {
    const { gh } = fakeGh([graphql({ data: { repository: { pullRequest: node() } } })], {
      stdout: '',
      stderr: 'gh: Sorry, the diff exceeded the maximum number of lines (20000) (HTTP 406)\n',
      exitCode: 1,
    });
    const got = await pullDetails({ snapshot: () => snapshot(), gh, now: () => T0 }).get(ID, 82);
    expect(got.ok && got.detail.diffError).toMatch(/exceeded the maximum number of lines/);
    expect(got.ok && got.detail.files.map((f) => f.collapse)).toEqual(['lockfile', null, null]);
  });

  it('only asks about repos Signal polls, and tells a missing PR from a rate limit', async () => {
    const none = fakeGh([graphql({})]);
    expect(
      await pullDetails({ snapshot: () => snapshot(), gh: none.gh }).get('someone/else', 1),
    ).toMatchObject({ ok: false, status: 404 });
    expect(none.calls).toHaveLength(0);

    const missing = fakeGh([
      graphql({
        data: { repository: { pullRequest: null } },
        errors: [{ type: 'NOT_FOUND', message: 'Could not resolve' }],
      }),
    ]);
    expect(await pullDetails({ snapshot: () => snapshot(), gh: missing.gh }).get(ID, 9)).toEqual({
      ok: false,
      status: 404,
      error: 'Could not resolve',
    });

    const limited = fakeGh([
      graphql({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }),
    ]);
    expect(
      await pullDetails({ snapshot: () => snapshot(), gh: limited.gh, now: () => T0 }).get(ID, 82),
    ).toMatchObject({ ok: false, status: 503 });
  });
});

describe('GET /api/pull/:owner/:repo/:n', () => {
  const config = loadConfig(['--dev']);
  const detail = { n: 82, body: 'hi' } as PullDetail;
  const at = (path: string) => `http://127.0.0.1:${config.port}${path}`;
  const app = createApp(config, {
    pulls: {
      forget: () => undefined,
      since: async () => ({ ok: false, status: 404, error: 'unused' }),
      get: async (projectId, n) =>
        projectId === ID && n === 82
          ? { ok: true, detail }
          : { ok: false, status: 404, error: 'not found' },
    },
  });

  it('needs the token', async () => {
    expect((await app.request(at(`/api/pull/${ID}/82`))).status).toBe(403);
  });

  it('answers with the PR, or why not', async () => {
    const headers = { 'x-signal-token': config.token };
    const res = await app.request(at(`/api/pull/${ID}/82`), { headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(detail);
    expect((await app.request(at(`/api/pull/${ID}/83`), { headers })).status).toBe(404);
  });
});
