import { describe, expect, it } from 'vitest';
import {
  DECISION_MEMO_MARKER,
  emptySnapshot,
  type IssueDetail,
  type Snapshot,
} from '@signal/shared';
import { createApp } from '../../app.js';
import { loadConfig } from '../../config.js';
import type { RunResult } from '../../run.js';
import { issueDetails, issuePresentations } from './issue.js';

const T0 = new Date('2026-10-28T12:00:00Z');
const ID = 'chrischaps/TheCapitol';

function snapshot(updatedAt = '2026-10-28T11:55:22Z'): Snapshot {
  const s = emptySnapshot();
  s.projects[ID] = {
    id: ID,
    name: 'The Capitol',
    path: 'C:/dev/TheCapitol',
    remote: `https://github.com/${ID}.git`,
    aliases: [],
    hidden: false,
    links: [],
  };
  s.issues[`${ID}#557`] = {
    projectId: ID,
    n: 557,
    title: 'Grass caps the faucet',
    state: 'open',
    labels: ['needs-decision'],
    updatedAt,
    claimedBy: null,
    claimedAt: null,
  };
  return s;
}

const node = (updatedAt = '2026-10-28T11:55:22Z') => ({
  number: 557,
  title: 'Grass caps the faucet',
  state: 'OPEN',
  body: '**The limit.** Grass.',
  url: `https://github.com/${ID}/issues/557`,
  createdAt: '2026-10-28T11:55:22Z',
  updatedAt,
  author: { login: 'chrischaps' },
  viewerDidAuthor: true,
  comments: { totalCount: 2 },
  labels: { nodes: [{ name: 'economy' }, { name: 'needs-decision' }] },
});

const reply = (
  body: unknown,
  head = 'HTTP/2.0 200 OK\nX-Ratelimit-Remaining: 4000',
): RunResult => ({
  stdout: `${head}\n\n${JSON.stringify(body)}`,
  stderr: '',
  exitCode: 0,
});

function fakeGh(...replies: RunResult[]) {
  const calls: string[][] = [];
  return {
    calls,
    gh: async (args: string[]) => {
      calls.push(args);
      return replies[Math.min(calls.length - 1, replies.length - 1)]!;
    },
  };
}

describe('issuePresentations', () => {
  it('gathers pages from comments and closing PRs, once each, oldest first, not the body', () => {
    const page = (id: string) => `https://claude.ai/artifact/${id}`;
    const got = issuePresentations({
      ...node(),
      state: 'OPEN',
      body: `Mock-up: ${page('Mock')}`,
      comments: {
        totalCount: 1,
        nodes: [
          { body: `Landed. ${page('Page74')}`, url: 'c1', createdAt: '2026-10-29T02:00:00Z' },
        ],
      },
      closedByPullRequestsReferences: {
        nodes: [
          {
            number: 74,
            title: 'Buttons end in an ellipsis',
            body: `Closes #557

**Presentation (before/after):** ${page('Page74')}`,
            url: 'pr74',
            createdAt: '2026-10-29T01:00:00Z',
            comments: {
              nodes: [
                {
                  body: `For #12 only: ${page('Other')}`,
                  url: 'c2',
                  createdAt: '2026-10-29T03:00:00Z',
                },
              ],
            },
          },
        ],
      },
    });
    expect(got.map((p) => [p.url, p.label, p.sources.map((s) => s.name)])).toEqual([
      [page('Page74'), 'Presentation (before/after)', ['PR #74', 'a comment']],
    ]);
  });
});

