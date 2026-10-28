import { describe, expect, it } from 'vitest';
import { emptySnapshot, type Issue, type Project, type Session } from '@signal/shared';
import { needsYou } from '../../field/needs';
import { board, startOfDay } from './lanes';

// Built from local midnight so "today" means the same thing in every time zone.
const MIDNIGHT = new Date(2026, 9, 28).getTime();
const NOW = MIDNIGHT + 15 * 3_600_000;
const at = (hours: number) => new Date(MIDNIGHT + hours * 3_600_000).toISOString();

const project = (id: string): Project => ({
  id,
  name: id.split('/').pop()!,
  path: `/dev/${id}`,
  remote: `https://github.com/${id}.git`,
  aliases: [],
  hidden: false,
  links: [],
});
const issue = (projectId: string, n: number, extra: Partial<Issue> = {}): Issue => ({
  projectId,
  n,
  title: `issue ${n}`,
  state: 'open',
  labels: [],
  updatedAt: at(-48),
  claimedBy: null,
  claimedAt: null,
  ...extra,
});
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  sessionId: id,
  pid: 1,
  projectId: 'a/capitol',
  cwd: '/dev/a/capitol',
  kind: 'interactive',
  name: id,
  status: 'working',
  issueN: null,
  rssBytes: 0,
  startedAt: at(1),
  seenAt: at(14),
  ...extra,
});

function fixture() {
  const s = emptySnapshot();
  s.projects = { 'a/capitol': project('a/capitol'), 'a/soba': project('a/soba') };
  const put = (i: Issue) => (s.issues[`${i.projectId}#${i.n}`] = i);
  const run = (x: Session) => (s.sessions[x.sessionId] = x);

  run(session('idle', { status: 'idle', issueN: 410, startedAt: at(2) }));
  run(session('busy', { issueN: 467, name: '#467 station packing' }));
  run(session('asks', { status: 'waiting', startedAt: at(3) }));
  run(session('gone', { status: 'done', issueN: 563 }));
  run(session('other', { projectId: 'a/soba', issueN: 302 }));

  put(issue('a/capitol', 467, { title: 'station packing' }));
  put(issue('a/capitol', 410, { claimedBy: 'MSI-1-2', claimedAt: at(4) }));
  put(issue('a/capitol', 563, { claimedBy: 'MSI-3-4', claimedAt: at(5) })); // its session finished
  put(issue('a/capitol', 302, { claimedBy: 'cloud-9-9', claimedAt: at(-30) }));
  put(issue('a/soba', 1, { claimedBy: 'MSI-5-6', claimedAt: at(6) }));

  put(issue('a/capitol', 545, { state: 'closed', closedAt: at(9) }));
  put(issue('a/capitol', 436, { state: 'closed', closedAt: at(13) }));
  put(issue('a/capitol', 400, { state: 'closed', closedAt: at(-0.5) })); // yesterday, 23:30
  put(issue('a/capitol', 401, { state: 'closed' })); // closed long ago: no closedAt
  put(issue('a/soba', 2, { state: 'closed', closedAt: at(10) }));

  put(issue('a/capitol', 557, { labels: ['needs-decision'], createdAt: at(-100) }));
  put(issue('a/capitol', 570, { labels: ['needs-decision'], createdAt: at(-1) }));
  put(issue('a/capitol', 571, { labels: ['needs-decision'], state: 'closed' }));
  put(issue('a/soba', 3, { labels: ['needs-decision'], createdAt: at(-200) }));
  return s;
}

describe('board', () => {
  const b = board(fixture(), 'a/capitol', NOW);

  it('works: live sessions here, working before waiting before idle', () => {
    expect(b.working.map((c) => c.session.sessionId)).toEqual(['busy', 'asks', 'idle']);
    expect(b.working[0]!.issue?.title).toBe('station packing');
    expect(b.working[1]!.issue).toBeNull();
  });

  it('claims: every claimed issue here, newest first, held here or elsewhere', () => {
    expect(b.claimed.map((c) => [c.issue.n, c.elsewhere])).toEqual([
      [563, true], // its session is done, so nothing here holds it
      [410, false],
      [302, true], // a session elsewhere in the repo list doesn't count
    ]);
    expect(b.claimed[1]!.session?.sessionId).toBe('idle');
  });

  it('lands: closed since local midnight, newest first', () => {
    expect(b.landed.map((c) => c.issue.n)).toEqual([436, 545]);
  });

  it('decides with the Needs you selector, narrowed to this project', () => {
    expect(b.decide.map((d) => d.issue.n)).toEqual([557, 570]);
    const field = needsYou(fixture(), NOW).filter((d) => d.issue.projectId === 'a/capitol');
    expect(b.decide).toEqual(field);
  });

  it('is empty for a project with nothing going on', () => {
    expect(board(fixture(), 'nobody/here', NOW)).toEqual({
      working: [],
      claimed: [],
      landed: [],
      decide: [],
    });
  });
});

describe('startOfDay', () => {
  it('is local midnight', () => {
    expect(startOfDay(NOW)).toBe(MIDNIGHT);
    expect(startOfDay(MIDNIGHT)).toBe(MIDNIGHT);
    expect(startOfDay(MIDNIGHT - 1)).toBe(MIDNIGHT - 86_400_000);
  });
});
