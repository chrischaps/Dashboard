import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  TOKEN_HEADER,
  emptySnapshot,
  epicGraph,
  issueKey,
  partlyRead,
  prActionPath,
  pullKey,
  reduce,
  type Project,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { RunResult } from '../run.js';
import { Store } from '../store/store.js';
import { contextFor } from './collector.js';
import { githubCollector, githubPoller, githubProjects, type GithubOptions } from './github.js';
import { probe } from './github/probe.js';
import { parseGhOutput, rateLimitWait } from './github/response.js';
import { BUILT_IN_CONFIG } from '../registry/config.js';
import { toCiRuns } from './github/query.js';
import { githubNudger, watchSettling } from './github/nudge.js';
import { gitCollector } from './git.js';
import { run } from '../run.js';

const T0 = Date.parse('2026-10-28T12:00:00Z');
const RESET = Math.floor(T0 / 1000) + 30 * 60; // half an hour after T0, in epoch seconds

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id.split('/').pop()!,
  path: `C:/dev/${id}`,
  remote: `https://github.com/${id}.git`,
  aliases: [],
  hidden: false,
  links: [],
  ...extra,
});

const issueNode = (n: number, updatedAt = '2026-10-20T00:00:00Z', labels: string[] = []) => ({
  number: n,
  title: `Issue ${n}`,
  updatedAt,
  labels: { nodes: labels.map((name) => ({ name })) },
});

interface RepoFixture {
  open: ReturnType<typeof issueNode>[];
  closed?: (ReturnType<typeof issueNode> & { closedAt: string })[];
  suites?: { status: string; conclusion: string | null; createdAt: string; id: number }[];
  /** `defaultBranchRef.name` (#200); left out, the answer names no default branch. */
  defaultBranch?: string;
}

function body(repo: RepoFixture) {
  return {
    data: {
      rateLimit: { cost: 1, remaining: 4000, resetAt: new Date(RESET * 1000).toISOString() },
      repository: {
        open: {
          totalCount: repo.open.length,
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: repo.open,
        },
        closed: { nodes: repo.closed ?? [] },
        defaultBranchRef: {
          ...(repo.defaultBranch ? { name: repo.defaultBranch } : {}),
          target: {
            history: {
              nodes: [
                {
                  oid: 'abc123',
                  checkSuites: {
                    nodes: (repo.suites ?? []).map((s) => ({
                      status: s.status,
                      conclusion: s.conclusion,
                      createdAt: s.createdAt,
                      updatedAt: s.createdAt,
                      workflowRun: {
                        databaseId: s.id,
                        runNumber: s.id,
                        url: `https://github.com/x/actions/runs/${s.id}`,
                        workflow: { name: 'CI' },
                      },
                    })),
                  },
                },
              ],
            },
          },
        },
      },
    },
  };
}

