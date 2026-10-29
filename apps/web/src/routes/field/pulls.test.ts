import { describe, expect, it, vi } from 'vitest';
import { emptySnapshot, type Project, type PullRequest } from '@signal/shared';
import type { CommandContext } from '../../actions/seams';
import { reviewCommands } from '../../command/reviewCommands';
import { prFocusPath } from '../project/pr/open';
import {
  blocker,
  checksLabel,
  mergeLabel,
  openPulls,
  pullStatus,
  readyByProject,
  reviewQueue,
  sizeLabel,
} from './pulls';
import { fieldProjects } from './model';

const NOW = Date.parse('2026-10-29T15:00:00Z');

const project = (id: string, over: Partial<Project> = {}): Project => ({
  id,
  name: id.split('/').pop()!,
  path: `/dev/${id}`,
  remote: `https://github.com/${id}.git`,
  aliases: [],
  hidden: false,
  links: [],
  ...over,
});

const pr = (projectId: string, n: number, over: Partial<PullRequest> = {}): PullRequest => ({
  projectId,
  n,
  title: `pr ${n}`,
  url: `https://github.com/${projectId}/pull/${n}`,
  state: 'open',
  isDraft: false,
  headRef: `claude/issue-${n}`,
  headSha: 'abc',
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'clean',
  checks: 'success',
  additions: 120,
  deletions: 8,
  changedFiles: 5,
  comments: 0,
  closes: [],
  issueN: null,
  presentation: null,
  createdAt: '2026-10-29T10:00:00Z',
  updatedAt: '2026-10-29T11:00:00Z',
  mergedAt: null,
  ...over,
});

describe('pullStatus', () => {
  it.each([
    [{}, 'ready'],
    [{ checks: null }, 'ready'], // no checks: nothing failing (every TheCapitol PR)
    [{ isDraft: true, checks: 'failure' }, 'draft'], // a draft isn't done, whatever its checks
    [{ checks: 'failure' }, 'fix'],
    [{ checks: 'error' }, 'fix'],
    [{ mergeable: 'conflicting' }, 'fix'],
    [{ checks: 'failure', mergeable: 'unknown' }, 'fix'], // red beats still working out
    [{ checks: 'pending' }, 'running'],
    [{ checks: 'expected' }, 'running'],
    [{ mergeable: 'unknown' }, 'running'],
  ] as [Partial<PullRequest>, string][])('%o is %s', (over, status) => {
    expect(pullStatus(pr('a/x', 1, over))).toBe(status);
  });

  it('is with the agent while a request for changes is on the head, ready once it pushes (#81)', () => {
    const at = pr('a/x', 1);
    const review = { sha: at.headSha, at: '2026-10-29T12:00:00Z', url: 'u' };
    expect(pullStatus({ ...at, review })).toBe('changes');
    expect(blocker({ ...at, review })).toBe('changes requested · agent working');
    expect(pullStatus({ ...at, review: { ...review, sha: 'f'.repeat(40) } })).toBe('ready');
  });

  it('says why one is not ready, and what the card shows', () => {
    expect(blocker(pr('a/x', 1))).toBeNull();
    expect(blocker(pr('a/x', 1, { checks: 'failure' }))).toBe('CI failing');
    expect(blocker(pr('a/x', 1, { checks: 'error' }))).toBe('CI failing');
    expect(blocker(pr('a/x', 1, { mergeable: 'conflicting' }))).toBe('conflicts');
    expect(blocker(pr('a/x', 1, { checks: 'pending' }))).toBe('CI running');
    expect(blocker(pr('a/x', 1, { checks: 'expected' }))).toBe('CI running');
    expect(blocker(pr('a/x', 1, { mergeable: 'unknown' }))).toBe('mergeability unknown');
    expect(sizeLabel(pr('a/x', 1))).toBe('+120 −8 · 5 files');
    expect(sizeLabel(pr('a/x', 1, { changedFiles: 1 }))).toBe('+120 −8 · 1 file');
  });

  // A card's facts row names CI and merge, each glyph-then-name, and never says 'checks' (#143).
  it.each([
    [{ checks: 'success' }, '✓ CI', 'live'],
    [{ checks: 'failure' }, '✗ CI', 'attention'],
    [{ checks: 'error' }, '✗ CI', 'attention'],
    [{ checks: 'pending' }, '◌ CI', 'signal'],
    [{ checks: 'expected' }, '◌ CI', 'signal'],
    [{ checks: null }, 'no CI', 'muted'],
  ] as const)('labels CI %j as %s', (over, text, tone) => {
    expect(checksLabel(pr('a/x', 1, over))).toEqual({ text, tone });
  });

  it.each([
    [{ mergeable: 'mergeable' }, '✓ merge', 'live'],
    [{ mergeable: 'conflicting' }, '✗ conflicts', 'attention'],
    [{ mergeable: 'unknown' }, '◌ merge ?', 'muted'],
  ] as const)('labels merge %j as %s', (over, text, tone) => {
    expect(mergeLabel(pr('a/x', 1, over))).toEqual({ text, tone });
  });
});

