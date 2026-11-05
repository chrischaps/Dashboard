import { describe, expect, it } from 'vitest';
import { emptySnapshot, mergedOffDefault, pullKey, reduce, type Snapshot } from '@signal/shared';
import { Store } from '../../store/store.js';
import { diffPulls, startOfDay } from '../github.js';
import { REPO_QUERY, toPullRequest, type PullNode, type RepoData } from './query.js';

// Local times, so "since midnight" means the same wherever the tests run.
const NOON = new Date(2026, 9, 29, 12, 0);
const MIDNIGHT = startOfDay(NOON);
const at = (hours: number) => new Date(MIDNIGHT.getTime() + hours * 3_600_000).toISOString();

const pull = (n: number, extra: Partial<PullNode> = {}): PullNode => ({
  number: n,
  title: `PR ${n}`,
  url: `https://github.com/a/b/pull/${n}`,
  body: null,
  isDraft: false,
  headRefName: `issue-${n - 100}`,
  headRefOid: `sha${n}`,
  baseRefName: 'main',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  additions: 10,
  deletions: 2,
  changedFiles: 3,
  createdAt: at(-48),
  updatedAt: at(1),
  mergedAt: null,
  comments: { totalCount: 0 },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
  closingIssuesReferences: { nodes: [] },
  ...extra,
});

const checks = (state: string | null): PullNode['commits'] => ({
  nodes: [{ commit: { statusCheckRollup: state ? { state } : null } }],
});

const repo = (open: PullNode[], merged: PullNode[] = [], totalCount = open.length): RepoData => ({
  open: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  openPulls: { totalCount, nodes: open },
  mergedPulls: { nodes: merged },
});

/** Polls one repo state into the store and a reducing client; returns the kinds published. */
function harness() {
  const store = Store.open({ path: ':memory:' });
  let client: Snapshot = emptySnapshot();
  const poll = (data: RepoData) => {
    const events = diffPulls(store.snapshot(), 'a/b', data, MIDNIGHT);
    for (const p of store.publishAll(events)) client = reduce(client, p);
    return events.map((e) =>
      e.kind === 'pr.removed' ? `${e.kind} ${e.n}` : `${e.kind} ${e.pr.n}`,
    );
  };
  return { store, poll, client: () => client };
}