/** What `gh api -i` prints. */
function http(status: number, headers: Record<string, string | number>, json: unknown): string {
  const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`);
  return [`HTTP/2.0 ${status} X`, ...lines, '', JSON.stringify(json)].join('\r\n');
}

const ok = (repo: RepoFixture, remaining = 4000): RunResult => ({
  stdout: http(200, { 'X-Ratelimit-Remaining': remaining, 'X-Ratelimit-Reset': RESET }, body(repo)),
  stderr: '',
  exitCode: 0,
});

/**
 * A good answer from an active repo, with `remaining` points left before RESET and a poll that
 * cost `cost` (#179).
 */
function paced(
  remaining: number,
  opts: { cost?: number; limit?: number; reset?: number; quiet?: boolean } = {},
): RunResult {
  // A quiet repo's only issue was last touched a week ago, so its interval doubles (#265).
  const json = body({ open: [issueNode(1, opts.quiet ? undefined : '2026-10-28T11:50:00Z')] });
  json.data.rateLimit.cost = opts.cost ?? 1;
  const headers: Record<string, number> = {
    'X-Ratelimit-Remaining': remaining,
    'X-Ratelimit-Reset': opts.reset ?? RESET,
  };
  if (opts.limit) headers['X-Ratelimit-Limit'] = opts.limit;
  return { stdout: http(200, headers, json), stderr: '', exitCode: 0 };
}

/** The hourly budget spent: 403, remaining 0, and when it comes back. */
const exhausted = (): RunResult => ({
  stdout: http(
    403,
    { 'X-Ratelimit-Remaining': 0, 'X-Ratelimit-Reset': RESET },
    { message: 'API rate limit exceeded' },
  ),
  stderr: 'gh: API rate limit exceeded (HTTP 403)',
  exitCode: 1,
});

/**
 * A REST probe's answer (#268): 200 with `etag`, or 304 when the request asked with that ETag.
 * Only the ETag header, so the meter's core bucket (quota.test.ts) stays out of these tests.
 */
function probeAnswer(args: string[], etag: string): RunResult {
  const asked = args.find((a) => a.startsWith('If-None-Match: '))?.slice(15);
  const headers = { Etag: etag };
  if (asked === etag) {
    // What gh 2.x printed on 2026-11-05, less some headers: no body, and exit 1.
    const lines = [
      'HTTP/2.0 304 Not Modified',
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    ];
    return { stdout: lines.join('\r\n'), stderr: 'gh: HTTP 304\n', exitCode: 1 };
  }
  return { stdout: http(200, headers, []), stderr: '', exitCode: 0 };
}

/** The probe a fake `gh` call is, or null for a GraphQL query. */
const probeOf = (args: string[]): { repo: string; list: 'issues' | 'runs' } | null => {
  const m = args.at(-1)?.match(/^repos\/([^/]+\/[^/]+)\/(issues|actions\/runs)\?/);
  return m ? { repo: m[1]!, list: m[2] === 'issues' ? 'issues' : 'runs' } : null;
};

/**
 * A fake `gh`: answers GraphQL from `respond` and records those calls in `calls`. Probes (#268)
 * go to `probes`, which by default answer 200 with a new ETag every time, so every check reads in
 * full as it did before probes; `probeCalls` records them.
 */
function fakeGh(
  respond: (owner: string, name: string) => RunResult,
  probes?: (repo: string, list: 'issues' | 'runs', args: string[]) => RunResult,
) {
  const calls: string[][] = [];
  const probeCalls: string[][] = [];
  let fresh = 0;
  const gh = async (args: string[]) => {
    const p = probeOf(args);
    if (p) {
      probeCalls.push(args);
      return probes ? probes(p.repo, p.list, args) : probeAnswer(args, `W/"fresh-${++fresh}"`);
    }
    calls.push(args);
    const field = (key: string) => args.find((a) => a.startsWith(`${key}=`))!.slice(key.length + 1);
    return respond(field('owner'), field('name'));
  };
  return { gh, calls, probeCalls };
}

function setup(
  respond: (owner: string, name: string) => RunResult,
  options: GithubOptions = {},
  probes?: Parameters<typeof fakeGh>[1],
) {
  const store = Store.open({ path: ':memory:' });
  let t = T0;
  const clock = {
    now: () => new Date(t),
    advance: (ms: number) => (t += ms),
    at: () => t,
  };
  const { gh, calls, probeCalls } = fakeGh(respond, probes);
  const logs: string[] = [];
  const ctx = contextFor(store, 'github');
  const poller = githubPoller(ctx, {
    gh,
    now: clock.now,
    log: (m) => logs.push(m),
    ...options,
  });
  const openCount = (id: string) =>
    Object.values(store.snapshot().issues).filter((i) => i.projectId === id && i.state === 'open')
      .length;
  return { store, clock, calls, probeCalls, logs, poller, openCount };
}

describe('github collector', () => {
  it('publishes open issues, recently closed ones and the last three CI runs', async () => {
    const { store, poller, openCount } = setup(() =>
      ok({
        open: [issueNode(1, undefined, ['bug']), issueNode(2), issueNode(3)],
        closed: [{ ...issueNode(9), closedAt: '2026-10-28T09:00:00Z' }],
        suites: [1, 2, 3, 4].map((id) => ({
          id,
          status: 'COMPLETED',
          conclusion: id === 4 ? 'FAILURE' : 'SUCCESS',
          createdAt: `2026-10-2${id}T00:00:00Z`,
        })),
      }),
    );
    store.publish({ kind: 'project.upserted', project: project('chrischaps/soba') });
    await poller.tick();

    const state = store.snapshot();
    expect(openCount('chrischaps/soba')).toBe(3);
    expect(state.issues[issueKey('chrischaps/soba', 1)]!.labels).toEqual(['bug']);
    expect(state.issues[issueKey('chrischaps/soba', 9)]).toMatchObject({
      state: 'closed',
      closedAt: '2026-10-28T09:00:00Z',
    });
    expect(state.ci['chrischaps/soba']!.map((r) => [r.id, r.conclusion])).toEqual([
      [4, 'failure'],
      [3, 'success'],
      [2, 'success'],
    ]);
  });

  it("carries the repo's default branch onto its project, once, and keeps it through a scan (#200)", async () => {
    let defaultBranch: string | undefined = 'master';
    const { store, clock, poller } = setup(() => ok({ open: [issueNode(1)], defaultBranch }));
    store.publish({ kind: 'project.upserted', project: project('chrischaps/flintkart') });
    await poller.tick();
    expect(store.snapshot().projects['chrischaps/flintkart']!.defaultBranch).toBe('master');

    // The same answer again is no news.
    const before = store.cursor();
    clock.advance(16 * 60_000);
    await poller.tick();
    expect(store.cursor()).toBe(before);

    // An answer without a name (an empty repo) leaves the last one standing.
    defaultBranch = undefined;
    clock.advance(16 * 60_000);
    await poller.tick();
    expect(store.snapshot().projects['chrischaps/flintkart']!.defaultBranch).toBe('master');

    // A repo whose default moved says so on the next poll.
    defaultBranch = 'main';
    clock.advance(16 * 60_000);
    await poller.tick();
    expect(store.snapshot().projects['chrischaps/flintkart']!.defaultBranch).toBe('main');
    store.close();
  });

  it('keeps claims, publishes nothing when nothing moved, and closes issues that left', async () => {
    let open = [issueNode(1), issueNode(2)];
    const { store, clock, poller } = setup(() => ok({ open }));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    store.publish({ kind: 'claim.taken', projectId: 'a/b', n: 1, by: 'session-1', at: 'then' });

    const before = store.cursor();
    clock.advance(16 * 60_000);
    await poller.tick();
    expect(store.cursor()).toBe(before); // unchanged, so no events

    open = [{ ...issueNode(1), title: 'Renamed' }];
    clock.advance(16 * 60_000);
    await poller.tick();
    const issues = store.snapshot().issues;
    expect(issues['a/b#1']).toMatchObject({ title: 'Renamed', claimedBy: 'session-1' });
    expect(issues['a/b#2']!.state).toBe('closed');
  });

  it('carries when an issue was opened, and fills it in on issues stored without it', async () => {
    const node = {
      ...issueNode(1, undefined, ['needs-decision']),
      createdAt: '2026-10-01T00:00:00Z',
    };
    const { store, poller } = setup(() => ok({ open: [node] }));
    store.publishAll([
      { kind: 'project.upserted', project: project('a/b') },
      // As #7 stored it, before migration 4: same title, labels and updatedAt, no createdAt.
      {
        kind: 'issue.updated',
        issue: {
          projectId: 'a/b',
          n: 1,
          title: 'Issue 1',
          state: 'open',
          labels: ['needs-decision'],
          updatedAt: '2026-10-20T00:00:00Z',
          claimedBy: null,
          claimedAt: null,
        },
      },
    ]);
    const before = store.cursor();
    await poller.tick();
    expect(store.cursor()).toBe(before + 1);
    expect(store.snapshot().issues['a/b#1']!.createdAt).toBe('2026-10-01T00:00:00Z');
  });

  it("carries an epic's sub-issue counts, and publishes when they move (#134)", async () => {
    const epic = (completed: number) => ({
      ...issueNode(101, undefined, ['epic']),
      subIssuesSummary: { total: 7, completed },
    });
    let open = [epic(6), { ...issueNode(5), subIssuesSummary: { total: 0, completed: 0 } }];
    const { store, poller, clock } = setup(() => ok({ open }));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    expect(store.snapshot().issues['a/b#101']!.subIssues).toEqual({ total: 7, completed: 6 });
    // No sub-issues: no field, so it reads the same as an issue stored before #134.
    expect('subIssues' in store.snapshot().issues['a/b#5']!).toBe(false);

    // The last sub-issue closes. GitHub needn't bump the epic's updatedAt for that.
    open = [epic(7), open[1]!];
    const before = store.cursor();
    clock.advance(16 * 60_000);
    await poller.tick();
    expect(store.cursor()).toBe(before + 1);
    expect(store.snapshot().issues['a/b#101']!.subIssues).toEqual({ total: 7, completed: 7 });
  });

  describe("an epic's dependency graph (#164)", () => {
    // Epic #10: A (#11), then B (#12) and C (#13) after A. B's link is GitHub's; C's is only in
    // its body, as Request Work writes it.
    const sub = (n: number, state: string, body: string, blockedBy: number[] = []) => ({
      number: n,
      title: `Ticket ${n}`,
      state,
      body,
      blockedBy: {
        nodes: blockedBy.map((b) => ({
          number: b,
          state: 'OPEN',
          repository: { nameWithOwner: 'a/b' },
        })),
      },
      repository: { nameWithOwner: 'a/b' },
    });
    const subs = (aState = 'OPEN') => [
      sub(11, aState, '### Depends on\nNothing. Part of #10. Blocks #12, #13.'),
      sub(12, 'OPEN', '### Depends on\n#11. Part of #10.', [11]),
      sub(13, 'OPEN', '### Depends on\n#11. Part of #10.'),
      // Another repo's sub-issue isn't this repo's to launch.
      { ...sub(4, 'OPEN', ''), repository: { nameWithOwner: 'x/y' } },
    ];
    const epicNode = {
      ...issueNode(10, undefined, ['epic']),
      subIssuesSummary: { total: 3, completed: 0 },
    };
    const epicAnswer = (nodes: unknown[]): RunResult => ({
      stdout: http(200, {}, { data: { repository: { e10: { subIssues: { nodes } } } } }),
      stderr: '',
      exitCode: 0,
    });
    const answerOf = (repository: unknown): RunResult => ({
      stdout: http(200, {}, { data: { repository } }),
      stderr: '',
      exitCode: 0,
    });
    const isEpicQuery = (args: string[]) => args.some((a) => a.includes('subIssues(first'));

    function epicSetup(answer: (args: string[]) => RunResult) {
      const store = Store.open({ path: ':memory:' });
      const calls: string[][] = [];
      const clock = { t: T0 };
      const poller = githubPoller(contextFor(store, 'github'), {
        gh: async (args) => {
          calls.push(args);
          return isEpicQuery(args)
            ? answer(args)
            : ok({ open: [epicNode, issueNode(11), issueNode(12), issueNode(13)] });
        },
        now: () => new Date(clock.t),
        log: () => {},
      });
      store.publish({ kind: 'project.upserted', project: project('a/b') });
      return { store, calls, poller, clock };
    }

    it("reads the open epics' sub-issues, both kinds of link, in one more query", async () => {
      const { store, calls, poller } = epicSetup(() => epicAnswer(subs()));
      await poller.tick();
      expect(calls.filter(isEpicQuery)).toHaveLength(1);
      expect(calls.find(isEpicQuery)!.join(' ')).toMatch(/e10: issue\(number: 10\)/);
      const epic = store.snapshot().issues['a/b#10']!;
      // #11's `Nothing.` is kept as an answer (#183), not lost as an empty list.
      expect(epic.subIssueLinks).toEqual([
        { n: 11, title: 'Ticket 11', state: 'open', blockedBy: [], dependsOn: [], saysDeps: true },
        {
          n: 12,
          title: 'Ticket 12',
          state: 'open',
          blockedBy: [{ n: 11, state: 'open' }],
          dependsOn: [11],
          saysDeps: true,
        },
        {
          n: 13,
          title: 'Ticket 13',
          state: 'open',
          blockedBy: [],
          dependsOn: [11],
          saysDeps: true,
        },
      ]);
      // An ordinary issue carries none, and the graph reads straight off the snapshot.
      expect('subIssueLinks' in store.snapshot().issues['a/b#11']!).toBe(false);
      const g = epicGraph(epic, store.snapshot().issues);
      expect(g.nodes.map((n) => [n.n, n.state, n.waitingOn])).toEqual([
        [11, 'ready', []],
        [12, 'waiting', ['#11']],
        [13, 'waiting', ['#11']],
      ]);
    });

    it("asks again without blockedBy when GitHub doesn't know the field, and uses the bodies", async () => {
      const { store, calls, poller } = epicSetup((args) =>
        args.join(' ').includes('blockedBy')
          ? {
              stdout: http(
                200,
                {},
                {
                  errors: [{ message: "Field 'blockedBy' doesn't exist on type 'Issue'" }],
                },
              ),
              stderr: "gh: Field 'blockedBy' doesn't exist on type 'Issue'",
              exitCode: 1,
            }
          : epicAnswer(subs().map((s) => ({ ...s, blockedBy: undefined }))),
      );
      await poller.tick();
      expect(calls.filter(isEpicQuery)).toHaveLength(2);
      const epic = store.snapshot().issues['a/b#10']!;
      expect(epic.subIssueLinks!.map((l) => [l.n, l.blockedBy, l.dependsOn])).toEqual([
        [11, null, []],
        [12, null, [11]],
        [13, null, [11]],
      ]);
      expect(epicGraph(epic, store.snapshot().issues).edges.map((e) => e.source)).toEqual([
        'body',
        'body',
      ]);
    });

    it('keeps the stored links when the epic read fails, and asks nothing of a repo without epics', async () => {
      let fail = false;
      const { store, poller, clock } = epicSetup(() =>
        fail
          ? { stdout: '', stderr: 'gh: Bad gateway (HTTP 502)', exitCode: 1 }
          : epicAnswer(subs()),
      );
      await poller.tick();
      fail = true;
      const before = store.cursor();
      clock.t += 16 * 60_000;
      await poller.tick();
      expect(store.cursor()).toBe(before);
      expect(store.snapshot().issues['a/b#10']!.subIssueLinks).toHaveLength(3);

      const plain = setup(() => ok({ open: [issueNode(1)] }));
      plain.store.publish({ kind: 'project.upserted', project: project('a/c') });
      await plain.poller.tick();
      expect(plain.calls).toHaveLength(1);
    });

    // #298: `first: 50` read flint#260's 100 sub-issues as its first 50, with no word of the rest.
    it('reads an epic of 75 sub-issues whole, in one query of up to 100', async () => {
      const many = Array.from({ length: 75 }, (_, i) =>
        sub(101 + i, i < 50 ? 'CLOSED' : 'OPEN', '### Depends on\nNothing.'),
      );
      const { store, calls, poller } = epicSetup(() =>
        answerOf({ e10: { subIssues: { totalCount: 75, nodes: many } } }),
      );
      await poller.tick();
      expect(calls.find(isEpicQuery)!.join(' ')).toMatch(/subIssues\(first: 100\) \{ totalCount/);
      const epic = store.snapshot().issues['a/b#10']!;
      expect(epic.subIssueLinks).toHaveLength(75);
      expect(epic.subIssueLinks!.filter((l) => l.state === 'open').map((l) => l.n)).toEqual(
        Array.from({ length: 25 }, (_, i) => 151 + i),
      );
      expect('subIssuesUnread' in epic).toBe(false);
      expect(partlyRead(epic)).toBeNull();
    });

    it('marks an epic read in part when GitHub counts more than it gave, and clears it once whole', async () => {
      let total = 120;
      const nodes = [...subs(), null];
      const { store, poller, clock } = epicSetup(() =>
        answerOf({ e10: { subIssues: { totalCount: total, nodes } } }),
      );
      await poller.tick();
      // Five nodes came back, another repo's and one this token can't see among them: neither is
      // missing, so 115 are.
      const epic = store.snapshot().issues['a/b#10']!;
      expect(epic.subIssueLinks).toHaveLength(3);
      expect(epic.subIssuesUnread).toBe(115);
      expect(partlyRead(epic)).toMatch(/couldn't read 115 of #10's sub-issues/);

      total = nodes.length;
      clock.t += 16 * 60_000;
      await poller.tick();
      expect('subIssuesUnread' in store.snapshot().issues['a/b#10']!).toBe(false);
    });
  });

  it('only asks about shown projects with a GitHub remote, and only reads', async () => {
    const { store, calls, poller } = setup(() => ok({ open: [] }));
    store.publishAll([
      { kind: 'project.upserted', project: project('a/shown') },
      { kind: 'project.upserted', project: project('a/hidden', { hidden: true }) },
      { kind: 'project.upserted', project: project('local', { remote: null }) },
      {
        kind: 'project.upserted',
        project: project('a/gitlab', { remote: 'git@gitlab.com:a/gitlab.git' }),
      },
    ]);
    expect(githubProjects(store.snapshot())).toEqual(['a/shown']);
    await poller.tick();
    expect(calls).toHaveLength(1);
    for (const args of calls) {
      expect(args.slice(0, 2)).toEqual(['api', 'graphql']);
      expect(args.join(' ')).not.toMatch(/\bmutation\b|-X|--method/);
    }
  });

  it('backs a quiet repo off to 5 minutes, and keeps an active one at a minute', async () => {
    let updatedAt = '2026-10-01T00:00:00Z';
    const { store, clock, poller } = setup((_owner, name) =>
      ok({ open: [issueNode(1, name === 'busy' ? updatedAt : '2026-10-01T00:00:00Z')] }),
    );
    store.publishAll([
      { kind: 'project.upserted', project: project('a/quiet') },
      { kind: 'project.upserted', project: project('a/busy') },
    ]);
    const intervals: Record<string, number[]> = { 'a/quiet': [], 'a/busy': [] };
    for (let i = 0; i < 6; i++) {
      // The busy repo gets a fresh update every minute.
      updatedAt = clock.now().toISOString();
      await poller.tick();
      for (const [id, s] of poller.schedule()) intervals[id]!.push(s.intervalMs);
      clock.advance(16 * 60_000);
    }
    expect(intervals['a/busy']).toEqual([60_000, 60_000, 60_000, 60_000, 60_000, 60_000]);
    // The first poll publishes (new to the store), so it counts as active; then it doubles.
    // #268: the quiet wait is 5 minutes now that its checks are free probes; it was 15.
    expect(intervals['a/quiet']).toEqual([60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
  });

  it('backs off when gh fails, without throwing', async () => {
    const { store, poller, logs } = setup(() => ({
      stdout: '',
      stderr: 'To get started with GitHub CLI, please run:  gh auth login',
      exitCode: 4,
    }));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await expect(poller.tick()).resolves.toBeGreaterThan(0);
    expect(poller.schedule().get('a/b')!.intervalMs).toBe(120_000);
    expect(logs.join('\n')).toMatch(/gh auth login/);
  });
});

describe('github rate limits (simulated; no real quota is used)', () => {
  it('stops every repo until X-RateLimit-Reset when the hourly budget is spent', async () => {
    let limited = true;
    const { store, clock, calls, poller, openCount } = setup(() =>
      limited ? exhausted() : ok({ open: [issueNode(1), issueNode(2)] }),
    );
    store.publishAll(
      ['a/one', 'a/two', 'a/three', 'a/four', 'a/five', 'a/six'].map((id) => ({
        kind: 'project.upserted' as const,
        project: project(id),
      })),
    );

    const sleep = await poller.tick();
    expect(poller.pausedUntil()).toBe(RESET * 1000);
    expect(sleep).toBe(RESET * 1000 - T0);
    // The first batch of four hit the limit; the other two were never asked.
    expect(calls).toHaveLength(4);
    expect(store.snapshot().issues).toEqual({});

    // Before the reset nothing is sent, however often the loop wakes.
    for (let i = 0; i < 5; i++) {
      clock.advance(5 * 60_000);
      await poller.tick();
    }
    expect(calls).toHaveLength(4);

    // After it, everything resumes.
    limited = false;
    clock.advance(RESET * 1000 - clock.at());
    await poller.tick();
    expect(calls).toHaveLength(10);
    expect(openCount('a/one')).toBe(2);
    expect(openCount('a/six')).toBe(2);
  });

  it('waits for Retry-After on a secondary limit', async () => {
    let n = 0;
    const { store, clock, poller, calls } = setup(() =>
      n++ === 0
        ? {
            stdout: http(429, { 'Retry-After': 90 }, { message: 'secondary rate limit' }),
            stderr: 'HTTP 429',
            exitCode: 1,
          }
        : ok({ open: [issueNode(1)] }),
    );
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    expect(await poller.tick()).toBe(90_000);
    clock.advance(89_000);
    await poller.tick();
    expect(calls).toHaveLength(1);
    clock.advance(1_000);
    await poller.tick();
    expect(calls).toHaveLength(2);
    expect(store.snapshot().issues['a/b#1']).toBeDefined();
  });

  it('treats a GraphQL RATE_LIMITED error in a 200 as a limit', async () => {
    const { store, poller } = setup(() => ({
      stdout: http(
        200,
        { 'X-Ratelimit-Remaining': 0, 'X-Ratelimit-Reset': RESET },
        { errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] },
      ),
      stderr: '',
      exitCode: 1,
    }));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    expect(poller.pausedUntil()).toBe(RESET * 1000);
    expect(poller.schedule().get('a/b')!.failing).toBe(false);
  });

  it('uses the answer but pauses when only the reserve is left', async () => {
    const { store, poller, openCount } = setup(() => ok({ open: [issueNode(1)] }, 150));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    expect(openCount('a/b')).toBe(1);
    expect(poller.pausedUntil()).toBe(RESET * 1000);
  });

  it('leaves the agents 1,500 points by default, and says it chose to wait (#179)', async () => {
    // 1,400 left: above the old reserve of 200, below the new one.
    const { store, clock, calls, poller, openCount } = setup(() => paced(1_400, { limit: 5_000 }));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    expect(openCount('a/b')).toBe(1);
    expect(poller.pausedUntil()).toBe(RESET * 1000);
    const health = store.snapshot().sources.github!;
    expect(health.okAt).not.toBeNull();
    expect(health.problem).toMatchObject({
      code: 'reserve',
      message: expect.stringMatching(/^Signal paused until .+ to leave GitHub quota for agents$/),
      hint: expect.stringMatching(/1,400 of 5,000 GitHub points.*last 1,500.*reads again at/),
    });

    // Nothing is asked until the reset, and then reading starts again.
    clock.advance(10 * 60_000);
    await poller.tick();
    expect(calls).toHaveLength(1);
    expect(store.snapshot().sources.github!.problem?.code).toBe('reserve');
    clock.advance(RESET * 1000 - clock.at());
    await poller.tick();
    expect(calls).toHaveLength(2);
  });

  it('takes the reserve from the config instead', async () => {
    const { store, poller } = setup(() => paced(1_400), { reserve: 1_000 });
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    expect(poller.pausedUntil()).toBe(0);
    expect(store.snapshot().sources.github!.state).toBe('ok');
  });

  it('still says GitHub asked when the hour is really spent', async () => {
    const { store, poller } = setup(() => exhausted());
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    expect(store.snapshot().sources.github!.problem).toMatchObject({
      code: 'rate-limited',
      message: 'GitHub asked Signal to wait',
    });
  });

  it('stretches the active interval when the points above the reserve would run out (#179)', async () => {
    // 300 above the reserve with 30 minutes to go, and a poll costing 20 every minute wants 600:
    // twice what's there, so the minute becomes two.
    const { store, clock, poller, logs } = setup(() => paced(1_800, { cost: 20 }));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    const state = poller.schedule().get('a/b')!;
    expect(state.intervalMs).toBe(60_000);
    expect(state.cost).toBe(20);
    expect(poller.pace()).toBeCloseTo(2);
    expect(state.nextAt).toBe(T0 + 120_000);
    expect(poller.pausedUntil()).toBe(0);
    expect(logs.join('\n')).toMatch(/pacing: 300 points above the reserve/);

    // A minute on, nothing is due; at two minutes it polls again.
    clock.advance(60_000);
    expect(await poller.tick()).toBeGreaterThan(0);
    expect(poller.schedule().get('a/b')!.nextAt).toBe(T0 + 120_000);
  });

  it('counts what the agents are spending before it spends its own share', async () => {
    // 3,000 left and 30 minutes to the reset. A poll costs 5 a minute, 150 by the reset, so
    // Signal alone never needs pacing; but the agents spend 50 a minute, more than the 1,330
    // above the reserve by the time there's a trend. Signal thins to the quiet wait.
    let minutes = () => 0;
    let own = 0;
    const { store, clock, poller, logs } = setup(() => {
      own += 5;
      return paced(3_000 - own - 50 * minutes(), { cost: 5 });
    });
    minutes = () => (clock.at() - T0) / 60_000;
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    for (let m = 0; m < 3; m++) {
      await poller.tick();
      // Under three minutes of readings is no trend yet.
      expect(poller.pace()).toBe(1);
      expect(poller.schedule().get('a/b')!.nextAt).toBe(clock.at() + 60_000);
      clock.advance(60_000);
    }
    await poller.tick();
    expect(poller.pace()).toBe(15);
    expect(poller.schedule().get('a/b')!.nextAt).toBe(clock.at() + 15 * 60_000);
    expect(poller.pausedUntil()).toBe(0);
    expect(logs.join('\n')).toMatch(/the rest of the account spending 50 a minute/);
  });

  it('keeps the minute while the budget lasts the hour', async () => {
    const { store, poller } = setup(() => paced(4_000, { cost: 20 }));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    expect(poller.pace()).toBe(1);
    expect(poller.schedule().get('a/b')!.nextAt).toBe(T0 + 60_000);
  });

  it('paces on the lowest reading of the hour, never stretching past the reset', async () => {
    // GitHub's counter wobbles: 1,510 then 3,900 in the same hour. The 3,900 is not believed.
    let n = 0;
    const { store, clock, poller } = setup(() => paced(n++ === 0 ? 1_510 : 3_900, { cost: 20 }));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    // 10 points above the reserve: the minute stretches as far as the quiet wait, no further.
    expect(poller.pace()).toBe(15);
    expect(poller.schedule().get('a/b')!.nextAt).toBe(T0 + 15 * 60_000);
    // Five minutes before the reset, a new repo's stretched wait ends at the reset.
    clock.advance(RESET * 1000 - 5 * 60_000 - T0);
    store.publish({ kind: 'project.upserted', project: project('a/c') });
    await poller.tick();
    expect(poller.pace()).toBeGreaterThan(1);
    expect(poller.schedule().get('a/c')!.nextAt).toBe(RESET * 1000);
  });

  it('never paces a quiet repo past the quiet wait, however long its interval (#265)', async () => {
    // Flint on 2026-11-05: a quiet repo at four minutes, pace at its maximum, the reset 55
    // minutes off. Four minutes x15 is an hour, so only the reset ended the wait.
    const reset = Math.floor(T0 / 1000) + 62 * 60;
    let remaining = 4_000;
    const { store, clock, poller } = setup(() => paced(remaining, { cost: 4, reset, quiet: true }));
    store.publish({ kind: 'project.upserted', project: project('a/flint') });
    const state = () => poller.schedule().get('a/flint')!;
    // New, then quiet: one minute, two, four.
    for (const wait of [60_000, 120_000, 240_000]) {
      await poller.tick();
      expect(poller.pace()).toBe(1);
      expect(state().nextAt - clock.at()).toBe(wait);
      clock.advance(wait);
    }
    // At T0+7m: ten points above the reserve, so the pace is 15, and the reset is 55 minutes off.
    remaining = 1_510;
    await poller.tick();
    expect(poller.pace()).toBe(15);
    expect(reset * 1000 - clock.at()).toBe(55 * 60_000);
    expect(state().nextAt - clock.at()).toBe(15 * 60_000);
    expect(poller.pausedUntil()).toBe(0);
  });

  it("keeps GitHub's two counters apart, so their gap is not the agents spending (#265)", async () => {
    // Each request lands on one of two counters, resetting nine seconds apart: 4,400 left on
    // one and 3,300 on the other. Signal spends 4 a minute; nobody else spends anything.
    const resetA = Math.floor(T0 / 1000) + 30 * 60;
    const resetB = resetA + 9;
    let n = 0;
    let ownA = 0;
    let ownB = 0;
    const { store, clock, poller, logs } = setup(() =>
      n++ % 2 === 0
        ? paced(4_400 - (ownA += 4), { cost: 4, reset: resetA })
        : paced(3_300 - (ownB += 4), { cost: 4, reset: resetB }),
    );
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    for (let m = 0; m < 10; m++) {
      await poller.tick();
      expect(poller.pace()).toBe(1);
      expect(poller.schedule().get('a/b')!.nextAt).toBe(clock.at() + 60_000);
      clock.advance(60_000);
    }
    expect(logs.join('\n')).not.toMatch(/pacing:/);
  });

  it('still paces on the tighter counter when the agents spend it (#265)', async () => {
    // Counter B is the busy one: the agents spend 100 a minute on it, and what's above the
    // reserve won't last the half hour. Counter A is idle. Signal thins to the quiet wait.
    const resetA = Math.floor(T0 / 1000) + 30 * 60;
    const resetB = resetA + 9;
    let n = 0;
    let minutes = () => 0;
    const { store, clock, poller, logs } = setup(() =>
      n++ % 2 === 0
        ? paced(4_400, { cost: 0, reset: resetA })
        : paced(2_830 - 100 * minutes(), { cost: 0, reset: resetB }),
    );
    minutes = () => (clock.at() - T0) / 60_000;
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    // Readings alternate A, B, A, B...: B's first is at one minute, so its trend starts at four.
    for (let m = 0; m < 4; m++) {
      await poller.tick();
      expect(poller.pace()).toBe(1);
      clock.advance(60_000);
    }
    await poller.tick();
    expect(poller.pace()).toBe(15);
    expect(poller.schedule().get('a/b')!.nextAt).toBe(clock.at() + 15 * 60_000);
    expect(logs.join('\n')).toMatch(/the rest of the account spending 67 a minute/);
    expect(logs.join('\n')).toContain(new Date(resetB * 1000).toISOString());
  });

  it('runs as a collector through a limit without an unhandled error', async () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    const { gh, calls } = fakeGh(() => exhausted());
    const logs: string[] = [];
    const stop = await githubCollector({ gh, log: (m) => logs.push(m) }).start(
      contextFor(store, 'github'),
    );
    await new Promise((r) => setTimeout(r, 50));
    await stop();
    // One poll, and the quota read beside it (#181), which this fake can't answer.
    expect(calls.filter((args) => args[1] === 'graphql')).toHaveLength(1);
    expect(calls.filter((args) => args[1] === 'rate_limit')).toHaveLength(1);
    expect(logs.join('\n')).toMatch(/pausing until/);
  });
});

describe('the GitHub quota (#181, simulated)', () => {
  /** A poll's answer with every rate-limit header GitHub sends, and the query's cost. */
  const spent = (used: number, cost: number): RunResult => {
    const json = body({ open: [issueNode(1)] });
    json.data.rateLimit = { ...json.data.rateLimit, cost, remaining: 5000 - used };
    const headers = {
      'X-Ratelimit-Limit': 5000,
      'X-Ratelimit-Remaining': 5000 - used,
      'X-Ratelimit-Reset': RESET,
      'X-Ratelimit-Resource': 'graphql',
      'X-Ratelimit-Used': used,
    };
    return used >= 5000
      ? { ...exhausted(), stdout: http(403, headers, { message: 'API rate limit exceeded' }) }
      : { stdout: http(200, headers, json), stderr: '', exitCode: 0 };
  };

  it("puts the reading in the store, with Signal's share the sum of its queries' cost", async () => {
    const answers = [spent(1200, 3), spent(1260, 5), spent(1150, 4), spent(1300, 2)];
    let i = 0;
    const { store, clock, poller } = setup(() => answers[i++]!);
    store.publishAll(
      ['a/one', 'a/two'].map((id) => ({ kind: 'project.upserted' as const, project: project(id) })),
    );
    await poller.tick();
    clock.advance(60_000);
    await poller.tick();

    const quota = store.snapshot().github!;
    expect(quota.signalUsed).toBe(3 + 5 + 4 + 2);
    // 1,150 came from the other counter, after 1,260: the meter stays at the highest.
    expect(quota.graphql).toEqual({
      limit: 5000,
      used: 1300,
      resetAt: new Date(RESET * 1000).toISOString(),
    });
    expect(quota.pausedUntil).toBeNull();
    expect(quota.reserve).toBe(BUILT_IN_CONFIG.githubReserve);
  });

  it('logs a quota event only when the window, the pause or the tone changes', async () => {
    const used = [1200, 1300, 3900, 4000];
    let i = 0;
    const { store, clock, poller } = setup(() => spent(used[i++]!, 1));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    const logged = () => store.since(0)!.filter((p) => p.event.kind === 'github.quota').length;
    await poller.tick();
    expect(logged()).toBe(1);
    clock.advance(60_000);
    await poller.tick();
    // 1,300: the numbers moved, the tone didn't. It waits for the heartbeat.
    expect(logged()).toBe(1);
    expect(store.githubQuota()!.graphql!.used).toBe(1300);
    // A quiet repo waits two minutes now.
    clock.advance(120_000);
    await poller.tick();
    // 3,900 is past 75%: amber.
    expect(logged()).toBe(2);
  });

  it("shows a spent hour and its reset, and Signal's health points at the meter", async () => {
    let i = 0;
    const { store, poller } = setup(() => (i++ === 0 ? spent(4990, 4) : spent(5000, 0)));
    store.publishAll(
      ['a/one', 'a/two'].map((id) => ({ kind: 'project.upserted' as const, project: project(id) })),
    );
    await poller.tick();

    const quota = store.snapshot().github!;
    expect(quota.graphql).toMatchObject({ used: 5000, limit: 5000 });
    expect(quota.graphql!.resetAt).toBe(new Date(RESET * 1000).toISOString());
    expect(quota.pausedUntil).toBe(new Date(RESET * 1000).toISOString());
    const health = store.sourceHealth().github!;
    expect(health.problem).toMatchObject({
      code: 'rate-limited',
      message: "GitHub's hour is spent: 5,000 of 5,000 GraphQL points used, 4 of them Signal's",
    });
    expect(health.problem!.hint).toMatch(/GitHub meter in the Field's header/);
  });

  it('reads both budgets with `gh api rate_limit`, while polling waits', async () => {
    const calls: string[][] = [];
    const store = Store.open({ path: ':memory:' });
    const poller = githubPoller(contextFor(store, 'github'), {
      now: () => new Date(T0),
      gh: async (args) => {
        calls.push(args);
        return {
          stdout: JSON.stringify({
            resources: {
              core: { limit: 5000, used: 46, remaining: 4954, reset: RESET + 600 },
              graphql: { limit: 5000, used: 4870, remaining: 130, reset: RESET },
            },
          }),
          stderr: '',
          exitCode: 0,
        };
      },
    });
    await poller.readQuota();
    expect(calls).toEqual([['api', 'rate_limit']]);
    expect(store.snapshot().github).toMatchObject({
      graphql: { used: 4870 },
      core: { used: 46, limit: 5000 },
      signalUsed: 0,
      observedAt: new Date(T0).toISOString(),
    });
  });

  it('keeps the last reading when the free read fails, and says so once', async () => {
    const logs: string[] = [];
    let fail = false;
    const store = Store.open({ path: ':memory:' });
    const poller = githubPoller(contextFor(store, 'github'), {
      now: () => new Date(T0),
      log: (m) => logs.push(m),
      gh: async () =>
        fail
          ? { stdout: '', stderr: 'error connecting to api.github.com', exitCode: 1 }
          : {
              stdout: JSON.stringify({
                resources: { graphql: { limit: 5000, used: 10, reset: RESET } },
              }),
              stderr: '',
              exitCode: 0,
            },
    });
    await poller.readQuota();
    fail = true;
    await poller.readQuota();
    await poller.readQuota();
    expect(store.snapshot().github!.graphql!.used).toBe(10);
    expect(logs).toEqual(["couldn't read the quota; the meter shows the last"]);
  });
});

describe('gh output', () => {
  it('splits the status, headers and body', () => {
    const res = parseGhOutput(http(200, { 'X-RateLimit-Remaining': 12 }, { data: null }));
    expect(res).toEqual({
      status: 200,
      headers: { 'x-ratelimit-remaining': '12' },
      body: { data: null },
    });
  });

  it('copes with no headers, or nothing at all', () => {
    expect(parseGhOutput('{"data":{}}').body).toEqual({ data: {} });
    expect(parseGhOutput('')).toEqual({ status: null, headers: {}, body: null });
  });

  it('has no wait when the budget is healthy', () => {
    const res = parseGhOutput(
      http(200, { 'X-Ratelimit-Remaining': 4000, 'X-Ratelimit-Reset': RESET }, {}),
    );
    expect(rateLimitWait(res, new Date(T0), { reserve: 200 })).toBeNull();
  });

  it('keeps the newest three runs, deduplicated across commits', () => {
    const repo = body({
      open: [],
      suites: [
        { id: 5, status: 'IN_PROGRESS', conclusion: null, createdAt: '2026-10-28T00:00:00Z' },
        { id: 5, status: 'IN_PROGRESS', conclusion: null, createdAt: '2026-10-28T00:00:00Z' },
        { id: 1, status: 'QUEUED', conclusion: null, createdAt: '2026-10-01T00:00:00Z' },
      ],
    }).data.repository;
    expect(toCiRuns('p', repo).map((r) => [r.id, r.status])).toEqual([
      [5, 'in_progress'],
      [1, 'queued'],
    ]);
  });
});

describe('ci.runs in the store', () => {
  it('replaces a project’s runs, and the reducer agrees with the snapshot', () => {
    const store = Store.open({ path: ':memory:' });
    let client = emptySnapshot();
    const apply = (patches: ReturnType<Store['publishAll']>) => {
      for (const p of patches) client = reduce(client, p);
    };
    const run = (id: number) => ({
      projectId: 'a/b',
      id,
      workflow: 'CI',
      runNumber: id,
      status: 'completed' as const,
      conclusion: 'success',
      sha: 'abc',
      url: `u/${id}`,
      createdAt: `2026-10-2${id}T00:00:00Z`,
      updatedAt: `2026-10-2${id}T00:00:00Z`,
    });
    apply(store.publishAll([{ kind: 'ci.runs', projectId: 'a/b', runs: [run(2), run(1)] }]));
    apply(store.publishAll([{ kind: 'ci.runs', projectId: 'a/b', runs: [run(3), run(2)] }]));
    const { cursor, stream, ...server } = store.snapshot();
    expect(server.ci['a/b']!.map((r) => r.id)).toEqual([3, 2]);
    expect(client.ci).toEqual(server.ci);
    expect(client.cursor).toBe(cursor);
    expect(stream[0]!.summary).toBe('CI CI #3 · success');
  });
});

describe('a refresh after Approve & merge (#228, simulated)', () => {
  const SHA = 'a'.repeat(40);
  /** PR 90, closing issue 80; merged at `mergedAt`, or open when null. */
  const prNode = (mergedAt: string | null) => ({
    number: 90,
    title: 'PR 90',
    url: 'https://github.com/a/b/pull/90',
    body: 'Closes #80',
    isDraft: false,
    headRefName: 'issue-80',
    headRefOid: SHA,
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    createdAt: '2026-10-20T00:00:00Z',
    updatedAt: mergedAt ?? '2026-10-20T00:00:00Z',
    mergedAt,
    comments: { totalCount: 0 },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    closingIssuesReferences: { nodes: [{ number: 80, repository: { nameWithOwner: 'a/b' } }] },
  });
  /** A quiet repo (nothing touched in a week) as GitHub tells it, PR 90 open or merged. */
  const answer = (mergedAt: string | null): RunResult => {
    const json = body(
      mergedAt
        ? { open: [], closed: [{ ...issueNode(80, mergedAt), closedAt: mergedAt }] }
        : { open: [issueNode(80)] },
    );
    Object.assign(json.data.repository, {
      openPulls: { totalCount: mergedAt ? 0 : 1, nodes: mergedAt ? [] : [prNode(null)] },
      mergedPulls: { nodes: mergedAt ? [prNode(mergedAt)] : [] },
    });
    const headers = { 'X-Ratelimit-Remaining': 4000, 'X-Ratelimit-Reset': RESET };
    return { stdout: http(200, headers, json), stderr: '', exitCode: 0 };
  };

  /** A poller over a/b, its PR 90 open, read once. `github.merged` is what GitHub says next. */
  async function merging(respond?: () => RunResult) {
    const github = { merged: false };
    const t = setup(
      () => respond?.() ?? answer(github.merged ? new Date(t.clock.at()).toISOString() : null),
    );
    t.store.publish({ kind: 'project.upserted', project: project('a/b') });
    await t.poller.tick();
    expect(t.calls).toHaveLength(1);
    const pr = () => t.store.snapshot().pulls[pullKey('a/b', 90)]?.state;
    const issue = () => t.store.snapshot().issues[issueKey('a/b', 80)]?.state;
    expect([pr(), issue()]).toEqual(['open', 'open']);
    return { ...t, github, pr, issue };
  }

  it('reads the repo at once, and once more a few seconds later when GitHub still says open', async () => {
    const { poller, clock, calls, github, pr, issue } = await merging();
    const before = { ...poller.schedule().get('a/b')! };
    expect(before.nextAt).toBe(T0 + 60_000);

    // Merged two seconds into the minute; GitHub's GraphQL still has it open for a moment (#148).
    clock.advance(2_000);
    expect(poller.refresh('a/b', 90)).toBe(true);
    const sleep = await poller.tick();
    expect(calls).toHaveLength(2);
    expect(pr()).toBe('open');
    // The follow-up is what the loop sleeps toward, not the minute or the 10 s wake.
    expect(sleep).toBe(5_000);
    // That read brought nothing new, so the schedule is the one it had.
    expect(poller.schedule().get('a/b')).toMatchObject({
      nextAt: before.nextAt,
      intervalMs: before.intervalMs,
    });

    github.merged = true;
    clock.advance(5_000);
    await poller.tick();
    expect(calls).toHaveLength(3);
    expect([pr(), issue()]).toEqual(['merged', 'closed']);

    // Once, no more: the next read is the schedule's.
    clock.advance(5_000);
    await poller.tick();
    expect(calls).toHaveLength(3);
    expect(poller.schedule().get('a/b')!.soon).toEqual([]);
  });

  it('skips the follow-up when the first read already sees the merge', async () => {
    const { poller, clock, calls, github, pr, issue } = await merging();
    github.merged = true;
    clock.advance(2_000);
    poller.refresh('a/b', 90);
    await poller.tick();
    expect(calls).toHaveLength(2);
    expect([pr(), issue()]).toEqual(['merged', 'closed']);
    clock.advance(5_000);
    await poller.tick();
    expect(calls).toHaveLength(2);
  });

  it("doesn't read before pausedUntil while GitHub's limit holds", async () => {
    let limited = false;
    let merged = false;
    const t = await merging(() =>
      limited ? exhausted() : answer(merged ? new Date(t.clock.at()).toISOString() : null),
    );
    const { poller, clock, calls, pr } = t;
    limited = true;
    clock.advance(60_000);
    await poller.tick();
    expect(poller.pausedUntil()).toBe(RESET * 1000);
    expect(calls).toHaveLength(2);

    merged = true;
    clock.advance(1_000);
    poller.refresh('a/b', 90);
    expect(await poller.tick()).toBe(RESET * 1000 - clock.at());
    clock.advance(5_000);
    await poller.tick();
    expect(calls).toHaveLength(2);

    // At the reset it reads, and the merge shows then.
    limited = false;
    clock.advance(RESET * 1000 - clock.at());
    await poller.tick();
    expect(calls).toHaveLength(3);
    expect(pr()).toBe('merged');
  });

  it('reads a quiet repo promptly, and leaves it on its quiet schedule', async () => {
    const { poller, clock, calls } = await merging();
    // Quiet: its wait doubles from the minute toward quietMs.
    for (let i = 0; i < 5; i++) {
      clock.advance(poller.schedule().get('a/b')!.nextAt - clock.at());
      await poller.tick();
    }
    const quiet = { ...poller.schedule().get('a/b')! };
    expect(quiet.intervalMs).toBe(5 * 60_000);
    const polled = calls.length;

    // A PR closed in PR focus that GitHub doesn't show yet: two reads, nothing new.
    clock.advance(60_000);
    poller.refresh('a/b');
    await poller.tick();
    expect(calls).toHaveLength(polled + 1);
    clock.advance(5_000);
    await poller.tick();
    expect(calls).toHaveLength(polled + 2);
    expect(poller.schedule().get('a/b')).toMatchObject({
      nextAt: quiet.nextAt,
      intervalMs: quiet.intervalMs,
      soon: [],
    });
    // And the next read is the one the quiet schedule had.
    clock.advance(quiet.nextAt - 1 - clock.at());
    await poller.tick();
    expect(calls).toHaveLength(polled + 2);
    clock.advance(1);
    await poller.tick();
    expect(calls).toHaveLength(polled + 3);
  });

  it('is asked for by the merge route, only when the merge went through', async () => {
    const { store, poller, clock, calls, github, pr } = await merging();
    const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    const config = loadConfig(['--dev'], { SIGNAL_HOME: home });
    let mergeExit = 1;
    const app = createApp(config, {
      store,
      gh: () => Promise.resolve({ stdout: '', stderr: 'merge failed', exitCode: mergeExit }),
      github: { refresh: (id, n) => void poller.refresh(id, n) },
      pulls: {
        get: () => Promise.resolve({ ok: false, status: 404, error: 'unused' }),
        since: () => Promise.resolve({ ok: false, status: 404, error: 'unused' }),
        forget: () => {},
      },
    });
    const merge = () =>
      app.request(`http://127.0.0.1:${config.port}${prActionPath('a/b', 90, 'merge')}`, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: config.token, 'content-type': 'application/json' },
        body: JSON.stringify({ headSha: SHA }),
      });

    clock.advance(2_000);
    expect((await merge()).status).toBe(502);
    expect(poller.schedule().get('a/b')!.soon).toEqual([]);

    mergeExit = 0;
    github.merged = true;
    expect((await merge()).status).toBe(200);
    // Due now, and again five seconds on, long before the minute's poll.
    expect(poller.schedule().get('a/b')!.soon).toEqual([clock.at(), clock.at() + 5_000]);
    await poller.tick();
    expect(calls).toHaveLength(2);
    expect(pr()).toBe('merged');
  });

  it('wakes the collector loop rather than wait out its sleep', async () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    const { gh, calls } = fakeGh(() => answer(null));
    const reads = () => calls.filter((args) => args[1] === 'graphql').length;
    // Slept for a minute between ticks, so only the refresh can explain a second read.
    const collector = githubCollector({ gh, wakeMs: 60_000, log: () => {} });
    const stop = await collector.start(contextFor(store, 'github'));
    try {
      // The first read is in the store and its tick has gone to sleep.
      await vi.waitFor(() => expect(store.snapshot().pulls[pullKey('a/b', 90)]).toBeDefined());
      await new Promise((r) => setTimeout(r, 20));
      collector.refresh('a/b', 90);
      // Sooner than the 1 s the loop sleeps at the least: the refresh woke it.
      await vi.waitFor(() => expect(reads()).toBe(2), { timeout: 500 });
    } finally {
      await stop();
    }
  });
});