function fixture() {
  const s = emptySnapshot();
  s.projects = {
    'a/dash': project('a/dash', { name: 'Dashboard' }),
    'a/cap': project('a/cap', { name: 'TheCapitol' }),
    'a/hid': project('a/hid', { hidden: true }),
  };
  const put = (p: PullRequest) => (s.pulls[`${p.projectId}#${p.n}`] = p);
  put(pr('a/dash', 82, { createdAt: '2026-10-29T09:00:00Z' }));
  put(pr('a/dash', 83, { checks: 'pending' }));
  put(pr('a/cap', 600, { checks: null, createdAt: '2026-10-27T09:00:00Z' }));
  put(pr('a/cap', 601, { checks: 'failure', createdAt: '2026-10-28T09:00:00Z' }));
  put(pr('a/cap', 590, { state: 'merged', mergedAt: '2026-10-29T08:00:00Z' }));
  put(pr('a/hid', 5)); // a hidden project isn't polled, so it doesn't count
  return s;
}

describe('the review queue', () => {
  it('lists open PRs across visible repos, oldest first', () => {
    expect(openPulls(fixture(), NOW).map((p) => p.key)).toEqual([
      'a/cap#600',
      'a/cap#601',
      'a/dash#82',
      'a/dash#83',
    ]);
    expect(openPulls(fixture(), NOW)[0]!.days).toBeCloseTo(2.25);
  });

  it('splits ready from needs a fix; running and drafts are neither', () => {
    const q = reviewQueue(fixture(), NOW);
    expect(q.ready.map((p) => p.key)).toEqual(['a/cap#600', 'a/dash#82']);
    expect(q.fix.map((p) => p.key)).toEqual(['a/cap#601']);
  });

  it('badges each Field pane with its ready PRs', () => {
    const s = fixture();
    expect(Object.fromEntries(readyByProject(s))).toEqual({ 'a/dash': 1, 'a/cap': 1 });
    const panes = fieldProjects(s, NOW);
    expect(panes.find((p) => p.id === 'a/dash')!.review).toBe(1);
  });
});

describe('review commands', () => {
  const ctx = (): CommandContext => ({ state: fixture(), projectId: null, navigate: vi.fn() });

  it('reviews every open PR, ready first, and opens it in PR focus', () => {
    const c = ctx();
    const review = reviewCommands(c).filter((x) => x.id.startsWith('review:pr:'));
    expect(review.map((x) => x.label)).toEqual([
      'Review #600 pr 600',
      'Review #82 pr 82',
      'Review #601 pr 601',
      'Review #83 pr 83',
    ]);
    expect(review[2]!.hint).toBe('TheCapitol · CI failing · +120 −8 · 5 files');
    review[1]!.run(c);
    expect(c.navigate).toHaveBeenCalledWith('/p/a/dash/board?pr=82');
    expect(prFocusPath('a/dash', 82)).toBe('/p/a/dash/board?pr=82');
  });

  it('opens each project with PRs on its Board', () => {
    const c = ctx();
    const open = reviewCommands(c).filter((x) => x.id.startsWith('review:prs:'));
    expect(open.map((x) => [x.label, x.hint])).toEqual([
      ['Open PRs in TheCapitol', "2 open · 1 ready · the Board's Review lane"],
      ['Open PRs in Dashboard', "2 open · 1 ready · the Board's Review lane"],
    ]);
    open[1]!.run(c);
    expect(c.navigate).toHaveBeenCalledWith('/p/a/dash/board');
  });
});