describe('issueDetails', () => {
  it('fetches the body, comment count and author of one issue', async () => {
    const { gh, calls } = fakeGh(reply({ data: { repository: { issue: node() } } }));
    const got = await issueDetails({ snapshot: () => snapshot(), gh, now: () => T0 }).get(ID, 557);
    expect(got).toEqual({
      ok: true,
      detail: {
        projectId: ID,
        n: 557,
        title: 'Grass caps the faucet',
        state: 'open',
        body: '**The limit.** Grass.',
        labels: ['economy', 'needs-decision'],
        comments: 2,
        author: 'chrischaps',
        mine: true,
        url: `https://github.com/${ID}/issues/557`,
        createdAt: '2026-10-28T11:55:22Z',
        updatedAt: '2026-10-28T11:55:22Z',
        fetchedAt: T0.toISOString(),
        presentations: [],
        memo: null,
      },
    });
    expect(calls[0]).toContain('-F');
    expect(calls[0]).toContain('n=557');
    expect(calls[0]).toContain('owner=chrischaps');
  });

  it('carries the newest decision memo among the comments (#68), whole', async () => {
    const memo = (text: string, at: string) => ({
      body: `${DECISION_MEMO_MARKER}\n${text}`,
      url: `https://github.com/${ID}/issues/557#issuecomment-${at.slice(11, 13)}`,
      createdAt: at,
    });
    const issue = {
      ...node(),
      comments: {
        totalCount: 3,
        nodes: [
          memo('## Decision memo\nKeep grass.', '2026-10-28T12:00:00Z'),
          { body: 'Not convinced.', url: 'c', createdAt: '2026-10-28T13:00:00Z' },
          memo('## Decision memo\nRaise the cap.', '2026-10-28T14:00:00Z'),
        ],
      },
    };
    const { gh } = fakeGh(reply({ data: { repository: { issue } } }));
    const got = await issueDetails({ snapshot: () => snapshot(), gh, now: () => T0 }).get(ID, 557);
    expect(got.ok && got.detail.memo).toEqual({
      body: '## Decision memo\nRaise the cap.',
      url: `https://github.com/${ID}/issues/557#issuecomment-14`,
      createdAt: '2026-10-28T14:00:00Z',
      drafts: 2,
    });
  });

  it("carries an epic's sub-issue counts (#134), and nothing for an issue with none", async () => {
    const epic = { ...node(), subIssuesSummary: { total: 7, completed: 7 } };
    const { gh } = fakeGh(reply({ data: { repository: { issue: epic } } }));
    const got = await issueDetails({ snapshot: () => snapshot(), gh, now: () => T0 }).get(ID, 557);
    expect(got.ok && got.detail.subIssues).toEqual({ total: 7, completed: 7 });

    const plain = { ...node(), subIssuesSummary: { total: 0, completed: 0 } };
    const again = fakeGh(reply({ data: { repository: { issue: plain } } }));
    const none = await issueDetails({
      snapshot: () => snapshot(),
      gh: again.gh,
      now: () => T0,
    }).get(ID, 557);
    expect(none.ok && 'subIssues' in none.detail).toBe(false);
  });

  it('reuses its answer until the snapshot says the issue changed', async () => {
    let state = snapshot();
    const { gh, calls } = fakeGh(
      reply({ data: { repository: { issue: node() } } }),
      reply({ data: { repository: { issue: node('2026-10-28T13:00:00Z') } } }),
    );
    const issues = issueDetails({ snapshot: () => state, gh, now: () => T0 });
    await issues.get(ID, 557);
    await issues.get(ID, 557);
    expect(calls).toHaveLength(1);

    state = snapshot('2026-10-28T13:00:00Z'); // a comment landed
    const again = await issues.get(ID, 557);
    expect(calls).toHaveLength(2);
    expect(again.ok && again.detail.updatedAt).toBe('2026-10-28T13:00:00Z');
  });

  it('shares one request between two focuses at once', async () => {
    const { gh, calls } = fakeGh(reply({ data: { repository: { issue: node() } } }));
    const issues = issueDetails({ snapshot: () => snapshot(), gh, now: () => T0 });
    await Promise.all([issues.get(ID, 557), issues.get(ID, 557)]);
    expect(calls).toHaveLength(1);
  });

  it('only asks about repos Signal polls', async () => {
    const { gh, calls } = fakeGh(reply({}));
    const got = await issueDetails({ snapshot: () => snapshot(), gh }).get('someone/else', 1);
    expect(got).toMatchObject({ ok: false, status: 404 });
    expect(calls).toHaveLength(0);
  });

  it('tells a missing issue from a rate limit', async () => {
    const missing = fakeGh(
      reply({
        data: { repository: { issue: null } },
        errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to an Issue' }],
      }),
    );
    expect(await issueDetails({ snapshot: () => snapshot(), gh: missing.gh }).get(ID, 9)).toEqual({
      ok: false,
      status: 404,
      error: 'Could not resolve to an Issue',
    });

    const limited = fakeGh(
      reply({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }),
    );
    const got = await issueDetails({
      snapshot: () => snapshot(),
      gh: limited.gh,
      now: () => T0,
    }).get(ID, 557);
    expect(got).toMatchObject({ ok: false, status: 503 });
  });
});

describe('GET /api/issue/:owner/:repo/:n', () => {
  const config = loadConfig(['--dev']);
  const detail = { n: 557, body: 'hi' } as IssueDetail;
  const at = (path: string) => `http://127.0.0.1:${config.port}${path}`;
  const app = createApp(config, {
    issues: {
      get: async (projectId, n) =>
        projectId === ID && n === 557
          ? { ok: true, detail }
          : { ok: false, status: 404, error: 'not found' },
    },
  });

  it('needs the token', async () => {
    expect((await app.request(at(`/api/issue/${ID}/557`))).status).toBe(403);
  });

  it('answers with the issue, or why not', async () => {
    const headers = { 'x-signal-token': config.token };
    const res = await app.request(at(`/api/issue/${ID}/557`), { headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(detail);
    expect((await app.request(at(`/api/issue/${ID}/558`), { headers })).status).toBe(404);
    expect((await app.request(at(`/api/issue/${ID}/abc`), { headers })).status).not.toBe(200);
  });
});