describe('asking GitHub first: ETag probes (#268, simulated)', () => {
  /** PR `n` on main, as the repo query returns it, with GitHub's word on its mergeability. */
  const pull = (n: number, mergeable: string, mergedAt: string | null = null) => ({
    number: n,
    title: `PR ${n}`,
    url: `https://github.com/a/b/pull/${n}`,
    body: '',
    isDraft: false,
    headRefName: `issue-${n}`,
    headRefOid: 'b'.repeat(40),
    baseRefName: 'main',
    mergeable,
    mergeStateStatus: mergeable === 'MERGEABLE' ? 'CLEAN' : 'UNKNOWN',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    createdAt: '2026-10-20T00:00:00Z',
    updatedAt: mergedAt ?? '2026-10-20T00:00:00Z',
    mergedAt,
    comments: { totalCount: 0 },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    closingIssuesReferences: { nodes: [] },
  });
  type Pull = ReturnType<typeof pull>;

  /**
   * One repo on a fake GitHub: what its GraphQL query says, and a version for each probed list.
   * A change bumps the list it bumps on GitHub, and that list's ETag with it. Every GraphQL
   * answer costs 4 points, as a real repo poll does.
   */
  function github() {
    const gh = {
      repo: { open: [issueNode(1), issueNode(2)] } as RepoFixture,
      pulls: [] as Pull[],
      merged: [] as Pull[],
      lists: { issues: 1, runs: 1 },
    };
    const answer = (): RunResult => {
      const json = body(gh.repo);
      json.data.rateLimit.cost = 4;
      Object.assign(json.data.repository, {
        openPulls: { totalCount: gh.pulls.length, nodes: gh.pulls },
        mergedPulls: { nodes: gh.merged },
      });
      const headers = { 'X-Ratelimit-Remaining': 4000, 'X-Ratelimit-Reset': RESET };
      return { stdout: http(200, headers, json), stderr: '', exitCode: 0 };
    };
    const probes = (_repo: string, list: 'issues' | 'runs', args: string[]) =>
      probeAnswer(args, `W/"${list}-${gh.lists[list]}"`);
    return { gh, answer, probes };
  }

  /** A poller over one repo on the fake GitHub, and a way to run it to a time. */
  function watching(options: GithubOptions = {}) {
    const { gh, answer, probes } = github();
    const t = setup(() => answer(), options, probes);
    t.store.publish({ kind: 'project.upserted', project: project('a/b') });
    /** The GraphQL points spent: the sum of the answers' `rateLimit.cost`. */
    const spent = () => t.calls.length * 4;
    /** Ticks at each due time until `untilMs`, then leaves the clock there. */
    const runUntil = async (untilMs: number) => {
      if (t.poller.schedule().size === 0) await t.poller.tick();
      for (;;) {
        const due = t.poller.schedule().get('a/b')!.nextAt;
        if (due > untilMs) break;
        t.clock.advance(Math.max(0, due - t.clock.at()));
        await t.poller.tick();
      }
      t.clock.advance(untilMs - t.clock.at());
    };
    return { ...t, gh, spent, runUntil };
  }
  type Fake = ReturnType<typeof github>['gh'];
  type Snap = ReturnType<Store['snapshot']>;

  it('costs an untouched repo no GraphQL between its hourly safety reads', async () => {
    const { poller, calls, probeCalls, spent, runUntil } = watching();
    await runUntil(T0 + 59 * 60_000);
    // One read at the start, then only probes, every one a 304.
    expect(spent()).toBe(4);
    expect(calls).toHaveLength(1);
    // #274: probed every minute, quiet or not, since a 304 is free.
    expect(probeCalls).toHaveLength(2 * 60);
    expect(poller.schedule().get('a/b')!.intervalMs).toBe(60_000);
    // An hour after its last full read, it reads in full whatever the probes say.
    await runUntil(T0 + 65 * 60_000);
    expect(calls).toHaveLength(2);
  });

  it('reads in full the first time after a start, with nothing to compare', async () => {
    const { calls, probeCalls, poller } = watching();
    await poller.tick();
    expect(calls).toHaveLength(1);
    // Both lists asked plainly, with no ETag yet.
    expect(probeCalls).toHaveLength(2);
    expect(probeCalls.flat().some((a) => a.startsWith('If-None-Match'))).toBe(false);
  });

  const changes: [string, (gh: Fake, at: string) => void, (s: Snap) => unknown][] = [
    [
      'a comment',
      (gh, at) => {
        gh.repo.open[0] = issueNode(1, at);
        gh.lists.issues++;
      },
      (s) => s.issues[issueKey('a/b', 1)]!.updatedAt,
    ],
    [
      'a label',
      (gh, at) => {
        gh.repo.open[1] = issueNode(2, at, ['bug']);
        gh.lists.issues++;
      },
      (s) => s.issues[issueKey('a/b', 2)]!.labels,
    ],
    [
      'a close',
      (gh, at) => {
        gh.repo.open = [gh.repo.open[0]!];
        gh.repo.closed = [{ ...issueNode(2, at), closedAt: at }];
        gh.lists.issues++;
      },
      (s) => s.issues[issueKey('a/b', 2)]!.state,
    ],
    [
      'a merged PR',
      (gh, at) => {
        gh.pulls = [];
        gh.merged = [pull(7, 'MERGEABLE', at)];
        gh.lists.issues++;
      },
      (s) => s.pulls[pullKey('a/b', 7)]?.state,
    ],
    [
      'a finished CI run',
      (gh, at) => {
        gh.repo.suites = [{ id: 5, status: 'COMPLETED', conclusion: 'SUCCESS', createdAt: at }];
        gh.lists.runs++;
      },
      (s) => s.ci['a/b']?.[0]?.conclusion ?? null,
    ],
  ];

  it.each(changes)('brings %s to the Field at the next probe', async (_what, change, seen) => {
    const { gh, store, poller, clock, calls, runUntil } = watching();
    gh.pulls = [pull(7, 'MERGEABLE')];
    // Quiet for 40 minutes; the next probe is a minute off (#274).
    await runUntil(T0 + 40 * 60_000);
    const reads = calls.length;
    const before = JSON.stringify(seen(store.snapshot()) ?? null);
    const next = poller.schedule().get('a/b')!.nextAt;

    change(gh, new Date(clock.at()).toISOString());
    await runUntil(next);
    expect(calls).toHaveLength(reads + 1);
    expect(JSON.stringify(seen(store.snapshot()) ?? null)).not.toBe(before);
  });

  it('reads a repo quiet for over an hour within 90 s of a change (#274)', async () => {
    const { gh, store, clock, calls, runUntil } = watching();
    // Past the hourly safety read, so it's had its one full read since the start and one more.
    await runUntil(T0 + 77 * 60_000 + 13_000);
    expect(calls).toHaveLength(2);
    const changedAt = clock.at();
    gh.repo.open[0] = issueNode(1, new Date(changedAt).toISOString());
    gh.lists.issues++;
    const moved = () =>
      store.snapshot().issues[issueKey('a/b', 1)]!.updatedAt !== '2026-10-20T00:00:00Z';
    while (!moved()) await runUntil(clock.at() + 1_000);
    // A minute between probes, at most: the spike's 90 s target, with room for a slow tick.
    expect(clock.at() - changedAt).toBeLessThanOrEqual(60_000);
    expect(calls).toHaveLength(3);
  });

  it("probes no more often than GitHub's X-Poll-Interval, when it asks for longer (#274)", async () => {
    const { gh, answer } = github();
    const t = setup(
      () => answer(),
      {},
      (_repo, list, args) => {
        const res = probeAnswer(args, `W/"${list}-${gh.lists[list]}"`);
        return {
          ...res,
          stdout: res.stdout.replace(/^(HTTP[^\r\n]*)/, '$1\r\nX-Poll-Interval: 120'),
        };
      },
    );
    t.store.publish({ kind: 'project.upserted', project: project('a/b') });
    await t.poller.tick();
    t.clock.advance(t.poller.schedule().get('a/b')!.nextAt - t.clock.at());
    await t.poller.tick();
    expect(t.calls).toHaveLength(1);
    expect(t.poller.schedule().get('a/b')!.intervalMs).toBe(120_000);
  });

  it('falls back to the doubling wait when a probe fails, never to silence (#274)', async () => {
    let failing = false;
    const { answer, probes } = github();
    const t = setup(
      () => answer(),
      {},
      (repo, list, args) =>
        failing
          ? {
              stdout: http(502, {}, { message: 'Bad Gateway' }),
              stderr: 'gh: HTTP 502',
              exitCode: 1,
            }
          : probes(repo, list, args),
    );
    t.store.publish({ kind: 'project.upserted', project: project('a/b') });
    const next = async () => {
      t.clock.advance(t.poller.schedule().get('a/b')!.nextAt - t.clock.at());
      await t.poller.tick();
    };
    await t.poller.tick();
    failing = true;
    const intervals: number[] = [];
    for (let i = 0; i < 4; i++) {
      await next();
      intervals.push(t.poller.schedule().get('a/b')!.intervalMs);
    }
    // Every check reads in full, as before probes, on #268's quiet schedule.
    expect(t.calls).toHaveLength(5);
    expect(intervals).toEqual([120_000, 240_000, 300_000, 300_000]);
    // And once the probes answer again, back to a minute.
    failing = false;
    await next();
    await next();
    expect(t.poller.schedule().get('a/b')!.intervalMs).toBe(60_000);
  });

  it('backs the probes off for a secondary limit, doubling, and says so in source health (#274)', async () => {
    let refusing = false;
    const { answer, probes } = github();
    const t = setup(
      () => answer(),
      {},
      (repo, list, args) =>
        refusing
          ? {
              // No Retry-After: GitHub's docs say wait a minute, then back off exponentially.
              stdout: http(
                403,
                { 'X-Ratelimit-Remaining': 4900, 'X-Ratelimit-Reset': RESET },
                { message: 'You have exceeded a secondary rate limit.' },
              ),
              stderr: 'gh: You have exceeded a secondary rate limit. (HTTP 403)',
              exitCode: 1,
            }
          : probes(repo, list, args),
    );
    t.store.publish({ kind: 'project.upserted', project: project('a/b') });
    await t.poller.tick();
    refusing = true;
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      t.clock.advance(
        Math.max(t.poller.pausedUntil(), t.poller.schedule().get('a/b')!.nextAt) - t.clock.at(),
      );
      await t.poller.tick();
      waits.push(t.poller.pausedUntil() - t.clock.at());
    }
    expect(waits).toEqual([1, 2, 4, 8, 15, 15].map((m) => m * 60_000));
    // A refused probe is not a reason to spend GraphQL: only the first read ran.
    expect(t.calls).toHaveLength(1);
    const health = t.store.sourceHealth().github!;
    expect(health.problem).toMatchObject({
      code: 'rate-limited',
      message: "GitHub's secondary rate limit refused Signal's probes 6 times in a row",
    });
    expect(t.logs.some((l) => /secondary rate limit on the probes, 6 in a row/.test(l))).toBe(true);
    // Answered again: the streak ends and the next refusal waits a minute.
    refusing = false;
    t.clock.advance(t.poller.pausedUntil() - t.clock.at());
    await t.poller.tick();
    expect(t.store.sourceHealth().github!.problem).toBeNull();
    refusing = true;
    t.clock.advance(t.poller.schedule().get('a/b')!.nextAt - t.clock.at());
    await t.poller.tick();
    expect(t.poller.pausedUntil() - t.clock.at()).toBe(60_000);
  });

  it("probes a pending CI run's repo every minute, for free, until it finishes", async () => {
    const { gh, poller, calls, runUntil } = watching();
    gh.repo.suites = [
      { id: 5, status: 'IN_PROGRESS', conclusion: null, createdAt: '2026-10-20T00:00:00Z' },
    ];
    await runUntil(T0 + 10 * 60_000);
    expect(calls).toHaveLength(1);
    expect(poller.schedule().get('a/b')!.intervalMs).toBe(60_000);
  });

  it('reads a PR left mergeable UNKNOWN on every check until GitHub settles it', async () => {
    // GitHub works mergeability out without bumping either list, so a 304 can't be trusted.
    const { gh, store, calls, runUntil } = watching();
    gh.pulls = [pull(7, 'UNKNOWN')];
    await runUntil(T0 + 4 * 60_000);
    // Read at 0, 1, 2, 3 and 4 minutes: a minute's schedule, and every check reads.
    expect(calls).toHaveLength(5);
    gh.pulls = [pull(7, 'MERGEABLE')];
    await runUntil(T0 + 5 * 60_000);
    expect(store.snapshot().pulls[pullKey('a/b', 7)]!.mergeable).toBe('mergeable');
    // Settled: the probes are trusted again.
    await runUntil(T0 + 30 * 60_000);
    expect(calls).toHaveLength(6);
  });

  it('keeps the old ETag when the read a probe asked for fails, so the next check reads again', async () => {
    let failing = false;
    const { gh, answer, probes } = github();
    const t = setup(
      () => (failing ? { stdout: '', stderr: 'connection reset', exitCode: 1 } : answer()),
      {},
      probes,
    );
    t.store.publish({ kind: 'project.upserted', project: project('a/b') });
    const next = async () => {
      t.clock.advance(t.poller.schedule().get('a/b')!.nextAt - t.clock.at());
      await t.poller.tick();
    };
    await t.poller.tick();
    gh.repo.open[0] = issueNode(1, new Date(t.clock.at()).toISOString());
    gh.lists.issues++;
    failing = true;
    await next();
    expect(t.calls).toHaveLength(2);
    failing = false;
    await next();
    expect(t.calls).toHaveLength(3);
    expect(t.store.snapshot().issues[issueKey('a/b', 1)]!.updatedAt).not.toBe(
      '2026-10-20T00:00:00Z',
    );
  });

  it('reads a refresh in full, though both probes say 304 (#228)', async () => {
    const { poller, clock, calls } = watching();
    await poller.tick();
    clock.advance(2_000);
    poller.refresh('a/b');
    await poller.tick();
    expect(calls).toHaveLength(2);
  });

  it("pauses on a probe's Retry-After, as on a query's", async () => {
    const { store, poller, calls } = setup(
      () => ok({ open: [] }),
      {},
      () => ({
        stdout: http(403, { 'Retry-After': 60 }, { message: 'secondary rate limit' }),
        stderr: 'gh: You have exceeded a secondary rate limit (HTTP 403)',
        exitCode: 1,
      }),
    );
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    expect(poller.pausedUntil()).toBe(T0 + 60_000);
    expect(calls).toHaveLength(0);
  });

  it('reads in full when a probe fails, as it did before probes', async () => {
    const { store, poller, calls, clock } = setup(
      () => ok({ open: [issueNode(1)] }),
      {},
      () => ({ stdout: '', stderr: 'gh: Not Found (HTTP 404)', exitCode: 1 }),
    );
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    for (let i = 0; i < 3; i++) {
      await poller.tick();
      clock.advance(poller.schedule().get('a/b')!.nextAt - clock.at());
    }
    expect(calls).toHaveLength(3);
  });

  it('paces on what its reads cost now that most checks are free (#179)', async () => {
    // A repo whose probes say 304 spends on few of its checks; pacing counts only that share.
    const { poller, runUntil } = watching();
    await runUntil(T0 + 30 * 60_000);
    expect(poller.schedule().get('a/b')!.readShare).toBeLessThan(0.15);
  });

  it('still stretches to 15 minutes, not the 5-minute quiet wait, when the hour runs short (#265)', async () => {
    // Ten points above the reserve: pacing at its maximum stretches a minute to fifteen.
    const { store, poller } = setup(() => paced(1_510, { cost: 20 }));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    expect(poller.pace()).toBe(15);
    expect(poller.schedule().get('a/b')!.nextAt).toBe(T0 + 15 * 60_000);
  });

  it('can be turned off, and then reads every check as before', async () => {
    const { calls, probeCalls, runUntil } = watching({ probes: false });
    await runUntil(T0 + 20 * 60_000);
    expect(probeCalls).toHaveLength(0);
    expect(calls.length).toBeGreaterThan(4);
  });
});