describe('toPullRequest', () => {
  it('keeps the newest submitted "Changes requested:" review and its commit (#81)', () => {
    const review = (body: string, submittedAt: string | null, oid: string) => ({
      body,
      submittedAt,
      url: `https://github.com/a/b/pull/176#r-${oid}`,
      commit: { oid },
    });
    const pr = toPullRequest(
      'a/b',
      pull(176, {
        reviews: {
          nodes: [
            review('Changes requested: first.', at(1), 'old'),
            review('Changes requested: second.', at(3), 'newer'),
            review('Looks fine.', at(4), 'other'),
            review('Changes requested: pending', null, 'draft'),
          ],
        },
      }),
    );
    expect(pr.review).toEqual({
      sha: 'newer',
      at: at(3),
      url: 'https://github.com/a/b/pull/176#r-newer',
    });
    expect(toPullRequest('a/b', pull(177))).not.toHaveProperty('review');
  });

  it('lower-cases GitHub’s enums and reads the head commit’s check rollup', () => {
    const pr = toPullRequest('a/b', pull(176, { mergeable: 'CONFLICTING', isDraft: true }));
    expect(pr).toMatchObject({
      projectId: 'a/b',
      n: 176,
      state: 'open',
      isDraft: true,
      headRef: 'issue-76',
      headSha: 'sha176',
      mergeable: 'conflicting',
      mergeState: 'clean',
      checks: 'success',
      comments: 0,
    });
    expect(toPullRequest('a/b', pull(176, { commits: checks(null) })).checks).toBeNull();
    expect(toPullRequest('a/b', pull(176, { commits: { nodes: [] } })).checks).toBeNull();
  });

  it('takes its issue from what it closes in its own repo, else from its branch', () => {
    const closing = (...refs: [number, string][]) => ({
      nodes: refs.map(([number, nameWithOwner]) => ({ number, repository: { nameWithOwner } })),
    });
    const closes = pull(176, {
      headRefName: 'worktree-signal-28-b46c',
      closingIssuesReferences: closing([9, 'other/repo'], [28, 'A/B'], [29, 'a/b']),
    });
    expect(toPullRequest('a/b', closes)).toMatchObject({ closes: [28, 29], issueN: 28 });
    expect(toPullRequest('a/b', pull(176, { headRefName: 'claude/issue-77-6d7c41' })).issueN).toBe(
      77,
    );
    expect(toPullRequest('a/b', pull(176, { headRefName: 'feature-x' })).issueN).toBeNull();
    expect(toPullRequest('a/b', pull(176, { closingIssuesReferences: null })).closes).toEqual([]);
  });

  it('picks up the presentation its body links to', () => {
    const body =
      'Closes #28\n\n**Presentation:** https://claude.ai/artifact/CtDSx4JekRMDfbzxm7xGud\n';
    expect(toPullRequest('a/b', pull(176, { body })).presentation).toBe(
      'https://claude.ai/artifact/CtDSx4JekRMDfbzxm7xGud',
    );
  });

  // #270: PR #259's page was posted as a comment once the PR was open; its body links none.
  const said = (body: string, createdAt: string) => ({
    body,
    createdAt,
    url: `https://github.com/a/b/pull/176#issuecomment-${createdAt.slice(11, 13)}`,
  });
  const commented = (...nodes: ReturnType<typeof said>[]) => ({
    comments: { totalCount: nodes.length, nodes },
  });

  it('finds the presentation a comment links to when the body links none (#270)', () => {
    const node = pull(176, {
      body: 'Closes #28\n\nNo page here.',
      ...commented(
        said('Looks good.', '2026-11-01T10:00:00Z'),
        said('Presentation: https://claude.ai/artifact/fromComment01', '2026-11-01T11:00:00Z'),
        said('Also: https://claude.ai/artifact/laterComment02', '2026-11-01T12:00:00Z'),
      ),
    });
    expect(toPullRequest('a/b', node).presentation).toBe(
      'https://claude.ai/artifact/fromComment01',
    );
  });

  it("keeps the body's link first, and skips a comment line about other issues (#270)", () => {
    const comments = commented(
      said('Presentation: https://claude.ai/artifact/fromComment01', '2026-11-01T11:00:00Z'),
    );
    const body = 'Closes #28\n\nPresentation: https://claude.ai/artifact/fromBody0001';
    expect(toPullRequest('a/b', pull(176, { body, ...comments })).presentation).toBe(
      'https://claude.ai/artifact/fromBody0001',
    );
    const other = pull(176, {
      body: 'Closes #28',
      closingIssuesReferences: { nodes: [{ number: 28, repository: { nameWithOwner: 'a/b' } }] },
      ...commented(
        said('#31 page: https://claude.ai/artifact/aboutOther31', '2026-11-01T11:00:00Z'),
      ),
    });
    expect(toPullRequest('a/b', other).presentation).toBeNull();
  });

  it('is asked for in the one repo query, with the fields the PR type needs', () => {
    expect(REPO_QUERY).toContain('comments(last: 10) { totalCount nodes { body createdAt url } }');
    expect(REPO_QUERY).toMatch(/openPulls: pullRequests\(states: OPEN/);
    expect(REPO_QUERY).toMatch(/mergedPulls: pullRequests\(states: MERGED/);
    for (const field of [
      'headRefOid',
      'mergeStateStatus',
      'statusCheckRollup',
      'closingIssuesReferences',
    ])
      expect(REPO_QUERY).toContain(field);
    expect(REPO_QUERY).not.toContain('reviewDecision');
  });
});

describe('diffPulls', () => {
  it('says opened for a PR opened today, and stays quiet about older ones', () => {
    const { poll } = harness();
    expect(poll(repo([pull(101, { createdAt: at(2) }), pull(102)]))).toEqual([
      'pr.opened 101',
      'pr.updated 102',
    ]);
  });

  it('says checks finished when they settle, and only then', () => {
    const { poll, store } = harness();
    poll(repo([pull(101, { commits: checks('PENDING') })]));
    expect(poll(repo([pull(101, { commits: checks('PENDING'), updatedAt: at(2) })]))).toEqual([
      'pr.updated 101',
    ]);
    expect(poll(repo([pull(101, { commits: checks('FAILURE'), updatedAt: at(2) })]))).toEqual([
      'pr.checks 101',
    ]);
    // A new commit whose checks finished between two polls still counts.
    expect(
      poll(repo([pull(101, { headRefOid: 'new', commits: checks('SUCCESS'), updatedAt: at(3) })])),
    ).toEqual(['pr.checks 101']);
    expect(store.snapshot().stream[0]!.summary).toBe('PR #101 checks · success');
  });

  it('publishes nothing when nothing moved', () => {
    const { poll } = harness();
    poll(repo([pull(101)]));
    expect(poll(repo([pull(101)]))).toEqual([]);
  });

  it('says merged for a PR merged today, and leaves out ones merged before', () => {
    const { poll, store } = harness();
    poll(repo([pull(101)]));
    const merged = [pull(101, { mergedAt: at(3) }), pull(99, { mergedAt: at(-2) })];
    expect(poll(repo([], merged))).toEqual(['pr.merged 101']);
    expect(store.snapshot().pulls[pullKey('a/b', 101)]).toMatchObject({
      state: 'merged',
      mergedAt: at(3),
    });
    expect(store.snapshot().stream[0]!.summary).toBe('PR #101 merged · PR 101');
  });

  it('marks the other PRs on a base unknown when one merges into it, until GitHub answers (#148)', () => {
    const { poll, store, client } = harness();
    const mergeable = (n: number) => store.snapshot().pulls[pullKey('a/b', n)]!.mergeable;
    const conflicted = { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' };
    const elsewhere = { baseRefName: 'release' };
    poll(repo([pull(101), pull(102), pull(103, conflicted), pull(104, elsewhere)]));
    expect(mergeable(102)).toBe('mergeable');

    // 101 merges into main. GitHub's list still says 102 merges cleanly; the store doesn't.
    const merged = [pull(101, { mergedAt: at(3) })];
    const after = [pull(102), pull(103, conflicted), pull(104, elsewhere)];
    expect(poll(repo(after, merged))).toEqual(['pr.merged 101', 'pr.updated 102']);
    expect(store.snapshot().pulls[pullKey('a/b', 102)]).toMatchObject({
      mergeable: 'unknown',
      mergeState: 'unknown',
    });
    expect(client().pulls[pullKey('a/b', 102)]!.mergeable).toBe('unknown');
    // A conflict stays a conflict, and a PR on another base isn't touched.
    expect(mergeable(103)).toBe('conflicting');
    expect(mergeable(104)).toBe('mergeable');

    // The next poll: GitHub has worked it out, and 102 is mergeable again by itself.
    expect(poll(repo(after, merged))).toEqual(['pr.updated 102']);
    expect(mergeable(102)).toBe('mergeable');
    expect(poll(repo(after, merged))).toEqual([]);
  });

  it('removes a PR closed without merging, or merged before today', () => {
    const { poll, store } = harness();
    poll(repo([pull(101), pull(102)], [pull(90, { mergedAt: at(1) })]));
    // Tomorrow: 90's merge day is over, and 102 was closed.
    const tomorrow = new Date(MIDNIGHT.getTime() + 24 * 3_600_000);
    const events = diffPulls(
      store.snapshot(),
      'a/b',
      repo([pull(101)], [pull(90, { mergedAt: at(1) })]),
      tomorrow,
    );
    expect(events).toEqual([
      { kind: 'pr.removed', projectId: 'a/b', n: 90 },
      { kind: 'pr.removed', projectId: 'a/b', n: 102 },
    ]);
  });

  it('removes nothing while the open list is only a page of it', () => {
    const { poll } = harness();
    poll(repo([pull(101), pull(102)]));
    expect(poll(repo([pull(101)], [], 31))).toEqual([]);
  });

  it('leaves other projects’ PRs alone, and does nothing for a repo answered without PRs', () => {
    const { poll, store } = harness();
    store.publish({ kind: 'pr.updated', pr: toPullRequest('c/d', pull(5)) });
    poll(repo([pull(101)]));
    expect(Object.keys(store.snapshot().pulls).sort()).toEqual(['a/b#101', 'c/d#5']);
    expect(
      diffPulls(store.snapshot(), 'a/b', { ...repo([]), openPulls: undefined }, MIDNIGHT),
    ).toEqual([]);
  });

  it('stores what it publishes, and the reducer agrees with the snapshot', () => {
    const { poll, store, client } = harness();
    const body = 'Presentation: https://claude.ai/code/artifact/0a-1b';
    poll(repo([pull(101, { createdAt: at(2), body }), pull(102)]));
    poll(repo([pull(102, { commits: checks('ERROR') })], [pull(101, { body, mergedAt: at(4) })]));
    const { cursor, stream, ...server } = store.snapshot();
    expect(client().pulls).toEqual(server.pulls);
    expect(client().cursor).toBe(cursor);
    expect(server.pulls['a/b#101']!.presentation).toBe('https://claude.ai/code/artifact/0a-1b');
    expect(stream.map((s) => s.summary).slice(0, 2)).toEqual([
      'PR #102 PR 102 · open',
      'PR #101 merged · PR 101',
    ]);
  });

  it('stores a request for changes, and reads it back (#81)', () => {
    const { poll, store, client } = harness();
    const review = {
      body: 'Changes requested: times.',
      submittedAt: at(1),
      url: 'https://github.com/a/b/pull/102#r',
      commit: { oid: 'sha102' },
    };
    poll(repo([pull(102, { reviews: { nodes: [review] } })]));
    const want = { sha: 'sha102', at: at(1), url: review.url };
    expect(store.snapshot().pulls['a/b#102']!.review).toEqual(want);
    expect(client().pulls['a/b#102']!.review).toEqual(want);
    // Polled again unchanged, it publishes nothing.
    expect(poll(repo([pull(102, { reviews: { nodes: [review] } })]))).toEqual([]);
  });

  it("stores the repo's default branch on each PR, so a merge off it can be told (#199)", () => {
    const { poll, store, client } = harness();
    const withDefault = (r: RepoData): RepoData => ({
      ...r,
      defaultBranchRef: { name: 'master', target: null },
    });
    // FlintKart #15: from a Signal worktree into feature/glow-up; GitHub links it to no issue.
    const off = pull(115, {
      headRefName: 'worktree-signal-6-300e',
      baseRefName: 'feature/glow-up',
      mergedAt: at(3),
    });
    expect(poll(withDefault(repo([], [off])))).toEqual(['pr.merged 115']);
    const stored = store.snapshot().pulls['a/b#115']!;
    // GitHub closes nothing for it; its issue comes from Signal's own branch name (#200).
    expect(stored).toMatchObject({
      baseRef: 'feature/glow-up',
      defaultRef: 'master',
      closes: [],
      issueN: 6,
    });
    expect(mergedOffDefault(stored)).toBe(true);
    expect(client().pulls['a/b#115']).toEqual(stored);
    // Polled again unchanged, it publishes nothing.
    expect(poll(withDefault(repo([], [off])))).toEqual([]);
    expect(REPO_QUERY).toMatch(/defaultBranchRef \{\s+name/);
  });
});
