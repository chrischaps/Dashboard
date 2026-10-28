import { describe, expect, it } from 'vitest';
import { emptySnapshot, type Issue, type Project } from '@signal/shared';
import { needsDecision, needsYou, waited } from './needs';

const NOW = Date.parse('2026-10-28T12:00:00Z');
const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id.split('/').pop()!,
  path: `/dev/${id}`,
  remote: `https://github.com/${id}.git`,
  aliases: [],
  hidden: false,
  links: [],
  ...extra,
});
const issue = (projectId: string, n: number, extra: Partial<Issue> = {}): Issue => ({
  projectId,
  n,
  title: `#${n}`,
  state: 'open',
  labels: ['needs-decision'],
  updatedAt: '2026-10-28T00:00:00Z',
  claimedBy: null,
  claimedAt: null,
  ...extra,
});

describe('needsYou', () => {
  const state = emptySnapshot();
  state.projects = {
    'a/capitol': project('a/capitol'),
    'a/soba': project('a/soba'),
    'a/hidden': project('a/hidden', { hidden: true }),
    local: project('local', { remote: null }),
  };
  const put = (i: Issue) => (state.issues[`${i.projectId}#${i.n}`] = i);
  put(issue('a/capitol', 570, { createdAt: '2026-10-28T10:00:00Z' }));
  put(issue('a/capitol', 328, { createdAt: '2026-10-21T15:52:05Z' }));
  put(issue('a/soba', 12, { createdAt: '2026-10-21T15:52:05Z' })); // same moment as #328
  put(issue('a/capitol', 329, { createdAt: '2026-10-21T15:52:07Z' }));
  // Stored before #12: no createdAt, so its last update stands in.
  put(issue('a/soba', 40, { updatedAt: '2026-10-25T00:00:00Z' }));
  put(issue('local', 1, { createdAt: '2026-10-26T00:00:00Z' }));
  // Not waiting: closed, other labels, or a hidden project.
  put(issue('a/capitol', 1, { state: 'closed', createdAt: '2026-01-01T00:00:00Z' }));
  put(issue('a/capitol', 2, { labels: ['bug'], createdAt: '2026-01-01T00:00:00Z' }));
  put(issue('a/capitol', 3, { labels: ['needs-decision-later'] }));
  put(issue('a/hidden', 4, { createdAt: '2026-01-01T00:00:00Z' }));
  // An issue whose project isn't registered (any more).
  put(issue('gone/repo', 5, { createdAt: '2026-01-01T00:00:00Z' }));

  const list = needsYou(state, NOW);

  it('counts open needs-decision issues in shown, registered projects only', () => {
    expect(list).toHaveLength(6);
    expect(list.every((d) => needsDecision(d.issue))).toBe(true);
  });

  it('puts the oldest first, then by repo name and number', () => {
    expect(list.map((d) => d.key)).toEqual([
      'a/capitol#328',
      'a/soba#12',
      'a/capitol#329',
      'a/soba#40',
      'local#1',
      'a/capitol#570',
    ]);
    expect(list[0]!.days).toBeCloseTo(6.84, 2);
  });

  it('links each decision to its issue on GitHub, when there is a web remote', () => {
    expect(list[0]!.href).toBe('https://github.com/a/capitol/issues/328');
    expect(list.find((d) => d.key === 'local#1')!.href).toBeNull();
  });

  it('is empty with nothing waiting', () => {
    expect(needsYou(emptySnapshot(), NOW)).toEqual([]);
  });
});

describe('waited', () => {
  it('reads in whole days', () => {
    expect(waited(0.4)).toBe('today');
    expect(waited(1.9)).toBe('1 day');
    expect(waited(6.84)).toBe('6 days');
  });
});