describe('a 304 from gh (#268)', () => {
  it('reads one printed with no blank line after its headers', () => {
    const res = parseGhOutput(
      'HTTP/2.0 304 Not Modified\r\nEtag: "x"\r\nX-Ratelimit-Resource: core',
    );
    expect(res).toEqual({
      status: 304,
      headers: { etag: '"x"', 'x-ratelimit-resource': 'core' },
      body: null,
    });
  });

  it('reads one printed with the blank line, as gh did on 2026-11-05', () => {
    const res = parseGhOutput('HTTP/2.0 304 Not Modified\nEtag: "x"\r\n\r\n');
    expect(res.status).toBe(304);
    expect(res.headers.etag).toBe('"x"');
  });

  it('counts gh exiting 1 on a 304 as unchanged, not as a failure', async () => {
    const answer = await probe(
      async () => ({
        stdout: 'HTTP/2.0 304 Not Modified\r\nEtag: "x"',
        stderr: 'gh: HTTP 304\n',
        exitCode: 1,
      }),
      'repos/a/b/issues',
      'W/"x"',
    );
    expect(answer.kind).toBe('same');
  });

  it('asks with the ETag of the last 200, weak as GitHub sent it', async () => {
    const seen: string[][] = [];
    const answer = await probe(
      async (args) => {
        seen.push(args);
        return { stdout: http(200, { ETag: 'W/"y"' }, []), stderr: '', exitCode: 0 };
      },
      'repos/a/b/issues',
      'W/"x"',
    );
    expect(seen[0]).toEqual(['api', '-i', '-H', 'If-None-Match: W/"x"', 'repos/a/b/issues']);
    expect(answer).toMatchObject({ kind: 'changed', etag: 'W/"y"' });
  });
});

describe("this machine's own changes ask for a read (#269, simulated GitHub)", () => {
  /** PR 91, opened by an agent today; in the answer once `opened` is set. */
  const prNode = () => ({
    number: 91,
    title: 'PR 91',
    url: 'https://github.com/a/b/pull/91',
    body: 'Closes #81',
    isDraft: false,
    headRefName: 'issue-81',
    headRefOid: 'b'.repeat(40),
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mergedAt: null,
    comments: { totalCount: 0 },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    closingIssuesReferences: { nodes: [{ number: 81, repository: { nameWithOwner: 'a/b' } }] },
  });
  const answer = (opened: boolean, remaining = 4000): RunResult => {
    const json = body({ open: [issueNode(81)] });
    Object.assign(json.data.repository, {
      openPulls: { totalCount: opened ? 1 : 0, nodes: opened ? [prNode()] : [] },
      mergedPulls: { nodes: [] },
    });
    const headers = { 'X-Ratelimit-Remaining': remaining, 'X-Ratelimit-Reset': RESET };
    return { stdout: http(200, headers, json), stderr: '', exitCode: 0 };
  };

  it('reads once, with no follow-up, and keeps the schedule when nothing moved', async () => {
    const { store, poller, clock, calls } = setup(() => answer(false));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    const before = { ...poller.schedule().get('a/b')! };
    clock.advance(2_000);
    expect(poller.read('a/b')).toBe(true);
    // Asked twice before the tick: still one read.
    expect(poller.read('a/b')).toBe(true);
    expect(poller.schedule().get('a/b')!.soon).toEqual([clock.at()]);
    await poller.tick();
    expect(calls).toHaveLength(2);
    expect(poller.schedule().get('a/b')).toMatchObject({
      nextAt: before.nextAt,
      intervalMs: before.intervalMs,
      soon: [],
    });
    // A repo it doesn't read says no.
    expect(poller.read('x/y')).toBe(false);
  });

  it('queues nothing under a reserve pause, so no out-of-turn read happens', async () => {
    let remaining = 4000;
    const { store, poller, clock, calls } = setup(() => answer(false, remaining));
    store.publish({ kind: 'project.upserted', project: project('a/b') });
    await poller.tick();
    // Below the 1,500-point reserve: Signal pauses until the reset.
    remaining = 1_000;
    clock.advance(60_000);
    await poller.tick();
    expect(poller.pausedUntil()).toBe(RESET * 1000);
    expect(calls).toHaveLength(2);

    expect(poller.read('a/b')).toBe(false);
    expect(poller.schedule().get('a/b')!.soon).toEqual([]);
    for (let i = 0; i < 10; i++) {
      clock.advance(60_000);
      expect(poller.read('a/b')).toBe(false);
      await poller.tick();
    }
    expect(calls).toHaveLength(2);
  });

  it("a push and a session settling bring an agent's new PR to Review in seconds", async () => {
    const root = mkdtempSync(join(tmpdir(), 'signal-nudge-')).replaceAll('\\', '/');
    const repo = `${root}/b`;
    const bare = `${root}/b.git`;
    const git = async (cwd: string, ...args: string[]) => {
      const r = await run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
      if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    };
    mkdirSync(repo);
    await git(root, 'init', '-q', '--bare', bare);
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'remote', 'add', 'origin', bare);
    await git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');

    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'project.upserted', project: project('a/b', { path: repo }) });
    const github = { opened: false };
    const { gh, calls } = fakeGh(() => answer(github.opened));
    const reads = () => calls.filter((args) => args[1] === 'graphql').length;
    // The scheduled poll is a minute away and the loop sleeps that long: only a nudge reads sooner.
    const collector = githubCollector({ gh, wakeMs: 60_000, log: () => {} });
    const logs: string[] = [];
    const nudges = githubNudger(collector, { gapMs: 200, lingerMs: 200, log: (m) => logs.push(m) });
    const stops = [
      await collector.start(contextFor(store, 'github')),
      await gitCollector({
        log: () => {},
        debounceMs: 50,
        onRemoteMoved: (id) => nudges.nudge(id, 'push'),
      }).start(contextFor(store, 'git')),
      watchSettling(
        store.snapshot().sessions,
        (l) => store.subscribe(l),
        (id) => nudges.nudge(id, 'a session settled'),
      ),
    ];
    const pr = () => store.snapshot().pulls[pullKey('a/b', 91)];
    try {
      await vi.waitFor(() => expect(reads()).toBe(1));
      await vi.waitFor(() => expect(store.snapshot().git['a/b']).toBeDefined());
      await new Promise((r) => setTimeout(r, 100));
      expect(reads()).toBe(1);

      // The agent pushes its branch: refs/remotes/origin/main moves, and GitHub is read at once.
      const pushed = Date.now();
      await git(repo, 'push', '-q', 'origin', 'main');
      await vi.waitFor(() => expect(reads()).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
      expect(logs).toContain('reading a/b now (push)');
      // `gh pr create` lands after the push; the read the push still owes sees it.
      github.opened = true;
      await vi.waitFor(() => expect(pr()?.state).toBe('open'), { timeout: 5_000 });
      expect(Date.now() - pushed).toBeLessThan(30_000);

      // Then the session that did it settles, and that asks for a read too.
      await new Promise((r) => setTimeout(r, 300));
      const n = reads();
      const session = {
        sessionId: 's1',
        pid: 1,
        projectId: 'a/b',
        cwd: repo,
        kind: 'bg',
        name: '#81',
        status: 'working' as const,
        issueN: 81,
        rssBytes: 0,
        startedAt: new Date().toISOString(),
        seenAt: new Date().toISOString(),
      };
      store.publish({ kind: 'session.status', session });
      store.publish({ kind: 'session.status', session: { ...session, status: 'idle' } });
      await vi.waitFor(() => expect(reads()).toBeGreaterThan(n), { timeout: 5_000 });
      expect(logs).toContain('reading a/b now (a session settled)');
    } finally {
      nudges.stop();
      for (const stop of stops) await stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
